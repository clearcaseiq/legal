import { beforeEach, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({
  deliveryJob: {
    findUnique: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    findMany: vi.fn(),
  },
  deliveryAttempt: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
  deliveryStatusHistory: { create: vi.fn() },
  $transaction: vi.fn(),
}))

vi.mock('../prisma', () => ({ prisma: db }))
vi.mock('./flags', () => ({ isDeliveryProviderEnabled: vi.fn().mockResolvedValue(true) }))

import {
  applyVerifiedDeliveryWebhook,
  cancelDeliveryJob,
  deliveryBackoffMs,
  enqueueDelivery,
  processDeliveryJob,
  retryDeliveryJob,
  sweepDeliveryJobs,
} from './jobs'
import { getDeliveryProvider } from './providers'

describe('delivery providers and jobs', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    db.$transaction.mockImplementation((fn: (tx: typeof db) => unknown) => fn(db))
  })

  it('declares capabilities and keeps mock network-free', () => {
    const manual = getDeliveryProvider('manual')!.meta()
    const mock = getDeliveryProvider('deterministic_mock')!.meta()
    expect(manual.capabilities).toEqual(expect.arrayContaining(['fax', 'certified_mail', 'tracked_email', 'records_retrieval']))
    expect(manual.automated).toBe(false)
    expect(mock.automated).toBe(true)
  })

  it('rejects webhook payloads that an adapter cannot verify', async () => {
    await expect(applyVerifiedDeliveryWebhook('manual', '{}', {})).rejects.toMatchObject({
      code: 'WEBHOOK_NOT_VERIFIED',
    })
  })

  it('rejects PHI for a non-HIPAA provider', async () => {
    await expect(
      enqueueDelivery({
        assessmentId: 'case-1',
        caseLetterId: 'letter-1',
        providerId: 'deterministic_mock',
        capability: 'tracked_email',
        containsPhi: true,
      }),
    ).rejects.toMatchObject({ code: 'HIPAA_PROVIDER_REQUIRED' })
  })

  it('returns an existing job for the same idempotency key', async () => {
    const existing = { id: 'job-1', idempotencyKey: 'same-key' }
    db.deliveryJob.findUnique.mockResolvedValue(existing)
    const result = await enqueueDelivery({
      assessmentId: 'case-1',
      caseLetterId: 'letter-1',
      providerId: 'manual',
      capability: 'tracked_email',
      idempotencyKey: 'same-key',
    })
    expect(result).toEqual({ job: existing, created: false })
    expect(db.deliveryJob.create).not.toHaveBeenCalled()
  })

  it('backs off exponentially and schedules retry after failure', async () => {
    expect(deliveryBackoffMs(1)).toBe(60_000)
    expect(deliveryBackoffMs(3)).toBe(240_000)
    const job = {
      id: 'job-1',
      providerId: 'deterministic_mock',
      idempotencyKey: 'retry-key',
      capability: 'tracked_email',
      containsPhi: false,
      destination: {},
      payload: { mockFailures: 1 },
      attemptsCount: 0,
      maxAttempts: 3,
    }
    db.deliveryJob.updateMany.mockResolvedValue({ count: 1 })
    db.deliveryJob.findUnique
      .mockResolvedValueOnce(job)
      .mockResolvedValueOnce({ status: 'processing' })
      .mockResolvedValueOnce({ ...job, status: 'retry_scheduled', attemptsCount: 1 })
    db.deliveryAttempt.create.mockResolvedValue({ id: 'attempt-1' })
    db.deliveryJob.update.mockImplementation(({ data }: any) => ({ ...job, ...data }))
    const result = await processDeliveryJob(job.id)
    expect(result.status).toBe('retry_scheduled')
    expect(result.attemptsCount).toBe(1)
    expect(db.deliveryAttempt.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'failed' }) }),
    )
  })

  it('moves an exhausted job to terminal failure', async () => {
    const job = {
      id: 'job-terminal',
      providerId: 'deterministic_mock',
      idempotencyKey: 'terminal-key',
      capability: 'fax',
      containsPhi: false,
      destination: {},
      payload: { mockFailures: 5 },
      attemptsCount: 1,
      maxAttempts: 2,
    }
    db.deliveryJob.updateMany.mockResolvedValue({ count: 1 })
    db.deliveryJob.findUnique
      .mockResolvedValueOnce(job)
      .mockResolvedValueOnce({ status: 'processing' })
      .mockResolvedValueOnce({ ...job, status: 'failed', attemptsCount: 2, nextAttemptAt: null })
    db.deliveryAttempt.create.mockResolvedValue({ id: 'attempt-terminal' })
    db.deliveryJob.update.mockImplementation(({ data }: any) => ({ ...job, ...data }))
    await expect(processDeliveryJob(job.id)).resolves.toMatchObject({
      status: 'failed',
      attemptsCount: 2,
      nextAttemptAt: null,
    })
  })

  it('allows retry only from terminal failure', async () => {
    db.deliveryJob.findUnique.mockResolvedValueOnce({ id: 'job-1', status: 'delivered' })
    await expect(retryDeliveryJob('job-1')).rejects.toMatchObject({ code: 'NOT_RETRYABLE' })

    db.deliveryJob.findUnique
      .mockResolvedValueOnce({ id: 'job-2', status: 'failed' })
      .mockResolvedValueOnce({ status: 'failed' })
      .mockResolvedValueOnce({ id: 'job-2', status: 'queued' })
    await expect(retryDeliveryJob('job-2')).resolves.toMatchObject({ status: 'queued' })
  })

  it('rejects cancellation once processing has started', async () => {
    db.deliveryJob.findUnique.mockResolvedValue({ id: 'job-processing', status: 'processing' })
    await expect(cancelDeliveryJob('job-processing')).rejects.toMatchObject({ code: 'NOT_CANCELLABLE' })
  })

  it('wins cancellation only through a conditional status update', async () => {
    db.deliveryJob.findUnique
      .mockResolvedValueOnce({ id: 'job-queued', status: 'queued', externalId: null })
      .mockResolvedValueOnce({ status: 'queued' })
      .mockResolvedValueOnce({ id: 'job-queued', status: 'cancelled' })
    db.deliveryJob.updateMany.mockResolvedValue({ count: 1 })
    await expect(cancelDeliveryJob('job-queued', 'user-1')).resolves.toMatchObject({ status: 'cancelled' })
    expect(db.deliveryJob.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'job-queued', status: 'queued' } }),
    )
  })

  it('recovers stale processing leases before sweeping retries', async () => {
    db.deliveryJob.updateMany.mockResolvedValue({ count: 1 })
    db.deliveryJob.findMany.mockResolvedValue([])
    const now = new Date('2026-12-14T12:00:00.000Z')
    await expect(sweepDeliveryJobs(now)).resolves.toEqual({ selected: 0, processed: 0 })
    expect(db.deliveryJob.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: 'processing', updatedAt: { lte: expect.any(Date) } },
        data: expect.objectContaining({ status: 'retry_scheduled' }),
      }),
    )
  })

  it('continues attempt numbering after a worker crash', async () => {
    const job = {
      id: 'job-recovered',
      providerId: 'deterministic_mock',
      idempotencyKey: 'recovered-key',
      capability: 'fax',
      containsPhi: false,
      destination: {},
      payload: {},
      attemptsCount: 0,
      maxAttempts: 3,
    }
    db.deliveryJob.updateMany.mockResolvedValue({ count: 1 })
    db.deliveryJob.findUnique
      .mockResolvedValueOnce(job)
      .mockResolvedValueOnce({ status: 'processing' })
      .mockResolvedValueOnce({ ...job, status: 'delivered', attemptsCount: 2 })
    db.deliveryAttempt.findFirst.mockResolvedValue({ attemptNumber: 1 })
    db.deliveryAttempt.create.mockResolvedValue({ id: 'attempt-2' })
    db.deliveryJob.update.mockImplementation(({ data }: any) => ({ ...job, ...data }))

    await expect(processDeliveryJob(job.id)).resolves.toMatchObject({ status: 'delivered', attemptsCount: 2 })
    expect(db.deliveryAttempt.create).toHaveBeenCalledWith({
      data: { deliveryJobId: job.id, attemptNumber: 2, status: 'started' },
    })
  })
})
