import crypto from 'crypto'
import type { Prisma } from '@prisma/client'
import { prisma } from './prisma'
import { backtest, calibrate, type BacktestMetrics, type OutcomeSample } from './valuation-calibration'
import {
  getValuationCalibration,
  setValuationCalibration,
  type ValuationCalibration,
} from './valuation-config'
import { stableJson } from './prediction-lineage'

export const CORRECTION_PURPOSE = 'valuation_calibration_v1'
export const HOLDOUT_PERCENT = 20

type Bands = { p25?: number; median?: number; p75?: number; settlement?: Bands }

function json(value: unknown): any {
  if (!value) return null
  if (typeof value === 'object') return value
  try {
    return JSON.parse(String(value))
  } catch {
    return null
  }
}

function inputJson(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(stableJson(value)) as Prisma.InputJsonValue
}

function finite(value: unknown): number | null {
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

export function discrepancySeverity(args: {
  predictedMedian?: number | null
  correctedMedian?: number | null
  predictedLiability?: number | null
  correctedLiability?: number | null
  evidenceChanges?: number
  acceptanceChanged?: boolean
}): 'low' | 'medium' | 'high' | 'critical' {
  const valuationRatio =
    args.predictedMedian && args.correctedMedian != null
      ? Math.abs(args.correctedMedian - args.predictedMedian) / args.predictedMedian
      : 0
  const liabilityDelta =
    args.predictedLiability != null && args.correctedLiability != null
      ? Math.abs(args.correctedLiability - args.predictedLiability)
      : 0
  let score = 0
  if (valuationRatio >= 0.75) score += 3
  else if (valuationRatio >= 0.35) score += 2
  else if (valuationRatio >= 0.15) score += 1
  if (liabilityDelta >= 40) score += 3
  else if (liabilityDelta >= 20) score += 2
  else if (liabilityDelta >= 10) score += 1
  if ((args.evidenceChanges ?? 0) >= 3) score += 2
  else if ((args.evidenceChanges ?? 0) > 0) score += 1
  if (args.acceptanceChanged) score += 2
  return score >= 6 ? 'critical' : score >= 4 ? 'high' : score >= 2 ? 'medium' : 'low'
}

export function deterministicHoldout(key: string, percent = HOLDOUT_PERCENT): boolean {
  const bucket = crypto.createHash('sha256').update(key).digest().readUInt32BE(0) % 100
  return bucket < Math.max(0, Math.min(100, percent))
}

export function buildPurposeLimitedCorrectionSnapshot(discrepancy: any): Record<string, unknown> {
  const input = json(discrepancy.prediction?.inputSnapshot) || {}
  const corrected = discrepancy.valuationDelta?.corrected || {}
  return {
    schemaVersion: 1,
    purpose: CORRECTION_PURPOSE,
    prediction: {
      modelVersion: discrepancy.prediction?.modelVersion ?? null,
      inputHash: discrepancy.prediction?.inputHash ?? null,
      heuristicFeatures: input.heuristicFeatures ?? null,
      underwritingInput: input.underwritingInput ?? null,
      modelConfiguration: input.modelConfiguration ?? null,
      bands: discrepancy.valuationDelta?.predicted ?? null,
      liabilityScore: discrepancy.liabilityDelta?.predicted ?? null,
      accepted: discrepancy.acceptanceDelta?.predicted ?? null,
    },
    correction: {
      settlementLow: corrected.low ?? null,
      settlementExpected: corrected.expected ?? null,
      settlementHigh: corrected.high ?? null,
      liabilityScore: discrepancy.liabilityDelta?.corrected ?? null,
      evidenceAdditions: discrepancy.evidenceDelta?.additions ?? [],
      evidenceRemovals: discrepancy.evidenceDelta?.removals ?? [],
      accepted: discrepancy.acceptanceDelta?.corrected ?? null,
    },
  }
}

export async function materializePredictionDiscrepancy(reviewId: string) {
  const review = await prisma.attorneyCaseReview.findUnique({
    where: { id: reviewId },
    include: { prediction: true },
  })
  if (!review?.prediction) throw new Error('Review has no immutable prediction')
  const bandsRaw = (json(review.prediction.bands) || {}) as Bands
  const bands = bandsRaw.settlement || bandsRaw
  const predicted = {
    low: finite(bands.p25),
    expected: finite(bands.median),
    high: finite(bands.p75),
  }
  const corrected = {
    low: finite(review.settlementLow),
    expected: finite(review.settlementExpected),
    high: finite(review.settlementHigh),
  }
  const recommendations = json(review.evidenceRecommendations) || {}
  const additions = Array.isArray(recommendations.additions) ? recommendations.additions : []
  const removals = Array.isArray(recommendations.removals) ? recommendations.removals : []
  const explain = json(review.prediction.explain) || {}
  const predictedLiability = finite(explain.liabilityScore ?? explain.liability)
  const predictedAccept = ['high', 'strong', 'likely', 'very likely'].includes(
    String(review.prediction.viability || '').toLowerCase(),
  )
  const severity = discrepancySeverity({
    predictedMedian: predicted.expected,
    correctedMedian: corrected.expected,
    predictedLiability,
    correctedLiability: finite(review.liabilityScore),
    evidenceChanges: additions.length + removals.length,
    acceptanceChanged: predictedAccept !== review.acceptCase,
  })
  const data = {
    predictionId: review.prediction.id,
    assessmentId: review.caseId,
    valuationDelta: {
      disagrees: review.valuationDisagrees,
      predicted,
      corrected,
    },
    liabilityDelta: {
      disagrees: review.liabilityDisagrees,
      predicted: predictedLiability,
      corrected: finite(review.liabilityScore),
    },
    evidenceDelta: { disagrees: review.evidenceDisagrees, additions, removals },
    acceptanceDelta: { predicted: predictedAccept, corrected: review.acceptCase },
    severity,
    reviewUpdatedAt: review.updatedAt,
    materializedAt: new Date(),
  }
  return prisma.predictionDiscrepancy.upsert({
    where: { reviewId },
    create: { reviewId, ...data },
    update: data,
  })
}

export async function approveCorrectionExample(args: {
  discrepancyId: string
  approvedById: string
  weight: number
}) {
  const discrepancy = await prisma.predictionDiscrepancy.findUnique({
    where: { id: args.discrepancyId },
    include: { prediction: true },
  })
  if (!discrepancy) throw new Error('Discrepancy not found')
  if (discrepancy.status === 'dismissed') throw new Error('Dismissed discrepancies cannot be approved')
  const snapshot = buildPurposeLimitedCorrectionSnapshot(discrepancy)
  const snapshotHash = crypto.createHash('sha256').update(stableJson(snapshot)).digest('hex')
  const holdout = deterministicHoldout(discrepancy.id)
  return prisma.$transaction(async (tx) => {
    const example = await tx.approvedCorrectionExample.upsert({
      where: { discrepancyId: discrepancy.id },
      create: {
        discrepancyId: discrepancy.id,
        snapshot: inputJson(snapshot),
        snapshotHash,
        weight: Math.max(0.1, Math.min(10, args.weight)),
        holdout,
        approvedById: args.approvedById,
      },
      update: {
        snapshot: inputJson(snapshot),
        snapshotHash,
        weight: Math.max(0.1, Math.min(10, args.weight)),
        holdout,
        approvedById: args.approvedById,
        approvedAt: new Date(),
      },
    })
    await tx.predictionDiscrepancy.update({
      where: { id: discrepancy.id },
      data: { status: 'approved', decidedAt: new Date(), decidedById: args.approvedById, dismissalReason: null },
    })
    return example
  })
}

type DatasetEntry = { key: string; holdout: boolean; weight: number; sample: OutcomeSample }

export function partitionCalibrationDataset<T extends { holdout: boolean }>(rows: T[]) {
  return {
    training: rows.filter((row) => !row.holdout),
    holdout: rows.filter((row) => row.holdout),
  }
}

async function calibrationDataset(): Promise<DatasetEntry[]> {
  const [outcomes, examples] = await Promise.all([
    prisma.caseOutcome.findMany({
      where: {
        verificationStatus: 'verified',
        outcomeType: { in: ['settlement', 'verdict'] },
        grossAmount: { gt: 0 },
      },
      select: {
        id: true,
        outcomeType: true,
        grossAmount: true,
        featuresSnapshot: true,
        underwritingSnapshot: true,
      },
    }),
    prisma.approvedCorrectionExample.findMany({
      where: { purpose: CORRECTION_PURPOSE },
      orderBy: { id: 'asc' },
    }),
  ])
  const rows: DatasetEntry[] = []
  for (const outcome of outcomes) {
    const features = json(outcome.featuresSnapshot)
    const underwriting = json(outcome.underwritingSnapshot)
    if (!features && !underwriting) continue
    rows.push({
      key: `outcome:${outcome.id}`,
      holdout: deterministicHoldout(`outcome:${outcome.id}`),
      weight: 1,
      sample: {
        features,
        underwriting,
        actualAmount: Number(outcome.grossAmount),
        outcomeType: outcome.outcomeType as OutcomeSample['outcomeType'],
      },
    })
  }
  for (const example of examples) {
    const snapshot = example.snapshot as any
    const actualAmount = finite(snapshot?.correction?.settlementExpected)
    if (!actualAmount || (!snapshot?.prediction?.heuristicFeatures && !snapshot?.prediction?.underwritingInput)) continue
    rows.push({
      key: `correction:${example.id}`,
      holdout: example.holdout,
      weight: example.weight,
      sample: {
        features: snapshot.prediction.heuristicFeatures,
        underwriting: snapshot.prediction.underwritingInput,
        actualAmount,
        outcomeType: 'settlement',
      },
    })
  }
  return rows.sort((a, b) => a.key.localeCompare(b.key))
}

function weightedSamples(rows: DatasetEntry[]): OutcomeSample[] {
  return rows.flatMap((row) =>
    Array.from({ length: Math.max(1, Math.min(10, Math.round(row.weight))) }, () => row.sample),
  )
}

export async function createCalibrationRun(createdById?: string | null) {
  const dataset = await calibrationDataset()
  const { training, holdout } = partitionCalibrationDataset(dataset)
  if (training.length < 2) throw new Error('At least two non-holdout verified samples are required')
  if (holdout.length < 1) throw new Error('At least one deterministic holdout sample is required')
  const datasetHash = crypto
    .createHash('sha256')
    .update(stableJson(dataset.map(({ key, holdout: held, weight }) => ({ key, holdout: held, weight }))))
    .digest('hex')
  const version = `governed-${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${datasetHash.slice(0, 8)}`
  const baseline = getValuationCalibration()
  const result = calibrate(weightedSamples(training), { version })
  const holdoutSamples = weightedSamples(holdout)
  return prisma.calibrationRun.create({
    data: {
      datasetHash,
      datasetSize: dataset.length,
      trainingSize: training.length,
      holdoutSize: holdout.length,
      candidateVersion: version,
      candidateCalibration: inputJson(result.recommended),
      baselineCalibration: inputJson(baseline),
      beforeMetrics: inputJson(result.before),
      afterMetrics: inputJson(result.after),
      holdoutBeforeMetrics: inputJson(backtest(holdoutSamples, baseline)),
      holdoutAfterMetrics: inputJson(backtest(holdoutSamples, result.recommended)),
      createdById: createdById || null,
    },
  })
}

export function holdoutRegressionReason(before: BacktestMetrics, after: BacktestMetrics): string | null {
  if (after.n !== before.n || before.n < 1) return 'Holdout evaluation is incomplete'
  if (after.medianAbsPctError > before.medianAbsPctError + 1e-12) {
    return 'Candidate increases holdout median absolute percentage error'
  }
  const beforeCoverageError = Math.abs(before.bandCoverage - 0.5)
  const afterCoverageError = Math.abs(after.bandCoverage - 0.5)
  if (afterCoverageError > beforeCoverageError + 0.05) {
    return 'Candidate materially worsens holdout band coverage'
  }
  return null
}

export async function deployCalibrationRun(id: string, approvedById: string) {
  const run = await prisma.calibrationRun.findUnique({ where: { id } })
  if (!run) throw new Error('Calibration run not found')
  if (run.status !== 'pending_approval') throw new Error('Only pending runs can be deployed')
  const reason = holdoutRegressionReason(
    run.holdoutBeforeMetrics as unknown as BacktestMetrics,
    run.holdoutAfterMetrics as unknown as BacktestMetrics,
  )
  if (reason) {
    await prisma.calibrationRun.update({
      where: { id },
      data: { status: 'rejected', rejectedAt: new Date(), rejectionReason: reason },
    })
    throw new Error(reason)
  }
  const calibration = run.candidateCalibration as unknown as ValuationCalibration
  const deployed = await prisma.$transaction(async (tx) => {
    await tx.calibrationRun.updateMany({
      where: { activeKey: 'active' },
      data: { activeKey: null },
    })
    return tx.calibrationRun.update({
      where: { id },
      data: {
        activeKey: 'active',
        status: 'deployed',
        approvedById,
        approvedAt: new Date(),
        deployedAt: new Date(),
      },
    })
  })
  setValuationCalibration(calibration)
  return deployed
}

export async function rollbackCalibrationRun(id: string, rolledBackById: string, reason: string) {
  const run = await prisma.calibrationRun.findUnique({ where: { id } })
  if (!run || run.status !== 'deployed') throw new Error('Only a deployed run can be rolled back')
  const rolledBack = await prisma.$transaction(async (tx) => {
    const current = await tx.calibrationRun.findUnique({ where: { id } })
    if (!current || current.status !== 'deployed' || current.activeKey !== 'active') {
      throw new Error('Only the active deployed run can be rolled back')
    }
    return tx.calibrationRun.update({
      where: { id },
      data: {
        activeKey: 'active',
        status: 'rolled_back',
        rolledBackAt: new Date(),
        rolledBackById,
        rollbackReason: reason,
      },
    })
  })
  setValuationCalibration(run.baselineCalibration as unknown as ValuationCalibration)
  return rolledBack
}

/** Restore the last explicit deploy/rollback decision after a process restart. */
export async function hydratePersistedCalibration(): Promise<string | null> {
  const run = await prisma.calibrationRun.findFirst({
    where: { activeKey: 'active', status: { in: ['deployed', 'rolled_back'] } },
  })
  if (!run) return null
  const calibration =
    run.status === 'deployed' ? run.candidateCalibration : run.baselineCalibration
  setValuationCalibration(calibration as unknown as ValuationCalibration)
  return run.status === 'deployed' ? run.candidateVersion : null
}
