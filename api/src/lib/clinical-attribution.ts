/**
 * What the medical records themselves say about causation and the course of care.
 *
 * Demand letters, valuation inputs and the chronology used to treat every
 * diagnosis on a case as an injury from the accident. Records often say
 * otherwise: a radiologist's age-indeterminate disc bulge, a physician who
 * "does not attribute" a condition to the collision, a pre-existing complaint.
 * This module reads those statements, sentence by sentence, and keeps the
 * record's words and page with each so an attorney can check them. It never
 * infers causation the record does not state.
 */

export type CausationStance = 'related' | 'unrelated' | 'disputed'
export type ConditionNature = 'pre_existing' | 'degenerative' | 'incidental' | 'age_indeterminate'

export type CausationStatement = {
  stance: CausationStance
  /** The condition the sentence is about, as the record names it, or null when it names none. */
  condition: string | null
  quote: string
  page: number | null
}

export type ConditionNote = { condition: string; nature: ConditionNature; quote: string; page: number | null }

export type DischargeStatement = { quote: string; page: number | null }

export type FutureCareStatement = { quote: string; page: number | null }

export type ClinicalStatements = {
  causation: CausationStatement[]
  conditions: ConditionNote[]
  discharge: DischargeStatement[]
  futureCare: FutureCareStatement[]
}

const ACCIDENT =
  '(?:(?:the\\s+)?(?:\\d{1,2}\\/\\d{1,2}\\/\\d{2,4}\\s+|\\d{4}-\\d{2}-\\d{2}\\s+)?(?:motor vehicle (?:collision|accident|crash)|mvc|mva|collision|accident|crash|incident|rear-end(?:ed)? (?:collision|impact)))'
const NEGATION_BEFORE = /\b(?:not|n['’]t|no|never|cannot|without)\b[^.;]{0,25}$/i

const RELATED_RE = new RegExp(
  `\\b(?:caused by|result(?:ed|s|ing)? from|as a result of|due to|secondary to|(?:causally )?related to|attributable to|attribute[sd]? (?:it |them |this |these |the [a-z -]+ )?to)\\s+${ACCIDENT}`,
  'i',
)
const UNRELATED_RE = new RegExp(
  `\\b(?:unrelated to\\s+${ACCIDENT}|not (?:causally )?related to\\s+${ACCIDENT}|not (?:caused by|due to|attributable to|a result of)\\s+${ACCIDENT}|do(?:es)? not (?:relate|attribute)\\b[^.;]{0,40}\\b${ACCIDENT}|(?:predates?|pre-?dated|preceded)\\s+${ACCIDENT})`,
  'i',
)
const DISPUTED_RE = new RegExp(
  `\\b(?:cannot (?:determine|say|state)|unable to (?:determine|say|state)|unclear (?:whether|if)|uncertain (?:whether|if)|may or may not)\\b[^.]{0,80}\\b${ACCIDENT}`,
  'i',
)

const CONDITION_NATURE: Array<[ConditionNature, RegExp]> = [
  ['pre_existing', /\b(?:pre-?existing|predates?|pre-?dated|prior to (?:the )?(?:accident|collision|incident)|history of)\b/i],
  ['degenerative', /\b(?:degenerative|spondylosis|osteophyt\w*|age[- ]related)\b/i],
  ['incidental', /\bincidental(?:ly)?\b/i],
  ['age_indeterminate', /\bage[- ]indeterminate\b/i],
]

const CONDITION_NOUN =
  '(?:strains?|sprains?|bulges?|herniations?|protrusions?|extrusions?|fractures?|tears?|disc disease|stenosis|spondylosis|radiculopathy|concussion|contusions?|injur(?:y|ies)|arthritis|degeneration|paresthesia|whiplash|lesions?|cysts?|osteophytes?|findings?)'
const CONDITION_NOUN_RE = new RegExp(`\\b${CONDITION_NOUN}\\b`, 'i')
/** Words that end a condition's name when reading back from its noun. */
const NAME_STOP = new Set(
  `the a an whether that which is are was were be been being of with without to from by for on in at as determine cannot not no her his their patient's patients mild moderate severe small minimal broad-based reasonable probability i we there pre-existing preexisting new old prior noted reviewed showed shows mri ct x-ray impression assessment causation diagnosis dx`.split(' '),
)

const DISCHARGE_RE =
  /\b(?:discharged (?:from (?:care|therapy|treatment|physical therapy)|to (?:a )?home(?: exercise)?)|discharge summary|released from care|no (?:further|additional) (?:treatment|care|therapy) (?:is )?(?:anticipated|needed|required|recommended|planned))\b/i
const FUTURE_CARE_RE =
  /\b(?:recommend(?:ed|s)?|will (?:need|require)|candidate for|referred? (?:for|to)|plan(?:ned)? (?:for|to)|anticipate[sd]?|future)\b[^.]{0,80}\b(?:surgery|surgical|injections?|epidural|ablation|fusion|arthroscopy|therapy|treatment|procedure|consult(?:ation)?|evaluation|follow[- ]?up)\b/i
const NO_FUTURE_CARE_RE = /\bno (?:further|additional|future) (?:treatment|care|therapy)\b/i

const PAGE_MARKER_RE = /--\s*(\d+)\s+of\s+\d+\s*--/g

/** The first condition a clause names: its noun and up to five words before it, stopping at a function word or comma. */
function conditionIn(text: string): string | null {
  const m = CONDITION_NOUN_RE.exec(text)
  if (!m) return null
  const head = text.slice(0, m.index).split(/[,:()]/).pop() ?? ''
  const words: string[] = []
  for (const w of head.trim().split(/\s+/).filter(Boolean).reverse()) {
    if (words.length >= 5 || NAME_STOP.has(w.toLowerCase().replace(/[^a-z'-]/g, '')) || /^\d+\.?$/.test(w)) break
    words.unshift(w)
  }
  const name = [...words, m[0]].join(' ').trim()
  return name.length >= 4 ? name : null
}

/** Sentences of the record with the page each sits on. Line wraps are joined; page markers end a sentence. */
function sentencesOf(text: string): Array<{ text: string; page: number | null }> {
  // "age-\nindeterminate" is one word the reader wrapped; keep the hyphen, drop the break.
  const flat = String(text || '').replace(/\r/g, '').replace(/-\n(?=[a-z])/g, '-').replace(/\n/g, ' ')
  const pageEnds = [...flat.matchAll(PAGE_MARKER_RE)].map((m) => ({ at: m.index ?? 0, page: Number(m[1]) }))
  const pageAt = (i: number) => (pageEnds.length ? pageEnds.find((p) => p.at >= i)?.page ?? pageEnds[pageEnds.length - 1].page : null)
  const out: Array<{ text: string; page: number | null }> = []
  // A period ends a sentence only before whitespace, so "M51.36" and "5.5 mm" stay whole.
  const re = /(?:[^.!?]|[.!?](?=\S))+(?:[.!?]+|$)/g
  for (const m of flat.replace(PAGE_MARKER_RE, (s) => `${s}.`).matchAll(re)) {
    const s = m[0].replace(PAGE_MARKER_RE, ' ').replace(/\s+/g, ' ').trim()
    if (s.length < 8) continue
    out.push({ text: s, page: pageAt(m.index ?? 0) })
  }
  // "Dr." and "MD." split a sentence; rejoin a fragment that ends in a title.
  return out.reduce<typeof out>((acc, s) => {
    const prev = acc[acc.length - 1]
    if (prev && /\b(?:Dr|Mr|Mrs|Ms|MD|DO|DC|PT|vs|No)\.$/.test(prev.text)) prev.text = `${prev.text} ${s.text}`
    else acc.push({ ...s })
    return acc
  }, [])
}

/**
 * The causation, condition, discharge and future-care statements a record
 * makes. A clause that says "it" ("The C5-C6 disc bulge is age-indeterminate;
 * I do not attribute it to the collision") takes its condition from the clause
 * before.
 */
export function readClinicalStatements(text: string | null | undefined): ClinicalStatements {
  const out: ClinicalStatements = { causation: [], conditions: [], discharge: [], futureCare: [] }
  for (const { text: sentence, page } of sentencesOf(String(text || ''))) {
    const quote = sentence.slice(0, 400)
    let lastCondition: string | null = null
    for (const clause of sentence.split(/;\s*/)) {
      const named = conditionIn(clause.replace(/^causation:\s*/i, ''))
      const condition = named ?? (/\b(?:it|this|these|they|them)\b/i.test(clause) ? lastCondition : null)
      if (named) lastCondition = named

      const unrelated = UNRELATED_RE.exec(clause)
      const related = RELATED_RE.exec(clause)
      if (unrelated) {
        out.causation.push({ stance: 'unrelated', condition, quote, page })
      } else if (DISPUTED_RE.test(clause)) {
        out.causation.push({ stance: 'disputed', condition, quote, page })
      } else if (related && !NEGATION_BEFORE.test(clause.slice(0, related.index))) {
        out.causation.push({ stance: 'related', condition, quote, page })
      }

      for (const [nature, re] of CONDITION_NATURE) {
        const hit = re.exec(clause)
        const about = condition ?? lastCondition
        if (!hit || !about || NEGATION_BEFORE.test(clause.slice(0, hit.index))) continue
        out.conditions.push({ condition: about, nature, quote, page })
      }
    }
    if (DISCHARGE_RE.test(sentence)) out.discharge.push({ quote, page })
    if (FUTURE_CARE_RE.test(sentence) && !NO_FUTURE_CARE_RE.test(sentence)) out.futureCare.push({ quote, page })
  }
  return out
}

export type Sourced<T> = T & { sourceFileId: string | null; sourceDocument: string | null }

/** What a case's medical records say about causation and the course of care, as stored on `facts.clinical.attribution`. */
export type ClinicalAttribution = {
  /** Conditions the records keep out of the claim, each with the record's words and page. */
  excludedConditions: Array<Sourced<ExcludedCondition>>
  /** Physician opinions relating a condition to the accident. */
  relatedOpinions: Array<Sourced<CausationStatement>>
  /** Opinions that the cause cannot be determined. */
  disputedOpinions: Array<Sourced<CausationStatement>>
  /** Findings the records call age-indeterminate, which an attorney should weigh. */
  ageIndeterminate: Array<Sourced<ConditionNote>>
  discharge: Array<Sourced<DischargeStatement>>
  futureCare: Array<Sourced<FutureCareStatement>>
}

/** The attribution stored on a case's facts, with every list present. */
export function caseAttribution(facts: any): ClinicalAttribution {
  const a = facts?.clinical?.attribution ?? {}
  const list = (v: unknown) => (Array.isArray(v) ? v : [])
  return {
    excludedConditions: list(a.excludedConditions),
    relatedOpinions: list(a.relatedOpinions),
    disputedOpinions: list(a.disputedOpinions),
    ageIndeterminate: list(a.ageIndeterminate),
    discharge: list(a.discharge),
    futureCare: list(a.futureCare),
  }
}

/** A condition the records keep out of the claim, with the record's reason. */
export type ExcludedCondition = {
  condition: string
  reason: 'physician_unrelated' | ConditionNature
  quote: string
  page: number | null
  sourceFileId?: string | null
  sourceDocument?: string | null
}

/**
 * Conditions the records say are not from the accident: a physician's explicit
 * "unrelated" or "does not attribute", or a finding the record calls
 * pre-existing, degenerative or incidental that no record relates to the accident.
 * An age-indeterminate finding alone is not excluded; it is only flagged.
 */
export function excludedConditions(statements: ClinicalStatements): ExcludedCondition[] {
  const related = new Set(
    statements.causation.filter((c) => c.stance === 'related' && c.condition).map((c) => conditionKey(c.condition as string)),
  )
  const out = new Map<string, ExcludedCondition>()
  for (const c of statements.causation) {
    if (c.stance !== 'unrelated' || !c.condition) continue
    out.set(conditionKey(c.condition), { condition: c.condition, reason: 'physician_unrelated', quote: c.quote, page: c.page })
  }
  for (const n of statements.conditions) {
    const key = conditionKey(n.condition)
    if (out.has(key) || related.has(key) || n.nature === 'age_indeterminate') continue
    out.set(key, { condition: n.condition, reason: n.nature, quote: n.quote, page: n.page })
  }
  return [...out.values()]
}

/** The words that identify a condition, for matching it against a diagnosis line. */
export function conditionKey(condition: string): string {
  return condition
    .toLowerCase()
    .replace(/\b(?:the|a|an|mild|moderate|severe|small|minimal|broad-based|of|at|level)\b/g, ' ')
    .replace(/[^a-z0-9-]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ')
}

/**
 * Whether a diagnosis line is about an excluded condition: every word that
 * identifies the condition (e.g. "c5-c6", "disc", "bulge") appears in the line.
 */
export function mentionsCondition(diagnosis: string, condition: string): boolean {
  const words = conditionKey(condition).split(' ').filter((w) => w.length > 2)
  if (!words.length) return false
  const dx = conditionKey(diagnosis)
  return words.every((w) => new RegExp(`(?:^|[^a-z0-9])${w.replace(/[-]/g, '\\-')}(?:s|es)?(?:$|[^a-z0-9])`).test(dx))
}

/**
 * A diagnosis line with the parts about excluded conditions removed, or null when
 * nothing is left. "Cervical strain; mild C5-C6 disc bulge" keeps "Cervical strain".
 */
export function withoutExcludedConditions(diagnosis: string, excluded: Array<Pick<ExcludedCondition, 'condition'>>): string | null {
  if (!excluded.length) return diagnosis
  const parts = diagnosis
    .split(/\s*;\s*|\.\s+(?=[A-Z])/)
    .map((p) => p.trim().replace(/\.$/, ''))
    .filter(Boolean)
  const kept = parts.filter((p) => !excluded.some((e) => mentionsCondition(p, e.condition)))
  if (kept.length === parts.length) return diagnosis
  return kept.length ? kept.join('; ') : null
}
