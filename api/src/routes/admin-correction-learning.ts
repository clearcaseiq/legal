import { Router, type Router as ExpressRouter } from 'express'
import { z } from 'zod'
import { authMiddleware, type AuthRequest } from '../lib/auth'
import { adminMiddleware, requireAdminCapability } from '../lib/admin-access'
import { writeAdminAudit } from '../lib/admin-audit'
import { prisma } from '../lib/prisma'
import {
  approveCorrectionExample,
  createCalibrationRun,
  deployCalibrationRun,
  rollbackCalibrationRun,
} from '../lib/correction-learning'
import { logger } from '../lib/logger'

const router: ExpressRouter = Router()
const gate = [authMiddleware, adminMiddleware, requireAdminCapability('oversight')] as const

router.get('/correction-learning/discrepancies', ...gate, async (req, res) => {
  try {
    const status = typeof req.query.status === 'string' ? req.query.status : 'pending'
    const rows = await prisma.predictionDiscrepancy.findMany({
      where: status === 'all' ? {} : { status },
      select: {
        id: true,
        severity: true,
        status: true,
        valuationDelta: true,
        liabilityDelta: true,
        evidenceDelta: true,
        acceptanceDelta: true,
        materializedAt: true,
        approvedExample: { select: { id: true, weight: true, holdout: true, approvedAt: true } },
      },
      orderBy: [{ severity: 'desc' }, { createdAt: 'asc' }],
      take: 200,
    })
    res.json({ discrepancies: rows })
  } catch (error: any) {
    logger.error('Failed to list prediction discrepancies', { error: error.message })
    res.status(500).json({ error: 'Failed to load correction queue' })
  }
})

router.post('/correction-learning/discrepancies/:id/approve', ...gate, async (req: AuthRequest, res) => {
  const parsed = z.object({ weight: z.number().min(0.1).max(10).default(1) }).safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Weight must be between 0.1 and 10' })
  try {
    const example = await approveCorrectionExample({
      discrepancyId: req.params.id,
      approvedById: req.user!.id,
      weight: parsed.data.weight,
    })
    await writeAdminAudit(req, {
      action: 'correction_example_approved',
      entityType: 'prediction_discrepancy',
      entityId: req.params.id,
      metadata: { exampleId: example.id, weight: example.weight, holdout: example.holdout },
    })
    res.json({ example })
  } catch (error: any) {
    res.status(error.message === 'Discrepancy not found' ? 404 : 409).json({ error: error.message })
  }
})

router.post('/correction-learning/discrepancies/:id/dismiss', ...gate, async (req: AuthRequest, res) => {
  const parsed = z.object({ reason: z.string().trim().min(1).max(1000) }).safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'A dismissal reason is required' })
  const existing = await prisma.predictionDiscrepancy.findUnique({ where: { id: req.params.id } })
  if (!existing) return res.status(404).json({ error: 'Discrepancy not found' })
  if (existing.status === 'approved') return res.status(409).json({ error: 'Approved examples cannot be dismissed' })
  const discrepancy = await prisma.predictionDiscrepancy.update({
    where: { id: existing.id },
    data: {
      status: 'dismissed',
      dismissalReason: parsed.data.reason,
      decidedAt: new Date(),
      decidedById: req.user!.id,
    },
  })
  await writeAdminAudit(req, {
    action: 'prediction_discrepancy_dismissed',
    entityType: 'prediction_discrepancy',
    entityId: discrepancy.id,
    metadata: { reason: parsed.data.reason },
  })
  res.json({ discrepancy })
})

router.get('/correction-learning/runs', ...gate, async (_req, res) => {
  const runs = await prisma.calibrationRun.findMany({ orderBy: { createdAt: 'desc' }, take: 100 })
  res.json({ runs })
})

router.get('/correction-learning/runs/:id', ...gate, async (req, res) => {
  const run = await prisma.calibrationRun.findUnique({ where: { id: req.params.id } })
  if (!run) return res.status(404).json({ error: 'Calibration run not found' })
  res.json({ run })
})

router.post('/correction-learning/runs', ...gate, async (req: AuthRequest, res) => {
  try {
    const run = await createCalibrationRun(req.user?.id)
    await writeAdminAudit(req, {
      action: 'calibration_run_created',
      entityType: 'calibration_run',
      entityId: run.id,
      metadata: { datasetHash: run.datasetHash, datasetSize: run.datasetSize },
    })
    res.status(201).json({ run })
  } catch (error: any) {
    res.status(409).json({ error: error.message })
  }
})

router.post('/correction-learning/runs/:id/deploy', ...gate, async (req: AuthRequest, res) => {
  try {
    const run = await deployCalibrationRun(req.params.id, req.user!.id)
    await writeAdminAudit(req, {
      action: 'calibration_run_deployed',
      entityType: 'calibration_run',
      entityId: run.id,
      metadata: { candidateVersion: run.candidateVersion, datasetHash: run.datasetHash },
    })
    res.json({ run })
  } catch (error: any) {
    await writeAdminAudit(req, {
      action: 'calibration_run_deploy_rejected',
      entityType: 'calibration_run',
      entityId: req.params.id,
      statusCode: 409,
      metadata: { reason: error.message },
    })
    res.status(error.message === 'Calibration run not found' ? 404 : 409).json({ error: error.message })
  }
})

router.post('/correction-learning/runs/:id/rollback', ...gate, async (req: AuthRequest, res) => {
  const parsed = z.object({ reason: z.string().trim().min(1).max(1000) }).safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'A rollback reason is required' })
  try {
    const run = await rollbackCalibrationRun(req.params.id, req.user!.id, parsed.data.reason)
    await writeAdminAudit(req, {
      action: 'calibration_run_rolled_back',
      entityType: 'calibration_run',
      entityId: run.id,
      metadata: { reason: parsed.data.reason },
    })
    res.json({ run })
  } catch (error: any) {
    res.status(error.message.includes('not found') ? 404 : 409).json({ error: error.message })
  }
})

export default router
