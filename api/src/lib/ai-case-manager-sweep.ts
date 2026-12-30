/**
 * AI Case Manager — the proactive sweep.
 *
 * The sweep repairs missing task admissions for retained cases without
 * restarting pending retries or terminal generations. Demand readiness and
 * other maintenance remain separate from transactional task reconciliation.
 *
 * Toggles (env):
 *  - AI_CASE_MANAGER_ENABLED=off        disable the sweep entirely
 *  - AI_CASE_MANAGER_SWEEP_MAX=<n>      max cases per run (default 250)
 */
import { prisma } from './prisma'
import { logger } from './logger'
import { runCaseCoachMaintenance } from './case-coach-loop'
import { recoverCoachTaskSync } from './case-coach-task-sync-queue'

const RETAINED_INTRO_STATUSES = ['ACCEPTED', 'accepted']
const ACTIVE_LEAD_STATUSES = ['contacted', 'consulted', 'retained']
let lastSweptAssessmentId: string | undefined

export interface AiCaseManagerSweepResult {
  processed: number
  skipped?: boolean
  reason?: string
}

export function isAiCaseManagerEnabled(): boolean {
  const v = String(process.env.AI_CASE_MANAGER_ENABLED ?? '').trim().toLowerCase()
  return !(v === 'off' || v === 'false' || v === '0' || v === 'no')
}

function sweepMax(): number {
  const n = Number(process.env.AI_CASE_MANAGER_SWEEP_MAX)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 250
}

/**
 * Every assessmentId an attorney is actively working, platform-wide: leads past
 * marketplace review (contacted/consulted/retained) plus accepted introductions.
 *
 * Do not key off `assignedAttorneyId` alone — routing sets that when a case is
 * offered, before acceptance.
 */
export async function enumerateRetainedAssessmentIds(): Promise<string[]> {
  const [leads, intros] = await Promise.all([
    prisma.leadSubmission
      .findMany({
        where: { status: { in: ACTIVE_LEAD_STATUSES } },
        select: { assessmentId: true },
      })
      .catch(() => [] as Array<{ assessmentId: string }>),
    prisma.introduction
      .findMany({ where: { status: { in: RETAINED_INTRO_STATUSES } }, select: { assessmentId: true } })
      .catch(() => [] as Array<{ assessmentId: string }>),
  ])
  return [...new Set([...leads, ...intros].map((r) => r.assessmentId).filter(Boolean))]
}

export async function runAiCaseManagerSweep(): Promise<AiCaseManagerSweepResult> {
  if (!isAiCaseManagerEnabled()) {
    return { processed: 0, skipped: true, reason: 'AI Case Manager disabled' }
  }

  const ids = (await enumerateRetainedAssessmentIds()).sort()
  const cursor = lastSweptAssessmentId
  const afterCursor = cursor === undefined ? 0 : ids.findIndex((id) => id > cursor)
  const start = afterCursor < 0 ? 0 : afterCursor
  const batch = [...ids.slice(start), ...ids.slice(0, start)].slice(0, sweepMax())
  let processed = 0
  for (const assessmentId of batch) {
    try {
      await recoverCoachTaskSync(prisma, assessmentId)
      await runCaseCoachMaintenance(assessmentId)
      processed += 1
    } catch {
      logger.warn('AI Case Manager sweep case failed', { reason: 'maintenance_failed' })
    }
    lastSweptAssessmentId = assessmentId
    // Gentle pacing so a large caseload doesn't spike DB/LLM load.
    await new Promise((r) => setTimeout(r, 50))
  }

  return { processed }
}
