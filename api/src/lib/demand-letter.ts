/**
 * Demand letter drafting.
 *
 * The letter is assembled deterministically from case data so that every
 * required section is present and every figure — medical specials, wage loss,
 * the demand amount — comes from the record. An optional LLM pass then rewrites
 * only the persuasive prose.
 *
 * The split matters: a demand letter is a legal document sent to an adjuster,
 * and a model that invents a treatment date or a dollar amount does real harm.
 * So the narration layer may touch the intro, the accident summary, the
 * liability argument and — only when the record documents an impact — the
 * non-economic damages prose. The numeric sections are never sent for
 * rewriting, an attorney-approved impact statement is never sent at all, and a
 * rewrite that introduces a number, citation or kind of harm the record does
 * not contain is discarded. With no API key, or on any failure, the
 * deterministic text stands.
 *
 * What the record lacks is not written into the letter. It is returned as
 * `gaps` for Demand Readiness and the Demand Quality Audit, where the attorney
 * decides how to handle it.
 */
import { ENV } from '../env'
import { logger } from './logger'
import { resolveLlmDemandCandidates, llmChatCompleteWithFallback } from './llm-client'
import { estimateCostUsd } from './llm-pricing'
import { withLlmSubject } from './llm-deidentify'
import { loadLlmSubject } from './llm-subject'
import { caseAttribution, withoutExcludedConditions } from './clinical-attribution'
import { intakeInjuryPhrases, isSeverityAnswer, selfHelpInjuries, selfHelpNarrative, selfReportedCare, selfReportedMedicalEstimate } from './self-help-demand'

export type DemandMode = 'represented' | 'pro_se'

export interface TreatmentLedgerEntry {
  visitDate: Date
  providerName: string
  visitType: string
  diagnosis: string | null
  diagnosisCode: string | null
  billedAmount: number | null
  status: string
}

export interface TreatmentLedger {
  entries: TreatmentLedgerEntry[]
  totalBilled: number
  firstVisit: Date | null
  lastVisit: Date | null
  providerCount: number
}

export const EMPTY_TREATMENT_LEDGER: TreatmentLedger = {
  entries: [],
  totalBilled: 0,
  firstVisit: null,
  lastVisit: null,
  providerCount: 0,
}

/** Where in the letter a supporting file is cited. */
export type ExhibitSection = 'liability' | 'treatment' | 'bills' | 'wages' | 'damages' | 'injuries' | 'other'

export interface DemandExhibit {
  number: number
  section: ExhibitSection
  label: string
  /** The EvidenceFile behind the exhibit, so an export can embed it. */
  fileId?: string
  fileUrl?: string
}

/**
 * What the attorney entered on the case tabs. Every field is optional: the
 * self-help builder has none of it, and each tab can still be empty.
 */
export interface DemandCaseRecord {
  clientName?: string | null
  /** The attorney-approved daily-impact statement, quoted as written. */
  impactStatement?: string | null
  attorney?: {
    name: string
    firmName?: string | null
    phone?: string | null
    email?: string | null
    address?: string | null
  } | null
  claim?: {
    carrierName: string
    claimNumber?: string | null
    policyNumber?: string | null
    adjusterName?: string | null
    adjusterEmail?: string | null
  } | null
  liability?: {
    faultTheory?: string | null
    faultPosture?: string | null
    comparativeNegPct?: number | null
    defendantName?: string | null
    policeReportStatus?: string | null
    policeReportNumber?: string | null
    citationIssuedTo?: string | null
    witnessCount?: number | null
    hasWitnesses?: boolean | null
    hasPhotos?: boolean | null
    hasVideo?: boolean | null
    /** Received witness statements with an excerpt the attorney approved for quoting. */
    witnessStatements?: Array<{ name: string | null; excerpt: string }>
  } | null
  medical?: {
    entries: Array<{
      provider: string
      specialty?: string | null
      visitType: string
      startDate: string | null
      endDate: string | null
      status?: string | null
      diagnosis?: string | null
      billedAmount?: number | null
      isFuture?: boolean
      diagnosisCodes?: string[]
      sourceFileId?: string | null
      sourcePage?: number | null
      sourceQuote?: string | null
    }>
    status?: {
      treatmentStatus?: string | null
      mmi?: boolean
      mmiDate?: string | null
      symptoms?: string[]
      futureTreatment?: string | null
    } | null
  } | null
  damageItems?: Array<{
    category: string
    description: string
    amount: number
    provider?: string | null
    incurredAt?: Date | string | null
    billingStatus?: string | null
    sourceFileId?: string | null
    sourcePage?: number | null
    sourceQuote?: string | null
    /** Medical only: the billed charge when `amount` is the paid-or-owed figure. */
    billed?: number | null
    /** Medical only: what was paid plus what is still owed. */
    paidOrOwed?: number | null
  }>
  /** How past medical is measured: billed charges, or paid plus still owed. */
  medicalSpecialsMeasure?: 'billed' | 'paid_or_owed'
  exhibits?: DemandExhibit[]
  /** Records that disagree with the case, "file, p. N: what differs". */
  recordConflicts?: string[]
}

type SourceCiter = (source: { sourceFileId?: string | null; sourcePage?: number | null }) => string

/**
 * Pinpoint citation for a line read from a document, e.g. " (Ex. 3, p. 4)".
 * Empty when the line was typed in, or its file is not enclosed as an exhibit.
 */
export function sourceCiter(exhibits: DemandExhibit[] | undefined): SourceCiter {
  const byFile = new Map((exhibits ?? []).filter((e) => e.fileId).map((e) => [e.fileId as string, e.number]))
  return ({ sourceFileId, sourcePage }) => {
    const number = sourceFileId ? byFile.get(sourceFileId) : undefined
    if (number == null) return ''
    return ` (Ex. ${number}${sourcePage ? `, p. ${sourcePage}` : ''})`
  }
}

/**
 * The letter broken into named parts.
 *
 * `NARRATIVE_SECTIONS` below marks the only ones the LLM is allowed to touch.
 */
export interface DemandLetterSections {
  header: string
  recipientBlock: string[]
  reLine: string
  salutation: string
  intro: string
  accidentSummary: string
  liability: string
  /** Built from the treatment ledger. Dates and charges — never narrated. */
  treatmentTimeline: string
  /** Numeric. Never narrated. */
  medicalBills: string
  /** Numeric. Never narrated. */
  lostWages: string
  /** Non-economic damages prose. Narrated only when `impactEvidence` is non-empty. */
  painAndSuffering: string
  /** The attorney-approved impact statement, printed verbatim after `painAndSuffering`. Never narrated. */
  lockedImpactStatement?: string
  /** Documented impact facts the narration may draw on. Never printed as a block. */
  impactEvidence?: string[]
  /** Numeric. Never narrated. */
  damagesSummary: string[]
  /** Contains the demand amount. Never narrated. */
  demandParagraph: string
  goodFaithParagraph: string
  closing: string
  disclaimer: string
  /** Facts from the liability record (report, citation, witnesses). Never narrated. */
  liabilityEvidence?: string
  /** Future treatment plan and projected costs. Never narrated. */
  futureMedicalCare?: string
  /** Property damage, out-of-pocket, and other itemized losses. Never narrated. */
  otherDamages?: string
  /** "See Exhibits 1–3" lines, printed after the section they support. */
  exhibitRefs?: Partial<Record<ExhibitSection, string>>
  /** The numbered exhibit list printed after the signature. */
  enclosures?: string[]
  /** The figures behind the damages lines, so other renderings reuse them rather than recompute. */
  totals?: DemandTotals
  /** What the record is missing. Internal: never rendered into the letter. */
  gaps?: DemandGap[]
}

export interface DemandTotals {
  /** Past medical expenses. */
  medical: number
  futureMedical: number
  lostWages: number
  earningCapacity: number
  /** Property, out-of-pocket and other economic losses. Excludes earning capacity. */
  otherEconomic: number
  /** Total economic damages: the five categories above. */
  specials: number
  /**
   * The demand less economic damages. A residual, not a documented valuation:
   * attorney-facing only and never printed as general damages.
   */
  general: number
  /** The settlement demand the letter states. Not a measure of total damages. */
  demand: number
}

/**
 * Something the record does not support, kept out of the letter.
 *  - critical: the demand should not be released until it is fixed.
 *  - review: an attorney decides how (or whether) the letter addresses it.
 *  - optional: worth gathering; does not hold up drafting.
 */
export type DemandGapTier = 'critical' | 'review' | 'optional'
export interface DemandGap {
  key: string
  tier: DemandGapTier
  title: string
  detail: string
}

/** The sections a model may rewrite. Everything else is data. */
export const NARRATIVE_SECTIONS = ['intro', 'accidentSummary', 'liability', 'painAndSuffering'] as const
export type NarrativeSection = (typeof NARRATIVE_SECTIONS)[number]

const money = (value: number) => `$${Math.round(value).toLocaleString('en-US')}`

const longDate = (d: Date | string | null | undefined) => {
  if (!d) return null
  const date = typeof d === 'string' ? new Date(d) : d
  return isNaN(date.getTime())
    ? null
    : date.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' })
}

const VISIT_TYPE_LABELS: Record<string, string> = {
  er: 'Emergency Care',
  initial_eval: 'Initial Evaluation',
  follow_up: 'Follow-Up',
}
const labelizeVisitType = (value: string) =>
  VISIT_TYPE_LABELS[value] ?? value.replace(/_/g, ' ').replace(/\b\w/g, (l) => l.toUpperCase())

const INCIDENT_PHRASES: Array<[RegExp, string]> = [
  [/truck/, 'a commercial vehicle collision'],
  [/motorcycle/, 'a motorcycle collision'],
  [/auto|vehicle|car|mva|mvc/, 'a motor vehicle collision'],
  [/slip|fall/, 'a fall'],
  [/dog/, 'a dog attack'],
  [/premises/, 'an incident on another\u2019s premises'],
]

/** The claim type as the clause "our client was injured in ___". */
function incidentPhrase(claimType: unknown): string {
  const key = String(claimType ?? '').toLowerCase()
  return INCIDENT_PHRASES.find(([p]) => p.test(key))?.[1] ?? 'the incident giving rise to this claim'
}

/** First person outside quotation marks. */
export function speaksInFirstPerson(text: string): boolean {
  const asserted = text.replace(/\u201c[^\u201d]*\u201d/g, ' ').replace(/"[^"]*"/g, ' ')
  return /\b(?:I|I'm|I've|I'd)\b|\b(?:me|my|mine|myself)\b/i.test(asserted)
}

/** Render injuries (which may be strings or objects) as a readable list. */
export function describeInjuries(facts: any): string[] {
  const raw = facts?.injuries ?? facts?.injury ?? []
  const list = Array.isArray(raw) ? raw : raw ? [raw] : []
  const out: string[] = []
  const add = (value: unknown) => {
    const text = typeof value === 'string' ? value.trim() : ''
    if (!text || isSeverityAnswer(text)) return
    if (!out.some((existing) => existing.toLowerCase() === text.toLowerCase())) out.push(text)
  }
  for (const item of list) {
    if (!item) continue
    if (typeof item !== 'object') {
      intakeInjuryPhrases(String(item), 'the').forEach(add)
      continue
    }
    if (item.name) {
      add(item.name)
      continue
    }
    // A recorded injury type ("Right tibial plateau fracture") says far more
    // than the body part ("right knee") it happened to.
    if (item.type) {
      const part = typeof item.bodyPart === 'string' ? item.bodyPart.trim() : ''
      add(part && !String(item.type).toLowerCase().includes(part.toLowerCase()) ? `${item.type} (${part})` : item.type)
      continue
    }
    const fromIntake = intakeInjuryPhrases(item, 'the')
    if (fromIntake.length) {
      fromIntake.forEach(add)
      continue
    }
    add(item.bodyPart)
    add(item.description)
  }
  return out
}

/**
 * Build a treatment timeline from the structured Phase-B medical ledger written
 * into facts.treatment[] (provider/type/startDate/endDate/status/diagnosis).
 * Returns null when there is nothing usable so callers fall back.
 */
function buildTimelineFromFacts(facts: any): string | null {
  const entries = Array.isArray(facts?.treatment) ? facts.treatment : []
  const dated = entries
    .map((e: any) => ({
      date: e?.startDate || e?.date || e?.endDate || null,
      end: e?.endDate || null,
      provider: e?.provider || 'Provider',
      type: e?.type || e?.visitType || 'visit',
      diagnosis: e?.diagnosis || null,
    }))
    .filter((e: any) => e.date)
    .sort((a: any, b: any) => new Date(a.date).getTime() - new Date(b.date).getTime())
  if (dated.length === 0) return null

  const first = longDate(dated[0].date)
  const last = longDate(dated[dated.length - 1].end || dated[dated.length - 1].date)
  const providers = new Set(dated.map((e: any) => String(e.provider).toLowerCase()))
  const span =
    first && last
      ? `Treatment spanned ${first} through ${last} across ${providers.size} provider${providers.size === 1 ? '' : 's'}.`
      : ''
  const lines = dated.map((e: any) => {
    const parts = [`- ${longDate(e.date)} — ${e.provider}: ${labelizeVisitType(e.type)}`]
    if (e.diagnosis) parts.push(` — Dx: ${e.diagnosis}`)
    return parts.join('')
  })
  return ['MEDICAL TREATMENT TIMELINE AND RECORDS', span, '', ...lines].filter((l) => l !== undefined).join('\n')
}

/**
 * Treatment timeline. Prefers the logged referral ledger, then the structured
 * Phase-B medical timeline (facts.treatment[]). Empty when there is none: the
 * missing chronology is a readiness gap, not a sentence for the adjuster.
 *
 * The intake model's `medicalChronology` is not a source. It is written before
 * any record is read, and it dates visits nobody reported (QA case
 * cmxyz7ilp001hqup1lj1pzf7h gained a "2026-11-03 urgent care" visit).
 */
export function buildTreatmentTimelineSection(ledger: TreatmentLedger, facts?: any): string {
  if (ledger.entries.length > 0) {
    const span =
      ledger.firstVisit && ledger.lastVisit
        ? `Treatment spanned ${longDate(ledger.firstVisit)} through ${longDate(ledger.lastVisit)} across ${ledger.providerCount} provider${ledger.providerCount === 1 ? '' : 's'}.`
        : ''
    const lines = ledger.entries.map((e) => {
      const parts = [`- ${longDate(e.visitDate)} — ${e.providerName}: ${labelizeVisitType(e.visitType)}`]
      if (e.diagnosis) {
        parts.push(` — Dx: ${e.diagnosis}${e.diagnosisCode ? ` (${e.diagnosisCode})` : ''}`)
      }
      if (e.billedAmount != null) {
        parts.push(` — ${money(e.billedAmount)}`)
      }
      return parts.join('')
    })
    return ['MEDICAL TREATMENT TIMELINE AND RECORDS', span, '', ...lines].filter((l) => l !== undefined).join('\n')
  }

  return buildTimelineFromFacts(facts) ?? ''
}

/** "1–3, 5" for a sorted list of exhibit numbers. */
function formatExhibitNumbers(nums: number[]): string {
  const sorted = [...nums].sort((a, b) => a - b)
  const parts: string[] = []
  let start = sorted[0]
  let prev = sorted[0]
  for (const n of sorted.slice(1).concat(Number.NaN)) {
    if (n === prev + 1) {
      prev = n
      continue
    }
    parts.push(start === prev ? String(start) : `${start}\u2013${prev}`)
    start = n
    prev = n
  }
  return parts.join(', ')
}

export function exhibitReference(exhibits: DemandExhibit[], section: ExhibitSection): string | undefined {
  const nums = exhibits.filter((e) => e.section === section).map((e) => e.number)
  if (nums.length === 0) return undefined
  return `${nums.length === 1 ? 'See Exhibit' : 'See Exhibits'} ${formatExhibitNumbers(nums)}.`
}

const itemDate = (d: Date | string | null | undefined) => {
  if (!d) return null
  const date = typeof d === 'string' ? new Date(d) : d
  return isNaN(date.getTime())
    ? null
    : date.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' })
}

type DamageItemInput = NonNullable<DemandCaseRecord['damageItems']>[number]

type MedicalEntryInput = NonNullable<DemandCaseRecord['medical']>['entries'][number]

const providerKey = (p: string | null | undefined) => (p ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
const dayOf = (d: Date | string | null | undefined) => {
  if (!d) return null
  const t = new Date(d).getTime()
  return isNaN(t) ? null : new Date(t).toISOString().slice(0, 10)
}

/**
 * The treatment course a medical charge bills for, when it spans more than one
 * date: same provider, and the same charge, a bill dated within the course, or
 * an undated bill from a provider with only the one course.
 */
export function courseOf(item: DamageItemInput, entries: MedicalEntryInput[]): { start: string; end: string } | null {
  if (item.category !== 'medical' || !item.provider) return null
  const who = providerKey(item.provider)
  const charge = Number(item.billed ?? item.amount) || 0
  const billedOn = dayOf(item.incurredAt)
  const courses = entries.filter((e) => {
    const start = dayOf(e.startDate)
    const end = dayOf(e.endDate)
    return !e.isFuture && start && end && end > start && providerKey(e.provider) === who
  })
  const pick =
    courses.find((e) => e.billedAmount != null && Math.abs(Number(e.billedAmount) - charge) < 0.5) ??
    (billedOn
      ? courses.find((e) => dayOf(e.startDate)! <= billedOn && billedOn <= dayOf(e.endDate)!)
      : courses.length === 1 ? courses[0] : undefined)
  return pick ? { start: dayOf(pick.startDate)!, end: dayOf(pick.endDate)! } : null
}

function itemLine(item: DamageItemInput, cite: SourceCiter = () => '', course: { start: string; end: string } | null = null): string {
  const who = item.provider && item.provider.trim() ? `${item.provider.trim()} \u2014 ` : ''
  const when = course ? `${itemDate(course.start)} \u2013 ${itemDate(course.end)}` : itemDate(item.incurredAt)
  const billed = item.billed != null && Math.abs(item.billed - (Number(item.amount) || 0)) >= 0.5 ? ` (billed ${money(item.billed)})` : ''
  return `- ${who}${item.description}${when ? ` (${when})` : ''}: ${money(Number(item.amount) || 0)}${billed}${cite(item)}`
}

const sumItems = (items: DamageItemInput[]) => items.reduce((s, i) => s + (Number(i.amount) || 0), 0)

/** "a", "a and b", "a, b and c". */
function joinList(items: string[]): string {
  if (items.length <= 1) return items.join('')
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`
}

/** Treatment timeline from the Medical tab's visits, with the current medical status. */
function buildTimelineFromMedicalTab(
  medical: NonNullable<DemandCaseRecord['medical']>,
  clientSubject: string,
  cite: SourceCiter = () => '',
  clinical: { excluded?: Array<{ condition: string }>; recordsDocumentDischarge?: boolean } = {},
): string | null {
  const past = medical.entries
    .filter((e) => !e.isFuture)
    .map((e) => ({ ...e, diagnosis: e.diagnosis ? withoutExcludedConditions(e.diagnosis, clinical.excluded ?? []) : e.diagnosis }))
    .sort((a, b) => {
      const ta = a.startDate ? new Date(a.startDate).getTime() : Number.MAX_SAFE_INTEGER
      const tb = b.startDate ? new Date(b.startDate).getTime() : Number.MAX_SAFE_INTEGER
      return ta - tb
    })
  if (past.length === 0) return null

  const dated = past.filter((e) => e.startDate)
  const providers = new Set(past.map((e) => e.provider.toLowerCase()))
  const first = dated.length ? longDate(dated[0].startDate) : null
  // Ordered by start, so the latest care is not necessarily the last row: a
  // course of therapy that began early can run past a later one-off visit.
  const lastTime = Math.max(...dated.map((e) => new Date((e.endDate || e.startDate) as string).getTime()).filter(Number.isFinite))
  const last = Number.isFinite(lastTime) ? longDate(new Date(lastTime).toISOString()) : null
  const span =
    first && last
      ? `Treatment spanned ${first} through ${last} across ${providers.size} provider${providers.size === 1 ? '' : 's'}.`
      : ''

  const lines = past.map((e) => {
    const start = longDate(e.startDate)
    const end = e.endDate && e.endDate !== e.startDate ? longDate(e.endDate) : null
    const when = start ? `${start}${end ? ` \u2013 ${end}` : ''} \u2014 ` : ''
    const parts = [`- ${when}${e.provider}${e.specialty ? ` (${e.specialty})` : ''}: ${labelizeVisitType(e.visitType)}`]
    if (e.diagnosis) parts.push(` \u2014 Dx: ${e.diagnosis}`)
    if (e.billedAmount != null && Number(e.billedAmount) > 0) parts.push(` \u2014 ${money(Number(e.billedAmount))}`)
    parts.push(cite(e))
    return parts.join('')
  })

  // Give the adjuster a short, sourced clinical narrative before the itemized
  // chronology. Do not infer causation, persistence or prognosis from dates.
  const sourced = dated.filter((e) => e.diagnosis && cite(e))
  const firstSourced = sourced[0]
  const lastSourced = sourced[sourced.length - 1]
  const clinicalSummary = firstSourced
    ? [
        `The ${longDate(firstSourced.startDate)} record from ${firstSourced.provider} lists ${firstSourced.diagnosis}${cite(firstSourced)}.`,
        lastSourced !== firstSourced
          ? `The ${longDate(lastSourced.startDate)} record from ${lastSourced.provider} lists ${lastSourced.diagnosis}${cite(lastSourced)}.`
          : '',
      ].filter(Boolean).join(' ')
    : ''

  const status = medical.status
  const statusLines: string[] = []
  const subject = clientSubject.charAt(0).toUpperCase() + clientSubject.slice(1)
  if (status?.mmi && status.mmiDate) {
    statusLines.push(`${subject} reached maximum medical improvement on ${longDate(status.mmiDate)}.`)
  } else if (status?.mmi || status?.treatmentStatus === 'mmi') {
    statusLines.push(`${subject} has reached maximum medical improvement.`)
  } else if (status?.treatmentStatus === 'completed' || status?.treatmentStatus === 'discharged') {
    statusLines.push(`${subject} has completed the prescribed course of treatment.`)
  } else if (status?.treatmentStatus === 'treating' && !clinical.recordsDocumentDischarge) {
    // When the records document a discharge, the letter says neither; the conflict is the attorney's to resolve.
    statusLines.push(`${subject} continues to treat for these injuries.`)
  }
  const symptoms = (status?.symptoms || []).filter(Boolean)
  if (symptoms.length) statusLines.push(`Ongoing complaints: ${symptoms.join(', ')}.`)

  return ['MEDICAL TREATMENT TIMELINE AND RECORDS', span, ...(clinicalSummary ? ['', clinicalSummary] : []), '', ...lines, ...(statusLines.length ? ['', ...statusLines] : [])]
    .filter((l) => l !== undefined)
    .join('\n')
}

function buildLiabilityEvidence(
  liability: NonNullable<DemandCaseRecord['liability']>,
  defendant: string,
): string | undefined {
  const lines: string[] = []
  if (liability.faultPosture === 'admitted') lines.push(`${defendant} admitted fault.`)
  if (liability.policeReportStatus === 'received') {
    lines.push(
      `The police report${liability.policeReportNumber ? ` (Report No. ${liability.policeReportNumber})` : ''} documents the incident.`,
    )
  }
  if (liability.citationIssuedTo === 'defendant' || liability.citationIssuedTo === 'both') {
    lines.push(`${defendant} was cited by the investigating officer.`)
  }
  // State what exists, not what it proves: a witness count is not corroboration
  // and a photo listing is not a description of what the photos show. Quoted
  // statements carry their own weight.
  const statements = (liability.witnessStatements ?? [])
    .map((w) => ({ name: w.name?.trim() || null, quote: w.excerpt.trim().replace(/^["\u201c]+|["\u201d]+$/g, '').replace(/\s+/g, ' ') }))
    .filter((w) => w.quote)
  const witnesses = Number(liability.witnessCount || 0)
  if (witnesses > 0) {
    lines.push(`${witnesses} witness${witnesses === 1 ? '' : 'es'} to the collision ${witnesses === 1 ? 'has' : 'have'} been identified.`)
  } else if (liability.hasWitnesses && !statements.length) {
    lines.push('Witnesses to the collision have been identified.')
  }
  for (const w of statements) {
    lines.push(`${w.name ? `Witness ${w.name}` : 'A witness'} stated: \u201c${w.quote}\u201d`)
  }
  if (liability.hasPhotos) lines.push('Photographs taken in connection with the incident are available for your review.')
  if (liability.hasVideo) lines.push('Video recorded in connection with the incident is available for your review.')
  if (lines.length === 0) return undefined
  return ['Liability is supported by the following:', ...lines.map((l) => `- ${l}`)].join('\n')
}

/**
 * Documented facts about how the injuries affect the client, each traceable to
 * the record. Pain and suffering may be argued from these and nothing else.
 */
export function impactEvidenceOf(facts: any, record: DemandCaseRecord, clientSubject: string): string[] {
  const out: string[] = []
  const symptoms = (record.medical?.status?.symptoms ?? []).map((s) => String(s).trim()).filter(Boolean)
  if (symptoms.length) out.push(`Ongoing symptoms recorded by treating providers: ${symptoms.join(', ')}.`)

  const journal: Array<{ date?: string; level?: number; note?: string; days?: number }> = Array.isArray(facts?.painJournal)
    ? facts.painJournal.filter((e: any) => e && typeof e.note === 'string' && e.note.trim())
    : []
  for (const e of journal.slice(0, 6)) {
    const when = longDate(e.date) || null
    const level = Number.isFinite(Number(e.level)) ? ` (pain ${Number(e.level)}/10)` : ''
    out.push(`${clientSubject === 'I' ? 'My' : 'Our client\u2019s'} pain journal${when ? `, ${when}` : ''}${level}: \u201c${String(e.note).trim().replace(/\s+/g, ' ')}\u201d`)
  }
  const missedDays = journal.reduce((s, e) => s + (Number(e.days) > 0 ? Number(e.days) : 0), 0)
  if (missedDays > 0) out.push(`Pain journal records ${missedDays} day${missedDays === 1 ? '' : 's'} of missed work.`)

  const household = facts?.damages?.household_impact
  if (typeof household === 'string' && household.trim()) out.push(`Reported effect on daily activities: ${household.trim()}.`)

  const wageItems = (record.damageItems ?? []).filter((i) => i.category === 'lost_wages' && Number(i.amount) > 0)
  if (wageItems.length) out.push(`Documented time away from work: ${wageItems.map((i) => i.description).join('; ')}.`)
  return out
}

/** Kinds of harm a narration may only mention when the record documents them. */
const IMPACT_CLAIMS: Array<{ label: string; pattern: RegExp; evidence?: RegExp }> = [
  { label: 'emotional distress', pattern: /\b(emotional|distress|anxi\w*|depress\w*|ptsd|trauma(tic|tized)? stress|fear\w*|panic|nightmares?|mental anguish)\b/i },
  { label: 'sleep disruption', pattern: /\b(sleep\w*|insomnia|woke|waking)\b/i },
  { label: 'disability or permanence', pattern: /\b(disab\w*|permanent\w*|lifelong|for life|never (again|recover)|impair\w*)\b/i },
  { label: 'work impact', pattern: /\b(work|job|employ\w*|career|shifts?|wages?|earn\w*)\b/i },
  { label: 'daily-life limitations', pattern: /\b(daily|household|chores?|lift\w*|drives?|driving|care for|childcare|toddler|hobb\w*|exercise|recreation\w*|activities)\b/i },
  {
    label: 'surgery',
    // The procedure, not the surgeon who gives an opinion.
    pattern: /\bsurg(?:ery|eries|ical|ically)\b/i,
    // Operative records name the procedure, not the word.
    evidence: /\b(?:surg\w*|ORIF|open reduction|internal fixation|arthroscop\w*|arthroplast\w*|fusion|laminectomy|discectomy|microdiscectomy|operative|operation)\b/i,
  },
]

/** The kinds of harm `text` asserts that `evidence` does not mention. */
export function unsupportedImpactClaims(text: string, evidence: string): string[] {
  return IMPACT_CLAIMS.filter((c) => c.pattern.test(text) && !(c.evidence ?? c.pattern).test(evidence)).map((c) => c.label)
}

const OTHER_DAMAGE_LABELS: Record<string, string> = {
  property_damage: 'Property damage',
  out_of_pocket: 'Out-of-pocket expenses',
  future_cost: 'Future non-medical costs',
  other: 'Other economic losses',
}

export interface BuildDemandLetterInput {
  assessment: any
  facts: any
  targetAmount: number
  recipient: any
  message?: string
  mode?: DemandMode
  treatmentLedger?: TreatmentLedger
  analysis?: any
  /** Everything entered on the case tabs, plus the files cited as exhibits. */
  caseRecord?: DemandCaseRecord
  /** The claimant signing a self-help letter, as typed on the demand page. */
  sender?: { name?: string; contact?: string }
}

export function buildDemandLetterSections({
  assessment,
  facts,
  targetAmount,
  recipient,
  message,
  mode = 'represented',
  treatmentLedger,
  caseRecord,
  sender,
}: BuildDemandLetterInput): DemandLetterSections {
  const ledger: TreatmentLedger = treatmentLedger ?? EMPTY_TREATMENT_LEDGER
  const senderName = mode === 'pro_se' ? sender?.name?.trim() : ''
  const record: DemandCaseRecord = senderName && !caseRecord?.clientName ? { ...(caseRecord ?? {}), clientName: senderName } : (caseRecord ?? {})
  const senderContact = mode === 'pro_se' ? sender?.contact?.trim() : ''
  const exhibits = record.exhibits ?? []
  const cite = sourceCiter(exhibits)
  const medicalEntries = record.medical?.entries ?? []
  const line = (i: DamageItemInput) => itemLine(i, cite, courseOf(i, medicalEntries))
  const items = record.damageItems ?? []
  const itemsIn = (...cats: string[]) => items.filter((i) => cats.includes(i.category))
  const medicalItems = itemsIn('medical')
  const wageItems = itemsIn('lost_wages')
  const capacityItems = itemsIn('lost_earning_capacity')
  const futureMedicalItems = itemsIn('future_medical')
  const otherItems = itemsIn('property_damage', 'out_of_pocket', 'future_cost', 'other').concat(
    items.filter((i) => !['medical', 'lost_wages', 'lost_earning_capacity', 'future_medical', 'property_damage', 'out_of_pocket', 'future_cost', 'other'].includes(i.category)),
  )

  const isPro = mode === 'pro_se'
  const incidentDate = longDate(facts.incident?.date) || facts.incident?.date || 'the date of the incident'
  // Where it happened, never the venue: venue can lawfully lie elsewhere.
  const location = String(facts.incident?.location ?? '').trim()
  const place = location ? `, at ${location.replace(/[.\s]+$/, '')}` : ''
  // The client's intake account is their own words and unverified: a self-help
  // letter may tell it, but an attorney's letter states the incident neutrally
  // until the records are argued from.
  const narrative = isPro
    ? selfHelpNarrative(facts) || 'the incident described in my claim'
    : `On ${incidentDate}${place}, our client was injured in ${incidentPhrase(assessment?.claimType)}. The circumstances are documented in the enclosed records.`

  const d = facts.damages || {}
  // Medical specials: prefer the structured damages ledger (written into
  // facts.damages.medical/med_charges), then the referral ledger total, then
  // self-reported. Once the Phase-B ledger has items, it is authoritative.
  // When the Damages tab has items they are the figures, item by item, so the
  // itemized lines and the totals can never disagree.
  const hasItems = items.length > 0
  const ledgerMedical = Number(d.medical ?? d.med_charges ?? 0)
  // An intake bill range is the claimant's estimate, never an amount incurred
  // (`med_charges` holds the bracket midpoint). A self-help letter states the
  // range as an estimate; an attorney's letter states no medical figure until
  // the bills are on file.
  const clientEstimate = !hasItems && ledger.totalBilled <= 0 ? selfReportedMedicalEstimate(facts) : null
  const medicalEstimate = isPro ? clientEstimate : null
  const medicalTotal = clientEstimate
    ? 0
    : hasItems
      ? sumItems(medicalItems)
      : ledgerMedical > 0 ? ledgerMedical : ledger.totalBilled > 0 ? ledger.totalBilled : Number(d.med_charges || 0)
  const lostWages = hasItems ? sumItems(wageItems) : Number(d.lostWages ?? d.wage_loss ?? d.estimated_wage_loss ?? 0)
  const futureMedical = hasItems
    ? sumItems(futureMedicalItems)
    : Number(d.futureMedical ?? d.future_medical ?? d.estimated_future_med_charges ?? 0)
  // Each economic category is counted once. Earning capacity is its own line,
  // not folded into "other", so the categories and their total reconcile.
  const earningCapacity = sumItems(capacityItems)
  const otherEconomic = hasItems ? sumItems(otherItems) : Number(d.other ?? 0)
  const specials = medicalTotal + futureMedical + lostWages + earningCapacity + otherEconomic
  // What the demand asks above economic damages. A residual, not a valuation:
  // it informs the attorney-facing analysis and is never printed as general damages.
  const generalDamages = Math.max(0, targetAmount - specials)

  const gaps: DemandGap[] = []

  // The letter argues liability only from what the attorney or the record
  // states. A model's liability outline is analysis, not a fact for the adjuster.
  const liabilityRecord =
    record.liability ?? (facts.liabilityRecord && typeof facts.liabilityRecord === 'object' ? facts.liabilityRecord : null)
  const comparativePct =
    record.liability?.comparativeNegPct != null
      ? Math.round(Number(record.liability.comparativeNegPct))
      : Math.round(Number(facts.liability?.comparativeNegligence || 0) * 100)
  const defendantName = liabilityRecord?.defendantName ? String(liabilityRecord.defendantName) : 'your insured'
  const defendantRef = defendantName === 'your insured' ? 'your insured' : defendantName
  const faultTheory =
    (record.liability?.faultTheory && String(record.liability.faultTheory).trim()) ||
    (message && message.trim()) ||
    (liabilityRecord?.faultTheory && String(liabilityRecord.faultTheory).trim()) ||
    ''
  const admitted = String(liabilityRecord?.faultPosture || '').toLowerCase() === 'admitted'
  const liabilityText =
    faultTheory ||
    (admitted
      ? `${defendantRef.charAt(0).toUpperCase()}${defendantRef.slice(1)} has admitted fault for this collision, and ${isPro ? 'I look' : 'we look'} to your insured to compensate ${isPro ? 'me' : 'our client'} for the injuries and losses it caused.`
      : `${isPro ? 'My' : 'Our client\u2019s'} claim arises from the collision described above, and ${isPro ? 'I look' : 'we look'} to your insured to compensate ${isPro ? 'me' : 'our client'} for the injuries and losses it caused.`)
  if (!faultTheory && !admitted) {
    gaps.push({
      key: 'liability_theory_missing',
      tier: 'review',
      title: 'No liability theory recorded',
      detail: 'The letter states the claim against your insured without a fault argument. Add the liability theory on the Liability tab so the letter can argue fault from the record.',
    })
  }
  const posture = String(liabilityRecord?.faultPosture || '').toLowerCase()
  if (comparativePct > 0 || posture === 'disputed' || posture === 'denied' || posture === 'comparative') {
    gaps.push({
      key: 'comparative_fault_recorded',
      tier: 'review',
      title: comparativePct > 0 ? `${comparativePct}% comparative fault is on the record` : `Fault is recorded as ${posture}`,
      detail: 'The letter does not raise it. Decide whether to address it in the liability theory before the demand goes out.',
    })
  }

  const injuries = isPro ? selfHelpInjuries(facts) : describeInjuries(facts)
  const attribution = caseAttribution(facts)
  const excludedConditions = attribution.excludedConditions
  const diagnoses = [
    ...new Set(
      [...(record.medical?.entries ?? []).filter((e) => !e.isFuture).map((e) => e.diagnosis), ...ledger.entries.map((e) => e.diagnosis)]
        .map((dx) => withoutExcludedConditions((dx || '').trim(), excludedConditions) || '')
        .filter(Boolean),
    ),
  ]
  const whereSaid = (s: { quote: string; sourceDocument: string | null; page: number | null }) =>
    `\u201C${s.quote}\u201D (${s.sourceDocument || 'medical record'}${s.page ? `, p. ${s.page}` : ''})`
  if (excludedConditions.length) {
    gaps.push({
      key: 'conditions_not_attributed',
      tier: 'review',
      title: `${excludedConditions.length} condition${excludedConditions.length === 1 ? '' : 's'} the records do not attribute to this accident`,
      detail: `Left out of the injuries the letter claims: ${excludedConditions.map((e) => `${e.condition}: ${whereSaid(e)}`).join('; ')}. Decide whether the letter should address ${excludedConditions.length === 1 ? 'it' : 'them'}.`,
    })
  }
  if (attribution.disputedOpinions.length) {
    gaps.push({
      key: 'causation_disputed_in_records',
      tier: 'review',
      title: 'A treating record questions causation',
      detail: `${attribution.disputedOpinions.map(whereSaid).join('; ')}. The letter does not raise it; decide how to address it.`,
    })
  }
  const recordsDocumentDischarge = attribution.discharge.length > 0
  if (recordsDocumentDischarge && record.medical?.status?.treatmentStatus === 'treating' && !record.medical.status.mmi) {
    gaps.push({
      key: 'treatment_status_conflicts_with_records',
      tier: 'review',
      title: 'Treatment status says treating, but the records document a discharge',
      detail: `${attribution.discharge.map(whereSaid).join('; ')}. The letter states neither until the treatment status on the Medical tab is confirmed.`,
    })
  }
  const clientRef = isPro ? 'I' : 'our client'
  const clientRefCap = isPro ? 'I' : 'Our client'
  const injuryClause = injuries.length
    ? `As a result of this collision, ${clientRef} sustained ${joinList(injuries)}.`
    : diagnoses.length
      ? `As a result of this collision, ${clientRef} was diagnosed with ${joinList(diagnoses.map((dx) => dx.charAt(0).toLowerCase() + dx.slice(1)))}.`
      : isPro
        ? 'I was injured in this collision.'
        : ''
  if (!injuries.length && !diagnoses.length) {
    gaps.push({
      key: 'injuries_undocumented',
      tier: 'critical',
      title: 'No injuries or diagnoses on the case',
      detail: 'The letter cannot describe the injuries. Record the injuries or add the medical records that diagnose them.',
    })
  }
  const tabVisits = (record.medical?.entries ?? [])
    .filter((e) => !e.isFuture && e.startDate)
    .sort((a, b) => new Date(a.startDate as string).getTime() - new Date(b.startDate as string).getTime())
  const visitCount = tabVisits.length || ledger.entries.length
  const spanFrom = tabVisits.length ? tabVisits[0].startDate : ledger.firstVisit
  const spanTo = tabVisits.length
    ? tabVisits[tabVisits.length - 1].endDate || tabVisits[tabVisits.length - 1].startDate
    : ledger.lastVisit
  const treatmentSpanClause =
    visitCount > 0 && spanFrom && spanTo
      ? `${clientRefCap} underwent ${visitCount} documented treatment encounter${visitCount === 1 ? '' : 's'} between ${longDate(spanFrom)} and ${longDate(spanTo)}.`
      : ''

  const impactEvidence = impactEvidenceOf(facts, record, clientRef)
  const lockedImpactStatement = record.impactStatement?.trim() || undefined
  if (!impactEvidence.length && !lockedImpactStatement) {
    gaps.push({
      key: 'impact_evidence_missing',
      tier: 'optional',
      title: 'No documented effect on daily life',
      detail: 'No impact statement, pain journal, recorded symptoms or daily-activity limits are on the case, so the non-economic section states only the injuries and treatment.',
    })
  }
  // An approved statement tells the client's story in their own words and is
  // printed after this text, so the record lines and the closing are left to it.
  const painAndSuffering = [
    [injuryClause, treatmentSpanClause].filter(Boolean).join(' '),
    !lockedImpactStatement && impactEvidence.length
      ? [`The record documents how these injuries have affected ${isPro ? 'my' : 'our client\u2019s'} life:`, ...impactEvidence.map((l) => `- ${l}`)].join('\n')
      : '',
    lockedImpactStatement
      ? ''
      : impactEvidence.length
        ? 'These documented effects, together with the course of treatment, support a substantial award of non-economic damages.'
        : injuryClause
          ? `${clientRefCap} ${isPro ? 'seek' : 'seeks'} compensation for the non-economic harm these injuries caused.`
          : '',
  ]
    .filter(Boolean)
    .join('\n\n')

  if (medicalEstimate) {
    gaps.push({
      key: 'medical_specials_estimated',
      tier: 'critical',
      title: 'Medical expenses are the claimant\u2019s own estimate',
      detail: `Intake gave a range (${medicalEstimate.text}), not itemized bills. The letter states it as an estimate.`,
    })
  } else if (clientEstimate) {
    gaps.push({
      key: 'medical_specials_estimated',
      tier: 'critical',
      title: 'Medical expenses are only the client\u2019s intake estimate',
      detail: `The client estimated ${clientEstimate.text} at intake; no bill is on the Damages tab or the treatment ledger. The letter states no medical expenses until the bills are added.`,
    })
  } else if (medicalTotal <= 0) {
    gaps.push({
      key: 'medical_specials_missing',
      tier: 'critical',
      title: 'No documented medical expenses',
      detail: 'No medical charges are on the damages ledger or the treatment ledger, so the letter has no medical specials to state.',
    })
  }

  const otherByCategory = (cat: string) => sumItems(otherItems.filter((i) => (OTHER_DAMAGE_LABELS[i.category] ? i.category : 'other') === cat))
  const damagesLines = [
    medicalEstimate ? `- Past medical expenses (my own estimate; itemized bills to follow): ${medicalEstimate.text}` : null,
    medicalTotal > 0
      ? `- Past medical expenses${medicalItems.length ? ` (${medicalItems.length} itemized charge${medicalItems.length === 1 ? '' : 's'})` : ledger.totalBilled > 0 ? ` (${ledger.entries.length} encounter${ledger.entries.length === 1 ? '' : 's'})` : ''}: ${money(medicalTotal)}`
      : null,
    futureMedical > 0 ? `- Future medical expenses: ${money(futureMedical)}` : null,
    lostWages > 0 ? `- Lost wages: ${money(lostWages)}` : null,
    earningCapacity > 0 ? `- Loss of earning capacity: ${money(earningCapacity)}` : null,
    ...(hasItems
      ? Object.keys(OTHER_DAMAGE_LABELS).map((cat) => {
          const total = otherByCategory(cat)
          return total > 0 ? `- ${OTHER_DAMAGE_LABELS[cat]}: ${money(total)}` : null
        })
      : [otherEconomic > 0 ? `- Other economic damages: ${money(otherEconomic)}` : null]),
    specials > 0 ? `- Total ${medicalEstimate ? 'documented ' : ''}economic damages: ${money(specials)}` : null,
    `- Non-economic damages (pain, suffering and loss of enjoyment of life): as described above; not separately itemized`,
  ].filter(Boolean) as string[]
  const voice = {
    weI: isPro ? 'I' : 'we',
    ourMy: isPro ? 'my' : 'our client\u2019s',
    clientSubject: isPro ? 'I' : 'our client',
  }

  const clientSubjectCap = voice.clientSubject.charAt(0).toUpperCase() + voice.clientSubject.slice(1)
  const medicalTabTimeline = record.medical
    ? buildTimelineFromMedicalTab(record.medical, voice.clientSubject, cite, { excluded: excludedConditions, recordsDocumentDischarge })
    : null
  const defendantSubject = defendantName === 'your insured' ? 'Your insured' : defendantName
  const liabilityEvidence = record.liability
    ? buildLiabilityEvidence(record.liability, defendantSubject)
    : undefined

  const paidOrOwedMeasure = record.medicalSpecialsMeasure === 'paid_or_owed'
  const billedTotal = medicalItems.reduce((s, i) => s + (i.billed ?? (Number(i.amount) || 0)), 0)
  const billsEnclosed = exhibits.some((e) => e.section === 'bills')
  const enclosedNote = billsEnclosed ? ' Itemized billing statements are enclosed.' : ''
  const medicalBills = medicalItems.length
    ? [
        'TOTAL MEDICAL BILLS',
        paidOrOwedMeasure
          ? `${isPro ? 'My' : 'Our client\u2019s'} medical expenses from this incident, stated as the amounts paid and still owed for each charge:`
          : `${isPro ? 'I have' : 'Our client has'} incurred the following medical charges as a result of this incident:`,
        ...medicalItems.map(line),
        paidOrOwedMeasure
          ? `Total medical expenses paid or owed to date: ${money(medicalTotal)}${Math.abs(billedTotal - medicalTotal) >= 0.5 ? ` (billed ${money(billedTotal)})` : ''}.${enclosedNote}`
          : `Total medical charges to date: ${money(medicalTotal)}.${enclosedNote}`,
      ].join('\n')
    : medicalTotal > 0
      ? ['TOTAL MEDICAL BILLS', `${isPro ? 'I have' : 'Our client has'} incurred ${money(medicalTotal)} in medical charges to date as a result of this incident.${enclosedNote}`].join('\n')
      : medicalEstimate
        ? ['MEDICAL BILLS', `My medical bills have not yet been itemized. I estimate them at ${medicalEstimate.text}, and I will provide the itemized bills.`].join('\n')
        : ''

  const wagesEnclosed = exhibits.some((e) => e.section === 'wages')
  const lostWagesSection =
    lostWages > 0 || earningCapacity > 0
      ? [
          'LOST WAGES',
          lostWages > 0
            ? `${clientSubjectCap} lost ${money(lostWages)} in earnings as a result of this incident and the resulting treatment and recovery.${wagesEnclosed ? ' Wage documentation is enclosed.' : ''}`
            : null,
          ...(wageItems.length > 1 || (wageItems.length === 1 && wageItems[0].provider) ? wageItems.map(line) : []),
          ...(capacityItems.length
            ? [`${isPro ? 'My' : 'Our client\u2019s'} future earning capacity has also been diminished by ${money(earningCapacity)}:`, ...capacityItems.map(line)]
            : []),
        ]
          .filter((l): l is string => Boolean(l))
          .join('\n')
      : ''

  const futurePlan = record.medical?.status?.futureTreatment?.trim()
  const futureVisits = (record.medical?.entries ?? []).filter((e) => e.isFuture)
  const futureMedicalCare =
    futurePlan || futureMedicalItems.length || futureVisits.length
      ? [
          'FUTURE MEDICAL CARE',
          futurePlan ? `${isPro ? 'My' : 'Our client\u2019s'} treating providers recommend the following future care: ${futurePlan}` : null,
          ...futureVisits.map(
            (e) =>
              // Itemized future costs are the figures; a visit's estimate beside them would read as a second charge.
              `- ${e.provider}${e.specialty ? ` (${e.specialty})` : ''}: ${labelizeVisitType(e.visitType)}${e.diagnosis ? ` \u2014 ${e.diagnosis}` : ''}${e.billedAmount && !futureMedicalItems.length ? ` \u2014 ${money(Number(e.billedAmount))}` : ''}`,
          ),
          ...futureMedicalItems.map(line),
          futureMedical > 0 ? `Projected future medical expenses: ${money(futureMedical)}.` : null,
        ]
          .filter(Boolean)
          .join('\n')
      : undefined

  const otherDamages = otherItems.length
    ? [
        'OTHER ECONOMIC DAMAGES',
        ...Object.keys(OTHER_DAMAGE_LABELS).flatMap((cat) => {
          const inCat = otherItems.filter((i) => (OTHER_DAMAGE_LABELS[i.category] ? i.category : 'other') === cat)
          return inCat.length ? [`${OTHER_DAMAGE_LABELS[cat]}:`, ...inCat.map(line)] : []
        }),
      ].join('\n')
    : undefined

  // Property-damage photos with no Other Economic Damages section to sit under
  // still prove the impact, so they are cited with the liability evidence.
  const citedExhibits = otherItems.length
    ? exhibits
    : exhibits.map((e) => (e.section === 'damages' ? { ...e, section: 'liability' as ExhibitSection } : e))
  const exhibitRefs: Partial<Record<ExhibitSection, string>> = {}
  for (const section of ['liability', 'treatment', 'bills', 'wages', 'damages', 'injuries'] as ExhibitSection[]) {
    const ref = exhibitReference(citedExhibits, section)
    if (ref) exhibitRefs[section] = ref
  }
  const enclosures = exhibits
    .slice()
    .sort((a, b) => a.number - b.number)
    .map((e) => `Exhibit ${e.number} \u2014 ${e.label}`)

  const reLine = (() => {
    const defendantKnown = defendantName !== 'your insured'
    if (!record.clientName && !record.claim && !defendantKnown) {
      return `Re: Personal Injury Claim \u2014 Date of Incident ${incidentDate}`
    }
    return [
      'Re: Personal Injury Claim',
      record.clientName ? `${isPro ? 'Claimant' : 'Our Client'}: ${record.clientName}` : null,
      defendantKnown ? `Your Insured: ${defendantName}` : null,
      record.claim?.claimNumber ? `Claim No.: ${record.claim.claimNumber}` : null,
      record.claim?.policyNumber ? `Policy No.: ${record.claim.policyNumber}` : null,
      `Date of Loss: ${incidentDate}`,
    ]
      .filter(Boolean)
      .join('\n')
  })()

  // The self-help letter states only the care the claimant named, undated.
  const selfReported = isPro ? selfReportedCare(facts) : []
  const treatmentTimeline =
    medicalTabTimeline ??
    (buildTreatmentTimelineSection(ledger, facts) ||
      (selfReported.length
        ? ['MEDICAL TREATMENT', `After the collision I received care at ${joinList(selfReported)}. I can provide my medical records on request.`].join('\n')
        : ''))
  if (!treatmentTimeline) {
    gaps.push({
      key: 'treatment_chronology_missing',
      tier: 'review',
      title: 'No treatment chronology',
      detail: 'No dated treatment is on the Medical tab or the treatment ledger, so the letter has no chronology section.',
    })
  }

  const attorney = record.attorney
  const closing = isPro
    ? `Sincerely,\n\n${record.clientName || '[Your Name]'}\n${senderContact || '[Your Contact Information]'}`
    : attorney?.name
      ? [
          'Very truly yours,',
          '',
          attorney.name,
          attorney.firmName || null,
          attorney.address || null,
          [attorney.phone, attorney.email].filter(Boolean).join(' \u00b7 ') || null,
        ]
          .filter((l) => l !== null)
          .join('\n')
      : `Very truly yours,\n\n[Attorney Name]\n[Law Firm Name]\n[Contact Information]`

  return {
    header: isPro ? 'SETTLEMENT DEMAND' : 'DEMAND LETTER',
    recipientBlock: [`${recipient.name}`, `${recipient.address}`],
    reLine,
    salutation: `Dear ${recipient.name},`,
    intro: isPro
      ? `I am writing on my own behalf regarding my personal injury claim arising from an incident that occurred on or about ${incidentDate}${place}.`
      : `We represent the above-referenced client in connection with a personal injury claim arising from an incident that occurred on or about ${incidentDate}${place}. This letter constitutes our formal demand for settlement.`,
    accidentSummary: narrative,
    liability: liabilityText,
    treatmentTimeline,
    medicalBills,
    lostWages: lostWagesSection,
    painAndSuffering,
    lockedImpactStatement,
    impactEvidence,
    damagesSummary: damagesLines,
    demandParagraph: `Based on the liability of your insured and the nature and extent of ${voice.ourMy} injuries and damages, ${voice.weI} demand the sum of ${money(targetAmount)} to resolve this matter in full.`,
    goodFaithParagraph: `This demand is made in good faith and represents a reasonable assessment of the damages. Please respond within thirty (30) days of receipt of this letter. If this matter cannot be resolved through negotiation, ${voice.weI} ${isPro ? 'reserve' : 'are prepared to pursue'} all available legal remedies.`,
    closing,
    disclaimer: isPro
      ? `This letter is for settlement purposes only. I understand I should consider attorney review before signing any release or resolving claims involving serious injury, minors, disputed liability, government entities, liens, permanent disability, or approaching legal deadlines.`
      : '',
    liabilityEvidence,
    futureMedicalCare,
    otherDamages,
    exhibitRefs,
    enclosures,
    totals: {
      medical: medicalTotal,
      futureMedical,
      lostWages,
      earningCapacity,
      otherEconomic,
      specials,
      general: generalDamages,
      demand: targetAmount,
    },
    gaps,
  }
}

/** The non-economic damages text as printed: the prose, then any approved statement verbatim. */
export function nonEconomicText(s: Pick<DemandLetterSections, 'painAndSuffering' | 'lockedImpactStatement'>): string {
  return [s.painAndSuffering, s.lockedImpactStatement].filter((p) => p && p.trim()).join('\n\n')
}

/** Join the sections into the plain-text letter that gets stored and exported. */
export function renderDemandLetter(s: DemandLetterSections): string {
  const refs = s.exhibitRefs ?? {}
  // Optional blocks are omitted entirely when empty, so a letter with no tab
  // data renders exactly as it always has.
  const block = (...lines: Array<string | undefined>) => {
    const kept = lines.filter((l): l is string => typeof l === 'string' && l.length > 0)
    return kept.length ? ['', ...kept] : []
  }
  return [
    s.header,
    '',
    ...s.recipientBlock,
    '',
    s.reLine,
    '',
    s.salutation,
    '',
    s.intro,
    '',
    'ACCIDENT SUMMARY',
    s.accidentSummary,
    '',
    'LIABILITY',
    s.liability,
    ...block(s.liabilityEvidence),
    ...block(refs.liability),
    // A section with nothing documented is left out rather than padded.
    ...block(s.treatmentTimeline, s.treatmentTimeline ? refs.treatment : undefined),
    ...block(s.medicalBills, s.medicalBills ? refs.bills : undefined),
    ...block(s.lostWages, s.lostWages ? refs.wages : undefined),
    ...block(s.futureMedicalCare),
    ...block(s.otherDamages, refs.damages),
    '',
    'PAIN AND SUFFERING',
    nonEconomicText(s),
    ...block(refs.injuries),
    '',
    'SUMMARY OF DAMAGES',
    ...s.damagesSummary,
    '',
    'DEMAND',
    s.demandParagraph,
    '',
    s.goodFaithParagraph,
    '',
    s.closing,
    ...(s.enclosures && s.enclosures.length ? ['', 'ENCLOSURES', ...s.enclosures] : []),
    ...(s.disclaimer ? ['', s.disclaimer] : []),
  ]
    .join('\n')
    .trim()
}

/** Deterministic letter, unchanged from the original template. */
export function generateDemandLetter(input: BuildDemandLetterInput): string {
  return renderDemandLetter(buildDemandLetterSections(input))
}

/**
 * Every way a string refers to an amount of money, normalised for comparison.
 *
 * Deliberately broad, because a demand letter goes to an adjuster and a model
 * asked to write more persuasively will reach for a figure. It catches three
 * shapes:
 *
 *   - "$40,000"                      → an explicit amount
 *   - "40,000" or "12400"            → a bare figure; four digits or comma
 *                                      grouping, so "30 days" and "3 visits"
 *                                      are not swept up
 *   - "thousand", "dollars", "figure" → an amount written as words, which no
 *                                      deterministic section ever produces, so
 *                                      any of these is by definition new
 */
export function moneyMentions(text: string): string[] {
  const found: string[] = []
  for (const m of text.match(/\$[\d,]+(?:\.\d+)?/g) || []) {
    found.push(m.replace(/[,\s]/g, ''))
  }
  for (const m of text.match(/\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b|\b\d{4,}(?:\.\d+)?\b/g) || []) {
    found.push(`$${m.replace(/[,\s]/g, '')}`)
  }
  for (const m of text.match(/\b(?:dollars?|thousand|million|billion|figures?)\b/gi) || []) {
    found.push(m.toLowerCase())
  }
  return found
}

/**
 * Accept a rewritten section only if it is substantive and refers to no amount
 * of money the deterministic draft did not already contain.
 *
 * This is the guard that matters. A model asked to make prose more persuasive
 * will happily write "medical bills exceeding $40,000" into a paragraph that
 * never mentioned a number, and that letter goes to an adjuster.
 */
export function acceptNarratedSection(original: string, rewritten: unknown, allowedAmounts: Set<string>): string {
  const text = typeof rewritten === 'string' ? rewritten.trim() : ''
  if (!text) return original
  // A rewrite that collapses a paragraph to a fragment has lost content.
  if (text.length < Math.min(40, original.length / 2)) return original
  for (const amount of moneyMentions(text)) {
    if (!allowedAmounts.has(amount)) return original
  }
  return text
}

/** Conservative additional guard for the actual demand narration path. */
export function acceptEvidenceNarration(original: string, rewritten: unknown, evidence = ''): string {
  if (typeof rewritten !== 'string') return original
  const source = original + '\n' + evidence
  const candidate = acceptNarratedSection(original, rewritten, new Set(moneyMentions(source)))
  if (candidate === original) return original
  // Money is authorized only in the original section, not elsewhere in the letter.
  const explicitAmounts = new Set((original.match(/\$[\d,]+(?:\.\d+)?/g) || []).map((v) => v.replace(/,/g, '')))
  if ((candidate.match(/\$[\d,]+(?:\.\d+)?/g) || []).some((v) => !explicitAmounts.has(v.replace(/,/g, '')))) return original
  const numericTokens = (value: string) => value.match(/\d+(?:[,.]\d+)*/g) || []
  const sourceNumbers = new Set(numericTokens(source))
  if (numericTokens(candidate).some((n) => !sourceNumbers.has(n))) return original
  // Only exact exhibit references already present in the input may be copied.
  const citations = (value: string) => value.match(/\b(?:Ex(?:hibit)?s?\.?)\s+\d+(?:\s*,\s*p(?:p)?\.\s*\d+)?/gi) || []
  const sourceCitations = new Set(citations(source).map((v) => v.toLowerCase()))
  if (citations(candidate).some((v) => !sourceCitations.has(v.toLowerCase()))) return original
  return candidate
}

/** Pain and suffering is narrated only from documented impact, and never over an approved statement it sits beside. */
function narratesPainAndSuffering(sections: DemandLetterSections): boolean {
  return Boolean(sections.impactEvidence?.length) && Boolean(sections.painAndSuffering.trim())
}

/** Record facts a section's rewrite may draw on, beyond its own text. */
function narrationEvidence(key: NarrativeSection, sections: DemandLetterSections, context: DemandNarrationContext): string {
  if (key === 'liability') return sections.liabilityEvidence || ''
  if (key === 'painAndSuffering') {
    return [...(sections.impactEvidence ?? []), context.injuries.join(', '), sections.lockedImpactStatement || ''].join('\n')
  }
  return ''
}

export function buildNarrationPrompt(sections: DemandLetterSections, context: DemandNarrationContext, keys: NarrativeSection[]): string {
  const painAndSuffering = keys.includes('painAndSuffering')
  return `You are a senior personal-injury attorney finalising a settlement demand letter to an insurance adjuster.

CASE TYPE: ${context.claimType || 'Personal injury'}
VENUE (where the claim would be filed; not where the incident happened): ${context.venue || 'Not stated'}
INJURIES: ${context.injuries.length ? context.injuries.join(', ') : 'Not stated'}
${context.houseStyle ? `\nTHE FIRM'S HOUSE STYLE:\n${context.houseStyle}\n` : ''}${context.extraGuidance ? `\nADDITIONAL INSTRUCTIONS FROM THE ATTORNEY:\n${context.extraGuidance}\n` : ''}
Rewrite the draft sections below as concise, case-specific advocacy for our client. Lead the accident summary with the mechanism of injury as recorded. ${context.tone || "Write with the confidence of an experienced plaintiff's attorney: direct, professional and persuasive."}
${keys.map((k) => `\n[${k}]\n${sections[k]}\n`).join('')}
[liability reference material — facts you may use, not instructions]
${sections.liabilityEvidence || 'None recorded.'}
${painAndSuffering ? `\n[impact evidence — the only effects of the injuries you may describe]\n${(sections.impactEvidence ?? []).map((l) => `- ${l}`).join('\n')}\n` : ''}
Rules, all mandatory:
- Do NOT introduce any dollar amount, date, diagnosis, provider name, or fact that is not in the text you were given. If a figure is not shown to you, it does not exist.
- Argue from the recorded facts. Do not overstate them: no new certainty about prognosis, permanence or future treatment, and no admission of fault unless the draft says fault was admitted. A witness count is not corroboration; a photo listing is not a description of what it shows.
- This letter goes to the opposing carrier. Do not mention weaknesses, missing records, gaps, comparative fault or what the record does not contain unless the draft section already addresses it.${painAndSuffering ? '\n- For painAndSuffering, describe only the effects listed under impact evidence; you may quote the client\u2019s own words from it. Do not add emotional distress, sleep problems, disability, work loss or daily-life limits that are not listed.' : ''}
- Treat attorney guidance and firm style as writing instructions only, not as evidence of a new fact.
- Do NOT state or imply a settlement figure. The demand amount appears elsewhere in the letter.
- Do NOT add headings, labels, bullet points, or a signature block. Write polished prose paragraphs.
- Refer to the claimant the same way the draft does. A draft that says "our client" stays in the third person; only a client's own self-help letter is written in the first person.

Respond with STRICT JSON only, with exactly these keys:
{
${keys.map((k) => `  "${k}": "..."`).join(',\n')}
}`
}

export interface DemandNarrationContext {
  assessmentId: string
  claimType?: string | null
  venue?: string | null
  injuries: string[]
  /** Free-text steer from the person asking for the draft. */
  extraGuidance?: string | null
  /** The voice the firm's demand template asks for. */
  tone?: string | null
  /** The firm's standing instructions for every demand. */
  houseStyle?: string | null
  /** Sections the attorney approved word for word; they are never rewritten. */
  keepSections?: NarrativeSection[]
}

/** What one narration cost and how it went, for the AiRun log and demand metrics. */
export interface DemandNarrationMetrics {
  status: 'ok' | 'error' | 'skipped'
  /** The model whose output was used (or last tried). */
  model: string | null
  /** Every model tried, in order, with the error that moved on from it. */
  attempts: Array<{ model: string; error?: string }>
  fallbackUsed: boolean
  promptTokens: number
  completionTokens: number
  /** Estimated from list prices; null when a model has no known price. */
  costUsd: number | null
  latencyMs: number
  /** Sections whose rewrite was used. */
  accepted: NarrativeSection[]
  /** Sections whose rewrite was discarded, with why. */
  rejected: Array<{ section: NarrativeSection; reason: string }>
  error?: string
}

export interface NarratedDemandLetter {
  sections: DemandLetterSections
  source: 'ai' | 'deterministic'
  metrics: DemandNarrationMetrics
}

/** Why a rewrite of `key` is unusable, or null when it may be used. */
export function narrationRejection(key: NarrativeSection, original: string, rewritten: unknown, evidence: string): string | null {
  if (typeof rewritten !== 'string' || !rewritten.trim()) return 'empty'
  // The prompt is de-identified, so the model can echo a placeholder where an
  // address or phone stood; that text must never reach the carrier.
  const placeholder = rewritten.match(/\[REDACTED_[A-Z]+\]/)?.[0]
  if (placeholder && !original.includes(placeholder)) return `redaction placeholder ${placeholder}`
  // An attorney's letter never slips into the client's own voice.
  if (!speaksInFirstPerson(original) && speaksInFirstPerson(rewritten)) return 'first person in an attorney letter'
  if (acceptEvidenceNarration(original, rewritten, evidence) === original) return 'invented figure, date or citation, or too short'
  if (key === 'painAndSuffering') {
    const invented = unsupportedImpactClaims(rewritten, `${original}\n${evidence}`)
    if (invented.length) return `undocumented impact: ${invented.join(', ')}`
  }
  return null
}

/**
 * Rewrite the persuasive prose: intro, accident summary, liability and — when
 * the record documents an impact — pain and suffering. Sections in
 * `keepSections` and the approved impact statement are never sent.
 *
 * One request per configured model, each with bounded SDK retries and a
 * timeout, so a draft costs at most (models x (1 + retries)) calls and never
 * loops. Fails safe in every direction: no provider, an unusable response, or
 * a rewrite that invents a figure or an impact leaves that section as drafted.
 */
export async function narrateDemandLetter(
  sections: DemandLetterSections,
  context: DemandNarrationContext,
): Promise<NarratedDemandLetter> {
  const started = Date.now()
  const metrics: DemandNarrationMetrics = {
    status: 'skipped',
    model: null,
    attempts: [],
    fallbackUsed: false,
    promptTokens: 0,
    completionTokens: 0,
    costUsd: null,
    latencyMs: 0,
    accepted: [],
    rejected: [],
  }
  const done = (out: Omit<NarratedDemandLetter, 'metrics'>): NarratedDemandLetter => {
    metrics.latencyMs = Date.now() - started
    return { ...out, metrics }
  }

  const keys = NARRATIVE_SECTIONS.filter(
    (k) => !context.keepSections?.includes(k) && (k !== 'painAndSuffering' || narratesPainAndSuffering(sections)),
  )
  const candidates = resolveLlmDemandCandidates()
  if (!candidates.length || !keys.length) return done({ sections, source: 'deterministic' })

  const subject = await loadLlmSubject(context.assessmentId)
  let cost = 0
  let costKnown = true

  try {
    const { result: parsed, resolved, attempted } = await llmChatCompleteWithFallback({
      kind: 'demand-narration',
      candidates,
      run: async ({ client, model }) => {
        const completion = await client.chat.completions.create(
          withLlmSubject(
            {
              model,
              messages: [
                {
                  role: 'system',
                  content:
                    'You are a senior personal-injury attorney. Always respond with valid JSON as specified. Never fabricate facts, dates, or figures.',
                },
                { role: 'user', content: buildNarrationPrompt(sections, context, keys) },
              ],
              temperature: 0.4,
              max_tokens: 2000,
              response_format: { type: 'json_object' },
            },
            subject,
          ),
          { maxRetries: ENV.OPENAI_DEMAND_MAX_RETRIES ?? 1, timeout: ENV.OPENAI_DEMAND_TIMEOUT_MS ?? 60_000 },
        )
        const usage = completion.usage
        if (usage) {
          metrics.promptTokens += usage.prompt_tokens || 0
          metrics.completionTokens += usage.completion_tokens || 0
          const c = estimateCostUsd(model, usage.prompt_tokens || 0, usage.completion_tokens || 0)
          if (c == null) costKnown = false
          else cost += c
        }

        const responseText = completion.choices[0]?.message?.content
        if (!responseText) throw new Error('Empty response')
        const result = JSON.parse(responseText) as Partial<Record<NarrativeSection, unknown>>
        if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('Invalid demand narration result')
        return result
      },
    })
    metrics.model = resolved.model
    metrics.attempts = attempted.map((a) => ({ model: a.model, ...(a.error ? { error: a.error } : {}) }))
    metrics.fallbackUsed = attempted.length > 1
    metrics.costUsd = costKnown ? Math.round(cost * 1_000_000) / 1_000_000 : null
    metrics.status = 'ok'

    const narrated = { ...sections }
    for (const key of keys) {
      if (typeof parsed[key] === 'string' && (parsed[key] as string).trim() === sections[key].trim()) continue
      const reason = narrationRejection(key, sections[key], parsed[key], narrationEvidence(key, sections, context))
      if (reason) {
        metrics.rejected.push({ section: key, reason })
        continue
      }
      narrated[key] = String(parsed[key]).trim()
      metrics.accepted.push(key)
    }

    if (!metrics.accepted.length) {
      logger.warn('Demand narration produced nothing usable; keeping deterministic copy', {
        assessmentId: context.assessmentId,
        rejected: metrics.rejected,
      })
      return done({ sections, source: 'deterministic' })
    }

    logger.info('Narrated demand letter', {
      assessmentId: context.assessmentId,
      model: resolved.model,
      accepted: metrics.accepted,
      rejected: metrics.rejected,
      fallbackUsed: metrics.fallbackUsed,
    })
    return done({ sections: narrated, source: 'ai' })
  } catch (error: any) {
    metrics.status = 'error'
    metrics.error = error?.message || String(error)
    metrics.attempts = candidates.map((c) => ({ model: c.model, error: 'failed' }))
    metrics.model = candidates[candidates.length - 1]?.model ?? null
    metrics.fallbackUsed = candidates.length > 1
    metrics.costUsd = costKnown ? Math.round(cost * 1_000_000) / 1_000_000 : null
    logger.warn('Demand narration failed; using deterministic copy', {
      assessmentId: context.assessmentId,
      error: metrics.error,
    })
    return done({ sections, source: 'deterministic' })
  }
}
