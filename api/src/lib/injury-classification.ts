/**
 * Injury classification from structured answers, and narrative mentions that
 * only prompt a clarification question.
 *
 * The injury type comes from the diagnoses and findings the claimant selected,
 * the fracture/TBI flags, and a wrongful-death claim type. Narrative text is
 * never an input: the stored narrative also carries the claimant's prose about
 * cars, other people and old injuries, so a keyword in it says nothing reliable
 * about the claimant's own diagnosis ("broken taillight", "my passenger broke
 * her arm", "I broke my wrist years ago").
 */
import type { InjuryType } from './underwriting-engine'

/**
 * Diagnoses that are valued at soft tissue until a diagnosis code read from the
 * records (or entered by an attorney reviewing them) supports them. A death is
 * established by the claim type, not by a diagnosis, so it is not listed.
 */
export const CORROBORATION_REQUIRED = new Set<InjuryType>([
  'DISC_BULGE',
  'DISC_HERNIATION',
  'RADICULOPATHY',
  'BROKEN_BONE',
  'TBI_MILD',
  'TBI_MODERATE',
  'TBI_SEVERE',
  'SPINAL_CORD',
])

const PATTERNS: Array<[InjuryType, RegExp]> = [
  ['SPINAL_CORD', /spinal cord|paraly/],
  ['TBI_SEVERE', /severe (tbi|traumatic brain)/],
  ['TBI_MODERATE', /moderate (tbi|traumatic brain)/],
  ['TBI_MILD', /\btbi\b|traumatic brain|brain injury|concussion/],
  ['BROKEN_BONE', /fractur|broken bone|\bbroken\b/],
  ['RADICULOPATHY', /radiculopathy|nerve root|pinched nerve/],
  ['DISC_HERNIATION', /herniat/],
  ['DISC_BULGE', /bulg/],
]

/** The injury the claimant's structured answers describe, most severe first. */
export function reportedInjury(facts: Record<string, any> | null | undefined): InjuryType {
  const f = facts || {}
  if (String(f.claimType || '').toLowerCase() === 'wrongful_death') return 'WRONGFUL_DEATH'
  const injuries: any[] = Array.isArray(f.injuries) ? f.injuries : []
  const tokens = injuries.flatMap((injury) => [
    ...(Array.isArray(injury?.diagnoses) ? injury.diagnoses : []),
    ...(Array.isArray(injury?.backFindings) ? injury.backFindings : []),
    ...(injury?.fracture === true ? ['fracture'] : []),
    ...(injury?.tbi === true ? ['tbi'] : []),
  ])
  const text = tokens.map((t) => String(t).replace(/_/g, ' ')).join(' ').toLowerCase()
  return PATTERNS.find(([, pattern]) => pattern.test(text))?.[0] ?? 'SOFT_TISSUE'
}

export interface NarrativeInjuryMention {
  injury: InjuryType | 'DEATH'
  certainty: 'stated' | 'suspected'
  /** The clause the mention came from, for the clarification prompt. */
  clause: string
}

const BODY = String.raw`(?:bones?|arms?|legs?|wrists?|ankles?|ribs?|hips?|collarbone|clavicle|nose|jaw|fingers?|toes?|foot|feet|hands?|elbows?|shoulders?|knees?|pelvis|vertebrae?|back|neck|skull|spine|tailbone|femur|tibia|fibula|humerus|radius|ulna|kneecap|shin|heel|cheekbone|eye socket|orbital)`
const MENTIONS: Array<[NarrativeInjuryMention['injury'], RegExp]> = [
  ['SPINAL_CORD', /\b(spinal cord|paraly[sz]ed|paralysis)\b/],
  ['TBI_MILD', /\b(concussions?|concussed|traumatic brain|brain injury|tbi)\b/],
  ['BROKEN_BONE', new RegExp(String.raw`\b(fractur\w*|broken ${BODY}|broke (?:my |a |both )?${BODY}|${BODY} (?:was |is |got )?broken)\b`)],
  ['RADICULOPATHY', /\b(radiculopathy|pinched nerve|nerve root)\b/],
  ['DISC_HERNIATION', /\b(herniat\w*|slipped disc)\b/],
  ['DISC_BULGE', /\b(bulging discs?|disc bulges?)\b/],
  ['DEATH', /\b(died|passed away|was killed|were killed|deceased|fatality|fatally)\b/],
]

/** Labels the intake adds for structured answers; those are read from their own fields. */
const STRUCTURED_LABEL = /^(diagnoses|back findings|shoulder findings|surgery status|imaging|procedures|future treatment|prior injuries|body parts|medical bills|future medical|um\/uim|incident date|location)\s*:/
const NEGATED = /\b(no|not|never|without|denies|denied|didn'?t|did not|wasn'?t|was not|isn'?t|is not|ruled out|negative for|free of)\b[^,;]{0,25}$/
const RELATION = /\bmy (wife|husband|son|daughter|child|children|kids?|baby|passenger|friend|mother|father|mom|dad|brother|sister|partner|boyfriend|girlfriend|coworker|dog|cat)\b/g
const OTHER_PERSON = /\b(he|she|they|his|her|their|my (wife|husband|son|daughter|child|children|kids?|baby|passenger|friend|mother|father|mom|dad|brother|sister|partner|boyfriend|girlfriend|coworker|dog|cat)|the other (driver|person|party)|the driver|(a|the|another) (passenger|pedestrian|cyclist|person|man|woman|child))\b/
const SELF = /\b(i|me|my|i'm|i've|i was)\b/

/** Whether the words before an injury term make it someone else's injury. */
function aboutSomeoneElse(before: string): boolean {
  if (/\b(his|her|their)\s*$/.test(before)) return true
  if (!OTHER_PERSON.test(before)) return false
  const lastOther = Math.max(...[...before.matchAll(new RegExp(OTHER_PERSON, 'g'))].map((m) => m.index!))
  return !SELF.test(before.slice(lastOther).replace(RELATION, ' '))
}
const PRIOR = /\b(years? ago|months? ago|previously|prior|before the (accident|crash|incident|collision|fall)|old injury|as a (child|kid|teen)|history of|in (19|20)\d\d|last year)\b/
const HYPOTHETICAL = /\b(could have|could've|almost|nearly|thought i (would|was going to)|would have|afraid i would)\b/
const SUSPECTED = /\b(might|may|maybe|possibl\w*|suspect\w*|i think|worried|afraid|could be|not sure|unsure|probably|feels like|wonder)\b/

/**
 * Injuries the narrative appears to describe for the claimant, for a
 * clarification question. Never an input to classification or valuation.
 */
export function narrativeInjuryMentions(facts: Record<string, any> | null | undefined): NarrativeInjuryMention[] {
  const narrative = String(facts?.incident?.narrative || '').toLowerCase()
  const out: NarrativeInjuryMention[] = []
  for (const sentence of narrative.split(/(?<=[.!?])\s+|\n+/)) {
    const trimmed = sentence.trim()
    if (!trimmed || STRUCTURED_LABEL.test(trimmed)) continue
    for (const clause of trimmed.split(/\s*(?:,|;|\bbut\b|\band\b|\bwhile\b|\bwhen\b|\bbecause\b)\s*/)) {
      if (!clause || PRIOR.test(clause) || HYPOTHETICAL.test(clause)) continue
      for (const [injury, pattern] of MENTIONS) {
        const match = pattern.exec(clause)
        if (!match) continue
        const before = clause.slice(0, match.index)
        // A death is usually someone else's; that is the thing to ask about.
        if (NEGATED.test(before) || (injury !== 'DEATH' && aboutSomeoneElse(before))) continue
        if (!out.some((m) => m.injury === injury)) {
          out.push({ injury, certainty: SUSPECTED.test(clause) ? 'suspected' : 'stated', clause: clause.trim() })
        }
      }
    }
  }
  return out
}

/** Narrative mentions the structured answers do not already account for. */
export function unconfirmedNarrativeInjuries(facts: Record<string, any> | null | undefined): NarrativeInjuryMention[] {
  const reported = reportedInjury(facts)
  return narrativeInjuryMentions(facts).filter((m) =>
    m.injury === 'DEATH' ? reported !== 'WRONGFUL_DEATH' : m.injury !== reported)
}
