/**
 * Case Recalculation Pipeline
 * When documents are uploaded: OCR → extraction → merge into facts → predict → notify
 */

import { prisma } from './prisma'
import { computeFeatures, predictViability } from './prediction'
import { logger } from './logger'
import { sendPlaintiffCaseValueUpdated, sendAttorneyCaseMaterialUpdate } from './case-notifications'
import { underwriteCase, reconcileValueBandsWithUnderwriting, reconcileViabilityWithUnderwriting } from './underwriting-engine'
import { loadVersionedUnderwritingInput } from './underwriting-input'
import { refreshMedicalProfile } from './medical-profile'
import { updateCaseFacts } from './case-facts'
import { buildPredictionLineage } from './prediction-lineage'
import { writePredictionVersion } from './prediction-writer'
import { serviceDateFor } from './medical-text-hygiene'
import {
  excludedConditions,
  readClinicalStatements,
  type ClinicalAttribution,
  type ClinicalStatements,
  type Sourced,
} from './clinical-attribution'

const MODEL_VERSION = 'v1.3'

export interface RecalculationResult {
  predictionId: string
  previousValue: { p25: number; median: number; p75: number } | null
  newValue: { p25: number; median: number; p75: number }
  plaintiffNotified: boolean
  attorneysNotified: number
  reason: string
}

/**
 * Merge evidence files' extracted data into assessment.facts for prediction
 */
interface MedBillProvenanceItem {
  kind: 'document' | 'self_reported'
  label: string
  amount: number
  fileId?: string
  uploadedAt?: string | null
}

/**
 * Whether a document-type upload (bill, medical record, police report) actually carries
 * usable content. A blank image, an unreadable scan, or a non-document photo returns false,
 * so it never inflates case strength / liability / attorney-acceptance on presence alone.
 */
function fileHasUsableContent(file: {
  ocrText?: string | null
  extractedData?: Array<{
    totalAmount?: number | null
    dollarAmounts?: string | null
    icdCodes?: string | null
    dates?: string | null
  }> | null
}): boolean {
  const ext = file.extractedData?.[0]
  if (ext) {
    if (Number(ext.totalAmount ?? 0) > 0) return true
    const nonEmpty = (v?: string | null) => !!v && String(v).replace(/[[\]\s",]/g, '').length > 0
    if (nonEmpty(ext.icdCodes) || nonEmpty(ext.dates) || nonEmpty(ext.dollarAmounts)) return true
  }
  if ((file.ocrText || '').trim().length >= 20) return true
  return false
}

/** Marks treatment entries this module derives from uploads, so they can be re-derived. */
const DERIVED_TREATMENT_PROVIDER = 'From uploaded records'

/**
 * The date fields of a treatment entry derived from one record. The date is the
 * one the record labels as care (a visit, arrival or examination), never simply
 * the first date printed, which on most records is the patient's date of birth.
 * Without a labelled date the entry is left undated and flagged for review, with
 * the dates the record does print offered as candidates.
 */
export function derivedServiceDate(ocrText: string | null | undefined, storedDates: unknown) {
  if (ocrText && ocrText.trim()) {
    const d = serviceDateFor(ocrText)
    return {
      date: d.iso,
      dateKind: d.kind,
      dateNeedsReview: d.needsReview,
      ...(d.needsReview ? { dateReviewReason: d.reason } : {}),
      sourcePage: d.page,
      sourceQuote: d.quote,
      ...(d.visitDates.length > 1 ? { visitDates: d.visitDates } : {}),
      ...(d.needsReview && d.candidates.length
        ? { dateCandidates: d.candidates.slice(0, 10).map(({ iso, kind, page, quote }) => ({ iso, kind, page, quote: quote.slice(0, 160) })) }
        : {}),
    }
  }
  let stored: unknown[] = []
  try {
    stored = typeof storedDates === 'string' ? JSON.parse(storedDates) : Array.isArray(storedDates) ? storedDates : []
  } catch {
    stored = []
  }
  const candidates = [...new Set(stored.map((v) => String(v)).filter(Boolean))].slice(0, 10)
  return {
    date: null,
    dateKind: null,
    dateNeedsReview: true,
    dateReviewReason: candidates.length
      ? 'The record text is not available to tell which printed date is the date of service'
      : 'No date of service found in the record',
    sourcePage: null,
    sourceQuote: null,
    ...(candidates.length ? { dateCandidates: candidates.map((iso) => ({ iso, kind: 'unlabeled', page: null, quote: '' })) } : {}),
  }
}

/**
 * Derive damages, evidence credit and clinical codes from a case's uploaded files.
 *
 * Pure: takes facts plus files and returns new facts, touching no database. Exported
 * so offline analysis can recompute a case's figures from corrected inputs and diff
 * them against what is stored, without duplicating this logic or writing anything.
 */
export function mergeEvidenceIntoFacts(
  facts: Record<string, unknown>,
  evidenceFiles: Array<{
    id?: string
    originalName?: string | null
    category: string
    aiClassification?: string | null
    aiSummary?: string | null
    aiHighlights?: string | null
    ocrText?: string | null
    createdAt?: Date | string | null
    extractedData?: Array<{
      totalAmount?: number | null
      dollarAmounts?: string | null
      icdCodes?: string | null
      cptCodes?: string | null
      dates?: string | null
      entities?: string | null
    }> | null
  }>
): Record<string, unknown> {
  const merged = JSON.parse(JSON.stringify(facts)) as Record<string, unknown>
  const damages = (merged.damages as Record<string, unknown>) || {}
  // Missed-work duration drives how a documented weekly income (from a pay stub) converts
  // to a wage-loss figure. Mirrors the intake wizard's MISSED_WORK_WEEKS mapping.
  const wageLossFacts = ((merged.caseAcceleration as Record<string, unknown>)?.wageLoss as Record<string, unknown>) || {}
  const missedWorkWeeks = MISSED_WORK_WEEKS[String(wageLossFacts.missedWork || '')] || 0
  // Entries below are derived from uploaded records and re-derived on every run, so drop
  // any left by a previous pass — exactly as the evidence set does. Without this, deleting
  // the medical record that produced a diagnosis left that diagnosis in the case forever,
  // still scoring severity and treatment quality with no document behind it.
  const treatment = ((merged.treatment as Array<any>) || []).filter(
    (entry) => entry?.provider !== DERIVED_TREATMENT_PROVIDER,
  )
  const evidence = new Set<string>((merged.evidence as string[]) || [])
  // Documented diagnosis/procedure codes aggregated across all uploaded records, so the
  // valuation engine can score objective ICD-10/CPT findings (not just self-reported severity).
  const icdCodeSet = new Set<string>()
  const cptCodeSet = new Set<string>()
  // These categories are (re)derived from the current files below, gated on usable content,
  // so clear any stale presence-based credit from a previous run before re-evaluating.
  for (const managed of ['police_report', 'medical_bills', 'medical_records', 'photos']) {
    evidence.delete(managed)
  }

  const intakeMedCharges = Number(damages.intake_med_charges ?? damages.med_charges) || 0
  const intakeMedPaid = Number(damages.intake_med_paid ?? damages.med_paid) || 0
  const billRange = String(damages.medical_bill_range || '')
  const billsComplete = damages.bills_complete === true
  let extractedMedCharges = 0
  let extractedMedPaid = 0
  let extractedWageLoss = 0
  let medBillFileCount = 0
  // Dedupe bill amounts so the same statement (or a re-upload) is not double-counted.
  const seenBillKeys = new Set<string>()
  // Per-document provenance so attorneys can verify every dollar against its source.
  const billItems: MedBillProvenanceItem[] = []
  // Photos corroborate but carry no dollar value — dedupe them and let scoring cap the contribution.
  const seenPhotoKeys = new Set<string>()
  let photoCount = 0
  // Uploads received but not yet readable/verified: never credit scores, but surface for follow-up.
  let unverifiedUploads = 0
  // What the records say about causation, read before the codes so none the
  // records call unrelated becomes the case's accident diagnosis.
  const attribution = clinicalAttributionOf(evidenceFiles)
  const isExcludedCode = (code: string) =>
    attribution.excludedConditions.some((e) => e.quote.toUpperCase().includes(String(code).toUpperCase()))

  for (const file of evidenceFiles) {
    const cat = file.aiClassification || file.category
    const isPolice = cat === 'police_report' || file.category === 'police_report'
    const isBills = cat === 'bills' || file.category === 'bills'
    const isRecords = cat === 'medical_records' || file.category === 'medical_records'
    const isPhotos = cat === 'photos' || file.category === 'photos'

    if (isPhotos) {
      const photoKey = String(file.originalName || file.id || `photo-${photoCount}`).trim().toLowerCase()
      if (!seenPhotoKeys.has(photoKey)) {
        seenPhotoKeys.add(photoKey)
        photoCount += 1
        evidence.add('photos')
      }
    } else if (isPolice || isBills || isRecords) {
      // Document-type uploads only count toward strength once we can read usable content.
      if (fileHasUsableContent(file)) {
        if (isPolice) evidence.add('police_report')
        if (isBills) evidence.add('medical_bills')
        if (isRecords) evidence.add('medical_records')
      } else {
        unverifiedUploads += 1
      }
    }

    const ext = file.extractedData?.[0]
    if (ext) {
      // Aggregate ICD-10 + CPT codes from every record/bill for objective code-based scoring.
      const collectCodes = (raw: string | null | undefined, target: Set<string>) => {
        if (!raw) return
        try {
          const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
          if (Array.isArray(parsed)) for (const c of parsed) { if (c) target.add(String(c)) }
        } catch {
          // Non-JSON: accept a comma/space separated string of codes.
          for (const c of String(raw).split(/[,\s]+/)) { if (c) target.add(c) }
        }
      }
      collectCodes(ext.icdCodes, icdCodeSet)
      collectCodes(ext.cptCodes, cptCodeSet)
      const amt = ext.totalAmount ?? 0
      if (amt > 0) {
        if (isLostWageEvidence(file)) {
          const weeklyIncome = parseWageWeeklyIncome(ext.entities)
          extractedWageLoss += extractWageLossAmount(file.ocrText || '', weeklyIncome, missedWorkWeeks)
        } else if (isMedicalChargeEvidence(file)) {
          const billKey = `${(file.originalName || '').trim().toLowerCase()}|${Math.round(amt)}`
          if (!seenBillKeys.has(billKey)) {
            seenBillKeys.add(billKey)
            extractedMedCharges += amt
            extractedMedPaid += amt * 0.8 // Charges are claimed; paid is tracked separately (~80% placeholder)
            medBillFileCount += 1
            billItems.push({
              kind: 'document',
              label: file.originalName || file.aiSummary || (file.category === 'bills' ? 'Medical bill' : 'Medical record'),
              amount: Math.round(amt),
              fileId: file.id,
              uploadedAt: file.createdAt ? new Date(file.createdAt).toISOString() : null,
            })
          }
        }
      }
      if (ext.icdCodes && file.category === 'medical_records') {
        try {
          const parsed = typeof ext.icdCodes === 'string' ? JSON.parse(ext.icdCodes) : ext.icdCodes
          const codes = Array.isArray(parsed) ? parsed.filter((c) => c && !isExcludedCode(String(c))) : []
          if (codes.length > 0 && !treatment.some((t: any) => t?.diagnosis)) {
            treatment.push({
              provider: DERIVED_TREATMENT_PROVIDER,
              diagnosis: codes[0],
              treatment: file.aiSummary || 'Medical record',
              ...derivedServiceDate(file.ocrText, ext.dates),
              sourceFileId: file.id ?? null,
              sourceDocument: file.originalName ?? null,
            })
          }
        } catch (_) {
          /* ignore */
        }
      }
    }
  }

  // --- Medical specials decision rule ---
  // Documents are the source of truth when present and complete; the self-reported
  // range is a fallback/floor. We never let a partial document upload *lower* the
  // self-reported figure, but a complete upload replaces it.
  const hasExtracted = extractedMedCharges > 0
  const isTopBucket = billRange === 'over_50000'
  let medSource: 'documented' | 'partially_documented' | 'self_reported'
  let totalMedCharges: number
  let totalMedPaid: number
  let medChargesIsFloor = false

  if (!hasExtracted) {
    medSource = 'self_reported'
    totalMedCharges = intakeMedCharges
    totalMedPaid = intakeMedPaid
    // The top "$50k+" bucket is a floor, not a ceiling — flag so the UI can prompt to refine.
    medChargesIsFloor = isTopBucket
  } else if (billsComplete) {
    medSource = 'documented'
    totalMedCharges = extractedMedCharges
    totalMedPaid = extractedMedPaid
  } else {
    medSource = 'partially_documented'
    totalMedCharges = Math.max(extractedMedCharges, intakeMedCharges)
    totalMedPaid = Math.max(extractedMedPaid, intakeMedPaid)
    medChargesIsFloor = true // more bills may exist
  }
  // A paid figure from bills is 80% of their charges, not a payment any document shows.
  const medPaidBasis: 'estimated_from_charges' | 'self_reported' | 'none' =
    totalMedPaid <= 0 ? 'none' : hasExtracted && totalMedPaid === extractedMedPaid && extractedMedPaid > 0 ? 'estimated_from_charges' : 'self_reported'

  // --- Discrepancy flag for attorney review ---
  // Only meaningful when both a self-reported number and a documented number exist.
  //
  // The gap is measured against the documented total, because that is the only
  // quantity here anyone has checked. Dividing by the larger of the two — the
  // previous rule — let the claim dilute the very gap it was being judged by,
  // and the bigger the overstatement the weaker its own ratio became. A case
  // reporting $50,000 against $30,935 of uploaded bills scored 0.38 and fell
  // under the 0.4 threshold unflagged, when the claim is 62% above the paper.
  //
  // Nothing changes when the documents show more than the claimant reported:
  // the denominator is the same figure it always was, and a claimant who
  // understates their own specials is not a suspicion.
  let medDiscrepancy: Record<string, unknown> | null = null
  if (hasExtracted && intakeMedCharges > 0) {
    const diff = Math.abs(extractedMedCharges - intakeMedCharges)
    const ratio = diff / extractedMedCharges
    if (diff >= 5000 && ratio >= 0.4) {
      medDiscrepancy = {
        intake: Math.round(intakeMedCharges),
        extracted: Math.round(extractedMedCharges),
        ratio: Number(ratio.toFixed(2)),
        direction: extractedMedCharges > intakeMedCharges ? 'documented_higher' : 'self_reported_higher',
        severity: ratio >= 0.7 ? 'high' : 'medium',
      }
    }
  }

  // --- Provenance breakdown (what makes the figure verifiable to an attorney) ---
  // Documented line items first, then the self-reported portion only when it is the
  // value actually being used (no docs, or it exceeds the documented total).
  const provenanceItems: MedBillProvenanceItem[] = [...billItems]
  const selfReportedInUse = !hasExtracted || (medSource === 'partially_documented' && intakeMedCharges > extractedMedCharges)
  if (selfReportedInUse && intakeMedCharges > 0) {
    provenanceItems.push({
      kind: 'self_reported',
      label: medChargesIsFloor && isTopBucket ? 'Self-reported ($50k+ range)' : 'Self-reported estimate',
      amount: Math.round(intakeMedCharges),
    })
  }

  // Preserve what the claimant actually reported, exactly as med charges do above. This
  // used to read and write `wage_loss` through the max() below, so every run's output
  // became the next run's floor: the figure could only ratchet upward, and deleting the
  // wage document left it untouched because the extracted value had already been promoted
  // to look self-reported. That also made a phantom pay-stub figure permanent.
  //
  // Falling back to `wage_loss` on a case written before `intake_wage_loss` existed is
  // not safe on its own: on exactly the rows the ratchet damaged, `wage_loss` IS the
  // derived figure, so the first run after the fix would stamp it as self-reported and
  // make the inflation permanent — the opposite of the point. `extracted_wage_loss` is
  // the tell, because the old code wrote both, so a `wage_loss` equal to it came from a
  // document rather than from the claimant.
  //
  // Where they match we claim nothing on the claimant's behalf. Their original figure is
  // genuinely unrecoverable, having been overwritten in place, and zero is the honest
  // statement of that: the total below still reflects the document while it exists, and
  // if it is deleted the case reads as unsupported rather than keeping a number the
  // claimant never gave. A claimant who happened to report the documented amount is
  // unaffected, since the max() puts it straight back.
  const priorWageLoss = Number(damages.wage_loss) || 0
  const priorExtractedWageLoss = Number(damages.extracted_wage_loss) || 0
  const intakeWageLoss =
    damages.intake_wage_loss != null
      ? Number(damages.intake_wage_loss) || 0
      : priorWageLoss > 0 && priorWageLoss === priorExtractedWageLoss
        ? 0
        : priorWageLoss
  const totalWageLoss = Math.max(intakeWageLoss, extractedWageLoss)
  merged.damages = {
    ...damages,
    intake_med_charges: intakeMedCharges,
    intake_med_paid: intakeMedPaid,
    intake_wage_loss: intakeWageLoss,
    extracted_med_charges: extractedMedCharges,
    extracted_med_paid: extractedMedPaid,
    extracted_wage_loss: extractedWageLoss,
    med_bill_file_count: medBillFileCount,
    photo_count: photoCount,
    evidence_unverified_count: unverifiedUploads,
    med_charges: totalMedCharges,
    med_paid: totalMedPaid,
    med_paid_basis: medPaidBasis,
    med_charges_source: medSource,
    med_charges_is_floor: medChargesIsFloor,
    med_discrepancy: medDiscrepancy,
    med_bill_items: provenanceItems,
    wage_loss: totalWageLoss,
  }
  merged.treatment = treatment
  merged.evidence = Array.from(evidence)
  // A code the record itself calls unrelated, pre-existing, degenerative or incidental
  // is kept, but apart from the accident's codes, so it does not feed the valuation as
  // an injury from this accident.
  const unrelatedIcdCodes = Array.from(icdCodeSet).filter(isExcludedCode)
  const accidentIcdCodes = Array.from(icdCodeSet).filter((code) => !unrelatedIcdCodes.includes(code))
  // Surface documented codes for the valuation engine (analyzeClinicalCodes).
  const existingClinical = (merged.clinical as Record<string, unknown>) || {}
  merged.clinical = {
    ...existingClinical,
    icdCodes: accidentIcdCodes,
    cptCodes: Array.from(cptCodeSet),
    unrelatedIcdCodes,
    attribution,
  }
  // Rebuild the canonical medical profile and fold in the newly documented
  // codes so `documentedRatio` reflects records confirming the self-reported
  // picture (reported-vs-documented provenance for valuation).
  merged.medicalProfile = refreshMedicalProfile(merged, {
    icdCodes: accidentIcdCodes,
    cptCodes: Array.from(cptCodeSet),
  })
  return merged
}

/** The causation, discharge and future-care statements across a case's medical records, each with its source. */
export function clinicalAttributionOf(
  files: Array<{ id?: string; originalName?: string | null; category: string; aiClassification?: string | null; ocrText?: string | null }>,
): ClinicalAttribution {
  const out: ClinicalAttribution = { excludedConditions: [], relatedOpinions: [], disputedOpinions: [], ageIndeterminate: [], discharge: [], futureCare: [] }
  const all: ClinicalStatements = { causation: [], conditions: [], discharge: [], futureCare: [] }
  const sourceOf = new Map<object, { sourceFileId: string | null; sourceDocument: string | null }>()
  for (const file of files) {
    const cat = file.aiClassification || file.category
    if (!(cat === 'medical_records' || file.category === 'medical_records') || !file.ocrText) continue
    const source = { sourceFileId: file.id ?? null, sourceDocument: file.originalName ?? null }
    const s = readClinicalStatements(file.ocrText)
    for (const key of ['causation', 'conditions', 'discharge', 'futureCare'] as const) {
      for (const item of s[key] as object[]) {
        sourceOf.set(item, source)
        ;(all[key] as object[]).push(item)
      }
    }
  }
  const sourced = <T extends object>(item: T): Sourced<T> => ({ ...item, ...(sourceOf.get(item) ?? { sourceFileId: null, sourceDocument: null }) })
  // An exclusion keeps the source of the statement it came from.
  const byQuote = new Map<string, object>()
  for (const item of [...all.causation, ...all.conditions]) byQuote.set(item.quote, item)
  out.excludedConditions = excludedConditions(all).map((e) => ({ ...e, ...(sourceOf.get(byQuote.get(e.quote) as object) ?? { sourceFileId: null, sourceDocument: null }) }))
  out.relatedOpinions = all.causation.filter((c) => c.stance === 'related').map(sourced)
  out.disputedOpinions = all.causation.filter((c) => c.stance === 'disputed').map(sourced)
  out.ageIndeterminate = all.conditions.filter((c) => c.nature === 'age_indeterminate').map(sourced)
  out.discharge = all.discharge.map(sourced)
  out.futureCare = all.futureCare.map(sourced)
  return out
}

function evidenceText(file: {
  originalName?: string | null
  category: string
  aiClassification?: string | null
  aiSummary?: string | null
  aiHighlights?: string | null
}) {
  return `${file.category} ${file.originalName || ''} ${file.aiClassification || ''} ${file.aiSummary || ''} ${file.aiHighlights || ''}`.toLowerCase()
}

function isLostWageEvidence(file: {
  originalName?: string | null
  category: string
  aiClassification?: string | null
  aiSummary?: string | null
  aiHighlights?: string | null
}) {
  // A damages-summary rolls up wage + medical + out-of-pocket; counting it here would
  // double-count the standalone wage document, so exclude it like we do for medical charges.
  if (isDamagesSummaryEvidence(file)) return false
  return /\b(wage|wages|lost wages|payroll|pay stub|employer|income|earnings)\b/.test(evidenceText(file))
}

function isDamagesSummaryEvidence(file: {
  originalName?: string | null
  category: string
  aiClassification?: string | null
  aiSummary?: string | null
  aiHighlights?: string | null
}) {
  return /\b(damages summary|economic damages|total economic damages)\b/.test(evidenceText(file))
}

function isMedicalChargeEvidence(file: {
  originalName?: string | null
  category: string
  aiClassification?: string | null
  aiSummary?: string | null
  aiHighlights?: string | null
}) {
  const cat = file.aiClassification || file.category
  return (cat === 'bills' || file.category === 'bills' || file.category === 'medical_records') && !isDamagesSummaryEvidence(file)
}

// Conservative missed-work → weeks mapping shared with the intake wizard
// (app/src/pages/IntakeWizardQuick.tsx). Long-term/permanent loss is capped because a
// single pay stub can't substantiate months of loss (needs attorney/vocational review).
const MISSED_WORK_WEEKS: Record<string, number> = {
  few_days: 0.6,
  several_weeks: 3,
  unable_to_return: 12,
  lost_job_business_income: 12,
}

function parseWageWeeklyIncome(entities: string | null | undefined): number {
  if (!entities) return 0
  try {
    const parsed = typeof entities === 'string' ? JSON.parse(entities) : entities
    return Number((parsed as any)?.wage?.weeklyIncome) || 0
  } catch {
    return 0
  }
}

export function extractWageLossAmount(ocrText: string, weeklyIncome: number, missedWorkWeeks: number) {
  // 1. An explicitly labeled total ("Total Lost Wages: $3,120") — e.g. an employer letter
  //    or wage-loss summary — is authoritative, so use it directly.
  const totalMatch = ocrText.match(/\btotal\s+(?:wage\s+loss|lost\s+wages)\b[^$]{0,40}\$([\d,]+(?:\.\d{1,2})?)/i)
  if (totalMatch) {
    const amount = Number(totalMatch[1].replace(/,/g, ''))
    if (Number.isFinite(amount) && amount > 0) return amount
  }
  // 2. Pay stub: documented weekly income × missed-work duration. A pay stub's raw document
  //    total (gross + net + YTD + deductions) is meaningless as a loss, so once we have a
  //    parsed pay rate we use it instead.
  if (weeklyIncome > 0) return Math.round(weeklyIncome * missedWorkWeeks)
  // 3. Neither a labeled loss nor a parseable pay rate: claim nothing. This used to fall back
  //    to the document's summed total, which on a pay stub is gross + net + YTD + deductions
  //    — an income figure, not a loss, and one large enough to dominate the valuation. The
  //    self-reported wage loss still applies via max() upstream, so a real claim is not lost;
  //    only the phantom one is. Over-claiming here is the costlier error: it inflates the
  //    demand and costs credibility with the adjuster.
  return 0
}

/**
 * Build AI-extracted summary for display (Treatment, Diagnosis, Provider)
 */
export function buildAIExtractedSummary(file: {
  category: string
  aiClassification?: string | null
  aiSummary?: string | null
  aiHighlights?: string | null
  extractedData?: Array<{
    totalAmount?: number | null
    dollarAmounts?: string | null
    icdCodes?: string | null
    cptCodes?: string | null
    dates?: string | null
  }> | null
}): { treatment?: string; diagnosis?: string; provider?: string; amounts?: string } {
  const ext = file.extractedData?.[0]
  const result: Record<string, string> = {}
  if (ext?.icdCodes) {
    try {
      const codes = typeof ext.icdCodes === 'string' ? JSON.parse(ext.icdCodes) : ext.icdCodes
      if (Array.isArray(codes) && codes[0]) result.diagnosis = codes[0]
    } catch (_) {}
  }
  if (file.aiSummary) result.treatment = file.aiSummary
  if (ext?.dollarAmounts) {
    try {
      const amts = typeof ext.dollarAmounts === 'string' ? JSON.parse(ext.dollarAmounts) : ext.dollarAmounts
      if (Array.isArray(amts) && amts.length) result.amounts = amts.slice(0, 3).join(', ')
    } catch (_) {}
  }
  result.provider = file.category === 'medical_records' ? 'Medical provider' : file.category
  return result
}

/**
 * Run full recalculation: merge evidence → predict → store → notify
 */
export async function runCaseRecalculation(
  assessmentId: string,
  reason: string
): Promise<RecalculationResult | null> {
  try {
    const assessment = await prisma.assessment.findUnique({
      where: { id: assessmentId },
      include: {
        evidenceFiles: {
          include: { extractedData: true }
        },
        predictions: { orderBy: { createdAt: 'desc' }, take: 2 },
        user: { select: { id: true, email: true } }
      }
    })

    if (!assessment) return null

    const evidenceFiles = assessment.evidenceFiles.map((f) => ({
      id: f.id,
      originalName: f.originalName,
      category: f.category,
      aiClassification: f.aiClassification,
      aiSummary: f.aiSummary,
      aiHighlights: f.aiHighlights,
      ocrText: f.ocrText,
      createdAt: f.createdAt,
      extractedData: f.extractedData?.length
        ? f.extractedData.map((ed) => ({
            totalAmount: ed.totalAmount,
            dollarAmounts: ed.dollarAmounts,
            icdCodes: ed.icdCodes,
            cptCodes: ed.cptCodes,
            dates: ed.dates,
            entities: ed.entities
          }))
        : null
    }))

    const merged = await updateCaseFacts({
      assessmentId,
      source: 'system',
      action: 'recalculated',
      entityType: 'assessment',
      summary: `Case recalculated (${reason})`,
      mutate: (facts) => mergeEvidenceIntoFacts(facts, evidenceFiles),
    })
    if (!merged) return null
    const versionedInput = await loadVersionedUnderwritingInput(assessmentId)
    if (!versionedInput) return null
    const underwritingInput = versionedInput.input
    const features = computeFeatures({
      id: assessmentId,
      claimType: underwritingInput.claimType,
      venueState: underwritingInput.venueState,
      venueCounty: underwritingInput.venueCounty,
      facts: underwritingInput.facts,
    } as any)
    const result = await predictViability(features)

    // Reconcile with the authoritative underwriting settlement so a recalculated row matches
    // the /predict path (settlement from underwriting, trial derived from it) instead of
    // persisting a divergent heuristic settlement/trial. Underwriting must never block the
    // recalculation, so fall back to the heuristic bands if it throws.
    let underwriting: ReturnType<typeof underwriteCase> | null = null
    try {
      underwriting = underwriteCase(underwritingInput)
    } catch (underwritingError) {
      logger.error('Underwriting failed during recalculation; using heuristic bands', {
        underwritingError,
        assessmentId,
      })
    }

    const newBands = underwriting
      ? reconcileValueBandsWithUnderwriting(result.value_bands, underwriting.settlement, underwriting.liability)
      : result.value_bands
    // Viability has to be restated too, not just the bands. Persisting the raw
    // heuristic here while /predict persisted the underwriting scores meant the
    // same case read differently depending on which writer ran last.
    const newViability = underwriting
      ? reconcileViabilityWithUnderwriting(result.viability, underwriting)
      : result.viability
    const prevPred = assessment.predictions[0]
    const prevBands = prevPred ? (JSON.parse(prevPred.bands) as { p25: number; median: number; p75: number }) : null

    const modelVersion = underwriting?.modelVersion ?? result.modelVersion ?? MODEL_VERSION
    const lineage = await buildPredictionLineage({
      assessmentId,
      assessmentRevision: versionedInput.assessmentRevision,
      preferredEventId:
        merged.revision === versionedInput.assessmentRevision ? merged.eventId : null,
      action: 'prediction_recalculated',
      heuristicFeatures: features,
      underwritingInput,
      configuration: {
        modelVersion,
        heuristicModelVersion: result.modelVersion ?? MODEL_VERSION,
        inferenceSource: underwriting ? 'underwriting_engine' : 'heuristic_fallback',
      },
    })
    const { prediction } = await writePredictionVersion({
        assessmentId,
        createdAt: versionedInput.inputCapturedAt,
        modelVersion,
        viability: JSON.stringify(newViability),
        bands: JSON.stringify(newBands),
        explain: JSON.stringify({ ...result.explainability, reason, trigger: reason, underwriting }),
        ...lineage,
    })

    let plaintiffNotified = false
    let attorneysNotified = 0

    const valueIncreasePercent = prevBands
      ? ((newBands.median - prevBands.median) / prevBands.median) * 100
      : 100
    const hasNewLiabilityEvidence = evidenceFiles.some(
      (f) => f.aiClassification === 'police_report' || f.category === 'police_report'
    )
    const isMaterialForAttorney = valueIncreasePercent >= 20 || hasNewLiabilityEvidence

    if (prevBands && valueIncreasePercent > 0 && assessment.userId) {
      plaintiffNotified = await sendPlaintiffCaseValueUpdated(
        assessmentId,
        assessment.userId,
        prevBands,
        newBands,
        reason
      )
    }

    if (isMaterialForAttorney) {
      attorneysNotified = await sendAttorneyCaseMaterialUpdate(
        assessmentId,
        newBands,
        reason,
        hasNewLiabilityEvidence
      )
    }

    logger.info('Case recalculated', {
      assessmentId,
      reason,
      modelVersion,
      plaintiffNotified,
      attorneysNotified,
      valueIncreasePercent: valueIncreasePercent.toFixed(1)
    })

    return {
      predictionId: prediction.id,
      previousValue: prevBands,
      newValue: newBands,
      plaintiffNotified,
      attorneysNotified,
      reason
    }
  } catch (err: unknown) {
    logger.error('Case recalculation failed', { assessmentId, reason, error: (err as Error).message })
    return null
  }
}
