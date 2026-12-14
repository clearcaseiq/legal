import { describe, expect, it, vi } from 'vitest'
import { COMMERCIAL_ROUTING_FEE_CENTS, FLAT_CASE_ROUTING_FEE_CENTS, getCaseRoutingFeeCents, type MatchingRulesConfig } from './matching-rules-config'
import { evaluatePromotion, findLeakageFlags } from './prediction-shadow'
import { buildCaseDeadlines } from './ca-deadlines'
import { summarizeVenues } from './venue-intelligence'
import { toAccountingCsv } from './accounting-export'
import { applyLienNegotiation } from './lien-negotiation'
import { citationAppearsInSource } from './legal-grounding'
import { getDeliveryProvider } from './delivery/providers'
import { DeliveryPolicyError } from './delivery/types'

describe('routing fee hold', () => {
  it('charges $1 when a saved config still says $750', () => {
    expect(FLAT_CASE_ROUTING_FEE_CENTS).toBe(100)
    expect(getCaseRoutingFeeCents({ caseRoutingFeeCents: COMMERCIAL_ROUTING_FEE_CENTS } as MatchingRulesConfig)).toBe(100)
    expect(getCaseRoutingFeeCents({ caseRoutingFeeCents: 2500 } as MatchingRulesConfig)).toBe(2500)
  })
})

describe('prediction shadow gate', () => {
  it('flags outcome fields as leakage and holds promotion', () => {
    expect(findLeakageFlags({ settlement: { grossAmount: 100 } })).toEqual(['settlement.grossAmount'])
    expect(evaluatePromotion({ comparisonCount: 4, leakedCount: 1, medianAbsoluteGap: 0.4 })).toMatchObject({
      decision: 'hold',
      liveModeUnchanged: true,
    })
  })

  it('allows a review to become eligible without changing live mode', () => {
    expect(evaluatePromotion({ comparisonCount: 30, leakedCount: 0, medianAbsoluteGap: 0.05 })).toEqual({
      decision: 'eligible',
      reasons: [],
      liveModeUnchanged: true,
    })
  })
})

describe('california deadlines', () => {
  it('uses the two-year personal-injury limitation and adds a government claim when marked', () => {
    const deadlines = buildCaseDeadlines({
      incidentDate: '2026-01-15',
      venueState: 'CA',
      claimType: 'auto',
      publicEntity: true,
    })
    expect(deadlines.map((row) => row.key)).toEqual(['sol', 'ca_government_claim'])
    expect(deadlines[0].dueAt.startsWith('2028-01-15')).toBe(true)
    expect(deadlines[1].dueAt.startsWith('2026-07-15')).toBe(true)
  })
})

describe('venue intelligence', () => {
  it('summarizes verified outcomes by venue and does not invent a judge', () => {
    const rows = summarizeVenues([
      { venueState: 'CA', venueCounty: 'Los Angeles', grossAmount: 10000, openedAt: new Date('2026-01-01'), resolvedAt: new Date('2026-04-01') },
      { venueState: 'CA', venueCounty: 'Los Angeles', grossAmount: 30000, openedAt: new Date('2026-01-01'), resolvedAt: new Date('2026-07-01') },
    ])
    expect(rows).toEqual([
      expect.objectContaining({ venueState: 'CA', venueCounty: 'Los Angeles', verifiedOutcomes: 2, medianGross: 30000 }),
    ])
  })
})

describe('accounting export', () => {
  it('quotes commas and keeps the amount in dollars', () => {
    const csv = toAccountingCsv([
      { date: '2026-12-01', type: 'expense', description: 'Records, rush', amount: 12.5, account: 'Case Costs', assessmentId: 'case-1' },
    ])
    expect(csv).toContain('"Records, rush"')
    expect(csv).toContain('12.50')
  })
})

describe('lien negotiation', () => {
  it('marks a payoff resolved and a reduction request as negotiating', () => {
    expect(applyLienNegotiation({ status: 'open', finalAmount: null }, { kind: 'payoff', amount: 400 })).toEqual({
      status: 'resolved',
      finalAmount: 400,
    })
    expect(applyLienNegotiation({ status: 'open', finalAmount: 900 }, { kind: 'reduction_request', amount: 400 })).toEqual({
      status: 'negotiating',
      finalAmount: 900,
    })
  })
})

describe('citation verification', () => {
  it('keeps a citation only when the source text contains it', () => {
    expect(citationAppearsInSource('Cal. Civ. Proc. Code § 335.1', 'See Cal. Civ. Proc. Code § 335.1.')).toBe(true)
    expect(citationAppearsInSource('Cal. Code Civ. Proc. § 337.1', 'Code of Civil Procedure § 337.1')).toBe(true)
    expect(citationAppearsInSource('Cal. Civ. Proc. Code § 335.1', 'A nearby statute discusses filing.')).toBe(false)
  })
})

describe('delivery vendors', () => {
  it('keeps Documo and the records partner unconfigured until a key and BAA are present', async () => {
    vi.stubEnv('DOCUMO_API_KEY', '')
    vi.stubEnv('DOCUMO_BAA_ATTESTED', '')
    vi.stubEnv('RECORDS_PARTNER_API_URL', '')
    expect(getDeliveryProvider('documo_fax')!.meta().configured).toBe(false)
    expect(getDeliveryProvider('documo_fax')!.meta().hipaaCapable).toBe(false)
    await expect(
      getDeliveryProvider('documo_fax')!.submit({
        jobId: 'job',
        idempotencyKey: 'idem-1234',
        capability: 'fax',
        containsPhi: true,
        destination: { faxNumber: '15555550123' },
        payload: { fileBase64: 'QQ==' },
      }),
    ).rejects.toBeInstanceOf(DeliveryPolicyError)
    expect(getDeliveryProvider('records_partner')!.meta().configured).toBe(false)
    vi.unstubAllEnvs()
  })
})
