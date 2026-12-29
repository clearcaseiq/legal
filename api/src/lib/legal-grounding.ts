/**
 * Cite-backed legal authority for SOL + case coach.
 *
 * SOL citations come only from the curated, source-checked rows in
 * data/sol-authority.json. Retrieval is never used for SOL citations: a
 * semantic neighbor does not establish that a statute applies. When no curated
 * row applies, the result carries no citations and flags the case for attorney
 * deadline verification instead.
 *
 * This module never computes or stores deadlines; solRules.ts does that.
 *
 * General PI grounding (searchPiLegalContext) still queries the ML retrieval
 * service and fails soft when it is off or unreachable.
 */
import { readFileSync } from 'fs'
import path from 'path'
import { ENV } from '../env'
import { parseLegalDate } from './legal-date'
import { searchGroundedLegalContext, type GroundedContextMatch } from './ml-service'

export type SolAuthorityRole = 'limitations' | 'claim_presentation' | 'pre_suit_notice'
export type SolDefendantType = 'private' | 'government'
/** What the case tells us. 'unknown' is never read as private. */
export type SolDefendantInput = SolDefendantType | 'unknown'
export type AttorneyReviewStatus = 'pending' | 'approved' | 'rejected'

export type SolAuthorityRow = {
  id: string
  jurisdiction: string
  role: SolAuthorityRole
  claimTypes: string[]
  defendantTypes: SolDefendantType[]
  citation: string
  title: string
  excerpt: string
  officialSourceUrl: string
  source: string
  /** Inclusive accrual-date window (YYYY-MM-DD); null is unbounded. */
  effectiveFrom: string | null
  effectiveTo: string | null
  effectiveDateBasis: 'accrual'
  effectiveDateNote: string
  applicabilityConditions: string[]
  exceptions: string[]
  sourceVerification: { lastVerified: string; method: string }
  attorneyReview: {
    status: AttorneyReviewStatus
    reviewedBy: string | null
    reviewedAt: string | null
    notes: string | null
  }
}

export type LegalCitation = {
  citation: string
  title: string
  excerpt: string
  url: string | null
  source: string
  score: number
  externalId: string
}

export type SolCitation = LegalCitation & {
  authorityId: string
  role: SolAuthorityRole
  effectiveFrom: string | null
  effectiveTo: string | null
  effectiveDateNote: string
  applicabilityConditions: string[]
  exceptions: string[]
  lastVerified: string
  attorneyReviewStatus: AttorneyReviewStatus
}

export type SolAuthorityGap =
  | 'unsupported_jurisdiction'
  | 'unsupported_claim_type'
  | 'government_defendant'
  | 'accrual_date_required'
  | 'accrual_date_invalid'
  | 'accrual_date_ambiguous'
  | 'no_authority_for_accrual_date'
  | 'conflicting_authority'
  | 'attorney_review_pending'
  | 'defendant_type_unknown'
  | 'accrual_date_provisional'
  | 'discovery_date_differs'

/** Where the date used to pick the statute version came from. */
export type AccrualDateBasis =
  /** A legal accrual date was supplied. */
  | 'accrual'
  /** Only an incident date is known; it is assumed to be the accrual date. */
  | 'incident_provisional'
  /** No usable date. */
  | 'none'

/**
 * The one verification contract every client renders. Plaintiffs see
 * `plaintiffNotice`; attorneys see `reasons`.
 */
export type LegalVerification = {
  required: boolean
  plaintiffNotice: string | null
  reasons: Array<{ code: SolAuthorityGap; text: string }>
}

export type SolAuthorityResult = {
  jurisdiction: string | null
  claimType: string | null
  /**
   * source_checked: every citation matches its official text; no attorney has approved it.
   * attorney_approved: an attorney approved every citation returned.
   */
  status: 'attorney_approved' | 'source_checked' | 'not_verified'
  citations: SolCitation[]
  /** Least-reviewed status across the returned citations; null when there are none. */
  attorneyReviewStatus: AttorneyReviewStatus | null
  defendantType: SolDefendantInput
  accrualDateBasis: AccrualDateBasis
  requiresAttorneyDeadlineVerification: boolean
  reasons: SolAuthorityGap[]
  message: string | null
  deadlineNotice: string
  /** Set when a public-entity defendant is known or cannot be ruled out. */
  governmentClaimNotice: string | null
  /** Claim-presentation statutes that would apply if a defendant is a public entity. */
  possibleGovernmentAuthority: SolCitation[]
  verification: LegalVerification
}

export const SOL_AUTHORITY_NOT_VERIFIED_MESSAGE =
  'Legal authority not yet verified for this jurisdiction and claim type.'
export const SOL_AUTHORITY_PARTIAL_MESSAGE =
  'Verified authority covers only part of this claim. Other deadlines may apply.'
export const SOL_AUTHORITY_PENDING_MESSAGE =
  'Checked against the official text. Attorney review is pending.'
export const SOL_DEADLINE_NOTICE =
  'A filing deadline may still apply. An attorney must verify the deadline for this case.'
export const PLAINTIFF_VERIFICATION_NOTICE =
  'Your filing deadline requires legal verification. Please speak with an attorney promptly.'
export const GOVERNMENT_CLAIM_NOTICE =
  'If any defendant is a public entity, a much shorter government claim deadline may apply.'

const REASON_TEXT: Record<SolAuthorityGap, string> = {
  unsupported_jurisdiction: 'No checked legal authority is on file for this jurisdiction.',
  unsupported_claim_type: 'No checked legal authority is on file for this claim type in this jurisdiction.',
  government_defendant:
    'A defendant is a public entity. Claim presentation and later suit deadlines must be confirmed.',
  accrual_date_required: 'No incident or accrual date is on file, so the statute in force cannot be determined.',
  accrual_date_invalid: 'The date on file is not a valid past calendar date.',
  accrual_date_ambiguous:
    'The date on file is approximate or ambiguous, so the statute in force cannot be determined.',
  no_authority_for_accrual_date: 'No checked legal authority covers this accrual date.',
  conflicting_authority: 'More than one limitations statute matches this claim.',
  attorney_review_pending: 'The cited authority was checked against its official text but no attorney has approved it.',
  defendant_type_unknown: `It is not recorded whether a defendant is a public entity. ${GOVERNMENT_CLAIM_NOTICE}`,
  accrual_date_provisional:
    'The incident date is being used as a provisional accrual date. Confirm when the claim legally accrued.',
  discovery_date_differs:
    'A later discovery date is on file. Confirm whether a discovery rule changes the accrual date.',
}

function buildVerification(reasons: SolAuthorityGap[]): LegalVerification {
  const required = reasons.length > 0
  return {
    required,
    plaintiffNotice: required ? PLAINTIFF_VERIFICATION_NOTICE : null,
    reasons: reasons.map((code) => ({ code, text: REASON_TEXT[code] })),
  }
}
let cachedSolAuthority: SolAuthorityRow[] | null = null

function loadSolAuthority(): SolAuthorityRow[] {
  if (cachedSolAuthority) return cachedSolAuthority
  const candidates = [
    path.resolve(__dirname, '../../data/sol-authority.json'),
    path.resolve(__dirname, '../../../data/sol-authority.json'),
    path.resolve(process.cwd(), 'data/sol-authority.json'),
    path.resolve(process.cwd(), 'api/data/sol-authority.json'),
  ]
  for (const filePath of candidates) {
    try {
      cachedSolAuthority = JSON.parse(readFileSync(filePath, 'utf8')) as SolAuthorityRow[]
      return cachedSolAuthority
    } catch {
      /* try next */
    }
  }
  // Fail closed: without the curated file every lookup is not_verified.
  cachedSolAuthority = []
  return cachedSolAuthority
}

export function getSolAuthorityRows(): readonly SolAuthorityRow[] {
  return loadSolAuthority()
}

const US_JURISDICTIONS: Record<string, string> = {
  ALABAMA: 'AL',
  ALASKA: 'AK',
  ARIZONA: 'AZ',
  ARKANSAS: 'AR',
  CALIFORNIA: 'CA',
  COLORADO: 'CO',
  CONNECTICUT: 'CT',
  DELAWARE: 'DE',
  'DISTRICT OF COLUMBIA': 'DC',
  FLORIDA: 'FL',
  GEORGIA: 'GA',
  HAWAII: 'HI',
  IDAHO: 'ID',
  ILLINOIS: 'IL',
  INDIANA: 'IN',
  IOWA: 'IA',
  KANSAS: 'KS',
  KENTUCKY: 'KY',
  LOUISIANA: 'LA',
  MAINE: 'ME',
  MARYLAND: 'MD',
  MASSACHUSETTS: 'MA',
  MICHIGAN: 'MI',
  MINNESOTA: 'MN',
  MISSISSIPPI: 'MS',
  MISSOURI: 'MO',
  MONTANA: 'MT',
  NEBRASKA: 'NE',
  NEVADA: 'NV',
  'NEW HAMPSHIRE': 'NH',
  'NEW JERSEY': 'NJ',
  'NEW MEXICO': 'NM',
  'NEW YORK': 'NY',
  'NORTH CAROLINA': 'NC',
  'NORTH DAKOTA': 'ND',
  OHIO: 'OH',
  OKLAHOMA: 'OK',
  OREGON: 'OR',
  PENNSYLVANIA: 'PA',
  'RHODE ISLAND': 'RI',
  'SOUTH CAROLINA': 'SC',
  'SOUTH DAKOTA': 'SD',
  TENNESSEE: 'TN',
  TEXAS: 'TX',
  UTAH: 'UT',
  VERMONT: 'VT',
  VIRGINIA: 'VA',
  WASHINGTON: 'WA',
  'WEST VIRGINIA': 'WV',
  WISCONSIN: 'WI',
  WYOMING: 'WY',
}
const US_JURISDICTION_CODES = new Set(Object.values(US_JURISDICTIONS))

/**
 * Normalize venue strings like "California" / "ca" → "CA". Anything that is
 * not a U.S. state or DC returns null rather than a guessed code.
 */
export function normalizeJurisdictionCode(state: string | null | undefined): string | null {
  const raw = String(state || '').trim().replace(/\s+/g, ' ').toUpperCase()
  if (!raw) return null
  if (US_JURISDICTION_CODES.has(raw)) return raw
  return US_JURISDICTIONS[raw] ?? null
}

function normalizeClaimTypeKey(claimType?: string | null): string | null {
  const key = String(claimType || '').trim().toLowerCase().replace(/[\s-]+/g, '_')
  return key || null
}

function inEffectiveWindow(row: SolAuthorityRow, day: string): boolean {
  if (row.effectiveFrom && day < row.effectiveFrom) return false
  if (row.effectiveTo && day > row.effectiveTo) return false
  return true
}

const ROLE_ORDER: Record<SolAuthorityRole, number> = {
  limitations: 0,
  claim_presentation: 1,
  pre_suit_notice: 2,
}
const REVIEW_ORDER: Record<AttorneyReviewStatus, number> = { rejected: 0, pending: 1, approved: 2 }

function toSolCitation(row: SolAuthorityRow): SolCitation {
  return {
    citation: row.citation,
    title: row.title,
    excerpt: row.excerpt,
    url: row.officialSourceUrl,
    source: row.source,
    score: 1,
    externalId: `local:${row.id}`,
    authorityId: row.id,
    role: row.role,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo,
    effectiveDateNote: row.effectiveDateNote,
    applicabilityConditions: row.applicabilityConditions,
    exceptions: row.exceptions,
    lastVerified: row.sourceVerification.lastVerified,
    attorneyReviewStatus: row.attorneyReview.status,
  }
}

export type SolAuthorityInput = {
  state?: string | null
  claimType?: string | null
  /** The date the claim legally accrued, when someone has determined it. */
  accrualDate?: string | Date | null
  /** Used as a provisional accrual date when no accrual date is known. */
  incidentDate?: string | Date | null
  /** The incident date is only known to the month. */
  incidentDateApproximate?: boolean
  /** Recorded separately; never silently treated as the accrual date. */
  discoveryDate?: string | Date | null
  /** Missing or 'unknown' is reported as unknown, never treated as private. */
  defendantType?: SolDefendantInput | null
}

type AccrualResolution = {
  basis: AccrualDateBasis
  /** Every calendar day the accrual date could be. Empty when there is no usable date. */
  days: string[]
  gap: SolAuthorityGap | null
  discoveryDiffers: boolean
}

function lastDayOfMonth(day: string): string {
  const [year, month] = day.split('-').map(Number)
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10)
}

function resolveAccrualDate(input: SolAuthorityInput, now: Date): AccrualResolution {
  const none = (gap: SolAuthorityGap): AccrualResolution => ({ basis: 'none', days: [], gap, discoveryDiffers: false })
  const supplied = parseLegalDate(input.accrualDate)
  const isAccrual = supplied.status !== 'missing'
  const parsed = isAccrual ? supplied : parseLegalDate(input.incidentDate)

  if (parsed.status === 'missing') return none('accrual_date_required')
  if (parsed.status === 'ambiguous') return none('accrual_date_ambiguous')
  const date = parsed.status === 'valid' ? parsed : null
  if (!date || date.earliestDay > now.toISOString().slice(0, 10)) return none('accrual_date_invalid')
  if (isAccrual) {
    return { basis: 'accrual', days: [...new Set([date.earliestDay, date.day])], gap: null, discoveryDiffers: false }
  }

  const days = input.incidentDateApproximate
    ? [`${date.day.slice(0, 7)}-01`, lastDayOfMonth(date.day)]
    : [date.earliestDay, date.day]
  const discovery = parseLegalDate(input.discoveryDate)
  const discoveryDiffers =
    discovery.status === 'valid' ? discovery.day > date.day : discovery.status !== 'missing'
  if (discovery.status === 'valid' && discoveryDiffers) days.push(discovery.day)
  return { basis: 'incident_provisional', days: [...new Set(days)], gap: null, discoveryDiffers }
}

/** Pure selection over the given rows; resolveSolAuthority supplies the curated file. */
export function selectSolAuthority(
  rows: readonly SolAuthorityRow[],
  input: SolAuthorityInput,
  now: Date = new Date(),
): SolAuthorityResult {
  const jurisdiction = normalizeJurisdictionCode(input.state)
  const claimType = normalizeClaimTypeKey(input.claimType)
  const defendantType: SolDefendantInput = input.defendantType ?? 'unknown'
  const government = defendantType === 'government'
  const accrual = resolveAccrualDate(input, now)

  const inJurisdiction = rows.filter(
    (row) => row.jurisdiction === jurisdiction && row.attorneyReview.status !== 'rejected',
  )
  const forClaim = inJurisdiction.filter((row) => claimType != null && row.claimTypes.includes(claimType))
  const inForceOn = (candidates: SolAuthorityRow[], day: string) => candidates.filter((row) => inEffectiveWindow(row, day))

  // Conditions that need an attorney whether or not a statute could be cited.
  const contextReasons: SolAuthorityGap[] = []
  if (defendantType === 'unknown') contextReasons.push('defendant_type_unknown')
  if (accrual.basis === 'incident_provisional') contextReasons.push('accrual_date_provisional')
  if (accrual.discoveryDiffers) contextReasons.push('discovery_date_differs')

  const possibleGovernmentAuthority =
    defendantType === 'unknown' && accrual.days.length
      ? forClaim
          .filter((row) => row.defendantTypes.includes('government') && !row.defendantTypes.includes('private'))
          .filter((row) => accrual.days.every((day) => inEffectiveWindow(row, day)))
          .map(toSolCitation)
      : []

  const build = (
    status: SolAuthorityResult['status'],
    citations: SolCitation[],
    attorneyReviewStatus: AttorneyReviewStatus | null,
    reasons: SolAuthorityGap[],
    message: string | null,
  ): SolAuthorityResult => ({
    jurisdiction,
    claimType,
    status,
    citations,
    attorneyReviewStatus,
    defendantType,
    accrualDateBasis: accrual.basis,
    requiresAttorneyDeadlineVerification: reasons.length > 0,
    reasons,
    message,
    deadlineNotice: SOL_DEADLINE_NOTICE,
    governmentClaimNotice: defendantType === 'private' ? null : GOVERNMENT_CLAIM_NOTICE,
    possibleGovernmentAuthority,
    verification: buildVerification(reasons),
  })
  const notVerified = (gap: SolAuthorityGap) =>
    build('not_verified', [], null, [gap, ...contextReasons], SOL_AUTHORITY_NOT_VERIFIED_MESSAGE)

  if (!jurisdiction || !inJurisdiction.length) return notVerified('unsupported_jurisdiction')
  if (!forClaim.length) return notVerified('unsupported_claim_type')

  const eligible = forClaim.filter((row) => row.defendantTypes.includes(government ? 'government' : 'private'))
  if (!eligible.length) return notVerified(government ? 'government_defendant' : 'unsupported_claim_type')

  // No statute is cited without a usable date, even when only one version is on
  // file: the file may simply not hold the version that applied.
  if (accrual.gap) return notVerified(accrual.gap)

  const versions = accrual.days.map((day) => inForceOn(eligible, day))
  const versionKey = (set: SolAuthorityRow[]) => set.map((row) => row.id).sort().join('|')
  if (new Set(versions.map(versionKey)).size > 1) return notVerified('accrual_date_ambiguous')
  const applicable = versions[0]
  if (!applicable.length) return notVerified('no_authority_for_accrual_date')

  const byRole = new Map<SolAuthorityRole, Set<string>>()
  for (const row of applicable) {
    const cites = byRole.get(row.role) ?? new Set<string>()
    cites.add(row.citation)
    byRole.set(row.role, cites)
  }
  if ([...byRole.values()].some((cites) => cites.size > 1)) return notVerified('conflicting_authority')
  if (!byRole.has('limitations') && !government) return notVerified('no_authority_for_accrual_date')

  const citations = [...applicable]
    .sort((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role])
    .map(toSolCitation)
  const attorneyReviewStatus = citations.reduce<AttorneyReviewStatus>(
    (least, c) => (REVIEW_ORDER[c.attorneyReviewStatus] < REVIEW_ORDER[least] ? c.attorneyReviewStatus : least),
    'approved',
  )
  const approved = attorneyReviewStatus === 'approved'
  // Government claims always need attorney confirmation: suit deadlines after a
  // claim decision are not in the curated authority.
  const reasons: SolAuthorityGap[] = [
    ...(government ? (['government_defendant'] as const) : []),
    ...(approved ? [] : (['attorney_review_pending'] as const)),
    ...contextReasons,
  ]
  return build(
    approved ? 'attorney_approved' : 'source_checked',
    citations,
    attorneyReviewStatus,
    reasons,
    government ? SOL_AUTHORITY_PARTIAL_MESSAGE : approved ? null : SOL_AUTHORITY_PENDING_MESSAGE,
  )
}
export function resolveSolAuthority(input: SolAuthorityInput): SolAuthorityResult {
  return selectSolAuthority(loadSolAuthority(), input)
}

/** Read the authority inputs out of stored case facts, keeping each kind of date separate. */
export function solAuthorityInputFromFacts(params: {
  facts: Record<string, any> | null | undefined
  state?: string | null
  claimType?: string | null
}): SolAuthorityInput {
  const facts = params.facts || {}
  const incident = facts.incident || {}
  return {
    state: params.state ?? facts.venue?.state ?? null,
    claimType: params.claimType ?? facts.claimType ?? null,
    incidentDate: incident.date ?? null,
    incidentDateApproximate: Boolean(
      incident.dateApproximate || facts.incidentDateApproximate || facts.intakeData?.incidentDateApproximate,
    ),
    discoveryDate: incident.discoveryDate ?? incident.discoveredDate ?? facts.discoveryDate ?? null,
    // Only a recorded public entity is evidence. An absent or false flag does not
    // establish that every defendant is private.
    defendantType: incident.publicEntity || facts.defendant?.government ? 'government' : 'unknown',
  }
}

/** The verification contract for one case, for screens that show a deadline without citations. */
export function legalVerificationForCase(params: Parameters<typeof solAuthorityInputFromFacts>[0]): LegalVerification {
  return resolveSolAuthority(solAuthorityInputFromFacts(params)).verification
}

/** Response shape for clients: everything except the citations themselves. */
export function solAuthoritySummary(result: SolAuthorityResult) {
  return {
    status: result.status,
    attorneyReviewStatus: result.attorneyReviewStatus,
    defendantType: result.defendantType,
    accrualDateBasis: result.accrualDateBasis,
    requiresAttorneyDeadlineVerification: result.requiresAttorneyDeadlineVerification,
    reasons: result.reasons,
    message: result.message,
    deadlineNotice: result.deadlineNotice,
    governmentClaimNotice: result.governmentClaimNotice,
    possibleGovernmentAuthority: result.possibleGovernmentAuthority,
    verification: result.verification,
  }
}
function toCitation(match: GroundedContextMatch): LegalCitation {
  const meta = (match.metadata || {}) as Record<string, unknown>
  const url =
    (typeof meta.canonical_url === 'string' && meta.canonical_url) ||
    (typeof meta.url === 'string' && meta.url) ||
    null
  return {
    citation: match.citation || match.title || match.external_id,
    title: match.title || match.citation || 'Legal source',
    excerpt: match.excerpt,
    url,
    source: match.source,
    score: match.score,
    externalId: match.external_id,
  }
}

/**
 * A retrieved citation is usable when the citation itself, or its section
 * number, appears in the title or excerpt. Retrieval often stores the formal
 * citation separately from a title that only repeats the section.
 */
export function citationAppearsInSource(citation: string, sourceText: string): boolean {
  const cite = citation.replace(/\s+/g, ' ').trim().toLowerCase()
  const hay = sourceText.replace(/\s+/g, ' ').toLowerCase()
  if (cite.length >= 4 && hay.includes(cite)) return true
  const sections = cite.match(/\d+(?:\.\d+)+|\d{3,}/g) || []
  return sections.some((section) => hay.includes(section))
}

function dedupeCitations(items: LegalCitation[], limit: number): LegalCitation[] {
  const seen = new Set<string>()
  const out: LegalCitation[] = []
  for (const item of items) {
    const key = item.citation.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(item)
    if (out.length >= limit) break
  }
  return out
}

/** General PI grounding for analysis / coach (statutes + opinions). Not for SOL citations. */
export async function searchPiLegalContext(input: {
  query: string
  state?: string | null
  claimType?: string | null
  topK?: number
  /** Prefer statutes over case law when both match. */
  preferStatutes?: boolean
}): Promise<LegalCitation[]> {
  if (!ENV.ML_RETRIEVAL_ENABLED) return []
  const jurisdiction = normalizeJurisdictionCode(input.state)
  const response = await searchGroundedLegalContext({
    query: input.query,
    filters: {
      jurisdiction,
      claim_type: null,
      pi_only: true,
    },
    topK: input.topK || ENV.ML_RETRIEVAL_TOP_K,
  })
  if (!response?.matches?.length) return []

  let matches = response.matches
  if (input.preferStatutes) {
    matches = [...matches].sort((a, b) => {
      const aStat = a.source.includes('leginfo') || String(a.metadata?.doc_type || '') === 'legislation' ? 1 : 0
      const bStat = b.source.includes('leginfo') || String(b.metadata?.doc_type || '') === 'legislation' ? 1 : 0
      return bStat - aStat || b.score - a.score
    })
  }
  const verified = matches
    .map(toCitation)
    .filter((item) => citationAppearsInSource(item.citation, `${item.title}\n${item.excerpt}`))
  return dedupeCitations(verified, input.topK || ENV.ML_RETRIEVAL_TOP_K)
}

/**
 * Append the cited SOL authority to coach "why" copy. Deterministic; no invented
 * law. Verification reasons are not repeated here: clients render them once, from
 * `authority.verification`.
 */
export function appendSolAuthorityToWhy(why: string, result: SolAuthorityResult): string {
  if (!result.citations.length) return why
  const lines = result.citations.slice(0, 3).map((c) => (c.url ? `${c.citation} — ${c.url}` : c.citation))
  const review = result.attorneyReviewStatus === 'approved' ? '' : ' (attorney review pending)'
  return `${why} Authority${review}: ${lines.join('; ')}.`
}
export function formatCitationsForPrompt(citations: LegalCitation[]): string {
  if (!citations.length) return ''
  return citations
    .map(
      (c, i) =>
        `${i + 1}. ${c.title}${c.citation ? ` (${c.citation})` : ''}${c.url ? ` ${c.url}` : ''}\n${c.excerpt}`,
    )
    .join('\n\n')
}
