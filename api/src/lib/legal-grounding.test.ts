import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../env', () => ({
  ENV: {
    ML_RETRIEVAL_ENABLED: true,
    ML_RETRIEVAL_TOP_K: 4,
    ML_SERVICE_URL: 'http://ml.test',
    ML_REQUEST_TIMEOUT_MS: 1000,
  },
}))

vi.mock('./ml-service', () => ({
  searchGroundedLegalContext: vi.fn(),
}))

import { searchGroundedLegalContext } from './ml-service'
import {
  appendCitationsToWhy,
  normalizeJurisdictionCode,
  searchSolCitations,
} from './legal-grounding'

describe('legal-grounding', () => {
  beforeEach(() => {
    vi.mocked(searchGroundedLegalContext).mockReset()
  })

  it('normalizes state names to codes', () => {
    expect(normalizeJurisdictionCode('California')).toBe('CA')
    expect(normalizeJurisdictionCode('ca')).toBe('CA')
    expect(normalizeJurisdictionCode('TX')).toBe('TX')
  })

  it('targets CCP 340.5 for California medical malpractice claims', async () => {
    vi.mocked(searchGroundedLegalContext).mockResolvedValue({ backend: 'pgvector', matches: [] })
    await searchSolCitations({ state: 'CA', claimType: 'medical_malpractice', topK: 3 })
    expect(searchGroundedLegalContext).toHaveBeenCalledWith(
      expect.objectContaining({
        query: expect.stringMatching(/340\.5/),
      }),
    )
  })

  it('requests PI-only SOL citations and maps matches', async () => {
    vi.mocked(searchGroundedLegalContext).mockResolvedValue({
      backend: 'pgvector',
      matches: [
        {
          external_id: 'leginfo:CCP:335.1:0:abc',
          source: 'leginfo_ca',
          title: 'Two-year personal injury SOL',
          citation: 'Cal. Code Civ. Proc. § 335.1',
          excerpt: 'Within two years: An action for injury…',
          score: 0.91,
          metadata: {
            canonical_url: 'https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=CCP&sectionNum=335.1',
            doc_type: 'legislation',
            pi_relevant: true,
          },
        },
      ],
    })

    const cites = await searchSolCitations({ state: 'California', claimType: 'auto_accident', topK: 3 })
    expect(searchGroundedLegalContext).toHaveBeenCalledWith(
      expect.objectContaining({
        filters: expect.objectContaining({ jurisdiction: 'CA', pi_only: true }),
      }),
    )
    expect(cites.length).toBeGreaterThanOrEqual(1)
    expect(cites[0].citation).toContain('335.1')
    expect(cites[0].url).toContain('sectionNum=335.1')
  })

  it('keeps curated SOL authority ahead of near-neighbor ML hits', async () => {
    vi.mocked(searchGroundedLegalContext).mockResolvedValue({
      backend: 'pgvector',
      matches: [
        {
          external_id: 'leginfo:CCP:337.1:0:xyz',
          source: 'leginfo_ca',
          title: 'Code of Civil Procedure § 337.1',
          citation: 'Cal. Code Civ. Proc. § 337.1',
          excerpt: 'Within four years…',
          score: 0.95,
          metadata: { doc_type: 'legislation', pi_relevant: true },
        },
      ],
    })
    const cites = await searchSolCitations({ state: 'CA', claimType: 'auto', topK: 3 })
    expect(cites[0].citation).toContain('335.1')
    expect(cites.some((c) => c.citation.includes('337.1'))).toBe(true)
  })

  it('appends authority lines without inventing law', () => {
    const why = appendCitationsToWhy('The statute of limitations leaves 45 days.', [
      {
        citation: 'Cal. Code Civ. Proc. § 335.1',
        title: 'SOL',
        excerpt: 'Within two years…',
        url: 'https://example.test/335.1',
        source: 'leginfo_ca',
        score: 0.9,
        externalId: 'x',
      },
    ])
    expect(why).toContain('Authority:')
    expect(why).toContain('335.1')
  })

  it('falls back to curated CA SOL authority when ML returns nothing', async () => {
    vi.mocked(searchGroundedLegalContext).mockResolvedValue({ backend: 'empty', matches: [] })
    const cites = await searchSolCitations({ state: 'CA', claimType: 'auto_accident' })
    expect(cites.some((c) => c.citation.includes('335.1'))).toBe(true)
    expect(cites[0].url).toContain('leginfo.legislature.ca.gov')
  })

  it('falls back to curated NY / TX / FL SOL authority', async () => {
    vi.mocked(searchGroundedLegalContext).mockResolvedValue({ backend: 'empty', matches: [] })
    const ny = await searchSolCitations({ state: 'NY', claimType: 'personal_injury' })
    expect(ny.some((c) => c.citation.includes('214'))).toBe(true)
    const tx = await searchSolCitations({ state: 'TX', claimType: 'auto' })
    expect(tx.some((c) => c.citation.includes('16.003'))).toBe(true)
    const fl = await searchSolCitations({ state: 'FL', claimType: 'auto' })
    expect(fl.some((c) => c.citation.includes('95.11'))).toBe(true)
  })
})
