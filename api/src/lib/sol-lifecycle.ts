/**
 * Statute of limitations as a lifecycle with history, not a number recomputed
 * on every read.
 *
 *   calculated  the rules (solRules.ts) produced a date from the case facts
 *   verified    an attorney confirmed the date to rely on
 *   corrected   an attorney replaced the date, with a reason
 *   calendared  staff docketed the date (the SOL task carries it, with reminders)
 *   filed       suit was filed: the deadline is met
 *   resolved    the claim ended without suit: the deadline no longer applies
 *   reopened    a closed case came back: the deadline applies again
 *
 * Every step is a row in case_sol_events; rows are never edited, so the
 * history of who relied on which date, and why it changed, is complete.
 * Calculation and calendaring are routine; verification, correction and
 * retiring the deadline are the attorney's.
 */
import { prisma } from './prisma'
import { logger } from './logger'
import { deriveSOLStatusFromFacts } from './solRules'

export type SolEventKind = 'calculated' | 'verified' | 'corrected' | 'calendared' | 'filed' | 'resolved' | 'reopened'
export type SolActorRole = 'attorney' | 'staff' | 'system'

export type SolEvent = {
  id?: string
  kind: SolEventKind | string
  solDate?: Date | string | null
  previousSolDate?: Date | string | null
  basis?: string | null
  reason?: string | null
  actorId?: string | null
  actorName?: string | null
  actorRole: SolActorRole | string
  createdAt: Date | string
}

type Stamp = { at: Date; by: string | null; role: string; reason?: string | null }

export type SolStage = 'uncalculated' | 'calculated' | 'verified' | 'calendared' | 'filed' | 'resolved'

export type SolLifecycle = {
  stage: SolStage
  calculatedDate: Date | null
  /** The date to work to: the attorney's, unless a later calculation is earlier. */
  effectiveDate: Date | null
  dateSource: 'calculated' | 'verified' | 'corrected' | null
  verified: (Stamp & { date: Date }) | null
  /** The facts changed after the attorney's verification and now give a different date. */
  needsReverification: boolean
  calendared: (Stamp & { date: Date }) | null
  /** Docketed date no longer matches the effective date. */
  calendarStale: boolean
  filed: Stamp | null
  resolved: Stamp | null
  /** Filing or resolution recorded, but by staff: an attorney still has to confirm. */
  outcomeNeedsAttorney: boolean
}

const day = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null)
const toDate = (v: Date | string | null | undefined) => (v ? new Date(v) : null)

export function foldSolEvents(events: SolEvent[]): SolLifecycle {
  const sorted = [...events].sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
  let calculated: Date | null = null
  let attorneyDate: { date: Date; source: 'verified' | 'corrected'; stamp: Stamp } | null = null
  let calculatedAfterAttorney = false
  let calendared: SolLifecycle['calendared'] = null
  let filed: Stamp | null = null
  let resolved: Stamp | null = null

  for (const e of sorted) {
    const stamp: Stamp = { at: new Date(e.createdAt), by: e.actorName ?? null, role: String(e.actorRole), reason: e.reason ?? null }
    const date = toDate(e.solDate)
    switch (e.kind) {
      case 'calculated':
        if (date && day(date) !== day(calculated)) {
          calculated = date
          if (attorneyDate) calculatedAfterAttorney = true
        }
        break
      case 'verified':
      case 'corrected':
        if (date) {
          attorneyDate = { date, source: e.kind, stamp }
          calculatedAfterAttorney = false
        }
        break
      case 'calendared':
        if (date) calendared = { ...stamp, date }
        break
      case 'filed':
        filed = stamp
        break
      case 'resolved':
        resolved = stamp
        break
      case 'reopened':
        // The case came back; the resolution stays in the history but no longer retires the deadline.
        resolved = null
        break
    }
  }

  const needsReverification =
    Boolean(attorneyDate && calculatedAfterAttorney && calculated && day(calculated) !== day(attorneyDate.date))
  let effectiveDate: Date | null = attorneyDate?.date ?? calculated
  let dateSource: SolLifecycle['dateSource'] = attorneyDate?.source ?? (calculated ? 'calculated' : null)
  // Until an attorney looks again, work to the earlier of the two dates.
  if (needsReverification && calculated && attorneyDate && calculated < attorneyDate.date) {
    effectiveDate = calculated
    dateSource = 'calculated'
  }
  const calendarStale = Boolean(calendared && day(calendared.date) !== day(effectiveDate))
  const verified =
    attorneyDate && !needsReverification ? { ...attorneyDate.stamp, date: attorneyDate.date } : null

  const stage: SolStage = resolved
    ? 'resolved'
    : filed
      ? 'filed'
      : calendared && !calendarStale && verified
        ? 'calendared'
        : verified
          ? 'verified'
          : calculated || attorneyDate
            ? 'calculated'
            : 'uncalculated'

  const outcome = resolved || filed
  return {
    stage,
    calculatedDate: calculated,
    effectiveDate,
    dateSource,
    verified,
    needsReverification,
    calendared,
    calendarStale,
    filed,
    resolved,
    outcomeNeedsAttorney: Boolean(outcome && outcome.role !== 'attorney'),
  }
}

/**
 * The limitations deadline as the Deadlines board shows it, or null once suit
 * is filed or the claim resolved. An attorney's verified or corrected date wins
 * over the rules' date.
 */
export function solDeadlineEntry(
  life: SolLifecycle,
  rules: { status: string; expiresAt?: Date | null; daysRemaining?: number | null; rule?: { notes?: string | null } | null },
  now = new Date(),
): { dueDate: Date; daysRemaining: number; note: string | null } | null {
  if (life.stage === 'filed' || life.stage === 'resolved') return null
  const attorneyDate = life.dateSource === 'verified' || life.dateSource === 'corrected' ? life.effectiveDate : null
  const dueDate = attorneyDate ?? (rules.status !== 'unknown' ? rules.expiresAt ?? null : null)
  if (!dueDate) return null
  const daysRemaining = attorneyDate
    ? Math.ceil((attorneyDate.getTime() - now.getTime()) / 86_400_000)
    : rules.daysRemaining ?? Math.ceil((dueDate.getTime() - now.getTime()) / 86_400_000)
  const note = life.needsReverification
    ? 'Case facts changed since the attorney verified this date; re-verify.'
    : attorneyDate
      ? `${life.dateSource === 'corrected' ? 'Corrected' : 'Verified'} by ${life.verified?.by || 'attorney'}`
      : rules.rule?.notes || null
  return { dueDate, daysRemaining, note }
}

export async function loadSolEvents(assessmentId: string): Promise<SolEvent[]> {
  return (prisma as any).caseSolEvent
    .findMany({ where: { assessmentId }, orderBy: { createdAt: 'asc' } })
    .catch(() => [])
}

export async function recordSolEvent(assessmentId: string, event: Omit<SolEvent, 'createdAt'>): Promise<SolEvent> {
  return (prisma as any).caseSolEvent.create({
    data: {
      assessmentId,
      kind: event.kind,
      solDate: toDate(event.solDate),
      previousSolDate: toDate(event.previousSolDate),
      basis: event.basis ?? null,
      reason: event.reason ?? null,
      actorId: event.actorId ?? null,
      actorName: event.actorName ?? null,
      actorRole: event.actorRole,
    },
  })
}

/**
 * Record what the rules say now, if it differs from the last calculation.
 * Facts change (incident date, venue, discovery, date of birth); each change
 * that moves the date leaves a row, and flags an attorney's earlier
 * verification for another look.
 */
export async function syncSolCalculation(assessmentId: string): Promise<SolLifecycle> {
  const [assessment, events] = await Promise.all([
    prisma.assessment
      .findUnique({ where: { id: assessmentId }, select: { facts: true, claimType: true, venueState: true, venueCounty: true } })
      .catch(() => null),
    loadSolEvents(assessmentId),
  ])
  let state = foldSolEvents(events)
  if (!assessment) return state
  let facts: Record<string, unknown> = {}
  try {
    facts = assessment.facts ? JSON.parse(assessment.facts) : {}
  } catch {
    facts = {}
  }
  const derived = deriveSOLStatusFromFacts({
    facts,
    claimType: assessment.claimType,
    venueState: assessment.venueState,
    venueCounty: (assessment as any).venueCounty,
  })
  if (!derived.expiresAt || day(derived.expiresAt) === day(state.calculatedDate)) return state
  const event = await recordSolEvent(assessmentId, {
    kind: 'calculated',
    solDate: derived.expiresAt,
    previousSolDate: state.calculatedDate,
    basis: JSON.stringify({
      state: assessment.venueState,
      claimType: assessment.claimType,
      years: derived.rule?.years ?? null,
      appliedDateType: derived.appliedDateType ?? null,
      ruleNotes: derived.rule?.notes ?? null,
    }),
    actorRole: 'system',
    actorName: 'SOL rules',
  }).catch((error: any) => {
    logger.warn('Recording SOL calculation failed', { assessmentId, error: error?.message })
    return null
  })
  if (event) state = foldSolEvents([...events, event])
  return state
}

/** Open SOL tasks for a case (the docketed deadline). */
export async function openSolTasks(assessmentId: string) {
  return prisma.caseTask.findMany({
    where: {
      assessmentId,
      mergedIntoId: null,
      status: { in: ['open', 'in_progress'] },
      OR: [{ deadlineType: 'sol' }, { taskType: 'statute' }],
    },
    select: { id: true, title: true, notes: true, dueDate: true },
  })
}

/** Move the docketed SOL task to the date now in force. System write; the SOL history holds the why. */
export async function applySolDateToTasks(assessmentId: string, date: Date, note: string): Promise<string[]> {
  const tasks = await openSolTasks(assessmentId)
  for (const task of tasks) {
    if (day(task.dueDate) === day(date)) continue
    await prisma.caseTask.update({
      where: { id: task.id },
      data: { dueDate: date, notes: `${task.notes || ''}\n${note}`.trim() },
    })
  }
  return tasks.map((t) => t.id)
}

/**
 * Suit filed or the claim resolved. An attorney's record retires the SOL task;
 * a staff record leaves it open with a note, for an attorney to confirm.
 */
export async function recordSolOutcome(
  assessmentId: string,
  outcome: { kind: 'filed' | 'resolved'; actorRole: SolActorRole; actorId?: string | null; actorName?: string | null; reason?: string | null },
): Promise<SolLifecycle> {
  const events = await loadSolEvents(assessmentId)
  const before = foldSolEvents(events)
  const already = outcome.kind === 'filed' ? before.filed : before.resolved
  if (!already || (already.role !== 'attorney' && outcome.actorRole === 'attorney')) {
    events.push(await recordSolEvent(assessmentId, { ...outcome }))
  }
  const after = foldSolEvents(events)
  const label = outcome.kind === 'filed' ? 'Suit filed' : 'Claim resolved without suit'
  const who = outcome.actorName || (outcome.actorRole === 'attorney' ? 'an attorney' : 'staff')
  for (const task of await openSolTasks(assessmentId)) {
    if (outcome.actorRole === 'attorney') {
      await prisma.caseTask.updateMany({
        where: { id: task.id, status: { in: ['open', 'in_progress'] } },
        data: {
          status: 'done',
          completedAt: new Date(),
          notes: `${task.notes || ''}\nDeadline satisfied — ${label.toLowerCase()} (recorded by ${who}).`.trim(),
        },
      })
    } else if (!String(task.notes || '').includes(`${label} — recorded by`)) {
      await prisma.caseTask.update({
        where: { id: task.id },
        data: { notes: `${task.notes || ''}\n${label} — recorded by ${who}. An attorney must confirm before this deadline is retired.`.trim() },
      })
    }
  }
  return after
}
