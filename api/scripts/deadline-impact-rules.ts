/**
 * How the production impact assessment judges one case. No input or output, so
 * every rule here is tested in src/deadline-impact-rules.test.ts.
 *
 * Nothing in the result says a claim is expired. Passing every date the software
 * models is not the same as being time-barred: tolling, estoppel, a filed suit
 * and unrecorded facts are all outside the model.
 */
import { addPeriod, deadlineInputFromFacts, deadlineState, resolveDeadline, type DeadlineInput } from '../src/lib/deadline-engine'
import { parseLegalDate } from '../src/lib/legal-date'
import { SOL_RULES, normalizeClaimTypeForSOL } from '../src/lib/solRules'

export type CaseRow = {
  id: string
  claimType: string | null
  venueState: string | null
  claimTypeUnusable: boolean
  venueStateUnusable: boolean
  status: string | null
  manualReviewStatus: string | null
  facts: (Record<string, any> & { unusable?: string[] }) | null
}
export type TaskRow = {
  assessmentId: string
  dueDate: string
  status: string | null
  merged: boolean
  awaitingReview: boolean
  governmentNotice: boolean
}
export type LeadRow = { assessmentId: string; status: string | null; lifecycleState: string | null }
export type IntakeRow = { id: string; venueState: string | null; facts: CaseRow['facts'] }

/** Most urgent first. The first four go to an attorney the same day. */
export const PRIORITIES = [
  'possibly_missed',
  'due_within_30_days',
  'possible_incorrect_rejection',
  'all_modeled_dates_passed',
  'due_within_90_days',
  'cannot_calculate',
  'due_within_a_year',
  'later',
] as const
export type Priority = (typeof PRIORITIES)[number]
export const needsAttorneyToday = (p: Priority) => PRIORITIES.indexOf(p) <= PRIORITIES.indexOf('all_modeled_dates_passed')

const day = (d?: Date | null) => d?.toISOString().slice(0, 10) ?? null
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000)
const sorted = (values: string[]) => [...new Set(values)].sort()

/** True of most cases, so on their own they do not make a case a discrepancy. */
const ROUTINE = new Set([
  'public_entity_status_unknown',
  'government_notice_date_passed_if_public_entity',
  'no_active_deadline_task',
  'oneYear_calculator_too_early',
  'twoYear_calculator_too_early',
])

export type TaskState = 'active' | 'completed' | 'superseded' | 'awaiting_review'
/** An unrecognised status counts as active, so a live date is never overlooked. */
export function taskState(t: Pick<TaskRow, 'status' | 'merged' | 'awaitingReview'>): TaskState {
  if (t.merged || ['superseded', 'cancelled', 'canceled', 'deleted'].includes(t.status ?? '')) return 'superseded'
  if (['done', 'completed', 'complete', 'closed'].includes(t.status ?? '')) return 'completed'
  return t.awaitingReview ? 'awaiting_review' : 'active'
}

/**
 * What the software in production shows today, reproduced from commit e3e53f4,
 * including its California default and its use of the current table for every
 * incident year.
 */
export function previousDates(input: DeadlineInput) {
  const incident = input.incidentDate ? new Date(input.incidentDate) : null
  if (!incident || Number.isNaN(incident.getTime())) {
    return { intake: null, routingGate: null, oneYear: null, twoYear: null }
  }
  const addYears = (from: Date, years: number) => {
    const whole = Math.trunc(years)
    const result = new Date(from)
    result.setUTCFullYear(result.getUTCFullYear() + whole)
    if (years !== whole) result.setUTCMonth(result.getUTCMonth() + Math.round((years - whole) * 12))
    return result
  }
  const claim = normalizeClaimTypeForSOL(input.claimType || '')
  const rule = SOL_RULES[String(input.state || 'CA').toUpperCase()]?.[claim]

  let gate: Date | null = null
  if (rule) {
    const discovery = input.discoveryDate ? new Date(input.discoveryDate) : null
    gate = addYears(rule.discoveryRule && discovery && discovery > incident ? discovery : incident, rule.years)
    const birth = input.birthDate ? new Date(input.birthDate) : null
    if (rule.minorTolling && birth && incident < addYears(birth, 18)) {
      const tolled = addYears(addYears(birth, 18), rule.years)
      if (tolled > gate) gate = tolled
    }
  }
  return {
    /** Shown to the claimant during intake and on the results page. */
    intake: input.state && rule ? day(addYears(incident, rule.years)) : null,
    /** Used to refuse routing and to withdraw offers. */
    routingGate: day(gate),
    /** Attorney lead-quality screen: 365 days in every state. */
    oneYear: day(new Date(incident.getTime() + 365 * 86_400_000)),
    /** Attorney workstream screen: 730 days in every state. */
    twoYear: day(new Date(incident.getTime() + 730 * 86_400_000)),
  }
}

function modeled(input: DeadlineInput, now: Date) {
  const result = resolveDeadline(input, now)
  return {
    result,
    earliest: day(result.earliestAt),
    applied: day(result.expiresAt),
    latest: day(result.latestAt),
    /** The engine's own label is 'expired'; it is not repeated in the report. */
    allPassed: result.status === 'expired',
    notice: day(result.governmentClaim?.dueAt),
  }
}

export function assessCase(
  a: CaseRow,
  tasks: TaskRow[],
  leads: LeadRow[],
  rejectedForDeadline: boolean,
  now: Date = new Date(),
) {
  const today = now.toISOString().slice(0, 10)
  const input = deadlineInputFromFacts({ facts: a.facts, claimType: a.claimType, venueState: a.venueState })
  const { result, earliest, applied, latest, allPassed, notice } = modeled(input, now)
  const state = deadlineState(input.state)
  const claim = normalizeClaimTypeForSOL(input.claimType || '')
  const parsed = parseLegalDate(input.incidentDate)
  const incidentDay = parsed.status === 'valid' ? parsed.day : null
  const previous = previousDates(input)
  const reasons: string[] = []

  // Recorded facts
  if (!a.facts) reasons.push('facts_unreadable')
  const unusable = [
    ...(a.facts?.unusable ?? []),
    ...(a.claimTypeUnusable ? ['claimType column'] : []),
    ...(a.venueStateUnusable ? ['venueState column'] : []),
  ]
  if (unusable.length) reasons.push('recorded_value_unusable')
  if (!state) reasons.push('jurisdiction_missing_or_unknown')

  // Law
  if (state === 'LA' && incidentDay && incidentDay <= '2024-07-01' && claim !== 'medmal') reasons.push('louisiana_historical_prescription')
  if (state === 'FL' && incidentDay && incidentDay <= '2023-03-24' && claim !== 'medmal') reasons.push('florida_pre_2023_negligence')
  if (claim === 'medmal') reasons.push('medmal_discovery_minor_or_repose')
  if (claim === 'wrongful_death') reasons.push('wrongful_death_accrual')

  // Dates people have been shown. "Too late" is the dangerous direction.
  for (const [name, shown] of Object.entries(previous)) {
    if (!shown || !earliest || !applied) continue
    if (shown > earliest) reasons.push(`${name}_calculator_too_late`)
    else if (shown < earliest) reasons.push(`${name}_calculator_too_early`)
  }

  // Docket
  const inState = (s: TaskState, government: boolean) =>
    sorted(tasks.filter((t) => taskState(t) === s && t.governmentNotice === government).map((t) => t.dueDate))
  const docket = {
    active: inState('active', false),
    completed: inState('completed', false),
    superseded: inState('superseded', false),
    awaitingReview: inState('awaiting_review', false),
  }
  const noticeDocket = {
    active: inState('active', true),
    completed: inState('completed', true),
    superseded: inState('superseded', true),
    awaitingReview: inState('awaiting_review', true),
  }
  const lateOnDocket = Boolean(earliest && docket.active.some((d) => d > earliest))
  if (!docket.active.length) reasons.push('no_active_deadline_task')
  if (docket.active.length > 1) reasons.push('conflicting_active_deadlines')
  if (lateOnDocket) reasons.push('active_deadline_later_than_earliest')
  if (earliest && docket.active.some((d) => d < earliest)) reasons.push('active_deadline_earlier_than_earliest')
  if (earliest && docket.completed.some((d) => d > earliest)) reasons.push('completed_deadline_later_than_earliest')

  // Government notice
  const government = input.defendantType === 'government'
  /** Nobody recorded whether a public entity is involved, so show what would apply. */
  const noticeIfPublic = government ? null : modeled({ ...input, defendantType: 'government' }, now).notice
  let lateNoticeOnDocket = false
  if (government) {
    reasons.push('government_defendant')
    if (!notice) reasons.push('government_notice_rule_not_modeled')
    else {
      lateNoticeOnDocket = noticeDocket.active.some((d) => d > notice)
      if (notice < today) reasons.push('government_notice_date_passed')
      if (lateNoticeOnDocket) reasons.push('government_notice_docketed_late')
      if (!noticeDocket.active.length) {
        reasons.push(noticeDocket.completed.length ? 'government_notice_task_completed_confirm_filed' : 'government_notice_not_docketed')
      }
    }
  } else {
    reasons.push('public_entity_status_unknown')
    if (noticeIfPublic && noticeIfPublic < today) reasons.push('government_notice_date_passed_if_public_entity')
    else if (noticeIfPublic && daysBetween(today, noticeIfPublic) <= 30) reasons.push('government_notice_due_within_30_days_if_public_entity')
  }

  // Turned away. Every lead is considered, so row order cannot change the answer.
  const leadStates = leads.map((l) => `${l.status ?? 'unknown'}/${l.lifecycleState ?? 'unknown'}`).sort()
  if (leads.length > 1) reasons.push('multiple_leads')
  const turnedAway =
    a.manualReviewStatus === 'rejected' ||
    leads.some((l) => ['rejected', 'declined'].includes(l.status ?? '') || l.lifecycleState === 'not_routable_yet')
  const shownExpired = [previous.intake, previous.routingGate].some((d) => d && d < today)
  if (rejectedForDeadline) reasons.push('rejected_for_expired_deadline')
  const incorrectRejection = !allPassed && (rejectedForDeadline || (shownExpired && (turnedAway || !leads.length)))
  if (incorrectRejection) reasons.push('possible_incorrect_rejection')
  if (allPassed) reasons.push('all_modeled_dates_passed')

  const discrepancy = reasons.some((r) => !ROUTINE.has(r))
  if (result.review.required) reasons.push('attorney_verification_required')

  const dates = [earliest, applied, latest, notice].filter((d): d is string => Boolean(d)).sort()
  const nextOpen = dates.find((d) => d >= today) ?? null
  const daysLeft = nextOpen ? daysBetween(today, nextOpen) : null
  const somePassed = dates.some((d) => d < today)

  // No date can be worked out, but the shortest period in most states is one year.
  const undatedAndOld = !dates.length && Boolean(incidentDay && addPeriod(incidentDay, { years: 1 }) < today)
  if (undatedAndOld) reasons.push('older_than_one_year_with_no_calculable_date')

  let priority: Priority
  if (undatedAndOld || (somePassed && (!allPassed || lateOnDocket || lateNoticeOnDocket))) priority = 'possibly_missed'
  else if (daysLeft !== null && daysLeft <= 30) priority = 'due_within_30_days'
  else if (incorrectRejection) priority = 'possible_incorrect_rejection'
  else if (allPassed) priority = 'all_modeled_dates_passed'
  else if (daysLeft === null) priority = 'cannot_calculate'
  else if (daysLeft <= 90) priority = 'due_within_90_days'
  else priority = daysLeft <= 365 ? 'due_within_a_year' : 'later'

  return {
    caseId: a.id,
    priority,
    attorneyToday: needsAttorneyToday(priority),
    /** False when the only reason is that no attorney has verified the date yet. */
    discrepancy,
    nextOpenDate: nextOpen,
    daysLeft,
    state,
    claimType: input.claimType || null,
    incidentDate: incidentDay,
    assessmentStatus: a.status,
    manualReview: a.manualReviewStatus,
    leads: leadStates,
    docket,
    previouslyShown: previous,
    provisional: { earliest, applied, latest, latestIsOpen: result.latestAt === null, rule: result.ruleId ?? null },
    governmentNotice: {
      due: notice,
      dueIfPublicEntity: noticeIfPublic,
      docket: noticeDocket,
    },
    unusableFields: unusable,
    reasons,
    attorneyMustConfirm: result.review.reasons.map((r) => r.code),
  }
}
export type CaseResult = ReturnType<typeof assessCase>

/**
 * Someone who stopped before a case was saved, after the old intake would have
 * shown their deadline as passed while a modeled date is still open.
 */
export function assessIntake(row: IntakeRow, now: Date = new Date()) {
  const today = now.toISOString().slice(0, 10)
  const input = deadlineInputFromFacts({ facts: row.facts, venueState: row.venueState })
  // Intake falls back to a general injury claim when no type was matched.
  input.claimType ||= 'other_pi'
  const shown = previousDates(input).intake
  const { earliest, applied, latest, allPassed, result } = modeled(input, now)
  if (!shown || shown >= today || result.status === 'unknown' || allPassed) return null
  const nextOpen = [earliest, applied, latest].filter((d): d is string => Boolean(d) && d! >= today).sort()[0] ?? null
  return { intakeId: row.id, state: deadlineState(input.state), shownAsExpired: shown, nextOpenDate: nextOpen, provisional: { earliest, applied, latest } }
}
export type IntakeResult = NonNullable<ReturnType<typeof assessIntake>>

export function buildReport(cases: CaseResult[], intakes: IntakeResult[], scanned: { cases: number; intakes: number }, now = new Date()) {
  const count = (values: string[]) =>
    values.reduce<Record<string, number>>((all, k) => ({ ...all, [k]: (all[k] ?? 0) + 1 }), {})
  const byDate = (a: string | null, b: string | null) => (a ?? '9999').localeCompare(b ?? '9999')
  const ordered = [...cases].sort(
    (x, y) =>
      PRIORITIES.indexOf(x.priority) - PRIORITIES.indexOf(y.priority) ||
      byDate(x.nextOpenDate, y.nextOpenDate) ||
      x.caseId.localeCompare(y.caseId),
  )
  return {
    generatedAt: now.toISOString(),
    note: 'Provisional. No date here is attorney-verified, and no case here has been found to be time-barred.',
    scanned,
    summary: {
      attorneyToday: ordered.filter((c) => c.attorneyToday).length,
      withDiscrepancy: ordered.filter((c) => c.discrepancy).length,
      verificationOnly: ordered.filter((c) => !c.discrepancy).length,
      unfinishedIntakesPossiblyTurnedAway: intakes.length,
      byPriority: count(ordered.map((c) => c.priority)),
      byReason: count(ordered.flatMap((c) => c.reasons)),
    },
    cases: ordered,
    unfinishedIntakes: [...intakes].sort((x, y) => byDate(x.nextOpenDate, y.nextOpenDate) || x.intakeId.localeCompare(y.intakeId)),
  }
}
