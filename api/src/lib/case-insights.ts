/**
 * Case Insights - Medical Chronology, Case Preparation, Settlement Benchmarks
 * EvenUp-style features for case valuation and readiness
 */

import { prisma } from './prisma'
import type { Prisma } from '@prisma/client'
import { analyzeClinicalCodes } from './clinical-codes'
import { isAttorneyOwnedCase } from './attorney-case-origin'
import { isHardIdentityMismatch, parseIdentityCheck } from './claimant-identity-check'
import {
  deriveTreatmentPosture,
  isPlausibleTreatmentDate,
  OPEN_TREATMENT_GAP_DAYS,
} from './demand-readiness'
import {
  careDateIndex,
  careDates,
  classifyDates,
  careEventLabel,
  cleanProviderName,
  extractLineItems,
  extractProviderName,
  isBoilerplate,
  summarizeClinicalText,
  visitsFromLineItems,
  VISIT_KIND_LABELS,
  type ClinicalDateKind,
} from './medical-text-hygiene'

export interface MedicalChronologyEvent {
  id: string
  date: string | null
  label: string
  source: 'incident' | 'treatment' | 'evidence' | 'medical_record'
  details?: string
  provider?: string
  amount?: number
  sourceFileId?: string
  sourceFileName?: string
  extractionConfidence?: 'documented' | 'estimated' | 'needs_review'
  /** What the record labels this date as (service, admission, imaging, ...), when read from a record. */
  dateKind?: ClinicalDateKind | null
  /** Page of the source record the date was read from. */
  sourcePage?: number | null
  /** The record's own words for this entry. */
  sourceQuote?: string | null
  /** Why the date needs an attorney's review, when it does. */
  dateReviewReason?: string
  /** Intake treatment type slug (e.g. surgery_status) for client-side i18n. */
  type?: string
  /** Intake status slug/text for client-side i18n when present. */
  status?: string
}

export interface MedicalChronologySummary {
  providers: string[]
  visitCount: number
  diagnoses: { code: string; label: string }[]
  icd10Codes: string[]
  procedures: { code: string; label: string }[]
  cptCodes: string[]
  medications: string[]
  imaging: string[]
  surgeries: string[]
  billedTotal: number
  /** Where `billedTotal` came from: uploaded bills, chronology amounts, or the client's intake answer. */
  billedSource?: 'bills' | 'timeline' | 'intake' | null
  /** Bills left out of `billedTotal` because they name someone other than the client. */
  heldBackBills?: Array<{ fileId: string; fileName: string; documentName: string; amount: number }>
  treatmentGaps: { startDate: string; endDate: string; gapDays: number }[]
  firstTreatmentDate: string | null
  lastTreatmentDate: string | null
  eventCount: number
  timeline: MedicalChronologyEvent[]
}

export interface ReadinessFactor {
  key: string
  label: string
  points: number
  max: number
  /**
   * Whether the points came from an uploaded document or from what the claimant
   * told us. A file can score respectably on self-reported answers alone, so
   * the reader needs to know which they are looking at.
   */
  basis: 'documented' | 'self_reported' | 'missing'
  /** Short guidance shown when the factor isn't fully earned. */
  hint?: string
}

/**
 * Partial credit for a factor the claimant has described but not yet proven.
 *
 * Answering the intake is real work and real information — the valuation runs
 * on those figures — so a completed intake should not read as an empty file.
 * It is deliberately well short of the documented value, because a carrier
 * pays on records rather than on an account of them.
 */
const SELF_REPORTED_RECORDS = 10
const SELF_REPORTED_BILLS = 8
const SELF_REPORTED_LIABILITY = 10
const SELF_REPORTED_TREATMENT = 8

/**
 * Ceiling on readiness while nothing has been uploaded. Set below the
 * review-ready band so a file carried entirely by self-reported answers can
 * never present as ready for attorney work, however complete those answers are.
 * Mirrored in `app/src/lib/heuristics.ts` for the pre-fetch fallback.
 */
export const UNDOCUMENTED_READINESS_CEILING = 55

export interface CasePreparationResult {
  missingDocs: { key: string; label: string; priority: 'high' | 'medium' | 'low' }[]
  treatmentGaps: { startDate: string; endDate: string; gapDays: number }[]
  strengths: string[]
  weaknesses: string[]
  readinessScore: number // 0-100
  /** Per-factor contribution to readinessScore, for surfacing "what's holding it down". */
  readinessFactors: ReadinessFactor[]
  timeline: CaseTimelineEstimate
}

export interface CaseTimelineEstimate {
  minMonths: number
  maxMonths: number
}

export interface SettlementBenchmark {
  claimType: string
  venueState: string
  injurySeverity: number | null
  p25: number
  p50: number
  p75: number
  p90: number
  count: number
  yourCaseContext?: { medCharges?: number; predictedRange?: [number, number] }
}

export type PlaintiffMedicalReviewStatus = 'pending' | 'confirmed' | 'skipped'

export interface PlaintiffMedicalReviewEdit {
  eventId: string
  correctedDate?: string
  correctedProvider?: string
  correctedLabel?: string
  correctedDetails?: string
  hideEvent?: boolean
  plaintiffNote?: string
}

export interface PlaintiffMedicalReviewSummary {
  status: PlaintiffMedicalReviewStatus
  confirmedAt?: string
  skippedAt?: string
  skipReason?: string
  edits: PlaintiffMedicalReviewEdit[]
}

export interface PlaintiffMedicalReviewMissingItem {
  key: string
  label: string
  priority: 'high' | 'medium' | 'low'
  guidance: string
}

export interface PlaintiffMedicalReviewEvent extends MedicalChronologyEvent {
  confidence: 'documented' | 'estimated' | 'needs_review'
  uncertaintyNote?: string
  plaintiffNote?: string
}

export interface PlaintiffMedicalReviewPayload {
  chronology: PlaintiffMedicalReviewEvent[]
  missingItems: {
    important: PlaintiffMedicalReviewMissingItem[]
    helpful: PlaintiffMedicalReviewMissingItem[]
  }
  review: PlaintiffMedicalReviewSummary
}

type ExtractedMedicalData = {
  dates?: string[] | string | null
  timeline?: string | null
  entities?: string | null
  totalAmount?: number | null
  confidence?: number | null
}

type StructuredMedicalTimelineEvent = {
  date?: string | null
  provider?: string
  visitType?: string
  details?: string
  amount?: number
  confidence?: 'documented' | 'estimated' | 'needs_review'
  /** For a bill row: the row as printed and its page. */
  quote?: string
  page?: number | null
}

/**
 * The file's timeline, re-read from its OCR text with the boilerplate rules
 * when the text is on hand. Files processed before those rules stored banner
 * text as providers and summaries; re-deriving here cleans them without a
 * reprocessing run.
 */
function cleanedFileTimeline(
  ocrText: string | null | undefined,
  stored: StructuredMedicalTimelineEvent[],
): StructuredMedicalTimelineEvent[] {
  if (!ocrText) return stored
  const visits = visitsFromLineItems(extractLineItems(ocrText))
  if (visits.length) {
    const dated = classifyDates(ocrText)
    return visits.map((v) => ({
      date: v.date,
      provider: v.provider || undefined,
      visitType: VISIT_KIND_LABELS[v.kind],
      details: v.codes.length ? `CPT ${v.codes.join(', ')}` : undefined,
      amount: v.amount,
      confidence: 'documented' as const,
      quote: v.quotes.join(' | ').slice(0, 400),
      page: (dated.find((d) => d.iso === v.date && d.kind === 'unlabeled') ?? dated.find((d) => d.iso === v.date))?.page ?? null,
    }))
  }
  const care = new Set(careDates(ocrText))
  const provider = extractProviderName(ocrText)
  const summary = summarizeClinicalText(ocrText) || undefined
  return stored
    .filter((e) => !e.date || care.has(String(e.date).slice(0, 10)))
    .map((e) => ({
      ...e,
      provider: cleanProviderName(e.provider) || provider,
      details: e.details && isBoilerplate(e.details) ? summary : e.details,
    }))
}

function cleanSummaryText(aiSummary: string | null | undefined, ocrText: string | null | undefined): string | undefined {
  if (!aiSummary) return undefined
  if (!isBoilerplate(aiSummary)) return aiSummary
  return summarizeClinicalText(ocrText || aiSummary) || undefined
}

function parseExtractedMedicalData(input: unknown): ExtractedMedicalData {
  return (input ?? {}) as ExtractedMedicalData
}

function toStringArray(value: string[] | string | null | undefined): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === 'string' && item.length > 0)
  if (typeof value !== 'string' || !value.trim()) return []
  try {
    const parsed = JSON.parse(value) as unknown
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string' && item.length > 0) : []
  } catch {
    return []
  }
}

function parseStructuredTimeline(value: string | null | undefined): StructuredMedicalTimelineEvent[] {
  if (!value) return []
  try {
    const parsed = JSON.parse(value) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed
      .map((item) => item as StructuredMedicalTimelineEvent)
      .filter((item) => item && typeof item === 'object')
  } catch {
    return []
  }
}

function sortChronologyEvents(a: MedicalChronologyEvent, b: MedicalChronologyEvent) {
  if (!a.date) return 1
  if (!b.date) return -1
  const aTime = Date.parse(a.date)
  const bTime = Date.parse(b.date)
  if (Number.isNaN(aTime) && Number.isNaN(bTime)) return a.date.localeCompare(b.date)
  if (Number.isNaN(aTime)) return 1
  if (Number.isNaN(bTime)) return -1
  return aTime - bTime
}

function hasText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isNonTreatmentFinancialSummary(file: { originalName?: string | null; aiSummary?: string | null }) {
  const text = `${file.originalName || ''} ${file.aiSummary || ''}`.toLowerCase()
  return (
    text.includes('lost wage') ||
    text.includes('wage loss') ||
    text.includes('damages summary') ||
    text.includes('economic damages')
  )
}

function parseFactsJson(value: string | null | undefined): Record<string, any> {
  if (!value) return {}
  try {
    return JSON.parse(value) as Record<string, any>
  } catch {
    return {}
  }
}

function normalizeStoredMedicalReview(input: unknown): PlaintiffMedicalReviewSummary {
  const raw = (input || {}) as Record<string, any>
  const edits = Array.isArray(raw.edits)
    ? raw.edits
        .map((item) => item as PlaintiffMedicalReviewEdit)
        .filter((item) => typeof item?.eventId === 'string' && item.eventId.trim().length > 0)
    : []

  return {
    status:
      raw.status === 'confirmed' || raw.status === 'skipped' || raw.status === 'pending'
        ? raw.status
        : 'pending',
    confirmedAt: typeof raw.confirmedAt === 'string' ? raw.confirmedAt : undefined,
    skippedAt: typeof raw.skippedAt === 'string' ? raw.skippedAt : undefined,
    skipReason: typeof raw.skipReason === 'string' ? raw.skipReason : undefined,
    edits,
  }
}

function buildMissingItemGuidance(
  item: CasePreparationResult['missingDocs'][number],
): PlaintiffMedicalReviewMissingItem {
  const guidanceByKey: Record<string, string> = {
    medical_records: 'These records help show what care you received and how your injuries were treated over time.',
    bills: 'Bills or receipts help show the financial impact of your treatment and fill in the medical story.',
    police_report: 'This report can help confirm what happened and make early attorney review easier.',
    photos: 'Photos can make the injury and damage story easier to understand at a glance.',
    hipaa: 'This authorization makes it easier for attorneys to request records directly if anything is still missing.',
  }

  return {
    key: item.key,
    label: item.label,
    priority: item.priority,
    guidance:
      guidanceByKey[item.key] || 'This would help complete your medical story and reduce follow-up questions later.',
  }
}

function buildTreatmentGapGuidance(gap: CasePreparationResult['treatmentGaps'][number]): PlaintiffMedicalReviewMissingItem {
  return {
    key: `treatment_gap_${gap.startDate}_${gap.endDate}`,
    label: `Treatment gap between ${gap.startDate} and ${gap.endDate}`,
    priority: gap.gapDays >= 45 ? 'high' : 'medium',
    guidance:
      gap.gapDays >= 45
        ? 'We noticed a likely gap in treatment here. If there was follow-up care, records from that period would help.'
        : 'If you had additional treatment during this period, adding it would make your medical story more complete.',
  }
}

function applyMedicalReviewEdits(
  chronology: MedicalChronologyEvent[],
  review: PlaintiffMedicalReviewSummary,
): PlaintiffMedicalReviewEvent[] {
  const editMap = new Map(review.edits.map((edit) => [edit.eventId, edit]))

  const reviewedChronology: PlaintiffMedicalReviewEvent[] = chronology
    .filter((event) => !editMap.get(event.id)?.hideEvent)
    .map((event) => {
      const edit = editMap.get(event.id)
      const baseConfidence: PlaintiffMedicalReviewEvent['confidence'] =
        event.source === 'medical_record' || event.source === 'treatment' ? 'documented' : 'estimated'
      const uncertaintyNote =
        event.extractionConfidence === 'needs_review'
          ? 'We found this from a document, but the details need your review.'
          : event.source === 'evidence'
          ? 'Date estimated from the upload because no treatment date was extracted yet.'
          : event.source === 'incident' && !event.date
            ? 'This event still needs a date estimate.'
            : undefined
      const confidence = event.extractionConfidence || baseConfidence

      return {
        ...event,
        date: edit?.correctedDate || event.date,
        provider: edit?.correctedProvider || event.provider,
        label: edit?.correctedLabel || event.label,
        details: edit?.correctedDetails || event.details,
        confidence,
        uncertaintyNote,
        plaintiffNote: edit?.plaintiffNote,
      }
    })

  const addedEvents: PlaintiffMedicalReviewEvent[] = review.edits
    .filter((edit) => edit.eventId.startsWith('added-') && !edit.hideEvent)
    .map((edit) => ({
      id: edit.eventId,
      date: edit.correctedDate || null,
      label: edit.correctedLabel || 'Additional treatment visit',
      source: 'treatment',
      details: edit.correctedDetails,
      provider: edit.correctedProvider,
      confidence: 'documented',
      plaintiffNote: edit.plaintiffNote,
    }))

  return [...reviewedChronology, ...addedEvents]
}

export async function buildMedicalChronology(assessmentId: string): Promise<MedicalChronologyEvent[]> {
  const assessment = await prisma.assessment.findUnique({
    where: { id: assessmentId },
    select: {
      facts: true,
      evidenceFiles: {
        select: {
          id: true,
          category: true,
          originalName: true,
          createdAt: true,
          aiSummary: true,
          ocrText: true,
          extractedData: {
            take: 1,
            select: {
              dates: true,
              timeline: true,
              entities: true,
              totalAmount: true,
              confidence: true,
            },
          },
        },
      },
    },
  })

  if (!assessment) return []

  const events: MedicalChronologyEvent[] = []
  const facts = JSON.parse(assessment.facts) as Record<string, any>
  const incidentDateRaw = facts?.incident?.date
  const incidentDate =
    incidentDateRaw && !Number.isNaN(new Date(String(incidentDateRaw)).getTime())
      ? new Date(String(incidentDateRaw))
      : null

  const chronologyDateOrNull = (value: string | null | undefined): string | null => {
    if (!value) return null
    const d = new Date(value)
    if (Number.isNaN(d.getTime())) return null
    // Drop DOB / prior-history noise that OCR often pulls into the timeline.
    if (!isPlausibleTreatmentDate(d, incidentDate)) return null
    return value
  }

  // 1. Incident timeline from facts
  const incidentTimeline = facts?.incident?.timeline as Array<{ label: string; order: number; approxDate?: string }> | undefined
  if (Array.isArray(incidentTimeline)) {
    incidentTimeline
      .filter((t) => t?.label?.trim())
      .forEach((t, i) => {
        events.push({
          id: `incident-${i}`,
          date: t.approxDate || facts?.incident?.date || null,
          label: t.label,
          source: 'incident',
          details: undefined
        })
      })
  }

  const evidenceFiles = assessment.evidenceFiles || []
  const hasExtractedMedicalEvidence = evidenceFiles.some((file) => {
    if (file.category !== 'medical_records' && file.category !== 'bills') return false
    if (isNonTreatmentFinancialSummary(file)) return false
    const extracted = parseExtractedMedicalData(file.extractedData?.[0])
    return parseStructuredTimeline(extracted.timeline).length > 0 || toStringArray(extracted.dates).length > 0
  })

  // 2. Treatment from facts
  const treatment = facts?.treatment as Array<{
    provider?: string
    type?: string
    date?: string
    notes?: string
    treatment?: string
    status?: string
    imaging?: string
    procedure?: string
    recommendation?: string
    finding?: string
    sourceFileId?: string | null
    sourceDocument?: string | null
    dateKind?: ClinicalDateKind | null
    sourcePage?: number | null
    sourceQuote?: string | null
    dateNeedsReview?: boolean
    dateReviewReason?: string
  }> | undefined
  if (Array.isArray(treatment)) {
    treatment.forEach((t, i) => {
      const provider = hasText(t.provider) ? t.provider.trim() : undefined
      const status = hasText(t.status) ? t.status.trim() : undefined
      const notes = hasText(t.notes)
        ? t.notes.trim()
        : hasText(t.treatment)
          ? t.treatment.trim()
          : hasText(t.imaging)
            ? t.imaging.trim()
            : hasText(t.procedure)
              ? t.procedure.trim()
              : hasText(t.recommendation)
                ? t.recommendation.trim()
                : hasText(t.finding)
                  ? t.finding.trim()
                  : undefined
      // Prefer free-text notes, but fall back to structured status so intake
      // surgery_status rows (status-only) still appear in the plaintiff summary.
      const details = notes || status
      const hasMeaningfulTreatmentDetail = hasText(t.date) || Boolean(provider) || Boolean(details)
      if (!hasMeaningfulTreatmentDetail) return
      if (hasExtractedMedicalEvidence && provider?.toLowerCase() === 'from uploaded records') return

      const label = t.type || 'Treatment'
      events.push({
        id: `treatment-${i}`,
        date: chronologyDateOrNull(t.date || null),
        label,
        source: 'treatment',
        details,
        provider,
        ...(t.sourceFileId ? { sourceFileId: t.sourceFileId, sourceFileName: t.sourceDocument || undefined } : {}),
        ...(t.dateKind !== undefined ? { dateKind: t.dateKind, sourcePage: t.sourcePage ?? null, sourceQuote: t.sourceQuote ?? null } : {}),
        ...(t.dateNeedsReview ? { extractionConfidence: 'needs_review' as const, dateReviewReason: t.dateReviewReason } : {}),
        // Pass through so the plaintiff UI can localize type/status instead of
        // showing raw slugs like "surgery_status".
        ...(t.type ? { type: t.type } : {}),
        ...(status ? { status } : {}),
      })
    })
  }

  // 3. Evidence files - medical records with extracted data
  for (const file of evidenceFiles) {
    if (file.category !== 'medical_records' && file.category !== 'bills') continue
    if (isNonTreatmentFinancialSummary(file)) continue

    const extracted = parseExtractedMedicalData(file.extractedData?.[0])
    const structuredTimeline = cleanedFileTimeline(file.ocrText, parseStructuredTimeline(extracted.timeline))
    const careDateSet = file.ocrText ? new Set(careDates(file.ocrText)) : null
    const dates = toStringArray(extracted.dates).filter((d) => {
      if (!careDateSet) return true
      const parsed = new Date(d)
      return !Number.isNaN(parsed.getTime()) && careDateSet.has(parsed.toISOString().slice(0, 10))
    })
    const amount = typeof extracted?.totalAmount === 'number' ? extracted.totalAmount : undefined
    const fileSummary = cleanSummaryText(file.aiSummary, file.ocrText)
    const eventsBefore = events.length
    // Where each date of care sits in the record: its kind, page and the entry's own words.
    const careIndex = file.ocrText ? careDateIndex(file.ocrText) : null
    const multiVisit = (careIndex?.size ?? 0) > 1
    const provenanceFor = (date: string | null | undefined) => {
      const iso = date && !Number.isNaN(new Date(date).getTime()) ? new Date(date).toISOString().slice(0, 10) : null
      const hit = iso ? careIndex?.get(iso) : undefined
      return hit
        ? { dateKind: hit.kind, sourcePage: hit.page, sourceQuote: hit.quote, entryLabel: multiVisit ? careEventLabel(hit) : null, entryDetails: multiVisit ? hit.quote : null }
        : { dateKind: null, sourcePage: null, sourceQuote: null, entryLabel: null, entryDetails: null }
    }

    if (structuredTimeline.length > 0) {
      const repeatsDocumentAmount =
        typeof amount === 'number' &&
        structuredTimeline.length > 1 &&
        structuredTimeline.every((event) => event.amount === amount)
      structuredTimeline.forEach((event, i) => {
        const label = event.visitType || file.originalName || 'Medical record'
        const eventAmount = repeatsDocumentAmount
          ? i === 0 ? amount : undefined
          : typeof event.amount === 'number'
            ? event.amount
            : i === 0 ? amount : undefined
        const eventDate = chronologyDateOrNull(event.date || null)
        // Skip OCR rows whose only date was a DOB / pre-incident history stamp.
        if (event.date && !eventDate) return
        const { entryLabel, entryDetails, ...provenance } = provenanceFor(eventDate)
        if (!provenance.sourceQuote && event.quote) {
          Object.assign(provenance, { dateKind: 'service', sourcePage: event.page ?? null, sourceQuote: event.quote })
        }
        events.push({
          id: `evidence-${file.id}-timeline-${i}`,
          date: eventDate,
          label: entryLabel || label,
          source: 'medical_record',
          details: entryDetails || event.details || fileSummary,
          provider: event.provider,
          amount: eventAmount,
          sourceFileId: file.id,
          sourceFileName: file.originalName || undefined,
          extractionConfidence: event.confidence || (extracted.confidence && extracted.confidence >= 0.7 ? 'documented' : 'needs_review'),
          ...provenance,
        })
      })
    } else if (Array.isArray(dates) && dates.length > 0) {
      dates.forEach((d, i) => {
        const eventDate = typeof d === 'string' ? chronologyDateOrNull(d) : null
        if (typeof d === 'string' && !eventDate) return
        const { entryLabel, entryDetails, ...provenance } = provenanceFor(eventDate)
        events.push({
          id: `evidence-${file.id}-${i}`,
          date: eventDate,
          label: entryLabel || file.originalName || 'Medical record',
          source: 'medical_record',
          details: entryDetails || fileSummary,
          amount: i === 0 ? amount ?? undefined : undefined,
          sourceFileId: file.id,
          sourceFileName: file.originalName || undefined,
          extractionConfidence: 'documented',
          ...provenance,
        })
      })
    }
    // A record with no date of care still belongs on the chronology, undated, for review.
    if (events.length === eventsBefore && file.createdAt) {
      events.push({
        id: `evidence-${file.id}`,
        date: null,
        label: file.originalName || 'Medical record',
        source: 'evidence',
        details: fileSummary,
        amount: undefined,
        sourceFileId: file.id,
        sourceFileName: file.originalName || undefined,
        extractionConfidence: 'estimated',
      })
    }
  }

  // Sort by date
  events.sort(sortChronologyEvents)

  return events
}

type EntitiesBlob = { provider?: string; visitType?: string; medications?: unknown }

function parseEntities(value: string | null | undefined): EntitiesBlob {
  if (!value) return {}
  try {
    const parsed = JSON.parse(value) as unknown
    return parsed && typeof parsed === 'object' ? (parsed as EntitiesBlob) : {}
  } catch {
    return {}
  }
}

/**
 * Consolidated, attorney-ready medical chronology summary. Aggregates the raw
 * extracted data (from uploaded records/bills) and intake facts into the discrete
 * categories an attorney needs at a glance: providers, visits, diagnoses (ICD-10),
 * procedures (CPT), medications, imaging, surgeries, bills, and treatment gaps —
 * plus the ordered timeline. Every value is derived deterministically from stored
 * extractions so it is explainable and stable.
 */
export async function buildMedicalChronologySummary(
  assessmentId: string,
): Promise<MedicalChronologySummary> {
  const [assessment, timeline, preparation] = await Promise.all([
    prisma.assessment.findUnique({
      where: { id: assessmentId },
      select: {
        facts: true,
        evidenceFiles: {
          select: {
            id: true,
            category: true,
            originalName: true,
            aiSummary: true,
            identityCheck: true,
            extractedData: {
              take: 1,
              select: {
                icdCodes: true,
                cptCodes: true,
                entities: true,
                totalAmount: true,
              },
            },
          },
        },
      },
    }),
    buildMedicalChronology(assessmentId),
    computeCasePreparation(assessmentId),
  ])

  const empty: MedicalChronologySummary = {
    providers: [],
    visitCount: 0,
    diagnoses: [],
    icd10Codes: [],
    procedures: [],
    cptCodes: [],
    medications: [],
    imaging: [],
    surgeries: [],
    billedTotal: 0,
    treatmentGaps: [],
    firstTreatmentDate: null,
    lastTreatmentDate: null,
    eventCount: 0,
    timeline: [],
  }
  if (!assessment) return empty

  const facts = parseFactsJson(assessment.facts)
  const evidenceFiles = assessment.evidenceFiles || []

  const icdSet = new Set<string>()
  const cptSet = new Set<string>()
  const medications = new Set<string>()
  const imaging = new Set<string>()
  const providers = new Set<string>()
  let billedTotal = 0
  const heldBackBills: NonNullable<MedicalChronologySummary['heldBackBills']> = []

  for (const file of evidenceFiles) {
    const ex = file.extractedData?.[0]
    toStringArray(ex?.icdCodes as any).forEach((c) => icdSet.add(c.trim().toUpperCase()))
    toStringArray(ex?.cptCodes as any).forEach((c) => cptSet.add(c.trim()))
    const entities = parseEntities(ex?.entities as any)
    if (Array.isArray(entities.medications)) {
      entities.medications
        .filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
        .forEach((m) => medications.add(m.trim()))
    }
    const entityProvider = cleanProviderName(entities.provider)
    if (entityProvider) providers.add(entityProvider)
    // Imaging documents surfaced by their inferred visit type or filename.
    const label = `${entities.visitType || ''} ${file.originalName || ''}`.toLowerCase()
    if (/imaging|mri|ct scan|x-ray|xray|radiolog|ultrasound/.test(label)) {
      imaging.add(file.originalName || entities.visitType || 'Imaging study')
    }
    if (file.category === 'bills' && typeof ex?.totalAmount === 'number') {
      const check = parseIdentityCheck(file.identityCheck)
      if (isHardIdentityMismatch(file.category, check)) {
        if (ex.totalAmount > 0) {
          heldBackBills.push({ fileId: file.id, fileName: file.originalName || 'Bill', documentName: check?.documentName || '', amount: Math.round(ex.totalAmount) })
        }
      } else {
        billedTotal += ex.totalAmount
      }
    }
  }

  // Providers from the timeline and intake facts.
  timeline.forEach((event) => {
    const eventProvider = cleanProviderName(event.provider)
    if (eventProvider) providers.add(eventProvider)
    if (/imaging|mri|ct|x-ray|xray|radiolog|ultrasound/i.test(event.label || '')) {
      imaging.add(event.label)
    }
  })
  const factTreatment = facts?.treatment as Array<{ provider?: string }> | undefined
  if (Array.isArray(factTreatment)) {
    factTreatment.forEach((t) => {
      if (hasText(t.provider) && t.provider.toLowerCase() !== 'from uploaded records') {
        providers.add(t.provider.trim())
      }
    })
  }

  // Classify codes into human-readable diagnoses / procedures and derive
  // surgeries + imaging signals from CPT categories.
  const analysis = analyzeClinicalCodes([...icdSet], [...cptSet])
  const diagnoses = analysis.signals
    .filter((s) => s.system === 'ICD10')
    .map((s) => ({ code: s.code, label: s.label }))
  const procedures = analysis.signals
    .filter((s) => s.system === 'CPT')
    .map((s) => ({ code: s.code, label: s.label }))
  const surgeries = new Set<string>()
  analysis.signals
    .filter((s) => s.category === 'surgery' || s.category === 'spinal_surgery')
    .forEach((s) => surgeries.add(`${s.label} [${s.code}]`))
  analysis.signals
    .filter((s) => s.category === 'advanced_imaging')
    .forEach((s) => imaging.add(`${s.label} [${s.code}]`))

  // Narrative-mentioned surgery (e.g. facts describe a procedure without a code).
  const narrative = `${facts?.incident?.narrative || ''} ${facts?.injuries ? JSON.stringify(facts.injuries) : ''}`.toLowerCase()
  if (/surg|arthroscop|fusion|laminectomy|discectomy|orif\b|operat/.test(narrative)) {
    if (surgeries.size === 0) surgeries.add('Surgery indicated in intake narrative')
  }

  // Bills fallback: sum timeline event amounts when no bill totals were extracted.
  let billedSource: MedicalChronologySummary['billedSource'] = billedTotal > 0 ? 'bills' : null
  if (billedTotal === 0) {
    billedTotal = timeline.reduce((sum, e) => sum + (typeof e.amount === 'number' ? e.amount : 0), 0)
    if (billedTotal > 0) billedSource = 'timeline'
  }
  const factMedCharges = Number(facts?.damages?.med_charges) || 0
  if (billedTotal === 0 && factMedCharges > 0) {
    billedTotal = factMedCharges
    billedSource = 'intake'
  }

  const treatmentDates = timeline
    .filter((e) => (e.source === 'treatment' || e.source === 'medical_record') && e.date)
    .map((e) => e.date as string)
    .sort()

  const visitCount = timeline.filter(
    (e) => e.source === 'treatment' || e.source === 'medical_record',
  ).length

  return {
    providers: [...providers],
    visitCount,
    diagnoses,
    icd10Codes: [...icdSet],
    procedures,
    cptCodes: [...cptSet],
    medications: [...medications],
    imaging: [...imaging],
    surgeries: [...surgeries],
    billedTotal: Math.round(billedTotal),
    billedSource,
    heldBackBills,
    treatmentGaps: preparation.treatmentGaps,
    firstTreatmentDate: treatmentDates[0] || null,
    lastTreatmentDate: treatmentDates[treatmentDates.length - 1] || null,
    eventCount: timeline.length,
    timeline,
  }
}

/**
 * Evidence categories fold into buckets before the readiness score reads them.
 *
 * The same document arrives under different `category` values depending on the
 * path it took: the inline claimant uploader, an attorney upload, and
 * document-request fulfillment all name things differently. Photos in
 * particular are stored as `injury_photos` when they come from a document
 * request, so a case that had them still scored as missing them — losing both
 * the checklist points and the "Injury/damage photos" line never clearing.
 *
 * Only the buckets the score reads are folded here. The fuller list the
 * evidence filter uses lives in the workspace page's EVIDENCE_CATEGORY_ALIASES.
 */
const EVIDENCE_CATEGORY_ALIASES: Record<string, string> = {
  medical: 'medical_records',
  medical_record: 'medical_records',
  records: 'medical_records',
  prior_records: 'medical_records',
  medical_bills: 'bills',
  medical_bill: 'bills',
  bill: 'bills',
  invoice: 'bills',
  police: 'police_report',
  incident_report: 'police_report',
  injury: 'photos',
  injuries: 'photos',
  injury_photos: 'photos',
  photo: 'photos',
  damage_photos: 'photos',
  property_damage: 'photos',
  product_photos: 'photos',
}

function normalizeEvidenceCategory(value: string | null | undefined): string {
  const key = String(value || '').trim().toLowerCase().replace(/[\s-]+/g, '_')
  return EVIDENCE_CATEGORY_ALIASES[key] || key
}

/** Everything the readiness score is derived from. See scoreCasePreparation. */
export interface CasePreparationInput {
  /** The raw `Assessment.facts` JSON string, or the parsed object. */
  facts: string | Record<string, any> | null
  claimType?: string | null
  /** `EvidenceFile.category` for every file on the case. */
  evidenceCategories: Array<string | null | undefined>
  /** `Prediction.viability`, from the most recent prediction. */
  viability?: unknown
  /**
   * Whether the case has been scored at all, which is a different question from
   * whether that scoring produced a viability value.
   *
   * Strengths and weaknesses are only reported for a scored case, and the test
   * for that used to be "a prediction row exists". A prediction can exist with
   * no viability on it, so inferring one from the other empties both lists for
   * every such case. Left optional: a caller that has only the viability still
   * gets the old inference.
   */
  hasPrediction?: boolean
  /** `Prediction.explain`, for the severity level behind the timeline estimate. */
  explain?: unknown
}

/** The columns scoreCasePreparation needs, for a caller batching its own read. */
export const CASE_PREPARATION_SELECT = {
  facts: true,
  claimType: true,
  evidenceFiles: { select: { category: true } },
  predictions: {
    orderBy: { createdAt: 'desc' as const },
    take: 1,
    select: { id: true, viability: true, explain: true },
  },
} as const

const EMPTY_PREPARATION: CasePreparationResult = {
  missingDocs: [],
  treatmentGaps: [],
  strengths: [],
  weaknesses: [],
  readinessScore: 0,
  readinessFactors: [],
  timeline: { minMonths: 8, maxMonths: 16 },
}

export async function computeCasePreparation(assessmentId: string): Promise<CasePreparationResult> {
  const assessment = await prisma.assessment.findUnique({
    where: { id: assessmentId },
    select: CASE_PREPARATION_SELECT,
  })

  if (!assessment) return { ...EMPTY_PREPARATION }

  return scoreCasePreparation({
    facts: assessment.facts,
    claimType: assessment.claimType,
    evidenceCategories: (assessment.evidenceFiles || []).map((f) => f.category),
    viability: assessment.predictions?.[0]?.viability,
    hasPrediction: (assessment.predictions?.length ?? 0) > 0,
    explain: assessment.predictions?.[0]?.explain,
  })
}

/**
 * The readiness score, with no database access.
 *
 * Split out of computeCasePreparation so a caller working over a whole caseload
 * can batch one read and score every case from it. The attorney work queue used
 * to run a point ladder of its own here — a sixth one — so the percentage in
 * the case list disagreed with the one the claimant was looking at.
 */
export function scoreCasePreparation(input: CasePreparationInput): CasePreparationResult {
  const facts = (
    typeof input.facts === 'string' ? parseFactsJson(input.facts) : input.facts || {}
  ) as Record<string, any>
  const missingDocs: CasePreparationResult['missingDocs'] = []
  const treatmentGaps: CasePreparationResult['treatmentGaps'] = []
  const strengths: string[] = []
  const weaknesses: string[] = []

  // Evidence categories we expect, folded onto their canonical bucket.
  const evidenceCategories = new Set(input.evidenceCategories.map(normalizeEvidenceCategory))
  const claimKey = String(input.claimType || '').toLowerCase().replace(/[\s-]+/g, '_')
  const isProduct = claimKey === 'product' || claimKey === 'product_liability'
  const evidenceCount = input.evidenceCategories.length

  // Missing docs checklist — claim-type aware (no police report on product cases).
  if (!evidenceCategories.has('medical_records')) {
    missingDocs.push({ key: 'medical_records', label: 'Medical records', priority: 'high' })
  }
  if (!evidenceCategories.has('bills') && !evidenceCategories.has('medical_bills')) {
    missingDocs.push({ key: 'bills', label: 'Medical bills', priority: 'high' })
  }
  if (
    !evidenceCategories.has('police_report') &&
    ['auto', 'auto_accident', 'slip_and_fall', 'premises', 'dog_bite'].includes(claimKey)
  ) {
    missingDocs.push({ key: 'police_report', label: 'Police/incident report', priority: 'high' })
  }
  if (isProduct) {
    const preserved =
      facts?.product?.preserved === true ||
      facts?.product?.stillHaveProduct === true ||
      String(facts?.product?.preservationStatus || '').toLowerCase() === 'preserved'
    if (!preserved && !evidenceCategories.has('product') && !evidenceCategories.has('product_evidence')) {
      missingDocs.push({ key: 'product_preservation', label: 'Product preservation confirmation', priority: 'high' })
    }
  }
  if (!evidenceCategories.has('photos')) {
    missingDocs.push({
      key: 'photos',
      label: isProduct ? 'Product / injury photos' : 'Injury/damage photos',
      priority: 'medium',
    })
  }
  // A case the attorney brought with them already has a signed authorization —
  // the firm's own, from an engagement that predates us. Our HIPAA consent
  // exists so that *we* may disclose medical detail to attorneys the claimant
  // has never met, and that cannot happen here: these cases are routing-locked
  // from birth and are never offered to anyone. Demanding it put a permanent
  // high-priority defect on every imported case, and withheld ten readiness
  // points that no action could ever earn back.
  const hasHipaa = facts?.consents?.hipaa === true || isAttorneyOwnedCase(facts)
  if (!hasHipaa) {
    missingDocs.push({ key: 'hipaa', label: 'HIPAA authorization', priority: 'high' })
  }

  // Treatment gaps — single source: deriveTreatmentPosture (same days as Defense Risks / Coach).
  const treatmentPosture = deriveTreatmentPosture({ facts })
  const treatment = facts?.treatment as Array<{ date?: string }> | undefined
  if (Array.isArray(treatment) && treatment.length >= 2) {
    const sortedDates = treatment
      .map((t) => t.date)
      .filter((date): date is string => Boolean(date))
      .sort()
    for (let i = 1; i < sortedDates.length; i++) {
      const prev = new Date(sortedDates[i - 1])
      const curr = new Date(sortedDates[i])
      const gapDays = Math.floor((curr.getTime() - prev.getTime()) / 86400000)
      if (gapDays >= OPEN_TREATMENT_GAP_DAYS) {
        treatmentGaps.push({
          startDate: sortedDates[i - 1],
          endDate: sortedDates[i],
          gapDays,
        })
      }
    }
  }
  // Days-since-last also surfaces when posture is gap and we have a last date.
  if (
    treatmentGaps.length === 0 &&
    treatmentPosture.posture === 'gap' &&
    treatmentPosture.daysSinceLastTreatment != null &&
    treatmentPosture.entryCount >= 2
  ) {
    const last = Array.isArray(treatment)
      ? treatment.map((t) => t.date).filter((d): d is string => Boolean(d)).sort().slice(-1)[0]
      : null
    if (last) {
      treatmentGaps.push({
        startDate: last,
        endDate: new Date().toISOString().slice(0, 10),
        gapDays: treatmentPosture.daysSinceLastTreatment,
      })
    }
  }

  // Strengths/weaknesses — liability wording must agree with prediction/underwriting,
  // not a missing facts.liability.confidence field that contradicts "Very Strong".
  const isScored = input.hasPrediction ?? input.viability != null
  const viability = (() => {
    const raw = input.viability
    if (!raw) return {} as Record<string, number>
    try {
      return (typeof raw === 'string' ? JSON.parse(raw) : raw) as Record<string, number>
    } catch {
      return {} as Record<string, number>
    }
  })()
  const liabilityConfidence01 = (() => {
    const explicit = facts?.liability?.confidence
    if (typeof explicit === 'number' && explicit > 0) return Math.min(1, explicit / 10)
    if (typeof viability?.liability === 'number' && viability.liability > 0) return Math.min(1, viability.liability)
    return null
  })()

  if (isScored) {
    if (liabilityConfidence01 != null && liabilityConfidence01 >= 0.7) {
      strengths.push('Strong liability evidence')
    }
    if (facts?.damages?.med_charges && facts.damages.med_charges > 0) {
      strengths.push('Documented medical expenses')
    }
    if (Array.isArray(facts?.injuries) && facts.injuries.length > 0) {
      strengths.push('Injuries documented')
    }
    if (missingDocs.length > 0) {
      weaknesses.push(`${missingDocs.length} missing document(s)`)
    }
    if (treatmentGaps.length > 0) {
      weaknesses.push(`${treatmentGaps.length} treatment gap(s) - may weaken causation`)
    }
    // Only call liability "low" when we have an affirmative weak signal — never when
    // confidence was simply omitted while the model scores liability as strong.
    if (liabilityConfidence01 != null && liabilityConfidence01 < 0.45) {
      weaknesses.push('Liability confidence is low')
    } else if (liabilityConfidence01 == null && evidenceCount === 0) {
      weaknesses.push('Liability still needs corroborating evidence on file')
    }
  }

  // Readiness score — evidence-driven. An empty file must score low; the old
  // unconditional base of 40 + neutral liability made zero-doc files look ~54–67% ready.
  const largestGapDays = Math.max(
    treatmentGaps.reduce((max, gap) => Math.max(max, gap.gapDays), 0),
    treatmentPosture.largestGapDays || 0,
    treatmentPosture.daysSinceLastTreatment || 0,
  )
  const hasMedicalRecords = evidenceCategories.has('medical_records')
  const hasBills = evidenceCategories.has('bills') || evidenceCategories.has('medical_bills')
  const reportedTreatment = Array.isArray(facts?.treatment) ? facts.treatment : []
  const reportedInjuries = Array.isArray(facts?.injuries) ? facts.injuries : []
  const reportedDamages = facts?.damages || {}
  const reportedCharges =
    Number(reportedDamages.med_charges || reportedDamages.med_paid || reportedDamages.estimated_med_charges || 0) || 0
  const hasReportedCare =
    reportedTreatment.length > 0 || reportedInjuries.some((injury: any) => !!injury?.description)
  const hasNarrative = !!facts?.incident?.narrative

  // Treatment continuity reads reported visit dates as well as uploaded records.
  // A claimant who listed their appointments has told us the shape of their
  // care, and the gap analysis runs on those dates either way.
  const treatmentPoints =
    treatmentPosture.entryCount === 0
      ? 0
      : treatmentPosture.posture === 'gap' || largestGapDays >= 90
        ? 0
        : largestGapDays >= OPEN_TREATMENT_GAP_DAYS
          ? 4
          : evidenceCount === 0
            ? SELF_REPORTED_TREATMENT
            : 12
  // Liability is argued from the account of the incident, so a narrative earns
  // credit on its own. Bounded while undocumented, since fault told to us is
  // not fault a carrier has conceded.
  const scoredLiability =
    liabilityConfidence01 != null
      ? Math.max(0, Math.min(16, Math.round(liabilityConfidence01 * 16)))
      : hasNarrative
        ? SELF_REPORTED_LIABILITY
        : 0
  const liabilityPoints =
    evidenceCount === 0 ? Math.min(scoredLiability, SELF_REPORTED_LIABILITY) : scoredLiability

  const readinessFactors: ReadinessFactor[] = [
    {
      key: 'medical_records',
      label: 'Medical records on file',
      points: hasMedicalRecords ? 28 : hasReportedCare ? SELF_REPORTED_RECORDS : 0,
      max: 28,
      basis: hasMedicalRecords ? 'documented' : hasReportedCare ? 'self_reported' : 'missing',
      hint: hasMedicalRecords
        ? undefined
        : hasReportedCare
          ? 'Upload the records behind the treatment you described'
          : 'Upload medical records to Evidence',
    },
    {
      key: 'bills',
      label: 'Medical bills on file',
      points: hasBills ? 22 : reportedCharges > 0 ? SELF_REPORTED_BILLS : 0,
      max: 22,
      basis: hasBills ? 'documented' : reportedCharges > 0 ? 'self_reported' : 'missing',
      hint: hasBills
        ? undefined
        : reportedCharges > 0
          ? 'Upload the itemized bills for the charges you reported'
          : 'Add itemized medical bills',
    },
    {
      key: 'hipaa',
      label: 'HIPAA authorization',
      points: hasHipaa ? 10 : 0,
      max: 10,
      basis: hasHipaa ? 'documented' : 'missing',
      hint: hasHipaa ? undefined : 'Get the signed HIPAA authorization',
    },
    {
      key: 'liability',
      label: 'Liability strength',
      points: liabilityPoints,
      max: 16,
      basis: liabilityPoints === 0 ? 'missing' : evidenceCount === 0 ? 'self_reported' : 'documented',
      hint: liabilityPoints >= 16 ? undefined : 'Strengthen fault evidence (statements, reports)',
    },
    {
      key: 'treatment',
      label: 'Treatment continuity',
      points: treatmentPoints,
      max: 12,
      basis: treatmentPoints === 0 ? 'missing' : evidenceCount === 0 ? 'self_reported' : 'documented',
      hint:
        treatmentPoints >= 12
          ? undefined
          : treatmentPosture.entryCount === 0
            ? 'Add the treatment you have had so far'
            : largestGapDays >= OPEN_TREATMENT_GAP_DAYS
              ? `${largestGapDays}-day treatment gap weakens causation`
              : 'Document ongoing care',
    },
    {
      key: 'checklist',
      label: 'Document checklist complete',
      points: missingDocs.length === 0 && evidenceCount > 0 ? 12 : 0,
      max: 12,
      basis: missingDocs.length === 0 && evidenceCount > 0 ? 'documented' : 'missing',
      hint: missingDocs.length === 0 ? undefined : `${missingDocs.length} item(s) still missing`,
    },
  ]

  // Backstop: a file carried entirely by self-reported answers stays below the
  // review-ready band. The partial credits already land well under it, so this
  // only bites if those weights are raised later.
  let readinessScore = Math.min(100, readinessFactors.reduce((sum, f) => sum + f.points, 0))
  if (evidenceCount === 0) {
    readinessScore = Math.min(readinessScore, UNDOCUMENTED_READINESS_CEILING)
  }

  return {
    missingDocs,
    treatmentGaps,
    strengths,
    weaknesses,
    readinessScore,
    readinessFactors,
    timeline: estimateCaseTimeline({
      claimType: input.claimType,
      missingDocCount: missingDocs.length,
      treatmentGapCount: treatmentGaps.length,
      treatmentCount: Array.isArray(facts?.treatment) ? facts.treatment.length : 0,
      evidenceCount,
      severityLevel: parseSeverityLevel(input.explain),
    }),
  }
}

const TIMELINE_BASE_MONTHS: Record<string, [number, number]> = {
  auto: [6, 12],
  slip_and_fall: [8, 14],
  workplace: [6, 12],
  medmal: [18, 30],
  dog_bite: [5, 10],
  product: [12, 24],
  assault: [8, 16],
  toxic: [18, 36],
}

/**
 * Expected months to resolution. The one estimate both the claimant report and
 * the attorney screens display, so the two can never quote different ranges.
 */
export function estimateCaseTimeline(input: {
  claimType?: string | null
  missingDocCount: number
  treatmentGapCount: number
  treatmentCount: number
  evidenceCount: number
  severityLevel?: number | null
}): CaseTimelineEstimate {
  const [baseMin, baseMax] = TIMELINE_BASE_MONTHS[String(input.claimType || '')] || [8, 16]
  const n = input.missingDocCount
  const missingDocPenalty = n >= 4 ? 4 : n >= 2 ? 2 : n === 1 ? 1 : 0
  const treatmentGapPenalty = input.treatmentGapCount > 0 ? 2 : 0
  const noTreatmentPenalty = input.treatmentCount > 0 ? 0 : 2
  const severeCasePenalty = (input.severityLevel || 0) >= 3 ? 4 : 0
  const lowEvidencePenalty = input.evidenceCount === 0 ? 2 : 0
  const chronologyBonus = input.treatmentCount >= 3 ? -1 : 0

  const minMonths = Math.max(3, baseMin + missingDocPenalty + treatmentGapPenalty + noTreatmentPenalty + chronologyBonus)
  const maxMonths = Math.max(
    minMonths + 2,
    baseMax + missingDocPenalty + treatmentGapPenalty + noTreatmentPenalty + severeCasePenalty + lowEvidencePenalty,
  )
  return { minMonths, maxMonths }
}

/** Severity on the 1-4 scale from a stored `Prediction.explain`, or null. */
function parseSeverityLevel(explain: unknown): number | null {
  let data: any = explain
  if (typeof explain === 'string') {
    try {
      data = JSON.parse(explain)
    } catch {
      return null
    }
  }
  if (!data || typeof data !== 'object') return null
  const direct = Number(data.severity?.level ?? data.injury_severity)
  if (Number.isFinite(direct) && direct > 0) return direct
  const score = Number(data.underwriting?.scores?.severity)
  if (Number.isFinite(score) && score > 0) return score >= 75 ? 4 : score >= 50 ? 3 : score >= 25 ? 2 : 1
  return null
}

export async function buildPlaintiffMedicalReview(
  assessmentId: string,
): Promise<PlaintiffMedicalReviewPayload> {
  const [assessment, chronology, preparation] = await Promise.all([
    prisma.assessment.findUnique({
      where: { id: assessmentId },
      select: { facts: true },
    }),
    buildMedicalChronology(assessmentId),
    computeCasePreparation(assessmentId),
  ])

  const facts = parseFactsJson(assessment?.facts ?? null)
  const review = normalizeStoredMedicalReview(facts.plaintiffMedicalReview)
  const important = preparation.missingDocs
    .filter((item) => item.priority === 'high')
    .map(buildMissingItemGuidance)
  const helpful = preparation.missingDocs
    .filter((item) => item.priority !== 'high')
    .map(buildMissingItemGuidance)

  for (const gap of preparation.treatmentGaps) {
    const guidance = buildTreatmentGapGuidance(gap)
    if (guidance.priority === 'high') important.push(guidance)
    else helpful.push(guidance)
  }

  return {
    chronology: applyMedicalReviewEdits(chronology, review),
    missingItems: {
      important,
      helpful,
    },
    review,
  }
}

export async function getSettlementBenchmarks(
  assessmentId: string
): Promise<SettlementBenchmark | null> {
  const assessment = await prisma.assessment.findUnique({
    where: { id: assessmentId },
    select: {
      facts: true,
      claimType: true,
      venueState: true,
      predictions: {
        orderBy: { createdAt: 'desc' },
        take: 1,
        select: {
          explain: true,
          bands: true,
        },
      },
    },
  })

  if (!assessment) return null

  const facts = JSON.parse(assessment.facts) as Record<string, any>
  const claimType = assessment.claimType
  const venueState = assessment.venueState
  const medCharges = facts?.damages?.med_charges as number | undefined

  // Injury severity from prediction or facts (0-4)
  let injurySeverity: number | null = null
  const pred = assessment.predictions?.[0]
  if (pred) {
    const explain = JSON.parse(pred.explain) as Record<string, any>
    const sev = explain?.injury_severity
    if (typeof sev === 'number') injurySeverity = Math.round(sev)
    else if (typeof sev === 'string') injurySeverity = parseInt(sev, 10)
  }

  const where: Prisma.SettlementRecordWhereInput = {
    claimType,
    venueState
  }
  if (injurySeverity != null) {
    where.injurySeverity = injurySeverity
  }

  const records = await prisma.settlementRecord.findMany({
    where,
    orderBy: { settlementAmount: 'asc' },
    select: { settlementAmount: true },
  })

  let sourceRecords = records
  if (records.length === 0) {
    sourceRecords = await prisma.settlementRecord.findMany({
      where: { claimType },
      orderBy: { settlementAmount: 'asc' },
      select: { settlementAmount: true },
    })
  }
  if (sourceRecords.length === 0) return null

  const amounts = sourceRecords.map((r) => r.settlementAmount)

  if (amounts.length === 0) return null

  const sorted = [...amounts].sort((a, b) => a - b)
  const p25 = sorted[Math.floor(sorted.length * 0.25)] ?? sorted[0]
  const p50 = sorted[Math.floor(sorted.length * 0.5)] ?? sorted[0]
  const p75 = sorted[Math.floor(sorted.length * 0.75)] ?? sorted[sorted.length - 1]
  const p90 = sorted[Math.floor(sorted.length * 0.9)] ?? sorted[sorted.length - 1]

  let predictedRange: [number, number] | undefined
  if (pred) {
    const bands = JSON.parse(pred.bands) as Record<string, [number, number]>
    const band = bands?.low || bands?.mid || bands?.high
    if (Array.isArray(band) && band.length >= 2) {
      predictedRange = [band[0], band[1]]
    }
  }

  return {
    claimType,
    venueState,
    injurySeverity,
    p25,
    p50,
    p75,
    p90,
    count: amounts.length,
    yourCaseContext: {
      medCharges,
      predictedRange
    }
  }
}
