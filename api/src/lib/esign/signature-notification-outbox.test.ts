import { describe, it, expect, vi, beforeEach } from 'vitest'

const {
  findMany,
  update,
  create,
  findFirst,
  notifyPlaintiff,
  notifySignedCopyReady,
  notifyCountersign,
  documentEnvelopeFindUnique,
  lawFirmFindUnique,
  leadFindUnique,
  textEnvelopeToClient,
  sendReminder,
  redeliverLifecycle,
  redeliverAuth,
  redeliverSignedCopy,
} = vi.hoisted(() => ({
  findMany: vi.fn(),
  update: vi.fn(),
  create: vi.fn(),
  findFirst: vi.fn(),
  notifyPlaintiff: vi.fn(),
  notifySignedCopyReady: vi.fn(),
  notifyCountersign: vi.fn(),
  documentEnvelopeFindUnique: vi.fn(),
  lawFirmFindUnique: vi.fn(),
  leadFindUnique: vi.fn(),
  textEnvelopeToClient: vi.fn(),
  sendReminder: vi.fn(),
  redeliverLifecycle: vi.fn(),
  redeliverAuth: vi.fn(),
  redeliverSignedCopy: vi.fn(),
}))

vi.mock('../prisma', () => ({
  prisma: {
    signatureNotification: { findMany, update, create },
    signatureEnvelope: { findFirst },
    documentEnvelope: { findUnique: documentEnvelopeFindUnique },
    lawFirm: { findUnique: lawFirmFindUnique },
    leadSubmission: { findUnique: leadFindUnique },
  },
}))

vi.mock('../logger', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}))

vi.mock('./signature-request-notify', () => ({
  notifyPlaintiffSignatureRequested: (...args: unknown[]) => notifyPlaintiff(...args),
  notifyPlaintiffSignedCopyReady: (...args: unknown[]) => notifySignedCopyReady(...args),
  redeliverSignedCopyReadyChannel: (...args: unknown[]) => redeliverSignedCopy(...args),
}))

vi.mock('./countersign', () => ({
  notifyCountersignerClientSigned: (...args: unknown[]) => notifyCountersign(...args),
}))

vi.mock('../client-packet', () => ({
  textEnvelopeToClient: (...args: unknown[]) => textEnvelopeToClient(...args),
}))

vi.mock('./index', () => ({
  getESignatureProvider: () => ({ id: 'clearcaseiq_sign', sendReminder }),
}))

vi.mock('./sign-envelope-service', () => ({
  redeliverSignLifecycleChannel: (...args: unknown[]) => redeliverLifecycle(...args),
  redeliverAuthorizationOutcomeChannel: (...args: unknown[]) => redeliverAuth(...args),
}))

describe('processQueuedSignatureNotifications', () => {
  beforeEach(() => {
    findMany.mockReset()
    update.mockReset()
    create.mockReset()
    findFirst.mockReset()
    notifyPlaintiff.mockReset()
    notifySignedCopyReady.mockReset()
    notifyCountersign.mockReset()
    documentEnvelopeFindUnique.mockReset()
    lawFirmFindUnique.mockReset()
    leadFindUnique.mockReset()
    textEnvelopeToClient.mockReset()
    sendReminder.mockReset()
    redeliverLifecycle.mockReset()
    redeliverAuth.mockReset()
    redeliverSignedCopy.mockReset()
  })

  it('re-dispatches queued completed authorization emails', async () => {
    findMany.mockResolvedValue([
      {
        id: 'n-done',
        kind: 'completed',
        channel: 'email',
        dedupeKey: 'completed:sign-c:attorney:email',
        attemptCount: 1,
        envelope: { id: 'sign-c', documentEnvelopeId: 'doc-c', status: 'COMPLETED' },
      },
    ])
    redeliverAuth.mockResolvedValue(undefined)
    update.mockResolvedValue({})

    const { processQueuedSignatureNotifications } = await import('./signature-notification-outbox')
    const result = await processQueuedSignatureNotifications()
    expect(redeliverAuth).toHaveBeenCalledWith({
      envelopeId: 'sign-c',
      kind: 'completed',
    })
    expect(result).toEqual({ scanned: 1, sent: 1, failed: 0 })
  })

  it('re-dispatches queued voided lifecycle emails', async () => {
    findMany.mockResolvedValue([
      {
        id: 'n-void',
        kind: 'voided',
        channel: 'email',
        dedupeKey: 'voided:sign-v:attorney:email',
        attemptCount: 1,
        envelope: { id: 'sign-v', documentEnvelopeId: 'doc-v', status: 'VOIDED' },
      },
    ])
    redeliverLifecycle.mockResolvedValue(undefined)
    update.mockResolvedValue({})

    const { processQueuedSignatureNotifications } = await import('./signature-notification-outbox')
    const result = await processQueuedSignatureNotifications()
    expect(redeliverLifecycle).toHaveBeenCalledWith({
      envelopeId: 'sign-v',
      kind: 'voided',
      channel: 'email',
      dedupeKey: 'voided:sign-v:attorney:email',
    })
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'n-void' },
        data: expect.objectContaining({ status: 'sent' }),
      }),
    )
    expect(result).toEqual({ scanned: 1, sent: 1, failed: 0 })
  })

  it('re-dispatches queued sent notifications and marks them sent', async () => {
    findMany.mockResolvedValue([
      {
        id: 'n1',
        kind: 'sent',
        attemptCount: 1,
        envelope: { id: 'sign-1', documentEnvelopeId: 'doc-1', status: 'SENT' },
      },
    ])
    notifyPlaintiff.mockResolvedValue(undefined)
    update.mockResolvedValue({})

    const { processQueuedSignatureNotifications } = await import('./signature-notification-outbox')
    const result = await processQueuedSignatureNotifications()
    expect(notifyPlaintiff).toHaveBeenCalledWith(['doc-1'])
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'n1' },
        data: expect.objectContaining({ status: 'sent' }),
      }),
    )
    expect(result).toEqual({ scanned: 1, sent: 1, failed: 0 })
  })

  it('re-dispatches queued countersign_needed notifications', async () => {
    findMany.mockResolvedValue([
      {
        id: 'n3',
        kind: 'countersign_needed',
        attemptCount: 0,
        envelope: { id: 'sign-3', documentEnvelopeId: 'doc-3', status: 'IN_PROGRESS' },
      },
    ])
    notifyCountersign.mockResolvedValue(undefined)
    update.mockResolvedValue({})

    const { processQueuedSignatureNotifications } = await import('./signature-notification-outbox')
    const result = await processQueuedSignatureNotifications()
    expect(notifyCountersign).toHaveBeenCalledWith('doc-3')
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'n3' },
        data: expect.objectContaining({ status: 'sent' }),
      }),
    )
    expect(result).toEqual({ scanned: 1, sent: 1, failed: 0 })
  })

  it('re-dispatches queued signed_copy_ready notifications per channel', async () => {
    findMany.mockResolvedValue([
      {
        id: 'n5',
        kind: 'signed_copy_ready',
        channel: 'email',
        attemptCount: 0,
        envelope: { id: 'sign-5', documentEnvelopeId: 'doc-5', status: 'COMPLETED' },
      },
    ])
    redeliverSignedCopy.mockResolvedValue(undefined)
    update.mockResolvedValue({})

    const { processQueuedSignatureNotifications } = await import('./signature-notification-outbox')
    const result = await processQueuedSignatureNotifications()
    expect(redeliverSignedCopy).toHaveBeenCalledWith({ envelopeId: 'sign-5', channel: 'email' })
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'n5' },
        data: expect.objectContaining({ status: 'sent' }),
      }),
    )
    expect(result).toEqual({ scanned: 1, sent: 1, failed: 0 })
  })

  it('re-dispatches queued email reminders via provider.sendReminder', async () => {
    findMany.mockResolvedValue([
      {
        id: 'n4',
        kind: 'reminder',
        channel: 'email',
        attemptCount: 0,
        envelope: {
          id: 'sign-4',
          documentEnvelopeId: 'doc-4',
          lawFirmId: 'firm-1',
          leadId: 'lead-1',
          assessmentId: 'a-1',
          status: 'SENT',
        },
      },
    ])
    documentEnvelopeFindUnique.mockResolvedValue({
      externalEnvelopeId: 'ext-4',
      provider: 'clearcaseiq_sign',
      leadId: 'lead-1',
    })
    sendReminder.mockResolvedValue(undefined)
    update.mockResolvedValue({})

    const { processQueuedSignatureNotifications } = await import('./signature-notification-outbox')
    const result = await processQueuedSignatureNotifications()
    expect(sendReminder).toHaveBeenCalledWith('ext-4')
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'n4' },
        data: expect.objectContaining({ status: 'sent' }),
      }),
    )
    expect(result).toEqual({ scanned: 1, sent: 1, failed: 0 })
  })

  it('re-dispatches queued SMS reminders via textEnvelopeToClient', async () => {
    findMany.mockResolvedValue([
      {
        id: 'n5',
        kind: 'reminder',
        channel: 'sms',
        attemptCount: 1,
        envelope: {
          id: 'sign-5',
          documentEnvelopeId: 'doc-5',
          lawFirmId: 'firm-1',
          leadId: 'lead-5',
          assessmentId: 'a-5',
          status: 'SENT',
        },
      },
    ])
    documentEnvelopeFindUnique.mockResolvedValue({
      externalEnvelopeId: 'ext-5',
      provider: 'clearcaseiq_sign',
      leadId: 'lead-5',
    })
    lawFirmFindUnique.mockResolvedValue({ name: 'Test Firm' })
    textEnvelopeToClient.mockResolvedValue({ ok: true, deliveredTo: '+15551212' })
    update.mockResolvedValue({})

    const { processQueuedSignatureNotifications } = await import('./signature-notification-outbox')
    const result = await processQueuedSignatureNotifications()
    expect(textEnvelopeToClient).toHaveBeenCalledWith(
      expect.objectContaining({
        leadId: 'lead-5',
        assessmentId: 'a-5',
        envelopeId: 'doc-5',
        reminder: true,
      }),
    )
    expect(result).toEqual({ scanned: 1, sent: 1, failed: 0 })
  })

  it('marks unknown kinds failed after max attempts', async () => {
    findMany.mockResolvedValue([
      {
        id: 'n2',
        kind: 'weird',
        attemptCount: 4,
        envelope: { id: 'sign-2', documentEnvelopeId: 'doc-2', status: 'SENT' },
      },
    ])
    update.mockResolvedValue({})

    const { processQueuedSignatureNotifications } = await import('./signature-notification-outbox')
    const result = await processQueuedSignatureNotifications()
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'n2' },
        data: expect.objectContaining({ status: 'failed', attemptCount: 5 }),
      }),
    )
    expect(result.failed).toBe(1)
  })
})
