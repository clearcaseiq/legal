import { describe, it, expect, vi, beforeEach } from 'vitest'

const {
  signatureEnvelopeFindUnique,
  documentEnvelopeFindUnique,
  notifyPlaintiffInApp,
  deliverDirectNotification,
  claimantPhoneForAssessment,
  sendSms,
  recordSignatureNotification,
  emitCaseUpdatedForLead,
} = vi.hoisted(() => ({
  signatureEnvelopeFindUnique: vi.fn(),
  documentEnvelopeFindUnique: vi.fn(),
  notifyPlaintiffInApp: vi.fn(),
  deliverDirectNotification: vi.fn(),
  claimantPhoneForAssessment: vi.fn(),
  sendSms: vi.fn(),
  recordSignatureNotification: vi.fn(),
  emitCaseUpdatedForLead: vi.fn(),
}))

vi.mock('../prisma', () => ({
  prisma: {
    signatureEnvelope: { findUnique: signatureEnvelopeFindUnique },
    documentEnvelope: { findUnique: documentEnvelopeFindUnique },
    attorney: { findUnique: vi.fn() },
  },
}))

vi.mock('../logger', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}))

vi.mock('../app-url', () => ({ webUrl: (p: string) => `https://app.test${p}` }))

vi.mock('../case-notifications', () => ({
  notifyPlaintiffInApp: (...args: unknown[]) => notifyPlaintiffInApp(...args),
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

vi.mock('../realtime', () => ({
  emitCaseUpdatedForLead: (...args: unknown[]) => emitCaseUpdatedForLead(...args),
}))

vi.mock('./signature-notification-outbox', () => ({
  recordSignatureNotification: (...args: unknown[]) => recordSignatureNotification(...args),
  recordBridgeSignatureNotification: vi.fn(),
}))

describe('notifyPlaintiffSignedCopyReady', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    claimantPhoneForAssessment.mockResolvedValue(null)
    notifyPlaintiffInApp.mockResolvedValue(undefined)
    deliverDirectNotification.mockResolvedValue(undefined)
    recordSignatureNotification.mockResolvedValue(undefined)
    emitCaseUpdatedForLead.mockResolvedValue(undefined)
  })

  it('no-ops when envelope is not COMPLETED', async () => {
    signatureEnvelopeFindUnique.mockResolvedValue({
      id: 'sign-1',
      status: 'FINALIZING',
      title: 'Retainer',
      recipients: [],
    })
    const { notifyPlaintiffSignedCopyReady } = await import('./signature-request-notify')
    await notifyPlaintiffSignedCopyReady('sign-1')
    expect(deliverDirectNotification).not.toHaveBeenCalled()
    expect(recordSignatureNotification).not.toHaveBeenCalled()
  })

  it('emails + in-app notifies the plaintiff with a download CTA', async () => {
    signatureEnvelopeFindUnique.mockResolvedValue({
      id: 'sign-1',
      status: 'COMPLETED',
      title: 'Retainer',
      leadId: 'lead-1',
      assessmentId: 'a-1',
      attorneyId: 'att-1',
      documentEnvelopeId: 'doc-1',
      recipients: [{ id: 'rec-1', email: 'pat@example.com', name: 'Pat Plaintiff' }],
    })
    documentEnvelopeFindUnique.mockResolvedValue({
      id: 'doc-1',
      title: 'Retainer agreement',
      signerEmail: 'pat@example.com',
      signerName: 'Pat Plaintiff',
      signingUrl: 'https://app.test/sign/session/tok',
      attorneyId: 'att-1',
      leadId: 'lead-1',
      attorney: { id: 'att-1', name: 'Alex Attorney', email: 'alex@firm.test' },
      lead: {
        assessmentId: 'a-1',
        assessment: { userId: 'user-1', user: { email: 'pat@example.com', firstName: 'Pat' } },
      },
    })

    const { notifyPlaintiffSignedCopyReady } = await import('./signature-request-notify')
    await notifyPlaintiffSignedCopyReady('sign-1')

    expect(notifyPlaintiffInApp).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        eventType: 'signature_signed_copy_ready',
      }),
    )
    expect(deliverDirectNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'email',
        recipient: 'pat@example.com',
        cta: expect.arrayContaining([
          expect.objectContaining({ label: 'Download signed copy', url: 'https://app.test/sign/session/tok' }),
        ]),
      }),
    )
    expect(recordSignatureNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        envelopeId: 'sign-1',
        kind: 'signed_copy_ready',
        channel: 'email',
        status: 'sent',
      }),
    )
    expect(emitCaseUpdatedForLead).toHaveBeenCalledWith('lead-1', 'signature_completed')
  })

  it('queues signed_copy_ready email when delivery fails', async () => {
    signatureEnvelopeFindUnique.mockResolvedValue({
      id: 'sign-2',
      status: 'COMPLETED',
      title: 'HIPAA',
      leadId: 'lead-2',
      assessmentId: 'a-2',
      attorneyId: 'att-1',
      documentEnvelopeId: null,
      recipients: [{ id: 'rec-2', email: 'pat@example.com', name: 'Pat' }],
    })
    deliverDirectNotification.mockRejectedValue(new Error('smtp down'))

    const { notifyPlaintiffSignedCopyReady } = await import('./signature-request-notify')
    await notifyPlaintiffSignedCopyReady('sign-2')

    expect(recordSignatureNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        envelopeId: 'sign-2',
        kind: 'signed_copy_ready',
        channel: 'email',
        status: 'queued',
        error: 'smtp down',
      }),
    )
  })
})
