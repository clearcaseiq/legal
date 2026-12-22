/**
 * Cite-backed legal retrieval for SOL + case coach.
 *
 * Queries the ML retrieval service (pgvector or JSONL fallback) for California
 * PI authority and returns attorney-facing citation cards. Fail-soft: returns []
 * when ML is off or unreachable. CA SOL also has a curated public-domain
 * fallback so cite-backed answers work before embeddings are indexed.
 */
import { readFileSync } from 'fs'
import path from 'path'
import { ENV } from '../env'
import { searchGroundedLegalContext, type GroundedContextMatch } from './ml-service'

type SolAuthorityRow = {
  states?: string[]
  claimTypes: string[]
  citation: string
  title: string
  excerpt: string
  url: string
  source: string
}

let cachedSolAuthority: SolAuthorityRow[] | null = null

function loadSolAuthority(): SolAuthorityRow[] {
  if (cachedSolAuthority) return cachedSolAuthority
  const candidates = [
    // Multi-state curated authority (preferred)
    path.resolve(__dirname, '../../data/sol-authority.json'),
    path.resolve(__dirname, '../../../data/sol-authority.json'),
    path.resolve(process.cwd(), 'data/sol-authority.json'),
    path.resolve(process.cwd(), 'api/data/sol-authority.json'),
    // Legacy CA-only file
    path.resolve(__dirname, '../../data/ca-sol-authority.json'),
    path.resolve(__dirname, '../../../data/ca-sol-authority.json'),
    path.resolve(process.cwd(), 'data/ca-sol-authority.json'),
    path.resolve(process.cwd(), 'api/data/ca-sol-authority.json'),
  ]
  for (const filePath of candidates) {
    try {
      cachedSolAuthority = JSON.parse(readFileSync(filePath, 'utf8')) as SolAuthorityRow[]
      return cachedSolAuthority
    } catch {
      /* try next */
    }
  }
  cachedSolAuthority = []
  return cachedSolAuthority
}

function localSolCitations(state?: string | null, claimType?: string | null): LegalCitation[] {
  const stateKey = String(state || 'CA').trim().toUpperCase() || 'CA'
  const key = String(claimType || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_')
  const rows = loadSolAuthority().filter((row) => {
    const states = (row.states && row.states.length ? row.states : ['CA']).map((s) => s.toUpperCase())
    if (!states.includes(stateKey) && !states.includes('*')) return false
    if (row.claimTypes.includes('*')) return true
    if (!key) return row.claimTypes.includes('personal_injury')
    return row.claimTypes.some((t) => t.toLowerCase() === key || t.toLowerCase() === 'personal_injury')
  })
  const specific = rows.filter((r) => !r.claimTypes.includes('*'))
  const wildcard = rows.filter((r) => r.claimTypes.includes('*'))
  const ordered = [...specific, ...wildcard]
  return ordered.slice(0, 4).map((row) => ({
    citation: row.citation,
    title: row.title,
    excerpt: row.excerpt,
    url: row.url,
    source: row.source,
    score: 1,
    externalId: `local:${row.citation}`,
  }))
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

const STATE_NAME_TO_CODE: Record<string, string> = {
  CALIFORNIA: 'CA',
  TEXAS: 'TX',
  'NEW YORK': 'NY',
  FLORIDA: 'FL',
  ARIZONA: 'AZ',
  NEVADA: 'NV',
  WASHINGTON: 'WA',
  OREGON: 'OR',
  COLORADO: 'CO',
  ILLINOIS: 'IL',
  PENNSYLVANIA: 'PA',
  GEORGIA: 'GA',
  'NORTH CAROLINA': 'NC',
  'NEW JERSEY': 'NJ',
  OHIO: 'OH',
  MICHIGAN: 'MI',
  VIRGINIA: 'VA',
  MASSACHUSETTS: 'MA',
  MARYLAND: 'MD',
  TENNESSEE: 'TN',
}

/** Normalize venue strings like "California" / "ca" → "CA". */
export function normalizeJurisdictionCode(state: string | null | undefined): string | null {
  const raw = String(state || '').trim()
  if (!raw) return null
  if (raw.length === 2) return raw.toUpperCase()
  const fromName = STATE_NAME_TO_CODE[raw.toUpperCase()]
  return fromName || raw.toUpperCase().slice(0, 2)
}

function formatClaimType(claimType?: string | null): string {
  return String(claimType || 'personal injury').replace(/_/g, ' ')
}

function isMedicalMalpracticeClaim(claimType?: string | null): boolean {
  const key = String(claimType || '').trim().toLowerCase().replace(/[\s-]+/g, '_')
  return /med|malpractice|healthcare|health_care/.test(key)
}

function californiaCcpSection(match: GroundedContextMatch): string | undefined {
  const citedSection = /^(?:Cal(?:ifornia)?\.?\s+)?(?:Code (?:of Civil Procedure|Civ\.?\s+Proc\.?)|CCP)\s+(?:§\s*)?(\d+(?:\.\d+)?)(?:\s*\([a-z0-9]+\))*\.?$/i
  const fromCitation = citedSection.exec(match.citation?.trim() || '')?.[1]
  if (!fromCitation) return undefined
  const fromId = /^leginfo:([^:]+):([^:]+):/i.exec(match.external_id)
  if (fromId && (fromId[1].toUpperCase() !== 'CCP' || fromId[2] !== fromCitation)) return undefined
  const meta = match.metadata
  const code = String(meta?.law_code || '').trim().toUpperCase()
  const section = String(meta?.section_num || '').trim().replace(/\.$/, '')
  if ((code && code !== 'CCP') || (section && section !== fromCitation)) return undefined
  return fromCitation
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

function retrievedCcpSection(item: LegalCitation, section: string): boolean {
  const escaped = section.replace('.', '\\.')
  if (new RegExp(`(?:§|section)\\s*${escaped}\\b`, 'i').test(item.citation)) return true
  return new RegExp(`:${escaped}(?::|$)`).test(item.externalId)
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

/** General PI grounding for analysis / coach (statutes + opinions). */
export async function searchPiLegalContext(input: {
  query: string
  state?: string | null
  claimType?: string | null
  topK?: number
  /** Prefer statutes over case law when both match (SOL answers). */
  preferStatutes?: boolean
  acceptMatch?: (match: GroundedContextMatch) => boolean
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

  let matches = input.acceptMatch ? response.matches.filter(input.acceptMatch) : response.matches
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
 * Targeted SOL authority for a venue/claim type.
 * Example query for CA auto: "California Code of Civil Procedure 335.1 personal injury statute of limitations"
 */
function solSearchQuery(jurisdiction: string, claimType?: string | null): string {
  const claim = formatClaimType(claimType)
  const key = String(claimType || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_')
  const medmal = isMedicalMalpracticeClaim(key)
  const government = /gov|public|entity|911/.test(key)
  if (jurisdiction === 'CA') {
    if (medmal) return `California CCP 340.5 medical malpractice statute of limitations ${claim} filing deadline`
    if (government) {
      return `California Government Code 911.2 claim presentation deadline personal injury ${claim}`
    }
    return `California Code of Civil Procedure statute of limitations ${claim} CCP 335.1 filing deadline`
  }
  if (jurisdiction === 'NY') {
    if (medmal) return `New York CPLR 214-a medical malpractice statute of limitations ${claim} filing deadline`
    return `New York CPLR 214(5) CVP Law § 214 personal injury statute of limitations ${claim} filing deadline`
  }
  if (jurisdiction === 'TX') {
    if (medmal) {
      return `Texas Civil Practice and Remedies Code 74.251 health care liability statute of limitations ${claim}`
    }
    return `Texas Civil Practice and Remedies Code 16.003 personal injury statute of limitations ${claim} filing deadline`
  }
  if (jurisdiction === 'FL') {
    return `Florida Statutes 95.11 negligence personal injury statute of limitations ${claim} filing deadline`
  }
  return `${jurisdiction} statute of limitations ${claim} personal injury filing deadline`
}

export async function searchSolCitations(input: {
  state?: string | null
  claimType?: string | null
  topK?: number
}): Promise<LegalCitation[]> {
  const jurisdiction = normalizeJurisdictionCode(input.state) || 'CA'
  const query = solSearchQuery(jurisdiction, input.claimType)
  const topK = input.topK || 4
  const curated = localSolCitations(jurisdiction, input.claimType)
  // Semantic similarity and generic PI tags do not establish applicability.
  // Only CA has reviewed supplemental sections; other states use curated
  // authority alone until theirs are reviewed.
  if (jurisdiction !== 'CA') return curated.slice(0, topK)
  // In CA, supplement only with verified CCP code/sections: malpractice notice
  // (§ 364) for medmal, or computation of filing time (§ 12) for other claims.
  const medmal = isMedicalMalpracticeClaim(input.claimType)
  const approvedCaSection = medmal ? '364' : '12'
  const search = (searchQuery: string) =>
    searchPiLegalContext({
      query: searchQuery,
      state: jurisdiction,
      claimType: input.claimType,
      // Keep eligible lower-ranked candidates when the leading hits are rejected.
      topK: Math.max(topK, 8),
      preferStatutes: true,
      acceptMatch: (match) => californiaCcpSection(match) === approvedCaSection,
    })
  let fromMl = await search(query)
  // A 340.5 limitations query no longer ranks the pre-suit notice statute in the
  // top neighbors once the corpus is large. Ask for § 364 by name.
  if (medmal && !fromMl.some((item) => retrievedCcpSection(item, '364'))) {
    const notice = await search(
      'California Code of Civil Procedure 364 notice of intent to commence action against a health care provider',
    )
    fromMl = dedupeCitations([...fromMl, ...notice], topK)
  }
  // Curated SOL authority leads; ML fills supporting cites without displacing known statutes
  // (e.g. CCP 335.1 / CPLR 214(5) over near-neighbor sections).
  if (!fromMl.length) return curated.slice(0, topK)
  return dedupeCitations([...curated, ...fromMl], topK)
}

/** Append citation lines to coach "why" copy (deterministic; no invented law). */
export function appendCitationsToWhy(why: string, citations: LegalCitation[]): string {
  if (!citations.length) return why
  const lines = citations
    .slice(0, 3)
    .map((c) => (c.url ? `${c.citation} — ${c.url}` : c.citation))
  return `${why} Authority: ${lines.join('; ')}.`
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
