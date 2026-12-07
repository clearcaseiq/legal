import { describe, expect, it } from 'vitest'
import {
  damageInitial,
  damagePayload,
  defendantPayload,
  evidencePayload,
  insurancePayload,
  liabilityPayload,
  medicalEntryPayload,
  medicalStatusPayload,
  numOrNull,
  settlementScenarioInitial,
  settlementScenarioPayload,
  toDateField,
  validateSettlementScenario,
  validateDamage,
  validateLiability,
  validateMedicalEntry,
} from './claimForms'

describe('claim form helpers', () => {
  it('parses money and blanks', () => {
    expect(numOrNull('$1,250.50')).toBe(1250.5)
    expect(numOrNull('')).toBeNull()
    expect(numOrNull('abc')).toBeNull()
    expect(toDateField('2026-03-01T00:00:00.000Z')).toBe('2026-03-01')
    expect(toDateField(null)).toBe('')
  })

  it('builds the liability patch and rejects out-of-range percentages', () => {
    expect(validateLiability({ defendantFaultPct: '120', comparativeNegPct: '' })).toMatch(/between 0 and 100/)
    expect(
      liabilityPayload({ faultPosture: 'clear', defendantFaultPct: '90', comparativeNegPct: '', citationIssuedTo: 'defendant', faultTheory: ' ', notes: 'n', strengthOverride: '' }),
    ).toEqual({ faultPosture: 'clear', defendantFaultPct: 90, comparativeNegPct: 0, citationIssuedTo: 'defendant', faultTheory: null, notes: 'n', strengthOverride: null })
  })

  it('keeps a linked defendant’s insurer link', () => {
    const v = { name: ' Pat ', role: 'driver', faultPct: '', insurerName: 'Typed' }
    expect(defendantPayload(v)).toMatchObject({ name: 'Pat', faultPct: null, insurerName: 'Typed' })
    const linked = defendantPayload(v, { id: 'd1', name: 'Pat', role: 'driver', faultPct: null, insurerName: null, insuranceDetailId: 'ins1', counselName: null, counselFirm: null })
    expect(linked).not.toHaveProperty('insurerName')
  })

  it('clears witness-only evidence fields for other types', () => {
    expect(evidencePayload({ type: 'photos', status: 'received', witnessName: 'Sam', summary: 's', demandExcerpt: 'd' })).toMatchObject({
      witnessName: '',
      summary: '',
      demandExcerpt: '',
    })
  })

  it('validates and shapes medical damages like the web ledger', () => {
    const base = { ...damageInitial(), amount: '1000', paidAmount: '700', adjustedAmount: '400' }
    expect(validateDamage(base)).toMatch(/more than the billed/)
    expect(validateDamage({ ...base, adjustedAmount: '300' })).toBeNull()
    expect(damagePayload({ ...base, adjustedAmount: '300', payer: 'medpay', reason: 'Reduced' }, true)).toEqual({
      category: 'medical',
      description: '',
      amount: 1000,
      billingStatus: null,
      provider: null,
      paidAmount: 700,
      adjustedAmount: 300,
      payer: 'medpay',
      reason: 'Reduced',
    })
    const wages = damagePayload({ ...base, category: 'lost_wages', billingStatus: 'paid' }, false)
    expect(wages).not.toHaveProperty('paidAmount')
    expect(wages.billingStatus).toBeNull()
  })

  it('requires a provider and ordered dates for visits', () => {
    expect(validateMedicalEntry({ provider: '' })).toMatch(/provider/)
    expect(validateMedicalEntry({ provider: 'PT', startDate: '2026-03-02', endDate: '2026-03-01' })).toMatch(/before/)
    expect(medicalEntryPayload({ provider: 'PT', visitType: 'therapy', status: 'ongoing', billedAmount: '', isFuture: false })).toMatchObject({
      provider: 'PT',
      billedAmount: null,
      isFuture: false,
    })
  })

  it('sets MMI and stillTreating from the treatment status', () => {
    expect(medicalStatusPayload({ treatmentStatus: 'mmi', mmi: false })).toMatchObject({ mmi: true, stillTreating: false })
    expect(medicalStatusPayload({ treatmentStatus: 'treating', mmi: false })).toMatchObject({ mmi: false, stillTreating: true })
  })

  it('treats a blank gross as "use the estimate" and checks the fee', () => {
    const initial = settlementScenarioInitial({ gross: 85000, grossIsEstimate: true, contingencyPct: 33.33, feeBasis: 'gross', staffTime: { included: true } })
    expect(initial).toEqual({ grossAmount: '', contingencyPct: '33.33', feeBasis: 'gross', includeStaffTime: true })
    expect(settlementScenarioPayload(initial)).toEqual({ grossAmount: null, contingencyPct: 33.33, feeBasis: 'gross', includeStaffTime: true })
    expect(validateSettlementScenario({ ...initial, contingencyPct: '140' })).toMatch(/0–100/)
  })

  it('sends blank policy fields as null', () => {
    expect(insurancePayload({ carrierName: ' Geico ', coverageType: 'liability', insuredParty: 'defendant', claimStatus: 'open', policyLimit: '$30,000', coverageConfirmed: true })).toMatchObject({
      carrierName: 'Geico',
      policyLimit: 30000,
      policyNumber: null,
      coverageConfirmed: true,
    })
  })
})
