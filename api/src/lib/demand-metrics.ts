/**
 * Demand generation, measured: which model wrote each draft, what it cost, how
 * long it took, how often the fallback model was needed, and how the drafts
 * fared in the Demand Quality Audit. Read from AiRun (kind 'demand_draft') and
 * DemandAudit; nothing here touches letter content.
 */
import { prisma } from './prisma'

export interface DemandRunRow {
  model: string | null
  status: string
  latencyMs: number | null
  tokenUsage: { promptTokens?: number; completionTokens?: number } | null
  outputSummary: { source?: string; costUsd?: number | null; fallbackUsed?: boolean; rejected?: unknown[] } | null
}

export interface DemandAuditRow {
  status: string
  summary: string | null
}

export interface DemandGenerationMetrics {
  drafts: number
  byStatus: Record<string, number>
  byModel: Record<string, number>
  /** Share of drafts where the AI text was used (the rest fell back to the deterministic letter). */
  aiSourceRate: number | null
  fallbackRate: number | null
  /** Drafts with at least one section discarded by the guards. */
  guardRejectionRate: number | null
  tokens: { prompt: number; completion: number; meanPerDraft: number | null }
  costUsd: { total: number; meanPerDraft: number | null; unpriced: number }
  latencyMs: { p50: number | null; p90: number | null; max: number | null }
  audits: {
    completed: number
    failed: number
    /** Completed audits with at least one open critical finding (release blocked). */
    blocked: number
    findings: { critical: number; high: number; medium: number; low: number }
  }
}

const rate = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 1000) / 1000 : null)

function percentile(sorted: number[], p: number): number | null {
  if (!sorted.length) return null
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]
}

export function summarizeDemandGeneration(runs: DemandRunRow[], audits: DemandAuditRow[]): DemandGenerationMetrics {
  const called = runs.filter((r) => r.status !== 'skipped')
  const byStatus: Record<string, number> = {}
  const byModel: Record<string, number> = {}
  let prompt = 0
  let completion = 0
  let cost = 0
  let unpriced = 0
  for (const r of runs) byStatus[r.status] = (byStatus[r.status] || 0) + 1
  for (const r of called) {
    const model = r.model || 'unknown'
    byModel[model] = (byModel[model] || 0) + 1
    prompt += Number(r.tokenUsage?.promptTokens) || 0
    completion += Number(r.tokenUsage?.completionTokens) || 0
    const c = r.outputSummary?.costUsd
    if (typeof c === 'number') cost += c
    else unpriced += 1
  }
  const latencies = called.map((r) => Number(r.latencyMs)).filter((n) => Number.isFinite(n) && n >= 0).sort((a, b) => a - b)

  const findings = { critical: 0, high: 0, medium: 0, low: 0 }
  let completed = 0
  let failed = 0
  let blocked = 0
  for (const a of audits) {
    if (a.status === 'failed') failed += 1
    if (a.status !== 'complete') continue
    completed += 1
    let s: Record<string, unknown> = {}
    try {
      s = a.summary ? JSON.parse(a.summary) : {}
    } catch {
      s = {}
    }
    for (const k of ['critical', 'high', 'medium', 'low'] as const) findings[k] += Number(s[k]) || 0
    if ((Number(s.critical) || 0) > 0) blocked += 1
  }

  return {
    drafts: runs.length,
    byStatus,
    byModel,
    aiSourceRate: rate(called.filter((r) => r.outputSummary?.source === 'ai').length, called.length),
    fallbackRate: rate(called.filter((r) => r.outputSummary?.fallbackUsed).length, called.length),
    guardRejectionRate: rate(called.filter((r) => (r.outputSummary?.rejected?.length ?? 0) > 0).length, called.length),
    tokens: { prompt, completion, meanPerDraft: called.length ? Math.round((prompt + completion) / called.length) : null },
    costUsd: {
      total: Math.round(cost * 10000) / 10000,
      meanPerDraft: called.length - unpriced > 0 ? Math.round((cost / (called.length - unpriced)) * 10000) / 10000 : null,
      unpriced,
    },
    latencyMs: { p50: percentile(latencies, 50), p90: percentile(latencies, 90), max: latencies.length ? latencies[latencies.length - 1] : null },
    audits: { completed, failed, blocked, findings },
  }
}

export async function loadDemandGenerationMetrics(since: Date): Promise<DemandGenerationMetrics> {
  const [runs, audits] = await Promise.all([
    (prisma as any).aiRun.findMany({
      where: { kind: 'demand_draft', createdAt: { gte: since } },
      select: { model: true, status: true, latencyMs: true, tokenUsage: true, outputSummary: true },
    }),
    prisma.demandAudit.findMany({ where: { startedAt: { gte: since } }, select: { status: true, summary: true } }),
  ])
  return summarizeDemandGeneration(runs as DemandRunRow[], audits as DemandAuditRow[])
}
