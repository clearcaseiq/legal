import { beforeEach, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({
  attorneyCaseReview: { findUnique: vi.fn() },
  predictionDiscrepancy: { upsert: vi.fn() },
  calibrationRun: {
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    updateMany: vi.fn(),
    update: vi.fn(),
  },
  $transaction: vi.fn(),
}))

vi.mock('./prisma', () => ({ prisma: db }))
const calibrationConfig = vi.hoisted(() => ({ set: vi.fn() }))
vi.mock('./valuation-config', () => ({
  getValuationCalibration: () => ({ version: 'baseline' }),
  setValuationCalibration: calibrationConfig.set,
}))

import {
  buildPurposeLimitedCorrectionSnapshot,
  deterministicHoldout,
  discrepancySeverity,
  holdoutRegressionReason,
  hydratePersistedCalibration,
  materializePredictionDiscrepancy,
  partitionCalibrationDataset,
  deployCalibrationRun,
} from './correction-learning'

describe('governed correction learning', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    db.$transaction.mockImplementation((fn: any) => fn(db))
  })

  it('grades combined material deltas deterministically', () => {
    expect(discrepancySeverity({ predictedMedian: 100, correctedMedian: 105 })).toBe('low')
    expect(discrepancySeverity({ predictedMedian: 100, correctedMedian: 150 })).toBe('medium')
    expect(
      discrepancySeverity({
        predictedMedian: 100,
        correctedMedian: 200,
        predictedLiability: 80,
        correctedLiability: 20,
        evidenceChanges: 4,
        acceptanceChanged: true,
      }),
    ).toBe('critical')
  })

  it('materializes by review id so retries update instead of duplicating', async () => {
    db.attorneyCaseReview.findUnique.mockResolvedValue({
      id: 'review-1',
      caseId: 'case-1',
      acceptCase: true,
      valuationDisagrees: true,
      settlementLow: 80,
      settlementExpected: 120,
      settlementHigh: 180,
      liabilityDisagrees: false,
      liabilityScore: null,
      evidenceDisagrees: false,
      evidenceRecommendations: '{"additions":[],"removals":[]}',
      updatedAt: new Date('2026-12-01T00:00:00Z'),
      prediction: {
        id: 'prediction-1',
        bands: '{"p25":75,"median":100,"p75":150}',
        explain: '{}',
        viability: 'high',
      },
    })
    db.predictionDiscrepancy.upsert.mockResolvedValue({ id: 'delta-1' })

    await materializePredictionDiscrepancy('review-1')
    await materializePredictionDiscrepancy('review-1')

    expect(db.predictionDiscrepancy.upsert).toHaveBeenCalledTimes(2)
    expect(db.predictionDiscrepancy.upsert.mock.calls[0][0].where).toEqual({ reviewId: 'review-1' })
    expect(db.predictionDiscrepancy.upsert.mock.calls[1][0].where).toEqual({ reviewId: 'review-1' })
  })

  it('builds a purpose-limited snapshot without identity or free text', () => {
    const snapshot = buildPurposeLimitedCorrectionSnapshot({
      assessmentId: 'case-secret',
      decidedById: 'admin-secret',
      prediction: {
        modelVersion: 'v1',
        inputHash: 'hash',
        inputSnapshot: JSON.stringify({
          heuristicFeatures: { severity: 2 },
          underwritingInput: { claimType: 'auto' },
          modelConfiguration: { calibrationVersion: 'cal-1' },
        }),
      },
      valuationDelta: { predicted: { expected: 100 }, corrected: { expected: 120 } },
      liabilityDelta: { predicted: 70, corrected: 80 },
      evidenceDelta: { additions: ['police report'], removals: [] },
      acceptanceDelta: { predicted: false, corrected: true },
      review: { liabilityNotes: 'protected narrative' },
    })
    const serialized = JSON.stringify(snapshot)
    expect(serialized).not.toContain('case-secret')
    expect(serialized).not.toContain('admin-secret')
    expect(serialized).not.toContain('protected narrative')
    expect(snapshot).toMatchObject({ purpose: 'valuation_calibration_v1' })
  })

  it('assigns stable holdouts and excludes them from training', () => {
    expect(deterministicHoldout('same-key')).toBe(deterministicHoldout('same-key'))
    const rows = [
      { key: 'train', holdout: false },
      { key: 'holdout', holdout: true },
    ]
    const split = partitionCalibrationDataset(rows)
    expect(split.training.map((row) => row.key)).toEqual(['train'])
    expect(split.holdout.map((row) => row.key)).toEqual(['holdout'])
  })

  it('rejects deployment when holdout error regresses', () => {
    const before = { n: 5, medianAbsPctError: 0.2, bandCoverage: 0.5 }
    const after = { n: 5, medianAbsPctError: 0.21, bandCoverage: 0.5 }
    expect(holdoutRegressionReason(before as any, after as any)).toMatch(/increases holdout/)
    expect(holdoutRegressionReason(before as any, { ...after, medianAbsPctError: 0.19 } as any)).toBeNull()
  })

  it('atomically replaces the sole durable active calibration', async () => {
    const metrics = { n: 5, medianAbsPctError: 0.2, bandCoverage: 0.5 }
    db.calibrationRun.findUnique.mockResolvedValue({
      id: 'run-2',
      status: 'pending_approval',
      candidateCalibration: { version: 'candidate' },
      holdoutBeforeMetrics: metrics,
      holdoutAfterMetrics: metrics,
    })
    db.calibrationRun.update.mockResolvedValue({ id: 'run-2', activeKey: 'active', status: 'deployed' })
    await deployCalibrationRun('run-2', 'admin-1')
    expect(db.calibrationRun.updateMany).toHaveBeenCalledWith({
      where: { activeKey: 'active' },
      data: { activeKey: null },
    })
    expect(db.calibrationRun.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ activeKey: 'active', status: 'deployed' }) }),
    )
  })

  it('hydrates only the explicit active deployment decision', async () => {
    db.calibrationRun.findFirst.mockResolvedValue({
      status: 'rolled_back',
      candidateVersion: 'rolled-candidate',
      baselineCalibration: { version: 'baseline-restored' },
    })
    await expect(hydratePersistedCalibration()).resolves.toBeNull()
    expect(db.calibrationRun.findFirst).toHaveBeenCalledWith({
      where: { activeKey: 'active', status: { in: ['deployed', 'rolled_back'] } },
    })
    expect(calibrationConfig.set).toHaveBeenCalledWith({ version: 'baseline-restored' })
  })
})
