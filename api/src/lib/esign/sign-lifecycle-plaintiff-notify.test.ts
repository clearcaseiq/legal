import { describe, it, expect, vi, beforeEach } from 'vitest'

const {
  envelopeFindUnique,
  recipientFindFirst,
  assessmentFindUnique,
  attorneyFindUnique,
  notifyPlaintiffInApp,
  notifyAttorneyInApp,
  deliverDirectNotification,
  claimantPhoneForAssessment,
  sendSms,
  recordSignatureNotification,
} = vi.hoisted(() => ({
  envelopeFindUnique: vi.fn(),
  recipientFindFirst: vi.fn(),
  assessmentFindUnique: vi.fn(),
  attorneyFindUnique: vi.fn(),
  notifyPlaintiffInApp: vi.fn(),
  notifyAttorneyInApp: vi.fn(),
  deliverDirectNotification: vi.fn(),
  claimantPhoneForAssessment: vi.fn(),
  sendSms: vi.fn(),
  recordSignatureNotification: vi.fn(),
}))

vi.mock('../prisma', () => ({
  prisma: {
    signatureEnvelope: { findUnique: envelopeFindUnique },
    signatureRecipient: { findFirst: recipientFindFirst },
    assessment: { findUnique: assessmentFindUnique },
    attorney: { findUnique: attorneyFindUnique },
    documentEnvelope: { findUnique: vi.fn() },
  },
}))

vi.mock('../logger', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}))

vi.mock('../app-url', () => ({ webUrl: (p: string) => `https://app.test${p}` }))

vi.mock('../case-notifications', () => ({
  notifyPlaintiffInApp: (...args: unknown[]) => notifyPlaintiffInApp(...args),
  notifyAttorneyInApp: (...args: unknown[]) => notifyAttorneyInApp(...args),
}))

vi.mock('../platform-notifications', () => ({
  deliverDirectNotification: (...args: unknown[]) => deliverDirectNotification(...args),
}))

vi.mock('../case-phone-binding', () => ({
  claimantPhoneForAssessment: (...args: unknown[]) => claimantPhoneForAssessment(...args),
}))

vi.mock('../sms', () => ({
  sendSms: (...args: unknown[]) => sendSms(...args),
}))

vi.mock('./signature-notification-outbox', () => ({
  recordSignatureNotification: (...args: unknown[]) => recordSignatureNotification(...args),
}))

vi.mock('./signature-events', () => ({
  appendSignatureEvent: vi.fn(),
}))

describe('notifySignEnvelopeLifecycle plaintiff channels', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    envelopeFindUnique.mockResolvedValue({
      id: 'env-1',
      title: 'Retainer',
      leadId: 'lead-1',
      attorneyId: 'att-1',
      assessmentId: 'a-1',
      documentEnvelopeId: null,
    })
    attorneyFindUnique.mockResolvedValue({ name: 'Alex Attorney', email: 'alex@firm.test' })
    assessmentFindUnique.mockResolvedValue({
      userId: 'user-1',
      user: { email: 'pat@example.com', firstName: 'Pat' },
    })
    recipientFindFirst.mockResolvedValue({ email: 'pat@example.com', name: 'Pat Plaintiff' })
    notifyPlaintiffInApp.mockResolvedValue(undefined)
    notifyAttorneyInApp.mockResolvedValue(undefined)
    deliverDirectNotification.mockResolvedValue(undefined)
    claimantPhoneForAssessment.mockResolvedValue('+15551212')
    sendSms.mockResolvedValue(undefined)
    recordSignatureNotification.mockResolvedValue(undefined)
  })

  it('emails attorney + plaintiff and texts the plaintiff on void', async () => {
    const { notifySignEnvelopeLifecycle } = await import('./sign-envelope-service')
    await notifySignEnvelopeLifecycle({ envelopeId: 'env-1', kind: 'voided', reason: 'wrong email' })

    expect(notifyAttorneyInApp).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'signature_voided', attorneyId: 'att-1' }),
    )
    expect(notifyPlaintiffInApp).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'signature_voided', userId: 'user-1' }),
    )
    expect(deliverDirectNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'email',
        recipient: 'alex@firm.test',
        role: 'attorney',
        subject: expect.stringMatching(/voided/i),
      }),
    )
    expect(deliverDirectNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'email',
        recipient: 'pat@example.com',
        role: 'plaintiff',
        subject: expect.stringMatching(/voided/i),
      }),
    )
    expect(sendSms).toHaveBeenCalledWith(
      '+15551212',
      expect.stringMatching(/voided/i),
    )
    expect(recordSignatureNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'voided',
        channel: 'email',
        status: 'sent',
        dedupeKey: 'voided:env-1:attorney:email',
      }),
    )
    expect(recordSignatureNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'voided',
        channel: 'email',
        status: 'sent',
        dedupeKey: 'voided:env-1:plaintiff:email',
      }),
    )
    expect(recordSignatureNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'voided',
        channel: 'sms',
        status: 'sent',
        dedupeKey: 'voided:env-1:plaintiff:sms',
      }),
    )
  })

  it('queues failed attorney email for outbox retry', async () => {
    deliverDirectNotification
      .mockRejectedValueOnce(new Error('smtp down'))
      .mockResolvedValue(undefined)

    const { notifySignEnvelopeLifecycle } = await import('./sign-envelope-service')
    await notifySignEnvelopeLifecycle({ envelopeId: 'env-1', kind: 'expired' })

    expect(recordSignatureNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'expired',
        channel: 'email',
        status: 'queued',
        error: 'smtp down',
        dedupeKey: 'expired:env-1:attorney:email',
      }),
    )
    expect(recordSignatureNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'expired',
        channel: 'email',
        status: 'sent',
        dedupeKey: 'expired:env-1:plaintiff:email',
      }),
    )
  })
})
