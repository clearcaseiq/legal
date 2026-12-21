import { describe, expect, it } from 'vitest'
import { parseWageVerification, wageBreakdownFromFiles } from './demand-wage-loss'

const SHIFTS =
  'Employer Wage Verification. Rate of pay: $38.50 per hour. Full shifts missed (10 hours each): 03/02/2026, 03/03/2026, 03/04/2026. Hours: 30. Partial absences for therapy (3 hours each): 03/10/2026, 03/12/2026. Hours: 6. Total hours lost: 36 Total wages lost: 36 hours x $38.50 = $1,386.00 Paid leave used: None.'

describe('parseWageVerification', () => {
  it('reads the rate, each group of missed shifts and the total, and checks the arithmetic', () => {
    const w = parseWageVerification(SHIFTS)!
    expect(w).toMatchObject({ rate: 38.5, rateUnit: 'hour', totalUnits: 36, total: 1386, reconciles: true, problems: [] })
    expect(w.segments).toEqual([
      { label: 'Full shifts missed', dates: ['2026-03-02', '2026-03-03', '2026-03-04'], unitsEach: 10, units: 30 },
      { label: 'Partial absences for therapy', dates: ['2026-03-10', '2026-03-12'], unitsEach: 3, units: 6 },
    ])
  })

  it('does not reconcile a document whose figures do not add up', () => {
    const w = parseWageVerification(SHIFTS.replace('$1,386.00', '$1,486.00'))!
    expect(w.reconciles).toBe(false)
    expect(w.problems.join(' ')).toMatch(/36 hours x \$38\.50 is \$1,386\.00, not \$1,486\.00/)
  })

  it('catches a group whose hours do not match its dates', () => {
    const w = parseWageVerification(SHIFTS.replace('Hours: 30.', 'Hours: 40.'))!
    expect(w.reconciles).toBe(false)
    expect(w.problems.join(' ')).toMatch(/Full shifts missed/)
  })

  it('reads a daily rate', () => {
    const w = parseWageVerification('Daily rate: $240.00 per day. Total days missed: 5. Total wages lost: $1,200.00.')!
    expect(w).toMatchObject({ rate: 240, rateUnit: 'day', totalUnits: 5, total: 1200, reconciles: true })
  })

  it('returns nothing for a page with no rate or no total', () => {
    expect(parseWageVerification('The client missed work after the accident.')).toBeNull()
    expect(parseWageVerification('Rate of pay: $20.00 per hour.')).toBeNull()
  })
})

describe('wageBreakdownFromFiles', () => {
  it('uses only the employer verification, with its file for citation', () => {
    const w = wageBreakdownFromFiles([
      { id: 'f-journal', category: 'correspondence', ocrText: 'I lost $5,000 in wages.' },
      { id: 'f-wages', category: 'wage_verification', ocrText: SHIFTS },
    ])
    expect(w).toMatchObject({ fileId: 'f-wages', page: null, total: 1386 })
  })

  it('finds no breakdown without a wage verification', () => {
    expect(wageBreakdownFromFiles([{ id: 'f-pay', category: 'other', ocrText: SHIFTS }])).toBeNull()
  })
})
