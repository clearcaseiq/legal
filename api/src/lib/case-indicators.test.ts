import { describe, expect, it } from 'vitest'
import { buildCaseIndicators } from './case-indicators'

const BASE_FACTS = {
  claimType: 'auto',
  incident: { date: '2026-01-01' },
  injuries: [{ description: 'moderate', diagnoses: [], fracture: false, tbi: false }],
  treatment: [{ type: 'urgent_care', notes: '' }],
  damages: { med_charges: 7500, intake_med_charges: 7500, wage_loss: 0, intake_wage_loss: 0 },
  intakeData: { initialCare: { timing: 'next_day' }, injuryDetails: { priorInjury: 'none', recoveryStatus: 'improving' } },
}

const RECORDS_FACTS = {
  ...BASE_FACTS,
  evidence: ['medical_records', 'medical_bills'],
  treatment: [
    { type: 'urgent_care', provider: 'From uploaded records', date: '2026-01-03' },
    { type: 'physical_therapy', provider: 'From uploaded records', date: '2026-02-01' },
    { type: 'physical_therapy', provider: 'From uploaded records', date: '2026-05-15' },
  ],
  clinical: { icdCodes: ['S13.4XXA'], cptCodes: [], unrelatedIcdCodes: ['M54.5'] },
  damages: { ...BASE_FACTS.damages, extracted_med_charges: 4200 },
}

const input = (facts: any, evidenceFiles: any[] = []) =>
  ({ claimType: 'auto', venueState: 'CA', venueCounty: 'Los Angeles', facts, evidenceFiles }) as any

const byKey = (list: ReturnType<typeof buildCaseIndicators>) => Object.fromEntries(list.map((i) => [i.key, i]))

describe('case indicators', () => {
  it('states intake answers as self-reported, with no percentages', () => {
    const list = buildCaseIndicators(input(BASE_FACTS), { medicalShareable: true })
    const ind = byKey(list)
    expect(ind.time_to_first_care).toMatchObject({ value: 'Next day', source: 'self_reported' })
    expect(ind.medical_expenses).toMatchObject({ value: '$7,500 reported, no supporting document', source: 'self_reported', attention: true })
    expect(ind.medical_records.source).toBe('self_reported')
    expect(ind.prior_conditions).toMatchObject({ value: 'None reported', source: 'self_reported' })
    expect(ind.recovery).toMatchObject({ value: 'Improving', source: 'self_reported' })
    for (const i of list) expect(i.value).not.toMatch(/%/)
  })

  it('states what records show, and separates reported from documented amounts', () => {
    const ind = byKey(buildCaseIndicators(input(RECORDS_FACTS), { medicalShareable: true }))
    expect(ind.time_to_first_care).toMatchObject({ value: '2 days after the incident', source: 'verified' })
    expect(ind.treatment_span).toMatchObject({ value: '3 dated visits over 4 months', source: 'verified' })
    expect(ind.treatment_gaps).toMatchObject({ value: '1 gap, longest 103 days', attention: true })
    expect(ind.diagnosis).toMatchObject({ value: 'Diagnosis codes in records', source: 'verified' })
    expect(ind.prior_conditions).toMatchObject({ value: 'Records note a condition unrelated to this incident', attention: true })
    expect(ind.medical_expenses).toMatchObject({ value: '$4,200 documented ($7,500 reported)', source: 'verified' })
  })

  it('treats claimant-entered visit dates as self-reported', () => {
    const facts = { ...BASE_FACTS, treatment: [{ type: 'chiropractor', date: '2026-01-10' }, { type: 'chiropractor', date: '2026-02-10' }] }
    const ind = byKey(buildCaseIndicators(input(facts), { medicalShareable: true }))
    expect(ind.time_to_first_care).toMatchObject({ value: '9 days after the incident', source: 'self_reported' })
    expect(ind.treatment_span.source).toBe('self_reported')
  })

  it('shows nothing read from records without HIPAA authorization', () => {
    const list = buildCaseIndicators(input(RECORDS_FACTS), { medicalShareable: false })
    const ind = byKey(list)
    expect(ind.diagnosis).toMatchObject({ source: 'withheld', value: 'Available after HIPAA authorization' })
    expect(ind.treatment_span.source).toBe('withheld')
    expect(ind.medical_expenses.source).toBe('withheld')
    expect(ind.medical_expenses.value).not.toContain('4,200')
    expect(ind.prior_conditions.value).not.toMatch(/records/i)
    expect(ind.time_to_first_care).toMatchObject({ value: 'Next day', source: 'self_reported' })
    // Presence of records is not their content.
    expect(ind.medical_records.value).toBe('On file')
    expect(JSON.stringify(list)).not.toMatch(/S13|M54|2026-/)
  })

  it('flags a serious injury that rests on the claimant\'s word alone', () => {
    const facts = { ...BASE_FACTS, injuries: [{ description: 'severe', diagnoses: ['fracture'], fracture: true }] }
    const ind = byKey(buildCaseIndicators(input(facts), { medicalShareable: true }))
    expect(ind.injury_classification).toMatchObject({
      value: 'Fracture (valued as soft tissue until corroborated)',
      source: 'self_reported',
      attention: true,
    })
    expect(ind.diagnosis).toMatchObject({ value: 'Named by claimant', source: 'self_reported' })
  })

  it('says when an imaging-dependent diagnosis is valued lower until corroborated', () => {
    const facts = { ...BASE_FACTS, injuries: [{ description: 'moderate', diagnoses: ['herniated disc'] }] }
    const ind = byKey(buildCaseIndicators(input(facts), { medicalShareable: true }))
    expect(ind.injury_classification.value).toBe('Disc herniation (valued as soft tissue until corroborated)')
  })
})
