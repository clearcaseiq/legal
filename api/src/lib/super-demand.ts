/**
 * ClearCaseIQ Super Demand™: the 17-section settlement demand package, plus the
 * attorney-only Demand Intelligence that sits beside it.
 *
 * Two outputs from one record, deliberately kept apart:
 *
 *   - The letter goes to the carrier. It is rendered from the same
 *     `DemandLetterSections` as the standard demand, so every figure still
 *     comes from the case record and the narration guard still applies; this
 *     module only decides the order, headings and framing.
 *   - The intelligence never leaves the firm. It scores readiness, lays out the
 *     valuation, names the weaknesses an adjuster will press on, grades how
 *     well each statement in the letter is supported, and checks the package
 *     for the mistakes that get a demand discounted. The approval gate on top
 *     of it is what an attorney signs before the letter can be finalized.
 */
import {
  describeInjuries,
  moneyMentions,
  nonEconomicText,
  sourceCiter,
  type DemandCaseRecord,
  type DemandExhibit,
  type DemandLetterSections,
  type DemandTotals,
  type ExhibitSection,
  type TreatmentLedger,
} from './demand-letter'
import {
  DEFAULT_RESOLVED_STYLE,
  SHOWN_WHEN_CLAIMED,
  fillMergeTokens,
  romanNumeral,
  type DemandSectionKey,
  type ResolvedDemandStyle,
} from './demand-style'
import { venueLabel } from './venue-consistency'
import { caseAttribution, withoutExcludedConditions } from './clinical-attribution'
import { citableFacts, citeFact, normalizeForMatch, storedSourcePages, type BriefFact, type EvidenceBrief } from './demand-evidence-brief'
import { scanMaterialEvidence } from './demand-material-evidence'
import type { BriefDraft } from './demand-brief-draft'
import { CLINICAL_EVENT_LABELS, classifyClinicalEvents, type ClinicalTimeline } from './demand-clinical-events'
import { formatUsd, wageBreakdownFromFiles } from './demand-wage-loss'
import { detectSyntheticMarkers } from './medical-text-hygiene'

export const SUPER_DEMAND_TEMPLATE = 'super'

export const SUPER_DEMAND_TITLE = 'CLEARCASEIQ SUPER DEMAND\u2122'
/** Says what the document is, not that anyone has approved it: a draft carries this too. */
export const SUPER_DEMAND_SUBTITLE = 'Settlement Demand'
/** The legend for a California venue. */
export const SUPER_DEMAND_CONFIDENTIAL =
  'CONFIDENTIAL SETTLEMENT COMMUNICATION \u2014 FOR SETTLEMENT PURPOSES ONLY (Fed. R. Evid. 408; Cal. Evid. Code \u00a7\u00a7 1152, 1154)'
/** The legend anywhere else: no state's code is named for a venue it does not govern. */
export const SUPER_DEMAND_CONFIDENTIAL_GENERAL =
  'CONFIDENTIAL SETTLEMENT COMMUNICATION \u2014 FOR SETTLEMENT PURPOSES ONLY (Fed. R. Evid. 408 and applicable state law)'
/** As printed on letters drafted before the legend was made venue-specific. */
export const SUPER_DEMAND_CONFIDENTIAL_LEGACY =
  'CONFIDENTIAL SETTLEMENT COMMUNICATION \u2014 FOR SETTLEMENT PURPOSES ONLY (Fed. R. Evid. 408; Cal. Evid. Code \u00a7\u00a7 1152, 1154 and state equivalents)'
export const CONFIDENTIALITY_LEGENDS = [SUPER_DEMAND_CONFIDENTIAL, SUPER_DEMAND_CONFIDENTIAL_GENERAL, SUPER_DEMAND_CONFIDENTIAL_LEGACY]
/** Subtitles earlier letters carried; still styled as the subtitle when exported. */
export const SUPER_DEMAND_SUBTITLES = [SUPER_DEMAND_SUBTITLE, 'Attorney-Reviewed Settlement Demand Package']

export function confidentialityLegend(venueState: string | null | undefined): string {
  return /^(ca|california)$/i.test(String(venueState ?? '').trim()) ? SUPER_DEMAND_CONFIDENTIAL : SUPER_DEMAND_CONFIDENTIAL_GENERAL
}

/** An appendix heading, e.g. "APPENDIX A \u2014 TREATMENT CHRONOLOGY". */
export const APPENDIX_HEADING = /^APPENDIX [A-Z] \u2014 [^a-z]+$/

/**
 * A table in the stored letter: "| a | b |" rows, the second row a "|---|"
 * rule. The plain text reads as a table, and the Word and PDF exports draw it
 * as one.
 */
export function pipeTable(header: string[], rows: string[][]): string[] {
  const cell = (s: string) => String(s ?? '').replace(/\|/g, '/').replace(/\s+/g, ' ').trim()
  return [`| ${header.map(cell).join(' | ')} |`, `|${header.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.map(cell).join(' | ')} |`)]
}

export const PIPE_ROW = /^\|.*\|$/
export const PIPE_RULE = /^\|(?:\s*:?-{3,}:?\s*\|)+$/

/** The cells of a "| a | b |" row. */
export function pipeCells(line: string): string[] {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim())
}

export const SUPER_DEMAND_SECTION_HEADINGS = [
  'I. INTRODUCTION',
  'II. CLAIM INFORMATION',
  'III. EXECUTIVE SUMMARY',
  'IV. STATEMENT OF FACTS',
  'V. LIABILITY ANALYSIS',
  'VI. EVIDENCE SUPPORTING LIABILITY',
  'VII. INJURIES AND DIAGNOSES',
  'VIII. MEDICAL TREATMENT',
  'IX. MEDICAL SPECIALS',
  'X. FUTURE MEDICAL CARE',
  'XI. LOST WAGES AND EARNING CAPACITY',
  'XII. OTHER ECONOMIC DAMAGES',
  'XIII. NON-ECONOMIC DAMAGES',
  'XIV. SUMMARY OF DAMAGES',
  'XV. SETTLEMENT DEMAND',
  'XVI. RESPONSE AND RESERVATION OF RIGHTS',
  'XVII. ENCLOSURE INDEX',
] as const

export const ENCLOSURE_GROUP_ORDER = ['Liability', 'Medical Records', 'Damages', 'Additional Evidence'] as const
export type EnclosureGroup = (typeof ENCLOSURE_GROUP_ORDER)[number]

export const GROUP_FOR_SECTION: Record<ExhibitSection, EnclosureGroup> = {
  liability: 'Liability',
  treatment: 'Medical Records',
  bills: 'Damages',
  wages: 'Damages',
  damages: 'Damages',
  injuries: 'Additional Evidence',
  other: 'Additional Evidence',
}

/** Text that means a section is still waiting on the record. */
export const PLACEHOLDER_PATTERNS = [
  /to be documented/i,
  /being compiled/i,
  /\[attorney name\]/i,
  /\[law firm name\]/i,
  /\[contact information\]/i,
  /\[your name\]/i,
  /will be provided/i,
]

const money = (value: number) => `$${Math.round(value).toLocaleString('en-US')}`

const longDate = (d: Date | string | null | undefined) => {
  if (!d) return null
  const date = typeof d === 'string' ? new Date(d) : d
  return isNaN(date.getTime())
    ? null
    : date.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' })
}

/** Drop the legacy all-caps heading the standard sections start with. */
/** How a claim type reads to an adjuster; the stored slugs are intake categories. */
const LETTER_CLAIM_TYPES: Record<string, string> = {
  auto: 'Motor vehicle collision',
  vehicle: 'Motor vehicle collision',
  motor_vehicle: 'Motor vehicle collision',
  car_accident: 'Motor vehicle collision',
  truck_accident: 'Commercial vehicle collision',
  motorcycle: 'Motorcycle collision',
  slip_and_fall: 'Premises liability (slip and fall)',
  slip_fall: 'Premises liability (slip and fall)',
  premises: 'Premises liability',
  premises_liability: 'Premises liability',
  dog_bite: 'Dog bite',
  product: 'Product liability',
  product_liability: 'Product liability',
  medmal: 'Medical negligence',
  medical_malpractice: 'Medical negligence',
  med_mal: 'Medical negligence',
  assault: 'Negligent security',
  wrongful_death: 'Wrongful death',
}

export function claimTypeLabel(value: string | null | undefined): string {
  const key = String(value ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_')
  return LETTER_CLAIM_TYPES[key] ?? 'Personal injury'
}

const joinAnd = (items: string[]) =>
  items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`

/** The liability evidence actually on file, named as the letter cites it. */
function liabilityEvidenceNames(liability: DemandCaseRecord['liability'] | undefined): string[] {
  if (!liability) return []
  const out: string[] = []
  if (liability.policeReportStatus === 'received') out.push('police report')
  if (liability.citationIssuedTo === 'defendant' || liability.citationIssuedTo === 'both') out.push('citation')
  const statements = liability.witnessStatements?.length ?? 0
  if (statements) out.push(statements === 1 ? 'witness statement' : 'witness statements')
  if (liability.hasPhotos) out.push('photographs')
  if (liability.hasVideo) out.push('video')
  return out
}

function sectionBody(text: string | undefined | null): string {
  if (!text) return ''
  const lines = text.split('\n')
  if (lines[0] && lines[0] === lines[0].toUpperCase() && /[A-Z]/.test(lines[0]) && lines[0].length < 60) {
    return lines.slice(1).join('\n').trim()
  }
  return text.trim()
}

export interface SuperDemandValuation {
  p25: number | null
  expected: number | null
  p75: number | null
  source: 'model' | 'analysis' | null
}

export interface SuperDemandContext {
  sections: DemandLetterSections
  caseRecord: DemandCaseRecord
  facts: any
  assessment: { claimType?: string | null; venueState?: string | null; venueCounty?: string | null; referenceCode?: string | null }
  ledger: TreatmentLedger
  valuation?: SuperDemandValuation | null
  viability?: { overall?: number; liability?: number; causation?: number; damages?: number } | null
  currentOffer?: number | null
  /** Days the carrier has to respond. Overrides the style's response window. */
  responseDays?: number
  /** The firm's demand template. Absent = the platform default package. */
  style?: ResolvedDemandStyle
  /** What the case documents say, page-cited. Absent on letters drafted without it. */
  brief?: EvidenceBrief | null
  /** The argued sections drafted from the brief; each absent section falls back to the record-built text. */
  briefDraft?: BriefDraft | null
  /** The correspondence date printed under the letterhead. Defaults to today. */
  letterDate?: Date
  /** The case's files, for the employer's wage breakdown and for synthetic-data markings. */
  sourceFiles?: Array<{ id: string; category?: string | null; ocrText?: string | null; originalName?: string | null }>
}

/** Printed above and below a letter built from synthetic or test documents. */
export const SYNTHETIC_BANNER = 'SYNTHETIC TEST DATA \u2014 FICTIONAL CASE \u2014 NOT A REAL CLAIM \u2014 DO NOT SEND'

/** Whether any of the case's documents marks itself as synthetic or test material. */
export function isSyntheticCase(files: SuperDemandContext['sourceFiles']): boolean {
  return (files ?? []).some((f) => detectSyntheticMarkers(f.ocrText).length > 0)
}

/** The sections this letter carries, in order, with their numbered headings. */
export function letterSections(ctx: SuperDemandContext): Array<{ key: DemandSectionKey; heading: string; label: string }> {
  const config = (ctx.style ?? DEFAULT_RESOLVED_STYLE).config
  const totals = totalsOf(ctx)
  const claimed: Partial<Record<DemandSectionKey, boolean>> = {
    future_medical: totals.futureMedical > 0,
    wages: totals.lostWages > 0 || totals.earningCapacity > 0,
    other_economic: totals.otherEconomic > 0,
  }
  const shown = config.sections.filter((s) => s.include || (SHOWN_WHEN_CLAIMED.includes(s.key) && claimed[s.key]))
  return shown.map((s, i) => ({
    key: s.key,
    heading: `${romanNumeral(i + 1)}. ${s.heading.toUpperCase()}`,
    label: `${romanNumeral(i + 1)}. ${s.heading}`,
  }))
}

/**
 * The letterhead: the firm template's, else (with no template) the signing
 * attorney's firm, else the ClearCaseIQ title when no firm is known.
 */
function titleBlock(style: ResolvedDemandStyle, record: DemandCaseRecord, venueState: string | null | undefined): string[] {
  const config = style.config
  const attorney = record.attorney
  const firmFromCase = attorney?.firmName
  const lines =
    config.letterhead === 'firm' && style.letterhead
      ? [style.letterhead.name.toUpperCase(), style.letterhead.address, style.letterhead.phone, config.subtitle || SUPER_DEMAND_SUBTITLE]
      : firmFromCase
        ? [
            String(attorney!.firmName).toUpperCase(),
            attorney!.address,
            [attorney!.phone, attorney!.email].filter(Boolean).join(' \u00b7 ') || null,
            config.subtitle || SUPER_DEMAND_SUBTITLE,
          ]
        : [SUPER_DEMAND_TITLE, config.subtitle || SUPER_DEMAND_SUBTITLE]
  if (config.confidentiality) lines.push(confidentialityLegend(venueState))
  return lines.filter((l): l is string => Boolean(l))
}

export function totalsOf(ctx: SuperDemandContext): DemandTotals {
  return (
    ctx.sections.totals ?? {
      medical: 0,
      futureMedical: 0,
      lostWages: 0,
      earningCapacity: 0,
      otherEconomic: 0,
      specials: 0,
      general: 0,
      demand: 0,
    }
  )
}

function venueOf(ctx: SuperDemandContext): string | null {
  return venueLabel(ctx.assessment.venueCounty, ctx.assessment.venueState)
}

export function treatmentVisits(ctx: SuperDemandContext): Array<{ date: Date; end: Date; provider: string }> {
  const fromTab = (ctx.caseRecord.medical?.entries ?? [])
    .filter((e) => !e.isFuture && e.startDate)
    .map((e) => {
      const date = new Date(e.startDate as string)
      const end = e.endDate ? new Date(e.endDate) : date
      return { date, end: isNaN(end.getTime()) ? date : end, provider: e.provider }
    })
  const fromLedger = ctx.ledger.entries.map((e) => ({ date: new Date(e.visitDate), end: new Date(e.visitDate), provider: e.providerName }))
  return (fromTab.length ? fromTab : fromLedger)
    .filter((v) => !isNaN(v.date.getTime()))
    .sort((a, b) => a.date.getTime() - b.date.getTime())
}

/** The latest date of care, which can be the end of a course that started early. */
export function lastTreatmentDate(visits: Array<{ date: Date; end: Date }>): Date | null {
  if (!visits.length) return null
  return new Date(Math.max(...visits.map((v) => Math.max(v.date.getTime(), v.end.getTime()))))
}

/** A diagnosis as the letter may claim it: without the conditions the records attribute to something else. */
function claimed(ctx: SuperDemandContext, dx: string | null | undefined): string | null {
  const text = dx?.trim()
  return text ? withoutExcludedConditions(text, caseAttribution(ctx.facts).excludedConditions) : null
}

export function diagnosesOf(ctx: SuperDemandContext): string[] {
  const seen = new Map<string, string>()
  for (const e of ctx.caseRecord.medical?.entries ?? []) {
    // Recommended future care is not a diagnosis a provider has documented.
    if (e.isFuture) continue
    const dx = claimed(ctx, e.diagnosis)
    if (dx) seen.set(dx.toLowerCase(), dx)
  }
  for (const e of ctx.ledger.entries) {
    const dx = claimed(ctx, e.diagnosis)
    if (dx) seen.set(dx.toLowerCase(), `${dx}${e.diagnosisCode ? ` (${e.diagnosisCode})` : ''}`)
  }
  return [...seen.values()]
}

/**
 * Diagnoses for section VII, each with its codes and the record page it was
 * read from. A diagnosis recorded on several visits cites the first page that
 * documents it.
 */
function citedDiagnoses(ctx: SuperDemandContext): string[] {
  const cite = sourceCiter(ctx.caseRecord.exhibits)
  const seen = new Map<string, string>()
  const entries = (ctx.caseRecord.medical?.entries ?? []).slice().sort((a, b) => {
    const ta = a.startDate ? new Date(a.startDate).getTime() : Number.MAX_SAFE_INTEGER
    const tb = b.startDate ? new Date(b.startDate).getTime() : Number.MAX_SAFE_INTEGER
    return ta - tb
  })
  const unrelatedCodes = new Set(((ctx.facts?.clinical?.unrelatedIcdCodes as string[] | undefined) ?? []).map((c) => c.toUpperCase()))
  for (const e of entries) {
    const dx = claimed(ctx, e.diagnosis)
    if (!dx || e.isFuture) continue
    const key = dx.toLowerCase()
    const codes = (e.diagnosisCodes ?? []).filter((c) => c && !unrelatedCodes.has(c.toUpperCase()))
    const label = `${dx}${codes.length ? ` (${codes.join(', ')})` : ''}${cite(e)}`
    const prior = seen.get(key)
    if (!prior || (!/\(Ex\. \d+/.test(prior) && cite(e))) seen.set(key, label)
  }
  for (const e of ctx.ledger.entries) {
    const dx = claimed(ctx, e.diagnosis)
    if (!dx || seen.has(dx.toLowerCase())) continue
    seen.set(dx.toLowerCase(), `${dx}${e.diagnosisCode ? ` (${e.diagnosisCode})` : ''}`)
  }
  return [...seen.values()]
}

export function groupedEnclosures(exhibits: DemandExhibit[]): Array<{ group: EnclosureGroup; lines: string[] }> {
  const sorted = exhibits.slice().sort((a, b) => a.number - b.number)
  return ENCLOSURE_GROUP_ORDER.map((group) => ({
    group,
    lines: sorted.filter((e) => GROUP_FOR_SECTION[e.section] === group).map((e) => `Exhibit ${e.number} \u2014 ${e.label}`),
  })).filter((g) => g.lines.length > 0)
}

const DX_NOISE =
  /\b(?:after (?:an? |the )?(?:mvc|mva|motor vehicle (?:collision|accident)|collision|accident)|initial encounter|subsequent encounter|sequela|improving|resolving)\b/gi

/**
 * The conditions a diagnosis line names, one per condition: "cervical and
 * thoracic strain after MVC" and "Cervical strain and thoracic strain" are the
 * same two conditions.
 */
/** A qualifier naming where, not what: no condition of its own. */
const BODY_SITE = /^(?:left|right|bilateral|upper|lower|mid|anterior|posterior)\b(?![^()]*\b(?:fracture|strain|sprain|tear|contusion|radiculopathy|herniat\w*|protrusion|bulge|dislocation|concussion|laceration|syndrome|injury)\b)/i
/** "(ORIF)", "(s/p ORIF)": the procedure that treated it, recorded where it was done, not a diagnosis. */
const PROCEDURE_NOTE = /\s*\((?:s\/p\s+)?(?:ORIF|open reduction[^)]*|arthroscop[^)]*|post-?op[^)]*)\)/gi

export function conditionsIn(dx: string): string[] {
  const parts: string[] = []
  for (const p of dx
    .replace(DX_NOISE, ' ')
    .replace(PROCEDURE_NOTE, ' ')
    .split(/;|,(?![^()]*\))/)
    .map((p) => p.replace(/\s{2,}/g, ' ').replace(/^[\s,.\-]+|[\s,.\-]+$/g, '').trim())
    .filter(Boolean)) {
    // "Displaced trimalleolar fracture, left ankle": the site belongs to the condition before it.
    if (parts.length && BODY_SITE.test(p)) parts[parts.length - 1] = `${parts[parts.length - 1]}, ${p}`
    else parts.push(p)
  }
  const out: string[] = []
  for (const part of parts) {
    const pieces = part.split(/\s+and\s+/i).map((p) => p.trim()).filter(Boolean)
    const noun = pieces[pieces.length - 1].split(/\s+/).slice(-1)[0]
    for (const p of pieces) out.push(/\s/.test(p) || pieces.length === 1 ? p : `${p} ${noun}`)
  }
  return out.map((c) => c.charAt(0).toUpperCase() + c.slice(1))
}

/**
 * Section VII's diagnoses: each condition once, with the record page that
 * first documents it. An imaging order's indication is not a diagnosis when
 * treating providers have diagnosed the case, and a broader term gives way to
 * the more specific one ("paresthesia" to "right forearm paresthesia").
 */
export function consolidatedDiagnoses(ctx: SuperDemandContext): Array<{ label: string; cite: string }> {
  const cite = sourceCiter(ctx.caseRecord.exhibits)
  const entries = (ctx.caseRecord.medical?.entries ?? [])
    .filter((e) => !e.isFuture && claimed(ctx, e.diagnosis))
    .sort((a, b) => (a.startDate ? new Date(a.startDate).getTime() : Infinity) - (b.startDate ? new Date(b.startDate).getTime() : Infinity))
  const treating = entries.filter((e) => e.visitType !== 'imaging')
  const unrelatedCodes = new Set(((ctx.facts?.clinical?.unrelatedIcdCodes as string[] | undefined) ?? []).map((c) => c.toUpperCase()))
  const found: Array<{ key: string; label: string; cite: string }> = []
  const add = (condition: string, codes: string[], where: string) => {
    const key = condition.toLowerCase()
    const label = `${condition}${codes.length ? ` (${codes.join(', ')})` : ''}`
    const broader = found.findIndex((f) => key.includes(f.key) && key !== f.key)
    if (broader >= 0) {
      found[broader] = { key, label, cite: found[broader].cite || where }
      return
    }
    if (found.some((f) => f.key === key || f.key.includes(key))) return
    found.push({ key, label, cite: where })
  }
  for (const e of treating.length ? treating : entries) {
    const conditions = conditionsIn(claimed(ctx, e.diagnosis) as string)
    const codes = (e.diagnosisCodes ?? []).filter((c) => c && !unrelatedCodes.has(c.toUpperCase()))
    for (const c of conditions) add(c, conditions.length === 1 ? codes : [], cite(e))
  }
  if (!found.length) {
    for (const e of ctx.ledger.entries) {
      const dx = claimed(ctx, e.diagnosis)
      if (dx) for (const c of conditionsIn(dx)) add(c, e.diagnosisCode ? [e.diagnosisCode] : [], '')
    }
  }
  return found.map(({ label, cite }) => ({ label, cite }))
}

const factsOf = (brief: EvidenceBrief | null | undefined, ...kinds: BriefFact['kind'][]) =>
  (brief ? citableFacts(brief) : []).filter((f) => kinds.includes(f.kind) && f.favors !== 'defendant')
const cited = (f: BriefFact) => ` (${citeFact(f)})`
const byDate = (a: BriefFact, b: BriefFact) => (a.date ?? '9999').localeCompare(b.date ?? '9999')

const INPATIENT_DISCHARGE = /\b(?:hospital|inpatient|emergency department|ED|ER|admission)\b/i
const DISCHARGE_WINDOW_MS = 45 * 24 * 60 * 60 * 1000

/** The discharge that ended care: not a hospital discharge mid-treatment, nor one from an earlier episode. */
export function dischargeFromCare(discharges: BriefFact[], lastTreatment: Date | null): BriefFact | null {
  if (!lastTreatment) return null
  const latest = discharges
    .filter((f) => f.date && !INPATIENT_DISCHARGE.test(`${f.text} ${f.quote}`))
    .filter((f) => Date.parse(f.date as string) >= lastTreatment.getTime() - DISCHARGE_WINDOW_MS)
    .sort(byDate)
    .pop()
  return latest ?? null
}

/** The liability record in the documents' own words, grouped by who said it. */
export function briefLiabilityEvidence(brief: EvidenceBrief | null | undefined): string | null {
  const groups: Array<[string, BriefFact[]]> = [
    ['The investigating officer\u2019s report:', factsOf(brief, 'official_finding', 'citation')],
    ['Statements of the at-fault driver:', factsOf(brief, 'defendant_admission')],
    ['Independent witnesses:', factsOf(brief, 'witness_account')],
    ['Your company\u2019s position:', factsOf(brief, 'carrier_position')],
  ]
  const blocks = groups
    .filter(([, facts]) => facts.length)
    .map(([label, facts]) => [label, ...facts.slice(0, 5).map((f) => `- \u201C${f.quote.replace(/\s+/g, ' ')}\u201D${cited(f)}`)].join('\n'))
  return blocks.length ? blocks.join('\n\n') : null
}

/** Who treated the client, how, when and how often. */
function providerTable(ctx: SuperDemandContext): string[] {
  const entries = (ctx.caseRecord.medical?.entries ?? []).filter((e) => !e.isFuture && e.startDate)
  if (!entries.length) return []
  const byProvider = new Map<string, typeof entries>()
  for (const e of entries) byProvider.set(e.provider, [...(byProvider.get(e.provider) ?? []), e])
  const rows = [...byProvider.entries()]
    .map(([provider, visits]) => {
      const times = visits.flatMap((v) => [new Date(v.startDate as string).getTime(), new Date((v.endDate || v.startDate) as string).getTime()]).filter(Number.isFinite)
      const first = Math.min(...times)
      const last = Math.max(...times)
      const care = visits.find((v) => v.specialty)?.specialty || visitTypeLabel(visits[0].visitType)
      return { first, row: [provider, care, first === last ? shortDate(new Date(first)) : `${shortDate(new Date(first))} \u2013 ${shortDate(new Date(last))}`, String(visits.length)] }
    })
    .sort((a, b) => a.first - b.first)
    .map((r) => r.row as string[])
  return pipeTable(['Provider', 'Care', 'Dates', 'Encounters'], rows)
}

const VISIT_TYPES: Record<string, string> = { er: 'Emergency care', initial_eval: 'Evaluation', follow_up: 'Follow-up', imaging: 'Imaging' }
const visitTypeLabel = (v: string) => VISIT_TYPES[v] ?? v.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase())

const MEASURE_KINDS: Array<[string, RegExp]> = [
  ['Pain score', /\b\d+(?:\.\d+)?\s*\/\s*10\b|\bpain (?:score|level|rating)\b|\bVAS\b|\bNPRS\b/i],
  ['Range of motion', /\b(?:flexion|extension|rotation|abduction|lateral bending|range of motion|ROM)\b|\bdegrees\b|\u00b0/i],
  ['Disability index', /\b(?:disability index|oswestry|NDI|ODI|quickdash|LEFS)\b/i],
  ['Strength', /\bstrength\b|\b\d\/5\b/i],
]
const measureKind = (f: BriefFact) => MEASURE_KINDS.find(([, re]) => re.test(`${f.text} ${f.quote}`))?.[0] ?? 'Other finding'

const SENTENCE_DATE = /\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/

/**
 * Measured findings the records print that the brief did not extract, quoted
 * verbatim. Only a sentence that states its own date is used, so a finding is
 * never dated by guesswork; the rest are left to the attorney's review.
 */
function scannedMeasures(ctx: SuperDemandContext): Array<{ kind: string; date: string; text: string; source: string }> {
  const brief = ctx.brief
  const known = (brief ? citableFacts(brief) : []).filter((f) => f.kind === 'clinical_measure').map((f) => normalizeForMatch(f.quote))
  const citeRecord = sourceCiter(ctx.caseRecord.exhibits)
  return scanMaterialEvidence(storedSourcePages(ctx.sourceFiles ?? []))
    .filter((c) => c.category === 'objective_finding')
    .flatMap((c) => {
      const m = c.quote.match(SENTENCE_DATE)
      const quote = normalizeForMatch(c.quote)
      const source = citeRecord({ sourceFileId: c.fileId, sourcePage: c.page ?? 1 }).replace(/^\s*\(|\)\s*$/g, '').trim()
      if (!m || !source || known.some((k) => k && (quote.includes(k) || k.includes(quote)))) return []
      const kinds = MEASURE_KINDS.filter(([, re]) => re.test(c.quote)).map(([name]) => name)
      return [{ kind: kinds.join('; ') || 'Other finding', date: `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`, text: `\u201C${c.quote.replace(/\.$/, '')}\u201D`, source }]
    })
}

/** The documented measures as a progression: grouped by kind of measure, each in date order. */
function measuresTable(ctx: SuperDemandContext): string[] {
  const facts = factsOf(ctx.brief, 'clinical_measure').filter((f) => f.date)
  const rows = [
    ...facts.map((f) => ({ kind: measureKind(f), date: f.date as string, text: f.text.replace(/\.$/, ''), source: citeFact(f) as string })),
    ...scannedMeasures(ctx),
  ]
  if (rows.length < 3) return []
  const order = (k: string) => {
    const i = MEASURE_KINDS.findIndex(([name]) => k.startsWith(name))
    return i < 0 ? MEASURE_KINDS.length : i
  }
  rows.sort((a, b) => order(a.kind) - order(b.kind) || a.date.localeCompare(b.date))
  return pipeTable(['Measure', 'Date', 'Documented finding', 'Source'], rows.slice(0, 16).map((r) => [r.kind, shortDate(r.date) as string, r.text, r.source]))
}

/** The course of care as classified events: onset, imaging, discharges told apart, MMI, future care. */
function courseOfCareTable(timeline: ClinicalTimeline, brief: EvidenceBrief | null | undefined): string[] {
  const facts = new Map((brief ? citableFacts(brief) : []).map((f) => [f.id, f]))
  const events = timeline.events.filter((e) => e.factId && facts.has(e.factId) && e.type !== 'date_of_service')
  if (!events.length) return []
  const rows = events.slice(0, 16).map((e) => {
    const f = facts.get(e.factId as string) as BriefFact
    const label = `${CLINICAL_EVENT_LABELS[e.type]}${e.dateQualifier === 'by' ? ' (by this date)' : ''}${e.status && e.type !== 'future_treatment' ? ` (${e.status})` : ''}`
    return [e.date ? (shortDate(e.date) as string) : 'Undated', label, e.provider ?? '', f.text.replace(/\.$/, ''), citeFact(f) as string]
  })
  return pipeTable(['Date', 'Event', 'Provider', 'Documented', 'Source'], rows)
}

/** The case's visits in the form the clinical classifier reads. */
function clinicalVisits(ctx: SuperDemandContext) {
  return (ctx.caseRecord.medical?.entries ?? [])
    .filter((e) => !e.isFuture && e.startDate)
    .map((e) => ({ provider: e.provider, date: String(e.startDate).slice(0, 10), visitType: e.visitType, sourceFileId: e.sourceFileId ?? null }))
}

const sumOrNull = (values: Array<number | null | undefined>) => (values.every((v) => v != null && Number.isFinite(Number(v))) ? values.reduce<number>((s, v) => s + Number(v), 0) : null)

/**
 * Past medical expenses when the ledger records payments: billed, paid,
 * adjusted and outstanding by provider. A figure no document shows is "not
 * documented", never inferred.
 */
function paymentTable(ctx: SuperDemandContext, items: NonNullable<DemandCaseRecord['damageItems']>): string[] {
  const citeRecord = sourceCiter(ctx.caseRecord.exhibits)
  const byProvider = new Map<string, typeof items>()
  for (const i of items) {
    const key = i.provider?.trim() || i.description
    byProvider.set(key, [...(byProvider.get(key) ?? []), i])
  }
  const cells = (lines: typeof items) => {
    const billed = lines.reduce((s, l) => s + (Number(l.billed ?? l.amount) || 0), 0)
    const paid = sumOrNull(lines.map((l) => l.paidAmount))
    const adjusted = sumOrNull(lines.map((l) => l.adjustedAmount))
    const outstanding = paid != null && adjusted != null ? Math.max(0, billed - paid - adjusted) : null
    const shown = (v: number | null) => (v == null ? 'not documented' : money(v))
    return [money(billed), shown(paid), shown(adjusted), shown(outstanding)]
  }
  const rows = [...byProvider.entries()]
    .map(([provider, lines]) => {
      const times = lines.map((l) => (l.incurredAt ? new Date(l.incurredAt as any).getTime() : NaN)).filter(Number.isFinite)
      const when = times.length
        ? Math.min(...times) === Math.max(...times)
          ? shortDate(new Date(Math.min(...times)))
          : `${shortDate(new Date(Math.min(...times)))} \u2013 ${shortDate(new Date(Math.max(...times)))}`
        : ''
      const sources = [...new Set(lines.map((l) => citeRecord(l).replace(/^\s*\(|\)\s*$/g, '').trim()).filter(Boolean))].join('; ')
      return { first: times.length ? Math.min(...times) : Infinity, row: [provider, when as string, String(lines.length), ...cells(lines), sources] }
    })
    .sort((a, b) => a.first - b.first)
  return pipeTable(
    ['Provider', 'Dates of service', 'Charges', 'Billed', 'Paid', 'Adjusted', 'Outstanding', 'Source'],
    [...rows.map((r) => r.row), ['Total', '', String(items.length), ...cells(items), '']],
  )
}

/** The employer's breakdown of the loss (rate, absences, hours), shown only when it reconciles to the amount claimed. */
function wageBreakdownLines(ctx: SuperDemandContext, lostWages: number): string[] {
  const w = wageBreakdownFromFiles(ctx.sourceFiles ?? [])
  if (!w || !w.reconciles || Math.abs(w.total - lostWages) >= 1) return []
  const cite = sourceCiter(ctx.caseRecord.exhibits)({ sourceFileId: w.fileId, sourcePage: w.page ?? 1 })
  const unit = w.rateUnit === 'day' ? 'days' : 'hours'
  const per = w.rateUnit === 'day' ? 'day' : 'hour'
  const table = w.segments.length
    ? pipeTable(['Absence', 'Days', `${unit[0].toUpperCase()}${unit.slice(1)} each`, unit[0].toUpperCase() + unit.slice(1)], w.segments.map((g) => [g.label, String(g.dates.length), g.unitsEach == null ? '' : String(g.unitsEach), String(g.units)]))
    : []
  return [
    'The employer documents the loss as follows:',
    ...table,
    `${w.totalUnits} ${unit} \u00d7 ${formatUsd(w.rate)} per ${per} = ${formatUsd(w.total)}${cite}.`,
  ]
}

/** Past medical expenses by provider, with the total. Built only from the itemized ledger. */
function expenseTable(ctx: SuperDemandContext): string[] {
  const items = (ctx.caseRecord.damageItems ?? []).filter((i) => i.category === 'medical' && Number(i.amount) > 0)
  if (!items.length) return []
  if (items.some((i) => i.paidAmount != null || i.adjustedAmount != null)) return paymentTable(ctx, items)
  const paidOrOwed = ctx.caseRecord.medicalSpecialsMeasure === 'paid_or_owed'
  const showBilled = paidOrOwed && items.some((i) => i.billed != null && Math.abs(Number(i.billed) - (Number(i.amount) || 0)) >= 0.5)
  const citeRecord = sourceCiter(ctx.caseRecord.exhibits)
  const anySource = items.some((i) => citeRecord(i).trim())
  const byProvider = new Map<string, typeof items>()
  for (const i of items) {
    const key = i.provider?.trim() || i.description
    byProvider.set(key, [...(byProvider.get(key) ?? []), i])
  }
  const rows = [...byProvider.entries()].map(([provider, lines]) => {
    const times = lines.map((l) => (l.incurredAt ? new Date(l.incurredAt as any).getTime() : NaN)).filter(Number.isFinite)
    const when = times.length
      ? Math.min(...times) === Math.max(...times)
        ? shortDate(new Date(Math.min(...times)))
        : `${shortDate(new Date(Math.min(...times)))} \u2013 ${shortDate(new Date(Math.max(...times)))}`
      : ''
    const sources = [...new Set(lines.map((l) => citeRecord(l).replace(/^\s*\(|\)\s*$/g, '').trim()).filter(Boolean))].join('; ')
    const billed = lines.reduce((s, l) => s + (Number(l.billed ?? l.amount) || 0), 0)
    const amount = lines.reduce((s, l) => s + (Number(l.amount) || 0), 0)
    return {
      first: times.length ? Math.min(...times) : Infinity,
      row: [provider, when as string, String(lines.length), ...(showBilled ? [money(billed)] : []), money(amount), ...(anySource ? [sources] : [])],
    }
  })
  rows.sort((a, b) => a.first - b.first)
  const total = items.reduce((s, i) => s + (Number(i.amount) || 0), 0)
  const billedTotal = items.reduce((s, i) => s + (Number(i.billed ?? i.amount) || 0), 0)
  return pipeTable(
    ['Provider', 'Dates of service', 'Charges', ...(showBilled ? ['Billed'] : []), paidOrOwed ? 'Paid or owed' : 'Amount billed', ...(anySource ? ['Source'] : [])],
    [...rows.map((r) => r.row), ['Total', '', String(items.length), ...(showBilled ? [money(billedTotal)] : []), money(total), ...(anySource ? [''] : [])]],
  )
}

/** "- Past medical expenses: $12,255" lines as a two-column table; other lines kept as prose after it. */
function damagesTable(lines: string[]): string[] {
  const rows: string[][] = []
  const prose: string[] = []
  for (const line of lines) {
    const m = /^-\s*(.+?):\s*(\$[\d,]+(?:\.\d+)?)\s*$/.exec(line.trim())
    if (m) rows.push([m[1], m[2]])
    else prose.push(line.replace(/^-\s*/, ''))
  }
  if (rows.length < 2) return lines
  return [...pipeTable(['Category', 'Amount'], rows), ...(prose.length ? ['', ...prose] : [])]
}

/** The employer's own statement of the loss, when it states the figure the letter claims. */
function wageArithmetic(ctx: SuperDemandContext, lostWages: number): string[] {
  const facts = factsOf(ctx.brief, 'wage_calculation', 'work_restriction').sort(byDate)
  const reconciles = facts.some(
    (f) => f.kind === 'wage_calculation' && moneyMentions(`${f.text} ${f.quote}`).some((m) => Math.round(Number(m.replace(/[$,]/g, ''))) === Math.round(lostWages)),
  )
  if (!reconciles) return []
  return ['The loss is documented as follows:', ...facts.slice(0, 6).map((f) => `- ${f.text.replace(/\.$/, '')}${cited(f)}.`)]
}

/** What the treating providers documented at the end of care and about future care; a single provider's discharge is not that. */
function prognosisLines(ctx: SuperDemandContext, clinical: ClinicalTimeline): string[] {
  const providerOnly = new Set(clinical.events.filter((e) => e.type === 'provider_discharge').map((e) => e.factId))
  return factsOf(ctx.brief, 'discharge', 'prognosis')
    .filter((f) => !providerOnly.has(f.id))
    .sort(byDate)
    .slice(-3)
    .map((f) => `${f.text.replace(/\.$/, '')}${cited(f)}.`)
}

/** Findings in the records that the letter does not claim, said so plainly. */
function unclaimedFindings(ctx: SuperDemandContext): string[] {
  return factsOf(ctx.brief, 'incidental_finding').map((f) => `- ${f.text.replace(/\.$/, '')}${cited(f)}.`)
}

/** The carrier's own acceptance of liability, if a document records it. */
function acceptedLiability(brief: EvidenceBrief | null | undefined): BriefFact | null {
  return factsOf(brief, 'carrier_position').find((f) => /\baccept/i.test(f.quote) && /\bliabilit/i.test(f.quote)) ?? null
}

/** The carrier-facing letter, as the plain text that is stored and exported. */
export function renderSuperDemand(ctx: SuperDemandContext): string {
  const s = ctx.sections
  const refs = s.exhibitRefs ?? {}
  const record = ctx.caseRecord
  const totals = totalsOf(ctx)
  const incidentDate = longDate(ctx.facts?.incident?.date) || ctx.facts?.incident?.date || 'the date of loss'
  const venue = venueOf(ctx)
  const injuries = describeInjuries(ctx.facts)
  const diagnoses = diagnosesOf(ctx)
  const visits = treatmentVisits(ctx)
  const liability = record.liability
  const comparative = liability?.comparativeNegPct != null ? Math.round(Number(liability.comparativeNegPct)) : 0
  const style = ctx.style ?? DEFAULT_RESOLVED_STYLE
  const responseDays = ctx.responseDays ?? style.config.responseDays
  const withRef = (body: string, ref?: string) => [body, ref].filter((p) => p && p.trim()).join('\n\n')
  const merge = (template: string | null) =>
    template
      ? fillMergeTokens(template, {
          client_name: record.clientName,
          carrier: record.claim?.carrierName,
          claim_number: record.claim?.claimNumber,
          date_of_loss: incidentDate,
          firm_name: record.attorney?.firmName || style.letterhead?.name,
          attorney_name: record.attorney?.name,
          response_days: String(responseDays),
        })
      : ''

  const brief = ctx.brief ?? null
  const drafted = ctx.briefDraft?.sections ?? {}
  // The insured as the case records them, else as a document names them.
  const insuredName = liability?.defendantName || brief?.parties.defendant || null
  const reLine = [
    'Re: Personal Injury Claim',
    record.clientName ? `Our Client: ${record.clientName}` : null,
    insuredName ? `Your Insured: ${insuredName}` : null,
    record.claim?.claimNumber ? `Claim No.: ${record.claim.claimNumber}` : null,
    `Date of Loss: ${incidentDate}`,
  ]
    .filter(Boolean)
    .join('\n')

  // What the Re: block already says is not repeated here.
  const claimLines = [
    record.claim?.carrierName ? `Carrier: ${record.claim.carrierName}` : null,
    record.claim?.policyNumber ? `Policy No.: ${record.claim.policyNumber}` : null,
    record.claim?.adjusterName ? `Adjuster: ${record.claim.adjusterName}` : null,
    venue ? `Venue: ${venue}` : null,
    ctx.assessment.claimType ? `Nature of Claim: ${claimTypeLabel(ctx.assessment.claimType)}` : null,
    ctx.assessment.referenceCode ? `Our File No.: ${ctx.assessment.referenceCode}` : null,
  ].filter(Boolean) as string[]

  // The summary states fault only as strongly as the record does. Comparative
  // fault and disputed liability are the attorney's call to raise, in the
  // liability theory; they are flagged internally, not conceded here. When
  // fault is contested the summary points to the evidence rather than asserting
  // the conclusion.
  const insured = insuredName || 'your insured'
  const posture = String(liability?.faultPosture || '').toLowerCase()
  const contested = comparative > 0 || ['disputed', 'denied', 'comparative'].includes(posture)
  const liabilityProof = liabilityEvidenceNames(liability)
  const accepted = contested ? null : acceptedLiability(brief)
  const citation = contested ? null : factsOf(brief, 'citation')[0] ?? null
  const conditions = consolidatedDiagnoses(ctx)
  const clinical = classifyClinicalEvents({ facts: brief ? citableFacts(brief) : [], visits: clinicalVisits(ctx) })
  const finalDischarge = clinical.finalDischarge?.factId ? (brief ? citableFacts(brief) : []).find((f) => f.id === clinical.finalDischarge?.factId) ?? null : null
  const dischargeLine =
    finalDischarge && clinical.finalDischarge?.date
      ? ` Discharged from care${clinical.finalDischarge.provider ? ` by ${clinical.finalDischarge.provider}` : ''} on ${longDate(clinical.finalDischarge.date)}${cited(finalDischarge)}.`
      : ''
  const providerCount = new Set(visits.map((v) => v.provider.toLowerCase())).size
  const executive = [
    `- Date of loss: ${incidentDate}.`,
    ctx.facts?.incident?.location ? `- Location: ${String(ctx.facts.incident.location).trim()}.` : null,
    accepted
      ? `- Liability: Your company has accepted liability on behalf of ${insured}${cited(accepted)}.`
      : posture === 'admitted'
        ? `- Liability: ${insured} has admitted fault.`
        : citation
          ? `- Liability: ${insured} was cited by the investigating officer${cited(citation)}.`
          : liability?.citationIssuedTo === 'defendant' && !contested
            ? `- Liability: ${insured} was cited by the investigating officer.`
            : liability?.faultTheory?.trim()
              ? contested
                ? liabilityProof.length
                  ? `- Liability: The ${joinAnd(liabilityProof)} establishing ${insured}\u2019s fault are set out below.`
                  : `- Liability: The basis for ${insured}\u2019s fault is set out below.`
                : `- Liability: ${insured} is responsible for this collision, as set out below.`
              : null,
    conditions.length || injuries.length
      ? `- Injuries: ${(conditions.length ? conditions.map((c) => c.label) : injuries).join('; ')}.`
      : null,
    visits.length
      ? `- Treatment: ${visits.length} documented encounter${visits.length === 1 ? '' : 's'} with ${providerCount} provider${providerCount === 1 ? '' : 's'} from ${longDate(visits[0].date)} through ${longDate(lastTreatmentDate(visits)!)} (see Appendix A).${dischargeLine}`
      : null,
    totals.specials > 0 ? `- Economic damages to date: ${money(totals.specials)}.` : null,
    `- Settlement demand: ${money(totals.demand)}.`,
  ].filter(Boolean) as string[]

  // A treating provider's own causation opinion, quoted, only from an enclosed record.
  const citeRecord = sourceCiter(record.exhibits)
  const causation = [
    ...new Map(
      caseAttribution(ctx.facts)
        .relatedOpinions.map((o) => ({ quote: o.quote, cite: citeRecord({ sourceFileId: o.sourceFileId, sourcePage: o.page }) }))
        .filter((o) => o.cite)
        .map((o) => [o.quote, `- \u201C${o.quote.replace(/^causation:\s*/i, '')}\u201D${o.cite}`]),
    ).values(),
  ]
  // Documented diagnoses replace the client's own description of the injuries once there are any.
  const unclaimed = unclaimedFindings(ctx)
  const injuryLines = [
    ...(conditions.length
      ? ['Diagnoses documented by the treating providers:', ...conditions.map((d) => `- ${d.label}${d.cite}`)]
      : injuries.length
        ? ['Injuries reported:', ...injuries.map((i) => `- ${i}`)]
        : []),
    ...(causation.length ? ['', 'Causation, in the treating providers\u2019 words:', ...causation] : []),
    ...(unclaimed.length ? ['', 'Findings in the records that this demand does not claim:', ...unclaimed] : []),
    ...((record.medical?.status?.symptoms ?? []).filter(Boolean).length
      ? ['', `Ongoing complaints: ${(record.medical?.status?.symptoms ?? []).filter(Boolean).join(', ')}.`]
      : []),
  ]

  // The chronology's visit lines move to Appendix A; its summary lines stay when no narrative replaces them.
  const timeline = sectionBody(s.treatmentTimeline).split('\n')
  const visitLines = timeline.filter((l) => /^- /.test(l))
  const timelineProse = timeline.filter((l) => l.trim() && !/^- /.test(l))
  const providers = providerTable(ctx)
  const measures = measuresTable(ctx)
  const course = courseOfCareTable(clinical, brief)
  const medicalBody = [
    drafted.medical || timelineProse.join('\n\n'),
    providers.length ? ['Treating providers:', ...providers].join('\n') : '',
    course.length ? ['Course of care:', ...course].join('\n') : '',
    measures.length ? ['Documented clinical measures:', ...measures].join('\n') : '',
    visitLines.length ? 'A visit-by-visit chronology, with a record citation for each encounter, is set out in Appendix A.' : '',
  ]
    .filter(Boolean)
    .join('\n\n')

  const expenses = expenseTable(ctx)
  const specialsBody = expenses.length
    ? [
        `${record.medicalSpecialsMeasure === 'paid_or_owed' ? 'Our client\u2019s medical expenses, stated as the amounts paid and still owed,' : 'The medical charges our client incurred as a result of this collision'} are as follows:`,
        expenses.join('\n'),
        (record.exhibits ?? []).some((e) => e.section === 'bills') ? 'Itemized billing statements are enclosed.' : '',
      ]
        .filter(Boolean)
        .join('\n\n')
    : sectionBody(s.medicalBills)

  const prognosis = prognosisLines(ctx, clinical)
  const futureBody =
    sectionBody(s.futureMedicalCare) ||
    [
      'No future medical care is claimed in this demand.',
      ...prognosis,
      'Our client reserves the right to supplement this demand should further treatment be recommended.',
    ].join(' ')

  const breakdown = totals.lostWages > 0 ? wageBreakdownLines(ctx, totals.lostWages) : []
  const wageLines = breakdown.length ? breakdown : totals.lostWages > 0 ? wageArithmetic(ctx, totals.lostWages) : []
  const liabilityRecord = briefLiabilityEvidence(brief)

  const groups = groupedEnclosures(record.exhibits ?? [])
  const enclosureLines = groups.length
    ? groups.flatMap((g, i) => [...(i > 0 ? [''] : []), g.group, ...g.lines])
    : ['No exhibits are enclosed with this demand. Records are available upon request.']

  const intro = insuredName
    ? `We represent ${record.clientName || 'our client'} in connection with injuries sustained in ${claimPhrase(ctx.assessment.claimType)} with your insured, ${insuredName}, on ${incidentDate}. This letter sets out the evidence of your insured\u2019s liability, our client\u2019s injuries and treatment, and the resulting damages, and presents our demand for settlement.`
    : s.intro

  const bodies: Record<DemandSectionKey, string> = {
    intro: withRef(intro, merge(style.config.openingText)),
    claim_info: claimLines.join('\n'),
    executive_summary: executive.join('\n'),
    facts: drafted.facts || s.accidentSummary,
    liability: drafted.liability || s.liability,
    liability_evidence: withRef(
      liabilityRecord || s.liabilityEvidence || 'The liability evidence is summarized in the Statement of Facts above.',
      refs.liability,
    ),
    injuries: withRef(injuryLines.join('\n'), refs.injuries),
    chronology: withRef(medicalBody, refs.treatment),
    specials: withRef(specialsBody, refs.bills),
    future_medical: futureBody,
    wages:
      totals.lostWages > 0 || totals.earningCapacity > 0
        ? withRef([sectionBody(s.lostWages), wageLines.join('\n')].filter(Boolean).join('\n\n'), refs.wages)
        : 'No lost wages or loss of earning capacity are claimed in this demand at this time.',
    other_economic: withRef(sectionBody(s.otherDamages) || 'No other economic damages are claimed in this demand.', refs.damages),
    non_economic: nonEconomicText(drafted.impact ? { ...s, painAndSuffering: drafted.impact } : s),
    // Economic categories and their total only. The settlement demand is its
    // own section and is not restated here as "total damages".
    damages_summary: damagesTable(s.damagesSummary).join('\n'),
    settlement_demand: [drafted.valuation, s.demandParagraph].filter(Boolean).join('\n\n'),
    reservation: [
      s.goodFaithParagraph.replace('thirty (30) days', `${responseDays === 30 ? 'thirty (30)' : responseDays} days`),
      'Please include with your response a copy of the declarations page for every policy that may apply to this loss.',
      'Nothing in this letter waives any claim, right, or remedy, all of which are expressly reserved. Any lien or reimbursement claim will be resolved from the settlement proceeds as required by law.',
      merge(style.config.closingText),
      s.closing,
    ]
      .filter(Boolean)
      .join('\n\n'),
    enclosures: enclosureLines.join('\n'),
  }
  const sectionsText: Array<[string, string]> = letterSections(ctx).map((sec) => [sec.heading, bodies[sec.key]])
  const appendix = visitLines.length ? ['', '', 'APPENDIX A \u2014 TREATMENT CHRONOLOGY', ...visitLines] : []
  const synthetic = isSyntheticCase(ctx.sourceFiles)

  return [
    ...(synthetic ? [SYNTHETIC_BANNER, ''] : []),
    ...titleBlock(style, record, ctx.assessment.venueState),
    '',
    longDate(ctx.letterDate ?? new Date()) as string,
    '',
    ...s.recipientBlock,
    '',
    reLine,
    '',
    s.salutation,
    ...sectionsText.flatMap(([heading, body]) => ['', heading, (body || '').trim()]),
    ...(s.disclaimer ? ['', s.disclaimer] : []),
    ...appendix,
    ...(synthetic ? ['', SYNTHETIC_BANNER] : []),
  ]
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

const CLAIM_PHRASES: Array<[RegExp, string]> = [
  [/truck/, 'a commercial vehicle collision'],
  [/motorcycle/, 'a motorcycle collision'],
  [/auto|vehicle|car|mva|mvc/, 'a motor vehicle collision'],
]
function claimPhrase(claimType: string | null | undefined): string {
  const key = String(claimType ?? '').toLowerCase()
  return CLAIM_PHRASES.find(([p]) => p.test(key))?.[1] ?? 'an incident'
}

// ---------------------------------------------------------------------------
// Demand Intelligence (attorney only)
// ---------------------------------------------------------------------------

export type ConfidenceLevel = 'green' | 'yellow' | 'orange' | 'red'
export type CheckStatus = 'pass' | 'warn' | 'fail'

export interface ReadinessFactor {
  key: string
  label: string
  score: number
  max: number
  note: string
}

export interface DemandWeakness {
  key: string
  severity: 'high' | 'medium' | 'low'
  title: string
  detail: string
  mitigation: string
}

export interface StatementConfidence {
  key: string
  section: string
  statement: string
  level: ConfidenceLevel
  basis: string
}

export interface QualityCheck {
  key: string
  label: string
  status: CheckStatus
  detail: string
  items?: string[]
}

export interface ApprovalGateItem {
  key: string
  label: string
  checked: boolean
  /** Signed on this version, but the data it attests to has changed since. */
  invalidated?: boolean
  checkedByName: string | null
  checkedAt: string | null
}

/**
 * Something the letter can cite, for the attorney's side-by-side check: an
 * enclosed exhibit, or a timeline/ledger line read from a page of one.
 */
export interface DemandSource {
  /** As written in the letter: "Ex. 3, p. 4", "Ex. 3", or "Exhibit 3". */
  ref: string
  exhibit: number
  page: number | null
  fileId: string | null
  fileUrl: string | null
  /** What the line says, e.g. "Mar 3, 2026 — City ER: ER visit". */
  label: string
  quote: string | null
  kind: 'visit' | 'charge' | 'exhibit'
}

export interface DemandIntelligence {
  sources: DemandSource[]
  readiness: { score: number; band: 'ready' | 'nearly_ready' | 'needs_work' | 'not_ready'; factors: ReadinessFactor[] }
  valuation: {
    p25: number | null
    expected: number | null
    p75: number | null
    source: SuperDemandValuation['source']
    specials: number
    general: number
    demand: number
    currentOffer: number | null
    demandToExpected: number | null
    offerToDemand: number | null
    demandMultipleOfSpecials: number | null
    position: 'below_range' | 'in_range' | 'above_range' | 'unknown'
  }
  weaknesses: DemandWeakness[]
  statementConfidence: StatementConfidence[]
  qualityCheck: QualityCheck[]
  approvalGate: { items: ApprovalGateItem[]; complete: boolean; signedVersion: number | null; stale: boolean }
}

export const APPROVAL_GATE_ITEMS: Array<{ key: string; label: string }> = [
  { key: 'facts_reviewed', label: 'I reviewed the statement of facts and liability analysis for accuracy.' },
  { key: 'medical_reviewed', label: 'The injuries, diagnoses and treatment chronology match the medical records.' },
  { key: 'damages_reconciled', label: 'Every damages figure reconciles to the bills, wage records and other proof.' },
  { key: 'exhibits_verified', label: 'The exhibits are complete, correctly numbered, and belong to this client.' },
  { key: 'confidence_reviewed', label: 'Every Orange and Red statement was supported, softened, or removed.' },
  { key: 'demand_authorized', label: 'The client authorized this demand amount, and I approve sending it.' },
]

export type StoredApprovalGate = {
  version: number | null
  /** `fingerprint`: the data the item attests to, as it was when signed. */
  items: Record<string, { checked: boolean; byName: string | null; at: string | null; fingerprint?: string | null }>
}

export function parseApprovalGate(raw: string | null | undefined): StoredApprovalGate {
  if (!raw) return { version: null, items: {} }
  try {
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && parsed.items && typeof parsed.items === 'object') {
      return { version: typeof parsed.version === 'number' ? parsed.version : null, items: parsed.items }
    }
  } catch {
    /* fall through */
  }
  return { version: null, items: {} }
}

/**
 * The gate signs one version of the letter. Any later edit or redraft makes it
 * stale, because the attorney approved words that are no longer the letter.
 *
 * With `fingerprints` (the current state of the data each item attests to), an
 * item signed against data that has since changed is `invalidated`: it no
 * longer counts as checked, while items whose data is unchanged keep their
 * signature.
 */
export function summarizeApprovalGate(
  raw: string | null | undefined,
  currentVersion: number,
  fingerprints?: Record<string, string> | null,
) {
  const stored = parseApprovalGate(raw)
  const stale = stored.version !== null && stored.version !== currentVersion
  const items: ApprovalGateItem[] = APPROVAL_GATE_ITEMS.map((item) => {
    const entry = stale ? undefined : stored.items[item.key]
    const invalidated = Boolean(
      entry?.checked && fingerprints && entry.fingerprint && fingerprints[item.key] && entry.fingerprint !== fingerprints[item.key],
    )
    const checked = Boolean(entry?.checked) && !invalidated
    return {
      key: item.key,
      label: item.label,
      checked,
      invalidated,
      checkedByName: checked ? entry?.byName ?? null : null,
      checkedAt: checked ? entry?.at ?? null : null,
    }
  })
  return { items, complete: items.every((i) => i.checked), signedVersion: stored.version, stale }
}

export function updateApprovalGate(
  raw: string | null | undefined,
  currentVersion: number,
  changes: Record<string, boolean>,
  actorName: string | null,
  fingerprints?: Record<string, string> | null,
): StoredApprovalGate {
  const stored = parseApprovalGate(raw)
  const base = stored.version === currentVersion ? stored.items : {}
  const next: StoredApprovalGate = { version: currentVersion, items: { ...base } }
  const now = new Date().toISOString()
  for (const item of APPROVAL_GATE_ITEMS) {
    if (!(item.key in changes)) continue
    next.items[item.key] = changes[item.key]
      ? { checked: true, byName: actorName, at: now, fingerprint: fingerprints?.[item.key] ?? null }
      : { checked: false, byName: null, at: null }
  }
  return next
}

const DAY = 24 * 60 * 60 * 1000

function exhibitsIn(ctx: SuperDemandContext, ...sections: ExhibitSection[]): number {
  return (ctx.caseRecord.exhibits ?? []).filter((e) => sections.includes(e.section)).length
}

/** Stretches with no care, measured from the end of everything before (a therapy course runs to its last visit). */
export function treatmentGaps(visits: Array<{ date: Date; end?: Date; provider: string }>, thresholdDays = 30) {
  const gaps: Array<{ from: Date; to: Date; days: number }> = []
  if (!visits.length) return gaps
  let covered = visits[0].end ?? visits[0].date
  for (let i = 1; i < visits.length; i += 1) {
    const days = Math.round((visits[i].date.getTime() - covered.getTime()) / DAY)
    if (days > thresholdDays) gaps.push({ from: covered, to: visits[i].date, days })
    const end = visits[i].end ?? visits[i].date
    if (end > covered) covered = end
  }
  return gaps
}

export function incidentDateOf(ctx: SuperDemandContext): Date | null {
  const raw = ctx.facts?.incident?.date
  if (!raw) return null
  const d = new Date(raw)
  return isNaN(d.getTime()) ? null : d
}

function readinessBand(score: number): DemandIntelligence['readiness']['band'] {
  if (score >= 85) return 'ready'
  if (score >= 70) return 'nearly_ready'
  if (score >= 50) return 'needs_work'
  return 'not_ready'
}

function buildReadiness(ctx: SuperDemandContext): DemandIntelligence['readiness'] {
  const record = ctx.caseRecord
  const liability = record.liability
  const totals = totalsOf(ctx)
  const visits = treatmentVisits(ctx)
  const factors: ReadinessFactor[] = []

  {
    let score = 0
    const notes: string[] = []
    if (liability?.faultTheory?.trim()) { score += 6; notes.push('fault theory written') }
    if (liability?.policeReportStatus === 'received') { score += 5; notes.push('police report received') }
    if (liability?.faultPosture === 'admitted') { score += 4; notes.push('fault admitted') }
    if (exhibitsIn(ctx, 'liability') > 0) { score += 5; notes.push(`${exhibitsIn(ctx, 'liability')} liability exhibit(s)`) }
    factors.push({ key: 'liability', label: 'Liability documentation', score: Math.min(score, 20), max: 20, note: notes.join(', ') || 'No liability record or exhibits yet' })
  }
  {
    let score = 0
    if (visits.length > 0) score += 10
    if (exhibitsIn(ctx, 'treatment') > 0) score += 10
    factors.push({
      key: 'medical_records',
      label: 'Medical records',
      score,
      max: 20,
      note: `${visits.length} dated visit(s), ${exhibitsIn(ctx, 'treatment')} medical record exhibit(s)`,
    })
  }
  {
    const itemized = (record.damageItems ?? []).filter((i) => i.category === 'medical').length > 0 || ctx.ledger.totalBilled > 0
    let score = 0
    if (totals.medical > 0) score += 5
    if (itemized) score += 5
    if (exhibitsIn(ctx, 'bills') > 0) score += 5
    factors.push({
      key: 'bills',
      label: 'Itemized medical specials',
      score,
      max: 15,
      note: totals.medical > 0 ? `${money(totals.medical)} in medical charges${exhibitsIn(ctx, 'bills') ? '' : ', no bill exhibits'}` : 'No medical charges recorded',
    })
  }
  {
    const status = record.medical?.status
    const done = status?.mmi || ['completed', 'discharged', 'mmi'].includes(String(status?.treatmentStatus || ''))
    const score = done ? 10 : status?.treatmentStatus === 'treating' ? 4 : 6
    factors.push({
      key: 'treatment_status',
      label: 'Treatment complete / MMI',
      score,
      max: 10,
      note: done ? 'Treatment complete or at MMI' : status?.treatmentStatus === 'treating' ? 'Client is still treating' : 'Treatment status not recorded',
    })
  }
  {
    const claimed = totals.lostWages > 0
    const documented = exhibitsIn(ctx, 'wages') > 0
    factors.push({
      key: 'wages',
      label: 'Wage-loss documentation',
      score: !claimed ? 10 : documented ? 10 : 3,
      max: 10,
      note: !claimed ? 'No wage loss claimed' : documented ? 'Wage loss documented' : 'Wage loss claimed without documentation',
    })
  }
  {
    let score = 0
    if (record.claim?.carrierName) score += 4
    if (record.claim?.claimNumber) score += 3
    if (record.claim?.adjusterName) score += 3
    factors.push({
      key: 'claim_info',
      label: 'Carrier and claim details',
      score,
      max: 10,
      note: [record.claim?.carrierName, record.claim?.claimNumber, record.claim?.adjusterName].filter(Boolean).join(' / ') || 'No carrier claim on file',
    })
  }
  {
    const v = ctx.valuation
    let score = 0
    let note = 'No model valuation for this case'
    if (v?.expected && v.expected > 0) {
      score = 5
      const ratio = totals.demand / v.expected
      if (ratio >= 0.9 && ratio <= 2.5) score = 10
      note = `Demand is ${ratio.toFixed(1)}x the expected value`
    }
    factors.push({ key: 'valuation', label: 'Valuation support', score, max: 10, note })
  }
  {
    const signed = Boolean(record.attorney?.name)
    const named = Boolean(record.clientName)
    factors.push({
      key: 'identity',
      label: 'Client and signing attorney',
      score: (signed ? 3 : 0) + (named ? 2 : 0),
      max: 5,
      note: [named ? 'client named' : 'client name missing', signed ? 'attorney signature block' : 'no assigned attorney'].join(', '),
    })
  }

  const score = Math.round(factors.reduce((s, f) => s + f.score, 0))
  return { score, band: readinessBand(score), factors }
}

function buildValuation(ctx: SuperDemandContext): DemandIntelligence['valuation'] {
  const totals = totalsOf(ctx)
  const v = ctx.valuation
  const expected = v?.expected && v.expected > 0 ? v.expected : null
  const p25 = v?.p25 && v.p25 > 0 ? v.p25 : null
  const p75 = v?.p75 && v.p75 > 0 ? v.p75 : null
  const offer = ctx.currentOffer && ctx.currentOffer > 0 ? ctx.currentOffer : null
  let position: DemandIntelligence['valuation']['position'] = 'unknown'
  if (p25 && p75) position = totals.demand < p25 ? 'below_range' : totals.demand > p75 * 1.5 ? 'above_range' : 'in_range'
  return {
    p25,
    expected,
    p75,
    source: v?.source ?? null,
    specials: totals.specials,
    general: totals.general,
    demand: totals.demand,
    currentOffer: offer,
    demandToExpected: expected ? Number((totals.demand / expected).toFixed(2)) : null,
    offerToDemand: offer && totals.demand > 0 ? Number((offer / totals.demand).toFixed(2)) : null,
    demandMultipleOfSpecials: totals.specials > 0 ? Number((totals.demand / totals.specials).toFixed(2)) : null,
    position,
  }
}

function buildWeaknesses(ctx: SuperDemandContext): DemandWeakness[] {
  const out: DemandWeakness[] = []
  const record = ctx.caseRecord
  const liability = record.liability
  const totals = totalsOf(ctx)
  const visits = treatmentVisits(ctx)
  const comparative = liability?.comparativeNegPct != null ? Number(liability.comparativeNegPct) : 0

  if (comparative > 0) {
    out.push({
      key: 'comparative_fault',
      severity: comparative >= 25 ? 'high' : 'medium',
      title: `Comparative fault of ${Math.round(comparative)}% is on the record`,
      detail: 'The adjuster will reduce the offer by at least this share and may argue for more.',
      mitigation: 'Address it directly in the liability analysis with the evidence that limits the allocation.',
    })
  }
  const charges = (record.damageItems ?? []).filter((i) => i.category === 'medical')
  const billedMedical = charges.reduce((s, i) => s + (i.billed ?? (Number(i.amount) || 0)), 0)
  const paidOrOwedMedical = charges.reduce((s, i) => s + (i.paidOrOwed ?? (Number(i.amount) || 0)), 0)
  if (
    record.medicalSpecialsMeasure !== 'paid_or_owed' &&
    String(ctx.assessment.venueState || '').toUpperCase() === 'CA' &&
    billedMedical - paidOrOwedMedical >= 1
  ) {
    out.push({
      key: 'billed_vs_paid',
      severity: 'high',
      title: `Medical specials are claimed at ${money(billedMedical)} billed; ${money(paidOrOwedMedical)} was paid or is owed`,
      detail:
        'California limits past medical to the amounts paid or still owed (Howell v. Hamilton Meats). Expect the adjuster to cut the specials to that figure.',
      mitigation: 'Switch the Damages tab to "Paid + still owed", or be ready to defend the billed figures.',
    })
  }
  if (liability && liability.policeReportStatus !== 'received' && exhibitsIn(ctx, 'liability') === 0) {
    out.push({
      key: 'no_liability_proof',
      severity: 'high',
      title: 'No police report or liability exhibits',
      detail: 'Liability rests on the narrative alone.',
      mitigation: 'Obtain the police report, scene photos, or witness statements before sending.',
    })
  }
  const incident = incidentDateOf(ctx)
  if (incident && visits.length) {
    const delay = Math.round((visits[0].date.getTime() - incident.getTime()) / DAY)
    if (delay > 7) {
      out.push({
        key: 'delayed_treatment',
        severity: delay > 30 ? 'high' : 'medium',
        title: `First treatment ${delay} days after the incident`,
        detail: 'Carriers argue a delay means the injury was minor or caused by something else.',
        mitigation: 'Explain the delay (symptom onset, access to care) and cite records documenting early complaints.',
      })
    }
  }
  for (const gap of treatmentGaps(visits)) {
    out.push({
      key: `gap_${gap.from.toISOString().slice(0, 10)}`,
      severity: gap.days > 90 ? 'high' : 'medium',
      title: `${gap.days}-day gap in treatment`,
      detail: `No treatment between ${longDate(gap.from)} and ${longDate(gap.to)}.`,
      mitigation: 'Document the reason for the gap (home exercise program, scheduling, insurance) in the chronology.',
    })
  }
  const status = record.medical?.status
  if (status?.treatmentStatus === 'treating' && !status?.mmi) {
    out.push({
      key: 'still_treating',
      severity: 'medium',
      title: 'Client is still treating',
      detail: 'Damages are not final; a demand now may undervalue the claim.',
      mitigation: 'Include a supported future-care projection, or hold the demand until MMI.',
    })
  }
  if (totals.lostWages > 0 && exhibitsIn(ctx, 'wages') === 0) {
    out.push({
      key: 'undocumented_wages',
      severity: 'medium',
      title: 'Wage loss claimed without documentation',
      detail: `${money(totals.lostWages)} in lost wages has no employer letter or pay records attached.`,
      mitigation: 'Attach an employer wage-verification letter or pay stubs.',
    })
  }
  if (totals.specials > 0 && totals.demand / totals.specials > 10) {
    out.push({
      key: 'high_multiple',
      severity: 'low',
      title: `Demand is ${(totals.demand / totals.specials).toFixed(1)}x the economic damages`,
      detail: 'A high multiple invites a low first offer unless the injury severity is well documented.',
      mitigation: 'Support the non-economic damages with specifics: duration, limitations, and lasting effects.',
    })
  }
  if (totals.medical === 0) {
    out.push({
      key: 'no_specials',
      severity: 'high',
      title: 'No medical charges recorded',
      detail: 'Without specials there is no anchor for the demand.',
      mitigation: 'Enter the itemized medical bills on the Damages tab.',
    })
  }
  const order = { high: 0, medium: 1, low: 2 }
  return out.sort((a, b) => order[a.severity] - order[b.severity])
}

function buildStatementConfidence(ctx: SuperDemandContext): StatementConfidence[] {
  const record = ctx.caseRecord
  const liability = record.liability
  const totals = totalsOf(ctx)
  const out: StatementConfidence[] = []
  const sec = Object.fromEntries(letterSections(ctx).map((x) => [x.key, x.label])) as Partial<Record<DemandSectionKey, string>>
  // A statement in a section the firm's template leaves out is not in the letter to grade.
  const add = (key: string, section: string | undefined, statement: string, level: ConfidenceLevel, basis: string) => {
    if (section) out.push({ key, section, statement, level, basis })
  }

  // Green: a document backs it. Yellow: the attorney entered it on the case.
  // Orange: only the claimant said it. Red: nothing in the record supports it.
  const narrative = String(ctx.facts?.incident?.narrative || '').trim()
  add(
    'facts',
    sec.facts,
    'How the incident happened',
    exhibitsIn(ctx, 'liability') > 0 ? 'green' : liability?.faultTheory ? 'yellow' : narrative ? 'orange' : 'red',
    exhibitsIn(ctx, 'liability') > 0
      ? 'Corroborated by liability exhibits'
      : liability?.faultTheory
        ? 'Attorney-entered liability record'
        : narrative
          ? 'Claimant intake narrative only'
          : 'No narrative on the case; default text used',
  )
  add(
    'liability',
    sec.liability,
    'Your insured was at fault',
    liability?.faultPosture === 'admitted' || liability?.policeReportStatus === 'received'
      ? 'green'
      : liability?.faultTheory
        ? 'yellow'
        : narrative
          ? 'orange'
          : 'red',
    liability?.faultPosture === 'admitted'
      ? 'Fault admitted'
      : liability?.policeReportStatus === 'received'
        ? 'Police report received'
        : liability?.faultTheory
          ? 'Attorney fault theory, no report'
          : 'Boilerplate liability paragraph',
  )
  if (liability?.policeReportStatus) {
    add(
      'police_report',
      sec.liability_evidence,
      'The police report documents the incident',
      liability.policeReportStatus === 'received' ? (exhibitsIn(ctx, 'liability') > 0 ? 'green' : 'yellow') : 'red',
      liability.policeReportStatus === 'received' ? 'Report status: received' : `Report status: ${liability.policeReportStatus}`,
    )
  }
  if (liability?.witnessCount || liability?.hasWitnesses) {
    add('witnesses', sec.liability_evidence, 'Independent witnesses corroborate the account', exhibitsIn(ctx, 'liability') > 0 ? 'green' : 'yellow', 'Witnesses recorded on the liability tab')
  }
  const diagnoses = diagnosesOf(ctx)
  const injuries = describeInjuries(ctx.facts)
  add(
    'injuries',
    sec.injuries,
    'The injuries and diagnoses listed',
    diagnoses.length && exhibitsIn(ctx, 'treatment') > 0 ? 'green' : diagnoses.length ? 'yellow' : injuries.length ? 'orange' : 'red',
    diagnoses.length ? `${diagnoses.length} provider diagnosis(es)${exhibitsIn(ctx, 'treatment') ? ' with records' : ', no record exhibits'}` : injuries.length ? 'Claimant-reported injuries only' : 'No injuries recorded',
  )
  const visits = treatmentVisits(ctx)
  // Lines entered on the Medical and Damages tabs are green only when each one
  // cites the record page it was read from; an exhibit of the right type being
  // enclosed somewhere is not the same as the figure being on it.
  const tabVisits = (record.medical?.entries ?? []).filter((e) => !e.isFuture)
  const sourcedVisits = tabVisits.filter((e) => e.sourceFileId).length
  const chargeItems = (record.damageItems ?? []).filter((i) => i.category === 'medical')
  const sourcedCharges = chargeItems.filter((i) => i.sourceFileId).length
  const pageNote = (sourced: number, total: number, noun: string) =>
    sourced === total ? `every ${noun} cites a record page` : `${sourced} of ${total} ${noun}s cite a record page`
  add(
    'chronology',
    sec.chronology,
    'The treatment dates and providers',
    tabVisits.length
      ? sourcedVisits === tabVisits.length
        ? 'green'
        : 'yellow'
      : visits.length && exhibitsIn(ctx, 'treatment') > 0
        ? 'green'
        : visits.length
          ? 'yellow'
          : 'red',
    tabVisits.length
      ? `${tabVisits.length} visit(s); ${pageNote(sourcedVisits, tabVisits.length, 'visit')}`
      : visits.length
        ? `${visits.length} dated visit(s)`
        : 'No dated visits; records-on-request language used',
  )
  add(
    'specials',
    sec.specials,
    `Medical charges of ${money(totals.medical)}`,
    totals.medical > 0 && chargeItems.length
      ? sourcedCharges === chargeItems.length
        ? 'green'
        : 'yellow'
      : totals.medical > 0 && exhibitsIn(ctx, 'bills') > 0
        ? 'green'
        : totals.medical > 0
          ? 'yellow'
          : 'red',
    totals.medical > 0
      ? chargeItems.length
        ? `${chargeItems.length} charge(s); ${pageNote(sourcedCharges, chargeItems.length, 'charge')}`
        : exhibitsIn(ctx, 'bills') > 0
          ? 'Itemized and backed by bill exhibits'
          : 'Entered amounts, no bill exhibits'
      : 'No charges recorded',
  )
  if (totals.futureMedical > 0 || record.medical?.status?.futureTreatment) {
    add(
      'future_medical',
      sec.future_medical,
      totals.futureMedical > 0 ? `Future care of ${money(totals.futureMedical)}` : 'Recommended future care',
      record.medical?.status?.futureTreatment && totals.futureMedical > 0 ? 'yellow' : 'orange',
      record.medical?.status?.futureTreatment ? 'Provider recommendation recorded' : 'Projection without a recorded recommendation',
    )
  }
  if (totals.lostWages > 0) {
    add(
      'wages',
      sec.wages,
      `Lost wages of ${money(totals.lostWages)}`,
      exhibitsIn(ctx, 'wages') > 0 ? 'green' : (record.damageItems ?? []).some((i) => i.category === 'lost_wages') ? 'yellow' : 'orange',
      exhibitsIn(ctx, 'wages') > 0 ? 'Wage documentation enclosed' : 'No wage documentation enclosed',
    )
  }
  if (totals.otherEconomic > 0) {
    add('other_damages', sec.other_economic, `Other economic losses of ${money(totals.otherEconomic)}`, exhibitsIn(ctx, 'damages') > 0 ? 'green' : 'yellow', exhibitsIn(ctx, 'damages') > 0 ? 'Supporting exhibits enclosed' : 'Entered amounts only')
  }
  const status = record.medical?.status
  add(
    'non_economic',
    sec.non_economic,
    'Pain, suffering and loss of enjoyment',
    (status?.symptoms ?? []).length && visits.length ? 'yellow' : visits.length ? 'orange' : 'red',
    (status?.symptoms ?? []).length ? 'Ongoing symptoms recorded' : 'General description; add specifics from the client',
  )
  const expected = ctx.valuation?.expected
  add(
    'demand',
    sec.settlement_demand,
    `Demand of ${money(totals.demand)}`,
    !expected ? 'orange' : totals.demand <= (ctx.valuation?.p75 ?? expected) * 2.5 ? 'green' : 'yellow',
    expected ? `Model expected value ${money(expected)}` : 'No model valuation to compare against',
  )
  return out
}

function buildQualityCheck(ctx: SuperDemandContext, content: string): QualityCheck[] {
  const checks: QualityCheck[] = []
  const record = ctx.caseRecord
  const totals = totalsOf(ctx)
  const exhibits = record.exhibits ?? []

  {
    const lines = content.split(/\r?\n/).map((l) => l.trim())
    const expected = letterSections(ctx).map((sec) => sec.heading)
    const missing = expected.filter((h) => !lines.includes(h))
    const placeholders = PLACEHOLDER_PATTERNS.filter((p) => p.test(content)).map((p) => p.source.replace(/\\/g, ''))
    const n = expected.length
    checks.push({
      key: 'completeness',
      label: 'Section completeness',
      status: missing.length ? 'fail' : placeholders.length ? 'warn' : 'pass',
      detail: missing.length
        ? `${missing.length} of ${n} sections are missing from the letter.`
        : placeholders.length
          ? `All ${n} sections are present, but some still contain placeholder text.`
          : `All ${n} sections are present and filled in.`,
      items: [...missing, ...placeholders.map((p) => `Placeholder: "${p}"`)],
    })
  }
  {
    const issues: string[] = []
    const items = record.damageItems ?? []
    if (items.length) {
      const sum = items.reduce((s, i) => s + (Number(i.amount) || 0), 0)
      const accounted = totals.medical + totals.futureMedical + totals.lostWages + totals.earningCapacity + totals.otherEconomic
      if (Math.round(sum) !== Math.round(accounted)) issues.push(`Itemized damages total ${money(sum)} but the letter accounts for ${money(accounted)}.`)
    }
    const categories = totals.medical + totals.futureMedical + totals.lostWages + totals.earningCapacity + totals.otherEconomic
    if (Math.round(categories) !== Math.round(totals.specials)) {
      issues.push(`The economic categories add up to ${money(categories)}, not the ${money(totals.specials)} total.`)
    }
    if (totals.specials > totals.demand) issues.push(`Economic damages (${money(totals.specials)}) exceed the demand (${money(totals.demand)}).`)
    if (totals.demand <= 0) issues.push('No demand amount is set.')
    checks.push({
      key: 'reconciliation',
      label: 'Damages reconciliation',
      status: issues.length ? 'fail' : 'pass',
      detail: issues.length
        ? 'The damages figures do not reconcile.'
        : `Economic damages total ${money(totals.specials)} across their categories. The demand of ${money(totals.demand)} exceeds them by ${money(totals.general)}, the attorney's non-economic valuation; the letter does not present it as a documented figure.`,
      items: issues,
    })
  }
  {
    const issues: string[] = []
    const incident = incidentDateOf(ctx)
    const now = Date.now()
    for (const e of record.medical?.entries ?? []) {
      if (e.isFuture) continue
      if (!e.startDate) { issues.push(`${e.provider}: visit has no date.`); continue }
      const d = new Date(e.startDate).getTime()
      if (incident && d < incident.getTime() - DAY) issues.push(`${e.provider}: ${longDate(e.startDate)} is before the date of loss.`)
      if (d > now + DAY) issues.push(`${e.provider}: ${longDate(e.startDate)} is in the future but not marked as future care.`)
    }
    checks.push({
      key: 'chronology',
      label: 'Chronology',
      status: issues.length ? 'fail' : 'pass',
      detail: issues.length ? 'Some treatment dates are missing or impossible.' : 'Treatment dates are complete and consistent with the date of loss.',
      items: issues,
    })
  }
  {
    const gaps = treatmentGaps(treatmentVisits(ctx))
    checks.push({
      key: 'gaps',
      label: 'Treatment gaps',
      status: gaps.length ? 'warn' : 'pass',
      detail: gaps.length ? `${gaps.length} gap(s) longer than 30 days.` : 'No gaps longer than 30 days.',
      items: gaps.map((g) => `${g.days} days: ${longDate(g.from)} to ${longDate(g.to)}`),
    })
  }
  {
    const seen = new Map<string, number>()
    for (const i of record.damageItems ?? []) {
      const when = i.incurredAt ? new Date(i.incurredAt as any).toISOString().slice(0, 10) : ''
      const key = `${i.category}|${(i.provider || '').toLowerCase()}|${when}|${Math.round(Number(i.amount) || 0)}`
      seen.set(key, (seen.get(key) || 0) + 1)
    }
    const dups = [...seen.entries()].filter(([, n]) => n > 1).map(([k, n]) => {
      const [cat, provider, when, amount] = k.split('|')
      return `${n}\u00d7 ${provider || cat} ${when ? `on ${when} ` : ''}for ${money(Number(amount))}`
    })
    checks.push({
      key: 'duplicates',
      label: 'Duplicate charges',
      status: dups.length ? 'warn' : 'pass',
      detail: dups.length ? 'Possible duplicate charges would overstate the specials.' : 'No duplicate charges found.',
      items: dups,
    })
  }
  {
    const issues: string[] = []
    const visits = treatmentVisits(ctx)
    if (visits.length && exhibitsIn(ctx, 'treatment') === 0) issues.push('Treatment is described but no medical records are enclosed.')
    if (totals.medical > 0 && exhibitsIn(ctx, 'bills') === 0) issues.push('Medical charges are claimed but no bills are enclosed.')
    if (totals.lostWages > 0 && exhibitsIn(ctx, 'wages') === 0) issues.push('Lost wages are claimed but no wage documentation is enclosed.')
    if (record.liability?.policeReportStatus === 'received' && exhibitsIn(ctx, 'liability') === 0) issues.push('The police report is cited but not enclosed.')
    checks.push({
      key: 'missing_records',
      label: 'Missing records',
      status: issues.length ? (visits.length && exhibitsIn(ctx, 'treatment') === 0 ? 'fail' : 'warn') : 'pass',
      detail: issues.length ? 'Claims in the letter are not backed by enclosed records.' : 'Every claimed category has supporting records enclosed.',
      items: issues,
    })
  }
  {
    const allowed = new Set<string>(['$0'])
    for (const n of [
      totals.medical, totals.futureMedical, totals.lostWages, totals.earningCapacity, totals.otherEconomic,
      totals.specials, totals.general, totals.demand, ctx.ledger.totalBilled,
      ...(record.damageItems ?? []).map((i) => Number(i.amount) || 0),
      ...(record.damageItems ?? []).map((i) => Number(i.billed) || 0),
      (record.damageItems ?? []).filter((i) => i.category === 'medical').reduce((s, i) => s + (i.billed ?? (Number(i.amount) || 0)), 0),
      ...(record.medical?.entries ?? []).map((e) => Number(e.billedAmount) || 0),
      ...ctx.ledger.entries.map((e) => Number(e.billedAmount) || 0),
    ]) {
      if (n > 0) for (const m of moneyMentions(money(n))) allowed.add(m)
    }
    // Explicit dollar amounts only: bare figures in a letter are mostly years,
    // claim numbers and report numbers.
    const unknown = [
      ...new Set((content.match(/\$[\d,]+(?:\.\d+)?/g) || []).map((m) => `$${Math.round(Number(m.replace(/[$,]/g, '')))}`)),
    ].filter((m) => !allowed.has(m))
    checks.push({
      key: 'unsupported_assertions',
      label: 'Unsupported assertions',
      status: unknown.length ? 'warn' : 'pass',
      detail: unknown.length ? 'The letter mentions amounts that are not in the case record.' : 'Every dollar amount in the letter traces to the case record.',
      items: unknown.map((m) => `${m} is not in the case record`),
    })
  }
  {
    const enclosed = new Set(exhibits.map((e) => String(e.number)))
    const cited = new Set<string>()
    for (const m of content.matchAll(/See Exhibits? ([\d,\s\u2013-]+)/g)) {
      for (const part of m[1].split(',')) {
        const [a, b] = part.trim().split(/[\u2013-]/).map((x) => Number(x))
        if (!Number.isFinite(a)) continue
        for (let n = a; n <= (Number.isFinite(b) ? b : a); n += 1) cited.add(String(n))
      }
    }
    const missing = [...cited].filter((n) => !enclosed.has(n)).map((n) => `Exhibit ${n} is cited but not enclosed`)
    const uncited = [...enclosed].filter((n) => !cited.has(n)).map((n) => `Exhibit ${n} is enclosed but never cited`)
    checks.push({
      key: 'exhibits',
      label: 'Exhibit references',
      status: missing.length ? 'fail' : uncited.length ? 'warn' : exhibits.length ? 'pass' : 'warn',
      detail: missing.length
        ? 'The letter cites exhibits that are not enclosed.'
        : uncited.length
          ? 'Some exhibits are enclosed without being cited in the letter.'
          : exhibits.length
            ? `${exhibits.length} exhibit(s) enclosed and cited.`
            : 'No exhibits are enclosed.',
      items: [...missing, ...uncited],
    })
  }
  return checks
}

const shortDate = (d: Date | string | null | undefined) => {
  if (!d) return null
  const date = typeof d === 'string' ? new Date(d) : d
  return isNaN(date.getTime())
    ? null
    : date.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' })
}

/** Every exhibit and every page-cited line the letter can point at. */
export function buildDemandSources(record: DemandCaseRecord): DemandSource[] {
  const exhibits = record.exhibits ?? []
  const byFile = new Map(exhibits.filter((e) => e.fileId).map((e) => [e.fileId as string, e]))
  const sources: DemandSource[] = []
  const lineSource = (
    row: { sourceFileId?: string | null; sourcePage?: number | null; sourceQuote?: string | null },
    label: string,
    kind: 'visit' | 'charge',
  ) => {
    const ex = row.sourceFileId ? byFile.get(row.sourceFileId) : undefined
    if (!ex) return
    sources.push({
      ref: `Ex. ${ex.number}${row.sourcePage ? `, p. ${row.sourcePage}` : ''}`,
      exhibit: ex.number,
      page: row.sourcePage ?? null,
      fileId: ex.fileId ?? null,
      fileUrl: ex.fileUrl ?? null,
      label,
      quote: row.sourceQuote ?? null,
      kind,
    })
  }
  for (const e of record.medical?.entries ?? []) {
    const when = shortDate(e.startDate)
    const what = [e.diagnosis, e.visitType?.replace(/_/g, ' ')].filter(Boolean).join(' \u2014 ')
    lineSource(e, `${when ? `${when} \u2014 ` : ''}${e.provider}${what ? `: ${what}` : ''}`, 'visit')
  }
  for (const i of record.damageItems ?? []) {
    const when = shortDate(i.incurredAt)
    lineSource(
      i,
      `${i.provider ? `${i.provider} \u2014 ` : ''}${i.description}${when ? ` (${when})` : ''}: ${money(Number(i.amount) || 0)}`,
      'charge',
    )
  }
  for (const ex of exhibits.slice().sort((a, b) => a.number - b.number)) {
    sources.push({
      ref: `Exhibit ${ex.number}`,
      exhibit: ex.number,
      page: null,
      fileId: ex.fileId ?? null,
      fileUrl: ex.fileUrl ?? null,
      label: ex.label,
      quote: null,
      kind: 'exhibit',
    })
  }
  return sources
}

/** "(Ex. 3, p. 4)" and "(Ex. 3)" citations written in the letter. */
export function pinpointCitations(content: string): Array<{ exhibit: number; page: number | null; text: string }> {
  const out: Array<{ exhibit: number; page: number | null; text: string }> = []
  for (const m of content.matchAll(/\bEx\. (\d+)(?:, p\. (\d+))?/g)) {
    out.push({ exhibit: Number(m[1]), page: m[2] ? Number(m[2]) : null, text: m[0] })
  }
  return out
}

function pinpointCheck(content: string, record: DemandCaseRecord, sources: DemandSource[]): QualityCheck {
  const enclosed = new Set((record.exhibits ?? []).map((e) => e.number))
  const backed = new Set(sources.filter((s) => s.kind !== 'exhibit').map((s) => `${s.exhibit}|${s.page ?? ''}`))
  const cites = pinpointCitations(content)
  const notEnclosed = new Set<string>()
  const unbacked = new Set<string>()
  for (const c of cites) {
    if (!enclosed.has(c.exhibit)) notEnclosed.add(`${c.text} cites an exhibit that is not enclosed`)
    else if (c.page != null && !backed.has(`${c.exhibit}|${c.page}`)) {
      unbacked.add(`${c.text} is not the page any reviewed record line was read from`)
    }
  }
  const pageCited = sources.filter((s) => s.kind !== 'exhibit').length
  return {
    key: 'pinpoint_citations',
    label: 'Page citations',
    status: notEnclosed.size ? 'fail' : unbacked.size ? 'warn' : cites.length ? 'pass' : pageCited ? 'warn' : 'pass',
    detail: notEnclosed.size
      ? 'The letter cites pages of exhibits that are not enclosed.'
      : unbacked.size
        ? 'Some page citations were typed in rather than read from the record. Check them against the page.'
        : cites.length
          ? `${cites.length} page citation(s), each tied to a reviewed record line.`
          : pageCited
            ? 'Record lines cite their pages, but the letter has no page citations. Redraft to include them.'
            : 'No page citations yet. Accept findings on the Medical and Damages tabs to add them.',
    items: [...notEnclosed, ...unbacked],
  }
}

function recordConflictCheck(record: DemandCaseRecord | undefined): QualityCheck {
  const conflicts = record?.recordConflicts ?? []
  return {
    key: 'record_conflicts',
    label: 'Records agree with the case',
    status: conflicts.length ? 'warn' : 'pass',
    detail: conflicts.length
      ? `${conflicts.length} record(s) disagree with the case. An adjuster will find these; resolve each one, or reject the finding if the record is wrong.`
      : 'No uploaded record contradicts the case facts, liability or insurance details.',
    items: conflicts.slice(0, 20),
  }
}

export function analyzeDemandIntelligence(
  ctx: SuperDemandContext,
  letter: { content: string; currentVersion: number; approvalChecklist?: string | null },
): DemandIntelligence {
  const sources = buildDemandSources(ctx.caseRecord)
  return {
    sources,
    readiness: buildReadiness(ctx),
    valuation: buildValuation(ctx),
    weaknesses: buildWeaknesses(ctx),
    statementConfidence: buildStatementConfidence(ctx),
    qualityCheck: [
      ...buildQualityCheck(ctx, letter.content),
      pinpointCheck(letter.content, ctx.caseRecord, sources),
      recordConflictCheck(ctx.caseRecord),
    ],
    approvalGate: summarizeApprovalGate(letter.approvalChecklist, letter.currentVersion),
  }
}
