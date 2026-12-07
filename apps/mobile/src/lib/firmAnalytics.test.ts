import { describe, expect, it } from 'vitest'
import { computeFirmAnalytics } from './firmAnalytics'

const NOW = Date.parse('2026-12-06T12:00:00Z')

describe('computeFirmAnalytics', () => {
  it('derives rates from lifetime totals like the web Analytics tab', () => {
    const a = computeFirmAnalytics(
      {
        dashboard: { totalLeadsReceived: 20, totalLeadsAccepted: 10 },
        funnel: { consultScheduled: 5, retained: 2 },
        analytics: { conversionRate: 10, averageFee: 9000 },
        pipelineValue: 120000,
        recentLeads: [
          { submittedAt: '2026-12-01T00:00:00Z', status: 'consulted', demandReadiness: { score: 90, blockers: [], overdueTaskCount: 2 } },
          { submittedAt: '2026-10-01T00:00:00Z', status: 'contacted', demandReadiness: { score: 50, blockers: [{ key: 'missing_documents' }, { key: 'stale_contact' }] } },
        ],
      },
      null,
      null,
      NOW,
    )
    expect(a.acceptanceRate).toBe(50)
    expect(a.consultRate).toBe(50)
    expect(a.retainRate).toBe(40)
    expect(a.pulse).toEqual({ avgReadiness: 70, demandReady: 1, docBlocked: 1, overdueTasks: 2, staleContact: 1 })
    expect(a.pipeline).toMatchObject({ openCaseFees: 120000, inNegotiation: 1, projectedRetained: 1 })
    expect(a.projection).toMatchObject({ newMatches: 1, confidence: 'High' })
    expect(a.labels.acceptance).toBe('Strong')
  })

  it('reads the keyed firm-level objects the server returns', () => {
    const a = computeFirmAnalytics({}, {
      caseLevel: [
        { outcome: 50000, cost: 5000, durationDays: 200, settlementEfficiency: 80 },
        { outcome: null, cost: 1000, durationDays: 100 },
      ],
      firmLevel: {
        profitabilityByCaseType: { auto: { profit: 40000 } },
        attorneyPerformance: { a1: { name: 'Pat Lee', total: 4, retained: 1 }, a2: { name: 'Sam', total: 0, retained: 0 } },
        roiByInsurer: { Geico: { roi: 2.5 } },
      },
    })
    expect(a.caseLevel).toEqual({ netOutcome: 44000, avgDurationDays: 150, settlementEfficiency: 40 })
    expect(a.profitByCaseType).toEqual([{ key: 'auto', value: 40000 }])
    expect(a.attorneyPerformance).toEqual([
      { key: 'a1', name: 'Pat Lee', retainedPct: 25 },
      { key: 'a2', name: 'Sam', retainedPct: null },
    ])
    expect(a.roiByInsurer).toEqual([{ key: 'Geico', value: 2.5 }])
    expect(a.roiByVenue).toEqual([])
  })

  it('handles an empty payload', () => {
    const a = computeFirmAnalytics(null, null)
    expect(a.funnel).toEqual({ received: 0, accepted: 0, consulted: 0, retained: 0 })
    expect(a.projection.confidence).toBe('No data yet')
    expect(a.labels.overall).toBe('Not scored yet')
    expect(a.decisions).toBeNull()
  })
})
