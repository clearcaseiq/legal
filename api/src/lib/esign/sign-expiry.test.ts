import { describe, it, expect, vi, beforeEach } from 'vitest'

const signatureEnvelope = vi.hoisted(() => ({
  findMany: vi.fn(async () => []),
  update: vi.fn(async () => ({})),
}))
const signatureSession = vi.hoisted(() => ({
  updateMany: vi.fn(async () => ({ count: 0 })),
}))
const signatureRecipient = vi.hoisted(() => ({
  updateMany: vi.fn(async () => ({ count: 0 })),
}))
const signatureNotification = vi.hoisted(() => ({
  create: vi.fn(async () => ({})),
  update: vi.fn(async () => ({})),
}))
const retainerAgreement = vi.hoisted(() => ({
  updateMany: vi.fn(async () => ({ count: 0 })),
}))
const documentEnvelope = vi.hoisted(() => ({
  update: vi.fn(async () => ({})),
  findUnique: vi.fn(async () => null),
}))
const signatureEvent = vi.hoisted(() => ({
  findFirst: vi.fn(async () => null),
  create: vi.fn(async () => ({ id: 'evt', eventHash: 'abc' })),
}))
const signatureEnvelopeFindUnique = vi.hoisted(() => vi.fn(async () => null))
const assessmentFindUnique = vi.hoisted(() => vi.fn(async () => null))
const attorneyFindUnique = vi.hoisted(() => vi.fn(async () => null))
const recipientFindFirst = vi.hoisted(() => vi.fn(async () => null))
const notifyAttorneyInApp = vi.hoisted(() => vi.fn(async () => true))
const notifyPlaintiffInApp = vi.hoisted(() => vi.fn(async () => true))
const deliverDirectNotification = vi.hoisted(() => vi.fn(async () => undefined))

vi.mock('../prisma', () => ({
  prisma: {
    signatureEnvelope: {
      ...signatureEnvelope,
      findUnique: signatureEnvelopeFindUnique,
    },
    signatureSession,
    signatureRecipient: { ...signatureRecipient, findFirst: recipientFindFirst },
    signatureNotification,
    retainerAgreement,
    documentEnvelope,
    signatureEvent,
    assessment: { findUnique: assessmentFindUnique },
    attorney: { findUnique: attorneyFindUnique },
  },
}))

vi.mock('../case-notifications', () => ({
  notifyAttorneyInApp: (...args: unknown[]) => notifyAttorneyInApp(...args),
  notifyPlaintiffInApp: (...args: unknown[]) => notifyPlaintiffInApp(...args),
}))

vi.mock('../platform-notifications', () => ({
  deliverDirectNotification: (...args: unknown[]) => deliverDirectNotification(...args),
}))

vi.mock('../app-url', () => ({ webUrl: (p: string) => `https://app.test${p}` }))

vi.mock('../case-phone-binding', () => ({
  claimantPhoneForAssessment: vi.fn(async () => null),
}))

vi.mock('../sms', () => ({ sendSms: vi.fn(async () => undefined) }))

vi.mock('../logger', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}))

import { expireOpenSignEnvelopes } from './sign-envelope-service'

describe('ClearCaseIQ Sign expiry sweep', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('expires past-due open envelopes and syncs the bridge', async () => {
    signatureEnvelope.findMany.mockResolvedValue([
      { id: 'sig_1', lawFirmId: 'firm_1', documentEnvelopeId: 'de_1' },
    ])
    signatureEnvelopeFindUnique.mockResolvedValue({
      id: 'sig_1',
      title: 'Retainer',
      leadId: 'lead_1',
      attorneyId: 'atty_1',
      assessmentId: 'assess_1',
      documentEnvelopeId: 'de_1',
    })
    attorneyFindUnique.mockResolvedValue({ name: 'Alex Attorney', email: 'alex@firm.test' })
    assessmentFindUnique.mockResolvedValue({
      userId: 'user_1',
      user: { email: 'pat@example.com', firstName: 'Pat' },
    })
    recipientFindFirst.mockResolvedValue({ email: 'pat@example.com', name: 'Pat Plaintiff' })
    const result = await expireOpenSignEnvelopes(10)
    expect(result).toEqual({ scanned: 1, expired: 1 })
    expect(signatureEnvelope.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'sig_1' },
        data: { status: 'EXPIRED' },
      }),
    )
    expect(documentEnvelope.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'de_1' },
        data: { status: 'expired' },
      }),
    )
    expect(signatureSession.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { envelopeId: 'sig_1', status: 'active' },
        data: { status: 'expired' },
      }),
    )
    expect(signatureRecipient.updateMany).toHaveBeenCalled()
    expect(retainerAgreement.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ envelopeId: 'sig_1' }),
        data: { retainerStatus: 'EXPIRED' },
      }),
    )
    expect(signatureEvent.create).toHaveBeenCalled()
    expect(signatureNotification.create).toHaveBeenCalled()
    expect(notifyAttorneyInApp).toHaveBeenCalledWith(
      expect.objectContaining({
        attorneyId: 'atty_1',
        eventType: 'signature_expired',
        leadId: 'lead_1',
      }),
    )
    expect(notifyPlaintiffInApp).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user_1',
        eventType: 'signature_expired',
      }),
    )
  })

  it('returns zero when nothing is due', async () => {
    signatureEnvelope.findMany.mockResolvedValue([])
    const result = await expireOpenSignEnvelopes(25)
    expect(result).toEqual({ scanned: 0, expired: 0 })
    expect(signatureEnvelope.update).not.toHaveBeenCalled()
    expect(documentEnvelope.update).not.toHaveBeenCalled()
  })

  it('expires envelopes without a DocumentEnvelope bridge', async () => {
    signatureEnvelope.findMany.mockResolvedValue([
      { id: 'sig_orphan', lawFirmId: 'firm_1', documentEnvelopeId: null },
    ])
    signatureEnvelopeFindUnique.mockResolvedValue({
      id: 'sig_orphan',
      title: 'Orphan retainer',
      leadId: null,
      attorneyId: 'atty_1',
      assessmentId: null,
      documentEnvelopeId: null,
    })
    attorneyFindUnique.mockResolvedValue({ name: 'Alex Attorney', email: 'alex@firm.test' })
    const result = await expireOpenSignEnvelopes()
    expect(result).toEqual({ scanned: 1, expired: 1 })
    expect(signatureEnvelope.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'sig_orphan' },
        data: { status: 'EXPIRED' },
      }),
    )
    expect(documentEnvelope.update).not.toHaveBeenCalled()
    expect(signatureSession.updateMany).toHaveBeenCalled()
    expect(notifyAttorneyInApp).toHaveBeenCalled()
    expect(signatureNotification.create).toHaveBeenCalled()
  })
})
