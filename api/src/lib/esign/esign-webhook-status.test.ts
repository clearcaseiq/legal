import { describe, it, expect, vi, beforeEach } from 'vitest'

const {
  findMany,
  findFirst,
  documentUpdate,
  webhookCreate,
  webhookUpdate,
  leadFindUnique,
  parseWebhook,
  downloadSigned,
  notifyCountersignSafe,
  onRetainerSigned,
  recordHipaaConsent,
  completeHipaaOpening,
} = vi.hoisted(() => ({
  findMany: vi.fn(),
  findFirst: vi.fn(),
  documentUpdate: vi.fn(),
  webhookCreate: vi.fn(),
  webhookUpdate: vi.fn(),
  leadFindUnique: vi.fn(),
  parseWebhook: vi.fn(),
  downloadSigned: vi.fn(),
  notifyCountersignSafe: vi.fn(async () => undefined),
  onRetainerSigned: vi.fn(async () => undefined),
  recordHipaaConsent: vi.fn(async () => undefined),
  completeHipaaOpening: vi.fn(async () => undefined),
}))

vi.mock('../prisma', () => ({
  prisma: {
    documentEnvelope: { findMany, update: documentUpdate },
    signatureEnvelope: { findFirst },
    signatureWebhookDelivery: { create: webhookCreate, update: webhookUpdate },
    leadSubmission: { findUnique: leadFindUnique },
  },
}))

vi.mock('./index', () => ({
  getESignatureProvider: () => ({
    id: 'dropbox_sign',
    parseWebhook: (...args: unknown[]) => parseWebhook(...args),
    downloadSigned: (...args: unknown[]) => downloadSigned(...args),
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

vi.mock('../hipaa-consent', () => ({
  recordHipaaConsent: (...args: unknown[]) => recordHipaaConsent(...args),
}))

vi.mock('../case-opening', () => ({
  completeHipaaOpeningTaskIfSatisfied: (...args: unknown[]) => completeHipaaOpening(...args),
}))

vi.mock('../intake-acquire', () => ({
  onRetainerSigned: (...args: unknown[]) => onRetainerSigned(...args),
}))

vi.mock('./countersign', () => ({
  notifyCountersignerClientSignedSafe: (...args: unknown[]) => notifyCountersignSafe(...args),
}))

vi.mock('../app-url', () => ({ webUrl: () => 'https://example.test' }))
vi.mock('../case-reference', () => ({ ensureReferenceCode: vi.fn() }))
vi.mock('../object-storage', () => ({
  ensureLocalCopy: vi.fn(),
  persistUpload: vi.fn(async () => undefined),
}))
vi.mock('./signature-request-notify', () => ({
  notifyPlaintiffSignatureRequestedSafe: vi.fn(),
}))
vi.mock('../realtime', () => ({ emitCaseUpdatedForLead: vi.fn() }))
vi.mock('../evidence-supporting', () => ({ AGREEMENT_CATEGORY: 'agreement' }))
vi.mock('./milestone-gate', () => ({ isWorkstreamBDocumentType: () => false }))
vi.mock('./hipaa-authorization', () => ({ renderHipaaAuthorizationPdf: vi.fn() }))
vi.mock('./police-report-authorization', () => ({ renderPoliceReportAuthorizationPdf: vi.fn() }))
vi.mock('./retainer-agreement', () => ({ renderRetainerAgreementPdf: vi.fn() }))
vi.mock('./signature-fields', () => ({ requiresCountersign: () => true }))

function baseEnvelope(overrides: Record<string, unknown> = {}) {
  return {
    id: 'doc-1',
    provider: 'dropbox_sign',
    externalEnvelopeId: 'ext-1',
    status: 'sent',
    signedFilePath: null,
    clientSignedAt: null,
    leadId: 'lead-1',
    documentType: 'retainer',
    countersignerEmail: null,
    ...overrides,
  }
}

describe('applyEsignWebhook status transitions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    findFirst.mockResolvedValue({ id: 'sign-1' })
    webhookCreate.mockResolvedValue({})
    webhookUpdate.mockResolvedValue({})
    downloadSigned.mockResolvedValue(Buffer.from('%PDF-1.4'))
    leadFindUnique.mockResolvedValue({ assessmentId: 'assess-1' })
  })

  it('returns null and records ignored_unknown_envelope for unknown ids', async () => {
    parseWebhook.mockReturnValue({
      externalEnvelopeId: 'missing',
      status: 'signed',
      rawType: 'signature_request_all_signed',
      idempotencyKey: 'dropbox_sign:unknown-1',
    })
    findMany.mockResolvedValue([])

    const { applyEsignWebhook } = await import('./esign-service')
    const result = await applyEsignWebhook('dropbox_sign', '{"event":1}', {})
    expect(result).toBeNull()
    expect(webhookCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'ignored_unknown_envelope' }),
      }),
    )
  })

  it('stamps viewed without downloading the signed PDF', async () => {
    parseWebhook.mockReturnValue({
      externalEnvelopeId: 'ext-1',
      status: 'viewed',
      rawType: 'signature_request_viewed',
      idempotencyKey: 'dropbox_sign:viewed-1',
    })
    findMany.mockResolvedValue([baseEnvelope()])
    documentUpdate.mockImplementation(async (args: any) => ({
      ...baseEnvelope(),
      ...args.data,
      id: args.where.id,
    }))

    const { applyEsignWebhook } = await import('./esign-service')
    await applyEsignWebhook('dropbox_sign', '{"event":"viewed"}', {})
    expect(downloadSigned).not.toHaveBeenCalled()
    expect(documentUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'viewed' }),
      }),
    )
    expect(webhookUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'processed' }),
      }),
    )
    expect(onRetainerSigned).not.toHaveBeenCalled()
    expect(notifyCountersignSafe).not.toHaveBeenCalled()
  })

  it('clientSigned (still open) notifies countersigner without completion side effects', async () => {
    parseWebhook.mockReturnValue({
      externalEnvelopeId: 'ext-1',
      status: 'sent',
      clientSigned: true,
      rawType: 'signature_request_signed',
      idempotencyKey: 'dropbox_sign:client-1',
    })
    findMany.mockResolvedValue([baseEnvelope({ countersignerEmail: 'atty@firm.test' })])
    documentUpdate.mockImplementation(async (args: any) => ({
      ...baseEnvelope({ countersignerEmail: 'atty@firm.test' }),
      ...args.data,
      id: args.where.id,
      clientSignedAt: args.data.clientSignedAt || new Date(),
    }))

    const { applyEsignWebhook } = await import('./esign-service')
    await applyEsignWebhook('dropbox_sign', '{"event":"client"}', {})
    expect(downloadSigned).not.toHaveBeenCalled()
    expect(onRetainerSigned).not.toHaveBeenCalled()
    // fire-and-forget import; allow microtask flush
    await new Promise((r) => setTimeout(r, 0))
    expect(notifyCountersignSafe).toHaveBeenCalledWith('doc-1')
  })

  it('signed downloads PDF, files into case, and auto-retains non-CCIQ retainers', async () => {
    parseWebhook.mockReturnValue({
      externalEnvelopeId: 'ext-1',
      status: 'signed',
      signedAt: '2026-01-01T00:00:00.000Z',
      rawType: 'signature_request_all_signed',
      idempotencyKey: 'dropbox_sign:signed-1',
    })
    findMany.mockResolvedValue([baseEnvelope()])
    documentUpdate.mockImplementation(async (args: any) => ({
      ...baseEnvelope(),
      ...args.data,
      id: args.where.id,
      status: 'signed',
      clientSignedAt: new Date(),
      documentType: 'retainer',
      provider: 'dropbox_sign',
      leadId: 'lead-1',
    }))

    const { applyEsignWebhook } = await import('./esign-service')
    await applyEsignWebhook('dropbox_sign', '{"event":"signed"}', {})
    expect(downloadSigned).toHaveBeenCalledWith('ext-1')
    expect(documentUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'signed' }),
      }),
    )
    expect(onRetainerSigned).toHaveBeenCalledWith(
      expect.objectContaining({ leadId: 'lead-1', documentType: 'retainer' }),
    )
    expect(webhookUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'processed' }),
      }),
    )
  })

  it('does not auto-retain ClearCaseIQ Sign retainers on signed', async () => {
    parseWebhook.mockReturnValue({
      externalEnvelopeId: 'ext-cciq',
      status: 'signed',
      rawType: 'completed',
      idempotencyKey: 'clearcaseiq_sign:signed-1',
    })
    findMany.mockResolvedValue([
      baseEnvelope({
        id: 'doc-cciq',
        provider: 'clearcaseiq_sign',
        externalEnvelopeId: 'ext-cciq',
      }),
    ])
    documentUpdate.mockImplementation(async (args: any) => ({
      ...baseEnvelope({ provider: 'clearcaseiq_sign', id: 'doc-cciq' }),
      ...args.data,
      id: args.where.id,
      status: 'signed',
      documentType: 'retainer',
      provider: 'clearcaseiq_sign',
      leadId: 'lead-1',
      clientSignedAt: new Date(),
    }))

    const { applyEsignWebhook } = await import('./esign-service')
    await applyEsignWebhook('dropbox_sign', '{"event":"signed-cciq"}', {})
    expect(onRetainerSigned).not.toHaveBeenCalled()
  })

  it('declined stamps status without download', async () => {
    parseWebhook.mockReturnValue({
      externalEnvelopeId: 'ext-1',
      status: 'declined',
      rawType: 'signature_request_declined',
      idempotencyKey: 'dropbox_sign:declined-1',
    })
    findMany.mockResolvedValue([baseEnvelope()])
    documentUpdate.mockImplementation(async (args: any) => ({
      ...baseEnvelope(),
      ...args.data,
      id: args.where.id,
    }))

    const { applyEsignWebhook } = await import('./esign-service')
    await applyEsignWebhook('dropbox_sign', '{"event":"declined"}', {})
    expect(downloadSigned).not.toHaveBeenCalled()
    expect(documentUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'declined' }),
      }),
    )
  })

  it('updates every DocumentEnvelope sharing an onboarding packet id', async () => {
    parseWebhook.mockReturnValue({
      externalEnvelopeId: 'ext-packet',
      status: 'signed',
      rawType: 'all_signed',
      idempotencyKey: 'dropbox_sign:packet-1',
    })
    findMany.mockResolvedValue([
      baseEnvelope({ id: 'doc-retainer', documentType: 'retainer', externalEnvelopeId: 'ext-packet' }),
      baseEnvelope({
        id: 'doc-hipaa',
        documentType: 'hipaa_authorization',
        externalEnvelopeId: 'ext-packet',
        countersignerEmail: null,
      }),
    ])
    documentUpdate.mockImplementation(async (args: any) => ({
      id: args.where.id,
      provider: 'dropbox_sign',
      externalEnvelopeId: 'ext-packet',
      status: 'signed',
      signedFilePath: args.data.signedFilePath || null,
      clientSignedAt: new Date(),
      leadId: 'lead-1',
      documentType: args.where.id === 'doc-hipaa' ? 'hipaa_authorization' : 'retainer',
      countersignerEmail: null,
    }))

    const { applyEsignWebhook } = await import('./esign-service')
    await applyEsignWebhook('dropbox_sign', '{"event":"packet"}', {})
    expect(documentUpdate).toHaveBeenCalledTimes(2)
    expect(documentUpdate.mock.calls.map((c: any) => c[0].where.id).sort()).toEqual([
      'doc-hipaa',
      'doc-retainer',
    ])
    expect(webhookUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'processed' }),
      }),
    )
  })

  it('marks webhook delivery failed when finalize throws', async () => {
    parseWebhook.mockReturnValue({
      externalEnvelopeId: 'ext-1',
      status: 'viewed',
      rawType: 'viewed',
      idempotencyKey: 'dropbox_sign:fail-1',
    })
    findMany.mockResolvedValue([baseEnvelope()])
    documentUpdate.mockRejectedValue(new Error('db down'))

    const { applyEsignWebhook } = await import('./esign-service')
    await expect(applyEsignWebhook('dropbox_sign', '{"event":"fail"}', {})).rejects.toThrow(/db down/)
    expect(webhookUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { idempotencyKey: 'dropbox_sign:fail-1' },
        data: expect.objectContaining({ status: 'failed', error: 'db down' }),
      }),
    )
  })
})
