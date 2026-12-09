import { describe, it, expect, vi, beforeEach } from 'vitest'

const {
  envelopeFindMany,
  notificationFindFirst,
  documentFindUnique,
  sendReminder,
  recordSignatureNotification,
  appendSignatureEvent,
} = vi.hoisted(() => ({
  envelopeFindMany: vi.fn(),
  notificationFindFirst: vi.fn(),
  documentFindUnique: vi.fn(),
  sendReminder: vi.fn(),
  recordSignatureNotification: vi.fn(),
  appendSignatureEvent: vi.fn(),
}))

vi.mock('../prisma', () => ({
  prisma: {
    signatureEnvelope: { findMany: envelopeFindMany },
    signatureNotification: { findFirst: notificationFindFirst },
    documentEnvelope: { findUnique: documentFindUnique },
  },
}))

vi.mock('../logger', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}))

vi.mock('../app-url', () => ({ webUrl: (p: string) => `https://app.test${p}` }))

vi.mock('./signature-events', () => ({
  appendSignatureEvent: (...args: unknown[]) => appendSignatureEvent(...args),
}))

vi.mock('./signature-notification-outbox', () => ({
  recordSignatureNotification: (...args: unknown[]) => recordSignatureNotification(...args),
}))

vi.mock('./index', () => ({
  getESignatureProvider: () => ({ id: 'clearcaseiq_sign', sendReminder }),
}))

vi.mock('./clearcaseiq-sign', () => ({
  allocateClearCaseIqSignEnvelopeId: vi.fn(),
  assertClearCaseIqSignDocumentAllowed: vi.fn(),
}))
vi.mock('./clearcaseiq-sign-flags', () => ({
  isClearCaseIqSignHipaaEnabled: vi.fn(),
  isClearCaseIqSignRetainersEnabled: vi.fn(),
}))
vi.mock('./milestone-gate', () => ({ isWorkstreamBDocumentType: vi.fn() }))
vi.mock('./signature-fields', () => ({ requiresCountersign: vi.fn() }))
vi.mock('./sign-data-mapping', () => ({
  resolveSignDataMappings: vi.fn(),
  isApprovedSignMappingKey: vi.fn(),
}))
vi.mock('./document-envelope-bridge', () => ({
  upsertBridgeDocumentEnvelope: vi.fn(),
  linkSignatureEnvelopeBridge: vi.fn(),
}))
vi.mock('./signature-request-notify', () => ({ notifyPlaintiffSignatureRequested: vi.fn() }))

describe('remindOpenSignEnvelopes', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    appendSignatureEvent.mockResolvedValue({ id: 'e1', eventHash: 'h' })
    recordSignatureNotification.mockResolvedValue(undefined)
  })

  it('sends one auto email reminder and records deduped outbox row', async () => {
    envelopeFindMany.mockResolvedValue([
      { id: 'sign-1', lawFirmId: 'firm-1', documentEnvelopeId: 'doc-1' },
    ])
    notificationFindFirst.mockResolvedValue(null)
    documentFindUnique.mockResolvedValue({
      externalEnvelopeId: 'ext-1',
      provider: 'clearcaseiq_sign',
    })
    sendReminder.mockResolvedValue(undefined)

    const { remindOpenSignEnvelopes } = await import('./sign-envelope-service')
    const result = await remindOpenSignEnvelopes()

    expect(sendReminder).toHaveBeenCalledWith('ext-1')
    expect(recordSignatureNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        envelopeId: 'sign-1',
        channel: 'email',
        kind: 'reminder',
        status: 'sent',
        dedupeKey: 'auto-reminder:sign-1',
      }),
    )
    expect(result).toEqual({ scanned: 1, reminded: 1, skipped: 0 })
  })

  it('skips envelopes that already received an auto reminder', async () => {
    envelopeFindMany.mockResolvedValue([
      { id: 'sign-2', lawFirmId: 'firm-1', documentEnvelopeId: 'doc-2' },
    ])
    notificationFindFirst.mockResolvedValue({ id: 'n-prior' })

    const { remindOpenSignEnvelopes } = await import('./sign-envelope-service')
    const result = await remindOpenSignEnvelopes()

    expect(sendReminder).not.toHaveBeenCalled()
    expect(result).toEqual({ scanned: 1, reminded: 0, skipped: 1 })
  })

  it('queues failed auto reminders for outbox retry', async () => {
    envelopeFindMany.mockResolvedValue([
      { id: 'sign-3', lawFirmId: 'firm-1', documentEnvelopeId: 'doc-3' },
    ])
    notificationFindFirst.mockResolvedValue(null)
    documentFindUnique.mockResolvedValue({
      externalEnvelopeId: 'ext-3',
      provider: 'clearcaseiq_sign',
    })
    sendReminder.mockRejectedValue(new Error('provider down'))

    const { remindOpenSignEnvelopes } = await import('./sign-envelope-service')
    const result = await remindOpenSignEnvelopes()

    expect(recordSignatureNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        envelopeId: 'sign-3',
        status: 'queued',
        error: 'provider down',
        dedupeKey: 'auto-reminder:sign-3',
      }),
    )
    expect(result).toEqual({ scanned: 1, reminded: 0, skipped: 1 })
  })
})
