import type { Prisma, PrismaClient } from '@prisma/client'
import { createCaseAiJobs, type CaseAiAdapter, type CaseAiOperation, type CaseAiScope, type CaseAiTrigger } from './case-ai-jobs'
import { logger } from './logger'
import { prisma } from './prisma'
import { ENV } from '../env'
import { workflowPlanningAdapter } from './workflow-adapt'
import { roseWordingAdapter } from '../services/case-coach-narrator'
import { buildAiTelemetry } from './ai-telemetry'

/** Deliberately narrower than interactive case access: no share, inactive user,
 * staff delegation, specialist, pending offer, or solo-tenant inference. */
export async function authorizeCaseAiActor(tx: Prisma.TransactionClient, scope: CaseAiScope): Promise<boolean> {
  const { actorUserId, assessmentId, tenantId } = scope
  const user = await tx.user.findUnique({ where: { id: actorUserId }, select: { isActive: true, email: true } })
  if (!user?.isActive || !user.email) return false
  const attorney = await tx.attorney.findFirst({
    where: { claimedByUserId: actorUserId, email: user.email, lawFirmId: tenantId, isActive: true, isVerified: true },
    select: { id: true },
  })
  if (!attorney) return false
  const [lead, intro, wall, workflow, assessment] = await Promise.all([
    tx.leadSubmission.findUnique({
      where: { assessmentId }, select: { assignedAttorneyId: true, routingLocked: true, status: true },
    }),
    tx.introduction.findFirst({ where: { assessmentId, attorneyId: attorney.id, status: 'ACCEPTED' }, select: { id: true } }),
    tx.ethicalWall.findFirst({ where: { assessmentId, blockedAttorneyId: attorney.id }, select: { id: true } }),
    tx.caseWorkflow.findUnique({ where: { assessmentId }, select: { lawFirmId: true, status: true } }),
    tx.assessment.findUnique({ where: { id: assessmentId }, select: { closedAt: true } }),
  ])
  if (!assessment || assessment.closedAt || wall || workflow?.lawFirmId !== tenantId || workflow.status !== 'active') return false
  if (lead?.routingLocked && lead.assignedAttorneyId && lead.assignedAttorneyId !== attorney.id) return false
  return !!intro || !!(lead?.routingLocked && lead.assignedAttorneyId === attorney.id &&
    ['contacted', 'consulted', 'retained'].includes(lead.status))
}

export function createCaseAiLifecycle(db: PrismaClient, fingerprintSecret: string, adapters: readonly CaseAiAdapter[]) {
  const jobs = createCaseAiJobs(db, { fingerprintSecret, authorize: authorizeCaseAiActor })
  const registered = new Map(adapters.map((adapter) => [adapter.operation, adapter]))
  if (registered.size !== adapters.length) throw new Error('Duplicate case AI operation registration')
  return {
    async enqueue(scope: CaseAiScope, trigger: CaseAiTrigger, operation: CaseAiOperation) {
      const adapter = registered.get(operation)
      return adapter ? jobs.enqueue(scope, trigger, adapter) : { status: 'disabled' as const }
    },
    async readCache(scope: CaseAiScope, operation: CaseAiOperation, expectedRequest: Prisma.InputJsonValue) {
      const adapter = registered.get(operation)
      return adapter ? jobs.readCache(scope, adapter, expectedRequest) : null
    },
    runNext: () => jobs.runNext(adapters),
  }
}

let registeredLifecycle: ReturnType<typeof createCaseAiLifecycle> | undefined
function applicationLifecycle(): ReturnType<typeof createCaseAiLifecycle> | null {
  const secret = process.env.CASE_AI_FINGERPRINT_SECRET ?? ''
  if (process.env.CASE_AI_JOBS_ENABLED !== 'true' || Buffer.byteLength(secret, 'utf8') < 32) return null
  return registeredLifecycle ??= createCaseAiLifecycle(prisma, secret, [roseWordingAdapter(), workflowPlanningAdapter()])
}

export async function readCaseAiCache(scope: CaseAiScope | null, operation: CaseAiOperation, expectedRequest: Prisma.InputJsonValue) {
  const lifecycle = applicationLifecycle()
  if (!scope || !lifecycle) return null
  return lifecycle.readCache(scope, operation, expectedRequest).catch(() => null)
}

export async function scheduleCaseAiEvent(
  scope: CaseAiScope | null,
  trigger: CaseAiTrigger,
  operations: readonly CaseAiOperation[] = ['coach_narrate', 'workflow_adapt'],
) {
  // Keep the request independent of worker/provider availability. Await actual
  // durable writes when registered, but never perform provider IO here.
  const lifecycle = applicationLifecycle()
  if (!scope || !lifecycle) return { queued: false }
  const applicable = operations.filter((operation) => operation !== 'workflow_adapt' || trigger === 'manual' || ENV.WORKFLOW_AI_ADAPT_ON_GAP_CHANGE)
  const statuses = await Promise.all(applicable.map(async (operation) => {
    try {
      const result = await lifecycle.enqueue(scope, trigger, operation)
      logger.info('Case AI job admission', buildAiTelemetry({
        purpose: operation, status: 'skipped',
        dedupeCode: result.status === 'deduplicated' ? 'coalesced' : 'none',
        fallbackCode: result.status === 'not_authorized' ? 'egress_denied' : result.status === 'ineligible' ? 'no_input' : 'none',
      }))
      return result
    } catch {
      logger.warn('Case AI job admission failed', { operation, trigger })
      return { status: 'error' as const }
    }
  }))
  return { queued: statuses.some(({ status }) => status === 'queued' || status === 'deduplicated') }
}

export function startCaseAiWorker() {
  const lifecycle = applicationLifecycle()
  if (!lifecycle) return null
  let busy = false
  const tick = async () => {
    if (busy) return
    busy = true
    try {
      for (let i = 0; i < 10; i++) if (await lifecycle.runNext() === 'idle') break
    } catch {
      logger.warn('Case AI job worker failed', { reason: 'job_store_unavailable' })
    } finally {
      busy = false
    }
  }
  const timer = setInterval(() => { void tick() }, 5000)
  timer.unref()
  return timer
}
