/**
 * What a claimant's own self-help demand letter may say about their case.
 *
 * The self-help letter is built from intake answers, and intake answers are
 * the claimant's account: a severity tile, a care-setting tile and a bill
 * range. None of them is a diagnosis, a dated visit or an incurred amount, and
 * the letter must not turn them into one. Attorney letters argue from the
 * record, and fall back to these readings only where the record is silent.
 */

const SEVERITY_WORDS = new Set(['minor', 'moderate', 'serious', 'severe', 'surgery', 'unsure', 'not_sure', 'unknown', 'catastrophic'])

const DIAGNOSIS_LABELS: Record<string, string> = {
  herniation: 'a disc herniation',
  radiculopathy: 'radiculopathy',
  muscle_strain: 'a muscle strain',
  tear: 'a tear',
  whiplash: 'whiplash',
  concussion: 'a concussion',
  fracture: 'a fracture',
  tbi: 'a traumatic brain injury',
}

const BODY_PART_LABELS: Record<string, string> = {
  neck: 'neck',
  lower_back: 'back',
  back: 'back',
  shoulder: 'shoulder',
  knee: 'knee',
  head_concussion: 'head',
  hand_wrist: 'hand or wrist',
  hip: 'hip',
}

const CARE_LABELS: Record<string, string> = {
  er: 'an emergency room',
  urgent_care: 'an urgent care clinic',
  primary_care: 'my primary care doctor',
}

/** `[low, high]` in dollars; `high` null for an open-ended bracket. */
const BILL_RANGES: Record<string, [number, number | null]> = {
  under_2500: [0, 2500],
  '2500_10000': [2500, 10000],
  '10000_50000': [10000, 50000],
  over_50000: [50000, null],
}

const money = (value: number) => `$${Math.round(value).toLocaleString('en-US')}`
const humanize = (code: string) => code.replace(/_/g, ' ').trim()

/** Matches intake codes such as `rear_end` or `other_driver`, which a claimant never wrote. */
const MACHINE_TOKEN = /^[a-z]+(?:_[a-z0-9]+)+$/

/**
 * The claimant's own description of what happened.
 *
 * `incident.narrative` is a machine summary built for the valuation model
 * ("... crashType: rear_end. faultParty: other_driver"), so the letter prefers
 * the words the claimant typed and otherwise drops the summary's coded parts.
 */
export function selfHelpNarrative(facts: any): string | null {
  const own = typeof facts?.intakeData?.narrative === 'string' ? facts.intakeData.narrative.trim() : ''
  if (own) return own
  const summary = typeof facts?.incident?.narrative === 'string' ? facts.incident.narrative : ''
  const kept = summary
    .split(/\.\s+/)
    .map((part: string) => part.trim().replace(/\.+$/, ''))
    .filter((part: string) => part && !/^[A-Za-z]+:\s*\S+$/.test(part) && !MACHINE_TOKEN.test(part))
  return kept.length ? `${kept.join('. ')}.` : null
}

/** A severity answer ("moderate", "not_sure"), which says how bad, not what. */
export function isSeverityAnswer(value: unknown): boolean {
  return typeof value === 'string' && SEVERITY_WORDS.has(value.trim().toLowerCase())
}

/**
 * The injuries an intake entry names: reported diagnoses, the body parts
 * ("injuries to my neck" / "injuries to the neck") and the claimant's own
 * description. A severity answer is never one of them.
 */
export function intakeInjuryPhrases(item: any, owner: 'my' | 'the'): string[] {
  const out: string[] = []
  const add = (value: unknown) => {
    const text = typeof value === 'string' ? value.trim() : ''
    if (!text || isSeverityAnswer(text)) return
    if (!out.some((existing) => existing.toLowerCase() === text.toLowerCase())) out.push(text)
  }
  if (typeof item === 'string') {
    add(MACHINE_TOKEN.test(item) ? humanize(item) : item)
    return out
  }
  if (!item || typeof item !== 'object') return out
  for (const dx of Array.isArray(item.diagnoses) ? item.diagnoses : []) {
    if (typeof dx === 'string' && dx !== 'other_diagnosis') add(DIAGNOSIS_LABELS[dx] ?? humanize(dx))
  }
  if (item.name) add(String(item.name))
  else if (item.type) add(String(item.type))
  const parts = (Array.isArray(item.bodyParts) ? item.bodyParts : [])
    .map((p: any) => (typeof p === 'string' ? p : p?.part))
    .filter((p: unknown): p is string => typeof p === 'string' && p !== 'other' && p.length > 0)
    .map((p: string) => BODY_PART_LABELS[p] ?? humanize(p))
  if (parts.length) add(`injuries to ${owner} ${[...new Set(parts)].join(', ')}`)
  if (typeof item.otherDescription === 'string') add(item.otherDescription)
  return out
}

/**
 * Injuries the claimant named: diagnoses they reported, body parts and their
 * own description. A severity answer ("moderate") is not an injury.
 */
export function selfHelpInjuries(facts: any): string[] {
  const raw = facts?.injuries ?? facts?.injury ?? []
  const list = Array.isArray(raw) ? raw : raw ? [raw] : []
  const out: string[] = []
  for (const phrase of list.flatMap((item: any) => intakeInjuryPhrases(item, 'my'))) {
    if (!out.some((existing) => existing.toLowerCase() === phrase.toLowerCase())) out.push(phrase)
  }
  return out
}

/** Care settings the claimant said they used. Undated: intake does not ask when. */
export function selfReportedCare(facts: any): string[] {
  const treatment = Array.isArray(facts?.treatment) ? facts.treatment : []
  const facility = facts?.intakeData?.initialCare?.facility
  const codes = [...treatment.map((t: any) => t?.type), facility].filter((c): c is string => typeof c === 'string')
  return [...new Set(codes.map((c) => CARE_LABELS[c]).filter((c): c is string => Boolean(c)))]
}

export interface MedicalEstimate {
  /** How the letter states it, e.g. "$2,500 to $10,000". */
  text: string
}

/**
 * The claimant's own estimate of their medical bills, when that is all the
 * case has. Null once any bill has been read from a document, because then the
 * figure on file is a documented amount.
 */
export function selfReportedMedicalEstimate(facts: any): MedicalEstimate | null {
  const d = facts?.damages ?? {}
  if (d.med_charges_source !== 'self_reported') return null
  if (Number(d.extracted_med_charges || 0) > 0) return null
  const exact = Number(d.med_charges || 0)
  const range = BILL_RANGES[String(d.medical_bill_range ?? '')]
  if (range) {
    const [low, high] = range
    // An exact figure typed into the open-ended bracket is the claimant's own number.
    if (high == null) return { text: exact > low ? `about ${money(exact)}` : `more than ${money(low)}` }
    return { text: low > 0 ? `${money(low)} to ${money(high)}` : `under ${money(high)}` }
  }
  return exact > 0 ? { text: `about ${money(exact)}` } : null
}
