import { describe, it, expect, vi, beforeEach } from 'vitest'

const { findMany, findFirst, webhookCreate, webhookUpdate } = vi.hoisted(() => ({
  findMany: vi.fn(),
  findFirst: vi.fn(),
  webhookCreate: vi.fn(),
  webhookUpdate: vi.fn(),
}))

vi.mock('../prisma', () => ({
  prisma: {
    documentEnvelope: { findMany },
    signatureEnvelope: { findFirst },
    signatureWebhookDelivery: {
      create: webhookCreate,
      update: webhookUpdate,
    },
  },
}))

vi.mock('./index', () => ({
  getESignatureProvider: () => ({
    id: 'dropbox_sign',
    parseWebhook: () => ({
      externalEnvelopeId: 'ext-1',
      status: 'signed',
      signedAt: '2026-01-01T00:00:00.000Z',
      rawType: 'signature_request_all_signed',
      idempotencyKey: 'dropbox_sign:hash-abc',
    }),
  }),
}))

vi.mock('./connections', () => ({
  listDropboxSignApiKeysForWebhookVerification: vi.fn(async () => ['test-key']),
  resolveDropboxApiKeyForFirm: vi.fn(async () => 'test-key'),
}))

vi.mock('./dropbox-sign', () => ({
  withDropboxApiKey: (_key: string, fn: () => unknown) => Promise.resolve(fn()),
  withDropboxApiKeyCandidates: (_keys: string[], fn: () => unknown) => Promise.resolve(fn()),
}))

vi.mock('../logger', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}))

vi.mock('../hipaa-consent', () => ({ recordHipaaConsent: vi.fn() }))
vi.mock('../app-url', () => ({ webUrl: () => 'https://example.test' }))
vi.mock('../case-reference', () => ({ ensureReferenceCode: vi.fn() }))
vi.mock('../object-storage', () => ({
  ensureLocalCopy: vi.fn(),
  persistUpload: vi.fn(),
}))
vi.mock('./signature-request-notify', () => ({
  notifyPlaintiffSignatureRequestedSafe: vi.fn(),
}))
vi.mock('../realtime', () => ({ emitCaseUpdatedForLead: vi.fn() }))
vi.mock('../evidence-supporting', () => ({ AGREEMENT_CATEGORY: 'agreement' }))
vi.mock('./milestone-gate', () => ({ isWorkstreamBDocumentType: () => false }))
vi.mock('./hipaa-authorization', () => ({ renderHipaaAuthorizationPdf: vi.fn() }))
vi.mock('./police-report-authorization', () => ({
  renderPoliceReportAuthorizationPdf: vi.fn(),
}))
vi.mock('./retainer-agreement', () => ({ renderRetainerAgreementPdf: vi.fn() }))
vi.mock('./signature-fields', () => ({
  requiresCountersign: () => true,
}))

describe('applyEsignWebhook idempotency', () => {
  beforeEach(() => {
    findMany.mockReset()
    findFirst.mockReset()
    webhookCreate.mockReset()
    webhookUpdate.mockReset()
  })

  it('skips reprocessing when idempotency key already exists', async () => {
    findMany.mockResolvedValue([
      {
        id: 'doc-1',
        provider: 'dropbox_sign',
        externalEnvelopeId: 'ext-1',
        status: 'sent',
        signedFilePath: null,
        clientSignedAt: null,
        leadId: 'lead-1',
        documentType: 'retainer',
        countersignerEmail: null,
      },
    ])
    findFirst.mockResolvedValue({ id: 'sign-1' })
    webhookCreate.mockRejectedValue({ code: 'P2002' })

    const { applyEsignWebhook } = await import('./esign-service')
    const result = await applyEsignWebhook('dropbox_sign', '{"event":1}', {})
    expect(result?.id).toBe('doc-1')
    expect(webhookCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          idempotencyKey: 'dropbox_sign:hash-abc',
          envelopeId: 'sign-1',
        }),
      }),
    )
    expect(webhookUpdate).not.toHaveBeenCalled()
  })
})
