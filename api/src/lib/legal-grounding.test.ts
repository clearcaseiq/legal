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

import { searchGroundedLegalContext, type GroundedContextMatch } from './ml-service'
import {
  appendCitationsToWhy,
  normalizeJurisdictionCode,
  searchPiLegalContext,
  searchSolCitations,
} from './legal-grounding'

function ccpMatch(section: string, extra: Partial<GroundedContextMatch> = {}): GroundedContextMatch {
  const citation = `Cal. Code Civ. Proc. § ${section}`
  return {
    external_id: `leginfo:CCP:${section}:0:fixture`,
    source: 'leginfo_ca',
    title: citation,
    citation,
    excerpt: citation,
    score: 0.9,
    metadata: { pi_relevant: true, claim_types: ['personal_injury'] },
    ...extra,
  }
}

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
        ccpMatch('12', {
          metadata: {
            canonical_url: 'https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=CCP&sectionNum=12.',
            doc_type: 'legislation',
            pi_relevant: true,
          },
        }),
      ],
    })

    const cites = await searchSolCitations({ state: 'California', claimType: 'auto_accident', topK: 3 })
    expect(searchGroundedLegalContext).toHaveBeenCalledWith(
      expect.objectContaining({
        filters: expect.objectContaining({ jurisdiction: 'CA', pi_only: true }),
      }),
    )
    expect(cites[0].citation).toContain('335.1')
    expect(cites.find((c) => c.externalId === 'leginfo:CCP:12:0:fixture')?.url).toContain('sectionNum=12.')
  })

  it('keeps curated SOL authority and does not add near-neighbor ML hits', async () => {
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
    expect(cites.some((c) => c.citation.includes('337.1'))).toBe(false)
  })

  it.each(['auto', 'premises', 'slip_and_fall', 'wrongful_death', 'dog_bite', 'product', 'workers_comp'])(
    'does not supplement CA %s with medical malpractice-only statutes',
    async (claimType) => {
      vi.mocked(searchGroundedLegalContext).mockResolvedValue({
        backend: 'pgvector',
        matches: [
          ccpMatch('340.5'),
          ccpMatch('364'),
          ccpMatch('340.5', { external_id: 'legacy:340.5', metadata: {} }),
          ccpMatch('364', {
            external_id: 'legacy:364',
            citation: null,
            metadata: { law_code: 'CCP', section_num: '364' },
          }),
          ccpMatch('12.1'),
          ccpMatch('12', { external_id: 'leginfo:CIV:12:0:fixture' }),
          ccpMatch('871.24'),
          ccpMatch('12'), // Computation of time; lower-ranked, eligible support.
        ],
      })

      const cites = await searchSolCitations({ state: 'CA', claimType, topK: 4 })
      expect(cites[0].externalId).toBe('local:Cal. Code Civ. Proc. § 335.1')
      expect(cites.filter((c) => !c.externalId.startsWith('local:')).map((c) => c.externalId))
        .toEqual(['leginfo:CCP:12:0:fixture'])
      expect(searchGroundedLegalContext).toHaveBeenCalledTimes(1)
      expect(searchGroundedLegalContext).toHaveBeenCalledWith(
        expect.objectContaining({ topK: 8 }),
      )
    },
  )

  it('asks for CCP 364 by name when malpractice neighbors omit the notice statute', async () => {
    vi.mocked(searchGroundedLegalContext)
      .mockResolvedValueOnce({
        backend: 'pgvector',
        matches: [ccpMatch('340.5'), ccpMatch('3333.2')],
      })
      .mockResolvedValueOnce({
        backend: 'pgvector',
        matches: [ccpMatch('364'), ccpMatch('340.5')],
      })

    const cites = await searchSolCitations({ state: 'CA', claimType: 'medmal' })
    expect(cites.map((c) => c.externalId)).toContain('leginfo:CCP:364:0:fixture')
    expect(cites.map((c) => c.externalId)).not.toContain('leginfo:CCP:340.5:0:fixture')
    expect(searchGroundedLegalContext).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ query: expect.stringMatching(/364/) }),
    )
  })

  it('keeps medical malpractice support for the calculator medmal claim type', async () => {
    vi.mocked(searchGroundedLegalContext).mockResolvedValue({
      backend: 'pgvector',
      matches: [ccpMatch('340.5'), ccpMatch('364'), ccpMatch('12')],
    })

    const cites = await searchSolCitations({ state: 'CA', claimType: 'medmal' })
    expect(cites.find((c) => c.citation.endsWith('340.5'))?.externalId).toBe(
      'local:Cal. Code Civ. Proc. § 340.5',
    )
    expect(cites.map((c) => c.externalId)).toContain('leginfo:CCP:364:0:fixture')
    expect(cites.map((c) => c.externalId)).not.toContain('leginfo:CCP:12:0:fixture')
  })

  it('returns only curated auto citations when all retrieved hits are inapplicable', async () => {
    const malpracticeSeed = ccpMatch('3333.2', {
      external_id: 'leginfo:CIV:3333.2:0:fixture',
      metadata: { is_pi_seed: true, claim_types: ['medical_malpractice'] },
    })
    vi.mocked(searchGroundedLegalContext).mockResolvedValue({
      backend: 'pgvector',
      matches: [ccpMatch('340.5'), ccpMatch('364'), malpracticeSeed],
    })

    const cites = await searchSolCitations({ state: 'CA', claimType: 'auto' })
    expect(cites.map((c) => c.externalId)).toEqual([
      'local:Cal. Code Civ. Proc. § 335.1',
      'local:Cal. Gov. Code § 911.2',
    ])
    const generalSearch = await searchPiLegalContext({ state: 'CA', query: 'personal injury context' })
    expect(generalSearch.map((c) => c.externalId)).toContain('leginfo:CCP:364:0:fixture')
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

  it.each([
    ['NY', 'personal_injury', 'N.Y. CVP Law § 214-J'],
    ['TX', 'auto', 'Tex. Civ. Prac. & Rem. Code § 140A.105'],
    ['FL', 'auto', 'Fla. Stat. § 213.053'],
  ])('returns only curated %s SOL authority without querying retrieval', async (state, claimType, unrelated) => {
    vi.mocked(searchGroundedLegalContext).mockResolvedValue({
      backend: 'pgvector',
      matches: [
        {
          external_id: `fixture:${unrelated}`,
          source: 'docketx_statutes',
          title: unrelated,
          citation: unrelated,
          excerpt: unrelated,
          score: 0.85,
          metadata: { doc_type: 'legislation', pi_relevant: true },
        },
      ],
    })

    const cites = await searchSolCitations({ state, claimType, topK: 4 })
    expect(cites.length).toBeGreaterThan(0)
    expect(cites.every((c) => c.externalId.startsWith('local:'))).toBe(true)
    expect(searchGroundedLegalContext).not.toHaveBeenCalled()
  })

  it('returns no SOL citations for a state without curated authority', async () => {
    vi.mocked(searchGroundedLegalContext).mockResolvedValue({
      backend: 'pgvector',
      matches: [ccpMatch('12', { external_id: 'fixture:oh', citation: 'Ohio Rev. Code § 2305.10' })],
    })
    expect(await searchSolCitations({ state: 'OH', claimType: 'auto' })).toEqual([])
    expect(searchGroundedLegalContext).not.toHaveBeenCalled()
  })
})
