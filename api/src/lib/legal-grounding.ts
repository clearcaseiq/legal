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
import { searchGroundedLegalContext, type GroundedContextMatch } from './ml-service'

export type SolAuthorityRole = 'limitations' | 'claim_presentation' | 'pre_suit_notice'
export type SolDefendantType = 'private' | 'government'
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
  | 'no_authority_for_accrual_date'
  | 'conflicting_authority'

export type SolAuthorityResult = {
  jurisdiction: string | null
  claimType: string | null
  /** source_checked: every citation matches its official text. It does not mean attorney-reviewed. */
  status: 'source_checked' | 'not_verified'
  citations: SolCitation[]
  /** Least-reviewed status across the returned citations; null when there are none. */
  attorneyReviewStatus: AttorneyReviewStatus | null
  requiresAttorneyDeadlineVerification: boolean
  reasons: SolAuthorityGap[]
  message: string | null
  deadlineNotice: string
}

export const SOL_AUTHORITY_NOT_VERIFIED_MESSAGE =
  'Legal authority not yet verified for this jurisdiction and claim type.'
export const SOL_AUTHORITY_PARTIAL_MESSAGE =
  'Verified authority covers only part of this claim. Other deadlines may apply.'
export const SOL_DEADLINE_NOTICE =
  'A filing deadline may still apply. An attorney must verify the deadline for this case.'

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

function toIsoDay(value: string | Date | null | undefined): string | null | 'invalid' {
  if (value == null || value === '') return null
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)) return value.slice(0, 10)
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? 'invalid' : date.toISOString().slice(0, 10)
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
  /** Accrual date, or the incident date as a proxy. Selects the statute version in force. */
  accrualDate?: string | Date | null
  /** Unknown (null) is treated as non-government: government-only authority is not returned. */
  defendantType?: SolDefendantType | null
}

/** Pure selection over the given rows; resolveSolAuthority supplies the curated file. */
export function selectSolAuthority(
  rows: readonly SolAuthorityRow[],
  input: SolAuthorityInput,
): SolAuthorityResult {
  const jurisdiction = normalizeJurisdictionCode(input.state)
  const claimType = normalizeClaimTypeKey(input.claimType)
  const government = input.defendantType === 'government'
  const notVerified = (reasons: SolAuthorityGap[]): SolAuthorityResult => ({
    jurisdiction,
    claimType,
    status: 'not_verified',
    citations: [],
    attorneyReviewStatus: null,
    requiresAttorneyDeadlineVerification: true,
    reasons,
    message: SOL_AUTHORITY_NOT_VERIFIED_MESSAGE,
    deadlineNotice: SOL_DEADLINE_NOTICE,
  })

  if (!jurisdiction) return notVerified(['unsupported_jurisdiction'])
  const inJurisdiction = rows.filter(
    (row) => row.jurisdiction === jurisdiction && row.attorneyReview.status !== 'rejected',
  )
  if (!inJurisdiction.length) return notVerified(['unsupported_jurisdiction'])
  if (!claimType) return notVerified(['unsupported_claim_type'])

  const eligible = inJurisdiction.filter(
    (row) =>
      row.claimTypes.includes(claimType) &&
      (government ? row.defendantTypes.includes('government') : row.defendantTypes.includes('private')),
  )
  if (!eligible.length) {
    return notVerified(government ? ['government_defendant'] : ['unsupported_claim_type'])
  }

  const accrual = toIsoDay(input.accrualDate)
  let applicable: SolAuthorityRow[]
  if (accrual === 'invalid' || accrual === null) {
    // Without an accrual date, a role with more than one version cannot be resolved.
    const roles = eligible.map((row) => row.role)
    if (new Set(roles).size !== roles.length) return notVerified(['accrual_date_required'])
    applicable = eligible
  } else {
    applicable = eligible.filter((row) => inEffectiveWindow(row, accrual))
    if (!applicable.length) return notVerified(['no_authority_for_accrual_date'])
  }

  const byRole = new Map<SolAuthorityRole, Set<string>>()
  for (const row of applicable) {
    const cites = byRole.get(row.role) ?? new Set<string>()
    cites.add(row.citation)
    byRole.set(row.role, cites)
  }
  if ([...byRole.values()].some((cites) => cites.size > 1)) return notVerified(['conflicting_authority'])

  const hasLimitations = byRole.has('limitations')
  if (!hasLimitations && !government) return notVerified(['no_authority_for_accrual_date'])

  const citations = [...applicable]
    .sort((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role])
    .map(toSolCitation)
  const attorneyReviewStatus = citations.reduce<AttorneyReviewStatus>(
    (least, c) => (REVIEW_ORDER[c.attorneyReviewStatus] < REVIEW_ORDER[least] ? c.attorneyReviewStatus : least),
    'approved',
  )
  // Government claims always need attorney confirmation: suit deadlines after a
  // claim decision are not in the curated authority.
  const reasons: SolAuthorityGap[] = government ? ['government_defendant'] : []
  return {
    jurisdiction,
    claimType,
    status: 'source_checked',
    citations,
    attorneyReviewStatus,
    requiresAttorneyDeadlineVerification: reasons.length > 0,
    reasons,
    message: reasons.length ? SOL_AUTHORITY_PARTIAL_MESSAGE : null,
    deadlineNotice: SOL_DEADLINE_NOTICE,
  }
}

export function resolveSolAuthority(input: SolAuthorityInput): SolAuthorityResult {
  return selectSolAuthority(loadSolAuthority(), input)
}

/** Response shape for clients: everything except the citations themselves. */
export function solAuthoritySummary(result: SolAuthorityResult) {
  return {
    status: result.status,
    attorneyReviewStatus: result.attorneyReviewStatus,
    requiresAttorneyDeadlineVerification: result.requiresAttorneyDeadlineVerification,
    reasons: result.reasons,
    message: result.message,
    deadlineNotice: result.deadlineNotice,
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

/** Append SOL authority (or its absence) to coach "why" copy. Deterministic; no invented law. */
export function appendSolAuthorityToWhy(why: string, result: SolAuthorityResult): string {
  const parts = [why]
  if (result.citations.length) {
    const lines = result.citations
      .slice(0, 3)
      .map((c) => (c.url ? `${c.citation} — ${c.url}` : c.citation))
    const review = result.attorneyReviewStatus === 'approved' ? '' : ' (attorney review pending)'
    parts.push(`Authority${review}: ${lines.join('; ')}.`)
  }
  if (result.requiresAttorneyDeadlineVerification) {
    if (result.message) parts.push(result.message)
    parts.push(result.deadlineNotice)
  }
  return parts.join(' ')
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
