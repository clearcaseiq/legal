import { describe, expect, it, vi } from 'vitest'

vi.mock('./prisma', () => ({ prisma: {} }))

import { summarizeDemandGeneration } from './demand-metrics'

describe('summarizeDemandGeneration', () => {
  it('reports model mix, tokens, cost, latency, fallback and audit outcomes', () => {
    const m = summarizeDemandGeneration(
      [
        { model: 'gpt-4o', status: 'ok', latencyMs: 9000, tokenUsage: { promptTokens: 3000, completionTokens: 800 }, outputSummary: { source: 'ai', costUsd: 0.0155, fallbackUsed: false, rejected: [] } },
        { model: 'gpt-4o-mini', status: 'ok', latencyMs: 15000, tokenUsage: { promptTokens: 3000, completionTokens: 700 }, outputSummary: { source: 'ai', costUsd: 0.00087, fallbackUsed: true, rejected: [{}] } },
        { model: 'gpt-4o-mini', status: 'error', latencyMs: 60000, tokenUsage: { promptTokens: 0, completionTokens: 0 }, outputSummary: { source: 'deterministic', costUsd: 0, fallbackUsed: true } },
        { model: null, status: 'skipped', latencyMs: 1, tokenUsage: null, outputSummary: { source: 'deterministic' } },
      ],
      [
        { status: 'complete', summary: JSON.stringify({ critical: 1, high: 2, medium: 0, low: 1 }) },
        { status: 'complete', summary: JSON.stringify({ critical: 0, high: 1 }) },
        { status: 'failed', summary: null },
      ],
    )
    expect(m.drafts).toBe(4)
    expect(m.byStatus).toEqual({ ok: 2, error: 1, skipped: 1 })
    expect(m.byModel).toEqual({ 'gpt-4o': 1, 'gpt-4o-mini': 2 })
    expect(m.fallbackRate).toBeCloseTo(0.667, 3)
    expect(m.aiSourceRate).toBeCloseTo(0.667, 3)
    expect(m.guardRejectionRate).toBeCloseTo(0.333, 3)
    expect(m.tokens).toEqual({ prompt: 6000, completion: 1500, meanPerDraft: 2500 })
    expect(m.costUsd.total).toBeCloseTo(0.0164, 4)
    expect(m.latencyMs).toEqual({ p50: 15000, p90: 60000, max: 60000 })
    expect(m.audits).toEqual({ completed: 2, failed: 1, blocked: 1, findings: { critical: 1, high: 3, medium: 0, low: 1 } })
  })

  it('handles an empty window', () => {
    const m = summarizeDemandGeneration([], [])
    expect(m.fallbackRate).toBeNull()
    expect(m.costUsd.meanPerDraft).toBeNull()
    expect(m.latencyMs.p50).toBeNull()
  })
})
