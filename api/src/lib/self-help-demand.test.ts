import { describe, expect, it } from 'vitest'
import { selfHelpInjuries, selfHelpNarrative, selfReportedCare, selfReportedMedicalEstimate } from './self-help-demand'

describe('selfHelpInjuries', () => {
  it('drops severity answers, which are not injuries', () => {
    for (const severity of ['minor', 'moderate', 'serious', 'surgery', 'unsure']) {
      expect(selfHelpInjuries({ injuries: [{ description: severity, bodyParts: [], diagnoses: [] }] })).toEqual([])
      expect(selfHelpInjuries({ injuries: [severity] })).toEqual([])
    }
  })

  it('names reported diagnoses and body parts in plain words', () => {
    const injuries = selfHelpInjuries({
      injuries: [
        {
          description: 'moderate',
          diagnoses: ['whiplash', 'muscle_strain', 'other_diagnosis'],
          bodyParts: [{ part: 'neck', severity: 'moderate' }, { part: 'lower_back' }, { part: 'other' }],
          otherDescription: 'bruised ribs',
        },
      ],
    })
    expect(injuries).toEqual(['whiplash', 'a muscle strain', 'injuries to my neck, back', 'bruised ribs'])
    expect(injuries.join(' ')).not.toMatch(/_/)
  })

  it('keeps an injury the claimant described in their own words', () => {
    expect(selfHelpInjuries({ injuries: ['cervical strain', 'left_wrist_sprain'] })).toEqual(['cervical strain', 'left wrist sprain'])
  })
})

describe('selfReportedMedicalEstimate', () => {
  const damages = (extra: Record<string, unknown>) => ({ damages: { med_charges_source: 'self_reported', ...extra } })

  it.each([
    ['under_2500', 2500, 'under $2,500'],
    ['2500_10000', 7500, '$2,500 to $10,000'],
    ['10000_50000', 30000, '$10,000 to $50,000'],
    ['over_50000', 50000, 'more than $50,000'],
    ['over_50000', 82000, 'about $82,000'],
  ])('states the %s bracket as a range, not its %i midpoint', (range, midpoint, text) => {
    expect(selfReportedMedicalEstimate(damages({ medical_bill_range: range, med_charges: midpoint }))).toEqual({ text })
  })

  it('has no estimate for "not sure"', () => {
    expect(selfReportedMedicalEstimate(damages({ medical_bill_range: 'not_sure', med_charges: 0 }))).toBeNull()
  })

  it('defers to documented bills', () => {
    expect(selfReportedMedicalEstimate({ damages: { med_charges_source: 'partially_documented', medical_bill_range: '2500_10000', med_charges: 9100 } })).toBeNull()
    expect(selfReportedMedicalEstimate(damages({ medical_bill_range: '2500_10000', med_charges: 7500, extracted_med_charges: 6800 }))).toBeNull()
  })
})

describe('selfReportedCare', () => {
  it('lists care settings without dates and ignores "none"', () => {
    expect(
      selfReportedCare({ treatment: [{ type: 'urgent_care' }, { type: 'imaging' }, { type: 'none' }], intakeData: { initialCare: { facility: 'er' } } }),
    ).toEqual(['an urgent care clinic', 'an emergency room'])
  })
})

describe('selfHelpNarrative', () => {
  it('prefers the words the claimant typed', () => {
    expect(selfHelpNarrative({ intakeData: { narrative: ' Hit from behind. ' }, incident: { narrative: 'x. crashType: rear_end' } })).toBe('Hit from behind.')
  })

  it('drops coded parts from the machine summary when that is all there is', () => {
    const text = selfHelpNarrative({ incident: { narrative: 'I was hit from behind. Urgent care. crashType: rear_end. faultParty: other_driver. rear_end' } })
    expect(text).toBe('I was hit from behind. Urgent care.')
  })
})
