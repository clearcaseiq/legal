import { describe, expect, it } from 'vitest'
import { flagsOfClass, incidentCategory, qualifyCase, scoreState, type QualificationInput } from './qualification'

function input(overrides: Partial<QualificationInput> = {}, facts: Record<string, any> = {}): QualificationInput {
  return {
    claimType: 'auto',
    facts: {
      incident: { date: '2026-09-01' },
      venue: { state: 'CA' },
      injuries: [{ description: 'moderate', bodyParts: [{ part: 'neck' }] }],
      treatment: [{ type: 'pt' }],
      liability: { faultBelief: 'other_party' },
      damages: { extracted_med_charges: 9000 },
      intakeData: { casePosture: { attorneyStatus: 'no', acceptedSettlement: 'no' }, insuranceCoverage: { otherPartyInsured: 'yes' } },
      consents: { tos: true, privacy: true, hipaa: true },
      ...facts,
    },
    underwriting: {
      liability: { grade: 'Strong' },
      severity: { primaryInjury: 'SOFT_TISSUE', injuryCorroboration: 'coded' },
      documentation: { provenance: { medicalRecords: 'verified', medicalBills: 'verified' } },
    },
    care: 'treated',
    solStatus: 'ok',
    jurisdictionState: 'CA',
    jurisdictionSupported: true,
    claimTypeSupported: true,
    attorneyOwned: false,
    caseTypeConflicts: [],
    contact: { email: 'pat@example.com', phone: '(415) 555-2671', emailVerified: true, phoneVerified: true },
    sharingAuthorized: true,
    medicalInformationOnFile: true,
    duplicateOfAssessmentId: null,
    fraud: { hold: false, score: 0, signalCodes: [] },
    manualReviewReleased: false,
    storedScores: { overall: 0.62, liability: 0.8, causation: 0.7, damages: 0.85 },
    ...overrides,
  }
}

const codes = (r: ReturnType<typeof qualifyCase>) => r.flags.map((f) => f.code)

describe('qualifyCase', () => {
  it('qualifies a complete, verified, documented case with no flags', () => {
    const r = qualifyCase(input())
    expect(r.flags).toEqual([])
    expect(r.readiness.ready).toBe(true)
    expect(r.matching.outcome).toBe('qualified')
    expect(r.paidLead.outcome).toBe('qualified')
  })

  describe('three levels are separate', () => {
    it('a ready, matchable case is not a paid lead until both email and phone are verified', () => {
      const r = qualifyCase(input({ contact: { email: 'pat@example.com', phone: '4155552671', emailVerified: true, phoneVerified: false } }))
      expect(r.readiness.ready).toBe(true)
      expect(r.matching.outcome).toBe('qualified')
      expect(r.paidLead).toEqual({ outcome: 'needs_info', blocking: ['phone_unverified'] })
    })

    it('a missing phone blocks the paid lead even with a verified email', () => {
      const r = qualifyCase(input({ contact: { email: 'pat@example.com', phone: null, emailVerified: true, phoneVerified: false } }))
      expect(r.matching.outcome).toBe('qualified')
      expect(r.paidLead.blocking).toEqual(['phone_unverified'])
    })

    it('missing required answers fail readiness and every later level', () => {
      const r = qualifyCase(input({}, { incident: {} }))
      expect(r.readiness).toEqual({ ready: false, missing: ['incident date'] })
      expect(r.matching.outcome).toBe('needs_info')
      expect(r.paidLead.outcome).toBe('needs_info')
    })

    it('medical documents without HIPAA authorization block the paid lead, not matching', () => {
      const r = qualifyCase(input({}, { consents: { tos: true, privacy: true } }))
      expect(r.dimensions.consent.medicalAuthorization).toBe('missing')
      expect(r.matching.outcome).toBe('qualified')
      expect(r.paidLead.blocking).toEqual(['medical_authorization_missing'])
    })

    it('medical authorization is not applicable when no medical documents are on file', () => {
      const r = qualifyCase(input({ medicalInformationOnFile: false }, { consents: {} }))
      expect(r.dimensions.consent.medicalAuthorization).toBe('not_applicable')
      expect(codes(r)).not.toContain('medical_authorization_missing')
    })

    it('missing attorney-sharing consent blocks matching', () => {
      const r = qualifyCase(input({ sharingAuthorized: false }))
      expect(r.matching).toEqual({ outcome: 'needs_info', blocking: ['sharing_consent_missing'] })
    })
  })

  describe('contact details', () => {
    it.each([
      ['an invalid email', { email: 'pat@', phone: '4155552671' }, ['email']],
      ['a fake phone', { email: 'pat@example.com', phone: '5555555555' }, ['phone']],
      ['a short phone', { email: 'pat@example.com', phone: '555-1234' }, ['phone']],
    ])('flags %s as invalid and stops matching', (_label, contact, invalid) => {
      const r = qualifyCase(input({ contact: { ...contact, emailVerified: false, phoneVerified: false } }))
      expect(r.dimensions.contactVerification.invalid).toEqual(invalid)
      expect(r.matching.blocking).toContain('contact_invalid')
    })

    it('no contact at all stops matching', () => {
      const r = qualifyCase(input({ contact: { email: null, phone: null, emailVerified: false, phoneVerified: false } }))
      expect(r.matching.blocking).toContain('contact_missing')
    })

    it('accepts a leading US country code', () => {
      const r = qualifyCase(input({ contact: { email: 'pat@example.com', phone: '+1 415 555 2671', emailVerified: true, phoneVerified: true } }))
      expect(r.paidLead.outcome).toBe('qualified')
    })
  })

  describe('never held solely for treatment, documents or fault', () => {
    it('no treatment yet routes with an attorney-alignment flag', () => {
      const r = qualifyCase(input({ care: 'not_treated', underwriting: null, medicalInformationOnFile: false }, { treatment: [], damages: {} }))
      expect(flagsOfClass(r, 'attorney_alignment')).toContain('no_treatment_yet')
      expect(r.paidLead.outcome).toBe('qualified_with_flags')
    })

    it('reported-only bills and unverified records are informational', () => {
      const r = qualifyCase(input({
        underwriting: {
          liability: { grade: 'Strong' },
          severity: { primaryInjury: 'SOFT_TISSUE', injuryCorroboration: 'none' },
          documentation: { provenance: { medicalRecords: 'self_reported', medicalBills: 'self_reported' } },
        },
      }, { damages: { intake_med_charges: 7500, med_charges: 7500 } }))
      expect(flagsOfClass(r, 'informational')).toEqual(['bills_not_documented', 'documentation_incomplete'])
      expect(r.paidLead.outcome).toBe('qualified_with_flags')
    })

    it.each([
      ['claimant believes they were at fault', { faultBelief: 'self' }, 'liability_disputed', 'attorney_alignment'],
      ['80% comparative fault', { faultBelief: 'other_party', comparativeNegligence: 0.8 }, 'liability_disputed', 'attorney_alignment'],
      ['unsure who was at fault', { faultBelief: 'unsure' }, 'liability_unclear', 'informational'],
      ['shared fault', { faultBelief: 'other_party', comparativeFault: 'yes' }, 'liability_unclear', 'informational'],
    ])('%s routes with a flag', (_label, liability, code, cls) => {
      const r = qualifyCase(input({}, { liability }))
      expect(r.flags.find((f) => f.code === code)?.class).toBe(cls)
      expect(r.paidLead.outcome).toBe('qualified_with_flags')
    })

    it('a weak liability grade asks for attorney alignment, not review', () => {
      const r = qualifyCase(input({ underwriting: { ...input().underwriting!, liability: { grade: 'Weak' } } }))
      expect(flagsOfClass(r, 'attorney_alignment')).toEqual(['liability_weak'])
    })

    it('an uncorroborated serious injury is informational; it is already priced as soft tissue', () => {
      const r = qualifyCase(input({ underwriting: { ...input().underwriting!, severity: { primaryInjury: 'FRACTURE', injuryCorroboration: 'imaging' } } }))
      expect(flagsOfClass(r, 'informational')).toContain('serious_injury_uncorroborated')
      expect(r.dimensions.injury).toEqual({ classification: 'FRACTURE', corroboration: 'imaging' })
    })

    it('unknown care is a question, not a hold', () => {
      const r = qualifyCase(input({ care: 'unknown' }, { treatment: [] }))
      expect(r.paidLead.outcome).toBe('needs_info')
      expect(r.paidLead.blocking).toContain('care_unknown')
    })
  })

  describe('held for a person', () => {
    it.each([
      ['an expired deadline', { solStatus: 'expired' as const }, 'deadline_expired_unverified'],
      ['an uncomputable deadline', { solStatus: 'unknown' as const }, 'deadline_unknown'],
      ['an unsupported state', { jurisdictionState: 'WY', jurisdictionSupported: false }, 'jurisdiction_unsupported'],
      ['an unsupported claim type', { claimTypeSupported: false }, 'claim_type_unsupported'],
      ['a duplicate', { duplicateOfAssessmentId: 'a-1' }, 'duplicate_case'],
      ['suspected fraud', { fraud: { hold: true, score: 60, signalCodes: ['doc_mismatch'] } }, 'suspected_fraud'],
      ["the attorney's own case", { attorneyOwned: true }, 'attorney_owned_case'],
    ])('holds %s at every level', (_label, overrides, code) => {
      const r = qualifyCase(input(overrides as Partial<QualificationInput>))
      expect(r.matching.outcome).toBe('held_for_review')
      expect(r.paidLead.outcome).toBe('held_for_review')
      expect(r.paidLead.blocking).toContain(code)
    })

    it('a near deadline routes only to attorneys who take urgent filings', () => {
      const r = qualifyCase(input({ solStatus: 'expiring_soon' }))
      expect(flagsOfClass(r, 'attorney_alignment')).toEqual(['deadline_near'])
      expect(r.paidLead.outcome).toBe('qualified_with_flags')
    })

    it('holds a represented claimant until an admin releases the hold', () => {
      const posture = { intakeData: { casePosture: { attorneyStatus: 'hired' }, insuranceCoverage: { otherPartyInsured: 'yes' } } }
      expect(qualifyCase(input({}, posture)).paidLead.blocking).toContain('claimant_represented')
      expect(codes(qualifyCase(input({ manualReviewReleased: true }, posture)))).not.toContain('claimant_represented')
    })

    it.each(['yes', 'yes_received'])('holds a settlement answer of %s', (answer) => {
      const r = qualifyCase(input({}, { intakeData: { casePosture: { attorneyStatus: 'no', acceptedSettlement: answer }, insuranceCoverage: { otherPartyInsured: 'yes' } } }))
      expect(r.dimensions.legalEligibility).toBe('review')
      expect(r.paidLead.blocking).toContain('settlement_accepted')
    })

    it('an unsure settlement answer is informational', () => {
      const r = qualifyCase(input({}, { intakeData: { casePosture: { attorneyStatus: 'no', acceptedSettlement: 'not_sure' }, insuranceCoverage: { otherPartyInsured: 'yes' } } }))
      expect(flagsOfClass(r, 'informational')).toEqual(['settlement_status_uncertain'])
    })
  })

  describe('conflicting information', () => {
    it('a case-type conflict needs clarification before matching', () => {
      const r = qualifyCase(input({ caseTypeConflicts: ['narrative describes a dog bite'] }))
      expect(r.matching.blocking).toEqual(['conflicting_case_type'])
    })

    it('saying no initial care while listing treatment needs clarification before a paid lead', () => {
      const r = qualifyCase(input({}, { intakeData: { initialCare: { facility: 'none' }, casePosture: { attorneyStatus: 'no' }, insuranceCoverage: { otherPartyInsured: 'yes' } } }))
      expect(r.matching.outcome).toBe('qualified')
      expect(r.paidLead.blocking).toEqual(['conflicting_treatment_answers'])
    })
  })

  describe('incident-specific rules', () => {
    it('wrongful death does not need the claimant to have been treated, and flags standing', () => {
      const r = qualifyCase(input({ claimType: 'wrongful_death', care: 'not_treated' }, {
        injuries: [], treatment: [], damages: {},
        intakeData: { injuredParty: 'deceased', casePosture: { attorneyStatus: 'no' }, insuranceCoverage: { otherPartyInsured: 'yes' } },
      }))
      expect(r.dimensions.causation).toBe('care_not_expected')
      expect(r.readiness.ready).toBe(true)
      expect(codes(r)).not.toContain('no_treatment_yet')
      expect(codes(r)).not.toContain('no_damages_reported')
      expect(flagsOfClass(r, 'attorney_alignment')).toContain('survivor_standing_unconfirmed')
    })

    it('wrongful death with the injured person recorded as the claimant is a conflict', () => {
      const r = qualifyCase(input({ claimType: 'wrongful_death' }, { intakeData: { injuredParty: 'self', casePosture: { attorneyStatus: 'no' } } }))
      expect(r.matching.blocking).toContain('conflicting_case_type')
    })

    it("workplace injury without a third party flags workers' comp exclusivity", () => {
      expect(flagsOfClass(qualifyCase(input({ claimType: 'workplace_injury' })), 'attorney_alignment')).toContain('workers_comp_exclusivity')
      const withThirdParty = qualifyCase(input({ claimType: 'workplace_injury' }, { caseSubtype: 'third_party_equipment' }))
      expect(codes(withThirdParty)).not.toContain('workers_comp_exclusivity')
    })

    it('assault without a property owner or security provider flags the defendant', () => {
      expect(codes(qualifyCase(input({ claimType: 'intentional_tort' })))).toContain('third_party_defendant_unconfirmed')
      expect(codes(qualifyCase(input({ claimType: 'intentional_tort' }, { caseSubtype: 'negligent_security' })))).not.toContain('third_party_defendant_unconfirmed')
    })

    it('medical malpractice always needs a specialist', () => {
      expect(flagsOfClass(qualifyCase(input({ claimType: 'medmal' })), 'attorney_alignment')).toContain('specialist_review_required')
    })

    it('toxic exposure without care is a possibly latent injury, not "no treatment"', () => {
      const r = qualifyCase(input({ claimType: 'toxic_exposure', care: 'not_treated' }, { treatment: [] }))
      expect(codes(r)).toContain('latent_injury_unconfirmed')
      expect(codes(r)).not.toContain('no_treatment_yet')
    })

    it('a dog bite is not flagged for a weak generic liability grade', () => {
      const r = qualifyCase(input({ claimType: 'dog_bite', underwriting: { ...input().underwriting!, liability: { grade: 'Weak' } } }))
      expect(codes(r)).not.toContain('liability_weak')
    })
  })

  describe('placeholder scores', () => {
    it('names 0.5 across the board as a placeholder instead of a measurement', () => {
      expect(scoreState({ overall: 0.5, liability: 0.5, causation: 0.5, damages: 0.5 })).toBe('placeholder')
      expect(scoreState({ overall: 0.5, liability: 0.8, causation: 0.5, damages: 0.5 })).toBe('modeled')
      expect(scoreState(null)).toBe('missing')
      const r = qualifyCase(input({ storedScores: { overall: 0.5, liability: 0.5, causation: 0.5, damages: 0.5 } }))
      expect(r.caseStrength).toBe('placeholder')
      expect(flagsOfClass(r, 'informational')).toEqual(['case_strength_not_modeled'])
    })
  })
})

describe('incidentCategory', () => {
  it.each([
    ['auto', 'vehicle'], ['slip_and_fall', 'slip_fall'], ['workplace_injury', 'workplace'], ['medmal', 'medmal'],
    ['dog_bite', 'dog_bite'], ['product', 'product'], ['intentional_tort', 'assault'], ['toxic_exposure', 'toxic'],
    ['nursing_home_abuse', 'nursing_home_abuse'], ['wrongful_death', 'wrongful_death'], ['high_severity_surgery', 'high_severity_surgery'],
    ['other_pi', 'other'], ['', 'other'],
  ])('%s -> %s', (claimType, category) => {
    expect(incidentCategory(claimType)).toBe(category)
  })
})
