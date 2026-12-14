import { Router } from 'express'
import { z } from 'zod'
import { authMiddleware } from '../lib/auth'
import {
  cancelDeliveryJob,
  enqueueDelivery,
  listDeliveryProvidersForFirm,
  retryDeliveryJob,
} from '../lib/delivery/jobs'
import { DeliveryPolicyError } from '../lib/delivery/types'
import { logger } from '../lib/logger'
import { prisma } from '../lib/prisma'
import { getAuthorizedLead } from './attorney-dashboard'
import { isMemberlessFirm, resolveMemberAccess } from '../lib/firm-access'

const router = Router()
const db = prisma as any

const enqueueSchema = z.object({
  providerId: z.enum(['manual', 'deterministic_mock', 'documo_fax', 'records_partner']),
  capability: z.enum(['fax', 'certified_mail', 'tracked_email', 'records_retrieval']),
  documentRequestId: z.string().trim().min(1).optional(),
  caseLetterId: z.string().trim().min(1).optional(),
  demandLetterId: z.string().trim().min(1).optional(),
  demandPackageId: z.string().trim().min(1).optional(),
  destination: z.record(z.unknown()).optional(),
  payload: z.record(z.unknown()).optional(),
  containsPhi: z.boolean().optional(),
  idempotencyKey: z.string().trim().min(8).max(200).optional(),
})

function policyError(res: any, error: unknown) {
  if (!(error instanceof DeliveryPolicyError)) return false
  const status = error.code === 'NOT_FOUND' ? 404 : error.code.startsWith('NOT_') ? 409 : 400
  res.status(status).json({ error: error.message, code: error.code })
  return true
}

async function authorized(req: any, res: any) {
  const auth = await getAuthorizedLead(req, String(req.params.leadId || ''), {
    allowFirmMember: true,
    firmMemberWrite: true,
  })
  if (auth.error) {
    res.status(auth.error.status).json({ error: auth.error.message })
    return null
  }
  const firmId = auth.attorney?.lawFirmId || auth.firmMember?.lawFirmId
  if (firmId) {
    const member = await resolveMemberAccess(prisma as any, req.user)
    if (!member && !(await isMemberlessFirm(prisma as any, firmId))) {
      res.status(403).json({ error: 'Active firm membership is required.' })
      return null
    }
  }
  return auth
}

export function deliveryDto(job: any) {
  const {
    destination: _destination,
    payload: _payload,
    createdByEmail: _createdByEmail,
    attempts = [],
    ...safe
  } = job
  return {
    ...safe,
    attempts: attempts.map(({ response: _response, ...attempt }: any) => attempt),
  }
}

router.get('/leads/:leadId/delivery/providers', authMiddleware, async (req: any, res) => {
  const auth = await authorized(req, res)
  if (!auth) return
  const assessment = await prisma.assessment.findUnique({
    where: { id: auth.lead.assessmentId },
    select: { lawFirmId: true },
  })
  res.json({
    providers: await listDeliveryProvidersForFirm(assessment?.lawFirmId),
    manualFallback: true,
  })
})

router.get('/leads/:leadId/deliveries', authMiddleware, async (req: any, res) => {
  const auth = await authorized(req, res)
  if (!auth) return
  const jobs = await db.deliveryJob.findMany({
    where: { assessmentId: auth.lead.assessmentId },
    include: {
      attempts: { orderBy: { attemptNumber: 'desc' }, take: 5 },
      statusHistory: { orderBy: { createdAt: 'desc' }, take: 10 },
    },
    orderBy: { createdAt: 'desc' },
    take: 100,
  })
  res.json({ jobs: jobs.map(deliveryDto) })
})

router.get('/leads/:leadId/deliveries/:jobId', authMiddleware, async (req: any, res) => {
  const auth = await authorized(req, res)
  if (!auth) return
  const job = await db.deliveryJob.findFirst({
    where: { id: req.params.jobId, assessmentId: auth.lead.assessmentId },
    include: {
      attempts: { orderBy: { attemptNumber: 'desc' } },
      statusHistory: { orderBy: { createdAt: 'desc' } },
    },
  })
  if (!job) return res.status(404).json({ error: 'Delivery job not found.' })
  res.json({ job: deliveryDto(job) })
})

router.post('/leads/:leadId/deliveries', authMiddleware, async (req: any, res) => {
  try {
    const auth = await authorized(req, res)
    if (!auth) return
    const parsed = enqueueSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: 'Invalid delivery request.' })
    const input = parsed.data
    const links = [
      input.documentRequestId,
      input.caseLetterId,
      input.demandLetterId,
      input.demandPackageId,
    ].filter(Boolean)
    if (links.length !== 1) {
      return res.status(400).json({ error: 'Link exactly one records request or generated document.' })
    }

    const assessmentId = auth.lead.assessmentId
    const [assessment, documentRequest, caseLetter, demandLetter, demandPackage] = await Promise.all([
      prisma.assessment.findUnique({ where: { id: assessmentId }, select: { lawFirmId: true } }),
      input.documentRequestId
        ? prisma.documentRequest.findFirst({ where: { id: input.documentRequestId, leadId: auth.lead.id } })
        : null,
      input.caseLetterId
        ? prisma.caseLetter.findFirst({ where: { id: input.caseLetterId, leadId: auth.lead.id } })
        : null,
      input.demandLetterId
        ? prisma.demandLetter.findFirst({ where: { id: input.demandLetterId, assessmentId } })
        : null,
      input.demandPackageId
        ? prisma.demandPackage.findFirst({ where: { id: input.demandPackageId, assessmentId } })
        : null,
    ])
    if ((input.documentRequestId && !documentRequest) ||
        (input.caseLetterId && !caseLetter) ||
        (input.demandLetterId && !demandLetter) ||
        (input.demandPackageId && !demandPackage)) {
      return res.status(404).json({ error: 'Linked case document not found.' })
    }

    const containsPhi = Boolean(
      input.containsPhi ||
      input.documentRequestId ||
      input.capability === 'records_retrieval' ||
      caseLetter?.kind === 'provider_lor',
    )
    const result = await enqueueDelivery({
      ...input,
      assessmentId,
      lawFirmId: assessment?.lawFirmId,
      leadId: auth.lead.id,
      containsPhi,
      createdById: req.user?.id || null,
      createdByEmail: req.user?.email || null,
    })
    res.status(result.created ? 201 : 200).json({ ...result, job: deliveryDto(result.job) })
  } catch (error) {
    if (policyError(res, error)) return
    logger.error('Failed to enqueue delivery', { error })
    res.status(500).json({ error: 'Failed to enqueue delivery.' })
  }
})

router.post('/leads/:leadId/deliveries/:jobId/retry', authMiddleware, async (req: any, res) => {
  try {
    const auth = await authorized(req, res)
    if (!auth) return
    const found = await db.deliveryJob.findFirst({
      where: { id: req.params.jobId, assessmentId: auth.lead.assessmentId },
      select: { id: true },
    })
    if (!found) return res.status(404).json({ error: 'Delivery job not found.' })
    res.json({ job: deliveryDto(await retryDeliveryJob(found.id, req.user?.id)) })
  } catch (error) {
    if (policyError(res, error)) return
    res.status(500).json({ error: 'Failed to retry delivery.' })
  }
})

router.post('/leads/:leadId/deliveries/:jobId/cancel', authMiddleware, async (req: any, res) => {
  try {
    const auth = await authorized(req, res)
    if (!auth) return
    const found = await db.deliveryJob.findFirst({
      where: { id: req.params.jobId, assessmentId: auth.lead.assessmentId },
      select: { id: true },
    })
    if (!found) return res.status(404).json({ error: 'Delivery job not found.' })
    res.json({ job: deliveryDto(await cancelDeliveryJob(found.id, req.user?.id)) })
  } catch (error) {
    if (policyError(res, error)) return
    res.status(500).json({ error: 'Failed to cancel delivery.' })
  }
})

export default router
