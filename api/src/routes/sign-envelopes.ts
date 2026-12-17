/**
 * ClearCaseIQ Sign envelope + session + retainer APIs (A6–A15).
 */
import { Router, type Response } from 'express'
import fs from 'fs'
import { authMiddleware } from '../lib/auth'
import { logger } from '../lib/logger'
import { signSessionLimiter } from '../lib/rate-limits'
import { canManageSignTemplates, resolveSignFirmAccess } from '../lib/esign/sign-firm-access'
import { isClearCaseIqSignFlagEnabled, CLEARCASEIQ_SIGN_FLAGS } from '../lib/esign/clearcaseiq-sign-flags'
import { listSignDataMappingRegistry, resolveSignDataMappings } from '../lib/esign/sign-data-mapping'
import {
  SignEnvelopeError,
  completeRecipientSigning,
  confirmRetainerEngagement,
  correctSignSignerEmail,
  createAndSendSignEnvelope,
  declineSigning,
  getConsentPayload,
  getSessionArtifactDownload,
  getSessionArtifactStatus,
  getSessionByRawToken,
  buildSessionFieldPayload,
  getSessionFieldImage,
  getSessionViewByRawToken,
  getSignSessionContext,
  getSignEnvelopeDownload,
  listFirmSignEnvelopes,
  listPlaintiffSignEnvelopes,
  listSignEnvelopeEvents,
  markSignEnvelopeViewedOnOpen,
  notifyAttorneyRecipientViewed,
  recipientHasCurrentConsent,
  recordSessionConsent,
  remindSignEnvelope,
  resolveSignEnvelopeDocumentType,
  retrySignFinalization,
  voidSignEnvelope,
} from '../lib/esign/sign-envelope-service'
import { prisma } from '../lib/prisma'

const router = Router()

function respond(res: Response, err: unknown) {
  if (err instanceof SignEnvelopeError) return res.status(err.status).json({ error: err.message })
  const message = err instanceof Error ? err.message : String(err)
  logger.error('ClearCaseIQ Sign envelope route failed', { error: message })
  return res.status(500).json({ error: 'Internal server error' })
}

async function gateFirm(req: any, res: Response) {
  const access = await resolveSignFirmAccess(req)
  if (!access) {
    res.status(404).json({ error: 'No law firm associated with this user' })
    return null
  }
  const enabled = await isClearCaseIqSignFlagEnabled(CLEARCASEIQ_SIGN_FLAGS.ENABLED, { lawFirmId: access.lawFirmId })
  if (!enabled) {
    res.status(403).json({ error: 'ClearCaseIQ Sign is not enabled', code: 'clearcaseiq_sign_disabled' })
    return null
  }
  return access
}

// GET /v1/sign/mappings
router.get('/mappings', authMiddleware as any, async (req: any, res: Response) => {
  try {
    const access = await gateFirm(req, res)
    if (!access) return
    res.json({ keys: listSignDataMappingRegistry() })
  } catch (err) {
    respond(res, err)
  }
})

// POST /v1/sign/mappings/resolve
router.post('/mappings/resolve', authMiddleware as any, async (req: any, res: Response) => {
  try {
    const access = await gateFirm(req, res)
    if (!access) return
    if (!canManageSignTemplates(access)) return res.status(403).json({ error: 'Not allowed' })
    const leadId = String(req.body?.leadId || '')
    const attorneyId = access.attorneyId || String(req.body?.attorneyId || '')
    if (!leadId || !attorneyId) return res.status(400).json({ error: 'leadId and attorneyId are required' })
    const result = await resolveSignDataMappings({
      leadId,
      attorneyId,
      keys: Array.isArray(req.body?.keys) ? req.body.keys.map(String) : [],
    })
    res.json(result)
  } catch (err) {
    respond(res, err)
  }
})

// GET /v1/sign/envelopes
router.get('/envelopes', authMiddleware as any, async (req: any, res: Response) => {
  try {
    const access = await gateFirm(req, res)
    if (!access) return
    const envelopes = await listFirmSignEnvelopes(access.lawFirmId)
    res.json({ envelopes })
  } catch (err) {
    respond(res, err)
  }
})

// POST /v1/sign/envelopes
router.post('/envelopes', authMiddleware as any, async (req: any, res: Response) => {
  try {
    const access = await gateFirm(req, res)
    if (!access) return
    if (!canManageSignTemplates(access)) return res.status(403).json({ error: 'Not allowed' })
    const attorneyId = access.attorneyId || String(req.body?.attorneyId || '')
    if (!attorneyId) return res.status(400).json({ error: 'attorneyId is required' })
    const result = await createAndSendSignEnvelope({
      lawFirmId: access.lawFirmId,
      leadId: String(req.body?.leadId || ''),
      attorneyId,
      createdById: access.userId,
      templateId: String(req.body?.templateId || ''),
      title: req.body?.title,
      signingOrder: req.body?.signingOrder === 'parallel' ? 'parallel' : 'sequential',
      expiresInDays: req.body?.expiresInDays,
      fieldOverrides: req.body?.fieldOverrides || undefined,
    })
    res.status(201).json(result)
  } catch (err) {
    respond(res, err)
  }
})

// GET /v1/sign/envelopes/mine — plaintiff
router.get('/envelopes/mine', authMiddleware as any, async (req: any, res: Response) => {
  try {
    const assessmentId = String(req.query.assessmentId || '')
    if (!assessmentId) return res.status(400).json({ error: 'assessmentId is required' })
    // Ownership: assessment must belong to the signed-in user.
    const assessment = await prisma.assessment.findFirst({
      where: { id: assessmentId, userId: req.user?.id || '__none__' },
      select: { id: true },
    })
    if (!assessment) return res.status(404).json({ error: 'Case not found' })
    const envelopes = await listPlaintiffSignEnvelopes(assessmentId)
    res.json({ envelopes })
  } catch (err) {
    respond(res, err)
  }
})

// POST /v1/sign/envelopes/:id/void
router.post('/envelopes/:id/void', authMiddleware as any, async (req: any, res: Response) => {
  try {
    const access = await gateFirm(req, res)
    if (!access) return
    if (!canManageSignTemplates(access)) return res.status(403).json({ error: 'Not allowed' })
    const result = await voidSignEnvelope({
      envelopeId: String(req.params.id || ''),
      lawFirmId: access.lawFirmId,
      reason: req.body?.reason ? String(req.body.reason) : null,
    })
    res.json(result)
  } catch (err) {
    respond(res, err)
  }
})

// POST /v1/sign/envelopes/:id/retry-finalization
router.post('/envelopes/:id/retry-finalization', authMiddleware as any, async (req: any, res: Response) => {
  try {
    const access = await gateFirm(req, res)
    if (!access) return
    if (!canManageSignTemplates(access)) return res.status(403).json({ error: 'Not allowed' })
    const result = await retrySignFinalization({
      envelopeId: String(req.params.id || ''),
      lawFirmId: access.lawFirmId,
    })
    res.json(result)
  } catch (err) {
    respond(res, err)
  }
})

// POST /v1/sign/envelopes/:id/remind
router.post('/envelopes/:id/remind', authMiddleware as any, async (req: any, res: Response) => {
  try {
    const access = await gateFirm(req, res)
    if (!access) return
    if (!canManageSignTemplates(access)) return res.status(403).json({ error: 'Not allowed' })
    const channel = String(req.body?.channel || 'email').toLowerCase() === 'text' ? 'text' : 'email'
    let attorney: { id: string; name?: string | null; email?: string | null } | undefined
    if (access.attorneyId) {
      const row = await prisma.attorney.findUnique({
        where: { id: access.attorneyId },
        select: { id: true, name: true, email: true },
      })
      if (row) attorney = row
    }
    const result = await remindSignEnvelope({
      envelopeId: String(req.params.id || ''),
      lawFirmId: access.lawFirmId,
      channel,
      attorney,
    })
    res.json(result)
  } catch (err) {
    respond(res, err)
  }
})

// POST /v1/sign/envelopes/:id/correct-email
router.post('/envelopes/:id/correct-email', authMiddleware as any, async (req: any, res: Response) => {
  try {
    const access = await gateFirm(req, res)
    if (!access) return
    if (!canManageSignTemplates(access)) return res.status(403).json({ error: 'Not allowed' })
    const email = String(req.body?.email || req.body?.signerEmail || '').trim().toLowerCase()
    const nameRaw = req.body?.name ?? req.body?.signerName
    const name = typeof nameRaw === 'string' && nameRaw.trim() ? nameRaw.trim() : undefined
    if (!email || !email.includes('@')) return res.status(400).json({ error: 'Valid signer email is required' })
    const result = await correctSignSignerEmail({
      envelopeId: String(req.params.id || ''),
      lawFirmId: access.lawFirmId,
      email,
      name,
    })
    res.json(result)
  } catch (err) {
    respond(res, err)
  }
})

// GET /v1/sign/envelopes/:id/events
router.get('/envelopes/:id/events', authMiddleware as any, async (req: any, res: Response) => {
  try {
    const access = await gateFirm(req, res)
    if (!access) return
    const result = await listSignEnvelopeEvents({
      envelopeId: String(req.params.id || ''),
      lawFirmId: access.lawFirmId,
      limit: req.query.limit ? Number(req.query.limit) : 100,
    })
    res.json(result)
  } catch (err) {
    respond(res, err)
  }
})

// GET /v1/sign/envelopes/:id/download?kind=completed|certificate
router.get('/envelopes/:id/download', authMiddleware as any, async (req: any, res: Response) => {
  try {
    const kindRaw = String(req.query.kind || 'completed')
    const kind = kindRaw === 'certificate' ? 'certificate' : 'completed'
    const assessmentId = typeof req.query.assessmentId === 'string' ? req.query.assessmentId : null

    if (assessmentId) {
      const assessment = await prisma.assessment.findFirst({
        where: { id: assessmentId, userId: req.user?.id || '__none__' },
        select: { id: true },
      })
      if (!assessment) return res.status(404).json({ error: 'Case not found' })
      const file = await getSignEnvelopeDownload({
        envelopeId: String(req.params.id || ''),
        kind,
        assessmentId,
      })
      res.setHeader('Content-Type', file.mime)
      res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`)
      return fs.createReadStream(file.filePath).pipe(res)
    }

    const access = await gateFirm(req, res)
    if (!access) return
    const file = await getSignEnvelopeDownload({
      envelopeId: String(req.params.id || ''),
      kind,
      lawFirmId: access.lawFirmId,
    })
    res.setHeader('Content-Type', file.mime)
    res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`)
    fs.createReadStream(file.filePath).pipe(res)
  } catch (err) {
    respond(res, err)
  }
})

// Public-ish session APIs (token is the credential)
router.get('/sessions/:token', signSessionLimiter as any, async (req: any, res: Response) => {
  try {
    const externalEnabled = await isClearCaseIqSignFlagEnabled(CLEARCASEIQ_SIGN_FLAGS.EXTERNAL_SIGNING)
    const master = await isClearCaseIqSignFlagEnabled(CLEARCASEIQ_SIGN_FLAGS.ENABLED)
    if (!master || !externalEnabled) {
      return res.status(403).json({ error: 'External signing is not enabled' })
    }
    const { session, terminal } = await getSessionViewByRawToken(String(req.params.token || ''))
    const frozen = session.envelope.documents.find((d) => d.kind === 'frozen')
    const documentType = await resolveSignEnvelopeDocumentType(session.envelope)
    const consent = getConsentPayload(documentType)
    const hasConsent = recipientHasCurrentConsent(session.envelope.consents, session.recipientId, consent)
    const hadPriorConsent = session.envelope.consents.some((c) => c.recipientId === session.recipientId)
    const context = await getSignSessionContext(session.envelope).catch(() => ({ firm: null, keyTerms: [] }))
    const base = {
      envelopeId: session.envelopeId,
      firm: context.firm,
      keyTerms: terminal ? [] : context.keyTerms,
      title: session.envelope.title,
      status: session.envelope.status,
      documentType,
      sessionExpiresAt: session.expiresAt.toISOString(),
      envelopeExpiresAt: session.envelope.expiresAt
        ? new Date(session.envelope.expiresAt).toISOString()
        : null,
      recipient: {
        id: session.recipient.id,
        name: session.recipient.name,
        email: session.recipient.email,
        role: session.recipient.role,
        status: session.recipient.status,
      },
      document: frozen
        ? { id: frozen.id, pageCount: frozen.pageCount, available: !terminal }
        : { available: false },
    }
    if (terminal) {
      return res.json({
        ...base,
        terminal,
        consent: { ...consent, accepted: true, requiresRenewal: false },
        fields: [],
      })
    }
    res.json({
      ...base,
      terminal: null,
      consent: {
        ...consent,
        accepted: hasConsent,
        requiresRenewal: !hasConsent && hadPriorConsent,
      },
      fields: buildSessionFieldPayload({
        rawToken: String(req.params.token || ''),
        recipientId: session.recipientId,
        fields: session.envelope.fields,
        recipients: session.envelope.recipients,
      }),
    })
  } catch (err) {
    respond(res, err)
  }
})

router.get('/sessions/:token/fields/:fieldId/image', signSessionLimiter as any, async (req: any, res: Response) => {
  try {
    if (!(await gateExternalSigning(res))) return
    const file = await getSessionFieldImage({
      rawToken: String(req.params.token || ''),
      fieldId: String(req.params.fieldId || ''),
    })
    res.setHeader('Content-Type', file.mime)
    res.setHeader('Cache-Control', 'private, max-age=300')
    fs.createReadStream(file.filePath).pipe(res)
  } catch (err) {
    respond(res, err)
  }
})

router.get('/sessions/:token/document', signSessionLimiter as any, async (req: any, res: Response) => {
  try {
    const session = await getSessionByRawToken(String(req.params.token || ''))
    const frozen = session.envelope.documents.find((d) => d.kind === 'frozen')
    if (!frozen?.filePath) {
      return res.status(404).json({ error: 'Document not available' })
    }
    if (!fs.existsSync(frozen.filePath)) {
      const { ensureLocalCopy } = await import('../lib/object-storage')
      if (!(await ensureLocalCopy(frozen.filePath))) {
        return res.status(404).json({ error: 'Document not available' })
      }
    }
    const wasUnviewed =
      !session.recipient.viewedAt ||
      session.recipient.status === 'PENDING' ||
      session.recipient.status === 'NOTIFIED'
    await prisma.signatureRecipient.update({
      where: { id: session.recipientId },
      data: {
        viewedAt: session.recipient.viewedAt || new Date(),
        status:
          session.recipient.status === 'PENDING' || session.recipient.status === 'NOTIFIED'
            ? 'VIEWED'
            : session.recipient.status,
      },
    })
    if (wasUnviewed) {
      const { appendSignatureEvent } = await import('../lib/esign/signature-events')
      await appendSignatureEvent({
        eventType: 'RECIPIENT_VIEWED',
        lawFirmId: session.envelope.lawFirmId,
        envelopeId: session.envelopeId,
        recipientId: session.recipientId,
        actorType: 'recipient',
        actorId: session.recipientId,
      }).catch(() => undefined)
      await markSignEnvelopeViewedOnOpen({
        envelopeId: session.envelopeId,
        documentEnvelopeId: session.envelope.documentEnvelopeId,
      }).catch(() => undefined)
      await notifyAttorneyRecipientViewed({
        envelopeId: session.envelopeId,
        recipientId: session.recipientId,
        recipientName: session.recipient.name,
        recipientRole: session.recipient.role,
      }).catch(() => undefined)
    }
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', 'inline; filename="agreement.pdf"')
    fs.createReadStream(frozen.filePath).pipe(res)
  } catch (err) {
    respond(res, err)
  }
})

async function gateExternalSigning(res: Response) {
  const externalEnabled = await isClearCaseIqSignFlagEnabled(CLEARCASEIQ_SIGN_FLAGS.EXTERNAL_SIGNING)
  const master = await isClearCaseIqSignFlagEnabled(CLEARCASEIQ_SIGN_FLAGS.ENABLED)
  if (!master || !externalEnabled) {
    res.status(403).json({ error: 'External signing is not enabled' })
    return false
  }
  return true
}

// GET /v1/sign/sessions/:token/artifacts
router.get('/sessions/:token/artifacts', signSessionLimiter as any, async (req: any, res: Response) => {
  try {
    if (!(await gateExternalSigning(res))) return
    const status = await getSessionArtifactStatus(String(req.params.token || ''))
    res.json(status)
  } catch (err) {
    respond(res, err)
  }
})

// GET /v1/sign/sessions/:token/download?kind=completed|certificate
router.get('/sessions/:token/download', signSessionLimiter as any, async (req: any, res: Response) => {
  try {
    if (!(await gateExternalSigning(res))) return
    const kindRaw = String(req.query.kind || 'completed')
    const kind = kindRaw === 'certificate' ? 'certificate' : 'completed'
    const file = await getSessionArtifactDownload({
      rawToken: String(req.params.token || ''),
      kind,
    })
    res.setHeader('Content-Type', file.mime)
    res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`)
    fs.createReadStream(file.filePath).pipe(res)
  } catch (err) {
    respond(res, err)
  }
})

router.post('/sessions/:token/consent', signSessionLimiter as any, async (req: any, res: Response) => {
  try {
    const result = await recordSessionConsent({
      rawToken: String(req.params.token || ''),
      ipAddress: req.ip,
      userAgent: req.get('user-agent'),
    })
    res.json(result)
  } catch (err) {
    respond(res, err)
  }
})

router.post('/sessions/:token/complete', signSessionLimiter as any, async (req: any, res: Response) => {
  try {
    const result = await completeRecipientSigning({
      rawToken: String(req.params.token || ''),
      fieldValues: Array.isArray(req.body?.fieldValues) ? req.body.fieldValues : [],
      signatureDataUrl: req.body?.signatureDataUrl || null,
      initialsDataUrl: req.body?.initialsDataUrl || null,
      timeZone: typeof req.body?.timeZone === 'string' ? req.body.timeZone.slice(0, 64) : null,
      ipAddress: req.ip,
      userAgent: req.get('user-agent'),
    })
    res.json(result)
  } catch (err) {
    respond(res, err)
  }
})

router.post('/sessions/:token/decline', signSessionLimiter as any, async (req: any, res: Response) => {
  try {
    const result = await declineSigning({
      rawToken: String(req.params.token || ''),
      reason: req.body?.reason,
    })
    res.json(result)
  } catch (err) {
    respond(res, err)
  }
})

// POST /v1/sign/retainers/:id/confirm-engagement
router.post('/retainers/:id/confirm-engagement', authMiddleware as any, async (req: any, res: Response) => {
  try {
    const access = await gateFirm(req, res)
    if (!access) return
    if (!canManageSignTemplates(access)) return res.status(403).json({ error: 'Not allowed' })
    const result = await confirmRetainerEngagement({
      retainerId: req.params.id,
      lawFirmId: access.lawFirmId,
      confirmedById: access.userId || access.attorneyId || 'unknown',
    })
    res.json(result)
  } catch (err) {
    respond(res, err)
  }
})

export default router
