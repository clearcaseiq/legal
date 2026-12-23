import { applyCoverageCeiling, resolveCoverageCeiling, type CoverageCeiling } from './coverage-ceiling'
import { analyzeClinicalCodes, INJURY_TYPE_RANK, type ClinicalCodeAnalysis } from './clinical-codes'
import { analyzeTreatmentChronology, type ChronologyAnalysis } from './treatment-chronology'
import { careReceived, scoringMonths, treatmentDuration } from './treatment-episodes'
import { getValuationCalibration, isIdentity, type ValuationCalibration } from './valuation-config'
import { liabilityGrade, type LiabilityGrade } from './liability-grade'

export type { LiabilityGrade } from './liability-grade'
export type InjuryType =
  | 'SOFT_TISSUE'
  | 'DISC_BULGE'
  | 'DISC_HERNIATION'
  | 'RADICULOPATHY'
  | 'TBI_MILD'
  | 'TBI_MODERATE'
  | 'TBI_SEVERE'
  | 'BROKEN_BONE'
  | 'SPINAL_CORD'
  | 'WRONGFUL_DEATH'

export interface LiabilityResult {
  score: number
  grade: LiabilityGrade
  positives: string[]
  negatives: string[]
}

export interface SeverityResult {
  score: number
  tier: string
  primaryInjury: InjuryType
  /** Whether documented codes, rather than narrative text, set the injury. */
  injurySource: 'narrative' | 'clinical_codes'
  /**
   * The injury the settlement is priced at. Equal to `primaryInjury` except
   * where an imaging-dependent diagnosis rests on narrative text alone, which
   * prices at soft tissue until something objective says otherwise.
   */
  valuationInjury: InjuryType
  /** What objectively supports the injury: codes, an imaging bill, or nothing. */
  injuryCorroboration: 'coded' | 'imaging' | 'none'
  /**
   * Procedures the claimant actually underwent, which is what earns the
   * non-economic premium. A surgery that was only recommended raises severity
   * without raising the multiple, because a recommendation is not a procedure.
   */
  proceduresPerformed: { surgery: boolean; injections: number }
  clinicalCodes: ClinicalCodeAnalysis
  factors: string[]
}

export interface TreatmentResult {
  score: number
  grade: 'Weak' | 'Developing' | 'Good' | 'Strong'
  chronology: ChronologyAnalysis
  positives: string[]
  negatives: string[]
}

/** A document the case does not have, and what it is worth to the score. */
export interface DocumentationGap {
  label: string
  points: number
}

export interface DocumentationResult {
  score: number
  grade: 'Sparse' | 'Developing' | 'Good' | 'Strong'
  positives: string[]
  missing: string[]
  /**
   * `missing`, carrying each item's weight.
   *
   * The weights travel with the gap because the plaintiff dashboard needs to
   * say what a document is actually worth. It used to answer that question with
   * a number of its own — 1.25x to 1.8x the top of the band — which promised an
   * uplift this engine cannot produce, since documentation moves the floor and
   * never the ceiling. A second copy of this table on the client is how the two
   * drift apart again, so the points are published rather than duplicated.
   */
  gaps: DocumentationGap[]
  /**
   * Where each item stands. Only `verified` and `uploaded_unverified` earn
   * credit; `diagnoses` is reported for display and earns none.
   */
  provenance: Record<DocumentationItem, DocumentationProvenance>
  /**
   * Who confirmed a `verified` item: the automated reader (text extraction and
   * document classification) or an attorney who reviewed the file. Neither is
   * authentication of the document. Null for items that are not verified.
   */
  confirmedBy: Record<DocumentationItem, DocumentationConfirmation | null>
}

export type DocumentationItem =
  | 'medicalRecords'
  | 'medicalBills'
  | 'diagnoses'
  | 'policeReport'
  | 'photos'
  | 'wageProof'
  | 'dailyImpact'

/**
 * - `verified`: a document is on file and its content was read and classified.
 * - `uploaded_unverified`: a document is on file but has not been read yet.
 * - `self_reported`: only the claimant's answer or figure supports it.
 * - `missing`: nothing supports it.
 */
export type DocumentationProvenance = 'verified' | 'uploaded_unverified' | 'self_reported' | 'missing'
export type DocumentationConfirmation = 'automated_extraction' | 'attorney_review'

/** The words every surface uses for these states, so plaintiff and attorney views agree. */
export const PROVENANCE_LABELS: Record<DocumentationProvenance, string> = {
  verified: 'Verified',
  uploaded_unverified: 'Uploaded, not yet reviewed',
  self_reported: 'Self-reported',
  missing: 'Missing',
}
export const CONFIRMATION_LABELS: Record<DocumentationConfirmation, string> = {
  automated_extraction: 'read automatically',
  attorney_review: 'reviewed by an attorney',
}

export interface EconomicDamagesResult {
  medicalBills: number
  lostWages: number
  outOfPocket: number
  futureMedicalAdjusted: number
  total: number
}

export interface SettlementResult {
  low: number
  expected: number
  high: number
  baseInjuryValue: number
  economicDamages: EconomicDamagesResult
  venueModifier: number
  liabilityModifier: number
  treatmentModifier: number
  formula: string
  /** True when available coverage, not case value, is what bounds the number. */
  policyLimitConstrained: boolean
  coverage: CoverageCeiling
  /** What the formula produced before coverage was applied. */
  uncappedExpected: number
}

export interface AttorneyAcceptanceResult {
  probability: number
  expectedFee: number
  estimatedCost: number
  roi: number
  grade: 'Low' | 'Possible' | 'Likely' | 'Very Likely'
  positives: string[]
  negatives: string[]
}

export interface AttorneyCaseReviewValue {
  settlementLow: number
  settlementExpected: number
  settlementHigh: number
  trialLow?: number
  trialHigh?: number
}

export interface AttorneyConsensusResult extends AttorneyCaseReviewValue {
  reviewCount: number
  confidence: 'low' | 'medium' | 'high'
}

export interface UnderwritingResult {
  /** `ca-pi-underwriting-v1`, suffixed with the calibration version when one is applied. */
  modelVersion: string
  normalizedCase: {
    caseType: string
    accidentSubtype?: string
    county?: string | null
    incidentDate?: string | null
  }
  liability: LiabilityResult
  severity: SeverityResult
  treatment: TreatmentResult
  documentation: DocumentationResult
  settlement: SettlementResult
  /**
   * What each missing document is worth, in dollars, to this case.
   *
   * Computed here rather than by whoever asks, because the surfaces that need
   * it were previously deriving it themselves and getting it wrong.
   */
  documentationUpside: DocumentationUpside
  attorneyAcceptance: AttorneyAcceptanceResult
  attorneyMatching: {
    practiceArea: string
    venue: string
    minimumMatchScore: number
    signals: string[]
  }
  scores: {
    caseStrength: number
    liability: number
    severity: number
    treatment: number
    documentation: number
    attorneyAcceptance: number
  }
}

type EvidenceLike = {
  category?: string | null
  originalName?: string | null
  aiClassification?: string | null
  aiSummary?: string | null
  /** Set when an attorney reviewed the file (`POST /leads/:leadId/evidence/:fileId/review`). */
  isVerified?: boolean | null
}

export type UnderwritingInput = {
  id?: string
  claimType: string
  venueState?: string | null
  venueCounty?: string | null
  facts: Record<string, any>
  evidenceFiles?: EvidenceLike[]
  /**
   * Attorney-side coverage records, when the caller has them. Optional because
   * intake runs long before anyone pulls a declarations page; the facts blob is
   * the fallback.
   */
  insuranceDetails?: {
    insuredParty?: string | null
    coverageType?: string | null
    policyLimit?: number | null
    coverageConfirmed?: boolean | null
  }[]
}

const BASE_INJURY_VALUES: Record<InjuryType, number> = {
  SOFT_TISSUE: 7500,
  DISC_BULGE: 15000,
  DISC_HERNIATION: 30000,
  RADICULOPATHY: 45000,
  TBI_MILD: 100000,
  TBI_MODERATE: 250000,
  TBI_SEVERE: 500000,
  BROKEN_BONE: 50000,
  SPINAL_CORD: 750000,
  WRONGFUL_DEATH: 500000,
}

// General (pain-and-suffering) damages scale with the medical specials via the industry
// "multiplier method": the more (and more serious) the treatment, the larger the
// non-economic award. These multiples are applied to the medical specials and floored by
// the flat BASE_INJURY_VALUES above, so a soft-tissue case with substantial treatment is
// no longer valued at ~1x its bills. Wrongful death is driven by its base value, not a
// medical-specials multiple.
const GENERAL_DAMAGES_MULTIPLIERS: Record<InjuryType, number> = {
  SOFT_TISSUE: 1.5,
  DISC_BULGE: 2,
  DISC_HERNIATION: 2.5,
  RADICULOPATHY: 3,
  TBI_MILD: 3,
  TBI_MODERATE: 4,
  TBI_SEVERE: 5,
  BROKEN_BONE: 2.5,
  SPINAL_CORD: 5,
  WRONGFUL_DEATH: 0,
}

/**
 * Diagnoses a claimant cannot make about themselves.
 *
 * A herniated disc is a reading of an MRI. Radiculopathy is a reading of an MRI
 * or an EMG. A brain injury is a clinical workup. Nobody knows they have any of
 * them because of how the injury felt, so when one of these appears only in
 * narrative text it is a claim about a diagnosis rather than the diagnosis.
 *
 * What that claim is worth here is not small. `getPrimaryInjury` matches
 * /herniation/ against the narrative; the word alone lifts the general-damages
 * multiple from 1.5x to 2.5x and the floor from $7,500 to $30,000. On a case
 * with $50,000 of billed treatment that is roughly $50,000 of estimate resting
 * on a word nobody checked.
 *
 * Fractures and deaths are deliberately absent. A broken bone is not in doubt
 * to the person who broke it, and a death is not in doubt at all, so gating
 * either would penalise claimants for describing something obvious.
 */
const IMAGING_DEPENDENT_INJURIES = new Set<InjuryType>([
  'DISC_BULGE',
  'DISC_HERNIATION',
  'RADICULOPATHY',
  'SPINAL_CORD',
  'TBI_MILD',
  'TBI_MODERATE',
  'TBI_SEVERE',
])

const VENUE_MODIFIERS: Record<string, number> = {
  'los angeles': 1.15,
  orange: 1.05,
  riverside: 0.95,
  'san francisco': 1.12,
  'san diego': 1.04,
  alameda: 1.08,
  sacramento: 1.0,
}

function clamp(value: number, min = 0, max = 100) {
  return Math.max(min, Math.min(max, Math.round(value)))
}

function money(value: number) {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.round(value / 1000) * 1000)
}

function textBlob(facts: Record<string, any>, evidenceFiles: EvidenceLike[] = []) {
  return [
    facts?.incident?.narrative,
    facts?.caseSubtype,
    facts?.incident?.caseSubtype,
    ...(Array.isArray(facts?.symptoms) ? facts.symptoms : []),
    ...(Array.isArray(facts?.incidentTags) ? facts.incidentTags : []),
    ...(Array.isArray(facts?.incident?.incidentTags) ? facts.incident.incidentTags : []),
    ...evidenceFiles.flatMap((file) => [file.category, file.originalName, file.aiClassification, file.aiSummary]),
  ].filter(Boolean).join(' ').toLowerCase()
}

function hasEvidence(evidenceFiles: EvidenceLike[], category: string, aliases: string[] = []) {
  const needles = [category, ...aliases].map((item) => item.toLowerCase())
  return evidenceFiles.some((file) => {
    const blob = `${file.category || ''} ${file.originalName || ''} ${file.aiClassification || ''} ${file.aiSummary || ''}`.toLowerCase()
    return needles.some((needle) => blob.includes(needle))
  })
}

/**
 * Whether case-recalculation has already derived the verified-content evidence set.
 *
 * Recalculation writes `facts.evidence` as an array on every run, even when nothing
 * passed the content check. So its presence means "we looked", while its emptiness
 * means "nothing was readable" — two different things. Callers previously tested the
 * set's size, which conflated them: a case whose only upload was an unreadable scan
 * still looked unexamined, so the filename fallback credited it anyway. That phantom
 * credit then disappeared as soon as any other document verified, and the settlement
 * estimate fell as evidence was added.
 */
function hasDerivedEvidenceSet(facts: Record<string, any> | null | undefined): boolean {
  return Array.isArray(facts?.evidence)
}

/** Injections recorded as treatment, which is the only place a count is meaningful. */
function recordedInjections(facts: Record<string, any>) {
  const treatment = Array.isArray(facts?.treatment) ? facts.treatment : []
  return treatment.filter((item: any) =>
    /injection|epidural|nerve|radiofrequency/i.test(`${item?.type || ''} ${item?.procedure || ''} ${item?.notes || ''}`)
  ).length
}

/**
 * Injections as the narrative suggests them, capped at one.
 *
 * This used to count how many times the words "injection" or "epidural"
 * appeared in the prose, which counts mentions rather than procedures. A
 * claimant writing "I am scared of getting an injection and my doctor keeps
 * pushing an injection" scored as two injections — read literally, the two
 * mentions of a procedure they were declining.
 *
 * Prose can suggest that injections are part of the case. It cannot say how
 * many there were, and it routinely discusses ones that never happened, so it
 * is capped here and kept out of the settlement multiple entirely.
 */
function narrativeInjections(facts: Record<string, any>) {
  return /injection|epidural/i.test(String(facts?.incident?.narrative || '')) ? 1 : 0
}

/** The surgery status the claimant was asked for and answered. */
function reportedSurgeryStatus(facts: Record<string, any>) {
  const treatment = Array.isArray(facts?.treatment) ? facts.treatment : []
  const explicit = treatment.find((item: any) => item?.type === 'surgery_status')?.status
  return explicit ? String(explicit) : ''
}

function getSurgeryStatus(facts: Record<string, any>) {
  const explicit = reportedSurgeryStatus(facts)
  const narrative = String(facts?.incident?.narrative || '').toLowerCase()
  if (explicit) return explicit
  if (/surgery performed|surgery completed|had surgery|underwent surgery/.test(narrative)) return 'completed'
  if (/surgery scheduled|surgery next week|need (to |ti )?get surgery|getting surgery/.test(narrative)) {
    return 'scheduled'
  }
  if (/surgery recommended|recommended surgery/.test(narrative)) return 'recommended'
  return ''
}

function getPrimaryInjury(facts: Record<string, any>, blob: string): InjuryType {
  const claimType = String(facts?.claimType || '').toLowerCase()
  const injuries = Array.isArray(facts?.injuries) ? facts.injuries : []
  const diagnoses = injuries.flatMap((injury: any) => Array.isArray(injury?.diagnoses) ? injury.diagnoses : [])
  const diagnosisText = [...diagnoses, blob].join(' ').toLowerCase()

  if (claimType === 'wrongful_death' || /wrongful death|fatal|deceased|death/.test(diagnosisText)) return 'WRONGFUL_DEATH'
  if (/spinal cord|paraly/.test(diagnosisText)) return 'SPINAL_CORD'
  if (/severe tbi|severe traumatic brain/.test(diagnosisText)) return 'TBI_SEVERE'
  if (/moderate tbi|moderate traumatic brain/.test(diagnosisText)) return 'TBI_MODERATE'
  if (/tbi|traumatic brain|concussion/.test(diagnosisText)) return 'TBI_MILD'
  if (/fracture|broken bone|broken/.test(diagnosisText)) return 'BROKEN_BONE'
  // Neuro radicular language (incl. Intelligent Question symptoms) — not bare headache→TBI.
  if (/radiculopathy|radiating pain|nerve root|\bnumb(ness|ing)?\b|\btingl(e|ing)\b/.test(diagnosisText)) {
    return 'RADICULOPATHY'
  }
  if (/herniation|herniated|disc herniation/.test(diagnosisText)) return 'DISC_HERNIATION'
  if (/disc bulge|bulging disc|bulge/.test(diagnosisText)) return 'DISC_BULGE'
  return 'SOFT_TISSUE'
}

export function calculateLiability(input: UnderwritingInput): LiabilityResult {
  const facts = input.facts
  // Prefer the attorney Liability-tab record when present so Overview / underwriting
  // and the Liability strength meter never disagree (e.g. Weak 29 vs Weak 22).
  const record = facts?.liabilityRecord
  const recordStrength = Number(record?.strength)
  if (record && Number.isFinite(recordStrength)) {
    const score = clamp(recordStrength)
    const basis = Array.isArray(record.strengthBasis)
      ? record.strengthBasis.map((b: unknown) => String(b)).filter(Boolean)
      : []
    return {
      score,
      grade: liabilityGrade(score),
      positives: basis,
      negatives: basis.length ? [] : ['Liability facts need more support'],
    }
  }

  const evidenceFiles = input.evidenceFiles || []
  const blob = textBlob(facts, evidenceFiles)
  const liability = facts?.liability || {}
  // Verified-content evidence set produced by case-recalculation. When present, credit evidence
  // from it (so a blank/unreadable upload does not raise liability via the settlement modifier).
  // Use the narrative — not file names — for self-described evidence to avoid filename self-credit.
  const evidenceSet = new Set<string>(Array.isArray(facts?.evidence) ? facts.evidence : [])
  const evidenceSetDerived = hasDerivedEvidenceSet(facts)
  const narrative = String(facts?.incident?.narrative || '').toLowerCase()
  const comparativeFaultPercent = Math.round(Number(liability.comparativeNegligence || 0) * 100) ||
    (liability.comparativeFault === 'yes' ? 35 : liability.comparativeFault === 'possibly' ? 15 : 0)
  const positives: string[] = []
  const negatives: string[] = []
  let score = 50

  if (liability.crashType === 'rear_end' || /rear[-\s]?end|hit from behind/.test(blob)) {
    score += 20
    positives.push('Rear-end facts')
  }
  if (liability.crashType === 'head_on' || /head[-\s]?on/.test(blob)) {
    score += 10
    positives.push('Head-on collision facts')
  }
  if (/red light|stop sign|failed to yield|traffic signal/.test(blob)) {
    score += 15
    positives.push('Traffic violation facts')
  }
  if (/dui|drunk|intoxicated|alcohol/.test(blob)) {
    score += 20
    positives.push('DUI or intoxication facts')
  }
  const policeReportPresent = evidenceSet.has('police_report') ||
    (!evidenceSetDerived && hasEvidence(evidenceFiles, 'police_report', ['incident_report'])) ||
    /police report|incident report/.test(narrative)
  if (policeReportPresent) {
    score += 10
    positives.push('Police or incident report')
  }
  if (/witness/.test(blob)) {
    score += 8
    positives.push('Witness evidence')
  }
  const photosPresent = evidenceSet.has('photos') ||
    Number(facts?.damages?.photo_count || 0) > 0 ||
    (!evidenceSetDerived && hasEvidence(evidenceFiles, 'photos', ['photo', 'image'])) ||
    /photo|picture|video/.test(narrative)
  if (photosPresent) {
    score += 5
    positives.push('Photos or video evidence')
  }
  if (comparativeFaultPercent > 0) {
    score -= comparativeFaultPercent
    negatives.push(`Possible comparative fault around ${comparativeFaultPercent}%`)
  }

  // Structured liability record write-through (Intelligent Question answers, Liability tab).
  const posture = String(liability.faultPosture || '').toLowerCase()
  if (posture === 'admitted') {
    score += 20
    positives.push('Fault admitted')
  } else if (posture === 'clear') {
    score += 10
    positives.push('Clear liability posture')
  } else if (posture === 'shared') {
    score -= 8
    negatives.push('Shared fault posture')
  } else if (posture === 'disputed') {
    score -= 12
    negatives.push('Fault disputed')
  } else if (posture === 'denied') {
    score -= 18
    negatives.push('Fault denied')
  }

  const citation = String(liability.citationIssuedTo || '').toLowerCase()
  if (citation === 'defendant') {
    score += 10
    positives.push('Defendant cited')
  } else if (citation === 'both') {
    // Both parties ticketed is mixed — do not treat it as a defendant win.
    score -= 4
    negatives.push('Both parties cited')
  } else if (citation === 'plaintiff') {
    score -= 10
    negatives.push('Plaintiff cited')
  }

  if (liability.hasWitnesses) {
    score += 6
    if (!positives.includes('Witness evidence')) positives.push('Witness evidence')
  }

  const defPct = Number(liability.defendantFaultPct)
  if (Number.isFinite(defPct) && defPct >= 100) {
    score += 8
    positives.push('Defendant fully at fault')
  } else if (Number.isFinite(defPct) && defPct > 0 && defPct < 100) {
    // Soften the score when defendant share is less than full.
    score = Math.round(score * (0.55 + (defPct / 100) * 0.45))
    negatives.push(`Defendant ${Math.round(defPct)}% at fault`)
  }

  const normalized = clamp(score)
  const grade = liabilityGrade(normalized)
  if (positives.length === 0) negatives.push('Liability facts need more support')

  return { score: normalized, grade, positives, negatives }
}

export function calculateSeverity(input: UnderwritingInput): SeverityResult {
  const facts = input.facts
  const blob = textBlob(facts, input.evidenceFiles)
  const narrativeInjury = getPrimaryInjury(facts, blob)
  const clinicalCodes = analyzeClinicalCodes(facts?.clinical?.icdCodes, facts?.clinical?.cptCodes)

  // Diagnosis codes come off the medical records, so they outrank keywords
  // scraped from a narrative. They upgrade the injury but never downgrade it:
  // a coded sprain does not disprove a herniation the treating physician
  // described in a report we have not coded yet.
  const codedInjury = clinicalCodes.primaryInjuryType
  const codesOutrankNarrative =
    codedInjury !== null && INJURY_TYPE_RANK[codedInjury] > INJURY_TYPE_RANK[narrativeInjury]
  const primaryInjury = codesOutrankNarrative ? codedInjury! : narrativeInjury

  // Procedure codes are proof of the procedure. Fall back to them when the
  // narrative never mentioned the surgery or injections the bills show.
  const surgeryStatus = getSurgeryStatus(facts) || (clinicalCodes.hasSurgery ? 'completed' : '')
  const injectionCount = Math.max(
    recordedInjections(facts),
    narrativeInjections(facts),
    clinicalCodes.hasInjection ? 1 : 0,
  )

  // The premium on the general-damages multiple is paid for an invasive course
  // of treatment, so it is owed to procedures that happened.
  //
  // Two things previously earned it that should not have. It was applied by
  // substring-matching the factors list for "surgery", which "surgery
  // recommended" satisfies, so a procedure the claimant had merely been advised
  // to consider was paid the same premium as one they underwent — around
  // $29,000 on a case with $50,000 of specials. And the injection count came
  // partly from counting keyword occurrences in the narrative.
  //
  // What the claimant was asked and answered (`surgery_status`) is trusted
  // fully: they know whether they had surgery. What a regex inferred from their
  // prose is not, because prose discusses procedures that were declined,
  // scheduled and cancelled, or merely feared. Billed procedure codes settle it
  // either way.
  const reportedStatus = reportedSurgeryStatus(facts) || (clinicalCodes.hasSurgery ? 'completed' : '')
  const proceduresPerformed = {
    surgery: reportedStatus === 'completed' || reportedStatus === 'scheduled',
    injections: Math.max(recordedInjections(facts), clinicalCodes.hasInjection ? 1 : 0),
  }

  // What objectively supports the injury, for the diagnoses that need support.
  // Narrative text cannot corroborate narrative text, which is why the loose
  // /\bmri\b/ keyword `calculateTreatment` reads off the same blob is not
  // accepted here: the claimant who names the diagnosis also names the scan.
  // Only a diagnosis code off the records, or an advanced-imaging procedure
  // code off the bills, counts.
  const injuryCorroboration: SeverityResult['injuryCorroboration'] =
    codedInjury !== null && INJURY_TYPE_RANK[codedInjury] >= INJURY_TYPE_RANK[primaryInjury]
      ? 'coded'
      : clinicalCodes.hasAdvancedImaging
        ? 'imaging'
        : 'none'

  // The claim stays on the case — an attorney should see what was reported, and
  // the severity score still reflects it — but the money is priced at what is
  // shown rather than what is said. Upload an MRI report or a coded bill and
  // the estimate moves to the real tier.
  const uncorroborated =
    IMAGING_DEPENDENT_INJURIES.has(primaryInjury) && injuryCorroboration === 'none'
  const valuationInjury: InjuryType = uncorroborated ? 'SOFT_TISSUE' : primaryInjury

  const factors: string[] = [primaryInjury.replace(/_/g, ' ').toLowerCase()]
  if (codesOutrankNarrative) {
    factors.push(`injury upgraded from ${narrativeInjury.replace(/_/g, ' ').toLowerCase()} by documented codes`)
  }
  if (uncorroborated) {
    factors.push(
      `${primaryInjury.replace(/_/g, ' ').toLowerCase()} reported but not confirmed by imaging or diagnosis codes; valued at soft tissue`,
    )
  }
  let score = ({
    SOFT_TISSUE: 20,
    DISC_BULGE: 35,
    DISC_HERNIATION: 50,
    RADICULOPATHY: 55,
    TBI_MILD: 70,
    TBI_MODERATE: 82,
    TBI_SEVERE: 95,
    BROKEN_BONE: 60,
    SPINAL_CORD: 100,
    WRONGFUL_DEATH: 100,
  } satisfies Record<InjuryType, number>)[primaryInjury]

  if (surgeryStatus === 'recommended') {
    score += 15
    factors.push('surgery recommended')
  }
  if (surgeryStatus === 'scheduled' || surgeryStatus === 'completed') {
    score += 30
    factors.push('surgery scheduled or performed')
  }
  if (injectionCount === 1) {
    score += 5
    factors.push('one injection')
  } else if (injectionCount === 2) {
    score += 10
    factors.push('two injections')
  } else if (injectionCount >= 3) {
    score += 15
    factors.push('multiple injections')
  }

  // Documented findings lift severity beyond what the injury label alone says:
  // three coded findings on one claimant is a worse case than one. Capped at
  // +15 so codes inform the score rather than dominate it.
  if (clinicalCodes.severityBonus > 0) {
    score += Math.round(clinicalCodes.severityBonus * 6)
    factors.push(...clinicalCodes.factors)
  }

  const normalized = clamp(score)
  const tier = normalized >= 85 ? 'Severe' : normalized >= 70 ? 'Moderate-Severe' : normalized >= 45 ? 'Moderate' : normalized >= 25 ? 'Developing' : 'Soft Tissue'
  return {
    score: normalized,
    tier,
    primaryInjury,
    injurySource: codesOutrankNarrative ? 'clinical_codes' : 'narrative',
    valuationInjury,
    injuryCorroboration,
    proceduresPerformed,
    clinicalCodes,
    factors,
  }
}

export function calculateTreatmentQuality(input: UnderwritingInput): TreatmentResult {
  const facts = input.facts
  const treatment = Array.isArray(facts?.treatment) ? facts.treatment : []
  const blob = textBlob(facts, input.evidenceFiles)
  const positives: string[] = []
  const negatives: string[] = []
  const duration = treatmentDuration(facts)
  const treatmentDurationMonths = scoringMonths(duration)
  let score = treatmentDurationMonths >= 12 ? 90
    : treatmentDurationMonths >= 6 ? 70
      : treatmentDurationMonths >= 3 ? 50
        : treatmentDurationMonths >= 1 ? 30
          : treatment.length > 0 ? 20
            : 10

  if (duration.basis === 'unknown') positives.push('Ongoing care reported; duration not recorded')
  else if ((duration.months ?? 0) > 0) positives.push(`${duration.months} month treatment profile`)
  else if (duration.ongoing) positives.push('Ongoing care under one month')
  const specialistInTreatment = treatment.some((item: any) =>
    /^(injection|specialist|pain_management|orthopedi(c|st)|neurolog(y|ist)|epidural)$/i.test(String(item?.type || '')),
  )
  if (specialistInTreatment || /pain management|epidural|injection|specialist|orthopedic|neurolog/.test(blob)) {
    score += 10
    positives.push('Specialist or pain-management care')
  }
  if (getSurgeryStatus(facts) === 'completed') {
    score += 10
    positives.push('Surgical treatment')
  }

  // Objective imaging is what separates a documented injury from a reported
  // one, and it was previously ignored here entirely.
  const clinicalCodes = analyzeClinicalCodes(facts?.clinical?.icdCodes, facts?.clinical?.cptCodes)
  const imagingInTreatment = treatment.some((item: any) =>
    /mri|ct scan|cat scan|imaging/i.test(`${item?.type || ''} ${item?.imaging || ''} ${item?.notes || ''}`),
  )
  if (clinicalCodes.hasAdvancedImaging || imagingInTreatment || /\bmri\b|\bct scan\b/.test(blob)) {
    score += 10
    positives.push('Objective imaging (MRI or CT)')
  }

  // Gaps in care, measured from treatment dates rather than guessed at from
  // prose. `analyzeTreatmentChronology` knows how long the gap was and when it
  // happened; the keyword scan below knows only that someone typed "gap".
  const chronology = analyzeTreatmentChronology(facts)
  if (chronology.hasDates) {
    if (chronology.continuity === 'gapped') {
      score -= 25
      negatives.push(`${chronology.gapCount} gap(s) in care, largest ${chronology.largestGapDays} days`)
    } else if (chronology.continuity === 'continuous') {
      score += 10
      positives.push(`Continuous treatment over ${chronology.durationDays} days`)
    } else if (chronology.largestGapDays > 45) {
      score -= 10
      negatives.push(`Gap of ${chronology.largestGapDays} days between visits`)
    }

    const onset = chronology.treatmentOnsetDays
    if (onset !== null && onset > 90) {
      score -= 15
      negatives.push(`First treatment ${onset} days after the incident, which weakens causation`)
    } else if (onset !== null && onset > 30) {
      score -= 8
      negatives.push(`First treatment ${onset} days after the incident`)
    } else if (onset !== null && onset <= 7) {
      score += 5
      positives.push('Treatment began within a week of the incident')
    }
  } else if (facts?.damages?.treatment_gap || /major gap|large gap|stopped treating/.test(blob)) {
    // No usable dates, so fall back to reading the prose.
    score -= 25
    negatives.push('Major treatment gap')
  } else if (/gap in (care|treatment)|treatment gap/.test(blob) && !/no (significant |major )?gaps? in (care|treatment)/.test(blob)) {
    // Deliberately narrower than a bare /gap/, which fired on any use of the
    // word — including a record stating there was no gap in treatment.
    score -= 10
    negatives.push('Possible treatment gap')
  }
  if (treatment.length === 0) {
    const care = careReceived(facts)
    negatives.push(
      care === 'not_treated' ? 'Claimant reports no treatment yet'
        : care === 'unknown' ? 'Treatment not reported'
          : 'No treatment documented yet',
    )
  }

  const normalized = clamp(score)
  const grade = normalized >= 75 ? 'Strong' : normalized >= 50 ? 'Good' : normalized >= 25 ? 'Developing' : 'Weak'
  return { score: normalized, grade, chronology, positives, negatives }
}

export function calculateDocumentation(input: UnderwritingInput): DocumentationResult {
  const facts = input.facts
  const evidenceFiles = input.evidenceFiles || []
  const injuries = Array.isArray(facts?.injuries) ? facts.injuries : []
  const damages = facts?.damages || {}
  const positives: string[] = []
  const missing: string[] = []
  const gaps: DocumentationGap[] = []
  let score = 0

  /** Credit an item, or record what closing that gap would be worth. */
  const grade_ = (present: boolean, points: number, credited: string, gap = credited) => {
    if (present) {
      score += points
      positives.push(credited)
      return
    }
    missing.push(gap)
    gaps.push({ label: gap, points })
  }

  // Prefer the verified-content evidence set from case-recalculation so unreadable/blank uploads
  // do not earn documentation credit. Fall back to label-based presence only when no verified
  // set exists yet (e.g. recalculation has not run for this assessment).
  const evidenceSet = new Set<string>(Array.isArray((facts as any)?.evidence) ? (facts as any).evidence : [])
  const evidenceSetDerived = hasDerivedEvidenceSet(facts)

  // Documentation is what is on file. An injury answer is not a medical record,
  // and a figure the claimant typed or picked from a range (bills, wages) is not
  // a bill or a pay stub: QA case cmxyz7ilp001hqup1lj1pzf7h scored 45 of 100 with
  // nothing uploaded. Only a verified upload, an amount read from one, or (until
  // recalculation has looked) a labelled upload earns credit.
  const provenanceOf = (verified: boolean, uploaded: boolean, reported: boolean): DocumentationProvenance =>
    verified ? 'verified' : uploaded ? 'uploaded_unverified' : reported ? 'self_reported' : 'missing'

  const records = provenanceOf(
    evidenceSet.has('medical_records'),
    !evidenceSetDerived && hasEvidence(evidenceFiles, 'medical_records'),
    injuries.length > 0,
  )
  const bills = provenanceOf(
    evidenceSet.has('medical_bills') || Number(damages.extracted_med_charges || 0) > 0,
    !evidenceSetDerived && hasEvidence(evidenceFiles, 'bills'),
    Number(damages.med_charges || damages.med_paid || damages.estimated_med_charges || 0) > 0,
  )
  const police = provenanceOf(
    evidenceSet.has('police_report'),
    !evidenceSetDerived && hasEvidence(evidenceFiles, 'police_report', ['incident_report']),
    false,
  )
  const photoProof = provenanceOf(
    evidenceSet.has('photos') || Number(damages.photo_count || 0) > 0,
    !evidenceSetDerived && hasEvidence(evidenceFiles, 'photos', ['photo', 'image']),
    false,
  )
  const wages = provenanceOf(
    evidenceSet.has('wage_proof') || Number(damages.extracted_wage_loss || 0) > 0,
    !evidenceSetDerived && hasEvidence(evidenceFiles, 'wage_loss', ['paystub', 'payroll', 'wage_verification']),
    Number(damages.wage_loss || damages.estimated_wage_loss || 0) > 0,
  )
  // A diagnosis is supported by a code read from the records, not by the
  // claimant naming it. It earns no points of its own.
  const icdCodes = Array.isArray(facts?.clinical?.icdCodes) ? facts.clinical.icdCodes : []
  const reportedDiagnoses = injuries.some((injury: any) =>
    (Array.isArray(injury?.diagnoses) && injury.diagnoses.length > 0) || injury?.fracture === true || injury?.tbi === true,
  )
  const diagnoses = provenanceOf(icdCodes.length > 0, records === 'uploaded_unverified', reportedDiagnoses)

  const onFile = (status: DocumentationProvenance) => status === 'verified' || status === 'uploaded_unverified'
  const medicalRecords = onFile(records)
  const medicalBills = onFile(bills)
  const policeReport = onFile(police)
  const photos = onFile(photoProof)
  const wageProof = onFile(wages)
  // The claimant's own account of daily impact. It is a statement by nature, so
  // it is credited as one and labelled self-reported, never as a record.
  const dailyImpact = injuries.some((injury: any) => Array.isArray(injury?.lifestyleImpact) && injury.lifestyleImpact.length > 0)

  const claimType = String(input.claimType || '').toLowerCase().replace(/[\s-]+/g, '_')
  const isProduct = claimType === 'product' || claimType === 'product_liability'
  const isPoliceRelevant = ['auto', 'auto_accident', 'slip_and_fall', 'premises', 'dog_bite'].includes(claimType)
  const productPreserved =
    facts?.product?.preserved === true ||
    facts?.product?.stillHaveProduct === true ||
    String(facts?.product?.preservationStatus || '').toLowerCase() === 'preserved' ||
    evidenceSet.has('product') ||
    evidenceSet.has('product_evidence')

  grade_(medicalRecords, 25, 'Medical records')
  grade_(medicalBills, 20, 'Medical bills')
  // Claim-type evidence: MVA/premises need an incident report; product cases need
  // the product itself preserved — never the car-accident playbook.
  if (isProduct) {
    grade_(productPreserved, 20, 'Product preserved', 'Product preservation')
  } else if (isPoliceRelevant || !claimType) {
    grade_(policeReport, 20, 'Police or incident report')
  } else if (policeReport) {
    score += 10
    positives.push('Incident report')
  }
  grade_(photos, 10, 'Photos')
  grade_(wageProof, 10, 'Wage proof')
  grade_(dailyImpact, 15, 'Daily impact statement')

  // Surface uploads we received but could not read, so the plaintiff knows a clearer copy helps.
  if (Number(damages.evidence_unverified_count || 0) > 0) {
    missing.push('Re-upload unreadable documents (a clearer scan or photo)')
  }

  const normalized = clamp(score)
  const grade = normalized >= 80 ? 'Strong' : normalized >= 55 ? 'Good' : normalized >= 30 ? 'Developing' : 'Sparse'
  const provenance: DocumentationResult['provenance'] = {
    medicalRecords: records,
    medicalBills: bills,
    diagnoses,
    policeReport: police,
    photos: photoProof,
    wageProof: wages,
    dailyImpact: dailyImpact ? 'self_reported' : 'missing',
  }
  const reviewedCategories: Record<DocumentationItem, string[]> = {
    medicalRecords: ['medical_records'],
    medicalBills: ['bills'],
    diagnoses: ['medical_records'],
    policeReport: ['police_report'],
    photos: ['photos'],
    wageProof: ['wage_verification', 'wage_loss'],
    dailyImpact: [],
  }
  const attorneyReviewed = (item: DocumentationItem) =>
    evidenceFiles.some((file) => file.isVerified === true && reviewedCategories[item].includes(String(file.category || '')))
  const confirmedBy = Object.fromEntries(
    (Object.keys(provenance) as DocumentationItem[]).map((item) => [
      item,
      provenance[item] !== 'verified' ? null : attorneyReviewed(item) ? 'attorney_review' : 'automated_extraction',
    ]),
  ) as DocumentationResult['confirmedBy']
  return { score: normalized, grade, positives, missing, gaps, provenance, confirmedBy }
}

function getVenueModifier(county?: string | null) {
  const key = String(county || '').replace(/\s*county\s*$/i, '').trim().toLowerCase()
  return VENUE_MODIFIERS[key] ?? 1
}

function getFutureMedicalAdjusted(facts: Record<string, any>) {
  const damages = facts?.damages || {}
  const future = Number(damages.future_medical || damages.estimated_future_med_charges || 0)
  const surgeryStatus = getSurgeryStatus(facts)
  const multiplier = surgeryStatus === 'recommended' ? 0.8 : surgeryStatus === 'scheduled' || surgeryStatus === 'completed' ? 1 : 0.4
  return future * multiplier
}

/** Map the underwriting severity tier onto the 0-4 level calibration indexes by. */
function severityLevel(tier: string): number {
  return { 'Soft Tissue': 0, Developing: 1, Moderate: 2, 'Moderate-Severe': 3, Severe: 4 }[tier] ?? 2
}

/**
 * How much further the bottom of the band falls when nothing is documented.
 *
 * Applied downward only. Doubt about a thin file is one-sided in practice: the
 * missing records are what would establish the damages already counted in the
 * number, so their absence can only cost the case. Widening upward as well
 * would have an unevidenced case advertise a higher ceiling than the same case
 * once proven — wrong, and exactly backwards as an incentive to upload.
 */
const UNEVIDENCED_DOWNSIDE = 0.25

/** Floor under the band, so a wide calibration cannot drive the low to nothing. */
const MAX_LOW_HALF_WIDTH = 0.6

export function calculateSettlement(
  input: UnderwritingInput,
  liability: LiabilityResult,
  severity: SeverityResult,
  treatment: TreatmentResult,
  documentation?: DocumentationResult,
  calibrationOverride?: ValuationCalibration,
): SettlementResult {
  const calibration = calibrationOverride ?? getValuationCalibration()
  const facts = input.facts
  const damages = facts?.damages || {}
  const medicalBills = Number(damages.med_charges || damages.med_paid || damages.estimated_med_charges || 0)
  // Prefer the higher of ledger wages vs Intelligent Question estimates.
  const lostWages = Math.max(
    Number(damages.wage_loss || 0) || 0,
    Number(damages.estimated_wage_loss || 0) || 0,
  )
  const outOfPocket = Number(damages.out_of_pocket || damages.estimated_out_of_pocket || damages.services || 0)
  const futureMedicalAdjusted = getFutureMedicalAdjusted(facts)
  const economicDamages: EconomicDamagesResult = {
    medicalBills: money(medicalBills),
    lostWages: money(lostWages),
    outOfPocket: money(outOfPocket),
    futureMedicalAdjusted: money(futureMedicalAdjusted),
    total: money(medicalBills + lostWages + outOfPocket + futureMedicalAdjusted),
  }
  // The per-injury floor is the engine's hand-set anchor, so it is what the
  // calibration loop's per-severity coefficient adjusts.
  const baseInjuryValue =
    BASE_INJURY_VALUES[severity.valuationInjury] * (calibration.severityAnchorScale[severityLevel(severity.tier)] ?? 1)
  const venueModifier = getVenueModifier(input.venueCounty)
  const liabilityModifier = Math.max(0.25, liability.score / 100)
  const treatmentModifier = 0.75 + (treatment.score / 100) * 0.5

  // Non-economic (pain & suffering) damages scale with the medical specials. Documented
  // procedures (injections/surgery) raise the multiplier because they signal a more painful,
  // invasive course of treatment. The flat per-injury base value acts as a floor so a case
  // with little/no billed treatment is not under-valued either.
  const medicalSpecials = economicDamages.medicalBills + economicDamages.futureMedicalAdjusted
  let generalDamagesMultiplier = GENERAL_DAMAGES_MULTIPLIERS[severity.valuationInjury]
  if (severity.proceduresPerformed.surgery) generalDamagesMultiplier += 1
  else if (severity.proceduresPerformed.injections > 0) generalDamagesMultiplier += 0.5
  // Intelligent Question damages signals (household / scarring) lift non-economic value.
  if (damages.household_impact || damages.loss_of_enjoyment) generalDamagesMultiplier += 0.25
  if (damages.scarring || damages.disfigurement) generalDamagesMultiplier += 0.5
  const generalDamages = Math.max(baseInjuryValue, medicalSpecials * generalDamagesMultiplier)

  const expected =
    (generalDamages + economicDamages.total) * venueModifier * liabilityModifier * treatmentModifier * calibration.settlementScale

  // Band half-width scales with the calibrated spread (1 = the original ±30%).
  const halfWidth = 0.3 * calibration.bandWidthScale

  // An unevidenced case is not a cheaper case, it is a less certain one, so the
  // doubt is carried by the width of the band. The claimant-facing page used to
  // express it by taking 30% off the low end after the fact, which reads as
  // "your case is worth less" and left Results disagreeing with the Dashboard,
  // the Case Tracker and both PDFs about the same case. A fully documented file
  // is unchanged, so identity calibration still reproduces the original band.
  const documentationConfidence = documentation ? clamp(documentation.score) / 100 : 1
  const lowHalfWidth = Math.min(
    MAX_LOW_HALF_WIDTH,
    halfWidth + (1 - documentationConfidence) * UNEVIDENCED_DOWNSIDE * calibration.bandWidthScale,
  )

  // Coverage is applied last and to the finished band, because it is not part
  // of what the case is worth — it is what can be collected on it. A $200k case
  // against a $50k policy is still a $200k case; it is a $50k recovery.
  const coverage = resolveCoverageCeiling(facts, input.insuranceDetails)
  const capped = applyCoverageCeiling(
    money(expected * (1 - lowHalfWidth)),
    money(expected),
    money(expected * (1 + halfWidth)),
    coverage.ceiling,
  )

  return {
    low: capped.low,
    expected: capped.expected,
    high: capped.high,
    baseInjuryValue,
    economicDamages,
    venueModifier,
    liabilityModifier,
    treatmentModifier,
    formula: '(generalDamages + economicDamages) * venueModifier * liabilityModifier * treatmentModifier; generalDamages = max(baseInjuryValue, medicalSpecials * severityMultiplier)',
    policyLimitConstrained: capped.constrained,
    coverage,
    uncappedExpected: money(expected),
  }
}

export interface DocumentationUpsideItem extends DocumentationGap {
  /** The bottom of the band once this document is on file. */
  projectedLow: number
}

export interface DocumentationUpside {
  /** The floor as the case stands today. */
  currentLow: number
  /** The top of the band, which documentation does not move. */
  ceiling: number
  /**
   * The floor once every gap this case actually has is closed.
   *
   * Not the floor at a perfect score. Some categories are unreachable depending
   * on the claim — a med-mal case is never getting a police report — so scoring
   * 100 and quoting the floor there would advertise a number the claimant
   * cannot arrive at however much they upload.
   */
  fullyDocumentedLow: number
  items: DocumentationUpsideItem[]
}

/**
 * What uploading a document is actually worth, in dollars.
 *
 * The plaintiff dashboard has to answer this to justify asking, and it used to
 * answer it by inventing a range: 1.25x to 1.8x the top of the band. Nothing in
 * this engine can produce that. Documentation is applied downward only, so a
 * document raises the floor toward a ceiling that never moves — see
 * UNEVIDENCED_DOWNSIDE. Promising a higher ceiling was not merely unsupported,
 * it was the precise inversion the band was designed to avoid, and it could
 * only ever end in a claimant uploading records and watching their top number
 * stay put.
 *
 * So the engine answers instead, by rerunning its own band arithmetic at the
 * score each gap would produce. Coverage is reapplied each time, because a case
 * already pinned to a policy limit has no upside left to offer and should not be
 * shown any.
 */
export function documentationUpside(
  settlement: SettlementResult,
  documentation: DocumentationResult,
  calibrationOverride?: ValuationCalibration,
): DocumentationUpside {
  const calibration = calibrationOverride ?? getValuationCalibration()
  const halfWidth = 0.3 * calibration.bandWidthScale
  const expected = settlement.uncappedExpected
  const ceiling = settlement.coverage.ceiling

  const lowAtScore = (score: number) => {
    const confidence = clamp(score) / 100
    const lowHalfWidth = Math.min(
      MAX_LOW_HALF_WIDTH,
      halfWidth + (1 - confidence) * UNEVIDENCED_DOWNSIDE * calibration.bandWidthScale,
    )
    return applyCoverageCeiling(
      money(expected * (1 - lowHalfWidth)),
      money(expected),
      money(expected * (1 + halfWidth)),
      ceiling,
    ).low
  }

  const closeable = documentation.gaps.reduce((sum, gap) => sum + gap.points, 0)

  return {
    currentLow: settlement.low,
    ceiling: settlement.high,
    fullyDocumentedLow: lowAtScore(documentation.score + closeable),
    items: documentation.gaps.map((gap) => ({
      ...gap,
      projectedLow: lowAtScore(documentation.score + gap.points),
    })),
  }
}

function costForSeverity(severity: SeverityResult) {
  if (severity.primaryInjury === 'TBI_MILD' || severity.primaryInjury === 'TBI_MODERATE' || severity.primaryInjury === 'TBI_SEVERE') return 25000
  if (severity.factors.some((factor) => factor.includes('surgery'))) return 20000
  if (severity.factors.some((factor) => factor.includes('injection'))) return 12000
  if (['DISC_BULGE', 'DISC_HERNIATION', 'RADICULOPATHY'].includes(severity.primaryInjury)) return 8000
  return 5000
}

export function calculateAttorneyAcceptance(
  input: UnderwritingInput,
  settlement: SettlementResult,
  liability: LiabilityResult,
  severity: SeverityResult,
  documentation: DocumentationResult,
): AttorneyAcceptanceResult {
  const expectedFee = settlement.expected * 0.33
  const estimatedCost = costForSeverity(severity)
  const roi = estimatedCost > 0 ? expectedFee / estimatedCost : 0
  let probability = roi > 4 ? 95 : roi >= 3 ? 85 : roi >= 2 ? 70 : roi >= 1 ? 50 : 20
  if (liability.score < 45) probability -= 15
  if (documentation.score < 35) probability -= 10
  if (!input.facts?.insurance?.defendant_coverage_limits && !input.facts?.insurance?.policy_limit) probability -= 5
  probability = clamp(probability)

  const positives = [
    roi >= 2 && `Attorney ROI about ${roi.toFixed(1)}x`,
    liability.score >= 70 && 'Strong liability',
    severity.score >= 70 && 'Serious injury profile',
    documentation.score >= 55 && 'Useful documentation',
    input.venueCounty && `${input.venueCounty} venue`,
  ].filter(Boolean) as string[]
  const negatives = [
    roi < 2 && 'Expected fee may not justify litigation cost',
    liability.score < 45 && 'Liability risk',
    documentation.score < 35 && 'Documentation gaps',
    !input.facts?.insurance?.defendant_coverage_limits && !input.facts?.insurance?.policy_limit && 'Insurance recovery not confirmed',
  ].filter(Boolean) as string[]
  const grade = probability >= 85 ? 'Very Likely' : probability >= 70 ? 'Likely' : probability >= 50 ? 'Possible' : 'Low'

  return { probability, expectedFee: money(expectedFee), estimatedCost, roi: Number(roi.toFixed(2)), grade, positives, negatives }
}

function median(values: number[]) {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

export function calculateAttorneyConsensus(reviews: AttorneyCaseReviewValue[]): AttorneyConsensusResult | null {
  if (reviews.length === 0) return null
  return {
    settlementLow: money(median(reviews.map((review) => review.settlementLow))),
    settlementExpected: money(median(reviews.map((review) => review.settlementExpected))),
    settlementHigh: money(median(reviews.map((review) => review.settlementHigh))),
    trialLow: money(median(reviews.map((review) => review.trialLow || 0).filter(Boolean))),
    trialHigh: money(median(reviews.map((review) => review.trialHigh || 0).filter(Boolean))),
    reviewCount: reviews.length,
    confidence: reviews.length >= 3 ? 'high' : reviews.length === 2 ? 'medium' : 'low',
  }
}

/** Upside if the plaintiff wins the verdict. Not reduced by liability risk. */
const TRIAL_CEILING_MULTIPLE = 3.25

/** Trial floor when liability is as strong as the engine can score it. */
const TRIAL_FLOOR_MULTIPLE_AT_FULL_LIABILITY = 1.35

/**
 * The trial band, with a floor that answers to liability.
 *
 * The floor used to be a flat 1.35x the settlement *high*, which asserted that
 * the worst realistic verdict beats the best realistic settlement by 35% — that
 * going to trial dominates settling, in every case, always. A claimant reading
 * $139k-$335k against a $45k-$103k settlement has been handed a numeric argument
 * to refuse every offer, and the "trials add risk" disclaimer underneath cannot
 * outrank the numbers directly above it.
 *
 * A verdict is closer to binary than the band admitted: win liability and
 * collect, lose it and collect nothing. That risk is precisely what the flat
 * multiple could not express, and it bites hardest on the cases that most need
 * the warning — a wet-floor premises claim with no police report, no photos and
 * no witnesses turns on whether the owner had notice of the hazard, and a jury
 * that finds no notice returns zero.
 *
 * So the floor scales with the liability score while the ceiling does not. The
 * ceiling is the value of winning, and winning is worth what it is worth
 * regardless of how likely it was; the floor is where a contested case can
 * land, and on weak facts that is near nothing. On strong liability the band is
 * unchanged, so this only ever moves cases that deserved a lower floor.
 */
function trialBand(settlementHigh: number, liability: LiabilityResult) {
  const confidence = clamp(liability.score) / 100

  // Squared, not linear. Liability risk compounds at trial: a jury has to find
  // duty, breach, causation and notice, so a case scoring 50 is well below half
  // as safe as one scoring 100. Linear scaling left middling cases with a floor
  // that still read as a promise.
  const floorMultiple = TRIAL_FLOOR_MULTIPLE_AT_FULL_LIABILITY * confidence * confidence

  return {
    low: money(settlementHigh * floorMultiple),
    high: money(settlementHigh * TRIAL_CEILING_MULTIPLE),
    floorMultiple,
  }
}

/**
 * Build a `value_bands` object whose settlement AND trial both derive from the
 * authoritative underwriting settlement, so the two can never disagree. The trial band is a
 * defensible risk-premium multiple of the settlement high (most cases settle; a verdict
 * carries added risk/exposure). This is the single reconciliation point shared by the
 * /predict route and the evidence-driven case recalculation, replacing the older behaviour
 * where the displayed settlement came from underwriting while the trial band kept a
 * divergent heuristic value anchored to the pre-underwriting settlement.
 */
export function reconcileValueBandsWithUnderwriting(
  legacyValueBands: any,
  settlement: SettlementResult,
  liability: LiabilityResult,
) {
  const legacy = legacyValueBands || {}
  const { low: trialLow, high: trialHigh, floorMultiple } = trialBand(settlement.high, liability)
  return {
    ...legacy,
    p25: settlement.low,
    median: settlement.expected,
    p75: settlement.high,
    settlement: {
      ...(legacy.settlement || {}),
      p25: settlement.low,
      median: settlement.expected,
      p75: settlement.high,
      formula: settlement.formula,
      policyLimitConstrained: settlement.policyLimitConstrained,
      coverageBasis: settlement.coverage.basis,
      policyLimit: settlement.coverage.defendantLimit,
      // Carried so a capped case can say what it is worth as well as what it
      // can collect. Hiding the modelled figure leaves the claimant reading a
      // small number for a case that is actually an underinsured large one —
      // which is also the fact a bad-faith argument rests on.
      uncappedExpected: settlement.uncappedExpected,
    },
    trial: {
      ...(legacy.trial || {}),
      p25: trialLow,
      median: money((trialLow + trialHigh) / 2),
      p75: trialHigh,
      formula: `settlement_high * trial_risk_premium (${floorMultiple.toFixed(2)}x low, scaled by liability ${liability.score}/100; ${TRIAL_CEILING_MULTIPLE}x high); most cases settle`,
      liabilityScore: liability.score,
      // Reported, not applied. A verdict is not capped by the policy — an
      // excess judgment is the predicate for a bad-faith claim against the
      // carrier, so capping the trial band would erase the one signal that
      // says the case is worth more than the coverage.
      policyLimitConstrained: settlement.policyLimitConstrained,
    },
    economics: {
      ...(legacy.economics || {}),
      medicalBills: settlement.economicDamages.medicalBills,
      lostWages: settlement.economicDamages.lostWages,
      outOfPocket: settlement.economicDamages.outOfPocket,
      futureMedicalAdjusted: settlement.economicDamages.futureMedicalAdjusted,
      economicDamages: settlement.economicDamages.total,
      baseInjuryValue: settlement.baseInjuryValue,
    },
  }
}

/**
 * Restate a heuristic `viability` on the underwriting engine's scores.
 *
 * The sibling of `reconcileValueBandsWithUnderwriting`, and shared by the same
 * two writers for the same reason. Reconciling the bands alone was not enough:
 * `/predict` restated viability from underwriting while the recalculation kept
 * the raw heuristic, so the same case scored two different ways depending on
 * which writer happened to run last. That is not a cosmetic difference —
 * `viability.liability` drives the claimant-facing early-stage discount, so a
 * case could appear to gain or lose value with no change to its valuation.
 *
 * `damages` takes the higher of the two rather than being overwritten, matching
 * the long-standing /predict behaviour: the heuristic sees reported damages the
 * severity score does not.
 */
export function reconcileViabilityWithUnderwriting(legacyViability: any, underwriting: UnderwritingResult) {
  const legacy = legacyViability || {}
  return {
    ...legacy,
    overall: underwriting.scores.caseStrength / 100,
    liability: underwriting.scores.liability / 100,
    damages: Math.max(Number(legacy.damages) || 0, underwriting.scores.severity / 100),
    attorneyAcceptance: underwriting.attorneyAcceptance.probability / 100,
  }
}

export function underwriteCase(input: UnderwritingInput, calibrationOverride?: ValuationCalibration): UnderwritingResult {
  const facts = input.facts || {}
  const calibration = calibrationOverride ?? getValuationCalibration()
  const liability = calculateLiability(input)
  const severity = calculateSeverity(input)
  const treatment = calculateTreatmentQuality(input)
  const documentation = calculateDocumentation(input)
  const settlement = calculateSettlement(input, liability, severity, treatment, documentation, calibration)
  const attorneyAcceptance = calculateAttorneyAcceptance(input, settlement, liability, severity, documentation)
  const caseStrength = clamp(
    liability.score * 0.25 +
    severity.score * 0.25 +
    treatment.score * 0.15 +
    documentation.score * 0.15 +
    attorneyAcceptance.probability * 0.2
  )

  return {
    modelVersion: isIdentity(calibration) ? 'ca-pi-underwriting-v1' : `ca-pi-underwriting-v1+cal:${calibration.version}`,
    normalizedCase: {
      caseType: input.claimType,
      accidentSubtype: facts?.caseSubtype || facts?.incident?.caseSubtype || facts?.intakeData?.caseTaxonomy?.caseSubtype,
      county: input.venueCounty,
      incidentDate: facts?.incident?.date || null,
    },
    liability,
    severity,
    treatment,
    documentationUpside: documentationUpside(settlement, documentation, calibration),
    documentation,
    settlement,
    attorneyAcceptance,
    attorneyMatching: {
      practiceArea: input.claimType,
      venue: [input.venueCounty, input.venueState].filter(Boolean).join(', '),
      minimumMatchScore: attorneyAcceptance.probability >= 85 ? 80 : attorneyAcceptance.probability >= 70 ? 70 : 60,
      signals: [...attorneyAcceptance.positives, ...documentation.positives].slice(0, 5),
    },
    scores: {
      caseStrength,
      liability: liability.score,
      severity: severity.score,
      treatment: treatment.score,
      documentation: documentation.score,
      attorneyAcceptance: attorneyAcceptance.probability,
    },
  }
}
