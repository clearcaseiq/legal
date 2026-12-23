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

  it('gives no bills credit for a typed or client-asserted amount without a bill on file', () => {
    for (const damages of [
      { med_charges: 1840 },
      { med_charges: 1840, med_charges_source: 'partially_documented' },
      { med_charges: 1840, med_charges_source: 'documented' },
      { med_paid: 1500 },
    ]) {
      const documentation = calculateDocumentation(input({ ...QA_CASE_4_FACTS, damages }))
      expect(documentation.positives).not.toContain('Medical bills')
      expect(documentation.provenance.medicalBills).toBe('self_reported')
    }
  })

  it('credits an uploaded bill before recalculation has read it, and says it is unverified', () => {
    const documentation = calculateDocumentation(input(QA_CASE_4_FACTS, [{ category: 'bills', originalName: 'er-bill.pdf' }]))
    expect(documentation.positives).toContain('Medical bills')
    expect(documentation.provenance.medicalBills).toBe('uploaded_unverified')
  })

  it('reports where each item stands', () => {
    const documentation = calculateDocumentation(input({
      ...QA_CASE_4_FACTS,
      evidence: ['medical_records'],
      injuries: [{ ...QA_CASE_4_FACTS.injuries[0], lifestyleImpact: ['sleep_disruption'] }],
    }))
    expect(documentation.provenance).toEqual({
      medicalRecords: 'verified',
      medicalBills: 'self_reported',
      diagnoses: 'missing',
      policeReport: 'missing',
      photos: 'missing',
      wageProof: 'missing',
      dailyImpact: 'self_reported',
    })
  })
})

describe('wage proof', () => {
  const withWages = (damages: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    ({ ...QA_CASE_4_FACTS, ...extra, damages: { ...QA_CASE_4_FACTS.damages, ...damages } })

  it('gives no credit for a lost-wage figure the claimant reported', () => {
    for (const damages of [{ wage_loss: 4000 }, { estimated_wage_loss: 4000 }]) {
      const documentation = calculateDocumentation(input(withWages(damages)))
      expect(documentation.positives).not.toContain('Wage proof')
      expect(documentation.provenance.wageProof).toBe('self_reported')
    }
  })

  it('credits a wage amount read from an uploaded document', () => {
    const documentation = calculateDocumentation(input(withWages({ wage_loss: 4000, extracted_wage_loss: 3600 }, { evidence: [] })))
    expect(documentation.positives).toContain('Wage proof')
    expect(documentation.provenance.wageProof).toBe('verified')
  })

  it('credits a readable wage document even when no amount could be computed', () => {
    const documentation = calculateDocumentation(input(withWages({}, { evidence: ['wage_proof'] })))
    expect(documentation.provenance.wageProof).toBe('verified')
  })

  it('credits a labelled pay stub before recalculation has read it', () => {
    const documentation = calculateDocumentation(input(QA_CASE_4_FACTS, [{ category: 'wage_verification', originalName: 'paystub-oct.pdf' }]))
    expect(documentation.provenance.wageProof).toBe('uploaded_unverified')
  })

  it('stops crediting an upload once recalculation found nothing readable in it', () => {
    const documentation = calculateDocumentation(input({ ...QA_CASE_4_FACTS, evidence: [] }, [{ category: 'wage_verification', originalName: 'blank.jpg' }]))
    expect(documentation.positives).not.toContain('Wage proof')
  })
})

describe('documentation credit for self-reported answers (band)', () => {

  it('values the QA case 4 band at $6,000-$18,000 (one urgent-care visit adds no treatment duration)', () => {
    const settlement = underwriteCase(input(QA_CASE_4_FACTS)).settlement
    expect([settlement.low, settlement.high]).toEqual([6000, 18000])
  })
})

describe('diagnosis provenance', () => {
  const withInjury = (injury: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    ({ ...QA_CASE_4_FACTS, ...extra, injuries: [{ ...QA_CASE_4_FACTS.injuries[0], ...injury }] })

  it('labels a diagnosis the claimant named as self-reported, with no credit', () => {
    const documentation = calculateDocumentation(input(withInjury({ diagnoses: ['fracture'], fracture: true })))
    expect(documentation.provenance.diagnoses).toBe('self_reported')
    expect(documentation.score).toBe(0)
  })

  it('labels a diagnosis code read from the records as verified by automated extraction', () => {
    const documentation = calculateDocumentation(input(withInjury({ diagnoses: ['fracture'] }, { evidence: ['medical_records'], clinical: { icdCodes: ['S52.501A'] } })))
    expect(documentation.provenance.diagnoses).toBe('verified')
    expect(documentation.confirmedBy.diagnoses).toBe('automated_extraction')
  })
})

describe('who confirmed a verified item', () => {
  it('says automated extraction unless an attorney reviewed the file', () => {
    const facts = { ...QA_CASE_4_FACTS, evidence: ['medical_records', 'medical_bills'], damages: { ...QA_CASE_4_FACTS.damages, extracted_med_charges: 1840 } }
    const automated = calculateDocumentation(input(facts, [{ category: 'medical_records' }, { category: 'bills' }]))
    expect(automated.confirmedBy).toMatchObject({ medicalRecords: 'automated_extraction', medicalBills: 'automated_extraction', policeReport: null })

    const reviewed = calculateDocumentation(input(facts, [{ category: 'medical_records', isVerified: true }, { category: 'bills' }]))
    expect(reviewed.confirmedBy).toMatchObject({ medicalRecords: 'attorney_review', medicalBills: 'automated_extraction' })
  })

  it('never credits more for attorney review than for automated reading', () => {
    const facts = { ...QA_CASE_4_FACTS, evidence: ['medical_records'] }
    expect(calculateDocumentation(input(facts, [{ category: 'medical_records', isVerified: true }])).score)
      .toBe(calculateDocumentation(input(facts, [{ category: 'medical_records' }])).score)
  })
})