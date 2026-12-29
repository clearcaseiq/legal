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
 * retiring the deadline are the attorney's. A filing or resolution recorded by
 * anyone else (staff, or the system when a case is closed) is only a report:
 * the deadline stays live until an attorney confirms it.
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
  /** Attorney-confirmed filing. Only this, or `resolved`, retires the deadline. */
  filed: Stamp | null
  /** Attorney-confirmed resolution without suit. */
  resolved: Stamp | null
  /** A filing or resolution reported by someone other than an attorney, not yet confirmed. */
  reportedOutcome: (Stamp & { kind: 'filed' | 'resolved' }) | null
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
  let reported: SolLifecycle['reportedOutcome'] = null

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
      case 'resolved':
        if (stamp.role !== 'attorney') {
          if (!(e.kind === 'filed' ? filed : resolved)) reported = { ...stamp, kind: e.kind }
        } else {
          if (e.kind === 'filed') filed = stamp
          else resolved = stamp
          reported = null
        }
        break
      case 'reopened':
        // The case came back; the resolution stays in the history but no longer retires the deadline.
        resolved = null
        if (reported?.kind === 'resolved') reported = null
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
    reportedOutcome: reported,
    outcomeNeedsAttorney: Boolean(reported),
  }
}

/**
 * The limitations deadline as the Deadlines board shows it, or null once suit
 * is filed or the claim resolved. An attorney's verified or corrected date wins
 * over the rules' date.
 */
export function solDeadlineEntry(
  life: SolLifecycle,
  rules: {
    status: string
    expiresAt?: Date | null
    earliestAt?: Date | null
    daysRemaining?: number | null
    rule?: { notes?: string | null } | null
  },
  now = new Date(),
): { dueDate: Date; daysRemaining: number; note: string | null; attorneyDated: boolean } | null {
  if (life.stage === 'filed' || life.stage === 'resolved') return null
  const attorneyDate = life.dateSource === 'verified' || life.dateSource === 'corrected' ? life.effectiveDate : null
  const rulesDate = rules.status !== 'unknown' ? docketDate(rules) : null
  const dueDate = attorneyDate ?? rulesDate
  if (!dueDate) return null
  const daysRemaining =
    !attorneyDate && rules.expiresAt && dueDate.getTime() === rules.expiresAt.getTime() && rules.daysRemaining != null
      ? rules.daysRemaining
      : Math.ceil((dueDate.getTime() - now.getTime()) / 86_400_000)
  const note = life.reportedOutcome
    ? `${life.reportedOutcome.kind === 'filed' ? 'Suit filed' : 'Claim resolved'} reported by ${life.reportedOutcome.by || 'staff'}; an attorney must confirm before the deadline is retired.`
    : life.needsReverification
      ? 'Case facts changed since the attorney verified this date; re-verify.'
      : attorneyDate
        ? `${life.dateSource === 'corrected' ? 'Corrected' : 'Verified'} by ${life.verified?.by || 'attorney'}`
        : rules.rule?.notes || null
  return { dueDate, daysRemaining, note, attorneyDated: Boolean(attorneyDate) }
}

/** The rules' date to docket: the earliest plausible reading, so an attorney only ever moves it later. */
export function docketDate(rules: { expiresAt?: Date | null; earliestAt?: Date | null }): Date | null {
  const { expiresAt, earliestAt } = rules
  if (earliestAt && (!expiresAt || earliestAt < expiresAt)) return earliestAt
  return expiresAt ?? null
}

/**
 * Serialize SOL writes for one case across API processes. Two attorneys
 * correcting at once would otherwise both read the same "previous" date, and
 * their task updates could land in the opposite order from their events.
 */
export async function withSolLock<T>(assessmentId: string, fn: () => Promise<T>): Promise<T> {
  const client = prisma as any
  if (typeof client.$transaction !== 'function') return fn()
  return client.$transaction(
    async (tx: any) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sol:${assessmentId}`}))`
      return fn()
    },
    { maxWait: 20_000, timeout: 30_000 },
  )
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
  const calculated = docketDate(derived)
  if (!calculated || day(calculated) === day(state.calculatedDate)) return state
  const event = await recordSolEvent(assessmentId, {
    kind: 'calculated',
    solDate: calculated,
    previousSolDate: state.calculatedDate,
    basis: JSON.stringify({
      state: assessment.venueState,
      claimType: assessment.claimType,
      years: derived.rule?.years ?? null,
      latestReading: derived.expiresAt && derived.expiresAt.getTime() !== calculated.getTime() ? derived.expiresAt.toISOString() : null,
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

type SolActor = { actorRole: SolActorRole; actorId?: string | null; actorName?: string | null }

/**
 * An attorney verifying or correcting the date. Runs under the case's SOL lock;
 * `previousSolDate` is read inside it, and the docketed task is moved to the
 * date the whole history now gives, not merely the one this request asked for.
 */
export async function amendSolDate(
  assessmentId: string,
  change: { kind: 'verified' | 'corrected'; solDate: Date; reason?: string | null; basis?: string | null } & SolActor,
): Promise<SolLifecycle> {
  return withSolLock(assessmentId, async () => {
    const events = await loadSolEvents(assessmentId)
    const before = foldSolEvents(events)
    const { kind, solDate, reason, basis, ...actor } = change
    events.push(
      await recordSolEvent(assessmentId, {
        kind,
        solDate,
        previousSolDate: before.effectiveDate,
        reason: reason ?? null,
        basis: basis ?? null,
        ...actor,
      }),
    )
    const after = foldSolEvents(events)
    if (after.effectiveDate) {
      const who = actor.actorName || 'an attorney'
      const note =
        kind === 'verified'
          ? `Limitations date verified by ${who}: ${day(after.effectiveDate)}.`
          : `Limitations date corrected by ${who} from ${day(before.effectiveDate) ?? 'none'} to ${day(after.effectiveDate)}: ${reason}`
      await applySolDateToTasks(assessmentId, after.effectiveDate, note)
    }
    return after
  })
}

/**
 * Suit filed or the claim resolved. Only an attorney's record retires the
 * deadline and closes the SOL task. Anyone else's (staff, or the system when a
 * case is closed) is a report: the task stays open with a note, and monitoring
 * continues until an attorney confirms.
 */
export async function recordSolOutcome(
  assessmentId: string,
  outcome: { kind: 'filed' | 'resolved'; reason?: string | null } & SolActor,
): Promise<SolLifecycle> {
  return withSolLock(assessmentId, () => recordSolOutcomeLocked(assessmentId, outcome))
}

async function recordSolOutcomeLocked(
  assessmentId: string,
  outcome: { kind: 'filed' | 'resolved'; reason?: string | null } & SolActor,
): Promise<SolLifecycle> {
  const events = await loadSolEvents(assessmentId)
  const before = foldSolEvents(events)
  const confirmed = outcome.kind === 'filed' ? before.filed : before.resolved
  const alreadyReported = before.reportedOutcome?.kind === outcome.kind
  if (!confirmed && (outcome.actorRole === 'attorney' || !alreadyReported)) {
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

const RETIRED_NOTE_RE = /Deadline satisfied — claim resolved without suit/

/**
 * A closed case came back. Record the reopening, put the SOL task that the
 * resolution closed back on the docket at the date now in force, and return it
 * so the caller can reschedule its reminders. A filing is not undone by
 * reopening: suit was still filed.
 */
export async function restoreSolMonitoring(
  assessmentId: string,
  actor: SolActor,
): Promise<{ lifecycle: SolLifecycle; reopenedTaskIds: string[] }> {
  return withSolLock(assessmentId, async () => {
    const events = await loadSolEvents(assessmentId)
    const before = foldSolEvents(events)
    const hadResolution = Boolean(before.resolved || before.reportedOutcome?.kind === 'resolved')
    if (!hadResolution || before.filed) return { lifecycle: before, reopenedTaskIds: [] }
    events.push(await recordSolEvent(assessmentId, { kind: 'reopened', reason: 'Case reopened', ...actor }))
    const after = foldSolEvents(events)
    const closed = await prisma.caseTask.findMany({
      where: {
        assessmentId,
        mergedIntoId: null,
        status: { in: ['done', 'completed'] },
        OR: [{ deadlineType: 'sol' }, { taskType: 'statute' }],
      },
      select: { id: true, notes: true, dueDate: true },
    })
    const reopenedTaskIds: string[] = []
    for (const task of closed) {
      if (!RETIRED_NOTE_RE.test(String(task.notes || ''))) continue
      const date = after.effectiveDate ?? task.dueDate
      await prisma.caseTask.update({
        where: { id: task.id },
        data: {
          status: 'open',
          completedAt: null,
          dueDate: date,
          notes: `${task.notes || ''}\nCase reopened — limitations deadline back on the docket${date ? ` for ${day(date)}` : ''}.`.trim(),
        },
      })
      reopenedTaskIds.push(task.id)
    }
    return { lifecycle: after, reopenedTaskIds }
  })
}
