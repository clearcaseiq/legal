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
  SOL_AUTHORITY_NOT_VERIFIED_MESSAGE,
  GOVERNMENT_CLAIM_NOTICE,
  PLAINTIFF_VERIFICATION_NOTICE,
  SOL_AUTHORITY_PARTIAL_MESSAGE,
  SOL_AUTHORITY_PENDING_MESSAGE,
  SOL_DEADLINE_NOTICE,
  appendSolAuthorityToWhy,
  getSolAuthorityRows,
  normalizeJurisdictionCode,
  resolveSolAuthority,
  searchPiLegalContext,
  selectSolAuthority,
  solAuthorityInputFromFacts,
  type SolAuthorityRow,
} from './legal-grounding'

const ACCRUAL = '2025-06-01'

function cites(input: Parameters<typeof resolveSolAuthority>[0]): string[] {
  return resolveSolAuthority(input).citations.map((c) => c.citation)
}

/** Defaults to a private defendant so each case isolates one reason. */
function expectNotVerified(input: Parameters<typeof resolveSolAuthority>[0], reason: string) {
  const result = resolveSolAuthority({ defendantType: 'private', ...input })
  expect(result.status).toBe('not_verified')
  expect(result.citations).toEqual([])
  expect(result.message).toBe(SOL_AUTHORITY_NOT_VERIFIED_MESSAGE)
  expect(result.deadlineNotice).toBe(SOL_DEADLINE_NOTICE)
  expect(result.requiresAttorneyDeadlineVerification).toBe(true)
  expect(result.reasons).toEqual([reason])
  return result
}

function fixtureRow(overrides: Partial<SolAuthorityRow>): SolAuthorityRow {
  return {
    id: 'fixture',
    jurisdiction: 'CA',
    role: 'limitations',
    claimTypes: ['auto'],
    defendantTypes: ['private'],
    citation: 'Fixture § 1',
    title: 'Fixture',
    excerpt: 'Fixture excerpt',
    officialSourceUrl: 'https://leginfo.legislature.ca.gov/fixture',
    source: 'leginfo_ca',
    effectiveFrom: null,
    effectiveTo: null,
    effectiveDateBasis: 'accrual',
    effectiveDateNote: '',
    applicabilityConditions: ['fixture'],
    exceptions: [],
    sourceVerification: { lastVerified: '2026-12-21', method: 'fixture' },
    attorneyReview: { status: 'pending', reviewedBy: null, reviewedAt: null, notes: null },
    ...overrides,
  }
}

beforeEach(() => {
  vi.mocked(searchGroundedLegalContext).mockReset()
})

describe('normalizeJurisdictionCode', () => {
  it('normalizes U.S. state names and codes', () => {
    expect(normalizeJurisdictionCode('California')).toBe('CA')
    expect(normalizeJurisdictionCode('ca')).toBe('CA')
    expect(normalizeJurisdictionCode(' new  york ')).toBe('NY')
    expect(normalizeJurisdictionCode('District of Columbia')).toBe('DC')
  })

  it.each([
    ['Missouri', 'MO'],
    ['Connecticut', 'CT'],
    ['Kentucky', 'KY'],
    ['Nebraska', 'NE'],
  ])('maps %s to %s rather than its first two letters', (name, code) => {
    expect(normalizeJurisdictionCode(name)).toBe(code)
  })

  it.each(['Ontario', 'ZZ', 'Cal', 'Puerto Rico', '', '   ', null, undefined])(
    'returns null for %p instead of guessing a state',
    (value) => {
      expect(normalizeJurisdictionCode(value)).toBeNull()
    },
  )
})

describe('curated SOL authority file', () => {
  const rows = getSolAuthorityRows()
  const officialHosts = [
    'leginfo.legislature.ca.gov',
    'www.nysenate.gov',
    'statutes.capitol.texas.gov',
    'www.leg.state.fl.us',
    'www.flsenate.gov',
  ]

  it('loads rows with unique ids', () => {
    expect(rows.length).toBeGreaterThan(0)
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length)
  })

  it('covers only CA, NY, TX and FL', () => {
    expect([...new Set(rows.map((r) => r.jurisdiction))].sort()).toEqual(['CA', 'FL', 'NY', 'TX'])
  })

  it.each(getSolAuthorityRows().map((r) => [r.id, r] as const))('%s carries complete metadata', (_id, row) => {
    expect(row.claimTypes.length).toBeGreaterThan(0)
    expect(row.claimTypes).not.toContain('*')
    expect(row.defendantTypes.length).toBeGreaterThan(0)
    expect(row.citation).toBeTruthy()
    expect(row.excerpt).toBeTruthy()
    expect(officialHosts).toContain(new URL(row.officialSourceUrl).host)
    expect(row.effectiveDateBasis).toBe('accrual')
    expect(row.effectiveDateNote).toBeTruthy()
    if (row.effectiveFrom && row.effectiveTo) expect(row.effectiveFrom <= row.effectiveTo).toBe(true)
    expect(row.sourceVerification.lastVerified).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(row.sourceVerification.method).toMatch(/not legal review/i)
    expect(row.applicabilityConditions.length).toBeGreaterThan(0)
    expect(Array.isArray(row.exceptions)).toBe(true)
  })

  it.each(getSolAuthorityRows().map((r) => [r.id, r] as const))(
    '%s is not marked attorney-approved without a named reviewer and date',
    (_id, row) => {
      if (row.attorneyReview.status === 'approved') {
        expect(row.attorneyReview.reviewedBy).toBeTruthy()
        expect(row.attorneyReview.reviewedAt).toMatch(/^\d{4}-\d{2}-\d{2}/)
      } else {
        expect(row.attorneyReview.reviewedBy).toBeNull()
      }
    },
  )

  it('never cites NY CPLR 214(5) exceptions as 214-d', () => {
    for (const row of rows.filter((r) => r.citation.includes('214(5)'))) {
      expect(row.excerpt).not.toContain('214-d')
    }
  })
})

describe('ordinary negligence', () => {
  it.each([
    ['CA', 'Cal. Code Civ. Proc. § 335.1'],
    ['NY', 'N.Y. C.P.L.R. § 214(5)'],
    ['TX', 'Tex. Civ. Prac. & Rem. Code § 16.003'],
    ['FL', 'Fla. Stat. § 95.11(5)(a)'],
  ])('%s auto cites only %s, marked attorney review pending', (state, citation) => {
    const result = resolveSolAuthority({ state, claimType: 'auto', accrualDate: ACCRUAL, defendantType: 'private' })
    expect(result.status).toBe('source_checked')
    expect(result.citations.map((c) => c.citation)).toEqual([citation])
    expect(result.attorneyReviewStatus).toBe('pending')
    expect(result.citations[0].attorneyReviewStatus).toBe('pending')
    expect(result.requiresAttorneyDeadlineVerification).toBe(true)
    expect(result.reasons).toEqual(['attorney_review_pending'])
    expect(result.message).toBe(SOL_AUTHORITY_PENDING_MESSAGE)
  })

  it('does not attach the CA government claim statute to a private negligence claim', () => {
    expect(cites({ state: 'CA', claimType: 'auto', accrualDate: ACCRUAL })).not.toContain('Cal. Gov. Code § 911.2')
    expect(cites({ state: 'CA', claimType: 'slip_and_fall', accrualDate: ACCRUAL, defendantType: 'private' }))
      .not.toContain('Cal. Gov. Code § 911.2')
  })
})

describe('medical malpractice', () => {
  it.each([
    ['CA', ['Cal. Code Civ. Proc. § 340.5', 'Cal. Code Civ. Proc. § 364']],
    ['NY', ['N.Y. C.P.L.R. § 214-a']],
    ['TX', ['Tex. Civ. Prac. & Rem. Code § 74.251', 'Tex. Civ. Prac. & Rem. Code § 74.051']],
    ['FL', ['Fla. Stat. § 95.11(5)(c)']],
  ])('%s cites the malpractice provisions only', (state, expected) => {
    for (const claimType of ['medical_malpractice', 'medmal']) {
      expect(cites({ state, claimType, accrualDate: ACCRUAL })).toEqual(expected)
    }
  })

  it('does not fall back to the general personal injury statute', () => {
    for (const state of ['CA', 'NY', 'TX', 'FL']) {
      const result = cites({ state, claimType: 'medmal', accrualDate: ACCRUAL })
      expect(result).not.toContain('Cal. Code Civ. Proc. § 335.1')
      expect(result).not.toContain('N.Y. C.P.L.R. § 214(5)')
      expect(result).not.toContain('Tex. Civ. Prac. & Rem. Code § 16.003')
      expect(result).not.toContain('Fla. Stat. § 95.11(5)(a)')
    }
  })
})

describe('government versus private defendants', () => {
  it('cites only the CA claim presentation statute for a government defendant and flags the case', () => {
    const result = resolveSolAuthority({
      state: 'CA',
      claimType: 'auto',
      accrualDate: ACCRUAL,
      defendantType: 'government',
    })
    expect(result.status).toBe('source_checked')
    expect(result.citations.map((c) => c.citation)).toEqual(['Cal. Gov. Code § 911.2'])
    expect(result.citations[0].role).toBe('claim_presentation')
    expect(result.requiresAttorneyDeadlineVerification).toBe(true)
    expect(result.reasons).toEqual(['government_defendant', 'attorney_review_pending'])
    expect(result.message).toBe(SOL_AUTHORITY_PARTIAL_MESSAGE)
  })

  it.each(['NY', 'TX', 'FL'])('%s government defendant has no verified authority', (state) => {
    expectNotVerified({ state, claimType: 'auto', accrualDate: ACCRUAL, defendantType: 'government' }, 'government_defendant')
  })

  it('never substitutes the CA government statute in another state', () => {
    for (const state of ['NY', 'TX', 'FL']) {
      expect(cites({ state, claimType: 'auto', accrualDate: ACCRUAL, defendantType: 'government' })).toEqual([])
    }
  })
})

describe('wrongful death', () => {
  it.each([
    ['CA', 'Cal. Code Civ. Proc. § 335.1'],
    ['TX', 'Tex. Civ. Prac. & Rem. Code § 16.003'],
    ['FL', 'Fla. Stat. § 95.11(5)(e)'],
  ])('%s cites %s with a date-of-death accrual condition', (state, citation) => {
    const result = resolveSolAuthority({ state, claimType: 'wrongful_death', accrualDate: ACCRUAL })
    expect(result.citations.map((c) => c.citation)).toEqual([citation])
    expect(result.citations[0].applicabilityConditions.join(' ')).toMatch(/death/i)
  })

  it('has no verified NY wrongful death authority', () => {
    expectNotVerified({ state: 'NY', claimType: 'wrongful_death', accrualDate: ACCRUAL }, 'unsupported_claim_type')
  })
})

describe('unknown jurisdictions and claim types', () => {
  it.each(['Missouri', 'MO', 'OH', 'Connecticut'])('%s has no authority and is never mapped to CA', (state) => {
    const result = expectNotVerified({ state, claimType: 'auto', accrualDate: ACCRUAL }, 'unsupported_jurisdiction')
    expect(result.jurisdiction).not.toBe('CA')
  })

  it.each(['Ontario', 'ZZ', '', null, undefined])('%p is unsupported rather than defaulted', (state) => {
    const result = expectNotVerified({ state, claimType: 'auto', accrualDate: ACCRUAL }, 'unsupported_jurisdiction')
    expect(result.jurisdiction).toBeNull()
  })

  it.each([
    'product',
    'workers',
    'workers_comp',
    'toxic_exposure',
    'workplace_injury',
    'nursing_home_abuse',
    'other_pi',
    'high_severity_surgery',
    'defamation',
  ])('CA %s does not inherit general personal injury authority', (claimType) => {
    expectNotVerified({ state: 'CA', claimType, accrualDate: ACCRUAL }, 'unsupported_claim_type')
  })

  it.each(['', null, undefined])('a missing claim type (%p) is unsupported', (claimType) => {
    expectNotVerified({ state: 'CA', claimType, accrualDate: ACCRUAL }, 'unsupported_claim_type')
  })

  it('FL dog bite and NY intentional tort are not treated as general negligence', () => {
    expectNotVerified({ state: 'FL', claimType: 'dog_bite', accrualDate: ACCRUAL }, 'unsupported_claim_type')
    expectNotVerified({ state: 'NY', claimType: 'intentional_tort', accrualDate: ACCRUAL }, 'unsupported_claim_type')
  })
})

describe('historical statutory amendments', () => {
  it('FL negligence accruing on or before 2023-03-24 cites the four-year 2022 provision', () => {
    const result = resolveSolAuthority({ state: 'FL', claimType: 'auto', accrualDate: '2023-03-24' })
    expect(result.citations.map((c) => c.citation)).toEqual(['Fla. Stat. § 95.11(3)(a) (2022)'])
    expect(result.citations[0].excerpt).toContain('WITHIN FOUR YEARS')
    expect(result.citations[0].effectiveTo).toBe('2023-03-24')
  })

  it('FL negligence accruing after 2023-03-24 cites the two-year provision', () => {
    const result = resolveSolAuthority({ state: 'FL', claimType: 'auto', accrualDate: '2023-03-25' })
    expect(result.citations.map((c) => c.citation)).toEqual(['Fla. Stat. § 95.11(5)(a)'])
    expect(result.citations[0].excerpt).toContain('WITHIN TWO YEARS')
  })

  it('FL medical malpractice and wrongful death cite the designation in force at accrual', () => {
    expect(cites({ state: 'FL', claimType: 'medmal', accrualDate: '2022-06-01' })).toEqual(['Fla. Stat. § 95.11(4)(b) (2022)'])
    expect(cites({ state: 'FL', claimType: 'wrongful_death', accrualDate: '2022-06-01' })).toEqual([
      'Fla. Stat. § 95.11(4)(d) (2022)',
    ])
  })

  it('requires an accrual date when FL authority changed over time', () => {
    for (const claimType of ['auto', 'medmal', 'wrongful_death']) {
      expectNotVerified({ state: 'FL', claimType }, 'accrual_date_required')
      expectNotVerified({ state: 'FL', claimType, accrualDate: 'not a date' }, 'accrual_date_invalid')
    }
  })

  it('NY CPLR 214(5) excerpt follows the revision in force', () => {
    const before = resolveSolAuthority({ state: 'NY', claimType: 'auto', accrualDate: '2020-01-01' }).citations[0]
    const after = resolveSolAuthority({ state: 'NY', claimType: 'auto', accrualDate: '2023-01-01' }).citations[0]
    expect(before.excerpt).toContain('214-b, 214-c and 215')
    expect(before.excerpt).not.toContain('214-i')
    expect(after.excerpt).toContain('214-b, 214-c, 214-i and 215')
  })

  it('returns no authority for accruals before a curated provision took effect', () => {
    expectNotVerified({ state: 'CA', claimType: 'auto', accrualDate: '2002-06-01' }, 'no_authority_for_accrual_date')
    expectNotVerified({ state: 'NY', claimType: 'medmal', accrualDate: '2017-06-01' }, 'no_authority_for_accrual_date')
    expectNotVerified({ state: 'TX', claimType: 'medmal', accrualDate: '2003-08-31' }, 'no_authority_for_accrual_date')
  })

  it('accepts Date objects and ISO timestamps as accrual dates', () => {
    expect(cites({ state: 'FL', claimType: 'auto', accrualDate: new Date('2023-03-25T12:00:00Z') })).toEqual([
      'Fla. Stat. § 95.11(5)(a)',
    ])
    expect(cites({ state: 'FL', claimType: 'auto', accrualDate: '2023-03-24T23:00:00.000Z' })).toEqual([
      'Fla. Stat. § 95.11(3)(a) (2022)',
    ])
  })
})

describe('irrelevant retrieval results', () => {
  it('never consults retrieval for SOL citations', () => {
    vi.mocked(searchGroundedLegalContext).mockResolvedValue({
      backend: 'pgvector',
      matches: [
        {
          external_id: 'docketx_statutes_fl:213.053',
          source: 'docketx_statutes_fl',
          title: 'Fla. Stat. § 213.053',
          citation: 'Fla. Stat. § 213.053',
          excerpt: 'Confidentiality and information sharing (tax).',
          score: 0.99,
          metadata: { doc_type: 'legislation', pi_relevant: true },
        },
      ],
    })
    for (const state of ['CA', 'NY', 'TX', 'FL']) {
      const result = resolveSolAuthority({ state, claimType: 'auto', accrualDate: ACCRUAL })
      expect(result.citations.every((c) => c.externalId.startsWith('local:'))).toBe(true)
      expect(result.citations.map((c) => c.citation)).not.toContain('Fla. Stat. § 213.053')
    }
    expect(searchGroundedLegalContext).not.toHaveBeenCalled()
  })

  it('keeps general PI retrieval available for non-SOL grounding', async () => {
    vi.mocked(searchGroundedLegalContext).mockResolvedValue({
      backend: 'pgvector',
      matches: [
        {
          external_id: 'leginfo:CCP:364:0:fixture',
          source: 'leginfo_ca',
          title: 'Cal. Code Civ. Proc. § 364',
          citation: 'Cal. Code Civ. Proc. § 364',
          excerpt: 'Cal. Code Civ. Proc. § 364',
          score: 0.9,
          metadata: { pi_relevant: true },
        },
      ],
    })
    const general = await searchPiLegalContext({ state: 'CA', query: 'personal injury context' })
    expect(general.map((c) => c.externalId)).toContain('leginfo:CCP:364:0:fixture')
  })
})

describe('conflicting statutory authority', () => {
  it('returns no citations when two limitations provisions apply to the same accrual', () => {
    const rows = [
      fixtureRow({ id: 'a', citation: 'Fixture § 1' }),
      fixtureRow({ id: 'b', citation: 'Fixture § 2', effectiveFrom: '2020-01-01' }),
    ]
    const result = selectSolAuthority(rows, { state: 'CA', claimType: 'auto', accrualDate: ACCRUAL, defendantType: 'private' })
    expect(result.status).toBe('not_verified')
    expect(result.citations).toEqual([])
    expect(result.reasons).toEqual(['conflicting_authority'])
    expect(result.requiresAttorneyDeadlineVerification).toBe(true)
  })

  it('ignores authority an attorney rejected', () => {
    const rows = [
      fixtureRow({ id: 'a', citation: 'Fixture § 1' }),
      fixtureRow({
        id: 'b',
        citation: 'Fixture § 2',
        attorneyReview: { status: 'rejected', reviewedBy: 'Reviewer', reviewedAt: '2026-12-01', notes: null },
      }),
    ]
    const result = selectSolAuthority(rows, { state: 'CA', claimType: 'auto', accrualDate: ACCRUAL })
    expect(result.citations.map((c) => c.citation)).toEqual(['Fixture § 1'])
  })

  it('reports attorney approval only when every returned citation is approved', () => {
    const approved = { status: 'approved' as const, reviewedBy: 'Reviewer', reviewedAt: '2026-12-01', notes: null }
    const rows = [
      fixtureRow({ id: 'a', attorneyReview: approved }),
      fixtureRow({ id: 'b', role: 'pre_suit_notice', citation: 'Fixture § 9' }),
    ]
    expect(selectSolAuthority(rows, { state: 'CA', claimType: 'auto', accrualDate: ACCRUAL }).attorneyReviewStatus)
      .toBe('pending')
    expect(selectSolAuthority([rows[0]], { state: 'CA', claimType: 'auto', accrualDate: ACCRUAL }).attorneyReviewStatus)
      .toBe('approved')
  })
})

describe('appendSolAuthorityToWhy', () => {
  const why = 'The statute of limitations leaves 45 days.'

  it('labels cited authority as pending attorney review', () => {
    const text = appendSolAuthorityToWhy(why, resolveSolAuthority({ state: 'CA', claimType: 'auto', accrualDate: ACCRUAL }))
    expect(text).toContain('Authority (attorney review pending): Cal. Code Civ. Proc. § 335.1')
    expect(text).not.toContain(SOL_DEADLINE_NOTICE)
  })

  it('leaves the verification notice to the shared contract so it is not shown twice', () => {
    const result = resolveSolAuthority({ state: 'MO', claimType: 'auto', accrualDate: ACCRUAL })
    expect(appendSolAuthorityToWhy(why, result)).toBe(why)
    expect(result.verification.required).toBe(true)
  })
})

describe('attorney review', () => {
  const approved = { status: 'approved' as const, reviewedBy: 'Reviewer', reviewedAt: '2026-12-01', notes: null }
  const input = { state: 'CA', claimType: 'auto', accrualDate: ACCRUAL, defendantType: 'private' as const }

  it('distinguishes source-checked from attorney-approved authority', () => {
    const pending = selectSolAuthority([fixtureRow({})], input)
    expect(pending.status).toBe('source_checked')
    expect(pending.reasons).toEqual(['attorney_review_pending'])
    expect(pending.requiresAttorneyDeadlineVerification).toBe(true)

    const reviewed = selectSolAuthority([fixtureRow({ attorneyReview: approved })], input)
    expect(reviewed.status).toBe('attorney_approved')
    expect(reviewed.reasons).toEqual([])
    expect(reviewed.verification).toEqual({ required: false, plaintiffNotice: null, reasons: [] })
  })

  it('gives plaintiffs the plain notice and attorneys the specific reason', () => {
    const { verification } = selectSolAuthority([fixtureRow({})], input)
    expect(verification.plaintiffNotice).toBe(PLAINTIFF_VERIFICATION_NOTICE)
    expect(verification.reasons).toEqual([
      { code: 'attorney_review_pending', text: expect.stringContaining('no attorney has approved it') },
    ])
  })
})

describe('unknown defendant type', () => {
  it.each([undefined, null, 'unknown' as const])('%p is reported as unknown, never private', (defendantType) => {
    const result = resolveSolAuthority({ state: 'CA', claimType: 'auto', accrualDate: ACCRUAL, defendantType })
    expect(result.defendantType).toBe('unknown')
    expect(result.reasons).toContain('defendant_type_unknown')
    expect(result.governmentClaimNotice).toBe(GOVERNMENT_CLAIM_NOTICE)
    expect(result.possibleGovernmentAuthority.map((c) => c.citation)).toEqual(['Cal. Gov. Code § 911.2'])
    expect(result.citations.map((c) => c.citation)).not.toContain('Cal. Gov. Code § 911.2')
  })

  it('does not raise the government notice for a confirmed private defendant', () => {
    const result = resolveSolAuthority({ state: 'CA', claimType: 'auto', accrualDate: ACCRUAL, defendantType: 'private' })
    expect(result.governmentClaimNotice).toBeNull()
    expect(result.possibleGovernmentAuthority).toEqual([])
  })

  it('reads an absent or false public-entity flag as unknown', () => {
    expect(solAuthorityInputFromFacts({ facts: {} }).defendantType).toBe('unknown')
    expect(solAuthorityInputFromFacts({ facts: { incident: { publicEntity: false } } }).defendantType).toBe('unknown')
    expect(solAuthorityInputFromFacts({ facts: { incident: { publicEntity: true } } }).defendantType).toBe('government')
  })
})

describe('accrual, incident and discovery dates', () => {
  const FL = { state: 'FL', claimType: 'auto', defendantType: 'private' as const }

  it('marks an incident date as a provisional accrual date', () => {
    const result = resolveSolAuthority({ ...FL, incidentDate: ACCRUAL })
    expect(result.accrualDateBasis).toBe('incident_provisional')
    expect(result.reasons).toContain('accrual_date_provisional')
    expect(result.citations.map((c) => c.citation)).toEqual(['Fla. Stat. § 95.11(5)(a)'])
  })

  it('prefers a supplied accrual date and does not call it provisional', () => {
    const result = resolveSolAuthority({ ...FL, incidentDate: '2023-01-01', accrualDate: ACCRUAL })
    expect(result.accrualDateBasis).toBe('accrual')
    expect(result.reasons).not.toContain('accrual_date_provisional')
    expect(result.citations.map((c) => c.citation)).toEqual(['Fla. Stat. § 95.11(5)(a)'])
  })

  it('does not fall back to the incident date when the supplied accrual date is unusable', () => {
    expectNotVerified({ ...FL, incidentDate: ACCRUAL, accrualDate: '2023-02-30' }, 'accrual_date_invalid')
  })

  it('flags a later discovery date, and cites nothing when it crosses an amendment', () => {
    const same = resolveSolAuthority({ ...FL, incidentDate: '2024-01-01', discoveryDate: '2024-06-01' })
    expect(same.reasons).toContain('discovery_date_differs')
    expect(same.citations).toHaveLength(1)

    const crossing = resolveSolAuthority({ ...FL, incidentDate: '2023-01-01', discoveryDate: '2024-01-01' })
    expect(crossing.citations).toEqual([])
    expect(crossing.reasons).toEqual(['accrual_date_ambiguous', 'accrual_date_provisional', 'discovery_date_differs'])
  })

  it('cites nothing for a month-only incident date in the month the statute changed', () => {
    const result = resolveSolAuthority({ ...FL, incidentDate: '2023-03-15', incidentDateApproximate: true })
    expect(result.citations).toEqual([])
    expect(result.reasons[0]).toBe('accrual_date_ambiguous')
    expect(resolveSolAuthority({ ...FL, incidentDate: '2023-02-15', incidentDateApproximate: true }).citations)
      .toHaveLength(1)
  })

  it.each([
    ['2023-02-30', 'accrual_date_invalid'],
    ['2023-13-01', 'accrual_date_invalid'],
    ['2999-01-01', 'accrual_date_invalid'],
    ['03/04/2023', 'accrual_date_ambiguous'],
    ['2023-03', 'accrual_date_ambiguous'],
    ['2023', 'accrual_date_ambiguous'],
    ['', 'accrual_date_required'],
    [null, 'accrual_date_required'],
  ])('never selects a statute from %p', (accrualDate, reason) => {
    for (const state of ['CA', 'NY', 'TX', 'FL']) {
      expectNotVerified({ state, claimType: 'auto', accrualDate }, reason)
    }
  })
})
