/**
 * Qualification and self-reported-diagnosis benchmark (analysis only; no AI, network or DB).
 *
 * Runs synthetic intakes through the same engines as the valuation benchmark and
 * reports, per scenario, what production decides today from the stored scores
 * next to what the proposed separated qualification would decide. Nothing here
 * changes a threshold: the proposed rules live only in this file.
 *
 * Set QUALIFICATION_BENCH_OUT to a file path to write the markdown report.
 */
import { writeFileSync } from 'fs'
import { describe, expect, it, vi } from 'vitest'

const SEEDED_TIERS = [
  { id: 'tier-1', tierNumber: 1, name: 'Tier 1', minSettlementRange: 0, maxSettlementRange: 25000, promotionRules: null, isActive: true },
  { id: 'tier-2', tierNumber: 2, name: 'Tier 2', minSettlementRange: 25000, maxSettlementRange: 100000, promotionRules: null, isActive: true },
  { id: 'tier-3', tierNumber: 3, name: 'Tier 3', minSettlementRange: 100000, maxSettlementRange: 500000, promotionRules: null, isActive: true },
  { id: 'tier-4', tierNumber: 4, name: 'Tier 4', minSettlementRange: 500000, maxSettlementRange: null, promotionRules: null, isActive: true },
]

vi.mock('./lib/prisma', () => ({
  prisma: { caseTier: { findMany: vi.fn(async () => SEEDED_TIERS) } },
}))

import { AssessmentWrite } from './lib/validators'
import { validateCaseTypeFromFacts } from './lib/case-type-validation'
import { buildMedicalProfile } from './lib/medical-profile'
import { computeFeatures, predictViabilityHeuristic } from './lib/prediction'
import { underwriteCase, reconcileValueBandsWithUnderwriting, reconcileViabilityWithUnderwriting } from './lib/underwriting-engine'
import { IDENTITY_CALIBRATION } from './lib/valuation-config'
import { classifyCase } from './lib/case-tier-classifier'
import { careReceived } from './lib/treatment-episodes'
import { qualifyCase, type QualificationInput, type QualificationOutcome } from './lib/qualification'
import { DEFAULT_MATCHING_RULES, getPreRoutingGateOptions } from './lib/matching-rules-config'
import { normalizeClaimTypeForSOL } from './lib/solRules'

const GATE = getPreRoutingGateOptions(DEFAULT_MATCHING_RULES)

/** What the claimant and the platform know beyond the intake answers. Defaults are a clean, verified case. */
type Signals = Partial<Pick<QualificationInput,
  'solStatus' | 'attorneyOwned' | 'caseTypeConflicts' | 'contact' | 'sharingAuthorized' | 'duplicateOfAssessmentId' | 'fraud' | 'manualReviewReleased'
>> & { posture?: Record<string, unknown>; state?: string; hipaa?: boolean; extraIntake?: Record<string, unknown>; caseSubtype?: string }

const CLEAN: Required<Pick<QualificationInput, 'solStatus' | 'contact' | 'sharingAuthorized'>> = {
  solStatus: 'ok',
  contact: { email: 'pat@example.com', phone: '4155552671', emailVerified: true, phoneVerified: true },
  sharingAuthorized: true,
}

const BILLS: Record<string, number> = { none: 0, under_2500: 2500, '2500_10000': 7500, '10000_50000': 30000, over_50000: 50000 }

type Scenario = {
  severity?: 'minor' | 'moderate' | 'serious' | 'surgery'
  firstCare?: string[]
  regions?: Record<string, string[]>
  imaging?: string[]
  surgeryStatus?: string
  billRange?: keyof typeof BILLS
  diagnoses?: string[]
  narrative?: string
  liability?: Record<string, unknown>
  /** Claimant said "yes, I missed work" with no amount: what question-facts-sync stores today. */
  missedWorkPlaceholder?: boolean
  /** Records uploaded but not yet read. */
  recordsUnread?: boolean
  documented?: { medCharges: number; icd: string[]; cpt: string[] }
  claimType?: string
  signals?: Signals
}

const NARRATIVE = 'I was stopped at a red light and was hit from behind.'
const AT_FAULT = { crashType: 'rear_end', faultBelief: 'other_party', comparativeFault: 'no', comparativeNegligence: 0 }
const OTHER_AT_FAULT = { faultBelief: 'other_party', comparativeFault: 'no', comparativeNegligence: 0 }

const CATEGORY_NARRATIVE: Record<string, string> = {
  auto: NARRATIVE,
  slip_and_fall: 'I slipped on a spilled liquid in a grocery aisle with no warning sign and fell.',
  workplace_injury: "A contractor's scaffold collapsed on the job site and I fell.",
  medmal: 'The surgeon operated on the wrong knee and I needed a second surgery.',
  dog_bite: "My neighbor's dog got out of the yard and bit my forearm.",
  product: 'The space heater caught fire while in normal use and burned my hand.',
  intentional_tort: 'I was assaulted in the parking garage of an apartment complex with broken lights and no security.',
  toxic_exposure: 'Mold in my rental unit was reported for months and never fixed; I have breathing problems.',
  nursing_home_abuse: 'My mother developed bedsores and fell repeatedly at her nursing home.',
  wrongful_death: 'My husband was killed when a truck ran a red light.',
  high_severity_surgery: 'A delivery truck hit my car and I needed spinal fusion surgery.',
}

function payload(s: Scenario) {
  const bills = s.documented ? s.documented.medCharges : BILLS[s.billRange ?? '2500_10000']
  const claimType = s.claimType ?? 'auto'
  const sig = s.signals ?? {}
  return {
    claimType,
    caseSubtype: sig.caseSubtype ?? (claimType === 'auto' ? 'rear_end' : claimType),
    venue: { state: sig.state ?? 'CA', county: 'Los Angeles' },
    incident: { date: '2026-09-01', location: 'Los Angeles, CA', narrative: s.narrative ?? CATEGORY_NARRATIVE[claimType] ?? NARRATIVE },
    injuries: [{
      description: s.severity ?? 'moderate',
      bodyParts: Object.keys(s.regions ?? {}).map((part) => ({ part, severity: 'unspecified' })),
      priorInjury: 'none',
      concussionSymptoms: [],
      lifestyleImpact: [],
      diagnoses: s.diagnoses ?? [],
      fracture: false,
      tbi: false,
    }],
    treatment: [
      ...(s.firstCare ?? ['urgent_care']).filter((t) => t !== 'none').map((t) => ({ type: t, notes: '' })),
      ...Object.entries(s.regions ?? {}).flatMap(([region, codes]) => codes.map((code) => ({ type: code, region, notes: '' }))),
      ...(s.imaging ?? []).map((imaging) => ({ type: 'imaging', imaging })),
      ...(s.surgeryStatus ? [{ type: 'surgery_status', status: s.surgeryStatus }] : []),
    ],
    liability: s.liability ?? (claimType === 'auto' ? AT_FAULT : OTHER_AT_FAULT),
    damages: {
      med_charges: bills,
      intake_med_charges: s.documented ? 0 : bills,
      med_charges_source: s.documented ? 'documented' : 'self_reported',
      bills_complete: false,
      medical_bill_range: s.billRange ?? '2500_10000',
      wage_loss: 0,
      estimated_out_of_pocket: 0,
      estimated_property_damage: 0,
    },
    insurance: {},
    consents: { tos: true, privacy: true, ml_use: true, ...(sig.hipaa === false ? {} : { hipaa: true }) },
    intakeData: {
      casePosture: { attorneyStatus: 'no', acceptedSettlement: 'no', ...(sig.posture ?? {}) },
      insuranceCoverage: { otherPartyInsured: 'yes' },
      injuredParty: claimType === 'wrongful_death' ? 'deceased' : 'self',
      ...(s.firstCare?.includes('none') ? { initialCare: { facility: 'none' } } : {}),
      ...(sig.extraIntake ?? {}),
    },
  }
}

type LiveDecision = { outcome: QualificationOutcome | 'blocked_at_submit'; reason: string }

/**
 * api/src/lib/pre-routing-gate.ts today, check for check and in its order, on
 * the matching-rules defaults. A contact duplicate never reaches the gate: the
 * submit handler answers 409 first.
 */
function liveGateToday(s: Scenario, facts: Record<string, any>, caseScore: number, evidenceScore: number): LiveDecision {
  const sig = { ...CLEAN, ...(s.signals ?? {}) }
  if (sig.duplicateOfAssessmentId) return { outcome: 'blocked_at_submit', reason: 'contact duplicate (409 at submit)' }
  if (sig.attorneyOwned) return { outcome: 'held_for_review', reason: 'attorney-owned' }
  if (facts.intakeData?.casePosture?.attorneyStatus === 'hired' && !sig.manualReviewReleased) return { outcome: 'held_for_review', reason: 'represented' }
  if (caseScore < GATE.minCaseScore) return { outcome: 'held_for_review', reason: `case score ${caseScore.toFixed(2)}` }
  if (evidenceScore < GATE.minEvidenceScore) return { outcome: 'needs_info', reason: 'evidence score' }
  const state = String(facts.venue?.state || '').toUpperCase()
  if (!GATE.supportedJurisdictions.includes(state)) return { outcome: 'held_for_review', reason: `state ${state}` }
  const claim = normalizeClaimTypeForSOL(s.claimType ?? 'auto')
  if (!GATE.supportedClaimTypes.some((t) => t.toLowerCase() === claim)) return { outcome: 'held_for_review', reason: `claim type ${claim} unsupported` }
  if (sig.solStatus !== 'ok') return { outcome: 'held_for_review', reason: `deadline ${sig.solStatus}` }
  if (!sig.sharingAuthorized) return { outcome: 'needs_info', reason: 'sharing consent' }
  if (sig.fraud?.hold) return { outcome: 'held_for_review', reason: 'fraud' }
  return { outcome: 'qualified', reason: 'passes' }
}

async function run(s: Scenario) {
  const parsed = AssessmentWrite.parse(payload(s)) as Record<string, any>
  const facts: Record<string, any> = {
    ...parsed,
    caseTypeValidation: validateCaseTypeFromFacts(parsed.claimType, parsed),
    medicalProfile: buildMedicalProfile(parsed),
  }
  if (s.missedWorkPlaceholder) facts.damages.estimated_wage_loss = 5000
  if (s.documented) {
    facts.damages.extracted_med_charges = s.documented.medCharges
    facts.clinical = { icdCodes: s.documented.icd, cptCodes: s.documented.cpt }
    facts.evidence = ['medical_records', 'medical_bills']
  }
  const evidenceFiles = s.documented
    ? [{ category: 'medical_records', originalName: 'records.pdf', aiClassification: 'medical_record' }, { category: 'bills', originalName: 'bills.pdf', aiClassification: 'medical_bill' }]
    : s.recordsUnread
      ? [{ category: 'medical_records', originalName: 'records.pdf' }]
      : []

  const input = { claimType: s.claimType ?? 'auto', venueState: facts.venue?.state ?? 'CA', venueCounty: 'Los Angeles', facts, evidenceFiles }
  const features = computeFeatures({ id: 'bench', ...input } as any)
  const heuristic = predictViabilityHeuristic(features, IDENTITY_CALIBRATION)
  const uw = underwriteCase(input, IDENTITY_CALIBRATION)
  const bands = reconcileValueBandsWithUnderwriting(heuristic.value_bands, uw.settlement, uw.liability)
  const viability = reconcileViabilityWithUnderwriting(heuristic.viability, uw)
  const tier = await classifyCase(input.claimType, facts, { bands: { median: bands.median } }, input.venueState)

  // Production today (api/src/lib/pre-routing-gate.ts with matching-rules defaults).
  const caseScore = (viability.liability + viability.damages) / 2
  const d = facts.damages
  const evidenceScore = Math.min(1, 0.25 + 0.15 + Math.min(0.4, evidenceFiles.length * 0.1) + (d.med_charges || d.med_paid || d.wage_loss ? 0.2 : 0))
  const currentPass = caseScore >= 0.25 && evidenceScore >= 0.1
  // routing.ts reads facts.severity || injuries[0].severity for attorney minimum-severity filters.
  const matcherSeverity = Number(facts.severity || facts.injuries?.[0]?.severity || 0) || 0

  const sig = { ...CLEAN, ...(s.signals ?? {}) }
  const state = String(facts.venue?.state || '').toUpperCase()
  const gateClaim = normalizeClaimTypeForSOL(input.claimType)
  const proposed = qualifyCase({
    claimType: input.claimType,
    facts,
    underwriting: uw,
    care: careReceived(facts),
    solStatus: sig.solStatus,
    jurisdictionState: state,
    jurisdictionSupported: GATE.supportedJurisdictions.includes(state),
    claimTypeSupported: GATE.supportedClaimTypes.some((t) => t.toLowerCase() === gateClaim),
    attorneyOwned: Boolean(sig.attorneyOwned),
    caseTypeConflicts: sig.caseTypeConflicts ?? [],
    contact: sig.contact,
    sharingAuthorized: sig.sharingAuthorized,
    medicalInformationOnFile: evidenceFiles.length > 0,
    duplicateOfAssessmentId: sig.duplicateOfAssessmentId ?? null,
    fraud: sig.fraud ?? { hold: false, score: 0, signalCodes: [] },
    manualReviewReleased: Boolean(sig.manualReviewReleased),
    storedScores: { overall: viability.overall, liability: viability.liability, causation: viability.causation, damages: viability.damages },
  })
  const live = liveGateToday(s, facts, caseScore, evidenceScore)
  return {
    live,
    injury: uw.severity.primaryInjury,
    pricedAs: uw.severity.valuationInjury,
    corroboration: uw.severity.injuryCorroboration,
    diagnosisSource: uw.documentation.provenance.diagnoses,
    uwSeverity: `${uw.severity.tier} ${uw.severity.score}`,
    heuristicLevel: features.severityScore.level,
    settlement: uw.settlement.expected,
    tier: tier.tierNumber,
    liabilityGrade: uw.liability.grade,
    viability: [viability.overall, viability.liability, viability.causation, viability.damages].map((n) => Number(n.toFixed(2))),
    caseScore: Number(caseScore.toFixed(2)),
    currentPass,
    hot: viability.overall >= 0.75,
    matcherSeverity,
    wageProofForRouting: Boolean(d.wage_loss || facts.caseAcceleration?.wageLoss),
    care: careReceived(facts),
    proposed,
  }
}

const REGIONS = ['neck', 'lower_back', 'shoulder', 'knee', 'upper_back']
const pick = (n: number, codes: string[]) => Object.fromEntries(REGIONS.slice(0, n).map((r) => [r, codes]))

const QUALIFICATION: [string, string, Scenario][] = [
  ['Q1', 'Rear-end, PT on 1 region, $2.5k-$10k reported', { regions: pick(1, ['pt']) }],
  ['Q2', 'Same, PT on 5 regions', { regions: pick(5, ['pt']) }],
  ['Q3', 'Minor, under $2.5k, nothing documented', { severity: 'minor', billRange: 'under_2500', regions: pick(1, ['pt']) }],
  ['Q4', 'Coded herniation + MRI, $30k documented', { severity: 'serious', regions: { lower_back: ['pt', 'mri'] }, imaging: ['mri'], documented: { medCharges: 30000, icd: ['M51.26'], cpt: ['72148'] } }],
  ['Q5', 'No treatment, no bills', { firstCare: ['none'], billRange: 'none' }],
  ['Q6', 'Treatment status unknown', { firstCare: [], billRange: 'none' }],
  ['Q7', 'Claimant believes they were at fault', { regions: pick(1, ['pt']), liability: { crashType: 'rear_end', faultBelief: 'self', comparativeFault: 'yes', comparativeNegligence: 80 } }],
  ['Q8', 'Fault unsure, 50% comparative', { regions: pick(1, ['pt']), liability: { crashType: 'other', faultBelief: 'unsure', comparativeFault: 'yes', comparativeNegligence: 50 } }],
  ['Q9', 'Missed work, no amount (placeholder $5k)', { regions: pick(1, ['pt']), missedWorkPlaceholder: true }],
  ['Q10', 'Surgery recommended, over $50k reported', { severity: 'surgery', billRange: 'over_50000', regions: { lower_back: ['pt', 'surgery'] }, surgeryStatus: 'recommended' }],
]

/** One complete, verified, typical case per incident category the intake offers. */
const CATEGORIES: [string, string, Scenario][] = [
  ['C1', 'Vehicle: rear-end, PT, $2.5k-$10k reported', { claimType: 'auto', regions: pick(1, ['pt']) }],
  ['C2', 'Slip / trip: grocery spill, PT', { claimType: 'slip_and_fall', regions: { knee: ['pt'] } }],
  ['C3', 'Workplace: scaffold collapse, contractor named', { claimType: 'workplace_injury', regions: { lower_back: ['pt'] }, signals: { caseSubtype: 'third_party_contractor' } }],
  ['C4', 'Medical malpractice: wrong-site surgery', { claimType: 'medmal', severity: 'surgery', regions: { knee: ['surgery'] }, surgeryStatus: 'completed', billRange: 'over_50000' }],
  ['C5', 'Animal bite: forearm, urgent care', { claimType: 'dog_bite', regions: { arm: ['urgent_care'] } }],
  ['C6', 'Defective product: heater burn', { claimType: 'product', regions: { hand_wrist: ['urgent_care'] } }],
  ['C7', 'Assault / negligent security: apartment garage', { claimType: 'intentional_tort', regions: { head: ['er'] }, signals: { caseSubtype: 'negligent_security' } }],
  ['C8', 'Toxic exposure: rental mold, treated', { claimType: 'toxic_exposure', regions: { chest: ['primary_care'] } }],
  ['C9', 'Nursing home abuse: bedsores and falls', { claimType: 'nursing_home_abuse', severity: 'serious', regions: { hip: ['hospital'] }, billRange: '10000_50000' }],
  ['C10', 'Wrongful death: spouse, truck ran red light', { claimType: 'wrongful_death', severity: 'surgery', firstCare: ['none'], billRange: 'none' }],
  ['C11', 'Catastrophic: spinal fusion completed', { claimType: 'high_severity_surgery', severity: 'surgery', regions: { lower_back: ['surgery'] }, surgeryStatus: 'completed', billRange: 'over_50000' }],
]

/** Edge cases the approval named, spread across categories. */
const EDGES: [string, string, Scenario][] = [
  ['E1', 'Vehicle: deadline expired (calculated)', { regions: pick(1, ['pt']), signals: { solStatus: 'expired' } }],
  ['E2', 'Slip: deadline could not be calculated', { claimType: 'slip_and_fall', regions: { knee: ['pt'] }, signals: { solStatus: 'unknown' } }],
  ['E3', 'Dog bite: deadline near', { claimType: 'dog_bite', regions: { arm: ['urgent_care'] }, signals: { solStatus: 'expiring_soon' } }],
  ['E4', 'Vehicle: already hired a lawyer', { regions: pick(1, ['pt']), signals: { posture: { attorneyStatus: 'hired' } } }],
  ['E5', 'Product: already accepted a settlement', { claimType: 'product', regions: { hand_wrist: ['urgent_care'] }, signals: { posture: { acceptedSettlement: 'yes' } } }],
  ['E6', 'Vehicle: settlement received', { regions: pick(1, ['pt']), signals: { posture: { acceptedSettlement: 'yes_received' } } }],
  ['E7', 'Vehicle: unsure whether they settled', { regions: pick(1, ['pt']), signals: { posture: { acceptedSettlement: 'not_sure' } } }],
  ['E8', 'Workplace: no sharing consent', { claimType: 'workplace_injury', regions: { lower_back: ['pt'] }, signals: { sharingAuthorized: false } }],
  ['E9', 'Records on file, no HIPAA authorization', { severity: 'serious', regions: { lower_back: ['pt'] }, recordsUnread: true, signals: { hipaa: false } }],
  ['E10', 'Invalid email', { regions: pick(1, ['pt']), signals: { contact: { email: 'pat@', phone: '4155552671', emailVerified: false, phoneVerified: true } } }],
  ['E11', 'Fake phone 555-555-5555', { regions: pick(1, ['pt']), signals: { contact: { email: 'pat@example.com', phone: '5555555555', emailVerified: true, phoneVerified: false } } }],
  ['E12', 'Email verified, phone not verified', { regions: pick(1, ['pt']), signals: { contact: { email: 'pat@example.com', phone: '4155552671', emailVerified: true, phoneVerified: false } } }],
  ['E13', 'No phone on the case', { regions: pick(1, ['pt']), signals: { contact: { email: 'pat@example.com', phone: null, emailVerified: true, phoneVerified: false } } }],
  ['E14', 'Duplicate of a case submitted last week', { regions: pick(1, ['pt']), signals: { duplicateOfAssessmentId: 'earlier' } }],
  ['E15', 'Suspected fraud (score 60)', { regions: pick(1, ['pt']), signals: { fraud: { hold: true, score: 60, signalCodes: ['document_identity_mismatch'] } } }],
  ['E16', 'Conflicting: narrative describes a different incident type', { regions: pick(1, ['pt']), signals: { caseTypeConflicts: ['narrative describes a dog bite'] } }],
  ['E17', 'Conflicting: "no care" but treatment listed', { firstCare: ['none'], regions: pick(1, ['pt']) }],
  ['E18', 'Slip: no treatment yet, no bills', { claimType: 'slip_and_fall', firstCare: ['none'], billRange: 'none' }],
  ['E19', 'Toxic: no care yet', { claimType: 'toxic_exposure', firstCare: ['none'], billRange: 'none' }],
  ['E20', 'Workplace: no third party named', { claimType: 'workplace_injury', regions: { lower_back: ['pt'] } }],
  ['E21', 'Assault: no property owner or security provider', { claimType: 'intentional_tort', regions: { head: ['er'] }, signals: { caseSubtype: 'assault' } }],
  ['E22', 'Unsupported state (WY)', { regions: pick(1, ['pt']), signals: { state: 'WY' } }],
  ['E23', 'Wrongful death recorded with injured party "self"', { claimType: 'wrongful_death', severity: 'surgery', firstCare: ['none'], billRange: 'none', signals: { extraIntake: { injuredParty: 'self' } } }],
  ['E24', 'Represented, hold released by an admin', { regions: pick(1, ['pt']), signals: { posture: { attorneyStatus: 'hired' }, manualReviewReleased: true } }],
]

const DIAGNOSES: [string, string, Scenario][] = [
  ['F0', 'Fracture: symptoms only (serious, no diagnosis named)', { severity: 'serious', regions: { hand_wrist: ['urgent_care'] } }],
  ['F1', 'Fracture: claimant names "fracture"', { severity: 'serious', diagnoses: ['fracture'] }],
  ['F2', 'Fracture: named + X-ray reported', { severity: 'serious', diagnoses: ['fracture'], imaging: ['xray'] }],
  ['F3', 'Fracture: named + records uploaded, not read', { severity: 'serious', diagnoses: ['fracture'], recordsUnread: true }],
  ['F4', 'Fracture: coded in records (S52.501A, X-ray 73090), $12k documented', { severity: 'serious', diagnoses: ['fracture'], documented: { medCharges: 12000, icd: ['S52.501A'], cpt: ['73090'] } }],
  ['H1', 'Herniation: claimant names it', { severity: 'serious', diagnoses: ['herniated disc'] }],
  ['H2', 'Herniation: named + MRI reported', { severity: 'serious', diagnoses: ['herniated disc'], imaging: ['mri'] }],
  ['H3', 'Herniation: coded (M51.26, MRI 72148), $30k documented', { severity: 'serious', diagnoses: ['herniated disc'], documented: { medCharges: 30000, icd: ['M51.26'], cpt: ['72148'] } }],
  ['T1', 'Concussion: claimant names it', { severity: 'serious', diagnoses: ['concussion'] }],
  ['T2', 'Concussion: coded (S06.0X0A), $8k documented', { severity: 'serious', diagnoses: ['concussion'], documented: { medCharges: 8000, icd: ['S06.0X0A'], cpt: [] } }],
  ['N1', 'Soft tissue, narrative mentions a "broken taillight"', { regions: pick(1, ['pt']), narrative: 'I was stopped at a light and was rear-ended. Their car had a broken taillight.' }],
  ['N2', 'Soft tissue, narrative says "I thought I would die"', { regions: pick(1, ['pt']), narrative: 'I was rear-ended on the freeway and thought I would die.' }],
  ['F5', 'Fracture: named + X-ray charge on documented bills, no diagnosis code', { severity: 'serious', diagnoses: ['fracture'], documented: { medCharges: 7500, icd: [], cpt: ['73090'] } }],
  ['H4', 'Herniation: named + MRI charge on documented bills, no diagnosis code', { severity: 'serious', diagnoses: ['herniated disc'], documented: { medCharges: 7500, icd: [], cpt: ['72148'] } }],
  ['R1', 'Radiculopathy: claimant names it', { severity: 'serious', diagnoses: ['radiculopathy'] }],
  ['R2', 'Radiculopathy: coded (M54.16), $15k documented', { severity: 'serious', diagnoses: ['radiculopathy'], documented: { medCharges: 15000, icd: ['M54.16'], cpt: [] } }],
  ['N3', 'Narrative: "broke my windshield"', { regions: pick(1, ['pt']), narrative: 'I was rear-ended and a rock broke my windshield.' }],
  ['N4', 'Narrative: "no fracture" (negated)', { regions: pick(1, ['pt']), narrative: 'I was rear-ended. The ER said there was no fracture.' }],
  ['N5', 'Narrative: passenger broke her arm', { regions: pick(1, ['pt']), narrative: 'I was rear-ended. My passenger broke her arm.' }],
  ['N6', 'Narrative: prior fracture years ago', { regions: pick(1, ['pt']), narrative: 'I was rear-ended. I broke my wrist years ago.' }],
  ['N7', 'Narrative: suspected fracture', { regions: pick(1, ['pt']), narrative: 'I was rear-ended. I think I might have a fracture in my wrist.' }],
  ['N8', 'Narrative only: "I fractured my wrist", not in answers', { regions: pick(1, ['pt']), narrative: 'I was rear-ended and fractured my wrist.' }],
  ['N9', 'Narrative: "it nearly killed me"', { regions: pick(1, ['pt']), narrative: 'I was rear-ended on the freeway. It nearly killed me, it was a fatal-looking crash.' }],
]

type Row = [string, string, Awaited<ReturnType<typeof run>>]
const k = (n: number) => `$${Math.round(n / 1000)}k`

const routes = (o: string) => o === 'qualified' || o === 'qualified_with_flags'

function qualificationTable(rows: Row[]) {
  const head = '| # | Scenario | Liability | Care | Injury (corroboration) | Live gate today | Ready | Matching | Paid lead | Blocking | Other flags (class) | Routing changes? |'
  const body = rows.map(([id, label, r]) => {
    const p = r.proposed
    const blocking = p.paidLead.blocking.join(', ') || '–'
    const other = p.flags.filter((f) => !p.paidLead.blocking.includes(f.code)).map((f) => `${f.code} (${f.class})`).join('; ') || '–'
    const changes = routes(r.live.outcome) === routes(p.paidLead.outcome) ? '' : `**${r.live.outcome} → ${p.paidLead.outcome}**`
    return `| ${id} | ${label} | ${r.liabilityGrade} | ${r.care} | ${p.dimensions.injury.classification} (${p.dimensions.injury.corroboration}) | ${r.live.outcome}${r.live.outcome === 'qualified' ? '' : ` (${r.live.reason})`} | ${p.readiness.ready ? 'yes' : 'no'} | ${p.matching.outcome} | ${p.paidLead.outcome} | ${blocking} | ${other} | ${changes} |`
  })
  return [head, '|' + '---|'.repeat(12), ...body].join('\n')
}

function summary(rows: Row[]) {
  const count = (pick: (r: Row[2]) => string) => rows.reduce<Record<string, number>>((acc, [, , r]) => ({ ...acc, [pick(r)]: (acc[pick(r)] ?? 0) + 1 }), {})
  const fmt = (o: Record<string, number>) => Object.entries(o).map(([k, v]) => `${k} ${v}`).join(', ')
  const changed = rows.filter(([, , r]) => routes(r.live.outcome) !== routes(r.proposed.paidLead.outcome))
  return [
    `- Live gate today: ${fmt(count((r) => r.live.outcome))}`,
    `- Proposed matching: ${fmt(count((r) => r.proposed.matching.outcome))}`,
    `- Proposed paid lead: ${fmt(count((r) => r.proposed.paidLead.outcome))}`,
    `- Routing decision changes (routes vs does not route): ${changed.length} of ${rows.length}${changed.length ? ` (${changed.map(([id]) => id).join(', ')})` : ''}`,
  ].join('\n')
}

function diagnosisTable(rows: Row[]) {
  const head = '| # | Evidence level | Classified as | Priced as | Corroboration | Diagnosis source | UW severity | Heuristic level | Settlement exp. | Tier | Stored dmg | Hot case | Matcher severity |'
  const body = rows.map(([id, label, r]) =>
    `| ${id} | ${label} | ${r.injury} | ${r.pricedAs} | ${r.corroboration} | ${r.diagnosisSource} | ${r.uwSeverity} | ${r.heuristicLevel} | ${k(r.settlement)} | ${r.tier} | ${r.viability[3]} | ${r.hot ? 'yes' : 'no'} | ${r.matcherSeverity} |`)
  return [head, '|' + '---|'.repeat(13), ...body].join('\n')
}

describe('qualification and diagnosis benchmark', () => {
  it('is deterministic and writes the report on request', async () => {
    const runAll = (list: [string, string, Scenario][]) => Promise.all(list.map(async ([id, label, s]) => [id, label, await run(s)] as Row))
    const qualification = await runAll(QUALIFICATION)
    const categories = await runAll(CATEGORIES)
    const edges = await runAll(EDGES)
    const diagnoses = await runAll(DIAGNOSES)
    expect(await runAll(QUALIFICATION)).toEqual(qualification)

    const byId = (rows: Row[], id: string) => rows.find(([rid]) => rid === id)![2].proposed
    // Every incident category is covered.
    expect(new Set(categories.map(([, , r]) => r.proposed.category)).size).toBe(11)
    // Never held or asked for more solely for no treatment, incomplete documents or disputed fault.
    for (const [id] of [['Q5'], ['Q7'], ['Q8'], ['Q3']]) expect(routes(byId(qualification, id).paidLead.outcome)).toBe(true)
    expect(routes(byId(edges, 'E18').paidLead.outcome)).toBe(true)
    // Holds the approval named.
    for (const id of ['E1', 'E2', 'E4', 'E5', 'E6', 'E14', 'E15', 'E22']) expect(byId(edges, id).paidLead.outcome).toBe('held_for_review')
    // A matchable case is not automatically a paid lead.
    for (const id of ['E12', 'E13', 'E9']) {
      expect(byId(edges, id).matching.outcome).not.toBe('needs_info')
      expect(byId(edges, id).paidLead.outcome).toBe('needs_info')
    }

    const out = process.env.QUALIFICATION_BENCH_OUT
    if (out) {
      writeFileSync(out, [
        '## All 11 incident categories: live gate today vs proposed qualification (shadow)',
        '', summary(categories), '', qualificationTable(categories), '',
        '## Edge cases: deadlines, representation, settlement, consent, contact, duplicates, fraud, conflicts',
        '', summary(edges), '', qualificationTable(edges), '',
        '## Vehicle scenarios from the original analysis',
        '', summary(qualification), '', qualificationTable(qualification), '',
        '## Self-reported diagnoses across evidence levels',
        '', diagnosisTable(diagnoses), '',
        `Wage proof counted for routing (\`wage_loss_present\`) in Q9: ${qualification.find(([id]) => id === 'Q9')![2].wageProofForRouting}`,
        '',
      ].join('\n'))
    }
    if (process.env.QUALIFICATION_BENCH_JSON) writeFileSync(process.env.QUALIFICATION_BENCH_JSON, JSON.stringify({ categories, edges, qualification, diagnoses }, null, 2))
  })
})
