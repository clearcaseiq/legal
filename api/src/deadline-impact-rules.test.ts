import { describe, expect, it } from 'vitest'
import {
  assessCase,
  assessIntake,
  buildReport,
  needsAttorneyToday,
  previousDates,
  taskState,
  type CaseRow,
  type LeadRow,
  type TaskRow,
} from '../scripts/deadline-impact-rules'

const NOW = new Date('2026-12-21T18:00:00Z')

type Facts = { date?: string; state?: string | null; claim?: string; gov?: boolean; birth?: string; review?: string }
const caseRow = ({ date, state = 'CA', claim = 'auto', gov, birth, review }: Facts): CaseRow => ({
  id: 'case',
  claimType: claim,
  venueState: state,
  claimTypeUnusable: false,
  venueStateUnusable: false,
  status: 'completed',
  manualReviewStatus: review ?? null,
  facts: { incident: { date, publicEntity: gov }, plaintiffContext: { dateOfBirth: birth }, unusable: [] },
})
const task = (dueDate: string, over: Partial<TaskRow> = {}): TaskRow => ({
  assessmentId: 'case', dueDate, status: 'open', merged: false, awaitingReview: false, governmentNotice: false, ...over,
})
const lead = (status: string, lifecycleState: string): LeadRow => ({ assessmentId: 'case', status, lifecycleState })
const OFFERED = [lead('submitted', 'routing_active')]
const assess = (facts: Facts, tasks: TaskRow[] = [], leads = OFFERED, rejected = false) =>
  assessCase(caseRow(facts), tasks, leads, rejected, NOW)

describe('cases with no discrepancy', () => {
  it('are still reported for attorney verification', () => {
    const r = assess({ date: '2026-06-01' }, [task('2028-06-01')])
    expect(r.reasons).toContain('attorney_verification_required')
    expect(r.attorneyMustConfirm).toContain('attorney_review_pending')
    expect(r).toMatchObject({ discrepancy: false, priority: 'later' })
    expect(buildReport([r], [], { cases: 1, intakes: 0 }, NOW).summary).toMatchObject({ verificationOnly: 1, withDiscrepancy: 0 })
  })
})

describe('deadline task states', () => {
  it.each<[string, Partial<TaskRow>, string]>([
    ['open', { status: 'open' }, 'active'],
    ['in progress', { status: 'in_progress' }, 'active'],
    ['an unrecognised status', { status: null }, 'active'],
    ['done', { status: 'done' }, 'completed'],
    ['merged into another task', { status: 'done', merged: true }, 'superseded'],
    ['cancelled', { status: 'cancelled' }, 'superseded'],
    ['not yet approved', { status: 'open', awaitingReview: true }, 'awaiting_review'],
  ])('%s', (_label, over, expected) => {
    expect(taskState(task('2027-01-01', over))).toBe(expected)
  })

  it('judges only active tasks and keeps the rest visible', () => {
    const facts = { state: 'LA', date: '2026-06-01' } // two years: 2028-06-01
    const old = [task('2029-06-01', { status: 'done' }), task('2030-06-01', { merged: true })]
    const r = assess(facts, [...old, task('2028-06-01')])
    expect(r.docket).toEqual({ active: ['2028-06-01'], completed: ['2029-06-01'], superseded: ['2030-06-01'], awaitingReview: [] })
    expect(r.reasons).not.toContain('active_deadline_later_than_earliest')
    expect(r.reasons).toContain('completed_deadline_later_than_earliest')
    expect(assess(facts, old).reasons).toContain('no_active_deadline_task')
  })

  it('flags two different active dates', () => {
    expect(assess({ date: '2026-06-01' }, [task('2028-06-01'), task('2027-06-01')]).reasons).toEqual(
      expect.arrayContaining(['conflicting_active_deadlines', 'active_deadline_earlier_than_earliest']),
    )
  })
})

describe('several leads', () => {
  it('gives the same answer in any order and never hides a rejection', () => {
    const leads = [lead('retained', 'engaged'), lead('rejected', 'closed'), lead('submitted', 'routing_active')]
    const facts = { state: 'FL', date: '2023-03-01' }
    const results = [leads, [...leads].reverse(), [leads[1], leads[0], leads[2]]].map((l) => assess(facts, [], l))
    expect(results[1]).toEqual(results[0])
    expect(results[2]).toEqual(results[0])
    expect(results[0].reasons).toEqual(expect.arrayContaining(['multiple_leads', 'possible_incorrect_rejection']))
  })
})

describe('what production shows today', () => {
  it('reproduces the 365-day and 730-day screens and the current-table calculator', () => {
    // 2024 is a leap year, so 365 and 730 days each fall one day short.
    expect(previousDates({ state: 'LA', claimType: 'auto', incidentDate: '2024-01-15' })).toEqual({
      intake: '2026-01-15', routingGate: '2026-01-15', oneYear: '2025-01-14', twoYear: '2026-01-14',
    })
  })

  it('keeps the California default that routing used when no state was recorded', () => {
    expect(previousDates({ state: null, claimType: 'auto', incidentDate: '2025-06-01' })).toMatchObject({ intake: null, routingGate: '2027-06-01' })
  })

  it('says which calculators ran late and which ran early', () => {
    // Louisiana before the amendment is one year; Florida before it is four.
    expect(assess({ state: 'LA', date: '2024-01-15' }).reasons).toEqual(
      expect.arrayContaining(['intake_calculator_too_late', 'twoYear_calculator_too_late', 'oneYear_calculator_too_early']),
    )
    expect(assess({ state: 'FL', date: '2023-03-01' }).reasons).toEqual(
      expect.arrayContaining(['intake_calculator_too_early', 'oneYear_calculator_too_early', 'twoYear_calculator_too_early']),
    )
    // Tennessee is one year, so only the two-year screen is late.
    const tennessee = assess({ state: 'TN', date: '2026-06-01' }).reasons
    expect(tennessee).toContain('twoYear_calculator_too_late')
    expect(tennessee).not.toContain('intake_calculator_too_late')
  })
})

describe('possibly incorrect rejections', () => {
  const live = { state: 'FL', date: '2023-03-01' } // shown as expired 2025-03-01; four years runs to 2027-03-01
  it.each<[string, Facts, LeadRow[], boolean]>([
    ['held at the routing gate', live, [lead('submitted', 'not_routable_yet')], false],
    ['rejected in manual review', { ...live, review: 'rejected' }, OFFERED, false],
    ['never given a lead', live, [], false],
    ['recorded as rejected for the deadline', { date: '2026-06-01' }, OFFERED, true],
  ])('%s', (_label, facts, leads, rejected) => {
    const r = assess(facts, [], leads, rejected)
    expect(r.reasons).toContain('possible_incorrect_rejection')
    expect(r.attorneyToday).toBe(true)
  })

  it('does not flag a rejection when no expired date was shown', () => {
    expect(assess({ date: '2026-06-01' }, [], [lead('rejected', 'closed')]).reasons).not.toContain('possible_incorrect_rejection')
  })

  it('finds unfinished intakes that were shown an expired date in error', () => {
    const intake = (date: string, state = 'FL') => ({ id: 'intake', venueState: state, facts: { incident: { date } } })
    expect(assessIntake(intake('2023-03-01'), NOW)).toMatchObject({ shownAsExpired: '2025-03-01', nextOpenDate: '2027-03-01' })
    expect(assessIntake(intake('2026-06-01'), NOW)).toBeNull()
    expect(assessIntake({ id: 'empty', venueState: null, facts: null }, NOW)).toBeNull()
  })
})

describe('government notice', () => {
  it('is urgent when the notice date has passed, however far off the lawsuit deadline is', () => {
    const r = assess({ date: '2026-05-01', gov: true }, [task('2028-05-01')])
    expect(r.governmentNotice.due).toBe('2026-11-01')
    expect(r.reasons).toEqual(expect.arrayContaining(['government_notice_date_passed', 'government_notice_not_docketed']))
    expect(r.priority).toBe('possibly_missed')
  })

  it('compares the notice with notice tasks, not with the lawsuit task', () => {
    const facts = { date: '2026-09-10', gov: true } // notice due 2027-03-10
    const notice = (due: string, over = {}) => task(due, { governmentNotice: true, ...over })
    const late = assess(facts, [task('2028-09-10'), notice('2027-04-10')])
    expect(late.reasons).toContain('government_notice_docketed_late')
    expect(late.reasons).not.toContain('active_deadline_later_than_earliest')
    expect(assess(facts, [notice('2027-03-10')]).reasons.filter((r) => /notice/.test(r))).toEqual([])
    expect(assess(facts, [notice('2027-03-10', { status: 'done' })]).reasons).toContain('government_notice_task_completed_confirm_filed')
  })

  it('says when no notice rule exists for the state', () => {
    expect(assess({ state: 'LA', date: '2026-06-01', gov: true }).reasons).toContain('government_notice_rule_not_modeled')
  })

  it('shows the notice date when nobody recorded whether a public entity is involved', () => {
    const r = assess({ date: '2026-07-10' })
    expect(r.governmentNotice).toMatchObject({ due: null, dueIfPublicEntity: '2027-01-10' })
    expect(r.reasons).toContain('government_notice_due_within_30_days_if_public_entity')
  })
})

describe('priority', () => {
  it('never says a case is expired, even when every modeled date has passed', () => {
    const r = assess({ date: '2020-01-01' })
    expect(r).toMatchObject({ priority: 'all_modeled_dates_passed', attorneyToday: true, nextOpenDate: null })
    const report = buildReport([r], [], { cases: 1, intakes: 0 }, NOW)
    expect(report.note).toContain('no case here has been found to be time-barred')
    expect(JSON.stringify(report.cases)).not.toMatch(/expired|time.?barred/i)
  })

  it('puts a passed date with a live docket entry first', () => {
    const r = assess({ state: 'LA', date: '2024-03-01' }, [task('2027-03-01')])
    expect(r.reasons).toContain('active_deadline_later_than_earliest')
    expect(r.priority).toBe('possibly_missed')
  })

  it('treats a passed shorter reading as possibly missed while a longer one is open', () => {
    expect(assess({ claim: 'medmal', date: '2025-06-01' }).priority).toBe('possibly_missed')
  })

  it('does not bury an old case whose date cannot be calculated', () => {
    expect(assess({ state: null, date: '2025-06-01' })).toMatchObject({ priority: 'possibly_missed', state: null })
    expect(assess({ state: null, date: '2026-06-01' }).priority).toBe('cannot_calculate')
  })

  it('orders the report by urgency, then by the next open date', () => {
    const cases = [
      assess({ date: '2026-06-01' }),
      assess({ date: '2020-01-01' }),
      assess({ date: '2025-01-10' }),
      assess({ date: '2024-12-28' }),
      assess({ state: 'LA', date: '2024-03-01' }, [task('2027-03-01')]),
    ]
    expect(buildReport(cases, [], { cases: 5, intakes: 0 }, NOW).cases.map((c) => c.priority)).toEqual([
      'possibly_missed', 'due_within_30_days', 'due_within_30_days', 'all_modeled_dates_passed', 'later',
    ])
    expect(needsAttorneyToday('all_modeled_dates_passed')).toBe(true)
    expect(needsAttorneyToday('due_within_90_days')).toBe(false)
  })

  it('reports values that were withheld because they were not a recognised type', () => {
    const row = caseRow({ date: '2026-06-01' })
    const r = assessCase({ ...row, claimTypeUnusable: true, facts: { ...row.facts, unusable: ['birth'] } }, [], [], false, NOW)
    expect(r.reasons).toContain('recorded_value_unusable')
    expect(r.unusableFields).toEqual(['birth', 'claimType column'])
  })
})
