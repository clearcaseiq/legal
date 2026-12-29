/**
 * Historical regression: which period applies to an incident in each era, and
 * the exact example dates given to the reviewing attorney. If a date here
 * changes, bump DEADLINE_ENGINE_VERSION and send the packet for review again
 * (docs/p0-deadlines/attorney-review-packet.md).
 */
import { describe, expect, it } from 'vitest'
import { DEADLINE_ENGINE_VERSION, resolveDeadline, type DeadlineInput } from './deadline-engine'

const NOW = new Date('2026-12-21T18:00:00Z')
const day = (d?: Date | null) => d?.toISOString().slice(0, 10) ?? null
const dates = (input: DeadlineInput) => {
  const r = resolveDeadline(input, NOW)
  return [day(r.earliestAt), day(r.expiresAt), day(r.latestAt), day(r.governmentClaim?.dueAt)]
}

describe('period by era', () => {
  it.each<[string, string, string, string]>([
    // Florida: four years through March 24, 2023, then two
    ['FL', 'auto', '2019-06-15', '2023-06-15'],
    ['FL', 'auto', '2022-12-31', '2026-12-31'],
    ['FL', 'slip_and_fall', '2023-03-24', '2027-03-24'],
    ['FL', 'slip_and_fall', '2023-03-25', '2025-03-25'],
    ['FL', 'auto', '2026-01-01', '2028-01-01'],
    // The 2023 change did not touch malpractice
    ['FL', 'medmal', '2022-06-01', '2024-06-01'],
    ['FL', 'medmal', '2024-06-01', '2026-06-01'],
    // Louisiana: one year through July 1, 2024, then two
    ['LA', 'auto', '2019-06-15', '2020-06-15'],
    ['LA', 'auto', '2023-12-31', '2024-12-31'],
    ['LA', 'dog_bite', '2024-06-30', '2025-06-30'],
    ['LA', 'dog_bite', '2024-07-02', '2026-07-02'],
    // The 2024 change did not touch malpractice
    ['LA', 'medmal', '2024-06-01', '2025-06-01'],
    ['LA', 'medmal', '2025-06-01', '2026-06-01'],
    // California: two years throughout, including a leap day
    ['CA', 'auto', '2010-05-01', '2012-05-01'],
    ['CA', 'auto', '2020-02-29', '2022-02-28'],
    ['CA', 'slip_and_fall', '2026-05-01', '2028-05-01'],
  ])('%s %s on %s: %s', (state, claimType, incidentDate, expected) => {
    expect(dates({ state, claimType, incidentDate })[1]).toBe(expected)
  })

  it.each([
    ['the day before Act 176', '2025-07-31', ['2026-07-31', '2026-07-31', '2027-07-31']],
    ['the day Act 176 took effect', '2025-08-01', ['2026-08-01', '2027-08-01', '2027-08-01']],
  ])('Louisiana death on %s', (_label, on, expected) => {
    expect(dates({ state: 'LA', claimType: 'wrongful_death', incidentDate: on, deathDate: on }).slice(0, 3)).toEqual(expected)
  })
})

describe('attorney review packet examples', () => {
  const gov = 'government' as const
  it.each<[number, DeadlineInput, Array<string | null>]>([
    [1, { state: 'FL', claimType: 'auto', incidentDate: '2023-03-24' }, ['2027-03-24', '2027-03-24', '2027-03-24', null]],
    [2, { state: 'FL', claimType: 'auto', incidentDate: '2023-03-25' }, ['2025-03-25', '2025-03-25', '2025-03-25', null]],
    [3, { state: 'FL', claimType: 'auto', incidentDate: '2023-03-15', incidentDateApproximate: true }, ['2025-03-25', '2025-03-25', '2027-03-24', null]],
    [4, { state: 'FL', claimType: 'auto', incidentDate: '2025-05-10', defendantType: gov }, ['2027-05-10', '2027-05-10', '2029-05-10', '2028-05-10']],
    [5, { state: 'FL', claimType: 'medmal', incidentDate: '2024-02-01', discoveryDate: '2025-06-01' }, ['2026-02-01', '2027-06-01', '2031-02-01', null]],
    [6, { state: 'FL', claimType: 'wrongful_death', incidentDate: '2025-03-01', deathDate: '2025-04-15' }, ['2027-03-01', '2027-04-15', '2027-04-15', null]],
    [7, { state: 'FL', claimType: 'product', incidentDate: '2024-06-01' }, ['2026-06-01', '2026-06-01', '2028-06-01', null]],
    [8, { state: 'LA', claimType: 'auto', incidentDate: '2024-06-30' }, ['2025-06-30', '2025-06-30', '2025-06-30', null]],
    [9, { state: 'LA', claimType: 'auto', incidentDate: '2024-07-01' }, ['2025-07-01', '2025-07-01', '2026-07-01', null]],
    [10, { state: 'LA', claimType: 'auto', incidentDate: '2024-07-02' }, ['2026-07-02', '2026-07-02', '2026-07-02', null]],
    [11, { state: 'LA', claimType: 'wrongful_death', incidentDate: '2025-07-01', deathDate: '2025-09-01' }, ['2026-09-01', '2027-07-01', '2027-07-01', null]],
    [12, { state: 'LA', claimType: 'wrongful_death', incidentDate: '2025-05-01', deathDate: '2025-05-10' }, ['2026-05-10', '2026-05-10', '2027-05-01', null]],
    [13, { state: 'LA', claimType: 'medmal', incidentDate: '2024-03-01', discoveryDate: '2026-06-01', birthDate: '2015-01-01' }, ['2025-03-01', '2027-03-01', '2027-03-01', null]],
    [14, { state: 'CA', claimType: 'auto', incidentDate: '2025-08-31', defendantType: gov }, ['2027-08-31', '2027-08-31', '2027-08-31', '2026-02-28']],
    [15, { state: 'CA', claimType: 'medmal', incidentDate: '2025-02-01', discoveryDate: '2025-10-01' }, ['2026-02-01', '2026-10-01', '2028-02-01', null]],
    [16, { state: 'CA', claimType: 'medmal', incidentDate: '2024-05-01', birthDate: '2021-03-15' }, ['2025-05-01', '2029-03-15', '2029-03-15', null]],
    [17, { state: 'CA', claimType: 'auto', incidentDate: '2024-05-01', birthDate: '2012-03-15' }, ['2026-05-01', '2032-03-15', '2032-03-15', null]],
    [18, { claimType: 'auto', incidentDate: '2025-05-01' }, [null, null, null, null]],
  ])('example %i', (_n, input, expected) => {
    expect(dates(input)).toEqual(expected)
  })

  it('matches the version named in the packet', () => {
    expect(DEADLINE_ENGINE_VERSION).toBe('2026-12-21.1')
  })
})
