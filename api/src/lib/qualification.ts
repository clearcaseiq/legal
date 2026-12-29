/**
 * Case qualification, stated as separate dimensions and three eligibility levels.
 *
 * SHADOW MODE ONLY. Nothing in routing, billing or the plaintiff flow reads this
 * module's output. It exists so its decisions can be logged and compared with
 * the live pre-routing gate before anyone decides to switch.
 *
 * The three levels are deliberately separate, because passing one says nothing
 * about the next:
 *   - assessment readiness: we have enough answers to show the claimant a result;
 *   - matching eligibility: the case may be introduced to attorneys at all;
 *   - paid Intelligent Lead eligibility: an attorney may be charged for it.
 *
 * A finding never silently drops a case. Each one is a flag with a class that
 * says what it permits:
 *   - `informational`: paid routing may proceed; the attorney sees the flag;
 *   - `attorney_alignment`: paid routing only to attorneys whose preferences
 *     accept it (pre-treatment cases, disputed fault, workers' comp exclusivity...);
 *   - `needs_info`: the claimant must answer or verify something first;
 *   - `manual_review`: a person decides (deadline, representation, settlement,
 *     duplicate, suspected fraud, unsupported venue or claim type).
 *
 * No treatment yet, incomplete documents and disputed fault are never on their
 * own a reason to hold or reject; they are flags with an attorney-alignment or
 * informational class, varied by incident category.
 */
import type { LiabilityGrade } from './liability-grade'
import type { DocumentationProvenance, InjuryType } from './underwriting-engine'

export const QUALIFICATION_VERSION = 'qualification-shadow-v1'

export type IncidentCategory =
  | 'vehicle'
  | 'slip_fall'
  | 'workplace'
  | 'medmal'
  | 'dog_bite'
  | 'product'
  | 'assault'
  | 'toxic'
  | 'nursing_home_abuse'
  | 'wrongful_death'
  | 'high_severity_surgery'
  | 'other'

const CLAIM_TYPE_CATEGORY: Record<string, IncidentCategory> = {
  auto: 'vehicle',
  auto_accident: 'vehicle',
  vehicle: 'vehicle',
  motor_vehicle: 'vehicle',
  car_accident: 'vehicle',
  truck_accident: 'vehicle',
  motorcycle: 'vehicle',
  slip_and_fall: 'slip_fall',
  slip_fall: 'slip_fall',
  premises: 'slip_fall',
  premises_liability: 'slip_fall',
  workplace: 'workplace',
  workplace_injury: 'workplace',
  workers_comp: 'workplace',
  medmal: 'medmal',
  medical_malpractice: 'medmal',
  med_mal: 'medmal',
  dog_bite: 'dog_bite',
  product: 'product',
  product_liability: 'product',
  assault: 'assault',
  intentional_tort: 'assault',
  toxic: 'toxic',
  toxic_exposure: 'toxic',
  nursing_home_abuse: 'nursing_home_abuse',
  nursing_home: 'nursing_home_abuse',
  wrongful_death: 'wrongful_death',
  high_severity_surgery: 'high_severity_surgery',
}

export function incidentCategory(claimType: string | null | undefined): IncidentCategory {
  const key = String(claimType ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_')
  return CLAIM_TYPE_CATEGORY[key] ?? 'other'
}

/**
 * Categories where the injured person's own treatment is not the measure of
 * causation: the claimant is a survivor, or care is the subject of the claim.
 */
const CARE_NOT_EXPECTED_FROM_CLAIMANT = new Set<IncidentCategory>(['wrongful_death', 'nursing_home_abuse', 'medmal'])

export type FlagClass = 'informational' | 'attorney_alignment' | 'needs_info' | 'manual_review'

export type FlagCode =
  // legal eligibility
  | 'attorney_owned_case'
  | 'jurisdiction_unsupported'
  | 'claim_type_unsupported'
  | 'deadline_expired_unverified'
  | 'deadline_unknown'
  | 'deadline_near'
  | 'claimant_represented'
  | 'settlement_accepted'
  | 'settlement_status_uncertain'
  // integrity
  | 'duplicate_case'
  | 'suspected_fraud'
  | 'conflicting_case_type'
  | 'conflicting_treatment_answers'
  // completeness and contact
  | 'required_answers_missing'
  | 'contact_missing'
  | 'contact_invalid'
  | 'email_unverified'
  | 'phone_unverified'
  // consent
  | 'sharing_consent_missing'
  | 'medical_authorization_missing'
  // case substance
  | 'care_unknown'
  | 'no_treatment_yet'
  | 'liability_weak'
  | 'liability_disputed'
  | 'liability_unclear'
  | 'serious_injury_uncorroborated'
  | 'bills_not_documented'
  | 'no_damages_reported'
  | 'documentation_incomplete'
  | 'coverage_unknown'
  // incident-specific
  | 'workers_comp_exclusivity'
  | 'third_party_defendant_unconfirmed'
  | 'specialist_review_required'
  | 'survivor_standing_unconfirmed'
  | 'latent_injury_unconfirmed'
  | 'case_strength_not_modeled'

export interface QualificationFlag {
  code: FlagCode
  class: FlagClass
  /** Plain words for an admin or attorney. */
  detail: string
}

const FLAG_CLASS: Record<FlagCode, FlagClass> = {
  attorney_owned_case: 'manual_review',
  jurisdiction_unsupported: 'manual_review',
  claim_type_unsupported: 'manual_review',
  deadline_expired_unverified: 'manual_review',
  deadline_unknown: 'manual_review',
  deadline_near: 'attorney_alignment',
  claimant_represented: 'manual_review',
  settlement_accepted: 'manual_review',
  settlement_status_uncertain: 'informational',
  duplicate_case: 'manual_review',
  suspected_fraud: 'manual_review',
  conflicting_case_type: 'needs_info',
  conflicting_treatment_answers: 'needs_info',
  required_answers_missing: 'needs_info',
  contact_missing: 'needs_info',
  contact_invalid: 'needs_info',
  email_unverified: 'needs_info',
  phone_unverified: 'needs_info',
  sharing_consent_missing: 'needs_info',
  medical_authorization_missing: 'needs_info',
  care_unknown: 'needs_info',
  no_treatment_yet: 'attorney_alignment',
  liability_weak: 'attorney_alignment',
  liability_disputed: 'attorney_alignment',
  liability_unclear: 'informational',
  serious_injury_uncorroborated: 'informational',
  bills_not_documented: 'informational',
  no_damages_reported: 'attorney_alignment',
  documentation_incomplete: 'informational',
  coverage_unknown: 'informational',
  workers_comp_exclusivity: 'attorney_alignment',
  third_party_defendant_unconfirmed: 'attorney_alignment',
  specialist_review_required: 'attorney_alignment',
  survivor_standing_unconfirmed: 'attorney_alignment',
  latent_injury_unconfirmed: 'attorney_alignment',
  case_strength_not_modeled: 'informational',
}

const LEGAL = new Set<FlagCode>([
  'attorney_owned_case',
  'jurisdiction_unsupported',
  'claim_type_unsupported',
  'deadline_expired_unverified',
  'deadline_unknown',
  'claimant_represented',
  'settlement_accepted',
])

/** Which flags block which level. Readiness only cares about answers. */
const BLOCKS_MATCHING = new Set<FlagCode>([
  'attorney_owned_case',
  'jurisdiction_unsupported',
  'claim_type_unsupported',
  'deadline_expired_unverified',
  'deadline_unknown',
  'claimant_represented',
  'settlement_accepted',
  'duplicate_case',
  'suspected_fraud',
  'conflicting_case_type',
  'required_answers_missing',
  'contact_missing',
  'contact_invalid',
  'sharing_consent_missing',
])

export type QualificationOutcome = 'qualified' | 'qualified_with_flags' | 'needs_info' | 'held_for_review'

export type ScoreState = 'modeled' | 'placeholder' | 'missing'

export interface QualificationInput {
  claimType: string
  facts: Record<string, any>
  /** The parts of the underwriting result this reads; null when underwriting could not run. */
  underwriting: {
    liability: { grade: LiabilityGrade }
    severity: { primaryInjury: InjuryType; injuryCorroboration: 'coded' | 'imaging' | 'none' }
    documentation: { provenance: Partial<Record<string, DocumentationProvenance>> }
  } | null
  care: 'treated' | 'not_treated' | 'unknown'
  solStatus: 'ok' | 'expiring_soon' | 'expired' | 'unknown'
  jurisdictionState: string | null
  /** Decided exactly as the live gate decides them, so the two can be compared. */
  jurisdictionSupported: boolean
  claimTypeSupported: boolean
  attorneyOwned: boolean
  caseTypeConflicts: readonly string[]
  contact: { email: string | null; phone: string | null; emailVerified: boolean; phoneVerified: boolean }
  /** From the audited Consent table (or the legacy facts record), read without migrating it. */
  sharingAuthorized: boolean
  /** Medical records or bills are on file, so the lead package would carry medical information. */
  medicalInformationOnFile: boolean
  duplicateOfAssessmentId: string | null
  fraud: { hold: boolean; score: number; signalCodes: string[] } | null
  /** An admin already released a manual-review hold; representation was confirmed then. */
  manualReviewReleased: boolean
  /** The stored prediction scores, so placeholder 0.5 values are named rather than used. */
  storedScores: { overall?: number | null; liability?: number | null; causation?: number | null; damages?: number | null } | null
}

export interface QualificationDimensions {
  legalEligibility: 'eligible' | 'review'
  liability: LiabilityGrade | 'unknown'
  faultPosition: 'other_party' | 'shared' | 'self' | 'unsure' | 'unknown'
  causation: 'care_received' | 'no_care_yet' | 'care_not_expected' | 'unknown'
  injury: { classification: InjuryType | 'unknown'; corroboration: 'coded' | 'imaging' | 'self_reported' | 'unknown' }
  economicDamages: { reportedMedical: number; documentedMedical: number; state: 'documented' | 'reported_only' | 'none' }
  evidenceQuality: { medicalRecords: DocumentationProvenance | 'unknown'; medicalBills: DocumentationProvenance | 'unknown' }
  completeness: { missing: string[] }
  contactVerification: { emailPresent: boolean; phonePresent: boolean; emailVerified: boolean; phoneVerified: boolean; invalid: string[] }
  consent: { sharing: boolean; medicalAuthorization: 'granted' | 'missing' | 'not_applicable' }
  collectability: 'coverage_known' | 'coverage_unknown'
}

export interface LevelDecision {
  outcome: QualificationOutcome
  blocking: FlagCode[]
}

export interface QualificationResult {
  version: typeof QUALIFICATION_VERSION
  category: IncidentCategory
  dimensions: QualificationDimensions
  flags: QualificationFlag[]
  readiness: { ready: boolean; missing: string[] }
  matching: LevelDecision
  paidLead: LevelDecision
  /** The stored prediction scores' state; `placeholder` means the 0.5 default written by a non-modeling path. */
  caseStrength: ScoreState
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

function phoneDigits(phone: string | null | undefined): string {
  const digits = String(phone ?? '').replace(/\D/g, '')
  return digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits
}

/** A US number: ten digits, area code and exchange not starting with 0 or 1. */
function validPhone(phone: string): boolean {
  const d = phoneDigits(phone)
  return /^[2-9]\d{2}[2-9]\d{6}$/.test(d) && !/^(\d)\1{9}$/.test(d)
}

function percent(value: unknown): number | null {
  const n = Number(value)
  if (!Number.isFinite(n) || value === null || value === undefined || value === '') return null
  return n <= 1 ? Math.round(n * 100) : Math.round(n)
}

function posture(facts: Record<string, any>): Record<string, any> {
  return { ...(facts.plaintiffContext || {}), ...(facts.intakeData?.casePosture || {}) }
}

function faultPosition(facts: Record<string, any>): QualificationDimensions['faultPosition'] {
  const liability = facts.liability || {}
  const belief = liability.faultBelief ?? posture(facts).faultBelief
  const share = percent(liability.comparativeNegligence)
  if (belief === 'self' || (share !== null && share >= 50)) return 'self'
  if (belief === 'unsure') return 'unsure'
  if (belief === 'shared' || liability.comparativeFault === 'yes' || (share !== null && share > 0)) return 'shared'
  if (belief === 'other_party' || belief === 'other') return 'other_party'
  return 'unknown'
}

/** 0.5 across the board is the default several non-modeling paths write; it is not a measurement. */
export function scoreState(scores: QualificationInput['storedScores']): ScoreState {
  if (!scores) return 'missing'
  const values = [scores.overall, scores.liability, scores.causation, scores.damages]
  if (values.every((v) => v === null || v === undefined)) return 'missing'
  if (values.every((v) => v === 0.5)) return 'placeholder'
  return 'modeled'
}

function requiredAnswersMissing(category: IncidentCategory, facts: Record<string, any>, care: QualificationInput['care']): string[] {
  const missing: string[] = []
  const injury = Array.isArray(facts.injuries) ? facts.injuries[0] : null
  if (!facts.incident?.date) missing.push('incident date')
  if (!facts.venue?.state) missing.push('incident state')
  const injuryDescribed =
    Boolean(injury?.description) || (Array.isArray(injury?.bodyParts) && injury.bodyParts.length > 0) || (Array.isArray(injury?.diagnoses) && injury.diagnoses.length > 0)
  if (!injuryDescribed && category !== 'wrongful_death') missing.push('injury description')
  if (care === 'unknown' && !CARE_NOT_EXPECTED_FROM_CLAIMANT.has(category)) missing.push('whether you received medical care')
  if (!posture(facts).attorneyStatus) missing.push('whether you already have a lawyer')
  return missing
}

function hasCoverageInfo(facts: Record<string, any>): boolean {
  const insurance = facts.insurance || {}
  const coverage = facts.intakeData?.insuranceCoverage || {}
  return Boolean(
    insurance.carrier || insurance.policyLimit || insurance.at_fault_party_insurer || insurance.other_party_insurer ||
    coverage.otherPartyInsured === 'yes' || (coverage.defendantCoverageLimits && coverage.defendantCoverageLimits !== 'unknown'),
  )
}

function thirdPartyIdentified(facts: Record<string, any>): boolean {
  const branch = facts.intakeData?.branch || {}
  const text = `${facts.caseSubtype ?? ''} ${(facts.subtypes || []).join(' ')} ${branch.defendantType ?? ''} ${branch.thirdParty ?? ''}`.toLowerCase()
  return /third[_\s-]?party|contractor|equipment|manufacturer|vehicle|negligent[_\s-]?security|property[_\s-]?owner|landlord|business|venue/.test(text)
}

export function qualifyCase(input: QualificationInput): QualificationResult {
  const { facts, underwriting: uw, care } = input
  const category = incidentCategory(input.claimType)
  const flags: QualificationFlag[] = []
  const flag = (code: FlagCode, detail: string) => {
    if (!flags.some((f) => f.code === code)) flags.push({ code, class: FLAG_CLASS[code], detail })
  }
  const p = posture(facts)

  // Legal eligibility. All of these hold for a person rather than reject.
  if (input.attorneyOwned) flag('attorney_owned_case', 'The attorney who owns this case created or imported it')
  if (!input.jurisdictionSupported) flag('jurisdiction_unsupported', `Incident state ${input.jurisdictionState || 'unknown'} is not supported`)
  if (!input.claimTypeSupported) flag('claim_type_unsupported', `Claim type ${input.claimType || 'unknown'} is not supported`)
  if (input.solStatus === 'expired') flag('deadline_expired_unverified', 'The calculated filing deadline may have passed; an attorney must confirm')
  if (input.solStatus === 'unknown') flag('deadline_unknown', 'The filing deadline could not be calculated')
  if (input.solStatus === 'expiring_soon') flag('deadline_near', 'The filing deadline is near; only attorneys who take urgent filings')
  if (p.attorneyStatus === 'hired' && !input.manualReviewReleased) flag('claimant_represented', 'Claimant says they already hired a lawyer')
  if (p.acceptedSettlement === 'yes' || p.acceptedSettlement === 'yes_received') {
    flag('settlement_accepted', 'Claimant says they already accepted or received a settlement')
  } else if (p.acceptedSettlement === 'not_sure') {
    flag('settlement_status_uncertain', 'Claimant is not sure whether they accepted a settlement')
  }

  // Integrity.
  if (input.duplicateOfAssessmentId) flag('duplicate_case', 'The same contact submitted a case of this type for the same incident recently')
  if (input.fraud?.hold) flag('suspected_fraud', `Suspicion score ${input.fraud.score} (${input.fraud.signalCodes.join(', ') || 'signals'})`)
  if (input.caseTypeConflicts.length > 0) flag('conflicting_case_type', `Answers conflict with the selected incident type: ${input.caseTypeConflicts.join('; ')}`)
  const saidNoCare = facts.intakeData?.initialCare?.facility === 'none'
  if (saidNoCare && care === 'treated') flag('conflicting_treatment_answers', 'Claimant said no initial care but listed treatment')
  const injuredParty = facts.intakeData?.injuredParty
  if (category === 'wrongful_death' && injuredParty && injuredParty !== 'deceased') {
    flag('conflicting_case_type', `Wrongful death selected but the injured person is recorded as "${injuredParty}"`)
  }

  // Completeness and contact.
  const missing = requiredAnswersMissing(category, facts, care)
  if (missing.length > 0) flag('required_answers_missing', `Missing: ${missing.join(', ')}`)
  const email = (input.contact.email || '').trim()
  const phone = (input.contact.phone || '').trim()
  const invalid: string[] = []
  if (email && !EMAIL_RE.test(email)) invalid.push('email')
  if (phone && !validPhone(phone)) invalid.push('phone')
  if (!email && !phone) flag('contact_missing', 'No email or phone on the case')
  if (invalid.length > 0) flag('contact_invalid', `Invalid ${invalid.join(' and ')}`)
  if (!email || !input.contact.emailVerified) flag('email_unverified', email ? 'Email not verified' : 'No email on the case')
  if (!phone || !input.contact.phoneVerified) flag('phone_unverified', phone ? 'Phone not verified' : 'No phone on the case')

  // Consent.
  if (!input.sharingAuthorized) flag('sharing_consent_missing', 'Claimant has not authorized sharing the case with law firms')
  const medicalAuthorization: QualificationDimensions['consent']['medicalAuthorization'] = !input.medicalInformationOnFile
    ? 'not_applicable'
    : facts.consents?.hipaa === true
      ? 'granted'
      : 'missing'
  if (medicalAuthorization === 'missing') flag('medical_authorization_missing', 'Medical documents are on file without a HIPAA authorization')

  // Case substance. None of these hold a case.
  const careNotExpected = CARE_NOT_EXPECTED_FROM_CLAIMANT.has(category)
  const causation: QualificationDimensions['causation'] = careNotExpected
    ? 'care_not_expected'
    : care === 'treated' ? 'care_received' : care === 'not_treated' ? 'no_care_yet' : 'unknown'
  if (causation === 'unknown') flag('care_unknown', 'We do not know whether the claimant received care')
  if (causation === 'no_care_yet') {
    if (category === 'toxic') flag('latent_injury_unconfirmed', 'Exposure reported without care yet; injury may be latent')
    else flag('no_treatment_yet', 'No medical care yet; only attorneys who take pre-treatment cases')
  }

  const fault = faultPosition(facts)
  const grade = uw?.liability.grade ?? 'unknown'
  // Strict-liability bite statutes make a weak liability grade from generic signals misleading.
  if (grade === 'Weak' && category !== 'dog_bite') flag('liability_weak', 'Liability grade is Weak')
  if (fault === 'self') flag('liability_disputed', 'Claimant believes they were mostly at fault')
  else if (fault === 'unsure' || fault === 'shared') flag('liability_unclear', fault === 'shared' ? 'Claimant reports shared fault' : 'Claimant is unsure who was at fault')

  const primaryInjury = uw?.severity.primaryInjury ?? 'unknown'
  const corroboration = !uw ? 'unknown' : uw.severity.injuryCorroboration === 'none' ? 'self_reported' : uw.severity.injuryCorroboration
  if (uw && primaryInjury !== 'SOFT_TISSUE' && uw.severity.injuryCorroboration !== 'coded') {
    flag('serious_injury_uncorroborated', `${primaryInjury} is self-reported; priced as soft tissue until records confirm it`)
  }

  const damages = facts.damages || {}
  const documentedMedical = Number(damages.extracted_med_charges) || 0
  const reportedMedical = Number(damages.intake_med_charges ?? (damages.med_charges_source === 'documented' ? 0 : damages.med_charges)) || 0
  const damagesState = documentedMedical > 0 ? 'documented' : reportedMedical > 0 ? 'reported_only' : 'none'
  if (damagesState === 'reported_only') flag('bills_not_documented', 'Medical bills are reported, not documented')
  if (damagesState === 'none' && causation !== 'care_not_expected' && !Number(damages.wage_loss) && !Number(damages.extracted_wage_loss)) {
    flag('no_damages_reported', 'No medical bills or wage loss reported yet')
  }
  const provenance = uw?.documentation.provenance || {}
  const records = provenance.medicalRecords ?? 'unknown'
  const bills = provenance.medicalBills ?? 'unknown'
  if (records !== 'verified' || bills !== 'verified') flag('documentation_incomplete', 'Medical records or bills are not verified yet')
  const coverageKnown = hasCoverageInfo(facts)
  if (!coverageKnown) flag('coverage_unknown', 'Defendant insurance coverage is not known yet')

  // Incident-specific rules.
  if (category === 'workplace' && !thirdPartyIdentified(facts)) {
    flag('workers_comp_exclusivity', "No third party identified; may be limited to workers' compensation")
  }
  if (category === 'assault' && !thirdPartyIdentified(facts)) {
    flag('third_party_defendant_unconfirmed', 'No property owner or security provider identified as a defendant')
  }
  if (category === 'medmal') flag('specialist_review_required', 'Medical malpractice needs a specialist and expert review')
  // Intake does not ask how the claimant is related to the person who died, so standing is always open.
  if (category === 'wrongful_death' && !facts.intakeData?.relationshipToDecedent) {
    flag('survivor_standing_unconfirmed', "Claimant's relationship to the person who died is not recorded")
  }

  const strength = scoreState(input.storedScores)
  if (strength === 'placeholder') flag('case_strength_not_modeled', 'Stored scores are the 0.5 default, not a model output')

  const dimensions: QualificationDimensions = {
    legalEligibility: flags.some((f) => LEGAL.has(f.code)) ? 'review' : 'eligible',
    liability: grade,
    faultPosition: fault,
    causation,
    injury: { classification: primaryInjury, corroboration },
    economicDamages: { reportedMedical, documentedMedical, state: damagesState },
    evidenceQuality: { medicalRecords: records, medicalBills: bills },
    completeness: { missing },
    contactVerification: {
      emailPresent: Boolean(email),
      phonePresent: Boolean(phone),
      emailVerified: Boolean(email) && input.contact.emailVerified,
      phoneVerified: Boolean(phone) && input.contact.phoneVerified,
      invalid,
    },
    consent: { sharing: input.sharingAuthorized, medicalAuthorization },
    collectability: coverageKnown ? 'coverage_known' : 'coverage_unknown',
  }

  return {
    version: QUALIFICATION_VERSION,
    category,
    dimensions,
    flags,
    readiness: { ready: missing.length === 0, missing },
    matching: decide(flags.filter((f) => BLOCKS_MATCHING.has(f.code) || f.class === 'informational' || f.class === 'attorney_alignment')),
    paidLead: decide(flags),
    caseStrength: strength,
  }
}

function decide(flags: QualificationFlag[]): LevelDecision {
  const of = (c: FlagClass) => flags.filter((f) => f.class === c).map((f) => f.code)
  const review = of('manual_review')
  if (review.length > 0) return { outcome: 'held_for_review', blocking: review }
  const info = of('needs_info')
  if (info.length > 0) return { outcome: 'needs_info', blocking: info }
  if (flags.length > 0) return { outcome: 'qualified_with_flags', blocking: [] }
  return { outcome: 'qualified', blocking: [] }
}

/** Flags of a class, for display and for comparing against attorney preferences. */
export function flagsOfClass(result: QualificationResult, cls: FlagClass): FlagCode[] {
  return result.flags.filter((f) => f.class === cls).map((f) => f.code)
}
