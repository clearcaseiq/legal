import { createHash } from 'crypto'
import { prisma } from '../prisma'
import { isDeliveryProviderEnabled } from './flags'
import { getDeliveryProvider, listDeliveryProviderMeta } from './providers'
import {
  DELIVERY_CAPABILITIES,
  DeliveryPolicyError,
  TERMINAL_DELIVERY_STATUSES,
  type DeliveryCapability,
  type DeliveryProviderId,
} from './types'

const db = prisma as any
const RETRYABLE = new Set(['queued', 'retry_scheduled'])
const CANCELLABLE = new Set(['queued', 'retry_scheduled', 'awaiting_manual', 'submitted'])
export const STALE_PROCESSING_MS = 15 * 60 * 1000

export function deliveryBackoffMs(attemptNumber: number): number {
  return Math.min(24 * 60 * 60 * 1000, 60_000 * 2 ** Math.max(0, attemptNumber - 1))
}

export function makeDeliveryIdempotencyKey(input: {
  assessmentId: string
  providerId: string
  capability: string
  documentRequestId?: string | null
  caseLetterId?: string | null
  demandLetterId?: string | null
  demandPackageId?: string | null
  clientKey?: string | null
}) {
  const raw = [
    input.assessmentId,
    input.providerId,
    input.capability,
    input.documentRequestId,
    input.caseLetterId,
    input.demandLetterId,
    input.demandPackageId,
    input.clientKey,
  ].join('|')
  return createHash('sha256').update(raw).digest('hex')
}

async function setStatus(
  jobId: string,
  toStatus: string,
  patch: Record<string, unknown> = {},
  source = 'system',
  detail?: string,
  createdById?: string | null,
  expectedStatuses?: string[],
) {
  return db.$transaction(async (tx: any) => {
    const current = await tx.deliveryJob.findUnique({ where: { id: jobId }, select: { status: true } })
    if (!current) throw new DeliveryPolicyError('NOT_FOUND', 'Delivery job not found.')
    if (expectedStatuses && !expectedStatuses.includes(current.status)) {
      throw new DeliveryPolicyError('STATUS_CHANGED', 'Delivery job status changed; reload and try again.')
    }
    const updated = await tx.deliveryJob.updateMany({
      where: { id: jobId, status: current.status },
      data: { status: toStatus, ...patch },
    })
    if (!updated.count) throw new DeliveryPolicyError('STATUS_CHANGED', 'Delivery job status changed; reload and try again.')
    const job = await tx.deliveryJob.findUnique({ where: { id: jobId } })
    if (current.status !== toStatus || detail) {
      await tx.deliveryStatusHistory.create({
        data: {
          deliveryJobId: jobId,
          fromStatus: current.status,
          toStatus,
          source,
          detail: detail || null,
          createdById: createdById || null,
        },
      })
    }
    return job
  })
}

export async function listDeliveryProvidersForFirm(lawFirmId?: string | null) {
  return Promise.all(
    listDeliveryProviderMeta().map(async (provider) => ({
      ...provider,
      enabled: provider.configured && (await isDeliveryProviderEnabled(provider.id, lawFirmId)),
    })),
  )
}

export async function enqueueDelivery(input: {
  assessmentId: string
  lawFirmId?: string | null
  leadId?: string | null
  documentRequestId?: string | null
  caseLetterId?: string | null
  demandLetterId?: string | null
  demandPackageId?: string | null
  providerId: DeliveryProviderId
  capability: DeliveryCapability
  containsPhi?: boolean
  destination?: Record<string, unknown>
  payload?: Record<string, unknown>
  idempotencyKey?: string | null
  createdById?: string | null
  createdByEmail?: string | null
  maxAttempts?: number
}) {
  if (!DELIVERY_CAPABILITIES.includes(input.capability)) {
    throw new DeliveryPolicyError('UNSUPPORTED_CAPABILITY', 'Unsupported delivery capability.')
  }
  const provider = getDeliveryProvider(input.providerId)
  if (!provider) throw new DeliveryPolicyError('PROVIDER_NOT_FOUND', 'Unknown delivery provider.')
  const meta = provider.meta()
  if (!meta.configured || !(await isDeliveryProviderEnabled(input.providerId, input.lawFirmId))) {
    throw new DeliveryPolicyError('PROVIDER_DISABLED', 'This delivery provider is not enabled for the firm.')
  }
  if (!meta.capabilities.includes(input.capability)) {
    throw new DeliveryPolicyError('UNSUPPORTED_CAPABILITY', 'The selected provider does not support this delivery method.')
  }
  if (input.containsPhi && !meta.hipaaCapable) {
    throw new DeliveryPolicyError('HIPAA_PROVIDER_REQUIRED', 'PHI may only be sent through a HIPAA-capable provider.')
  }
  if (
    !input.documentRequestId &&
    !input.caseLetterId &&
    !input.demandLetterId &&
    !input.demandPackageId
  ) {
    throw new DeliveryPolicyError('DOCUMENT_LINK_REQUIRED', 'Link the delivery to a records request or generated document.')
  }

  const idempotencyKey =
    input.idempotencyKey ||
    makeDeliveryIdempotencyKey({
      assessmentId: input.assessmentId,
      providerId: input.providerId,
      capability: input.capability,
      documentRequestId: input.documentRequestId,
      caseLetterId: input.caseLetterId,
      demandLetterId: input.demandLetterId,
      demandPackageId: input.demandPackageId,
    })
  const existing = await db.deliveryJob.findUnique({ where: { idempotencyKey } })
  if (existing) return { job: existing, created: false }

  try {
    const job = await db.deliveryJob.create({
      data: {
        assessmentId: input.assessmentId,
        leadId: input.leadId || null,
        documentRequestId: input.documentRequestId || null,
        caseLetterId: input.caseLetterId || null,
        demandLetterId: input.demandLetterId || null,
        demandPackageId: input.demandPackageId || null,
        providerId: input.providerId,
        capability: input.capability,
        idempotencyKey,
        containsPhi: Boolean(input.containsPhi),
        destination: input.destination || undefined,
        payload: input.payload || undefined,
        createdById: input.createdById || null,
        createdByEmail: input.createdByEmail || null,
        maxAttempts: Math.min(10, Math.max(1, input.maxAttempts || 5)),
        statusHistory: { create: { toStatus: 'queued', source: 'user', createdById: input.createdById || null } },
      },
    })
    return { job, created: true }
  } catch (error: any) {
    if (error?.code === 'P2002') {
      const job = await db.deliveryJob.findUnique({ where: { idempotencyKey } })
      if (job) return { job, created: false }
    }
    throw error
  }
}

export async function processDeliveryJob(jobId: string) {
  const claimed = await db.deliveryJob.updateMany({
    where: { id: jobId, status: { in: [...RETRYABLE] } },
    data: { status: 'processing', nextAttemptAt: null },
  })
  if (!claimed.count) return null

  const job = await db.deliveryJob.findUnique({ where: { id: jobId } })
  if (!job) return null
  await db.deliveryStatusHistory.create({
    data: {
      deliveryJobId: job.id,
      fromStatus: null,
      toStatus: 'processing',
      source: 'system',
      detail: 'Claimed by delivery worker',
    },
  })
  const provider = getDeliveryProvider(job.providerId)
  // `attemptsCount` is advanced only after a provider call finishes. If the
  // worker crashes after inserting the attempt row, stale-lease recovery must
  // not reuse that row's unique sequence number.
  const lastAttempt = await db.deliveryAttempt.findFirst({
    where: { deliveryJobId: job.id },
    orderBy: { attemptNumber: 'desc' },
    select: { attemptNumber: true },
  })
  const attemptNumber = Math.max(job.attemptsCount, lastAttempt?.attemptNumber || 0) + 1
  const attempt = await db.deliveryAttempt.create({
    data: { deliveryJobId: job.id, attemptNumber, status: 'started' },
  })

  try {
    if (!provider) throw new Error(`Unknown provider ${job.providerId}`)
    const result = await provider.submit({
      jobId: job.id,
      idempotencyKey: job.idempotencyKey,
      capability: job.capability,
      containsPhi: job.containsPhi,
      destination: (job.destination || {}) as Record<string, unknown>,
      payload: { ...((job.payload || {}) as object), attemptNumber },
    })
    await db.deliveryAttempt.update({
      where: { id: attempt.id },
      data: {
        status: 'succeeded',
        providerStatus: result.providerStatus || result.status,
        externalId: result.externalId || null,
        response: result.response || undefined,
        finishedAt: new Date(),
      },
    })
    return setStatus(
      job.id,
      result.status,
      {
        attemptsCount: attemptNumber,
        lastAttemptAt: new Date(),
        externalId: result.externalId || null,
        retrievalReference: result.retrievalReference || null,
        completedAt: TERMINAL_DELIVERY_STATUSES.has(result.status) ? new Date() : null,
        lastError: null,
      },
      'provider',
      result.providerStatus,
      undefined,
      ['processing'],
    )
  } catch (error: any) {
    if (error instanceof DeliveryPolicyError && error.code === 'STATUS_CHANGED') {
      return db.deliveryJob.findUnique({ where: { id: job.id } })
    }
    const message = error?.message || String(error)
    await db.deliveryAttempt.update({
      where: { id: attempt.id },
      data: { status: 'failed', error: message, finishedAt: new Date() },
    })
    const exhausted = attemptNumber >= job.maxAttempts
    return setStatus(
      job.id,
      exhausted ? 'failed' : 'retry_scheduled',
      {
        attemptsCount: attemptNumber,
        lastAttemptAt: new Date(),
        nextAttemptAt: exhausted ? null : new Date(Date.now() + deliveryBackoffMs(attemptNumber)),
        completedAt: exhausted ? new Date() : null,
        lastError: message,
      },
      'provider',
      message,
      undefined,
      ['processing'],
    )
  }
}

export async function sweepDeliveryJobs(now = new Date(), limit = 25) {
  const staleBefore = new Date(now.getTime() - STALE_PROCESSING_MS)
  await db.deliveryJob.updateMany({
    where: { status: 'processing', updatedAt: { lte: staleBefore } },
    data: { status: 'retry_scheduled', nextAttemptAt: now, lastError: 'Recovered stale processing lease' },
  })
  const jobs = await db.deliveryJob.findMany({
    where: {
      OR: [
        { status: 'queued' },
        { status: 'retry_scheduled', nextAttemptAt: { lte: now } },
      ],
    },
    orderBy: { createdAt: 'asc' },
    take: limit,
    select: { id: true },
  })
  const results = await Promise.all(jobs.map((job: { id: string }) => processDeliveryJob(job.id)))
  return { selected: jobs.length, processed: results.filter(Boolean).length }
}

export async function retryDeliveryJob(jobId: string, userId?: string | null) {
  const job = await db.deliveryJob.findUnique({ where: { id: jobId } })
  if (!job) throw new DeliveryPolicyError('NOT_FOUND', 'Delivery job not found.')
  if (job.status !== 'failed') {
    throw new DeliveryPolicyError('NOT_RETRYABLE', 'Only failed delivery jobs can be retried.')
  }
  return setStatus(jobId, 'queued', { nextAttemptAt: null, completedAt: null, lastError: null }, 'user', 'Manual retry', userId, ['failed'])
}

export async function cancelDeliveryJob(jobId: string, userId?: string | null) {
  const job = await db.deliveryJob.findUnique({ where: { id: jobId } })
  if (!job) throw new DeliveryPolicyError('NOT_FOUND', 'Delivery job not found.')
  if (!CANCELLABLE.has(job.status)) {
    throw new DeliveryPolicyError(
      'NOT_CANCELLABLE',
      job.status === 'processing'
        ? 'A delivery already being processed cannot be cancelled.'
        : 'This delivery job is already in a terminal state.',
    )
  }
  if (job.externalId) {
    const provider = getDeliveryProvider(job.providerId)
    await provider?.cancel?.(job.externalId)
  }
  return setStatus(
    jobId,
    'cancelled',
    { cancelledAt: new Date(), cancelledById: userId || null, completedAt: new Date(), nextAttemptAt: null },
    'user',
    'Cancelled by user',
    userId,
    [job.status],
  )
}

/** Provider webhook hook. Adapters verify signatures before an event reaches state. */
export async function applyVerifiedDeliveryWebhook(
  providerId: string,
  rawBody: string,
  headers: Record<string, string>,
) {
  const provider = getDeliveryProvider(providerId)
  if (!provider) throw new DeliveryPolicyError('PROVIDER_NOT_FOUND', 'Unknown delivery provider.')
  const event = provider.verifyWebhook(rawBody, headers)
  if (!event) throw new DeliveryPolicyError('WEBHOOK_NOT_VERIFIED', 'Delivery webhook verification failed.')
  const job = await db.deliveryJob.findFirst({
    where: { providerId, externalId: event.externalId },
  })
  if (!job) throw new DeliveryPolicyError('NOT_FOUND', 'Delivery job not found.')
  if (job.status === 'cancelled') return job
  return setStatus(
    job.id,
    event.status,
    { completedAt: TERMINAL_DELIVERY_STATUSES.has(event.status) ? new Date() : null },
    'webhook',
    event.detail,
    undefined,
    [job.status],
  )
}
