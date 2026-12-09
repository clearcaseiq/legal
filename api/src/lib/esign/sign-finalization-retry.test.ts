import { describe, it, expect, vi, beforeEach } from 'vitest'

const {
  jobFindUnique,
  jobFindFirst,
  jobUpdate,
  envelopeFindFirst,
  envelopeFindUniqueOrThrow,
  envelopeFindUnique,
  envelopeUpdate,
  fieldValueFindMany,
  documentDeleteMany,
  certificateDeleteMany,
  documentCreate,
  certificateCreate,
  retainerUpdateMany,
  appendSignatureEvent,
  notifyAttorneyInApp,
  deliverDirectNotification,
  signatureNotificationCreate,
  attorneyFindUnique,
} = vi.hoisted(() => ({
  jobFindUnique: vi.fn(),
  jobFindFirst: vi.fn(),
  jobUpdate: vi.fn(),
  envelopeFindFirst: vi.fn(),
  envelopeFindUniqueOrThrow: vi.fn(),
  envelopeFindUnique: vi.fn(),
  envelopeUpdate: vi.fn(),
  fieldValueFindMany: vi.fn(),
  documentDeleteMany: vi.fn(async () => ({ count: 0 })),
  certificateDeleteMany: vi.fn(async () => ({ count: 0 })),
  documentCreate: vi.fn(async (args: any) => args.data),
  certificateCreate: vi.fn(async (args: any) => args.data),
  retainerUpdateMany: vi.fn(async () => ({ count: 0 })),
  appendSignatureEvent: vi.fn(async () => undefined),
  notifyAttorneyInApp: vi.fn(async () => true),
  deliverDirectNotification: vi.fn(async () => undefined),
  signatureNotificationCreate: vi.fn(async () => ({})),
  attorneyFindUnique: vi.fn(async () => ({ email: 'atty@firm.test' })),
}))

vi.mock('../prisma', () => ({
  prisma: {
    signatureFinalizationJob: {
      findUnique: jobFindUnique,
      findFirst: jobFindFirst,
      update: jobUpdate,
    },
    signatureEnvelope: {
      findFirst: envelopeFindFirst,
      findUniqueOrThrow: envelopeFindUniqueOrThrow,
      findUnique: envelopeFindUnique,
      update: envelopeUpdate,
    },
    signatureFieldValue: { findMany: fieldValueFindMany },
    signatureDocument: {
      deleteMany: documentDeleteMany,
      create: documentCreate,
    },
    signatureCertificate: {
      deleteMany: certificateDeleteMany,
      create: certificateCreate,
    },
    signatureNotification: { create: signatureNotificationCreate, update: vi.fn() },
    retainerAgreement: { updateMany: retainerUpdateMany },
    documentEnvelope: { update: vi.fn(async () => ({})), findUnique: vi.fn(async () => null) },
    attorney: { findUnique: attorneyFindUnique },
  },
}))

vi.mock('../object-storage', () => ({
  persistUpload: vi.fn(async () => undefined),
  ensureLocalCopy: vi.fn(async () => false),
}))

vi.mock('./signature-events', () => ({
  appendSignatureEvent: (...args: unknown[]) => appendSignatureEvent(...args),
}))

vi.mock('../logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}))

vi.mock('../platform-notifications', () => ({
  deliverDirectNotification: (...args: unknown[]) => deliverDirectNotification(...args),
}))

vi.mock('../case-notifications', () => ({
  notifyAttorneyInApp: (...args: unknown[]) => notifyAttorneyInApp(...args),
  notifyPlaintiffInApp: vi.fn(async () => true),
}))

vi.mock('../app-url', () => ({ webUrl: (p: string) => `https://app.test${p}` }))

describe('Sign finalization failure / retry', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    jobUpdate.mockImplementation(async (args: any) => {
      const prev = (await jobFindUnique(args.where)) || { attemptCount: 0 }
      const nextAttempt =
        args.data?.attemptCount && typeof args.data.attemptCount === 'object' && 'increment' in args.data.attemptCount
          ? Number(prev.attemptCount || 0) + Number(args.data.attemptCount.increment || 1)
          : typeof args.data?.attemptCount === 'number'
            ? args.data.attemptCount
            : Number(prev.attemptCount || 0)
      return {
        id: args.where.id,
        envelopeId: prev.envelopeId,
        attemptCount: nextAttempt,
        status: args.data?.status || prev.status,
        lastError: args.data?.lastError ?? prev.lastError ?? null,
        availableAt: args.data?.availableAt,
      }
    })
  })

  it('marks FINALIZATION_FAILED and failed job when frozen PDF is missing', async () => {
    jobFindUnique.mockResolvedValue({
      id: 'job_1',
      envelopeId: 'env_1',
      status: 'queued',
      attemptCount: 0,
    })
    envelopeFindUniqueOrThrow.mockResolvedValue({
      id: 'env_1',
      lawFirmId: 'firm_1',
      title: 'Retainer',
      documentEnvelopeId: null,
      documents: [],
      fields: [],
      recipients: [],
      consents: [],
    })
    envelopeFindUnique.mockResolvedValue({
      id: 'env_1',
      title: 'Retainer',
      leadId: 'lead_1',
      attorneyId: 'atty_1',
      assessmentId: null,
      documentEnvelopeId: null,
    })
    fieldValueFindMany.mockResolvedValue([])

    const { runSignFinalizationJob } = await import('./sign-envelope-service')
    const result = await runSignFinalizationJob('job_1')
    expect(result).toBe('failed')
    expect(envelopeUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'env_1' },
        data: { status: 'FINALIZATION_FAILED' },
      }),
    )
    expect(jobUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'failed' }),
      }),
    )
    expect(appendSignatureEvent).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'FINALIZATION_FAILED' }),
    )
    expect(notifyAttorneyInApp).toHaveBeenCalledWith(
      expect.objectContaining({
        attorneyId: 'atty_1',
        eventType: 'signature_finalization_failed',
        leadId: 'lead_1',
      }),
    )
    expect(deliverDirectNotification).toHaveBeenCalled()
    expect(signatureNotificationCreate).toHaveBeenCalled()
  })

  it('marks job dead after max attempts', async () => {
    jobFindUnique.mockResolvedValue({
      id: 'job_dead',
      envelopeId: 'env_dead',
      status: 'failed',
      attemptCount: 4,
    })
    envelopeFindUniqueOrThrow.mockResolvedValue({
      id: 'env_dead',
      lawFirmId: 'firm_1',
      title: 'Retainer',
      documentEnvelopeId: null,
      documents: [],
      fields: [],
      recipients: [],
      consents: [],
    })
    envelopeFindUnique.mockResolvedValue({
      id: 'env_dead',
      title: 'Retainer',
      leadId: 'lead_1',
      attorneyId: 'atty_1',
      assessmentId: null,
      documentEnvelopeId: null,
    })
    fieldValueFindMany.mockResolvedValue([])

    const { runSignFinalizationJob } = await import('./sign-envelope-service')
    const result = await runSignFinalizationJob('job_dead')
    expect(result).toBe('dead')
    expect(jobUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'dead' }),
      }),
    )
    expect(notifyAttorneyInApp).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'signature_finalization_failed',
        subject: expect.stringMatching(/permanently failed/i),
      }),
    )
  })

  it('retrySignFinalization requeues and rejects non-failed statuses', async () => {
    envelopeFindFirst.mockResolvedValueOnce({ id: 'env_ok', status: 'SENT' })
    const { retrySignFinalization, SignEnvelopeError } = await import('./sign-envelope-service')
    await expect(retrySignFinalization({ envelopeId: 'env_ok', lawFirmId: 'firm_1' })).rejects.toBeInstanceOf(
      SignEnvelopeError,
    )

    envelopeFindFirst.mockResolvedValueOnce({ id: 'env_fail', status: 'FINALIZATION_FAILED' })
    jobFindFirst.mockResolvedValueOnce({
      id: 'job_retry',
      envelopeId: 'env_fail',
      status: 'failed',
      attemptCount: 3,
    })
    jobFindUnique.mockResolvedValue({
      id: 'job_retry',
      envelopeId: 'env_fail',
      status: 'queued',
      attemptCount: 0,
    })
    envelopeFindUniqueOrThrow.mockResolvedValue({
      id: 'env_fail',
      lawFirmId: 'firm_1',
      title: 'Retainer',
      documentEnvelopeId: null,
      documents: [],
      fields: [],
      recipients: [],
      consents: [],
    })
    fieldValueFindMany.mockResolvedValue([])

    const result = await retrySignFinalization({ envelopeId: 'env_fail', lawFirmId: 'firm_1' })
    expect(result.ok).toBe(true)
    expect(['failed', 'dead', 'succeeded']).toContain(result.result)
    expect(jobUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'job_retry' },
        data: expect.objectContaining({ status: 'queued', attemptCount: 0 }),
      }),
    )
    expect(envelopeUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'env_fail' },
        data: { status: 'FINALIZING' },
      }),
    )
  })
})
