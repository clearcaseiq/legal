import { describe, expect, it } from 'vitest'
import { caseSeverityLevel, meetsMinimumSeverity } from './case-severity-level'

const injury = (extra: Record<string, unknown>) => ({ injuries: [{ bodyParts: [], diagnoses: [], ...extra }] })

const CASES = {
  missing: { claimType: 'auto', injuries: [] },
  missingDescription: injury({}),
  minor: injury({ description: 'minor' }),
  moderate: injury({ description: 'moderate' }),
  serious: injury({ description: 'serious' }),
  selfReportedFracture: injury({ description: 'moderate', diagnoses: ['fracture'] }),
  documentedSprain: { ...injury({ description: 'serious', diagnoses: ['fracture'] }), clinical: { icdCodes: ['S13.4XXA'], cptCodes: [] } },
  documentedFracture: { ...injury({ description: 'moderate' }), clinical: { icdCodes: ['S52.501A'], cptCodes: ['73090'] } },
  documentedSpinalCord: { ...injury({ description: 'serious' }), clinical: { icdCodes: ['S14.109A'], cptCodes: [] } },
  wrongfulDeath: { claimType: 'wrongful_death', injuries: [] },
} as const

describe('caseSeverityLevel', () => {
  it('is unknown, not zero, when nothing structured describes the injury', () => {
    expect(caseSeverityLevel(CASES.missing)).toEqual({ level: null, source: 'unknown', basis: [] })
    expect(caseSeverityLevel(CASES.missingDescription).level).toBeNull()
    expect(caseSeverityLevel(undefined).level).toBeNull()
  })

  it('maps the claimant severity answer', () => {
    expect(caseSeverityLevel(CASES.minor)).toMatchObject({ level: 1, source: 'self_reported' })
    expect(caseSeverityLevel(CASES.moderate)).toMatchObject({ level: 2, source: 'self_reported' })
    expect(caseSeverityLevel(CASES.serious)).toMatchObject({ level: 3, source: 'self_reported' })
  })

  it('counts a named diagnosis as self-reported', () => {
    expect(caseSeverityLevel(CASES.selfReportedFracture)).toEqual({
      level: 3, source: 'self_reported', basis: ['reported diagnosis: fracture'],
    })
  })

  it('lets record codes override what the claimant reported, in either direction', () => {
    expect(caseSeverityLevel(CASES.documentedSprain)).toMatchObject({ level: 1, source: 'documented' })
    expect(caseSeverityLevel(CASES.documentedFracture)).toMatchObject({ level: 3, source: 'documented' })
    expect(caseSeverityLevel(CASES.documentedSpinalCord)).toMatchObject({ level: 4, source: 'documented' })
  })

  it('ignores narrative text, bills and body-region counts', () => {
    const facts = {
      ...injury({ bodyParts: ['neck', 'lower_back', 'shoulder', 'knee', 'hand_wrist'].map((part) => ({ part })) }),
      incident: { narrative: 'Fatal crash, I broke my leg and was paralyzed.' },
      damages: { med_charges: 250000 },
    }
    expect(caseSeverityLevel(facts).level).toBeNull()
  })

  it('treats a scheduled or completed surgery as severe, a recommended one not by itself', () => {
    const withSurgery = (status: string) => ({ ...injury({}), treatment: [{ type: 'surgery_status', status }] })
    expect(caseSeverityLevel(withSurgery('completed')).level).toBe(3)
    expect(caseSeverityLevel(withSurgery('scheduled')).level).toBe(3)
    expect(caseSeverityLevel(withSurgery('recommended')).level).toBeNull()
  })

  it('treats a wrongful death claim as catastrophic', () => {
    expect(caseSeverityLevel(CASES.wrongfulDeath).level).toBe(4)
  })
})

describe('meetsMinimumSeverity across attorney minimums 0-4', () => {
  const table: Array<[keyof typeof CASES, number | null, boolean[]]> = [
    ['missing', null, [true, true, true, true, true]],
    ['minor', 1, [true, true, false, false, false]],
    ['moderate', 2, [true, true, true, false, false]],
    ['selfReportedFracture', 3, [true, true, true, true, false]],
    ['documentedSprain', 1, [true, true, false, false, false]],
    ['documentedFracture', 3, [true, true, true, true, false]],
    ['documentedSpinalCord', 4, [true, true, true, true, true]],
  ]
  for (const [name, level, expected] of table) {
    it(`${name} (level ${level ?? 'unknown'})`, () => {
      const severity = caseSeverityLevel(CASES[name])
      expect(severity.level).toBe(level)
      expect([0, 1, 2, 3, 4].map((min) => meetsMinimumSeverity(severity, min).eligible)).toEqual(expected)
    })
  }

  it('reports unknown severity instead of failing it', () => {
    expect(meetsMinimumSeverity(caseSeverityLevel(CASES.missing), 3)).toEqual({
      eligible: true, unknown: true, reason: 'Injury severity unknown; attorney minimum 3 not evaluated',
    })
  })

  it('names the source when a case falls below the minimum', () => {
    expect(meetsMinimumSeverity(caseSeverityLevel(CASES.documentedSprain), 2).reason).toBe('Case severity 1 (documented) below minimum 2')
  })

  it('applies no minimum for null, undefined or 0', () => {
    const severity = caseSeverityLevel(CASES.minor)
    for (const min of [null, undefined, 0]) expect(meetsMinimumSeverity(severity, min).eligible).toBe(true)
  })
})
