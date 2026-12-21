/**
 * The course of care as classified events, so a letter cannot blur a
 * provider's discharge into the end of care, a symptom resolving into a
 * discharge, or recommended care into care given.
 *
 * Deterministic: it reads the brief's verified medical facts and the case's
 * dates of service. A fact is classified by its kind and its own words; its
 * provider is the one whose visits the fact's record documents. A discharge
 * ends care only when no provider treated the client after it and the record
 * does not say it was a hospital or emergency discharge mid-course.
 */
import type { BriefFact } from './demand-evidence-brief'

export const CLINICAL_EVENT_TYPES = [
  'date_of_service',
  'symptom_onset',
  'symptom_resolution',
  'diagnostic_imaging',
  'treatment_initiation',
  'treatment_completion',
  'provider_discharge',
  'final_discharge',
  'maximum_medical_improvement',
  'future_treatment',
] as const
export type ClinicalEventType = (typeof CLINICAL_EVENT_TYPES)[number]

export const CLINICAL_EVENT_LABELS: Record<ClinicalEventType, string> = {
  date_of_service: 'Date of service',
  symptom_onset: 'Symptom onset',
  symptom_resolution: 'Symptom resolved',
  diagnostic_imaging: 'Diagnostic imaging',
  treatment_initiation: 'Treatment began',
  treatment_completion: 'Treatment completed',
  provider_discharge: 'Discharged by provider',
  final_discharge: 'Final discharge from care',
  maximum_medical_improvement: 'Maximum medical improvement',
  future_treatment: 'Future treatment recommended',
}

export interface ClinicalEvent {
  type: ClinicalEventType
  /** ISO date the event happened, as the record states it. */
  date: string | null
  /** "by": the record says the event had happened by this date, not that it happened on it. */
  dateQualifier: 'on' | 'by' | null
  provider: string | null
  /** The brief fact the event is read from; null for a date of service read from the case record. */
  factId: string | null
  fileId: string | null
  /** Imaging and future care: whether it was ordered, performed or only recommended. */
  status?: 'ordered' | 'performed' | 'recommended'
  text: string
}

export interface ClinicalTimeline {
  events: ClinicalEvent[]
  finalDischarge: ClinicalEvent | null
  lastDateOfService: string | null
}

export interface ClinicalVisit {
  provider: string
  date: string
  visitType?: string | null
  sourceFileId?: string | null
}

const MEDICAL_KINDS = new Set<BriefFact['kind']>(['treatment', 'milestone', 'discharge', 'prognosis', 'clinical_measure'])

const MMI = /\bmaximum medical improvement\b|\bMMI\b|\bpermanent and stationary\b/i
const NO_FURTHER = /\bno (?:further|additional|future) (?:treatment|care|therapy|follow-?up)\b|\bnot anticipated\b/i
const RECOMMENDED = /\b(?:recommend\w*|will (?:need|require)|future\b|consider\w*|candidate for|referr?\w* (?:for|to))/i
const DISCHARGE = /\bdischarg\w*\b/i
/** A discharge from a hospital stay or an emergency visit: a point in care, never its end on its own. */
const FACILITY_DISCHARGE = /\b(?:hospital|inpatient|emergency department|\bED\b|\bER\b|admission|post-?op\w*|surgical (?:unit|floor)|to home in stable condition)\b/i
const RESOLVED = /\b(?:resolved|resolution|gone|no longer (?:present|reports?|has)|subsided|abated)\b/i
const ONSET = /\b(?:new|onset|began|started|developed|first noted)\b/i
const SYMPTOM = /\b(?:pain|tingling|numbness|paresthesia|headaches?|dizziness|weakness|stiffness|symptoms?|radiat\w*|spasm)\b/i
const IMAGING = /\b(?:MRI|CT|x-?rays?|radiograph\w*|imaging|ultrasound|EMG|nerve conduction)\b/i
const ORDERED = /\b(?:order\w*|request\w*|schedul\w*|plan:?|to evaluate|refer\w*)\b/i
const INITIATION = /\b(?:plan of care|initial evaluation|began|begin|start\w*|prescrib\w*|initiat\w*|referr?\w* (?:to|for)|ordered)\b/i
const COMPLETION = /\b(?:goals? met|completed|course (?:of \w+ )?complete|final visit|visit (\d+) of \1)\b/i
const BY_DATE = /\bby (\d{1,2})\/(\d{1,2})\/(\d{4})\b/

const iso = (m: RegExpMatchArray) => `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`
const said = (f: BriefFact) => `${f.text} ${f.quote}`

/** The provider whose visits a fact's record documents, when there is exactly one. */
function providerOf(f: BriefFact, visits: ClinicalVisit[]): string | null {
  const providers = [...new Set(visits.filter((v) => v.sourceFileId && v.sourceFileId === f.fileId).map((v) => v.provider))]
  if (providers.length === 1) return providers[0]
  if (f.date) {
    const sameDay = [...new Set(visits.filter((v) => v.sourceFileId === f.fileId && v.date.slice(0, 10) === f.date).map((v) => v.provider))]
    if (sameDay.length === 1) return sameDay[0]
  }
  return null
}

/** Each kind of event a verified medical fact records. A fact can record more than one. */
function eventsOf(f: BriefFact, provider: string | null): ClinicalEvent[] {
  const text = said(f)
  const at = (type: ClinicalEventType, extra: Partial<ClinicalEvent> = {}): ClinicalEvent => ({
    type,
    date: f.date,
    dateQualifier: f.date ? 'on' : null,
    provider,
    factId: f.id,
    fileId: f.fileId,
    text: f.text,
    ...extra,
  })
  const out: ClinicalEvent[] = []
  if (MMI.test(text)) out.push(at('maximum_medical_improvement'))
  if ((f.kind === 'prognosis' || f.kind === 'treatment') && RECOMMENDED.test(text) && !NO_FURTHER.test(text)) {
    out.push(at('future_treatment', { status: 'recommended' }))
    return out
  }
  if (f.kind === 'discharge' || (f.kind === 'milestone' && DISCHARGE.test(text))) {
    out.push(at('provider_discharge'))
  }
  if (f.kind === 'milestone' || f.kind === 'discharge') {
    const by = text.match(BY_DATE)
    if (RESOLVED.test(text) && SYMPTOM.test(text)) out.push(at('symptom_resolution', by ? { date: iso(by), dateQualifier: 'by' } : {}))
    else if (f.kind === 'milestone' && ONSET.test(text) && SYMPTOM.test(text)) out.push(at('symptom_onset'))
    if (COMPLETION.test(text)) out.push(at('treatment_completion'))
  }
  if (f.kind === 'treatment') {
    if (IMAGING.test(text)) out.push(at('diagnostic_imaging', { status: ORDERED.test(text) ? 'ordered' : 'performed' }))
    else if (INITIATION.test(text)) out.push(at('treatment_initiation'))
    else if (/\bperformed\b|\bunderwent\b/i.test(text)) out.push(at('treatment_initiation'))
  }
  return out
}

/** Classify the course of care. Pure; the same facts and visits always give the same timeline. */
export function classifyClinicalEvents(input: { facts: BriefFact[]; visits: ClinicalVisit[] }): ClinicalTimeline {
  const visits = input.visits.filter((v) => v.date && !isNaN(Date.parse(v.date))).map((v) => ({ ...v, date: v.date.slice(0, 10) }))
  const events: ClinicalEvent[] = visits.map((v) => ({
    type: v.visitType === 'imaging' ? 'diagnostic_imaging' : 'date_of_service',
    date: v.date,
    dateQualifier: 'on',
    provider: v.provider,
    factId: null,
    fileId: v.sourceFileId ?? null,
    ...(v.visitType === 'imaging' ? { status: 'performed' as const } : {}),
    text: `${v.provider}${v.visitType ? ` (${v.visitType.replace(/_/g, ' ')})` : ''}`,
  }))
  // Every visit is a date of service, imaging included.
  for (const v of visits.filter((v) => v.visitType === 'imaging')) {
    events.push({ type: 'date_of_service', date: v.date, dateQualifier: 'on', provider: v.provider, factId: null, fileId: v.sourceFileId ?? null, text: v.provider })
  }
  for (const f of input.facts) {
    if (f.status !== 'verified' || f.category !== 'medical_records' || !MEDICAL_KINDS.has(f.kind)) continue
    events.push(...eventsOf(f, providerOf(f, visits)))
  }

  const lastDateOfService = visits.length ? visits.map((v) => v.date).sort().pop() ?? null : null
  // The end of care: the latest discharge no provider treated the client after, that is not a facility discharge.
  const discharges = events.filter((e) => e.type === 'provider_discharge' && e.date).sort((a, b) => (a.date as string).localeCompare(b.date as string))
  const facts = new Map(input.facts.map((f) => [f.id, f]))
  // Later care: a later date of service, or a later record from another provider's file.
  const laterRecords = input.facts.filter((f) => f.status === 'verified' && f.category === 'medical_records' && f.date)
  const treatedAfter = (e: ClinicalEvent) =>
    visits.some((v) => v.date > (e.date as string)) || laterRecords.some((f) => f.fileId !== e.fileId && (f.date as string) > (e.date as string))
  const ending = discharges
    .filter((e) => !FACILITY_DISCHARGE.test(said(facts.get(e.factId as string) as BriefFact)))
    .filter((e) => !treatedAfter(e))
    .pop()
  let finalDischarge: ClinicalEvent | null = null
  if (ending) {
    ending.type = 'final_discharge'
    finalDischarge = ending
  }
  const order = (e: ClinicalEvent) => CLINICAL_EVENT_TYPES.indexOf(e.type)
  events.sort((a, b) => (a.date ?? '9999').localeCompare(b.date ?? '9999') || order(a) - order(b))
  return { events, finalDischarge, lastDateOfService }
}
