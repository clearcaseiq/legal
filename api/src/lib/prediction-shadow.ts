import { prisma } from './prisma'

const LEAKAGE_KEYS = new Set([
  'grossamount',
  'nettoclient',
  'outcometype',
  'resolvedat',
  'settlementamount',
  'verdictamount',
  'disbursedat',
])

export const SHADOW_PROMOTION_MIN_COMPARISONS = 30
export const SHADOW_PROMOTION_MAX_MEDIAN_GAP = 0.15

export function findLeakageFlags(features: unknown): string[] {
  const found: string[] = []
  const walk = (value: unknown, path: string) => {
    if (!value || typeof value !== 'object') return
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      const normalized = key.toLowerCase().replace(/_/g, '')
      const next = path ? `${path}.${key}` : key
      if (LEAKAGE_KEYS.has(normalized)) found.push(next)
      else walk(child, next)
    }
  }
  walk(features, '')
  return found
}

export function evaluatePromotion(input: {
  comparisonCount: number
  leakedCount: number
  medianAbsoluteGap: number | null
}) {
  const reasons: string[] = []
  if (input.comparisonCount < SHADOW_PROMOTION_MIN_COMPARISONS) {
    reasons.push(`Fewer than ${SHADOW_PROMOTION_MIN_COMPARISONS} shadow comparisons.`)
  }
  if (input.leakedCount > 0) reasons.push('A comparison included outcome fields that the model must not see.')
  if (input.medianAbsoluteGap != null && input.medianAbsoluteGap > SHADOW_PROMOTION_MAX_MEDIAN_GAP) {
    reasons.push(`Median viability gap is above ${SHADOW_PROMOTION_MAX_MEDIAN_GAP}.`)
  }
  return {
    decision: reasons.length ? ('hold' as const) : ('eligible' as const),
    reasons,
    liveModeUnchanged: true as const,
  }
}

function overallOf(value: unknown): number | null {
  if (!value || typeof value !== 'object') return null
  const overall = (value as { overall?: unknown }).overall
  const number = Number(overall)
  return Number.isFinite(number) ? number : null
}

export async function recordShadowComparison(input: {
  assessmentId: string
  predictionId?: string | null
  heuristic: { modelVersion?: string | null; viability?: unknown }
  shadow: { modelVersion?: string | null; viability?: unknown }
  features: unknown
}) {
  const leakageFlags = findLeakageFlags(input.features)
  const heuristicOverall = overallOf(input.heuristic.viability)
  const shadowOverall = overallOf(input.shadow.viability)
  const absoluteGap =
    heuristicOverall != null && shadowOverall != null
      ? Math.round(Math.abs(heuristicOverall - shadowOverall) * 10000) / 10000
      : null
  return prisma.predictionShadowComparison.create({
    data: {
      assessmentId: input.assessmentId,
      predictionId: input.predictionId || null,
      heuristicModelVersion: input.heuristic.modelVersion || 'heuristic-v1.0',
      shadowModelVersion: input.shadow.modelVersion || 'ml-shadow',
      heuristicOverall,
      shadowOverall,
      absoluteGap,
      leakageFlags: leakageFlags.length ? JSON.stringify(leakageFlags) : null,
      leaked: leakageFlags.length > 0,
    },
  })
}

export async function summarizeShadowComparisons() {
  const [comparisonCount, leakedCount, gapRows] = await Promise.all([
    prisma.predictionShadowComparison.count(),
    prisma.predictionShadowComparison.count({ where: { leaked: true } }),
    prisma.predictionShadowComparison.findMany({
      where: { absoluteGap: { not: null } },
      select: { absoluteGap: true },
      orderBy: { absoluteGap: 'asc' },
      take: 1000,
    }),
  ])
  const gaps = gapRows.map((row) => row.absoluteGap).filter((gap): gap is number => gap != null)
  const medianAbsoluteGap = gaps.length ? gaps[Math.floor(gaps.length / 2)] : null
  const gate = evaluatePromotion({ comparisonCount, leakedCount, medianAbsoluteGap })
  const latest = await prisma.predictionPromotionDecision.findFirst({ orderBy: { createdAt: 'desc' } })
  return {
    comparisonCount,
    leakedCount,
    medianAbsoluteGap,
    gate,
    latestDecision: latest,
  }
}

export async function reviewShadowPromotion(decidedById: string | null) {
  const summary = await summarizeShadowComparisons()
  const decision = await prisma.predictionPromotionDecision.create({
    data: {
      decision: summary.gate.decision,
      reason: summary.gate.reasons.join(' ') || 'Shadow comparisons cleared the promotion gate. Live mode was not changed.',
      comparisonCount: summary.comparisonCount,
      leakedCount: summary.leakedCount,
      medianAbsoluteGap: summary.medianAbsoluteGap,
      decidedById,
    },
  })
  return { ...summary, decision, liveModeUnchanged: true }
}
