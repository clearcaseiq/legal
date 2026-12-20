/**
 * Cleans the text read out of uploaded medical records and bills before any of
 * it is treated as a medical fact.
 *
 * Record text carries a lot that is not about the patient's care: watermarks,
 * page furniture, disclaimers, and on QA fixtures, "SYNTHETIC TEST DATA"
 * banners. The upload pipeline used to take the first line naming a clinic as
 * the provider and the first two sentences as the summary, so a banner became
 * the provider, the diagnosis text and every timeline row. PDF text often comes
 * out as a single line, which made "first line" mean "the whole document".
 *
 * Everything here is deterministic and dependency-free so the upload pipeline
 * and the read-time chronology can share it (the chronology re-derives events
 * from stored OCR text, which cleans files uploaded before this existed).
 */

/** Words that mark a passage as about the document rather than the care. */
const BOILERPLATE_RE =
  /\b(fictional|fictitious|synthetic|simulated|not authentic|not a real|qa material|qa requirements?|qa extraction|test data|test inputs?|for testing|watermark|sample only|specimen|placeholder|not for insurance|legal submission|not evidence of|disclaimer|confidentiality notice|do not (?:characterize|copy|distribute|assert))\b/i

/** A run of three or more ALL-CAPS words, the shape of a banner or watermark. */
const CAPS_RUN_RE = /(?:\b[A-Z][A-Z0-9'&.,/()]*\b(?:\s+[-–—]\s+|\s+)){2,}\b[A-Z][A-Z0-9'&.,/()]*\b/g

const PAGE_FURNITURE_RE = [/--\s*\d+\s+of\s+\d+\s*--/gi, /\bPage\s+\d+(?:\s+of\s+\d+)?\b/g]

export function isBoilerplate(text: string | null | undefined): boolean {
  return Boolean(text) && BOILERPLATE_RE.test(String(text))
}

/** Remove page furniture and banner/watermark runs; keep everything else in place. */
export function stripBoilerplate(text: string | null | undefined): string {
  let out = String(text || '')
  for (const re of PAGE_FURNITURE_RE) out = out.replace(re, ' ')
  out = out.replace(CAPS_RUN_RE, (run) => (BOILERPLATE_RE.test(run) ? ' ' : run))
  return out.replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').trim()
}

/** Sentences that say something about the care, for summaries. */
export function clinicalSentences(text: string | null | undefined): string[] {
  return stripBoilerplate(text)
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 3 && !BOILERPLATE_RE.test(s))
}

export function summarizeClinicalText(text: string | null | undefined): string {
  return clinicalSentences(text).slice(0, 2).join(' ').slice(0, 500)
}

// ---- Synthetic / test document detection ------------------------------------

const STRONG_SYNTHETIC: Array<[RegExp, string]> = [
  [/synthetic (?:test )?data/i, 'synthetic test data'],
  [/not a real (?:record|document|patient|bill)/i, 'not a real record'],
  [/not authentic evidence/i, 'not authentic evidence'],
  [/\bqa material\b/i, 'QA material'],
  [/\bfictional\b/i, 'fictional'],
  [/\bfictitious\b/i, 'fictitious'],
  [/for testing purposes/i, 'for testing purposes'],
  [/\bspecimen (?:copy|document|record)\b/i, 'specimen'],
  [/\bsample (?:record|document|bill|report)s? only\b/i, 'sample only'],
]
const WEAK_SYNTHETIC: Array<[RegExp, string]> = [
  [/\bsimulated\b/i, 'simulated'],
  [/\bdemo\b/i, 'demo'],
  [/\btest data\b/i, 'test data'],
  [/\bplaceholder\b/i, 'placeholder'],
]

/**
 * The labels that mark a document as test or sample material, or [] for a
 * genuine record. One strong label is enough; weak ones ("demo", "simulated")
 * appear in real records too, so it takes two.
 */
export function detectSyntheticMarkers(text: string | null | undefined): string[] {
  const s = String(text || '')
  if (!s) return []
  const strong = STRONG_SYNTHETIC.filter(([re]) => re.test(s)).map(([, label]) => label)
  const weak = WEAK_SYNTHETIC.filter(([re]) => re.test(s)).map(([, label]) => label)
  if (strong.length === 0 && weak.length < 2) return []
  return [...strong, ...weak]
}

// ---- Providers ----------------------------------------------------------------

const FACILITY_WORD =
  '(?:Hospital|Clinic|Medical Center|Medical Group|Health(?:care)?|Urgent Care|Emergency(?: Department| Room)?|Imaging|Radiology|Physical Therapy|Therapy|Rehab(?:ilitation)?|Orthopa?edics?|Chiropractic|Pain (?:Management|Center)|Neurology|Lab(?:oratory|s)?|Pharmacy|Surgery Center|Associates)'

/** Column headers and labels that sit in front of a provider name in a table row. */
const LEADING_LABELS = new Set(
  [
    'date', 'dos', 'service', 'services', 'provider', 'providers', 'facility', 'cpt', 'hcpcs', 'icd', 'code', 'codes',
    'charge', 'charges', 'amount', 'description', 'billing', 'summary', 'itemized', 'units', 'fee', 'page', 'line',
    'item', 'total', 'visit', 'patient', 'account', 'statement', 'client', 'case', 'name', 'from', 'to', 'remit',
  ],
)

/**
 * A provider name fit to show an attorney, or null. Strips table labels from
 * the front, and refuses banners, disclaimers and anything sentence-length.
 */
export function cleanProviderName(raw: string | null | undefined): string | null {
  let tokens = String(raw || '')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
  while (tokens.length && LEADING_LABELS.has(tokens[0].toLowerCase().replace(/[^a-z]/g, ''))) tokens = tokens.slice(1)
  let name = tokens.join(' ').replace(/^[^A-Za-z]+|[^A-Za-z.)]+$/g, '')
  // "Harbor Family Medicine (fictional)": the bracketed label is not part of the name.
  const label = /\s*\(([^()]{1,40})\)$/.exec(name)
  if (label && isBoilerplate(label[1])) name = name.slice(0, label.index).trim()
  if (!name || name.length < 3 || name.length > 80 || tokens.length > 8) return null
  if (isBoilerplate(name)) return null
  // A banner is mostly capitals; a facility name is mixed case or short.
  const letters = name.replace(/[^A-Za-z]/g, '')
  if (letters.length > 24 && letters === letters.toUpperCase()) return null
  return name
}

const PROVIDER_PHRASE_RE = new RegExp(`((?:[A-Z][A-Za-z&'.\\-]*\\s+){0,5}${FACILITY_WORD})\\b`, 'g')
const DOCTOR_RE = /\b(?:Dr\.?|Doctor)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2})/

/** The most-mentioned facility (or doctor) in the cleaned text. */
export function extractProviderName(text: string | null | undefined): string | undefined {
  const clean = stripBoilerplate(text)
  const counts = new Map<string, number>()
  for (const m of clean.matchAll(PROVIDER_PHRASE_RE)) {
    const name = cleanProviderName(m[1])
    if (name) counts.set(name, (counts.get(name) || 0) + 1)
  }
  const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
  if (best) return best
  const doctor = DOCTOR_RE.exec(clean)
  return doctor ? cleanProviderName(`Dr. ${doctor[1]}`) || undefined : undefined
}

// ---- Dates --------------------------------------------------------------------

const MONTH_NAMES = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const DATE_RE =
  /\b(\d{4})-(\d{2})-(\d{2})\b|\b(\d{1,2})\/(\d{1,2})\/(\d{2,4})\b|\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})\b/gi

function isoFromMatch(m: RegExpMatchArray): string | null {
  let y: number, mo: number, d: number
  if (m[1]) {
    y = Number(m[1]); mo = Number(m[2]); d = Number(m[3])
  } else if (m[4]) {
    y = Number(m[6].length === 2 ? `20${m[6]}` : m[6]); mo = Number(m[4]); d = Number(m[5])
  } else {
    y = Number(m[9]); mo = MONTH_NAMES.indexOf(m[7].slice(0, 3).toLowerCase()) + 1; d = Number(m[8])
  }
  if (!(mo >= 1 && mo <= 12 && d >= 1 && d <= 31 && y >= 1900 && y <= 2100)) return null
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

/**
 * What a date printed in a medical record is. Only `service`, `examination`,
 * `admission`, `imaging` and `discharge` are dates of care; `unlabeled` is a
 * date with nothing around it to say what it is.
 */
export type ClinicalDateKind =
  | 'birth'
  | 'injury'
  | 'admission'
  | 'service'
  | 'examination'
  | 'discharge'
  | 'imaging'
  | 'report'
  | 'signature'
  | 'future'
  | 'work_status'
  | 'unlabeled'

export type ClassifiedDate = {
  iso: string
  kind: ClinicalDateKind
  /** 1-based page, from the "-- N of M --" markers the PDF reader writes; null when the text has none. */
  page: number | null
  /** The record's own words around the date: the visit entry for a dated entry, else the line. */
  quote: string
  /** Offset of the date in the text it was read from. */
  index: number
}

export const CARE_DATE_KINDS: ReadonlySet<ClinicalDateKind> = new Set(['service', 'examination', 'admission', 'imaging', 'discharge'])

// Each pattern is tested against the text between the start of the date's line
// and the date, so a label only counts when it sits right in front of the date.
const LABEL_RULES: Array<[ClinicalDateKind, RegExp]> = [
  ['birth', /\b(?:dob|d\.o\.b\.?|date of birth|birth ?date|born(?: on)?)\b[\s:#-]*$/i],
  ['signature', /\b(?:e-?signed|electronically signed|signed|signature(?: date)?|attested|authenticated)\b[^.\n]{0,40}$/i],
  ['report', /\b(?:report date|date of report|reported on|dictated|transcribed|printed|generated|prepared|run date|statement date|finali[sz]ed|referral|referred|ordered|order date)\b[^.\n]{0,40}$/i],
  ['work_status', /\b(?:off work|out of work|no work|return(?:ing)? to (?:work|full duty|duty)|work note|work status|excused|light duty|modified duty)\b[^\n]{0,40}$/i],
  ['future', /\b(?:follow[- ]?up (?:on|scheduled(?: for| on)?|appointment(?: on| for)?)|next (?:visit|appointment)|scheduled (?:for|on)|appointment (?:on|for)|return (?:visit|to clinic)(?: on)?|recheck (?:on|in)|re-?evaluat(?:e|ion) on)\b[\s:#-]*$/i],
  ['injury', /\b(?:date of (?:injury|loss|accident|incident)|doi|dol|injury date|loss date|accident date|incident date|(?:collision|accident|crash|incident|injury|mvc|mva|fall)(?: (?:on|of|dated))?)\b[\s:#-]*$/i],
  ['discharge', /\bdischarg(?:e|ed)(?: date| on| summary)?\b[\s:#-]*$/i],
  ['admission', /\b(?:admi(?:t|tted|ssion)(?: date| on)?|arrival|arrived(?: on)?|triage)\b[\s:#-]*$/i],
  ['imaging', /\b(?:study date|date of study|scan date|date of scan|performed(?: on)?|acquired(?: on)?)\b[\s:#-]*$/i],
  ['examination', /\b(?:exam(?:ination)? date|date of exam(?:ination)?|examined(?: on)?|initial evaluation|evaluat(?:ed|ion)(?: on| date)?|seen on)\b[\s:#-]*$/i],
  ['service', /\b(?:date of service|dos|service date|visit date|date of visit|encounter date|visit(?: on)?)\b[\s:#-]*$/i],
]

/** A date that opens a line and is followed by what happened at the visit. */
const ENTRY_AFTER_RE = /^\s*[-–—:]?\s*(?:new patient|established patient|office|follow[- ]?up|visit|evaluation|re-?eval|consult|encounter|treatment|session|procedure|exam)/i
const LINE_OPENS_ENTRY_RE = new RegExp(`^[\\s•*\\-–]*(?:\\d{1,2}\\/\\d{1,2}\\/\\d{2,4}|\\d{4}-\\d{2}-\\d{2})${ENTRY_AFTER_RE.source.replace(/^\^/, '')}`, 'i')
const INJURY_AFTER_RE = /^\s*(?:motor vehicle |rear-end |auto |car )?(?:collision|accident|crash|mvc|mva)\b/i
const GENERIC_DATE_LABEL_RE = /\bdate\s*[:#-]?\s*$/i
const IMAGING_DOCUMENT_RE = /\b(?:imaging|radiology|mri|ct scan|x-?ray|ultrasound|radiograph)\b/i
const PAGE_MARKER_RE = /--\s*(\d+)\s+of\s+\d+\s*--/g

function lineBounds(text: string, index: number): [number, number] {
  const start = text.lastIndexOf('\n', index - 1) + 1
  const nl = text.indexOf('\n', index)
  return [start, nl === -1 ? text.length : nl]
}

/**
 * Every date in a record, each labelled with what it is. Labels are read from
 * the record itself: the words right before the date on its line, a dated entry
 * opening a line ("09/18/2026 - New patient visit"), and for a bare "Date:" the
 * kind of document. A date nothing identifies stays `unlabeled`; callers decide
 * what to do with it rather than this guessing.
 */
export function classifyDates(text: string | null | undefined): ClassifiedDate[] {
  const raw = String(text || '').replace(/\r/g, '')
  if (!raw) return []
  const pageEnds = [...raw.matchAll(PAGE_MARKER_RE)].map((m) => ({ at: m.index ?? 0, page: Number(m[1]) }))
  const pageAt = (i: number) => (pageEnds.length ? pageEnds.find((p) => p.at >= i)?.page ?? pageEnds[pageEnds.length - 1].page : null)
  const header = raw.slice(0, 300)
  const imagingDocument = IMAGING_DOCUMENT_RE.test(header)

  const found: ClassifiedDate[] = []
  for (const m of raw.matchAll(DATE_RE)) {
    const iso = isoFromMatch(m)
    if (!iso) continue
    const index = m.index ?? 0
    const [lineStart, lineEnd] = lineBounds(raw, index)
    const after = raw.slice(index + m[0].length, Math.min(lineEnd, index + m[0].length + 60))
    const opensLine = /^[\s•*\-–]*$/.test(raw.slice(lineStart, index))
    const opensEntry = opensLine && ENTRY_AFTER_RE.test(after)
    // A label the PDF reader wrapped onto the previous line ("off work through\n09/25/2026,
    // return 09/28/2026") still applies, unless that line finished a sentence or this line
    // opens a dated entry of its own.
    const lineOpensEntry = LINE_OPENS_ENTRY_RE.test(raw.slice(lineStart, lineEnd))
    let labelStart = lineStart
    if (!lineOpensEntry && lineStart > 0) {
      const [prevStart] = lineBounds(raw, lineStart - 1)
      if (!/[.:;!?]\s*$|^\s*$/.test(raw.slice(prevStart, lineStart - 1))) labelStart = prevStart
    }
    const before = raw.slice(Math.max(labelStart, index - 80), index).replace(/\n/g, ' ')

    let kind: ClinicalDateKind = 'unlabeled'
    if (opensEntry) kind = 'service'
    else {
      for (const [k, re] of LABEL_RULES) {
        if (re.test(before)) {
          kind = k
          break
        }
      }
    }
    if (kind === 'unlabeled') {
      if (INJURY_AFTER_RE.test(after)) kind = 'injury'
      else if (GENERIC_DATE_LABEL_RE.test(before) && imagingDocument) kind = 'imaging'
    }

    let quote = raw.slice(lineStart, lineEnd)
    if (kind === 'service' && opensLine) {
      // A dated entry runs until the next dated entry, page break or blank line.
      const rest = raw.slice(lineEnd + 1)
      const stop = rest.search(/\n(?=[\s•*\-–]*(?:\d{1,2}\/\d{1,2}\/\d{2,4}|\d{4}-\d{2}-\d{2})\b)|\n\s*\n|--\s*\d+\s+of\s+\d+\s*--/)
      quote = `${quote}\n${stop === -1 ? rest : rest.slice(0, stop)}`
    }
    found.push({ iso, kind, page: pageAt(index), quote: quote.replace(/\s+/g, ' ').trim().slice(0, 400), index })
  }
  return found
}

/**
 * Dates of care in the text, as YYYY-MM-DD, in order of first appearance.
 *
 * Dates the record labels as something else (birth, injury, signature, report,
 * work status, a future appointment) are left out. In a record that labels its
 * visits, an unlabelled date is narrative ("tingling resolved by 11/10"), not a
 * visit; in one that labels nothing, such as a bill's rows, it is kept.
 */
export function careDates(text: string | null | undefined): string[] {
  const dates = classifyDates(stripBannerLines(text))
  const labelsCare = dates.some((d) => CARE_DATE_KINDS.has(d.kind))
  const kept: string[] = []
  for (const d of dates) {
    if (kept.includes(d.iso)) continue
    if (CARE_DATE_KINDS.has(d.kind) || (d.kind === 'unlabeled' && !labelsCare)) kept.push(d.iso)
  }
  return kept
}

/** Drop banner/watermark runs but keep line breaks and page markers, which date labels depend on. */
function stripBannerLines(text: string | null | undefined): string {
  return String(text || '').replace(CAPS_RUN_RE, (run) => (BOILERPLATE_RE.test(run) ? ' ' : run))
}

const CARE_KIND_PREFERENCE: ClinicalDateKind[] = ['service', 'examination', 'imaging', 'admission', 'discharge']

/** Each date of care in a record with the occurrence that says the most about it (a visit entry first). */
export function careDateIndex(text: string | null | undefined): Map<string, ClassifiedDate> {
  const byIso = new Map<string, ClassifiedDate>()
  for (const d of classifyDates(stripBannerLines(text))) {
    if (!CARE_DATE_KINDS.has(d.kind)) continue
    const held = byIso.get(d.iso)
    if (!held || CARE_KIND_PREFERENCE.indexOf(d.kind) < CARE_KIND_PREFERENCE.indexOf(held.kind)) byIso.set(d.iso, d)
  }
  return byIso
}

/**
 * The kind of visit one dated entry describes, read from that entry alone, or
 * null when the entry does not say. A multi-visit record needs this: labelling
 * every visit from the whole document makes a PCP visit "Imaging" because a
 * later entry orders an MRI.
 */
export function careEventLabel(d: Pick<ClassifiedDate, 'kind' | 'quote'>): string | null {
  if (d.kind === 'imaging') return 'Imaging'
  if (d.kind === 'discharge') return 'Discharge'
  if (d.kind === 'examination') return 'Evaluation'
  if (d.kind !== 'service') return null
  const q = d.quote.toLowerCase()
  if (/\b(?:new patient|initial (?:visit|evaluation)|consult(?:ation)?)\b/.test(q)) return 'Initial evaluation'
  if (/\b(?:physical therapy|therapeutic|manual therapy|visit \d+ of \d+)\b/.test(q)) return 'Physical therapy'
  if (/\b(?:follow[- ]?up|office visit|established patient)\b/.test(q)) return 'Office visit'
  return null
}

export type ServiceDateDecision = {
  /** The date of service, or null when the record does not say which date it is. */
  iso: string | null
  kind: ClinicalDateKind | null
  page: number | null
  quote: string | null
  /** True when an attorney should confirm or choose the date. */
  needsReview: boolean
  reason: string
  /** Every date of care the record labels, earliest first (a multi-visit record has several). */
  visitDates: string[]
  /** Every date in the record with its classification, for the reviewer. */
  candidates: ClassifiedDate[]
}

/**
 * The date a record's care happened, read from what the record labels: the
 * earliest dated visit, arrival or examination (a discharge only when nothing
 * else is dated). It never falls back to the first date printed, which on a
 * medical record is usually the date of birth. When no date is labelled as care,
 * the result has no date and asks for review.
 */
export function serviceDateFor(text: string | null | undefined): ServiceDateDecision {
  const candidates = classifyDates(stripBannerLines(text))
  const firstOf = (kinds: ClinicalDateKind[]) =>
    candidates.filter((d) => kinds.includes(d.kind)).sort((a, b) => a.iso.localeCompare(b.iso) || a.index - b.index)
  const care = firstOf(['service', 'examination', 'admission', 'imaging'])
  const chosen = care[0] ?? firstOf(['discharge'])[0]
  const visitDates = [...new Set(firstOf([...CARE_DATE_KINDS]).map((d) => d.iso))]
  if (chosen) {
    return { iso: chosen.iso, kind: chosen.kind, page: chosen.page, quote: chosen.quote, needsReview: false, reason: `Labelled ${chosen.kind} date`, visitDates, candidates }
  }
  const unlabeled = [...new Set(candidates.filter((d) => d.kind === 'unlabeled').map((d) => d.iso))]
  const reason = unlabeled.length
    ? `No date is labelled as a date of service; ${unlabeled.length} unlabelled date${unlabeled.length === 1 ? '' : 's'} need${unlabeled.length === 1 ? 's' : ''} review`
    : 'No date of service found in the record'
  return { iso: null, kind: null, page: null, quote: null, needsReview: true, reason, visitDates, candidates }
}

// ---- Bill and record line items -------------------------------------------------

export type MedicalLineItem = {
  date: string
  provider: string | null
  code: string | null
  amount: number
  /** The passage the item was read from, as printed. */
  quote: string
}

const LINE_DATE = '(?:\\d{4}-\\d{2}-\\d{2}|\\d{1,2}\\/\\d{1,2}\\/\\d{2,4})'
const LINE_ITEM_RE = new RegExp(
  `((?:[A-Z][A-Za-z&'.\\-]*\\s+){1,8}?)(${LINE_DATE})\\s+(?:([A-Z]\\d{4}|\\d{5})(?:-[A-Z0-9]{2})?\\s+)?(?:[A-Za-z][A-Za-z ,'/()-]{0,40}?\\s+)?\\$\\s?(\\d[\\d,]*(?:\\.\\d{2})?)`,
  'g',
)
const NOT_A_SERVICE = /\b(total|balance|payment|paid|adjust|write[- ]?off|credit|deductible|copay|insurance|refund)\b/i
/** "<date> <provider> <description> (CPT <code>) $<amount>": the row printed date first, often wrapped over two lines. */
const DATE_FIRST_ROW_RE = new RegExp(`(?<![\\d/])(${LINE_DATE})\\s+([A-Z][^$]{2,220}?)\\$\\s?(\\d[\\d,]*(?:\\.\\d{2})?)`, 'g')
const ANY_LINE_DATE = new RegExp(LINE_DATE)

/**
 * Rows of the shape "<provider> <date> [<CPT>] [description] $<amount>" or
 * "<date> <provider> <description> [(CPT <code>)] $<amount>", which is how
 * itemized bills and ledgers print, whether or not the text kept its line
 * breaks. Totals, payments and adjustments are skipped.
 */
export function extractLineItems(text: string | null | undefined): MedicalLineItem[] {
  const clean = stripBoilerplate(text).replace(/\s+/g, ' ')
  const out: MedicalLineItem[] = []
  const taken: Array<[number, number]> = []
  for (const m of clean.matchAll(LINE_ITEM_RE)) {
    const quote = m[0].trim()
    if (NOT_A_SERVICE.test(quote)) continue
    const dateMatch = [...m[2].matchAll(DATE_RE)][0]
    const date = dateMatch ? isoFromMatch(dateMatch) : null
    const amount = Number(m[4].replace(/,/g, ''))
    if (!date || !Number.isFinite(amount) || amount <= 0) continue
    out.push({ date, provider: cleanProviderName(m[1]), code: m[3] || null, amount, quote })
    taken.push([m.index ?? 0, (m.index ?? 0) + m[0].length])
  }
  for (const m of clean.matchAll(DATE_FIRST_ROW_RE)) {
    const start = m.index ?? 0
    const end = start + m[0].length
    const body = m[2]
    // A body that prints another date runs into the next row.
    if (ANY_LINE_DATE.test(body) || taken.some(([a, b]) => start < b && end > a)) continue
    const quote = m[0].trim()
    if (NOT_A_SERVICE.test(quote)) continue
    const dateMatch = [...m[1].matchAll(DATE_RE)][0]
    const date = dateMatch ? isoFromMatch(dateMatch) : null
    const amount = Number(m[3].replace(/,/g, ''))
    if (!date || !Number.isFinite(amount) || amount <= 0) continue
    const name = /^((?:[A-Z][A-Za-z&'.\-]*\s*){1,8})/.exec(body.split(/\s\(|,/)[0])?.[1] ?? null
    const code = /\b(?:CPT|HCPCS)\s*:?\s*([A-Z]\d{4}|\d{5})\b/.exec(body)?.[1] ?? null
    out.push({ date, provider: name ? cleanProviderName(name.trim()) : null, code, amount, quote })
    taken.push([start, end])
  }
  return out
}

export type CareVisitKind = 'er' | 'imaging' | 'therapy' | 'initial_eval' | 'follow_up' | 'procedure' | 'other'

/** Visit type from a provider name and CPT code, using the CPT range when the name says nothing. */
export function visitKindFor(provider: string | null, codes: string[]): CareVisitKind {
  const p = (provider || '').toLowerCase()
  const nums = codes.map((c) => Number(c)).filter((n) => Number.isFinite(n))
  if (/urgent care|emergency|\ber\b/.test(p) || nums.some((n) => n >= 99281 && n <= 99288)) return 'er'
  if (/imaging|radiology|mri|x-?ray/.test(p) || nums.some((n) => n >= 70010 && n <= 79999)) return 'imaging'
  if (/therapy|rehab|chiropract/.test(p) || nums.some((n) => n >= 97010 && n <= 97799)) return 'therapy'
  if (nums.some((n) => n >= 99202 && n <= 99205)) return 'initial_eval'
  if (nums.some((n) => n >= 99211 && n <= 99215)) return 'follow_up'
  if (nums.some((n) => n >= 10004 && n <= 69990)) return 'procedure'
  return 'other'
}

export const VISIT_KIND_LABELS: Record<CareVisitKind, string> = {
  er: 'Emergency or urgent care',
  imaging: 'Imaging',
  therapy: 'Physical therapy',
  initial_eval: 'Initial evaluation',
  follow_up: 'Office visit',
  procedure: 'Procedure',
  other: 'Medical service',
}

export type CareVisit = {
  date: string
  provider: string | null
  kind: CareVisitKind
  codes: string[]
  amount: number
  quotes: string[]
}

/** Line items folded into one visit per provider per day. */
export function visitsFromLineItems(items: MedicalLineItem[]): CareVisit[] {
  const byKey = new Map<string, CareVisit>()
  for (const item of items) {
    const key = `${item.date}|${(item.provider || '').toLowerCase()}`
    const visit = byKey.get(key) || { date: item.date, provider: item.provider, kind: 'other' as CareVisitKind, codes: [], amount: 0, quotes: [] }
    if (item.code && !visit.codes.includes(item.code)) visit.codes.push(item.code)
    visit.amount = Math.round((visit.amount + item.amount) * 100) / 100
    visit.quotes.push(item.quote)
    byKey.set(key, visit)
  }
  return [...byKey.values()]
    .map((v) => ({ ...v, kind: visitKindFor(v.provider, v.codes) }))
    .sort((a, b) => a.date.localeCompare(b.date) || (a.provider || '').localeCompare(b.provider || ''))
}
