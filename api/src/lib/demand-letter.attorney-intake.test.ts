import { describe, expect, it } from 'vitest'
import { buildDemandLetterSections, describeInjuries, generateDemandLetter } from './demand-letter'

/**
 * QA case cmxyz7ilp001hqup1lj1pzf7h (QA build facea52) as an attorney first
 * opens it: intake answers only, no records, no bills, and the intake model's
 * analysis still on the case.
 */
const QA_CASE_4_FACTS = {
  claimType: 'auto',
  incident: { date: '2026-11-02', location: 'Los Angeles, CA' },
  injuries: [{ description: 'moderate', bodyParts: [], diagnoses: [], lifestyleImpact: [], fracture: false, tbi: false }],
  treatment: [{ type: 'urgent_care', notes: '' }],
  damages: {
    med_charges: 7500,
    intake_med_charges: 7500,
    med_charges_source: 'self_reported',
    medical_bill_range: '2500_10000',
    bills_complete: false,
  },
  intakeData: { initialCare: { facility: 'urgent_care' } },
}

/** The mocked model output stored on that case: it dated an urgent care visit nobody reported. */
const MOCKED_MODEL_ANALYSIS = {
  medicalChronology: {
    summary: 'Patient visited urgent care following a rear-end collision with moderate injuries.',
    timeline: ['2026-11-02: Incident occurs', '2026-11-03: Urgent care visit for evaluation'],
  },
}

const input = {
  assessment: { id: 'cmxyz7ilp001hqup1lj1pzf7h', claimType: 'auto', venueState: 'CA' },
  facts: QA_CASE_4_FACTS,
  targetAmount: 25000,
  recipient: { name: 'Adjuster', address: '1 Carrier Way' },
  mode: 'represented' as const,
  analysis: MOCKED_MODEL_ANALYSIS,
}

describe('attorney demand built from intake answers alone', () => {
  const sections = buildDemandLetterSections(input)
  const letter = generateDemandLetter(input)

  it('never states a severity answer as the injury', () => {
    expect(letter).not.toMatch(/sustained moderate/i)
    expect(describeInjuries(QA_CASE_4_FACTS)).toEqual([])
    expect(sections.gaps?.map((g) => g.key)).toContain('injuries_undocumented')
  })

  it('does not print the intake model\u2019s invented treatment dates', () => {
    expect(letter).not.toContain('2026-11-03')
    expect(letter).not.toMatch(/November 3/)
    expect(letter).not.toContain('Urgent care visit for evaluation')
    expect(sections.gaps?.map((g) => g.key)).toContain('treatment_chronology_missing')
  })

  it('does not turn the $2,500\u2013$10,000 estimate into $7,500 incurred', () => {
    expect(letter).not.toContain('$7,500')
    expect(letter).not.toMatch(/incurred/i)
    expect(sections.totals?.medical).toBe(0)
    const gap = sections.gaps?.find((g) => g.key === 'medical_specials_estimated')
    expect(gap?.tier).toBe('critical')
    expect(gap?.detail).toContain('$2,500 to $10,000')
  })

  it('still names reported diagnoses and body parts, in the third person', () => {
    expect(
      describeInjuries({ injuries: [{ description: 'moderate', diagnoses: ['whiplash'], bodyParts: ['neck', 'lower_back'] }] }),
    ).toEqual(['whiplash', 'injuries to the neck, back'])
    expect(describeInjuries({ injuries: ['serious', 'Right tibial plateau fracture'] })).toEqual(['Right tibial plateau fracture'])
  })

  it('states documented bills once they are itemized', () => {
    const withBills = buildDemandLetterSections({
      ...input,
      caseRecord: { damageItems: [{ category: 'medical', description: 'Urgent care visit', amount: 1840 }] as any },
    })
    expect(withBills.totals?.medical).toBe(1840)
    expect(withBills.gaps?.map((g) => g.key)).not.toContain('medical_specials_estimated')
  })
})
