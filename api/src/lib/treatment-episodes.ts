/**
 * Treatment courses and duration, as distinct from treatment entries.
 *
 * The intake records a treatment once per injured region, so one physical
 * therapy course for a neck and back injury arrives as two `pt` entries, and
 * the same array carries imaging, surgery status and future recommendations
 * alongside actual care. Both valuation engines used to read the entry count
 * as months of treatment. They now read the figures here:
 *
 * - a course is one kind of care from one provider, however many regions or
 *   visits it was entered under; dated visits split into separate courses
 *   only across a long break;
 * - imaging, surgery, recommendations and findings are not courses of care;
 * - duration comes from a recorded duration or from documented visit dates,
 *   and is reported as unknown rather than guessed when neither exists.
 */
import { entryDate } from './treatment-chronology'

type Entry = Record<string, any>

/** Structured signals that ride in `treatment` but are not care. */
const NOT_CARE = new Set([
  'imaging',
  'surgery_status',
  'procedure',
  'future_treatment',
  'shoulder_finding',
  'back_finding',
  'none',
])

/** Diagnostic tests support an injury; they are not treatment. */
const DIAGNOSTIC = new Set(['mri', 'ct', 'ct_scan', 'xray', 'x_ray'])

/** Operative events are valued through surgery status, never as duration. */
const OPERATIVE = new Set(['surgery', 'arthroscopy', 'plastic_surgery', 'skin_graft'])

/** Care that runs over time. Anything else that is care is a single encounter. */
const ONGOING = new Set([
  'pt',
  'chiropractic',
  'pain_management',
  'therapy',
  'psychiatry',
  'medication',
  'brace',
  'massage',
  'acupuncture',
])

const ALIASES: Record<string, string> = {
  physical_therapy: 'pt',
  chiro: 'chiropractic',
  pain: 'pain_management',
  orthopedic: 'orthopedist',
  emergency_room: 'er',
}

/** A break longer than this between dated visits of one kind starts a new course. */
const NEW_COURSE_GAP_DAYS = 90

export type TreatmentCourse = {
  kind: string
  ongoing: boolean
  provider: string | null
  firstDate: string | null
  lastDate: string | null
  regions: string[]
  entries: number
}

const norm = (value: unknown) => String(value ?? '').trim().toLowerCase()
const day = (ts: number) => new Date(ts).toISOString().slice(0, 10)

function kindOf(entry: Entry): string {
  const type = norm(entry?.type).replace(/[\s-]+/g, '_')
  // Entries derived from uploaded records carry a provider, diagnosis and
  // service date but no type.
  if (!type && (entry?.provider || entry?.diagnosis || entry?.treatment || entry?.sourceFileId)) return 'documented_care'
  return ALIASES[type] ?? type
}

/** Every date an entry records care on: its service date and any visit dates read from the record. */
function careTimestamps(entry: Entry): number[] {
  const stamps = [entryDate(entry), ...(Array.isArray(entry?.visitDates) ? entry.visitDates.map((date: unknown) => entryDate({ date })) : [])]
  return stamps.filter((ts): ts is number => ts !== null)
}

function providerOf(entry: Entry): string | null {
  return norm(entry?.provider ?? entry?.providerName ?? entry?.facility) || null
}

/** Entries that record care received, as opposed to tests, surgery or recommendations. */
export function isCareEntry(entry: unknown): entry is Entry {
  if (!entry || typeof entry !== 'object') return false
  const kind = kindOf(entry as Entry)
  return !!kind && !NOT_CARE.has(kind) && !DIAGNOSTIC.has(kind) && !OPERATIVE.has(kind)
}

/**
 * Distinct courses of care. Entries of one kind (and, for free-text "other",
 * one description) from one provider form a single course; dated visits split
 * only where NEW_COURSE_GAP_DAYS pass without one. Undated entries join the
 * earliest course of their kind.
 */
export function treatmentCourses(facts: Record<string, any> | null | undefined): TreatmentCourse[] {
  const treatment: unknown[] = Array.isArray(facts?.treatment) ? facts!.treatment : []
  const groups = new Map<string, Entry[]>()
  for (const entry of treatment) {
    if (!isCareEntry(entry)) continue
    const kind = kindOf(entry)
    const text = kind === 'other_tx' || kind === 'other' ? norm(entry.notes) : ''
    const key = [kind, text, providerOf(entry) ?? ''].join('|')
    groups.set(key, [...(groups.get(key) ?? []), entry])
  }

  const courses: TreatmentCourse[] = []
  for (const entries of groups.values()) {
    const kind = kindOf(entries[0])
    const provider = providerOf(entries[0])
    const visits = entries
      .flatMap((entry) => careTimestamps(entry).map((ts) => ({ entry, ts })))
      .sort((a, b) => a.ts - b.ts)
    const undated = entries.filter((entry) => careTimestamps(entry).length === 0)

    const spans: { entries: Set<Entry>; stamps: number[] }[] = []
    let previous: number | null = null
    for (const { entry, ts } of visits) {
      if (previous === null || (ts - previous) / 86_400_000 > NEW_COURSE_GAP_DAYS) spans.push({ entries: new Set(), stamps: [] })
      spans[spans.length - 1].entries.add(entry)
      spans[spans.length - 1].stamps.push(ts)
      previous = ts
    }
    if (spans.length === 0) spans.push({ entries: new Set(), stamps: [] })
    for (const entry of undated) spans[0].entries.add(entry)

    for (const span of spans) {
      const members = [...span.entries]
      courses.push({
        kind,
        // A record-derived entry is ongoing care when the record shows repeat visits.
        ongoing: ONGOING.has(kind) || (kind === 'documented_care' && new Set(span.stamps).size >= 2),
        provider,
        firstDate: span.stamps.length ? day(span.stamps[0]) : null,
        lastDate: span.stamps.length ? day(span.stamps[span.stamps.length - 1]) : null,
        regions: [...new Set(members.map((entry) => entry.region).filter((r): r is string => typeof r === 'string' && !!r))],
        entries: members.length,
      })
    }
  }
  return courses
}

/** Days covered by a set of [first, last] periods, counting overlaps once. */
function coveredDays(periods: [number, number][]): number {
  const sorted = [...periods].sort((a, b) => a[0] - b[0])
  let total = 0
  let current: [number, number] | null = null
  for (const [start, end] of sorted) {
    if (current && start <= current[1]) {
      current[1] = Math.max(current[1], end)
    } else {
      if (current) total += current[1] - current[0]
      current = [start, end]
    }
  }
  if (current) total += current[1] - current[0]
  return total / 86_400_000
}

export type TreatmentDuration = {
  /** Months of care when known; null when ongoing care is reported without a duration. */
  months: number | null
  basis: 'recorded' | 'dated' | 'unknown' | 'visits_only' | 'none'
  /** Whether any ongoing care (as opposed to single visits) is on file. */
  ongoing: boolean
}

/**
 * How long the claimant has been treated: a duration recorded on the case,
 * else the days covered by dated courses of ongoing care, with overlapping
 * courses counted once and the time between courses not counted. When some
 * ongoing courses are dated and others are not, the dated total is a lower
 * bound. Ongoing care with no dates at all is `unknown`, not an estimate;
 * single visits alone are no ongoing treatment.
 */
export function treatmentDuration(facts: Record<string, any> | null | undefined): TreatmentDuration {
  const courses = treatmentCourses(facts)
  const ongoingCourses = courses.filter((course) => course.ongoing)
  const ongoing = ongoingCourses.length > 0

  const recorded = Number(facts?.treatmentProfile?.durationMonths || facts?.treatmentDurationMonths || 0)
  if (recorded > 0) return { months: recorded, basis: 'recorded', ongoing: true }

  const periods = ongoingCourses
    .filter((course) => course.firstDate && course.lastDate && course.lastDate > course.firstDate)
    .map((course): [number, number] => [Date.parse(course.firstDate!), Date.parse(course.lastDate!)])
  if (periods.length > 0) {
    return { months: Math.min(12, Math.round(coveredDays(periods) / 30.4)), basis: 'dated', ongoing }
  }

  if (ongoing) return { months: null, basis: 'unknown', ongoing }
  if (courses.length > 0) return { months: 0, basis: 'visits_only', ongoing }
  return { months: 0, basis: 'none', ongoing }
}

/**
 * The duration band the engines score. Ongoing care of unknown or under a
 * month's duration scores at the lowest band (some ongoing care), which is
 * what is known; callers label it rather than print a month count.
 */
export function scoringMonths(duration: TreatmentDuration): number {
  if (duration.ongoing) return Math.max(duration.months ?? 1, 1)
  return duration.months ?? 0
}

export type CareReceived = 'treated' | 'not_treated' | 'unknown'

/**
 * Whether the claimant has had care: "treated" when any care is on file,
 * "not_treated" only when they said so, and "unknown" when they did not say.
 */
export function careReceived(facts: Record<string, any> | null | undefined): CareReceived {
  const treatment: unknown[] = Array.isArray(facts?.treatment) ? facts!.treatment : []
  if (treatment.some((entry: any) => isCareEntry(entry) || OPERATIVE.has(kindOf(entry)))) return 'treated'
  const explicit = facts?.careReceived
  if (explicit === 'treated' || explicit === 'not_treated' || explicit === 'unknown') return explicit
  return facts?.intakeData?.initialCare?.facility === 'none' ? 'not_treated' : 'unknown'
}
