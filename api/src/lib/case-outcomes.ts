/**
 * Case outcome recording + export for valuation calibration.
 *
 * `recordCaseOutcome` captures the real-world resolution of a case along with a snapshot
 * of the feature vector and the latest predicted median, so the prediction being graded
 * can be replayed exactly. `exportOutcomeSamples` turns stored outcomes into the labeled
 * dataset consumed by `valuation-calibration.ts` / the `calibrate-valuation` CLI.
 */

import { prisma } from './prisma'
import { computeFeatures } from './prediction'
import { logger } from './logger'
import type { OutcomeSample } from './valuation-calibration'
import type { UnderwritingInput } from './underwriting-engine'

function parseFacts(facts: unknown): Record<string, any> {
  if (!facts) return {}
  if (typeof facts === 'object') return facts as Record<string, any>
  try {
    return JSON.parse(String(facts))
  } catch {
    return {}
  }
}

/** Reduce an assessment row to exactly what the underwriting engine reads. */
export function buildUnderwritingSnapshot(assessment: any): UnderwritingInput {
  return {
    id: assessment.id,
    claimType: assessment.claimType,
    venueState: assessment.venueState ?? null,
    venueCounty: assessment.venueCounty ?? null,
    facts: parseFacts(assessment.facts),
    evidenceFiles: (assessment.evidenceFiles ?? []).map((file: any) => ({
      category: file.category ?? null,
      originalName: file.originalName ?? null,
      aiClassification: file.aiClassification ?? null,
      aiSummary: file.aiSummary ?? null,
    })),
    insuranceDetails: (assessment.insuranceDetails ?? []).map((detail: any) => ({
      insuredParty: detail.insuredParty ?? null,
      coverageType: detail.coverageType ?? null,
      policyLimit: detail.policyLimit ?? null,
      coverageConfirmed: detail.coverageConfirmed ?? null,
    })),
  }
}

export type OutcomeType = 'settlement' | 'verdict' | 'dismissed' | 'withdrawn'

export interface RecordOutcomeInput {
  assessmentId: string
  outcomeType: OutcomeType
  grossAmount?: number | null
  netToClient?: number | null
  resolvedAt?: Date | string | null
  source?: 'manual' | 'attorney_reported' | 'docket_import' | 'cms_import'
  sourceReference?: string | null
  verificationProvenance?: Record<string, unknown> | null
  evidenceMetadata?: unknown
  notes?: string | null
}

/**
 * Record a case's resolution, snapshotting the current feature vector and latest
 * predicted settlement median for later backtesting.
 */
export async function recordCaseOutcome(input: RecordOutcomeInput) {
  const assessment = await prisma.assessment.findUnique({
    where: { id: input.assessmentId },
    include: {
      predictions: { orderBy: { createdAt: 'desc' }, take: 1 },
      evidenceFiles: true,
      insuranceDetails: { where: { archivedAt: null } },
    },
  })
  if (!assessment) throw new Error(`Assessment not found: ${input.assessmentId}`)

  let featuresSnapshot: string | null = null
  try {
    featuresSnapshot = JSON.stringify(computeFeatures(assessment))
  } catch (err) {
    logger.warn('Failed to snapshot features for case outcome', {
      assessmentId: input.assessmentId,
      error: err instanceof Error ? err.message : String(err),
    })
  }

  // Captured now rather than rebuilt at export time, because facts keep moving
  // after a case resolves and grading the engine against a file that already
  // contains the settlement would leak the answer into the inputs.
  let underwritingSnapshot: string | null = null
  try {
    underwritingSnapshot = JSON.stringify(buildUnderwritingSnapshot(assessment))
  } catch (err) {
    logger.warn('Failed to snapshot underwriting inputs for case outcome', {
      assessmentId: input.assessmentId,
      error: err instanceof Error ? err.message : String(err),
    })
  }

  let predictedMedian: number | null = null
  const latest = assessment.predictions[0]
  if (latest) {
    try {
      predictedMedian = Number(JSON.parse(latest.bands)?.median) || null
    } catch {
      /* ignore malformed bands */
    }
  }

  const data = {
      assessmentId: input.assessmentId,
      outcomeType: input.outcomeType,
      grossAmount: input.grossAmount ?? null,
      netToClient: input.netToClient ?? null,
      resolvedAt: input.resolvedAt ? new Date(input.resolvedAt) : null,
      predictedMedian,
      featuresSnapshot,
      underwritingSnapshot,
      source: input.source ?? 'manual',
      sourceReference: input.sourceReference ?? null,
      verificationProvenance: input.verificationProvenance
        ? JSON.stringify(input.verificationProvenance)
        : null,
      evidenceMetadata:
        input.evidenceMetadata == null ? null : JSON.stringify(input.evidenceMetadata),
      notes: input.notes ?? null,
    }

  const existing = await prisma.caseOutcome.findFirst({
    where: { assessmentId: input.assessmentId },
    orderBy: { updatedAt: 'desc' },
  })
  if (!existing) return prisma.caseOutcome.create({ data })

  const materialChanged =
    existing.outcomeType !== data.outcomeType ||
    Number(existing.grossAmount ?? 0) !== Number(data.grossAmount ?? 0) ||
    Number(existing.netToClient ?? 0) !== Number(data.netToClient ?? 0) ||
    (existing.resolvedAt?.toISOString() ?? null) !== (data.resolvedAt?.toISOString() ?? null) ||
    existing.source !== data.source ||
    existing.sourceReference !== data.sourceReference ||
    existing.evidenceMetadata !== data.evidenceMetadata

  return prisma.caseOutcome.update({
    where: { id: existing.id },
    data: {
      ...data,
      ...(materialChanged
        ? {
            verificationStatus: 'pending',
            verificationNote: null,
            verifiedById: null,
            verifiedAt: null,
          }
        : {}),
    },
  })
}

/**
 * Export stored monetary outcomes as labeled calibration samples. Prefers the snapshotted
 * feature vector; falls back to recomputing features from the current assessment.
 */
export async function exportOutcomeSamples(options: { verifiedOnly?: boolean } = {}): Promise<OutcomeSample[]> {
  const rows = await prisma.caseOutcome.findMany({
    where: {
      outcomeType: { in: ['settlement', 'verdict'] },
      grossAmount: { gt: 0 },
      ...(options.verifiedOnly ? { verificationStatus: 'verified' } : {}),
    },
    include: { assessment: { include: { evidenceFiles: true, insuranceDetails: { where: { archivedAt: null } } } } },
  })

  const samples: OutcomeSample[] = []
  for (const row of rows) {
    let features: any = null
    if (row.featuresSnapshot) {
      try {
        features = JSON.parse(row.featuresSnapshot)
      } catch {
        /* fall through to recompute */
      }
    }
    if (!features && row.assessment) {
      try {
        features = computeFeatures(row.assessment)
      } catch {
        continue
      }
    }

    let underwriting: UnderwritingInput | null = null
    if (row.underwritingSnapshot) {
      try {
        underwriting = JSON.parse(row.underwritingSnapshot)
      } catch {
        /* fall through to rebuild */
      }
    }
    // Rebuilding from the live assessment is worse than a snapshot, since the
    // file has moved on since resolution, but it is better than dropping the
    // sample from a calibration run entirely.
    if (!underwriting && row.assessment) {
      try {
        underwriting = buildUnderwritingSnapshot(row.assessment)
      } catch {
        /* scored against the heuristic engine instead */
      }
    }

    if (!features && !underwriting) continue
    samples.push({
      features,
      underwriting,
      actualAmount: Number(row.grossAmount),
      outcomeType: row.outcomeType as OutcomeType,
    })
  }
  return samples
}
