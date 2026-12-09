import { Router, type Router as ExpressRouter } from 'express'
import { z } from 'zod'
import { logger } from '../lib/logger'
import { authMiddleware, AuthRequest } from '../lib/auth'
import { adminMiddleware, requireAdminCapability } from '../lib/admin-access'
import { writeAdminAudit } from '../lib/admin-audit'
import { getMatchingRules, saveMatchingRules } from '../lib/matching-rules-config'
import { getHeuristics, saveHeuristics } from '../lib/heuristics-config'
import { getFieldMappings, saveFieldMappings } from '../lib/field-mappings-config'
import { getNotificationTiming, saveNotificationTiming } from '../lib/notification-timing-config'
import { prismaAny } from './admin-shared'
import {
  enableClearCaseIqSignPilotForFirm,
  getClearCaseIqSignPilotReadiness,
} from '../lib/esign/sign-pilot-readiness'
import {
  DISABLE_HIPAA_PRODUCTION_CONFIRM,
  ENABLE_HIPAA_PRODUCTION_CONFIRM,
  ENABLE_PRODUCTION_CONFIRM,
  disableClearCaseIqSignHipaaProduction,
  enableClearCaseIqSignHipaaProduction,
  enableClearCaseIqSignProductionGlobals,
  getClearCaseIqSignProductionReadiness,
} from '../lib/esign/sign-production-readiness'
import { getClearCaseIqSignHipaaReadiness } from '../lib/esign/sign-hipaa-readiness'
import { getClearCaseIqSignOpsHealth } from '../lib/esign/sign-ops-health'
import { adminRetrySignFinalizationJob, SignEnvelopeError } from '../lib/esign/sign-envelope-service'
import { requeueFailedSignatureNotification } from '../lib/esign/signature-notification-outbox'
import { ensureClearCaseIqSignFeatureToggles } from '../lib/esign/clearcaseiq-sign-flags'

const router: ExpressRouter = Router()

/**
 * Shape check only. The ranges live in the config module, which clamps on save
 * so that values reaching a sweep are sane no matter how they got there —
 * duplicating the bounds here would give two places to disagree about them.
 */
const NotificationTimingUpdate = z
  .object({
    reportReadyDelayMinutes: z.number().finite(),
    appointmentReminderOffsetsMinutes: z.array(z.number().finite()),
    appointmentReminderCatchWindowMinutes: z.number().finite(),
    intakeAbandonmentAfterMinutes: z.number().finite(),
    intakeAbandonmentWindowHours: z.number().finite(),
    offerExpiryWarningFraction: z.number().finite(),
    offerExpiryWarningFloorMinutes: z.number().finite(),
  })
  .partial()

router.get('/matching-rules', authMiddleware, adminMiddleware, async (_req: AuthRequest, res) => {
  try {
    const config = await getMatchingRules()
    res.json(config)
  } catch (error: any) {
    logger.error('Failed to get matching rules', { error, message: error?.message })
    res.status(500).json({
      error: 'Internal server error',
      detail: process.env.NODE_ENV === 'development' ? error?.message : undefined,
    })
  }
})

router.put('/matching-rules', authMiddleware, adminMiddleware, requireAdminCapability('config'), async (req: AuthRequest, res) => {
  try {
    const config = await saveMatchingRules(req.body)
    await writeAdminAudit(req, {
      action: 'routing_rules_updated',
      entityType: 'routing_rules',
      entityId: 'global',
      metadata: {
        updatedFields: Object.keys(req.body || {}),
      },
    })
    res.json(config)
  } catch (error) {
    logger.error('Failed to save matching rules', { error })
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Notification timing (when reminders and follow-ups go out)
router.get('/notification-timing', authMiddleware, adminMiddleware, async (_req: AuthRequest, res) => {
  try {
    const config = await getNotificationTiming()
    res.json(config)
  } catch (error: any) {
    logger.error('Failed to get notification timing', { error, message: error?.message })
    res.status(500).json({
      error: 'Internal server error',
      detail: process.env.NODE_ENV === 'development' ? error?.message : undefined,
    })
  }
})

router.put('/notification-timing', authMiddleware, adminMiddleware, requireAdminCapability('config'), async (req: AuthRequest, res) => {
  try {
    const parsed = NotificationTimingUpdate.safeParse(req.body)
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid notification timing', detail: parsed.error.flatten() })
    }
    const config = await saveNotificationTiming(parsed.data)
    // The saved values are the clamped ones, so the audit records what the
    // sweeps will actually do rather than what was typed.
    await writeAdminAudit(req, {
      action: 'notification_timing_updated',
      entityType: 'notification_timing',
      entityId: 'global',
      metadata: { updatedFields: Object.keys(parsed.data), applied: config },
    })
    res.json(config)
  } catch (error) {
    logger.error('Failed to save notification timing', { error })
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Heuristics (scoring/labeling config)
router.get('/heuristics', authMiddleware, adminMiddleware, async (_req: AuthRequest, res) => {
  try {
    const config = await getHeuristics()
    res.json(config)
  } catch (error: any) {
    logger.error('Failed to get heuristics', { error, message: error?.message })
    res.status(500).json({
      error: 'Internal server error',
      detail: process.env.NODE_ENV === 'development' ? error?.message : undefined,
    })
  }
})

router.put('/heuristics', authMiddleware, adminMiddleware, requireAdminCapability('config'), async (req: AuthRequest, res) => {
  try {
    const config = await saveHeuristics(req.body)
    await writeAdminAudit(req, {
      action: 'heuristics_updated',
      entityType: 'heuristics',
      entityId: 'global',
      metadata: {
        updatedSections: Object.keys(req.body || {}),
      },
    })
    res.json(config)
  } catch (error) {
    logger.error('Failed to save heuristics', { error })
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Field mappings (admin-editable value synonym/alias maps, e.g. case type ↔ specialty)
router.get('/field-mappings', authMiddleware, adminMiddleware, async (_req: AuthRequest, res) => {
  try {
    const config = await getFieldMappings()
    res.json(config)
  } catch (error: any) {
    logger.error('Failed to get field mappings', { error, message: error?.message })
    res.status(500).json({
      error: 'Internal server error',
      detail: process.env.NODE_ENV === 'development' ? error?.message : undefined,
    })
  }
})

router.put('/field-mappings', authMiddleware, adminMiddleware, requireAdminCapability('config'), async (req: AuthRequest, res) => {
  try {
    const config = await saveFieldMappings(req.body)
    await writeAdminAudit(req, {
      action: 'field_mappings_updated',
      entityType: 'field_mappings',
      entityId: 'global',
      metadata: {
        fields: Array.isArray(req.body?.mappings)
          ? req.body.mappings.map((m: { field?: string }) => m?.field).filter(Boolean)
          : [],
      },
    })
    res.json(config)
  } catch (error: any) {
    logger.error('Failed to save field mappings', { error })
    res.status(500).json({ error: error?.message || 'Internal server error' })
  }
})

// ===== Feature Toggles =====
const FeatureToggleSchema = z.object({
  key: z.string().min(1),
  description: z.string().optional(),
  enabled: z.boolean().optional(),
  scope: z.enum(['global', 'firm', 'user']).optional(),
  lawFirmId: z.string().optional(),
  userId: z.string().optional()
})

router.get('/feature-toggles', authMiddleware, adminMiddleware, async (_req: AuthRequest, res) => {
  try {
    const toggles = await prismaAny.featureToggle.findMany({
      orderBy: { createdAt: 'desc' }
    })
    res.json({ success: true, data: toggles })
  } catch (error) {
    logger.error('Failed to list feature toggles', { error })
    res.status(500).json({ error: 'Internal server error' })
  }
})

router.post('/feature-toggles', authMiddleware, adminMiddleware, requireAdminCapability('config'), async (req: AuthRequest, res) => {
  try {
    const parsed = FeatureToggleSchema.safeParse(req.body)
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid input', details: parsed.error.flatten() })
    }

    const toggle = await prismaAny.featureToggle.create({
      data: {
        key: parsed.data.key,
        description: parsed.data.description,
        enabled: parsed.data.enabled ?? false,
        scope: parsed.data.scope ?? 'global',
        lawFirmId: parsed.data.lawFirmId,
        userId: parsed.data.userId
      }
    })

    res.status(201).json({ success: true, data: toggle })
  } catch (error) {
    logger.error('Failed to create feature toggle', { error })
    res.status(500).json({ error: 'Internal server error' })
  }
})

router.patch('/feature-toggles/:id', authMiddleware, adminMiddleware, requireAdminCapability('config'), async (req: AuthRequest, res) => {
  try {
    const { id } = req.params
    const parsed = FeatureToggleSchema.partial().safeParse(req.body)
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid input', details: parsed.error.flatten() })
    }

    const toggle = await prismaAny.featureToggle.update({
      where: { id },
      data: parsed.data
    })

    res.json({ success: true, data: toggle })
  } catch (error) {
    logger.error('Failed to update feature toggle', { error, id: req.params.id })
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ===== Firm-level Settings =====
const FirmSettingSchema = z.object({
  key: z.string().min(1),
  value: z.any()
})

router.get('/firm-settings/:lawFirmId', authMiddleware, adminMiddleware, async (req: AuthRequest, res) => {
  try {
    const { lawFirmId } = req.params
    const settings = await prismaAny.firmSetting.findMany({
      where: { lawFirmId },
      orderBy: { updatedAt: 'desc' }
    })

    res.json({ success: true, data: settings })
  } catch (error) {
    logger.error('Failed to load firm settings', { error, lawFirmId: req.params.lawFirmId })
    res.status(500).json({ error: 'Internal server error' })
  }
})

router.put('/firm-settings/:lawFirmId', authMiddleware, adminMiddleware, requireAdminCapability('config'), async (req: AuthRequest, res) => {
  try {
    const { lawFirmId } = req.params
    const parsed = FirmSettingSchema.safeParse(req.body)
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid input', details: parsed.error.flatten() })
    }

    const value = typeof parsed.data.value === 'string'
      ? parsed.data.value
      : JSON.stringify(parsed.data.value)

    const setting = await prismaAny.firmSetting.upsert({
      where: { lawFirmId_key: { lawFirmId, key: parsed.data.key } },
      update: { value },
      create: { lawFirmId, key: parsed.data.key, value }
    })

    res.json({ success: true, data: setting })
  } catch (error) {
    logger.error('Failed to upsert firm setting', { error, lawFirmId: req.params.lawFirmId })
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ===== ClearCaseIQ Sign pilot readiness (A19) =====
router.get('/sign/pilot-readiness', authMiddleware, adminMiddleware, async (req: AuthRequest, res) => {
  try {
    await ensureClearCaseIqSignFeatureToggles()
    const lawFirmId = typeof req.query.lawFirmId === 'string' ? req.query.lawFirmId : null
    const report = await getClearCaseIqSignPilotReadiness({ lawFirmId })
    res.json(report)
  } catch (error: any) {
    logger.error('Failed to load ClearCaseIQ Sign pilot readiness', { error })
    res.status(500).json({ error: error?.message || 'Internal server error' })
  }
})

router.post(
  '/sign/enable-pilot-firm',
  authMiddleware,
  adminMiddleware,
  requireAdminCapability('config'),
  async (req: AuthRequest, res) => {
    try {
      const lawFirmId = String(req.body?.lawFirmId || '')
      if (!lawFirmId) return res.status(400).json({ error: 'lawFirmId is required' })
      const includeHipaa = Boolean(req.body?.includeHipaa)
      await ensureClearCaseIqSignFeatureToggles()
      const result = await enableClearCaseIqSignPilotForFirm(lawFirmId, { includeHipaa })
      await writeAdminAudit(req, {
        action: 'clearcaseiq_sign_pilot_enabled',
        entityType: 'law_firm',
        entityId: lawFirmId,
        metadata: { flags: result.upserted, includeHipaa: result.includeHipaa },
      })
      const report = await getClearCaseIqSignPilotReadiness({ lawFirmId })
      res.json({ ...result, readiness: report })
    } catch (error: any) {
      logger.error('Failed to enable ClearCaseIQ Sign pilot firm', { error })
      res.status(400).json({ error: error?.message || 'Internal server error' })
    }
  },
)

router.get('/sign/production-readiness', authMiddleware, adminMiddleware, async (req: AuthRequest, res) => {
  try {
    await ensureClearCaseIqSignFeatureToggles()
    const lawFirmId = typeof req.query.lawFirmId === 'string' ? req.query.lawFirmId : null
    const report = await getClearCaseIqSignProductionReadiness({ lawFirmId })
    res.json(report)
  } catch (error: any) {
    logger.error('Failed to load ClearCaseIQ Sign production readiness', { error })
    res.status(500).json({ error: error?.message || 'Internal server error' })
  }
})

router.post(
  '/sign/enable-production',
  authMiddleware,
  adminMiddleware,
  requireAdminCapability('config'),
  async (req: AuthRequest, res) => {
    try {
      const confirm = String(req.body?.confirm || '')
      const result = await enableClearCaseIqSignProductionGlobals({
        confirm,
        enabledBy: req.user?.email || req.user?.id || 'admin',
      })
      await writeAdminAudit(req, {
        action: 'clearcaseiq_sign_production_enabled',
        entityType: 'feature_toggle',
        entityId: 'CLEARCASEIQ_SIGN_*',
        metadata: { flags: result.upserted, confirm: ENABLE_PRODUCTION_CONFIRM },
      })
      res.json(result)
    } catch (error: any) {
      logger.error('Failed to enable ClearCaseIQ Sign production', { error })
      res.status(400).json({ error: error?.message || 'Internal server error' })
    }
  },
)

router.get('/sign/hipaa-readiness', authMiddleware, adminMiddleware, async (req: AuthRequest, res) => {
  try {
    await ensureClearCaseIqSignFeatureToggles()
    const lawFirmId = typeof req.query.lawFirmId === 'string' ? req.query.lawFirmId : null
    const report = await getClearCaseIqSignHipaaReadiness({ lawFirmId })
    res.json(report)
  } catch (error: any) {
    logger.error('Failed to load ClearCaseIQ Sign HIPAA readiness', { error })
    res.status(500).json({ error: error?.message || 'Internal server error' })
  }
})

router.get('/sign/ops-health', authMiddleware, adminMiddleware, async (req: AuthRequest, res) => {
  try {
    const limit = req.query.limit ? Number(req.query.limit) : 25
    const report = await getClearCaseIqSignOpsHealth({ limit })
    res.json(report)
  } catch (error: any) {
    logger.error('Failed to load ClearCaseIQ Sign ops health', { error })
    res.status(500).json({ error: error?.message || 'Internal server error' })
  }
})

router.post(
  '/sign/ops-health/retry-finalization',
  authMiddleware,
  adminMiddleware,
  requireAdminCapability('config'),
  async (req: AuthRequest, res) => {
    try {
      const jobId = String(req.body?.jobId || '')
      if (!jobId) return res.status(400).json({ error: 'jobId is required' })
      const result = await adminRetrySignFinalizationJob(jobId)
      await writeAdminAudit(req, {
        action: 'clearcaseiq_sign_ops_retry_finalization',
        entityType: 'signature_finalization_job',
        entityId: jobId,
        metadata: { envelopeId: result.envelopeId, result: result.result },
      })
      const health = await getClearCaseIqSignOpsHealth()
      res.json({ ...result, health })
    } catch (error: any) {
      const status = error instanceof SignEnvelopeError ? error.status : 400
      logger.error('Failed to retry Sign finalization from ops health', { error })
      res.status(status).json({ error: error?.message || 'Internal server error' })
    }
  },
)

router.post(
  '/sign/ops-health/requeue-notification',
  authMiddleware,
  adminMiddleware,
  requireAdminCapability('config'),
  async (req: AuthRequest, res) => {
    try {
      const notificationId = String(req.body?.notificationId || '')
      if (!notificationId) return res.status(400).json({ error: 'notificationId is required' })
      const result = await requeueFailedSignatureNotification(notificationId)
      await writeAdminAudit(req, {
        action: 'clearcaseiq_sign_ops_requeue_notification',
        entityType: 'signature_notification',
        entityId: notificationId,
        metadata: { kind: result.kind },
      })
      const health = await getClearCaseIqSignOpsHealth()
      res.json({ ...result, health })
    } catch (error: any) {
      logger.error('Failed to requeue Sign notification from ops health', { error })
      res.status(400).json({ error: error?.message || 'Internal server error' })
    }
  },
)

router.post(
  '/sign/enable-hipaa',
  authMiddleware,
  adminMiddleware,
  requireAdminCapability('config'),
  async (req: AuthRequest, res) => {
    try {
      const confirm = String(req.body?.confirm || '')
      const result = await enableClearCaseIqSignHipaaProduction({
        confirm,
        enabledBy: req.user?.email || req.user?.id || 'admin',
      })
      await writeAdminAudit(req, {
        action: 'clearcaseiq_sign_hipaa_enabled',
        entityType: 'feature_toggle',
        entityId: 'CLEARCASEIQ_SIGN_HIPAA_ENABLED',
        metadata: { flags: result.upserted, confirm: ENABLE_HIPAA_PRODUCTION_CONFIRM },
      })
      const hipaaReadiness = await getClearCaseIqSignHipaaReadiness()
      res.json({ ...result, hipaaReadiness })
    } catch (error: any) {
      logger.error('Failed to enable ClearCaseIQ Sign HIPAA', { error })
      res.status(400).json({ error: error?.message || 'Internal server error' })
    }
  },
)

router.post(
  '/sign/disable-hipaa',
  authMiddleware,
  adminMiddleware,
  requireAdminCapability('config'),
  async (req: AuthRequest, res) => {
    try {
      const confirm = String(req.body?.confirm || '')
      const result = await disableClearCaseIqSignHipaaProduction({
        confirm,
        disabledBy: req.user?.email || req.user?.id || 'admin',
      })
      await writeAdminAudit(req, {
        action: 'clearcaseiq_sign_hipaa_disabled',
        entityType: 'feature_toggle',
        entityId: 'CLEARCASEIQ_SIGN_HIPAA_ENABLED',
        metadata: { disabled: result.disabled, key: result.key, confirm: DISABLE_HIPAA_PRODUCTION_CONFIRM },
      })
      const hipaaReadiness = await getClearCaseIqSignHipaaReadiness()
      res.json({ ...result, hipaaReadiness })
    } catch (error: any) {
      logger.error('Failed to disable ClearCaseIQ Sign HIPAA', { error })
      res.status(400).json({ error: error?.message || 'Internal server error' })
    }
  },
)

export default router
