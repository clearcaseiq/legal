import { describe, expect, it } from 'vitest'
import { calculateDocumentation, underwriteCase } from './underwriting-engine'

/** QA case cmxyz7ilp001hqup1lj1pzf7h (QA build facea52): intake answers only, nothing uploaded. */
const QA_CASE_4_FACTS = {
  claimType: 'auto',
  incident: { date: '2026-11-02', location: 'Los Angeles, CA' },
  liability: { crashType: 'rear_end', faultParty: 'other_driver', defendantType: 'private', faultBelief: 'other_party', comparativeFault: 'no', comparativeNegligence: 0 },
  injuries: [{ description: 'moderate', bodyParts: [], diagnoses: [], lifestyleImpact: [], fracture: false, tbi: false }],
  treatment: [{ type: 'urgent_care', notes: '' }],
  damages: { med_charges: 7500, intake_med_charges: 7500, med_charges_source: 'self_reported', medical_bill_range: '2500_10000', bills_complete: false, wage_loss: 0 },
  intakeData: { initialCare: { facility: 'urgent_care' } },
}

const input = (facts: any, evidenceFiles: any[] = []) =>
  ({ claimType: 'auto', venueState: 'CA', venueCounty: 'Los Angeles', facts, evidenceFiles }) as any

describe('documentation credit for self-reported answers', () => {
  it('gives no medical records or bills credit for intake answers alone', () => {
    const documentation = calculateDocumentation(input(QA_CASE_4_FACTS))
    expect(documentation.positives).not.toContain('Medical records')
    expect(documentation.positives).not.toContain('Medical bills')
    expect(documentation.score).toBe(0)
    expect(documentation.gaps.map((g) => g.label)).toEqual(expect.arrayContaining(['Medical records', 'Medical bills']))
  })

  it('credits them once a record and a bill are on file', () => {
    const documentation = calculateDocumentation(
      input({ ...QA_CASE_4_FACTS, evidence: ['medical_records', 'medical_bills'], damages: { ...QA_CASE_4_FACTS.damages, extracted_med_charges: 1840 } }),
    )
    expect(documentation.positives).toEqual(expect.arrayContaining(['Medical records', 'Medical bills']))
    expect(documentation.score).toBe(45)
  })

  it('still credits a typed bill amount that is not a range midpoint', () => {
    const documentation = calculateDocumentation(input({ ...QA_CASE_4_FACTS, damages: { med_charges: 1840 } }))
    expect(documentation.positives).toContain('Medical bills')
  })

  it('values the QA case 4 band at $6,000-$18,000 (one urgent-care visit adds no treatment duration)', () => {
    const settlement = underwriteCase(input(QA_CASE_4_FACTS)).settlement
    expect([settlement.low, settlement.high]).toEqual([6000, 18000])
  })
})
