/**
 * Demand Quality Audit: AI-assisted verification of the letter's semantic
 * claims against the case documents.
 *
 * The letter is split into atomic claims, each claim is checked against the
 * record pages most likely to bear on it, and every passage the model quotes
 * is matched against the page text before it counts. A claim the model calls
 * supported without a passage that is really on the page is unverifiable, not
 * supported: nothing passes on the model's word alone.
 */
import { SEVERITY_ORDER, severityOf, type AuditEvidence, type DraftFinding, type SupportStatus } from './rules'
import { datesIn, dollarsIn, norm } from './text'

export const CLAIMS_PROMPT_VERSION = 'dqa-claims-3'

export interface SourcePage {
  fileId: string
  fileName: string
  exhibit: number | null
  page: number | null
  text: string
  /** The file's document classification, e.g. police_report. */
  category?: string | null
}

export interface ExhibitDigest {
  number: number
  label: string
  category: string
  text: string
}

/** One model round trip: system + user prompt in, JSON text out. */
export type Complete = (system: string, user: string) => Promise<string | null>

export const CLAIM_TYPES = [
  'police_citation',
  'witness',
  'mechanism',
  'liability_conclusion',
  'severity',
  'role',
  'diagnosis',
  'imaging',
  'treatment',
  'provider',
  'scheduled_care',
  'permanence_future_care',
  'causation',
  'symptoms',
  'damages_amount',
  'legal_authority',
  'settlement_terms',
  'other',
] as const
export type ClaimType = (typeof CLAIM_TYPES)[number]

export interface AtomicClaim {
  id: string
  sentence: string
  claim: string
  type: ClaimType
  material: boolean
  cites: Array<{ exhibit: number; page: number | null }>
}

export interface VerifiedClaim extends AtomicClaim {
  status: SupportStatus
  evidence: AuditEvidence[]
  explanation: string
  correction: string | null
  /** Set when no document carries the claim but a record entry restates it. */
  provenance?: 'attorney_record' | 'plaintiff_reported'
}

export interface ClaimRunResult {
  status: 'ok' | 'timeout' | 'error'
  error?: string
  claims: VerifiedClaim[]
  findings: DraftFinding[]
}

/** Checked elsewhere: authority by the deterministic rules, terms by the settlement check. */
const NOT_VERIFIED_HERE = new Set<ClaimType>(['legal_authority', 'settlement_terms'])

const CONTRADICTED_RULE: Record<ClaimType, string> = {
  police_citation: 'DQA-101',
  witness: 'DQA-102',
  mechanism: 'DQA-103',
  liability_conclusion: 'DQA-108',
  severity: 'DQA-106',
  role: 'DQA-006',
  diagnosis: 'DQA-201',
  imaging: 'DQA-204',
  treatment: 'DQA-108',
  provider: 'DQA-203',
  scheduled_care: 'DQA-207',
  permanence_future_care: 'DQA-205',
  causation: 'DQA-206',
  symptoms: 'DQA-201',
  damages_amount: 'DQA-303',
  legal_authority: 'DQA-405',
  settlement_terms: 'DQA-406',
  other: 'DQA-108',
}

const UNSUPPORTED_RULE: Record<ClaimType, string> = {
  police_citation: 'DQA-101',
  witness: 'DQA-102',
  mechanism: 'DQA-103',
  liability_conclusion: 'DQA-104',
  severity: 'DQA-106',
  role: 'DQA-006',
  diagnosis: 'DQA-201',
  imaging: 'DQA-204',
  treatment: 'DQA-107',
  provider: 'DQA-203',
  scheduled_care: 'DQA-207',
  permanence_future_care: 'DQA-205',
  causation: 'DQA-206',
  symptoms: 'DQA-107',
  damages_amount: 'DQA-309',
  legal_authority: 'DQA-405',
  settlement_terms: 'DQA-406',
  other: 'DQA-107',
}

const STOP = new Set(
  'the a an and or of to in on at for with by from was were is are be been as that this which who whom his her their our your its it he she they we you mr mrs ms client claimant patient plaintiff defendant insured accident collision incident injury injuries'.split(
    ' ',
  ),
)

const PAGE_CHARS = 3000
const PAGES_PER_CLAIM = 3
const CLAIMS_PER_BATCH = 6
const MAX_CLAIMS = 60
const MIN_QUOTE_CHARS = 12

function tokens(text: string): string[] {
  return [...new Set(norm(text).split(' ').filter((t) => t.length >= 3 && !STOP.has(t)))]
}

/** The pages most likely to prove or disprove `claim`, plus any page it cites. */
export function retrievePages(claim: AtomicClaim, pages: SourcePage[], limit = PAGES_PER_CLAIM): number[] {
  const want = tokens(`${claim.claim} ${claim.sentence}`)
  const df = new Map<string, number>()
  const normed = pages.map((p) => ` ${norm(p.text)} `)
  for (const t of want) df.set(t, normed.filter((n) => n.includes(` ${t} `)).length)
  const scored = normed
    .map((n, i) => ({
      i,
      score: want.reduce((s, t) => (n.includes(` ${t} `) ? s + Math.log(1 + pages.length / Math.max(1, df.get(t) || 1)) : s), 0),
    }))
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((s) => s.i)
  const cited = claim.cites.flatMap((c) =>
    pages.map((p, i) => ({ p, i })).filter(({ p }) => p.exhibit === c.exhibit && (c.page == null || p.page === c.page)).slice(0, 2).map(({ i }) => i),
  )
  return [...new Set([...cited, ...scored])]
}

/** The quote, if it is really printed on `page`. */
export function quoteOnPage(quote: unknown, page: SourcePage | undefined): string | null {
  if (!page || typeof quote !== 'string') return null
  const q = norm(quote)
  if (q.length < MIN_QUOTE_CHARS) return null
  return ` ${norm(page.text)} `.includes(` ${q} `) ? quote.trim().slice(0, 400) : null
}

function parseJson(text: string | null): any {
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    const m = /\{[\s\S]*\}/.exec(text)
    if (!m) return null
    try {
      return JSON.parse(m[0])
    } catch {
      return null
    }
  }
}

const SYSTEM =
  'You audit personal-injury demand letters for an attorney. You never invent facts, never assume a document says something it does not, and treat silence in the records as "unsupported", not as support. Always respond with valid JSON.'

function decomposePrompt(letter: string, today: string): string {
  return [
    `Today is ${today}. Split the demand letter below into atomic factual claims: one checkable proposition each.`,
    'Skip the letterhead, addresses, salutation, signature, enclosure index and pure argument with no factual content.',
    'For each claim give:',
    '- "sentence": the exact sentence from the letter it comes from (copied verbatim),',
    '- "claim": the single proposition, restated plainly,',
    `- "type": one of ${CLAIM_TYPES.join(', ')} ("scheduled_care" for any statement about care on a date after today; "role" for who drove, rode or was at fault; "liability_conclusion" for a categorical statement that the other party is liable),`,
    '- "material": true if an adjuster would rely on it,',
    '- "cites": exhibits the sentence cites, as [{"exhibit": 3, "page": 4}] (page null if none).',
    'Also list in "corrupt" any sentence that is garbled, nonsensical or placeholder text.',
    'Return {"claims": [...], "corrupt": ["..."]}.',
    '',
    'LETTER:',
    letter,
  ].join('\n')
}

const REQUOTE =
  'Your previous answer for these claims quoted words that are not printed in the source passage it named, often the letter\u2019s own wording. Answer again, copying every quote from the SOURCES text, never from the claim or the letter.'

function verifyPrompt(batch: AtomicClaim[], sources: Array<{ id: string; page: SourcePage }>, today: string, note?: string): string {
  return [
    ...(note ? [note, ''] : []),
    `Today is ${today}. Check each claim from a demand letter against the source passages. Use only these passages.`,
    'For each claim return:',
    '- "status": "supported" (a passage states it), "partially_supported" (part is stated, part is not), "contradicted" (a passage states otherwise), "unsupported" (the passages are silent), "unverifiable" (the passages are unreadable or ambiguous), or "not_applicable" (argument, not fact).',
    '- "support": [{"source": "S1", "quote": "exact words copied from that passage"}],',
    '- "conflict": [{"source": "S2", "quote": "exact words copied from that passage"}],',
    '- "explanation": one sentence,',
    '- "correction": how the letter should read instead, or null.',
    'Quotes must be copied character for character from the passage; a paraphrase, or the claim\u2019s own words, will be discarded.',
    'A scheduled or future appointment described as completed is "contradicted". A billed charge described as paid is "contradicted".',
    'Residual symptoms do not contradict maximum medical improvement; only a passage stating it was not reached, or care continuing or planned after that date, does.',
    'Return {"results": [{"id": "C1", ...}]}.',
    '',
    'SOURCES:',
    ...sources.map(({ id, page }) =>
      `[${id}] ${page.fileName}${page.exhibit != null ? ` (Exhibit ${page.exhibit})` : ''}${page.page != null ? `, page ${page.page}` : ''}\n${page.text.slice(0, PAGE_CHARS)}`,
    ),
    '',
    'CLAIMS:',
    ...batch.map((c) => `[${c.id}] (${c.type}) ${c.claim}\n    Sentence: ${c.sentence}`),
  ].join('\n')
}

function relevancePrompt(exhibits: ExhibitDigest[], matter?: string): string {
  return [
    'These are the exhibits enclosed with a personal-injury demand letter. Identify any that do not belong in the demand:',
    'advertising or promotional material, a law-firm logo or marketing image, unrelated people or events, blank or duplicate pages, internal notes.',
    ...(matter
      ? [`The demand concerns: ${matter}. An exhibit whose text or label shows a different kind of incident, a different incident date or place, or a different person does not belong.`]
      : []),
    'Only flag an exhibit when its own text or label shows it is irrelevant. Return {"irrelevant": [{"exhibit": 2, "reason": "one sentence"}]}.',
    '',
    ...exhibits.map((e) => `Exhibit ${e.number} \u2014 ${e.label} [${e.category}]\n${e.text.slice(0, 700) || '(no readable text)'}`),
  ].join('\n')
}

function toClaims(raw: any, letter: string): AtomicClaim[] {
  const list = Array.isArray(raw?.claims) ? raw.claims : []
  const out: AtomicClaim[] = []
  for (const c of list) {
    const sentence = String(c?.sentence || '').trim()
    const claim = String(c?.claim || '').trim()
    if (!sentence || !claim) continue
    // A sentence the letter does not contain is the model's, not the letter's.
    if (!` ${norm(letter)} `.includes(` ${norm(sentence)} `)) continue
    const type = (CLAIM_TYPES as readonly string[]).includes(c?.type) ? (c.type as ClaimType) : 'other'
    const cites = (Array.isArray(c?.cites) ? c.cites : [])
      .map((x: any) => ({ exhibit: Number(x?.exhibit), page: x?.page == null ? null : Number(x.page) }))
      .filter((x: any) => Number.isFinite(x.exhibit))
    out.push({ id: `C${out.length + 1}`, sentence, claim, type, material: c?.material !== false, cites })
    if (out.length >= MAX_CLAIMS) break
  }
  return out
}

function evidenceOf(items: unknown, role: AuditEvidence['role'], sources: Map<string, SourcePage>): AuditEvidence[] {
  const out: AuditEvidence[] = []
  for (const item of Array.isArray(items) ? items : []) {
    let page = sources.get(String((item as any)?.source || ''))
    let quote = quoteOnPage((item as any)?.quote, page)
    // Models mislabel which source a quote came from; the words must still be printed on a page shown to it.
    if (!quote) {
      for (const other of sources.values()) {
        quote = quoteOnPage((item as any)?.quote, other)
        if (quote) {
          page = other
          break
        }
      }
    }
    if (!page || !quote) continue
    out.push({ role, fileId: page.fileId, fileName: page.fileName, exhibit: page.exhibit, page: page.page, quote })
  }
  return out
}

/** Downgrade any verdict the validated passages do not carry. */
export function settleStatus(claimed: unknown, evidence: AuditEvidence[]): SupportStatus {
  const status = String(claimed || '') as SupportStatus
  const support = evidence.some((e) => e.role === 'support')
  const conflict = evidence.some((e) => e.role === 'conflict')
  switch (status) {
    case 'supported':
    case 'partially_supported':
      return support ? status : 'unverifiable'
    case 'contradicted':
      return conflict ? 'contradicted' : 'unverifiable'
    case 'unsupported':
    case 'unverifiable':
    case 'not_applicable':
      return status
    default:
      return 'unverifiable'
  }
}

/** A model reasoning that a date has not come yet; "future care" and "future damages" are subjects, not reasoning. */
const CLOCK_REASONING =
  /\b(future(?!\s+(?:medical|care|treatment|surgery|surgeries|procedures?|expenses?|costs?|damages|earnings?|wages?|losses?|earning))|not yet (?:occurred|happened|taken place)|has not (?:yet )?occurred|yet to (?:occur|happen)|upcoming)\b/i
const MMI_CLAIM = /\bmaximum medical improvement\b|\bMMI\b/i
/** What a record must say to contradict MMI: it was not reached, the condition is still changing, or care goes on. */
const NOT_AT_MMI =
  /\b(not (?:yet )?(?:at|reached|achieved)|has not (?:yet )?reached|resolving|improving|continu\w*|ongoing|further (?:treatment|care|therapy)|schedul\w*|plann?ed|recommend\w*|refer\w*|follow[- ]?up in|return in)\b/i

const ONGOING_CARE_CLAIM = /\b(continues? to (?:treat|receive (?:treatment|care))|still (?:treating|in treatment|receiving (?:treatment|care))|ongoing (?:treatment|care))\b/i
/** What a record must say to contradict ongoing care: it ended. */
const CARE_ENDED = /\b(discharg\w*|released|completed|concluded|ended|final (?:visit|appointment)|no further|maximum medical improvement|MMI)\b/i

/** Whether a passage cited against an MMI claim shows care past the MMI date or MMI not reached. */
function contradictsMmi(quote: string, text: string): boolean {
  if (NOT_AT_MMI.test(quote)) return true
  const mmi = datesIn(text).map((d) => d.iso).sort().pop()
  return !!mmi && datesIn(quote).some((d) => d.iso > mmi)
}
const GENERIC = new Set(['assessment', 'page', 'patient', 'record', 'records', 'date', 'visit', 'charges', 'charge'])

const COUNT_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
}
const COUNTED_UNIT = '(shifts?|days?|visits?|sessions?|appointments?|treatments?|weeks?)'
const COUNT_RE = new RegExp(`\\b(\\d{1,3}|${Object.keys(COUNT_WORDS).join('|')})\\s+(?:[a-z0-9-]+\\s+){0,2}?${COUNTED_UNIT}\\b`, 'gi')
/** Units a record often counts by listing one date per item. */
const LISTED_UNITS = /^(shift|day|visit|session|appointment|treatment)/

function countsIn(text: string): Array<{ n: number; unit: string }> {
  const out: Array<{ n: number; unit: string }> = []
  for (const m of text.matchAll(COUNT_RE)) {
    const n = /^\d+$/.test(m[1]) ? Number(m[1]) : COUNT_WORDS[m[1].toLowerCase()]
    if (Number.isFinite(n)) out.push({ n, unit: m[2].toLowerCase().replace(/s$/, '') })
  }
  return out
}

/**
 * Whether a passage gives the same count the claim does: it states the same
 * number of the same unit, or lists exactly that many dates for a unit records
 * count by listing ("Scheduled shifts missed: 09/15, 09/16, ..." for "seven shifts").
 */
export function agreesOnCount(claim: string, quote: string): boolean {
  const claimed = countsIn(claim)
  if (!claimed.length) return false
  const stated = countsIn(quote)
  const listed = new Set(datesIn(quote).map((d) => d.iso)).size
  return claimed.every(({ n, unit }) => {
    const same = stated.filter((s) => s.unit === unit)
    if (same.length) return same.every((s) => s.n === n)
    return LISTED_UNITS.test(unit) && new RegExp(`\\b${unit}`, 'i').test(quote) && listed === n
  })
}

/** "seven instead of the actual seven": an explanation that gives the same value on both sides objects to nothing. */
const SELF_CONTRADICTION = /(?<![\w$])([$\w.,%-]*\w)\s+(?:instead of|rather than|not|versus|vs\.?)\s+(?:the\s+)?(?:actual|correct|documented|stated|listed|recorded)?\s*\1(?!\w)/i

/** A passage that states the claim's own dates and amounts in mostly its own words says what the claim says. */
export function restatesClaim(quote: string, claim: string): boolean {
  const claimDates = new Set(datesIn(claim).map((d) => d.iso))
  const claimAmounts = new Set(dollarsIn(claim).map((a) => a.value))
  const quoteDates = datesIn(quote).map((d) => d.iso)
  const quoteAmounts = dollarsIn(quote).map((a) => a.value)
  if (quoteDates.some((d) => !claimDates.has(d)) || quoteAmounts.some((a) => !claimAmounts.has(a))) return false
  const have = new Set(tokens(claim))
  const want = tokens(quote.replace(/\d{4}-\d{2}-\d{2}|\$[\d,.]+/g, ' ')).filter((t) => !GENERIC.has(t) && !/^\d+$/.test(t))
  if (!want.length) return quoteDates.length + quoteAmounts.length > 0
  const share = want.filter((t) => have.has(t)).length / want.length
  return share >= (quoteDates.length || quoteAmounts.length ? 0.5 : 0.8)
}

/**
 * Hold a contradiction to what its passages show. Models misjudge dates
 * against today, and cite a passage that agrees with the claim as the
 * conflict. Neither counts: a "future" objection is dropped when no date
 * involved is after today, and an agreeing passage is support.
 */
export function checkContradiction(
  claim: Pick<AtomicClaim, 'claim' | 'sentence'>,
  verdict: { status: SupportStatus; evidence: AuditEvidence[]; explanation: string },
  today: string,
): { status: SupportStatus; evidence: AuditEvidence[]; explanation: string } {
  if (verdict.status !== 'contradicted') return verdict
  const text = `${claim.claim} ${claim.sentence}`
  let evidence = verdict.evidence
  let explanation = verdict.explanation
  if (CLOCK_REASONING.test(explanation)) {
    const dates = [...datesIn(text), ...evidence.flatMap((e) => datesIn(e.quote))].map((d) => d.iso)
    if (dates.length && dates.every((d) => d <= today)) {
      evidence = evidence.filter((e) => e.role !== 'conflict')
      explanation = `Set aside: the model treated a date on or before ${today} as a future date.`
    }
  }
  evidence = evidence.map((e) => (e.role === 'conflict' && restatesClaim(e.quote, text) ? { ...e, role: 'support' as const } : e))
  // A passage that gives the claim's own count, and no figure the claim does not, agrees with it.
  const claimDollars = new Set(dollarsIn(text).map((d) => Math.round(d.value)))
  evidence = evidence.map((e) =>
    e.role === 'conflict' && agreesOnCount(text, e.quote) && dollarsIn(e.quote).every((d) => claimDollars.has(Math.round(d.value)))
      ? { ...e, role: 'support' as const }
      : e,
  )
  const echo = SELF_CONTRADICTION.exec(explanation)
  if (echo && !/^(?:a|an|the|of|to|and|or|is|it)$/i.test(echo[1]) && evidence.some((e) => e.role === 'conflict')) {
    evidence = evidence.filter((e) => e.role !== 'conflict')
    explanation = `Set aside: the model's explanation gives the same value (${echo[1]}) on both sides of the objection.`
  }
  // A billed figure can only be contradicted by a passage stating an amount or a date.
  if (dollarsIn(text).length && evidence.some((e) => e.role === 'conflict')) {
    const kept = evidence.filter((e) => e.role !== 'conflict' || dollarsIn(e.quote).length > 0 || datesIn(e.quote).length > 0)
    if (!kept.some((e) => e.role === 'conflict')) {
      evidence = kept
      explanation = 'Set aside: the passage cited as a conflict states no amount or date, so it cannot contradict the figure.'
    }
  }
  if (MMI_CLAIM.test(text) && evidence.some((e) => e.role === 'conflict')) {
    const kept = evidence.filter((e) => e.role !== 'conflict' || contradictsMmi(e.quote, text))
    if (!kept.some((e) => e.role === 'conflict')) {
      evidence = kept
      explanation = 'Set aside: residual symptoms are consistent with maximum medical improvement, and the passage shows no care after that date.'
    }
  }
  if (ONGOING_CARE_CLAIM.test(text) && evidence.some((e) => e.role === 'conflict') && !evidence.some((e) => e.role === 'conflict' && CARE_ENDED.test(e.quote))) {
    evidence = evidence.filter((e) => e.role !== 'conflict')
    explanation = 'Set aside: the passage does not say that treatment ended.'
  }
  if (evidence.some((e) => e.role === 'conflict')) return { status: 'contradicted', evidence, explanation }
  const supported = evidence.some((e) => e.role === 'support')
  return {
    status: supported ? 'partially_supported' : 'unverifiable',
    evidence,
    explanation: supported && explanation === verdict.explanation ? 'The passage cited as a conflict states what the claim states.' : explanation,
  }
}

const STATUS_WORDS: Record<SupportStatus, string> = {
  supported: 'supported',
  partially_supported: 'only partly supported',
  contradicted: 'contradicted by the records',
  unsupported: 'not supported by any case document',
  unverifiable: 'not verifiable from the case documents',
  not_applicable: 'not a factual claim',
}

const STATUS_RANK: Record<SupportStatus, number> = {
  contradicted: 4,
  unsupported: 3,
  unverifiable: 2,
  partially_supported: 1,
  supported: 0,
  not_applicable: 0,
}

/** Whether `a` is the more serious finding about a sentence than `b`. */
function outranks(a: DraftFinding, b: DraftFinding): boolean {
  const bySeverity = SEVERITY_ORDER.indexOf(severityOf(a.ruleId)) - SEVERITY_ORDER.indexOf(severityOf(b.ruleId))
  if (bySeverity !== 0) return bySeverity < 0
  return STATUS_RANK[a.support ?? 'unverifiable'] > STATUS_RANK[b.support ?? 'unverifiable']
}

function claimFinding(c: VerifiedClaim, key: string): DraftFinding {
  if (c.provenance && c.status !== 'contradicted') {
    const attorney = c.provenance === 'attorney_record'
    const entry = c.evidence.find((e) => e.provenance === c.provenance)
    return {
      ruleId: 'DQA-107',
      key,
      source: 'ai',
      title: `"${c.claim}" rests on ${attorney ? 'the attorney-entered record' : 'the client\u2019s own account'}, not a case document`,
      detail: `${entry ? `Recorded under ${entry.fileName}.` : ''} No enclosed document states it${c.status === 'partially_supported' ? ' in full' : ''}.`.trim(),
      claim: c.sentence,
      support: c.status,
      evidence: c.evidence,
      recommendation: attorney
        ? 'Enclose the document the entry came from, or confirm the fact and resolve this finding with how it was verified.'
        : 'Attribute it to the client in the letter ("she reports\u2026"), enclose support, or resolve this finding with your judgment.',
    }
  }
  const ruleId =
    c.status === 'contradicted' ? CONTRADICTED_RULE[c.type] : c.status === 'partially_supported' ? 'DQA-107' : UNSUPPORTED_RULE[c.type]
  return {
    ruleId,
    key,
    source: 'ai',
    title: `"${c.claim}" is ${STATUS_WORDS[c.status]}`,
    detail: c.explanation || `The claim is ${STATUS_WORDS[c.status]}.`,
    claim: c.sentence,
    support: c.status,
    evidence: c.evidence,
    recommendation: c.correction || (c.status === 'contradicted' ? 'Correct the sentence to match the record.' : 'Cite the record that proves it, or remove it.'),
  }
}

/**
 * One finding per letter sentence, carrying its most serious verdict. The key
 * is the sentence alone, so a finding keeps its identity when a rerun files the
 * same problem under a neighbouring rule.
 */
export function findingsForClaims(claims: VerifiedClaim[]): DraftFinding[] {
  const byKey = new Map<string, DraftFinding>()
  for (const c of claims) {
    if (NOT_VERIFIED_HERE.has(c.type)) continue
    if (c.status === 'supported' || c.status === 'not_applicable') continue
    if (!c.material && c.status !== 'contradicted') continue
    // A damages line that states no figure ("not separately itemized") has no amount to trace.
    if (c.type === 'damages_amount' && c.status !== 'contradicted' && !dollarsIn(c.sentence).length) continue
    const key = `ai:claim:${norm(c.sentence).slice(0, 200)}`
    const next = claimFinding(c, key)
    const existing = byKey.get(key)
    if (!existing) {
      byKey.set(key, next)
      continue
    }
    const [kept, merged] = outranks(next, existing) ? [next, existing] : [existing, next]
    kept.detail += ` Also: ${merged.title}.`
    kept.evidence = [...(kept.evidence ?? []), ...(merged.evidence ?? [])]
    byKey.set(key, kept)
  }
  return [...byKey.values()]
}

class Timeout extends Error {}

export async function verifyDemandClaims(args: {
  letter: string
  pages: SourcePage[]
  exhibits: ExhibitDigest[]
  today: string
  complete: Complete
  budgetMs: number
  /** Settles or annotates a verdict from the case record; see provenance.ts. */
  attribute?: (claim: VerifiedClaim) => VerifiedClaim
  /** What the case is, e.g. "auto claim; incident on 2026-03-02 at Telegraph Ave, Oakland, CA", so an exhibit from another matter stands out. */
  matter?: string
}): Promise<ClaimRunResult> {
  const deadline = Date.now() + args.budgetMs
  const attribute = args.attribute ?? ((c: VerifiedClaim) => c)
  const call = async (user: string) => {
    const left = deadline - Date.now()
    if (left <= 0) throw new Timeout('Claim verification ran out of time')
    let timer: NodeJS.Timeout | undefined
    try {
      return await Promise.race([
        args.complete(SYSTEM, user),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Timeout('Claim verification ran out of time')), left)
        }),
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  const findings: DraftFinding[] = []
  const verified: VerifiedClaim[] = []
  try {
    const decomposed = parseJson(await call(decomposePrompt(args.letter, args.today)))
    if (!decomposed) throw new Error('The model did not return the letter\u2019s claims')
    const claims = toClaims(decomposed, args.letter)

    for (const sentence of Array.isArray(decomposed?.corrupt) ? decomposed.corrupt : []) {
      const s = String(sentence || '').trim()
      if (!s || !args.letter.includes(s)) continue
      findings.push({
        ruleId: 'DQA-407',
        key: `ai:corrupt:${norm(s).slice(0, 200)}`,
        source: 'ai',
        title: 'Garbled or placeholder text',
        detail: 'This sentence does not read as finished prose.',
        claim: s,
        recommendation: 'Rewrite or delete the sentence.',
      })
    }

    const toCheck = claims.filter((c) => !NOT_VERIFIED_HERE.has(c.type))
    for (let i = 0; i < toCheck.length; i += CLAIMS_PER_BATCH) {
      const batch = toCheck.slice(i, i + CLAIMS_PER_BATCH)
      const pageIdx = [...new Set(batch.flatMap((c) => retrievePages(c, args.pages)))]
      const sources = new Map(pageIdx.map((p, n) => [`S${n + 1}`, args.pages[p]]))
      if (!sources.size) {
        for (const c of batch) {
          verified.push(attribute({ ...c, status: 'unsupported', evidence: [], explanation: 'No case document mentions this.', correction: null }))
        }
        continue
      }
      const listed = [...sources].map(([id, page]) => ({ id, page }))
      const judge = async (claims: AtomicClaim[], note?: string) => {
        const parsed = parseJson(await call(verifyPrompt(claims, listed, args.today, note)))
        return new Map<string, any>((Array.isArray(parsed?.results) ? parsed.results : []).map((r: any) => [String(r?.id), r]))
      }
      const quotesOf = (r: any) => [...evidenceOf(r?.support, 'support', sources), ...evidenceOf(r?.conflict, 'conflict', sources)]
      const unquoted = (r: any) => r && r.status !== 'unverifiable' && settleStatus(r.status, quotesOf(r)) !== r.status
      const results = await judge(batch)
      const requote = batch.filter((c) => unquoted(results.get(c.id)))
      if (requote.length) {
        try {
          const again = await judge(requote, REQUOTE)
          for (const c of requote) {
            const r = again.get(c.id)
            if (r && !unquoted(r)) results.set(c.id, r)
          }
        } catch (error) {
          if (!(error instanceof Timeout)) throw error
        }
      }
      for (const c of batch) {
        const r = results.get(c.id)
        const quoted = quotesOf(r)
        const checked = checkContradiction(
          c,
          {
            status: r ? settleStatus(r.status, quoted) : 'unverifiable',
            evidence: quoted,
            explanation: String(r?.explanation || (r ? '' : 'The model returned no verdict for this claim.')).slice(0, 600),
          },
          args.today,
        )
        verified.push(
          attribute({
            ...c,
            ...checked,
            correction: checked.status === 'contradicted' && r?.correction ? String(r.correction).slice(0, 600) : null,
          }),
        )
      }
    }

    if (args.exhibits.length) {
      const parsed = parseJson(await call(relevancePrompt(args.exhibits, args.matter)))
      const known = new Map(args.exhibits.map((e) => [e.number, e]))
      for (const item of Array.isArray(parsed?.irrelevant) ? parsed.irrelevant : []) {
        const ex = known.get(Number(item?.exhibit))
        if (!ex) continue
        findings.push({
          ruleId: 'DQA-401',
          key: `ai:irrelevant:${norm(ex.label)}`,
          source: 'ai',
          title: `Exhibit ${ex.number} does not belong in the demand`,
          detail: String(item?.reason || 'The exhibit does not support any claim in the letter.').slice(0, 400),
          claim: `Exhibit ${ex.number} \u2014 ${ex.label}`,
          recommendation: 'Remove the exhibit from the case or the package, then redraft the enclosure index.',
        })
      }
    }

    return { status: 'ok', claims: verified, findings: [...findings, ...findingsForClaims(verified)] }
  } catch (error: any) {
    const status = error instanceof Timeout ? 'timeout' : 'error'
    return { status, error: error?.message || String(error), claims: verified, findings: [...findings, ...findingsForClaims(verified)] }
  }
}
