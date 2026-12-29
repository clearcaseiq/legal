/**
 * The one place a filing deadline is calculated.
 *
 * Every date here is provisional: no rule has been approved by an attorney, and
 * intake facts are a claimant's own account. So the engine returns a range, not
 * just a date:
 *
 *   earliestAt  the shortest reading of the facts and law (docket this one)
 *   expiresAt   the reading the recorded facts support
 *   latestAt    the longest plausible reading, or null when it cannot be bounded
 *
 * A case is 'expired' only once latestAt has passed. An uncertain case is never
 * called expired, because that label is what stops a claim from being pursued.
 *
 * Florida, Louisiana and the California rules below were compared with official
 * legislative text on 2026-12-21. Every other state uses the general table in
 * solRules.ts and is flagged `state_rule_not_source_checked`.
 */
import { parseLegalDate } from './legal-date'
import { SOL_RULES, getSOLStatus, normalizeClaimTypeForSOL, type SOLRule } from './solRules'

/** Bump whenever a rule changes; attorney approval is recorded against it. */
export const DEADLINE_ENGINE_VERSION = '2026-12-21.1'

export type DeadlineReviewCode =
  | 'attorney_review_pending'
  | 'jurisdiction_missing'
  | 'jurisdiction_conflict'
  | 'claim_type_unsupported'
  | 'claim_classification'
  | 'incident_date_missing'
  | 'incident_date_invalid'
  | 'incident_date_ambiguous'
  | 'incident_date_approximate'
  | 'state_rule_not_source_checked'
  | 'amendment_applicability'
  | 'discovery_rule'
  | 'repose'
  | 'death_date_missing'
  | 'minor_claimant'
  | 'government_defendant'
  | 'defendant_type_unknown'

const REVIEW_TEXT: Record<DeadlineReviewCode, string> = {
  attorney_review_pending: 'No attorney has approved the rule used for this date.',
  jurisdiction_missing: 'No U.S. state is recorded, so no deadline can be calculated.',
  jurisdiction_conflict: 'The case records two different states. Confirm which law governs.',
  claim_type_unsupported: 'There is no deadline rule for this claim type in this state.',
  claim_classification: 'A different deadline may apply depending on how the claim is classified.',
  incident_date_missing: 'No incident date is recorded, so no deadline can be calculated.',
  incident_date_invalid: 'The incident date is not a valid past calendar date.',
  incident_date_ambiguous: 'The day and month of the incident date cannot be told apart.',
  incident_date_approximate: 'The incident date is approximate. The earliest possible date was used.',
  state_rule_not_source_checked: 'This state’s period has not been compared with the official statute.',
  amendment_applicability: 'The law changed near this date. Confirm which version applies.',
  discovery_rule: 'A discovery rule may change when the period began.',
  repose: 'An outer limit (repose) may end the claim sooner than the discovery date suggests.',
  death_date_missing: 'The date of death is not recorded. The incident date was used instead.',
  minor_claimant: 'The injured person was a minor. Confirm whether the period is extended.',
  government_defendant: 'A public entity may be a defendant. A much shorter claim deadline can apply.',
  defendant_type_unknown: 'It is not recorded whether a defendant is a public entity.',
}

export type DeadlineReview = {
  required: boolean
  reasons: Array<{ code: DeadlineReviewCode; text: string }>
}

export type GovernmentClaimDeadline = { dueAt: Date; daysRemaining: number; basis: string }

export type DeadlineInput = {
  state?: string | null
  /** A second recorded state, when the case stores more than one. */
  otherState?: string | null
  claimType?: string | null
  incidentDate?: string | null
  incidentDateApproximate?: boolean
  discoveryDate?: string | null
  deathDate?: string | null
  birthDate?: string | null
  injuredParty?: string | null
  defendantType?: 'private' | 'government' | 'unknown' | null
}

export type DeadlineStatus = 'ok' | 'expiring_soon' | 'expired' | 'unknown'
export type AppliedDateType = 'incident' | 'discovery' | 'minor_tolling' | 'death'

export type DeadlineResult = {
  status: DeadlineStatus
  expiresAt?: Date
  earliestAt?: Date
  latestAt?: Date | null
  daysRemaining?: number
  rule?: SOLRule
  ruleId?: string
  appliedDateType?: AppliedDateType
  governmentClaim: GovernmentClaimDeadline | null
  review: DeadlineReview
  engineVersion: string
}

// ---- Calendar arithmetic -------------------------------------------------
// Days are YYYY-MM-DD strings, so no time zone or 365-day approximation applies.

type Period = { years?: number; months?: number; days?: number }

export function addPeriod(day: string, period: Period): string {
  const [y, m, d] = day.split('-').map(Number)
  const monthIndex = m - 1 + (period.months ?? 0)
  const year = y + (period.years ?? 0) + Math.floor(monthIndex / 12)
  const month = ((monthIndex % 12) + 12) % 12
  // Feb 29 plus one year, or Aug 31 plus six months, lands on the last day of
  // the month rather than spilling into the next one.
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
  const date = new Date(Date.UTC(year, month, Math.min(d, lastDay) + (period.days ?? 0)))
  return date.toISOString().slice(0, 10)
}

const earlier = (a: string, b: string) => (a < b ? a : b)
const later = (a: string, b: string) => (a > b ? a : b)
/** Noon UTC, so the calendar day reads the same in every U.S. time zone. */
const toDate = (day: string) => new Date(`${day}T12:00:00.000Z`)
const daysBetween = (from: string, to: string) =>
  Math.round((toDate(to).getTime() - toDate(from).getTime()) / 86_400_000)

/** Every day, not just the first and last: a law can change mid-month. */
function daysInMonth(day: string): string[] {
  const first = `${day.slice(0, 7)}-01`
  const count = daysBetween(first, addPeriod(first, { months: 1 }))
  return Array.from({ length: count }, (_, i) => addPeriod(first, { days: i }))
}

/** Table periods that are not whole years, in the units the period is stated in. */
function periodFor(rule: SOLRule): Period {
  if (rule.days) return { days: rule.days }
  const years = Math.trunc(rule.years)
  return { years, months: Math.round((rule.years - years) * 12) }
}

// ---- Jurisdiction --------------------------------------------------------

const STATE_NAMES: Record<string, string> = {
  ALABAMA: 'AL', ALASKA: 'AK', ARIZONA: 'AZ', ARKANSAS: 'AR', CALIFORNIA: 'CA', COLORADO: 'CO', CONNECTICUT: 'CT',
  DELAWARE: 'DE', 'DISTRICT OF COLUMBIA': 'DC', FLORIDA: 'FL', GEORGIA: 'GA', HAWAII: 'HI', IDAHO: 'ID', ILLINOIS: 'IL',
  INDIANA: 'IN', IOWA: 'IA', KANSAS: 'KS', KENTUCKY: 'KY', LOUISIANA: 'LA', MAINE: 'ME', MARYLAND: 'MD',
  MASSACHUSETTS: 'MA', MICHIGAN: 'MI', MINNESOTA: 'MN', MISSISSIPPI: 'MS', MISSOURI: 'MO', MONTANA: 'MT', NEBRASKA: 'NE',
  NEVADA: 'NV', 'NEW HAMPSHIRE': 'NH', 'NEW JERSEY': 'NJ', 'NEW MEXICO': 'NM', 'NEW YORK': 'NY', 'NORTH CAROLINA': 'NC',
  'NORTH DAKOTA': 'ND', OHIO: 'OH', OKLAHOMA: 'OK', OREGON: 'OR', PENNSYLVANIA: 'PA', 'RHODE ISLAND': 'RI',
  'SOUTH CAROLINA': 'SC', 'SOUTH DAKOTA': 'SD', TENNESSEE: 'TN', TEXAS: 'TX', UTAH: 'UT', VERMONT: 'VT', VIRGINIA: 'VA',
  WASHINGTON: 'WA', 'WEST VIRGINIA': 'WV', WISCONSIN: 'WI', WYOMING: 'WY',
}

/** A known state code, or null. Never guesses and never defaults. */
export function deadlineState(value?: string | null): string | null {
  const raw = String(value ?? '').trim().toUpperCase().replace(/\s+/g, ' ')
  if (!raw) return null
  const code = STATE_NAMES[raw] ?? raw
  return SOL_RULES[code] ? code : null
}

// ---- Rules ---------------------------------------------------------------

type Facts = {
  state: string
  claim: string
  incident: string
  discovery: string | null
  death: string | null
  birth: string | null
  minor: boolean
  government: boolean
}

type Window = {
  ruleId: string
  years: number
  earliest: string
  applied: string
  latest: string | null
  basis: AppliedDateType
  reasons: DeadlineReviewCode[]
  notes?: string
}

const FL_HB837 = '2023-03-24'
const LA_ACT_423 = '2024-07-01'
const LA_ACT_176 = '2025-08-01'

function fixed(ruleId: string, years: number, date: string, basis: AppliedDateType, notes?: string): Window {
  return { ruleId, years, earliest: date, applied: date, latest: date, basis, reasons: [], notes }
}

function eighthBirthday(f: Facts): string | null {
  return f.birth ? addPeriod(f.birth, { years: 8 }) : null
}

function floridaWindow(f: Facts): Window | null {
  if (f.claim === 'medmal') {
    // § 95.11(5)(c): two years from the incident or its discovery, never more
    // than four years from the incident, except a minor's claim brought on or
    // before the eighth birthday. § 95.051(1)(i) excludes med-mal from minority tolling.
    const base = addPeriod(f.incident, { years: 2 })
    const eighth = f.minor ? eighthBirthday(f) : null
    const repose = later(addPeriod(f.incident, { years: 4 }), eighth ?? '')
    const applied = f.discovery ? later(base, earlier(addPeriod(f.discovery, { years: 2 }), repose)) : base
    return {
      ruleId: 'FL-medmal',
      years: 2,
      earliest: base,
      applied,
      // Fraud or concealment can extend the outer limit to seven years.
      latest: f.minor && !eighth ? null : later(repose, addPeriod(f.incident, { years: 7 })),
      basis: f.discovery && applied > base ? 'discovery' : 'incident',
      reasons: ['discovery_rule', 'repose'],
      notes: 'Two years from the incident or its discovery, with a four-year outer limit and exceptions. Fla. Stat. § 95.11(5)(c).',
    }
  }
  if (f.claim === 'wrongful_death') {
    return deathWindow(f, 'FL-wrongful-death', 2, 'Two years. Fla. Stat. § 95.11(5)(e).')
  }
  if (f.claim === 'workers' || f.claim === 'nursing_home_abuse') return null

  // Ch. 2023-15, § 28: two years applies to causes of action accruing AFTER
  // March 24, 2023, so that day itself keeps the four-year period.
  const before = f.incident <= FL_HB837
  const w = fixed(
    before ? 'FL-negligence-4y' : 'FL-negligence-2y',
    before ? 4 : 2,
    addPeriod(f.incident, { years: before ? 4 : 2 }),
    'incident',
    before
      ? 'Four years for negligence accruing on or before March 24, 2023. Former Fla. Stat. § 95.11(3)(a); ch. 2023-15, § 28.'
      : 'Two years for negligence accruing after March 24, 2023. Fla. Stat. § 95.11(5)(a); ch. 2023-15, § 28.',
  )
  if (!before && (f.claim === 'product' || f.claim === 'dog_bite')) {
    // Product and statutory-liability theories have four years (§ 95.11(3)(d), (e)).
    w.latest = addPeriod(f.incident, { years: 4 })
    w.reasons.push('claim_classification')
  }
  if (f.claim === 'product') w.reasons.push('repose')
  // § 95.051(1)(i): minority tolls only without an able, non-adverse guardian, and never past seven years.
  if (f.minor) w.latest = later(w.latest ?? '', addPeriod(f.incident, { years: 7 }))
  if (f.government) w.latest = later(w.latest ?? '', addPeriod(f.incident, { years: 4 })) // § 768.28(14)
  return w
}

function louisianaWindow(f: Facts): Window | null {
  if (f.claim === 'medmal') {
    // R.S. 9:5628: one year from the act or its discovery, at most three years
    // from the act. Paragraph B applies this to minors, so there is no tolling.
    const base = addPeriod(f.incident, { years: 1 })
    const outer = addPeriod(f.incident, { years: 3 })
    const applied = f.discovery ? later(base, earlier(addPeriod(f.discovery, { years: 1 }), outer)) : base
    return {
      ruleId: 'LA-medmal',
      years: 1,
      earliest: base,
      applied,
      latest: outer,
      basis: f.discovery && applied > base ? 'discovery' : 'incident',
      reasons: ['discovery_rule', 'repose'],
      notes: 'One year from the act or its discovery, at most three years from the act, including for minors. La. R.S. 9:5628.',
    }
  }
  if (f.claim === 'wrongful_death') {
    const notes =
      'One year from death, or for the 2025 amendment the longer of one year from death and two years from injury. La. C.C. arts. 2315.1, 2315.2; Acts 2025, No. 176. Medical malpractice deaths stay at one year from death.'
    if (!f.death) {
      const base = addPeriod(f.incident, { years: 1 })
      return {
        ruleId: 'LA-wrongful-death', years: 1, earliest: base, applied: base, latest: null, basis: 'incident',
        reasons: ['death_date_missing', 'amendment_applicability'], notes,
      }
    }
    const oneYear = addPeriod(f.death, { years: 1 })
    const amended = later(oneYear, addPeriod(f.incident, { years: 2 }))
    const afterAmendment = f.death >= LA_ACT_176
    // Act 176 does not say whether it reaches deaths before August 1, 2025.
    // A claim already prescribed by then is not treated as revived.
    const mayBenefit = afterAmendment || oneYear >= LA_ACT_176
    return {
      ruleId: afterAmendment ? 'LA-wrongful-death-act176' : 'LA-wrongful-death-1y',
      years: 1,
      earliest: oneYear,
      applied: afterAmendment ? amended : oneYear,
      latest: mayBenefit ? amended : oneYear,
      basis: 'death',
      reasons: mayBenefit ? ['amendment_applicability', 'claim_classification'] : ['claim_classification'],
      notes,
    }
  }
  if (f.claim === 'workers' || f.claim === 'nursing_home_abuse') return null

  // Acts 2024, No. 423, § 3: two years applies to actions arising AFTER the
  // July 1, 2024 effective date. That day itself is unsettled, so work to one year.
  const amended = f.incident > LA_ACT_423
  const w = fixed(
    amended ? 'LA-delictual-2y' : 'LA-delictual-1y',
    amended ? 2 : 1,
    addPeriod(f.incident, { years: amended ? 2 : 1 }),
    'incident',
    amended
      ? 'Two years for actions arising after July 1, 2024. La. C.C. art. 3493.1; Acts 2024, No. 423.'
      : 'One year for actions arising before the 2024 amendment. Former La. C.C. art. 3492; Acts 2024, No. 423, § 3.',
  )
  if (f.incident === LA_ACT_423) {
    w.latest = addPeriod(f.incident, { years: 2 })
    w.reasons.push('amendment_applicability')
  }
  // Prescription runs against minors (art. 3468) except some product claims
  // involving permanent disability (art. 3493.1).
  if (f.minor && f.claim === 'product') w.latest = null
  return w
}

function californiaWindow(f: Facts): Window | null {
  if (f.claim === 'medmal') {
    const notes =
      'The earlier of one year from discovery and three years from injury, with different limits for minors. Cal. Code Civ. Proc. § 340.5.'
    const outer = addPeriod(f.incident, { years: 3 })
    const base = addPeriod(f.incident, { years: 1 })
    if (f.minor) {
      // Three years from the act; under six, the later of that and the eighth birthday.
      const underSix = f.birth ? f.incident < addPeriod(f.birth, { years: 6 }) : false
      const applied = underSix ? later(outer, eighthBirthday(f)!) : outer
      return {
        ruleId: 'CA-medmal-minor', years: 3, earliest: base, applied, latest: f.birth ? applied : null,
        basis: 'minor_tolling', reasons: ['repose'], notes,
      }
    }
    const applied = f.discovery ? later(base, earlier(addPeriod(f.discovery, { years: 1 }), outer)) : base
    return {
      ruleId: 'CA-medmal', years: 1, earliest: base, applied, latest: outer,
      basis: f.discovery && applied > base ? 'discovery' : 'incident', reasons: ['discovery_rule', 'repose'], notes,
    }
  }
  if (f.claim === 'wrongful_death') return deathWindow(f, 'CA-wrongful-death', 2, 'Two years. Cal. Code Civ. Proc. § 335.1.')
  if (f.claim === 'workers' || f.claim === 'nursing_home_abuse') return null
  const base = addPeriod(f.incident, { years: 2 })
  const w = fixed('CA-injury', 2, base, 'incident', 'Two years. Cal. Code Civ. Proc. § 335.1.')
  // § 352 tolls minority, but not for claims that must be presented to a public entity.
  if (f.minor && !f.government) {
    if (!f.birth) w.latest = null
    else {
      w.applied = later(base, addPeriod(f.birth, { years: 20 }))
      w.latest = w.applied
      w.basis = 'minor_tolling'
    }
  }
  return w
}

/** Wrongful death measured from death; from the incident, unbounded, when no death date is recorded. */
function deathWindow(f: Facts, ruleId: string, years: number, notes?: string): Window {
  const fromIncident = addPeriod(f.incident, { years })
  if (!f.death) {
    return { ruleId, years, earliest: fromIncident, applied: fromIncident, latest: null, basis: 'incident', reasons: ['death_date_missing'], notes }
  }
  const fromDeath = addPeriod(f.death, { years })
  return { ruleId, years, earliest: fromIncident, applied: fromDeath, latest: fromDeath, basis: 'death', reasons: [], notes }
}

/**
 * The general table, for claims with no source-checked rule. Discovery, repose
 * and minority vary by state and are not modeled, so the shortest date is used
 * and the latest is left open instead of being guessed.
 */
function tableWindow(f: Facts, rule: SOLRule): Window {
  const ruleId = `${f.state}-${f.claim}-table`
  if (f.claim === 'wrongful_death') {
    const w = deathWindow(f, ruleId, rule.years, rule.notes)
    w.reasons.push('state_rule_not_source_checked')
    return w
  }
  const date = addPeriod(f.incident, periodFor(rule))
  const w = fixed(ruleId, rule.years, date, 'incident', rule.notes)
  w.reasons.push('state_rule_not_source_checked')
  if (rule.discoveryRule) {
    w.latest = null
    w.reasons.push('discovery_rule', 'repose')
  }
  if (f.discovery || f.minor) w.latest = null
  return w
}

function windowFor(f: Facts, rule: SOLRule): Window {
  const checked =
    f.state === 'FL' ? floridaWindow(f) : f.state === 'LA' ? louisianaWindow(f) : f.state === 'CA' ? californiaWindow(f) : null
  return checked ?? tableWindow(f, rule)
}

function governmentClaim(f: Facts): { day: string; basis: string } | null {
  if (f.state === 'CA') {
    const from = f.claim === 'wrongful_death' && f.death ? f.death : f.incident
    return { day: addPeriod(from, { months: 6 }), basis: 'Written claim within six months of accrual. Cal. Gov. Code § 911.2.' }
  }
  if (f.state === 'FL') {
    const wrongfulDeath = f.claim === 'wrongful_death'
    const from = wrongfulDeath && f.death ? f.death : f.incident
    return {
      day: addPeriod(from, { years: wrongfulDeath ? 2 : 3 }),
      basis: `Written claim within ${wrongfulDeath ? 'two' : 'three'} years of accrual. Fla. Stat. § 768.28(6)(a).`,
    }
  }
  return null
}

// ---- Public API ----------------------------------------------------------

function review(codes: DeadlineReviewCode[]): DeadlineReview {
  const unique = [...new Set(codes)]
  return { required: unique.length > 0, reasons: unique.map((code) => ({ code, text: REVIEW_TEXT[code] })) }
}

export function resolveDeadline(input: DeadlineInput, now: Date = new Date()): DeadlineResult {
  const today = now.toISOString().slice(0, 10)
  const unknown = (...codes: DeadlineReviewCode[]): DeadlineResult => ({
    status: 'unknown', governmentClaim: null, review: review(codes), engineVersion: DEADLINE_ENGINE_VERSION,
  })

  const state = deadlineState(input.state)
  if (!state) return unknown('jurisdiction_missing')
  const claim = normalizeClaimTypeForSOL(input.claimType || '')
  const rule = SOL_RULES[state][claim]
  if (!rule) return unknown('claim_type_unsupported')

  const incident = parseLegalDate(input.incidentDate)
  if (incident.status === 'missing') return unknown('incident_date_missing')
  if (incident.status === 'ambiguous') return unknown('incident_date_ambiguous')
  if (incident.status !== 'valid' || incident.earliestDay > today) return unknown('incident_date_invalid')

  const optionalDay = (value?: string | null) => {
    const parsed = parseLegalDate(value)
    return parsed.status === 'valid' && parsed.day <= today ? parsed.day : null
  }
  const birth = optionalDay(input.birthDate)
  const discovery = optionalDay(input.discoveryDate)
  const death = optionalDay(input.deathDate)
  const government = input.defendantType === 'government'

  const factsOn = (day: string): Facts => ({
    state,
    claim,
    incident: day,
    discovery: discovery && discovery > day ? discovery : null,
    death: death && death >= day ? death : null,
    birth,
    minor: birth ? day < addPeriod(birth, { years: 18 }) : input.injuredParty === 'child',
    government,
  })

  // An approximate date, or a timestamp that was the evening before locally,
  // may fall on either side of an amendment. Work to the shortest reading.
  const possibleDays = input.incidentDateApproximate ? daysInMonth(incident.day) : [incident.earliestDay, incident.day]
  const main = factsOn(incident.day)
  const windows = [...new Set(possibleDays)].map((day) => windowFor(factsOn(day), rule))
  const primary = windowFor(main, rule)
  const crossesRules = windows.some((w) => w.ruleId !== primary.ruleId)
  const useShortest = Boolean(input.incidentDateApproximate) || crossesRules
  const chosen = useShortest ? windows.reduce((a, b) => (b.applied < a.applied ? b : a)) : primary
  const earliest = windows.map((w) => w.earliest).reduce(earlier, primary.earliest)
  const latest = [primary, ...windows].some((w) => w.latest === null)
    ? null
    : [primary, ...windows].map((w) => w.latest as string).reduce(later)

  const codes: DeadlineReviewCode[] = ['attorney_review_pending', ...chosen.reasons]
  if (input.incidentDateApproximate) codes.push('incident_date_approximate')
  if (crossesRules) codes.push('amendment_applicability')
  const other = deadlineState(input.otherState)
  if (other && other !== state) codes.push('jurisdiction_conflict')
  if (input.discoveryDate) codes.push('discovery_rule')
  if (main.minor) codes.push('minor_claimant')
  // A death recorded on a claim filed as something else changes both rule and accrual.
  if ((input.injuredParty === 'deceased' || death) && claim !== 'wrongful_death') {
    codes.push('claim_classification')
    if (!death) codes.push('death_date_missing')
  }
  // Intake folds these into general negligence, but they can have their own period.
  if (/^(intentional_tort|toxic_exposure|workplace_injury|nursing_home_abuse|other_pi)$/.test(String(input.claimType || ''))) {
    codes.push('claim_classification')
  }
  if (government) codes.push('government_defendant')
  else if (input.defendantType !== 'private') codes.push('defendant_type_unknown')

  const claimDue = government ? governmentClaim(factsOn(windows.length > 1 && useShortest ? possibleDays[0] : incident.day)) : null
  const daysRemaining = daysBetween(today, chosen.applied)
  const status: DeadlineStatus =
    latest !== null && latest < today
      ? 'expired'
      : getSOLStatus(daysRemaining) !== 'safe' || (claimDue && daysBetween(today, claimDue.day) <= 365)
        ? 'expiring_soon'
        : 'ok'

  return {
    status,
    expiresAt: toDate(chosen.applied),
    earliestAt: toDate(earliest),
    latestAt: latest === null ? null : toDate(latest),
    daysRemaining,
    rule: { ...rule, years: chosen.years, notes: chosen.notes ?? rule.notes },
    ruleId: chosen.ruleId,
    appliedDateType: chosen.basis,
    governmentClaim: claimDue
      ? { dueAt: toDate(claimDue.day), daysRemaining: daysBetween(today, claimDue.day), basis: claimDue.basis }
      : null,
    review: review(codes),
    engineVersion: DEADLINE_ENGINE_VERSION,
  }
}

/** Read every deadline input out of stored case facts. Nothing else should pick these fields by hand. */
export function deadlineInputFromFacts(params: {
  facts: Record<string, any> | null | undefined
  claimType?: string | null
  venueState?: string | null
}): DeadlineInput {
  const facts = params.facts || {}
  const incident = facts.incident || {}
  const plaintiff = facts.plaintiffContext || {}
  const intake = facts.intakeData || {}
  const government =
    incident.publicEntity ||
    facts.defendant?.government ||
    facts.defendant?.type === 'government' ||
    intake.branch?.defendantType === 'government'
  return {
    state: params.venueState || facts.venue?.state || null,
    otherState: facts.venue?.state || null,
    claimType: params.claimType || facts.claimType || null,
    incidentDate: incident.date ?? null,
    incidentDateApproximate: Boolean(
      incident.dateApproximate || facts.incidentDateApproximate || intake.incidentDateApproximate,
    ),
    discoveryDate: incident.discoveryDate || incident.discoveredDate || facts.discoveryDate || null,
    deathDate: incident.dateOfDeath || incident.deathDate || facts.dateOfDeath || facts.deathDate || null,
    birthDate: plaintiff.dateOfBirth || plaintiff.birthDate || plaintiff.dob || null,
    injuredParty: intake.injuredParty || facts.injuredParty || null,
    defendantType: government ? 'government' : 'unknown',
  }
}

export function deriveSOLStatusFromFacts(params: {
  facts: Record<string, unknown>
  claimType: string
  venueState?: string | null
  venueCounty?: string | null
}): DeadlineResult {
  return resolveDeadline(deadlineInputFromFacts(params))
}

export function deriveSOLStatus(params: {
  incidentDate?: string | null
  discoveryDate?: string | null
  birthDate?: string | null
  venue: { state: string; county?: string }
  claimType: string
}): DeadlineResult {
  const { venue, ...rest } = params
  return resolveDeadline({ ...rest, state: venue.state })
}

const usDate = (date: Date) =>
  date.toLocaleDateString('en-US', { timeZone: 'UTC', year: 'numeric', month: 'long', day: 'numeric' })

/**
 * What a new deadline task should say. It dockets the earliest reading and
 * names any later one, so an attorney moves the date out, never the software.
 */
export function solTaskFields(sol: DeadlineResult & { expiresAt: Date; earliestAt: Date; rule: SOLRule }): {
  dueDate: Date
  daysRemaining: number
  notes: string
} {
  const dueDate = sol.earliestAt < sol.expiresAt ? sol.earliestAt : sol.expiresAt
  const notes = [
    sol.rule.notes || `${sol.rule.years}-year period for this state and claim type.`,
    dueDate < sol.expiresAt ? `Set to the earliest possible date. The recorded facts may support ${usDate(sol.expiresAt)}.` : null,
    sol.governmentClaim
      ? `A public entity may be a defendant: written claim due ${usDate(sol.governmentClaim.dueAt)}. ${sol.governmentClaim.basis}`
      : null,
    'Provisional. An attorney must verify this date.',
  ]
  return {
    dueDate,
    daysRemaining: Math.round((dueDate.getTime() - toDate(new Date().toISOString().slice(0, 10)).getTime()) / 86_400_000),
    notes: notes.filter(Boolean).join(' '),
  }
}

/** For callers that need a date or an error, such as creating a deadline task. */
export function calculateSOL(
  incidentDate: string,
  venue: { state: string; county?: string },
  claimType: string,
  facts: Omit<DeadlineInput, 'incidentDate' | 'state' | 'claimType'> = {},
): DeadlineResult & { expiresAt: Date; earliestAt: Date; daysRemaining: number; yearsRemaining: number; rule: SOLRule } {
  const result = resolveDeadline({ ...facts, incidentDate, state: venue.state, claimType })
  const { expiresAt, earliestAt, daysRemaining, rule } = result
  if (!expiresAt || !earliestAt || daysRemaining === undefined || !rule) {
    const code = result.review.reasons[0]?.code
    if (code === 'jurisdiction_missing' || code === 'claim_type_unsupported') {
      throw new Error(`No SOL rule found for ${venue.state || 'unknown state'} ${normalizeClaimTypeForSOL(claimType)}`)
    }
    throw new Error('Incident date is not a valid date.')
  }
  return { ...result, expiresAt, earliestAt, daysRemaining, rule, yearsRemaining: daysRemaining / 365.25 }
}
