import {
  calculateDocumentation,
  calculateSeverity,
  PROVENANCE_LABELS,
  type DocumentationProvenance,
  type InjuryType,
  type UnderwritingInput,
} from './underwriting-engine'
import { analyzeTreatmentChronology } from './treatment-chronology'

/**
 * Factual case indicators for attorneys.
 *
 * Each indicator states what is known and where it came from. None is a score:
 * the stored causation, damages and severity numbers are heuristics, and putting
 * them on screen as percentages read as more than they are. These replace them
 * on attorney surfaces without changing any stored score, gate or recommendation.
 *
 * Pre-purchase safe by construction: no names, providers, dates, codes or record
 * text. Timing is relative to the incident and records are described by presence.
 * Without HIPAA authorization nothing read from medical records is shown, matching
 * `sanitizeAssessmentForAttorney`.
 */

export type IndicatorSource = DocumentationProvenance | 'withheld'

export type CaseIndicator = {
  key: string
  label: string
  value: string
  source: IndicatorSource
  sourceLabel: string
  /** Something an attorney would want to look into before relying on the case. */
  attention?: boolean
}

export type CaseIndicatorOptions = {
  /** False until the claimant has an account and has signed HIPAA authorization. */
  medicalShareable: boolean
}

const SOURCE_LABELS: Record<IndicatorSource, string> = { ...PROVENANCE_LABELS, withheld: 'Needs HIPAA authorization' }
const WITHHELD = 'Available after HIPAA authorization'
const FROM_RECORDS = 'from uploaded records'

const CARE_TIMING: Record<string, string> = {
  same_day: 'Same day',
  next_day: 'Next day',
  within_2_3_days: 'Within 2–3 days',
  within_week: 'Within a week',
  more_than_week: 'More than a week later',
}

const PRIOR_INJURY: Record<string, string> = {
  none: 'None reported',
  similar: 'Similar prior injury reported',
  prior_claim: 'Prior claim reported',
  prior_surgery: 'Prior surgery reported',
}

const SURGERY: Record<string, string> = {
  completed: 'Completed',
  scheduled: 'Scheduled',
  recommended: 'Recommended, not performed',
  not_recommended: 'Not recommended',
  none: 'None',
}

const INJURY_LABELS: Record<InjuryType, string> = {
  SOFT_TISSUE: 'Soft tissue',
  DISC_BULGE: 'Disc bulge',
  DISC_HERNIATION: 'Disc herniation',
  RADICULOPATHY: 'Radiculopathy',
  TBI_MILD: 'Mild traumatic brain injury',
  TBI_MODERATE: 'Moderate traumatic brain injury',
  TBI_SEVERE: 'Severe traumatic brain injury',
  BROKEN_BONE: 'Fracture',
  SPINAL_CORD: 'Spinal cord injury',
  WRONGFUL_DEATH: 'Wrongful death',
}

const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`
const humanize = (s: string) => s.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase())
const injuryLabel = (t: InjuryType) => INJURY_LABELS[t] || humanize(String(t).toLowerCase())
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
const isFromRecords = (t: any) => String(t?.provider || '').toLowerCase() === FROM_RECORDS

function indicator(key: string, label: string, value: string, source: IndicatorSource, attention?: boolean): CaseIndicator {
  return { key, label, value, source, sourceLabel: SOURCE_LABELS[source], ...(attention ? { attention } : {}) }
}

/** What an attorney without HIPAA authorization may see: the claimant's own account only. */
function withoutRecordContent(input: UnderwritingInput): UnderwritingInput {
  const facts = input.facts || {}
  const { clinical: _clinical, ...rest } = facts
  return {
    ...input,
    facts: {
      ...rest,
      treatment: Array.isArray(facts.treatment) ? facts.treatment.filter((t: any) => !isFromRecords(t)) : facts.treatment,
    },
    evidenceFiles: [],
  }
}

export function buildCaseIndicators(input: UnderwritingInput, options: CaseIndicatorOptions): CaseIndicator[] {
  const shareable = options.medicalShareable
  // Presence and provenance come from everything on file; content only from what may be shown.
  const documentation = calculateDocumentation(input)
  const p = documentation.provenance
  const view = shareable ? input : withoutRecordContent(input)
  const facts = view.facts || {}
  const intake = facts.intakeData || {}
  const details = facts.injuryDetails && Object.keys(facts.injuryDetails).length ? facts.injuryDetails : intake.injuryDetails || {}
  const damages = facts.damages || {}
  const treatment: any[] = Array.isArray(facts.treatment) ? facts.treatment : []
  const severity = calculateSeverity(view)
  const chronology = analyzeTreatmentChronology(facts)
  const datesSource: IndicatorSource = treatment.some((t) => isFromRecords(t)) ? 'verified' : 'self_reported'
  const out: CaseIndicator[] = []

  if (chronology.hasDates && chronology.treatmentOnsetDays != null) {
    const d = chronology.treatmentOnsetDays
    out.push(indicator('time_to_first_care', 'Time to first care', d === 0 ? 'Same day' : `${plural(d, 'day')} after the incident`, datesSource, d > 14))
  } else if (CARE_TIMING[intake.initialCare?.timing]) {
    out.push(indicator('time_to_first_care', 'Time to first care', CARE_TIMING[intake.initialCare.timing], 'self_reported', intake.initialCare.timing === 'more_than_week'))
  } else {
    out.push(indicator('time_to_first_care', 'Time to first care', 'Not recorded', 'missing'))
  }

  if (chronology.hasDates && chronology.visitCount > 1) {
    const months = Math.round(chronology.durationDays / 30.4)
    const span = months > 0 ? plural(months, 'month') : plural(chronology.durationDays, 'day')
    out.push(indicator('treatment_span', 'Treatment span', `${chronology.visitCount} dated visits over ${span}`, datesSource))
    out.push(indicator(
      'treatment_gaps',
      'Gaps in treatment',
      chronology.gapCount > 0 ? `${plural(chronology.gapCount, 'gap')}, longest ${chronology.largestGapDays} days` : 'No gap longer than 45 days',
      datesSource,
      chronology.gapCount > 0,
    ))
  } else if (!shareable && p.medicalRecords !== 'missing' && p.medicalRecords !== 'self_reported') {
    out.push(indicator('treatment_span', 'Treatment span', WITHHELD, 'withheld'))
  } else {
    out.push(indicator('treatment_span', 'Treatment span', 'No dated treatment', 'missing'))
  }

  const corroborated = severity.injuryCorroboration === 'coded'
  const valuedAs = severity.valuationInjury !== severity.primaryInjury
    ? ` (valued as ${injuryLabel(severity.valuationInjury).toLowerCase()} until corroborated)`
    : ''
  out.push(indicator(
    'injury_classification',
    'Injury classification',
    `${injuryLabel(severity.primaryInjury)}${valuedAs}`,
    corroborated ? 'verified' : 'self_reported',
    !corroborated && severity.primaryInjury !== 'SOFT_TISSUE',
  ))

  if (!shareable && p.diagnoses === 'verified') {
    out.push(indicator('diagnosis', 'Diagnosis', WITHHELD, 'withheld'))
  } else {
    const dx: Record<DocumentationProvenance, string> = {
      verified: 'Diagnosis codes in records',
      uploaded_unverified: 'Records not yet read',
      self_reported: 'Named by claimant',
      missing: 'None',
    }
    out.push(indicator('diagnosis', 'Diagnosis', dx[p.diagnoses], p.diagnoses, p.diagnoses === 'self_reported'))
  }

  const prior = String(details.priorInjury || '')
  const unrelated = Array.isArray(facts.clinical?.unrelatedIcdCodes) ? facts.clinical.unrelatedIcdCodes.length : 0
  if (unrelated > 0) {
    out.push(indicator('prior_conditions', 'Prior or unrelated conditions', 'Records note a condition unrelated to this incident', 'verified', true))
  } else if (PRIOR_INJURY[prior]) {
    out.push(indicator('prior_conditions', 'Prior injuries', PRIOR_INJURY[prior], 'self_reported', prior !== 'none'))
  } else {
    out.push(indicator('prior_conditions', 'Prior injuries', 'Not answered', 'missing'))
  }

  const records: Record<DocumentationProvenance, string> = {
    verified: 'On file',
    uploaded_unverified: 'Uploaded',
    self_reported: 'Treatment reported, no records',
    missing: 'None',
  }
  out.push(indicator('medical_records', 'Medical records', records[p.medicalRecords], p.medicalRecords, p.medicalRecords === 'self_reported'))

  const imagingReported = treatment.some((t) => !isFromRecords(t) && /\b(mri|ct|x-?ray|imaging)\b/i.test(String(t?.type || '')))
  if (severity.clinicalCodes.hasAdvancedImaging || severity.injuryCorroboration === 'imaging') {
    out.push(indicator('imaging', 'Imaging', 'In records', 'verified'))
  } else if (imagingReported) {
    out.push(indicator('imaging', 'Imaging', 'Reported, not in records', 'self_reported'))
  }

  // Cases never recalculated have only the combined figure, which before any extraction is the claimant's.
  const reported = (intakeKey: string, combinedKey: string, extractedKey: string) =>
    Number(damages[intakeKey] ?? (damages[extractedKey] ? 0 : damages[combinedKey])) || 0
  const reportedMed = reported('intake_med_charges', 'med_charges', 'extracted_med_charges')
  const documentedMed = Number(damages.extracted_med_charges) || 0
  if (documentedMed > 0 && !shareable) {
    out.push(indicator('medical_expenses', 'Medical expenses', reportedMed > 0 ? `${money(reportedMed)} reported; billed amount ${WITHHELD.toLowerCase()}` : WITHHELD, 'withheld'))
  } else {
    out.push(amountIndicator('medical_expenses', 'Medical expenses', reportedMed, documentedMed, p.medicalBills))
  }
  out.push(amountIndicator('lost_wages', 'Lost wages', reported('intake_wage_loss', 'wage_loss', 'extracted_wage_loss'), Number(damages.extracted_wage_loss) || 0, p.wageProof))

  const surgeryStatus = String(treatment.find((t) => t?.type === 'surgery_status')?.status || '')
  if (severity.clinicalCodes.hasSurgery) {
    out.push(indicator('surgery', 'Surgery', 'Performed, in records', 'verified'))
  } else if (SURGERY[surgeryStatus]) {
    out.push(indicator('surgery', 'Surgery', SURGERY[surgeryStatus], 'self_reported'))
  }

  const recovery = String(details.recoveryStatus || '')
  if (recovery) out.push(indicator('recovery', 'Recovery status', humanize(recovery), 'self_reported'))

  return out
}

/** Reported and documented amounts stated separately, so neither borrows the other's weight. */
function amountIndicator(key: string, label: string, reported: number, documented: number, state: DocumentationProvenance): CaseIndicator {
  if (documented > 0) {
    const value = reported > 0 && reported !== documented
      ? `${money(documented)} documented (${money(reported)} reported)`
      : `${money(documented)} documented`
    return indicator(key, label, value, state === 'uploaded_unverified' ? 'uploaded_unverified' : 'verified')
  }
  if (reported > 0) return indicator(key, label, `${money(reported)} reported, no supporting document`, 'self_reported', true)
  if (state === 'uploaded_unverified') return indicator(key, label, 'Document uploaded, amount not yet read', state)
  return indicator(key, label, 'None reported', 'missing')
}
