import { createHmac } from 'node:crypto'
import { Prisma, type CaseAiJob, type PrismaClient } from '@prisma/client'
import { logger } from './logger'
import { buildAiTelemetry } from './ai-telemetry'

export type CaseAiOperation = 'coach_narrate' | 'workflow_adapt'
export type CaseAiTrigger = 'manual' | 'answer_saved' | 'answer_cleared' | 'task_completed' | 'evidence_verified' | 'evidence_withdrawn' | 'workflow_applied' | 'gap_state_changed'
export type CaseAiScope = {
  tenantId: string
  assessmentId: string
  actorUserId: string
}
type Tx = Prisma.TransactionClient
export type CaseAiSnapshot = {
  /** Canonical material state, including relevant case/workflow revisions. */
  material: Prisma.InputJsonValue
  /** The exact minimized, versioned request; never stored as a job payload. */
  request: Prisma.InputJsonValue
  /** Conservative upper bound, including prompt, output and any provider overhead. */
  reservedTokens: number
}
type DispatchResult =
  | { kind: 'ok'; value: unknown }
  | { kind: 'rejected_before_processing'; retryAfterMs?: number }
  | { kind: 'invalid' }
  | { kind: 'ambiguous' }

export interface CaseAiAdapter {
  operation: CaseAiOperation
  provider: string
  model: string
  promptVersion: string
  policyVersion: string
  cooldownMs: number
  /** Operation-specific data/egress policy. Re-run in addition to fresh case authorization. */
  isAllowed(tx: Tx, scope: CaseAiScope): Promise<boolean>
  /** Read-only and transaction-scoped. Null means there is no eligible work. */
  prepare(tx: Tx, scope: CaseAiScope): Promise<CaseAiSnapshot | null>
  /** Exactly ONE provider attempt; no SDK retry, fallback, or local-timeout-as-rejection. */
  dispatch(request: Prisma.InputJsonValue, signal: AbortSignal, scope: CaseAiScope): Promise<DispatchResult>
  /** Validate against the same material; return only approved display-safe cache fields. */
  validate(value: unknown, snapshot: CaseAiSnapshot): Prisma.InputJsonValue | null
  /** Optional, DB-only, atomic CAS on operation-owned state; false rolls back publication. */
  publish?(tx: Tx, scope: CaseAiScope, snapshot: CaseAiSnapshot, value: Prisma.InputJsonValue): Promise<boolean>
}

const HOUR_MS = 60 * 60_000
const JOB_LIFETIME_MS = 24 * HOUR_MS
const CACHE_LIFETIME_MS = HOUR_MS
const LEASE_MS = 45_000
const DISPATCH_TIMEOUT_MS = 30_000
const AMBIGUOUS_HOLD_MS = 5 * 60_000
const CAPACITY_DELAY_MS = 5_000
const MAX_ATTEMPTS = 3
const MAX_TOKENS_PER_ATTEMPT = 12_000
const BUDGET = { case: 24_000, tenant: 80_000, provider: 500_000 }
const CONCURRENCY = { tenant: 2, provider: 8 }
const addMs = (now: Date, ms: number) => new Date(now.getTime() + ms)

/** JSON canonicalization sorts maps, preserves list order, and rejects non-JSON material. */
function canonical(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value)
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value)
  if (Array.isArray(value)) return `[${Array.from(value, canonical).join(',')}]`
  if (value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    const obj = value as Record<string, unknown>
    return `{${Object.keys(obj).sort().map((key) => `${JSON.stringify(key)}:${canonical(obj[key])}`).join(',')}}`
  }
  throw new TypeError('Case AI material must be finite JSON data')
}

export function caseAiFingerprint(key: string, scope: CaseAiScope, adapter: Pick<CaseAiAdapter, 'operation' | 'provider' | 'model' | 'promptVersion' | 'policyVersion'>, snapshot: CaseAiSnapshot): string {
  if (Buffer.byteLength(key, 'utf8') < 32) throw new Error('Case AI fingerprint secret is missing or too short')
  return createHmac('sha256', key)
    .update(canonical({
      tenantId: scope.tenantId, assessmentId: scope.assessmentId,
      operation: adapter.operation, provider: adapter.provider, model: adapter.model,
      promptVersion: adapter.promptVersion, policyVersion: adapter.policyVersion,
      material: snapshot.material, request: snapshot.request, reservedTokens: snapshot.reservedTokens,
    }))
    .digest('hex')
}

const laneFields = (scope: CaseAiScope, operation: CaseAiOperation) =>
  ({ tenantId: scope.tenantId, assessmentId: scope.assessmentId, operation })
const laneKey = (scope: CaseAiScope, operation: CaseAiOperation) =>
  ({ tenantId_assessmentId_operation: laneFields(scope, operation) })
const scopeFor = (job: CaseAiJob): CaseAiScope =>
  ({ tenantId: job.tenantId, assessmentId: job.assessmentId, actorUserId: job.actorUserId })
const adapterFields = (adapter: CaseAiAdapter) =>
  ({ operation: adapter.operation, provider: adapter.provider, model: adapter.model, promptVersion: adapter.promptVersion, policyVersion: adapter.policyVersion })
const fence = (job: CaseAiJob, status: 'leased' | 'dispatching') =>
  ({ id: job.id, leaseVersion: job.leaseVersion, status })

async function databaseTime(tx: Tx): Promise<Date> {
  const [row] = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS "now"`
  return row.now
}

class PublicationSuperseded extends Error {}

export function createCaseAiJobs(db: PrismaClient, options: {
  fingerprintSecret: string
  /** Fresh DB-backed membership/assignment/revocation check, not an earlier HTTP grant. */
  authorize(tx: Tx, scope: CaseAiScope): Promise<boolean>
}) {
  const { fingerprintSecret, authorize } = options
  if (Buffer.byteLength(fingerprintSecret, 'utf8') < 32) throw new Error('Case AI fingerprint secret is missing or too short')
  const fingerprint = (scope: CaseAiScope, adapter: CaseAiAdapter, snapshot: CaseAiSnapshot) =>
    caseAiFingerprint(fingerprintSecret, scope, adapter, snapshot)

  // One short DB-wide critical section for admission/leases/budget across processes.
  // No network I/O in this section. Transactions use READ COMMITTED so a waiter
  // sees the preceding holder's changes after the transaction lock is acquired.
  const atomic = <T>(fn: (tx: Tx) => Promise<T>, isolationLevel: Prisma.TransactionIsolationLevel = 'ReadCommitted') => db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(198455998, 7026)`
    return fn(tx)
  }, { isolationLevel })

  const authorized = async (tx: Tx, scope: CaseAiScope, adapter: CaseAiAdapter) =>
    (await authorize(tx, scope)) && (await adapter.isAllowed(tx, scope))

  function eligibleSnapshot(snapshot: CaseAiSnapshot | null): snapshot is CaseAiSnapshot {
    return !!snapshot && Number.isInteger(snapshot.reservedTokens) &&
      snapshot.reservedTokens > 0 && snapshot.reservedTokens <= MAX_TOKENS_PER_ATTEMPT
  }

  async function enqueue(scope: CaseAiScope, trigger: CaseAiTrigger, adapter: CaseAiAdapter) {
    return atomic(async (tx) => {
      if (!(await authorized(tx, scope, adapter))) return { status: 'not_authorized' as const }
      const current = await adapter.prepare(tx, scope)
      const where = laneKey(scope, adapter.operation)
      if (!eligibleSnapshot(current)) {
        await tx.caseAiJobLane.updateMany({ where: laneFields(scope, adapter.operation), data: { latestJobId: null } })
        return { status: 'ineligible' as const }
      }

      const now = await databaseTime(tx)
      const materialKey = { ...laneFields(scope, adapter.operation), fingerprint: fingerprint(scope, adapter, current),
        promptVersion: adapter.promptVersion, policyVersion: adapter.policyVersion }
      const lane = await tx.caseAiJobLane.upsert({ where, update: {}, create: laneFields(scope, adapter.operation) })
      const existing = await tx.caseAiJob.findUnique({
        where: { tenantId_assessmentId_operation_fingerprint_promptVersion_policyVersion: materialKey },
      })
      const availableAt = lane.nextDispatchAt && lane.nextDispatchAt > now ? lane.nextDispatchAt : now
      const job = existing ?? await tx.caseAiJob.create({
        data: { ...materialKey, actorUserId: scope.actorUserId, trigger, provider: adapter.provider, model: adapter.model,
          availableAt, expiresAt: addMs(now, JOB_LIFETIME_MS) },
      })

      if (lane.latestJobId && lane.latestJobId !== job.id) {
        // Never reset an in-flight dispatch or charge another attempt on its behalf.
        await tx.caseAiJob.updateMany({
          where: { id: lane.latestJobId, status: { in: ['queued', 'leased'] } },
          data: { status: 'stale', failureCode: 'superseded_before_dispatch', leaseUntil: null },
        })
      }
      if (existing?.status === 'stale' && existing.attempts < MAX_ATTEMPTS && existing.expiresAt > now &&
          existing.failureCode === 'superseded_before_dispatch') {
        await tx.caseAiJob.update({ where: { id: job.id }, data: {
          status: 'queued', actorUserId: scope.actorUserId, trigger, failureCode: null,
          availableAt: existing.availableAt > availableAt ? existing.availableAt : availableAt,
        } })
      }
      if (lane.latestJobId !== job.id) await tx.caseAiJobLane.update({ where, data: { latestJobId: job.id } })
      // Repeated manual refreshes cannot reset the original actor, cooldown, expiry or retry limit.
      return { status: existing ? 'deduplicated' as const : 'queued' as const }
    })
  }

  function backoff(now: Date, attempts: number, retryAfterMs = 0) {
    const providerDelay = Number.isFinite(retryAfterMs) ? Math.min(HOUR_MS, Math.max(0, retryAfterMs)) : 0
    return addMs(now, Math.max(providerDelay, 5_000 * 3 ** (attempts - 1)))
  }

  const retryOrTerminate = (job: CaseAiJob, now: Date, failureCode: string, retryAfterMs?: number) => {
    const availableAt = backoff(now, job.attempts, retryAfterMs)
    return {
      status: job.attempts >= MAX_ATTEMPTS || availableAt >= job.expiresAt ? 'terminal' : 'queued',
      availableAt, failureCode, leaseUntil: null, holdUntil: null,
    }
  }

  async function claim(adapters: readonly CaseAiAdapter[]) {
    return atomic(async (tx) => {
      const now = await databaseTime(tx)
      // An expired dispatch might have reached the provider. Never put it back on the queue.
      await tx.caseAiJob.updateMany({
        where: { status: 'dispatching', leaseUntil: { lte: now } },
        data: { status: 'ambiguous', failureCode: 'dispatch_lease_expired' },
      })
      await tx.caseAiJob.updateMany({
        where: { status: 'leased', leaseUntil: { lte: now }, attempts: { gte: MAX_ATTEMPTS } },
        data: { status: 'terminal', failureCode: 'preflight_attempts_exhausted', leaseUntil: null },
      })
      await tx.caseAiJob.updateMany({
        where: { status: 'leased', leaseUntil: { lte: now }, attempts: { lt: MAX_ATTEMPTS } },
        data: { status: 'queued', failureCode: 'preflight_lease_expired', availableAt: addMs(now, CAPACITY_DELAY_MS), leaseUntil: null },
      })
      await tx.caseAiJob.updateMany({
        where: { status: 'queued', expiresAt: { lte: now } },
        data: { status: 'terminal', failureCode: 'job_expired' },
      })
      // Drop expired display prose as well as excluding it from reads.
      await tx.caseAiJob.updateMany({
        where: { cacheUntil: { lte: now } },
        data: { cacheUntil: null, cachedResult: Prisma.DbNull },
      })
      await tx.caseAiTokenDebit.deleteMany({ where: { reservedAt: { lte: addMs(now, -HOUR_MS) } } })

      const job = await tx.caseAiJob.findFirst({
        where: { status: 'queued', availableAt: { lte: now }, expiresAt: { gt: now }, OR: adapters.map(adapterFields) },
        orderBy: [{ availableAt: 'asc' }, { id: 'asc' }],
      })
      if (!job) return null
      const adapter = adapters.find((a) => Object.entries(adapterFields(a)).every(([key, value]) => job[key as keyof CaseAiJob] === value))!
      const lane = await tx.caseAiJobLane.findUnique({ where: laneKey(scopeFor(job), adapter.operation) })
      if (lane?.latestJobId !== job.id) {
        await tx.caseAiJob.update({
          where: { id: job.id }, data: { status: 'stale', failureCode: 'superseded_before_dispatch' },
        })
        return { deferred: true } as const
      }
      if (lane.nextDispatchAt && lane.nextDispatchAt > now) {
        await tx.caseAiJob.update({ where: { id: job.id }, data: { availableAt: lane.nextDispatchAt } })
        return { deferred: true } as const
      }
      const held: Prisma.CaseAiJobWhereInput = {
        OR: [{ status: 'leased', leaseUntil: { gt: now } },
          { status: { in: ['dispatching', 'ambiguous'] }, holdUntil: { gt: now } }],
      }
      const [caseCount, tenantCount, providerCount] = await Promise.all([
        tx.caseAiJob.count({ where: { ...held, assessmentId: job.assessmentId } }),
        tx.caseAiJob.count({ where: { ...held, tenantId: job.tenantId } }),
        tx.caseAiJob.count({ where: { ...held, provider: job.provider } }),
      ])
      if (caseCount > 0 || tenantCount >= CONCURRENCY.tenant || providerCount >= CONCURRENCY.provider) {
        await tx.caseAiJob.update({ where: { id: job.id }, data: { availableAt: addMs(now, CAPACITY_DELAY_MS) } })
        return { deferred: true } as const
      }

      const leased = await tx.caseAiJob.update({ where: { id: job.id }, data: {
        status: 'leased', leaseVersion: { increment: 1 }, attempts: { increment: 1 }, leaseUntil: addMs(now, LEASE_MS),
      } })
      return { job: leased, adapter }
    })
  }

  async function revalidate(tx: Tx, job: CaseAiJob, adapter: CaseAiAdapter) {
    const scope = scopeFor(job)
    if (!(await authorized(tx, scope, adapter))) return { failureCode: 'authorization_changed' } as const
    const lane = await tx.caseAiJobLane.findUnique({ where: laneKey(scope, adapter.operation) })
    if (lane?.latestJobId !== job.id) return { failureCode: 'material_superseded' } as const
    const snapshot = await adapter.prepare(tx, scope)
    if (!eligibleSnapshot(snapshot) || fingerprint(scope, adapter, snapshot) !== job.fingerprint) {
      return { failureCode: 'material_changed' } as const
    }
    return { snapshot } as const
  }

  async function beginDispatch(job: CaseAiJob, adapter: CaseAiAdapter) {
    return atomic(async (tx) => {
      const where = fence(job, 'leased')
      let now = await databaseTime(tx)
      if (!(await tx.caseAiJob.findFirst({ where: { ...where, leaseUntil: { gt: now } } }))) return null
      const current = await revalidate(tx, job, adapter)
      now = await databaseTime(tx)
      if (!job.leaseUntil || job.leaseUntil <= now || job.expiresAt <= now) return null
      if (!current.snapshot) {
        await tx.caseAiJob.updateMany({ where, data: { status: 'stale', failureCode: current.failureCode, leaseUntil: null } })
        return null
      }

      const reservedAt = { gt: addMs(now, -HOUR_MS) }
      const tokens = current.snapshot.reservedTokens
      const limits = [
        { where: { assessmentId: job.assessmentId, reservedAt }, budget: BUDGET.case },
        { where: { tenantId: job.tenantId, reservedAt }, budget: BUDGET.tenant },
        { where: { provider: job.provider, reservedAt }, budget: BUDGET.provider },
      ]
      const deferUntil = (await Promise.all(limits.map(async ({ where: debitWhere, budget }) => {
        const total = await tx.caseAiTokenDebit.aggregate({ where: debitWhere, _sum: { tokens: true } })
        if ((total._sum.tokens ?? 0) + tokens <= budget) return 0
        const oldest = await tx.caseAiTokenDebit.findFirst({ where: debitWhere, orderBy: { reservedAt: 'asc' } })
        return oldest ? oldest.reservedAt.getTime() + HOUR_MS : now.getTime() + CAPACITY_DELAY_MS
      }))).filter(Boolean)
      if (deferUntil.length) {
        const availableAt = new Date(Math.max(now.getTime() + CAPACITY_DELAY_MS, ...deferUntil))
        await tx.caseAiJob.updateMany({ where, data: {
          status: 'queued', attempts: { decrement: 1 }, availableAt, leaseUntil: null,
        } })
        return null
      }

      await tx.caseAiTokenDebit.create({
        data: { assessmentId: job.assessmentId, tenantId: job.tenantId, provider: job.provider, tokens, reservedAt: now },
      })
      const cooldown = Number.isFinite(adapter.cooldownMs) ? Math.max(0, adapter.cooldownMs) : 0
      await tx.caseAiJobLane.update({
        where: laneKey(scopeFor(job), adapter.operation),
        data: { nextDispatchAt: addMs(now, cooldown) },
      })
      await tx.caseAiJob.updateMany({ where, data: {
        status: 'dispatching', leaseUntil: addMs(now, LEASE_MS), holdUntil: addMs(now, AMBIGUOUS_HOLD_MS),
      } })
      return current.snapshot
    })
  }

  async function finishDispatch(job: CaseAiJob, adapter: CaseAiAdapter, result: DispatchResult) {
    const where = fence(job, 'dispatching')
    try {
      await atomic(async (tx) => {
        let now = await databaseTime(tx)
        const live = await tx.caseAiJob.findFirst({ where: { ...where, leaseUntil: { gt: now } }, select: { leaseUntil: true } })
        if (!live?.leaseUntil) return
        if (result.kind === 'ambiguous') {
          await tx.caseAiJob.updateMany({ where, data: { status: 'ambiguous', failureCode: 'dispatch_outcome_unknown' } })
          return
        }
        if (result.kind === 'rejected_before_processing') {
          await tx.caseAiJob.updateMany({ where, data: retryOrTerminate(job, now, 'provider_rejected_before_processing', result.retryAfterMs) })
          return
        }

        const current = await revalidate(tx, job, adapter)
        const value = current.snapshot && result.kind === 'ok' ? adapter.validate(result.value, current.snapshot) : null
        const approved = value !== null && value !== undefined && Buffer.byteLength(canonical(value)) <= 16_384
        if (approved && current.snapshot && adapter.publish &&
            !(await adapter.publish(tx, scopeFor(job), current.snapshot, value))) throw new PublicationSuperseded()
        now = await databaseTime(tx)
        if (live.leaseUntil <= now) throw new PublicationSuperseded()
        await tx.caseAiJob.updateMany({ where, data: {
          status: !current.snapshot ? 'stale' : approved ? 'succeeded' : 'terminal',
          failureCode: current.failureCode ?? (approved ? null : 'invalid_output'), leaseUntil: null, holdUntil: null,
          ...(approved ? { cachedResult: value, cacheUntil: addMs(now, CACHE_LIFETIME_MS) } : {}),
        } })
      }, adapter.publish ? 'Serializable' : 'ReadCommitted')
    } catch (error) {
      if (!(error instanceof PublicationSuperseded) && (error as { code?: string })?.code !== 'P2034') throw error
      await atomic(async (tx) => {
        const now = await databaseTime(tx)
        await tx.caseAiJob.updateMany({ where: { ...where, leaseUntil: { gt: now } },
          data: { status: 'stale', failureCode: 'publication_superseded', leaseUntil: null, holdUntil: null } })
      })
    }
  }

  async function runNext(adapters: readonly CaseAiAdapter[]): Promise<'idle' | 'processed'> {
    if (!adapters.length) return 'idle'
    const claimed = await claim(adapters)
    if (!claimed) return 'idle'
    if ('deferred' in claimed) return 'processed'
    const { job, adapter } = claimed
    logger.info('Case AI job claimed', buildAiTelemetry({
      purpose: adapter.operation, status: 'ok', requestedModel: adapter.model, dedupeCode: 'claimed',
      queueAgeMs: Math.max(0, Date.now() - job.createdAt.getTime()), attempt: job.attempts,
    }))
    const preflightStarted = performance.now()
    let snapshot: CaseAiSnapshot | null
    try {
      snapshot = await beginDispatch(job, adapter)
    } catch (error) {
      // If the transaction committed despite an error, the 'leased' fence
      // refuses the retry. Recovery will quarantine the dispatch instead.
      await atomic(async (tx) => {
        const now = await databaseTime(tx)
        await tx.caseAiJob.updateMany({
          where: { ...fence(job, 'leased'), leaseUntil: { gt: now } },
          data: retryOrTerminate(job, now, 'pre_dispatch_error'),
        })
      })
      throw error
    }
    if (!snapshot) return 'processed'
    // A suspended process may resume after its committed dispatch intent has
    // already expired. Leave that intent quarantined instead of sending late.
    if (performance.now() - preflightStarted >= LEASE_MS - DISPATCH_TIMEOUT_MS) {
      await finishDispatch(job, adapter, { kind: 'ambiguous' })
      return 'processed'
    }
    let result: DispatchResult
    try {
      // Timeout is ambiguous. The reviewed adapter must also bound underlying
      // provider work; stopping local waiting alone does not stop provider work.
      const signal = AbortSignal.timeout(DISPATCH_TIMEOUT_MS)
      let onAbort: (() => void) | undefined
      try {
        const timedOut = new Promise<DispatchResult>((resolve) => {
          onAbort = () => resolve({ kind: 'ambiguous' })
          signal.addEventListener('abort', onAbort, { once: true })
        })
        result = await Promise.race([adapter.dispatch(snapshot.request, signal, scopeFor(job)), timedOut])
      } finally {
        if (onAbort) signal.removeEventListener('abort', onAbort)
      }
    } catch {
      result = { kind: 'ambiguous' }
    }
    await finishDispatch(job, adapter, result)
    return 'processed'
  }

  async function readCache(scope: CaseAiScope, adapter: CaseAiAdapter, expectedRequest?: Prisma.InputJsonValue): Promise<Prisma.JsonValue | null> {
    return db.$transaction(async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`
      if (!(await authorized(tx, scope, adapter))) return null
      const snapshot = await adapter.prepare(tx, scope)
      if (!eligibleSnapshot(snapshot)) return null
      if (expectedRequest !== undefined && canonical(snapshot.request) !== canonical(expectedRequest)) return null
      const lane = await tx.caseAiJobLane.findUnique({ where: laneKey(scope, adapter.operation) })
      if (!lane?.latestJobId) return null
      const now = await databaseTime(tx)
      const found = await tx.caseAiJob.findFirst({ where: {
        ...laneFields(scope, adapter.operation), ...adapterFields(adapter), id: lane.latestJobId,
        status: 'succeeded', fingerprint: fingerprint(scope, adapter, snapshot), cacheUntil: { gt: now },
      }, select: { cachedResult: true } })
      return found?.cachedResult ?? null
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead })
  }

  return { enqueue, runNext, readCache }
}
