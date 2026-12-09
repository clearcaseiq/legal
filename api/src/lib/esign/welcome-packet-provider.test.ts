import { describe, it, expect, vi, beforeEach } from 'vitest'

const {
  listESignatureProvidersForFirm,
  createOnboardingPacket,
  createRetainerAgreementEnvelope,
  createHipaaAuthorizationEnvelope,
  getWelcomePacketContents,
  readClaimantContact,
} = vi.hoisted(() => ({
  listESignatureProvidersForFirm: vi.fn(),
  createOnboardingPacket: vi.fn(),
  createRetainerAgreementEnvelope: vi.fn(),
  createHipaaAuthorizationEnvelope: vi.fn(),
  getWelcomePacketContents: vi.fn(),
  readClaimantContact: vi.fn(),
}))

vi.mock('../prisma', () => ({
  prisma: {
    leadSubmission: {
      findUnique: vi.fn(async () => ({ assessmentId: 'assess-1' })),
    },
    documentEnvelope: {
      findMany: vi.fn(async () => []),
    },
    attorney: {
      findUnique: vi.fn(async () => ({
        name: 'Ada Attorney',
        lawFirm: { name: 'Ada Law' },
      })),
    },
    firmTemplate: {
      findMany: vi.fn(async () => []),
    },
  },
}))

vi.mock('../claimant-contact', () => ({
  readClaimantContact: (...args: unknown[]) => readClaimantContact(...args),
}))

vi.mock('../intake-acquire', () => ({
  getWelcomePacketContents: (...args: unknown[]) => getWelcomePacketContents(...args),
  markSendRetainerTaskDone: vi.fn(async () => undefined),
  completeWelcomePacketForLead: vi.fn(async () => undefined),
}))

vi.mock('./index', async () => {
  const actual = await vi.importActual<typeof import('./index')>('./index')
  return {
    ...actual,
    listESignatureProvidersForFirm: (...args: unknown[]) => listESignatureProvidersForFirm(...args),
  }
})

vi.mock('./esign-service', () => ({
  createOnboardingPacket: (...args: unknown[]) => createOnboardingPacket(...args),
  createRetainerAgreementEnvelope: (...args: unknown[]) => createRetainerAgreementEnvelope(...args),
  createHipaaAuthorizationEnvelope: (...args: unknown[]) => createHipaaAuthorizationEnvelope(...args),
}))

vi.mock('./send-firm-template', () => ({
  sendFirmTemplateForLead: vi.fn(),
  serializeFirmTemplateForSend: vi.fn((t: any) => t),
}))

import { sendWelcomePacketForLead } from './welcome-packet'

describe('welcome packet per-document providers', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    readClaimantContact.mockResolvedValue({
      firstName: 'Pat',
      lastName: 'Plaintiff',
      email: 'pat@example.com',
    })
    getWelcomePacketContents.mockResolvedValue({ retainer: true, hipaa: true, templateIds: [] })
    createOnboardingPacket.mockResolvedValue({ retainer: { id: 'r1' }, hipaa: { id: 'h1' } })
  })

  it('passes separate retainer and HIPAA providers when CCIQ is retainer-only', async () => {
    listESignatureProvidersForFirm.mockResolvedValue([
      {
        id: 'clearcaseiq_sign',
        label: 'ClearCaseIQ Sign',
        configured: true,
        hipaaCapable: false,
      },
      {
        id: 'dropbox_sign',
        label: 'Dropbox Sign',
        configured: true,
        hipaaCapable: true,
      },
    ])

    await sendWelcomePacketForLead({
      leadId: 'lead-1',
      attorney: { id: 'att-1', name: 'Ada', lawFirmId: 'firm-1' },
    })

    expect(createOnboardingPacket).toHaveBeenCalledWith(
      expect.objectContaining({
        retainerProviderId: 'clearcaseiq_sign',
        hipaaProviderId: 'dropbox_sign',
      }),
    )
    const arg = createOnboardingPacket.mock.calls[0][0]
    expect(arg.providerId).toBeUndefined()
  })

  it('uses ClearCaseIQ Sign for both when firm HIPAA is capable', async () => {
    listESignatureProvidersForFirm.mockResolvedValue([
      {
        id: 'clearcaseiq_sign',
        label: 'ClearCaseIQ Sign',
        configured: true,
        hipaaCapable: true,
      },
      {
        id: 'dropbox_sign',
        label: 'Dropbox Sign',
        configured: true,
        hipaaCapable: true,
      },
    ])

    await sendWelcomePacketForLead({
      leadId: 'lead-1',
      attorney: { id: 'att-1', name: 'Ada', lawFirmId: 'firm-1' },
    })

    expect(createOnboardingPacket).toHaveBeenCalledWith(
      expect.objectContaining({
        retainerProviderId: 'clearcaseiq_sign',
        hipaaProviderId: 'clearcaseiq_sign',
      }),
    )
  })
})
