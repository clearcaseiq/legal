import { describe, expect, it } from 'vitest'
import { selfHelpRisk } from './selfHelpRisk'
import { customerNarrative } from './customerNarrative'

/** QA assessment cmxyz7ilp001hqup1lj1pzf7h: private driver, moderate injury, urgent care. */
const qaCase4 = {
  claimType: 'auto',
  incident: {
    date: '2026-11-02',
    narrative:
      'Vehicle accident — Car accident. Incident date: 2026-11-02. Location: Los Angeles, CA. TEST CASE 4. I was stopped at a red light and another vehicle hit me from behind.. Moderate (doctor visit). Urgent care. Medical bills: $2,500 - $10,000. crashType: rear_end. faultParty: other_driver. defendantType: private',
  },
  liability: { defendantType: 'private' },
  injuries: [{ description: 'moderate', bodyParts: [], diagnoses: [], fracture: false, tbi: false }],
  treatment: [{ type: 'urgent_care', notes: '' }],
  damages: { med_charges: 7500, med_charges_source: 'self_reported', medical_bill_range: '2500_10000', wage_loss: 0 },
  intakeData: {
    injuredParty: 'self',
    narrative: 'TEST CASE 4. I was stopped at a red light and another vehicle hit me from behind.',
    branch: { defendantType: 'private' },
    injuryDetails: { surgeryStatus: '' },
  },
  medicalSignalDefaults: { surgeryStatus: 'unknown' },
}

describe('selfHelpRisk', () => {
  it('raises no risk factor for QA case 4', () => {
    expect(selfHelpRisk(qaCase4)).toMatchObject({ level: 'Potential DIY fit', tone: 'emerald' })
  })

  it('is not triggered by "minor" severity or minor vehicle damage', () => {
    const facts = { ...qaCase4, injuries: [{ description: 'minor', fracture: false }], intakeData: { ...qaCase4.intakeData, branch: { damage: 'minor' } } }
    expect(selfHelpRisk(facts).tone).toBe('emerald')
  })

  it.each([
    ['a government defendant', { liability: { defendantType: 'government' } }, /government/],
    ['a fracture', { injuries: [{ description: 'serious', diagnoses: ['fracture'], fracture: true }] }, /serious injury/],
    ['a child', { intakeData: { ...qaCase4.intakeData, injuredParty: 'child' } }, /child/],
    ['surgery recommended', { intakeData: { ...qaCase4.intakeData, injuryDetails: { surgeryStatus: 'recommended' } } }, /surgery/],
  ])('names %s specifically', (_label, patch, text) => {
    const risk = selfHelpRisk({ ...qaCase4, ...patch })
    expect(risk.tone).toBe('amber')
    expect(risk.flags[0]).toMatch(text)
  })
})

describe('customerNarrative', () => {
  it('shows the claimant\u2019s own words for QA case 4', () => {
    expect(customerNarrative(qaCase4)).toBe('TEST CASE 4. I was stopped at a red light and another vehicle hit me from behind.')
  })

  it('strips intake codes when only the machine summary exists', () => {
    const text = customerNarrative({ incident: qaCase4.incident })!
    expect(text).toContain('I was stopped at a red light')
    expect(text).not.toMatch(/crashType|rear_end|faultParty|other_driver|defendantType/)
  })
})
