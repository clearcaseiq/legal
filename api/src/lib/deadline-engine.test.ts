import { describe, expect, it } from 'vitest'
import { addPeriod, deadlineInputFromFacts, resolveDeadline, solTaskFields, type DeadlineInput } from './deadline-engine'

const NOW = new Date('2026-12-21T18:00:00Z')
const run = (input: DeadlineInput) => resolveDeadline(input, NOW)
const day = (date?: Date | null) => date?.toISOString().slice(0, 10) ?? null
const codes = (input: DeadlineInput) => run(input).review.reasons.map((r) => r.code)

describe('calendar arithmetic', () => {
  it.each([
    ['2024-02-29', { years: 2 }, '2026-02-28'],
    ['2026-08-31', { months: 6 }, '2027-02-28'],
    ['2026-01-01', { days: 200 }, '2026-07-20'],
  ])('%s plus %j is %s', (from, period, expected) => {
    expect(addPeriod(from, period)).toBe(expected)
  })

  it('counts a period stated in days exactly (Kansas workers’ compensation)', () => {
    expect(day(run({ state: 'KS', claimType: 'workers', incidentDate: '2026-01-01' }).expiresAt)).toBe('2026-07-20')
  })
})

describe('Florida and Louisiana amendments', () => {
  it.each([
    // [state, claim, incident, expected deadline]
    ['FL', 'auto', '2023-03-23', '2027-03-23'],
    ['FL', 'auto', '2023-03-24', '2027-03-24'],
    ['FL', 'auto', '2023-03-25', '2025-03-25'],
    ['LA', 'auto', '2024-06-30', '2025-06-30'],
    ['LA', 'auto', '2024-07-01', '2025-07-01'],
    ['LA', 'auto', '2024-07-02', '2026-07-02'],
  ])('%s %s on %s expires %s', (state, claimType, incidentDate, expected) => {
    expect(day(run({ state, claimType, incidentDate }).expiresAt)).toBe(expected)
  })

  it('flags the unsettled Louisiana effective date and leaves the two-year reading open', () => {
    const r = run({ state: 'LA', claimType: 'auto', incidentDate: '2024-07-01' })
    expect(day(r.latestAt)).toBe('2026-07-01')
    expect(r.review.reasons.map((x) => x.code)).toContain('amendment_applicability')
  })

  it('uses the shorter period when an approximate date spans an amendment', () => {
    const input = { state: 'FL', claimType: 'auto', incidentDate: '2023-03-15', incidentDateApproximate: true }
    // The change fell mid-month: March 25 is the first two-year day and March
    // 24 the last four-year day, so the month's first and last days are not enough.
    expect(day(run(input).expiresAt)).toBe('2025-03-25')
    expect(day(run(input).earliestAt)).toBe('2025-03-25')
    expect(day(run(input).latestAt!)).toBe('2027-03-24')
    expect(run(input).status).not.toBe('expired')
    expect(codes(input)).toEqual(expect.arrayContaining(['incident_date_approximate', 'amendment_applicability']))
  })
})

describe('wrongful death', () => {
  it('applies Louisiana Act 176 to a death on its effective date and dockets the earlier reading', () => {
    const r = run({ state: 'LA', claimType: 'wrongful_death', incidentDate: '2025-07-01', deathDate: '2025-08-01' })
    expect(day(r.expiresAt)).toBe('2027-07-01')
    expect(day(r.earliestAt)).toBe('2026-08-01')
  })

  it('does not revive a Louisiana claim that prescribed before Act 176', () => {
    const r = run({ state: 'LA', claimType: 'wrongful_death', incidentDate: '2024-01-01', deathDate: '2024-01-10' })
    expect(day(r.expiresAt)).toBe('2025-01-10')
    expect(r.status).toBe('expired')
  })

  it('never calls a death case expired while the date of death is missing', () => {
    const input = { state: 'FL', claimType: 'wrongful_death', incidentDate: '2020-01-01' }
    expect(run(input).status).toBe('expiring_soon')
    expect(codes(input)).toContain('death_date_missing')
  })
})

describe('medical malpractice, repose and minors', () => {
  it.each([
    ['LA', '2023-01-01', '2025-12-01', '2026-01-01'],
    ['CA', '2023-01-01', '2025-12-01', '2026-01-01'],
    ['FL', '2023-01-01', '2026-06-01', '2027-01-01'],
  ])('%s caps a late discovery at the outer limit', (state, incidentDate, discoveryDate, expected) => {
    expect(day(run({ state, claimType: 'medmal', incidentDate, discoveryDate }).expiresAt)).toBe(expected)
  })

  it('gives a Louisiana minor no extra time', () => {
    const base = { state: 'LA', claimType: 'medmal', incidentDate: '2025-06-01' }
    expect(day(run({ ...base, birthDate: '2020-01-01' }).expiresAt)).toBe(day(run(base).expiresAt))
  })

  it('runs a California child under six to the eighth birthday when that is later', () => {
    const r = run({ state: 'CA', claimType: 'medmal', incidentDate: '2024-01-01', birthDate: '2022-05-01' })
    expect(day(r.expiresAt)).toBe('2030-05-01')
  })

  it('tolls an ordinary California injury to age 20, but not against a public entity', () => {
    const base = { state: 'CA', claimType: 'auto', incidentDate: '2022-01-01', birthDate: '2012-05-01' }
    expect(day(run(base).expiresAt)).toBe('2032-05-01')
    expect(day(run({ ...base, defendantType: 'government' }).expiresAt)).toBe('2024-01-01')
  })
})

describe('government claims', () => {
  it.each([
    ['CA', 'auto', '2026-08-31', '2027-02-28'],
    ['FL', 'auto', '2025-01-10', '2028-01-10'],
  ])('%s claim notice', (state, claimType, incidentDate, expected) => {
    expect(day(run({ state, claimType, incidentDate, defendantType: 'government' }).governmentClaim?.dueAt)).toBe(expected)
  })

  it('reads the government answer the quick intake stores', () => {
    const input = deadlineInputFromFacts({ facts: { intakeData: { branch: { defendantType: 'government' } } } })
    expect(input.defendantType).toBe('government')
  })
})

describe('missing or unusable facts give no date', () => {
  it.each<[string, DeadlineInput, string]>([
    ['no state', { claimType: 'auto', incidentDate: '2026-01-01' }, 'jurisdiction_missing'],
    ['a foreign state', { state: 'Ontario', claimType: 'auto', incidentDate: '2026-01-01' }, 'jurisdiction_missing'],
    ['an unsupported claim', { state: 'CA', claimType: 'tax_lien', incidentDate: '2026-01-01' }, 'claim_type_unsupported'],
    ['no incident date', { state: 'CA', claimType: 'auto' }, 'incident_date_missing'],
    ['an impossible date', { state: 'CA', claimType: 'auto', incidentDate: '2026-02-30' }, 'incident_date_invalid'],
    ['a future date', { state: 'CA', claimType: 'auto', incidentDate: '2027-01-01' }, 'incident_date_invalid'],
  ])('%s', (_label, input, code) => {
    const r = run(input)
    expect(r.status).toBe('unknown')
    expect(r.expiresAt).toBeUndefined()
    expect(r.review.reasons[0].code).toBe(code)
  })

  it('flags two different recorded states', () => {
    expect(codes({ state: 'CA', otherState: 'NV', claimType: 'auto', incidentDate: '2026-01-01' })).toContain('jurisdiction_conflict')
  })
})

describe('protecting the claimant', () => {
  it('always asks for attorney review while no rule is approved', () => {
    expect(codes({ state: 'CA', claimType: 'auto', incidentDate: '2026-01-01', defendantType: 'private' })).toEqual(['attorney_review_pending'])
  })

  it('dockets the earliest reading and names the later one', () => {
    const sol = run({ state: 'CA', claimType: 'auto', incidentDate: '2026-01-01', birthDate: '2015-05-01' })
    const task = solTaskFields(sol as Parameters<typeof solTaskFields>[0])
    expect(day(task.dueDate)).toBe('2028-01-01')
    expect(task.notes).toContain('May 1, 2035')
    expect(task.notes).toContain('An attorney must verify')
  })
})
