/**
 * Material evidence: what a demand must not leave out, and whether it did.
 *
 * Three deterministic steps, no model call:
 *  1. Categorize each verified brief fact (an admission, an officer's
 *     finding, a causation opinion, adverse evidence...).
 *  2. Scan the source pages for material passages by their form (a quoted
 *     statement by the party the officer found at fault, "Party at fault:",
 *     a carrier accepting or declining liability, a measured finding, a
 *     degenerative or pre-existing finding), so evidence the extraction
 *     missed is still found.
 *  3. Check the rendered letter for each item: stated and cited, or omitted.
 *
 * Omissions are reported to the attorney, never written into the letter here:
 * adverse evidence in particular is the attorney's to meet, not ours to argue.
 */
import { citeFact, normalizeForMatch, type BriefFact, type BriefSourcePage, type EvidenceBrief } from './demand-evidence-brief'

export const MATERIAL_CATEGORIES = [
  'defendant_admission',
  'independent_witness',
  'officer_finding',
  'carrier_position',
  'comparative_fault',
  'causation_opinion',
  'objective_finding',
  'functional_limitation',
  'financial',
  'adverse',
] as const
export type MaterialCategory = (typeof MATERIAL_CATEGORIES)[number]
export type MaterialPriority = 'critical' | 'high' | 'normal'

export const MATERIAL_LABELS: Record<MaterialCategory, string> = {
  defendant_admission: 'admission by the at-fault party',
  independent_witness: 'independent witness account',
  officer_finding: 'investigating officer finding',
  carrier_position: 'carrier liability position',
  comparative_fault: 'comparative fault evidence',
  causation_opinion: 'medical causation opinion',
  objective_finding: 'objective clinical finding',
  functional_limitation: 'documented functional limitation',
  financial: 'financial evidence',
  adverse: 'contradictory or adverse evidence',
}

const PRIORITY: Record<MaterialCategory, MaterialPriority> = {
  defendant_admission: 'critical',
  officer_finding: 'critical',
  carrier_position: 'critical',
  causation_opinion: 'critical',
  adverse: 'critical',
  comparative_fault: 'critical',
  independent_witness: 'high',
  objective_finding: 'high',
  financial: 'high',
  functional_limitation: 'normal',
}
const RANK: Record<MaterialPriority, number> = { critical: 0, high: 1, normal: 2 }

const COMPARATIVE = /\b(?:comparative(?:ly)?|contribut\w* to the (?:collision|accident|crash)|partially at fault|also at fault|share of (?:fault|responsibility)|\d{1,3}\s*%\s*(?:at )?fault)\b/i
const ADVERSE = /\b(?:pre-?existing|degenerative|age-indeterminate|chronic in appearance|prior (?:injury|injuries|accident|claim|treatment|history)|gap in (?:care|treatment)|non-?complian\w*|not attribut\w*|unrelated|not related)\b/i

/** The material categories a verified fact falls in; [] when it is not material. */
export function materialCategoriesOf(f: BriefFact): MaterialCategory[] {
  const out = new Set<MaterialCategory>()
  const said = `${f.text} ${f.quote}`
  switch (f.kind) {
    case 'defendant_admission':
      out.add('defendant_admission')
      break
    case 'witness_account':
      out.add('independent_witness')
      break
    case 'official_finding':
    case 'citation':
      out.add('officer_finding')
      break
    case 'carrier_position':
      out.add('carrier_position')
      break
    case 'causation_opinion':
      out.add('causation_opinion')
      break
    case 'clinical_measure':
      out.add('objective_finding')
      break
    case 'client_reported_impact':
    case 'work_restriction':
      out.add('functional_limitation')
      break
    case 'wage_calculation':
      out.add('financial')
      break
    case 'incidental_finding':
      out.add('adverse')
      break
  }
  if (COMPARATIVE.test(said)) out.add('comparative_fault')
  if (f.favors === 'defendant' || f.related === false || f.conflicts.length) out.add('adverse')
  // A causation opinion that relates a pre-existing condition (aggravation) is the claim's evidence, not adverse to it.
  if (f.kind !== 'causation_opinion' && f.category === 'medical_records' && ADVERSE.test(said)) out.add('adverse')
  return MATERIAL_CATEGORIES.filter((c) => out.has(c))
}

export const priorityOf = (categories: MaterialCategory[]): MaterialPriority =>
  categories.map((c) => PRIORITY[c]).sort((a, b) => RANK[a] - RANK[b])[0] ?? 'normal'

// ---------------------------------------------------------------------------
// Scanning the sources
// ---------------------------------------------------------------------------

export interface MaterialCandidate {
  category: MaterialCategory
  fileId: string
  fileName: string
  page: number | null
  quote: string
  /** A statement a witness reports hearing: who said it is the attorney's to confirm. */
  confirmSpeaker?: boolean
}

const sentencesOf = (text: string) =>
  text
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?]["\u201d]?)\s+(?=[A-Z"\u201c])/)
    .map((s) => s.trim())
    .filter(Boolean)

const LABEL = '(Driver|Party|Unit|Vehicle|Operator|D|P|V)\\s*#?\\s*(\\d{1,2})'
/** "Party at fault: Driver 1", "Citation: Unit 2", "Driver 1 ... cited". */
const AT_FAULT = new RegExp(`\\b(?:party|driver|unit)\\s+at\\s+fault\\s*:?\\s*${LABEL}|\\bcitation\\s*:?\\s*(?:issued\\s+to\\s+)?${LABEL}`, 'i')
const PARTY_STATEMENT = new RegExp(`\\b${LABEL}\\s+(?:stated|said|told [^:"\\u201c]{0,30}|reported|admitted|explained)\\s*:?\\s*["\\u201c]([^"\\u201d]{6,300})["\\u201d]`, 'gi')
const HEARD = /\bheard\b[^"\u201c.]{0,80}?\b(?:say|said|tell|told|state|stated|yell|yelled|admit|admitted)\b[^"\u201c]{0,40}?["\u201c]([^"\u201d]{4,300})["\u201d]/gi
const FINDING = /\b(?:party at fault|primary collision factor|at[- ]fault (?:party|driver)|citation|cited for)\b\s*:?\s*[^.]{0,90}/gi
const CARRIER = /\b(?:accept\w*|den(?:y|ied|ies)|declin\w*|not in a position to accept|disput\w*|reserv\w* (?:the|our) right)\b[^.]{0,60}\bliabilit\w*|\bliabilit\w*[^.]{0,40}\b(?:accept\w*|den(?:y|ied|ies)|disput\w*)\b/i
const MEASURE = /\b\d{1,3}\s*(?:degrees|°)|\b(?:disability index|oswestry|\bNDI\b|\bODI\b|quickdash|\bLEFS\b)\b[^.]{0,20}\d|\bstrength\s*\d\/5\b|\b\d\/5\s+strength\b|\bgrip strength\b[^.]{0,20}\d/i

const designator = (kind: string, n: string) => `${kind[0].toUpperCase()}${n}`

/** Material passages in the source pages, by their form. */
export function scanMaterialEvidence(pages: BriefSourcePage[]): MaterialCandidate[] {
  const out: MaterialCandidate[] = []
  const seen = new Set<string>()
  const add = (p: BriefSourcePage, category: MaterialCategory, quote: string, extra: Partial<MaterialCandidate> = {}) => {
    const q = quote.replace(/\s+/g, ' ').trim()
    const key = `${category}|${p.fileId}|${normalizeForMatch(q)}`
    if (!q || seen.has(key)) return
    seen.add(key)
    out.push({ category, fileId: p.fileId, fileName: p.fileName, page: p.page, quote: q, ...extra })
  }
  for (const p of pages) {
    const text = p.text.replace(/\s+/g, ' ')
    if (p.category === 'police_report' || p.category === 'witness_statements') {
      const fault = text.match(AT_FAULT)
      const faultLabel = fault ? designator(fault[1] ?? fault[3], fault[2] ?? fault[4]) : null
      for (const m of text.matchAll(PARTY_STATEMENT)) {
        if (faultLabel && designator(m[1], m[2]) === faultLabel) add(p, 'defendant_admission', m[0])
      }
      if (p.category === 'witness_statements') for (const m of text.matchAll(HEARD)) add(p, 'defendant_admission', m[0], { confirmSpeaker: true })
      if (p.category === 'police_report') {
        for (const m of text.matchAll(FINDING)) {
          const negated = /\bno\s+$/i.test(text.slice(Math.max(0, (m.index ?? 0) - 4), m.index))
          if (!negated && !/undetermined|not determined|none\b/i.test(m[0])) add(p, 'officer_finding', m[0])
        }
      }
    }
    for (const s of sentencesOf(text)) {
      if (p.category === 'insurance_letters' && CARRIER.test(s)) add(p, 'carrier_position', s)
      if (COMPARATIVE.test(s) && p.category !== 'medical_records') add(p, 'comparative_fault', s)
      if (p.category === 'medical_records') {
        if (MEASURE.test(s)) add(p, 'objective_finding', s)
        if (ADVERSE.test(s) && !/\baggravat\w*|\bexacerbat\w*/i.test(s)) add(p, 'adverse', s)
      }
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// Coverage
// ---------------------------------------------------------------------------

export interface CoverageItem {
  category: MaterialCategory
  priority: MaterialPriority
  /** The brief fact; null when the evidence was found on the page but never extracted. */
  factId: string | null
  text: string
  source: string
  status: 'covered' | 'omitted_from_letter' | 'not_extracted'
  confirmSpeaker?: boolean
}

export interface MaterialCoverage {
  items: CoverageItem[]
  omitted: CoverageItem[]
}

const STOP = new Set(
  'that this with from were was have has had been being into onto upon over under about after before than then them they their there these those which while what when where whose would could should shall will must said says stated told record recorded records reported client the and for our not did does your'.split(
    ' ',
  ),
)
const words = (s: string) => [...new Set(normalizeForMatch(s).replace(/[^a-z0-9%\- ]+/g, ' ').split(/\s+/).filter((w) => w.length >= 4 && !STOP.has(w) && !/^\d+$/.test(w)))]
const overlap = (a: string[], hay: Set<string>) => (a.length ? a.filter((w) => hay.has(w)).length / a.length : 0)

/** Whether `letter` states what `parts` say: most of their content words, in the letter as a whole. */
function stated(parts: string[], hay: Set<string>): boolean {
  return parts.some((p) => {
    const w = words(p)
    return w.length > 0 && overlap(w, hay) >= 0.5
  })
}

/**
 * Each material item and whether the letter carries it. A brief fact is
 * covered when the letter cites its page and states most of it; a passage the
 * scan found is covered by the brief fact that quotes it, or else by the
 * letter stating it.
 */
export function materialCoverage(input: { brief: EvidenceBrief | null | undefined; letter: string; pages?: BriefSourcePage[] }): MaterialCoverage {
  const letter = input.letter ?? ''
  const hay = new Set(words(letter))
  const facts = (input.brief?.semanticCheck === 'ok' ? input.brief.facts : []).filter((f) => f.status === 'verified')
  const items: CoverageItem[] = []
  for (const f of facts) {
    const categories = materialCategoriesOf(f)
    if (!categories.length) continue
    const cite = citeFact(f)
    const ok = !!cite && letter.includes(cite) && stated([f.text, f.quote], hay)
    items.push({
      category: categories.includes('adverse') ? 'adverse' : categories[0],
      priority: priorityOf(categories),
      factId: f.id,
      text: f.text,
      source: `${f.fileName}${f.page ? `, p. ${f.page}` : ''}`,
      status: ok ? 'covered' : 'omitted_from_letter',
    })
  }
  for (const c of scanMaterialEvidence(input.pages ?? [])) {
    const cw = words(c.quote)
    // The brief already carries this passage when one of its facts quotes nearly all of it.
    if (facts.some((f) => f.fileId === c.fileId && overlap(cw, new Set(words(f.quote))) >= 0.8)) continue
    items.push({
      category: c.category,
      priority: PRIORITY[c.category],
      factId: null,
      text: c.quote,
      source: `${c.fileName}${c.page ? `, p. ${c.page}` : ''}`,
      status: stated([c.quote], hay) ? 'covered' : 'not_extracted',
      ...(c.confirmSpeaker ? { confirmSpeaker: true } : {}),
    })
  }
  items.sort((a, b) => RANK[a.priority] - RANK[b.priority])
  // A functional limitation is worth the attorney's eye only when nothing else documents the impact.
  const omitted = items.filter((i) => i.status !== 'covered' && i.priority !== 'normal')
  return { items, omitted }
}

/** One line per omission for the attorney, most important first. */
export function describeOmissions(omitted: CoverageItem[], max = 6): string[] {
  return omitted.slice(0, max).map((o) => {
    const why = o.status === 'not_extracted' ? 'found in the documents but not extracted into the evidence brief' : 'verified but not stated in the letter'
    const speaker = o.confirmSpeaker ? ' (reported by a witness; confirm who said it)' : ''
    return `${MATERIAL_LABELS[o.category]}${speaker}: "${o.text.slice(0, 140)}" (${o.source}), ${why}`
  })
}
