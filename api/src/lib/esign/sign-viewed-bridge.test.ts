import { describe, it, expect, vi, beforeEach } from 'vitest'

const { envelopeFindUnique, envelopeUpdate, documentFindUnique, documentUpdate } = vi.hoisted(() => ({
  envelopeFindUnique: vi.fn(),
  envelopeUpdate: vi.fn(),
  documentFindUnique: vi.fn(),
  documentUpdate: vi.fn(),
}))

vi.mock('../prisma', () => ({
  prisma: {
    signatureEnvelope: { findUnique: envelopeFindUnique, update: envelopeUpdate },
    documentEnvelope: { findUnique: documentFindUnique, update: documentUpdate },
  },
}))

vi.mock('../logger', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}))

vi.mock('../app-url', () => ({ webUrl: (p: string) => `https://app.test${p}` }))

vi.mock('./signature-events', () => ({ appendSignatureEvent: vi.fn() }))
vi.mock('./signature-notification-outbox', () => ({ recordSignatureNotification: vi.fn() }))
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

describe('markSignEnvelopeViewedOnOpen', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('bumps SENT→IN_PROGRESS and projects DocumentEnvelope to viewed', async () => {
    envelopeFindUnique.mockResolvedValue({
      id: 'sign-1',
      status: 'SENT',
      documentEnvelopeId: 'doc-1',
    })
    documentFindUnique.mockResolvedValue({
      id: 'doc-1',
      status: 'sent',
      viewedAt: null,
    })
    envelopeUpdate.mockResolvedValue({})
    documentUpdate.mockResolvedValue({})

    const { markSignEnvelopeViewedOnOpen } = await import('./sign-envelope-service')
    await markSignEnvelopeViewedOnOpen({ envelopeId: 'sign-1', documentEnvelopeId: 'doc-1' })

    expect(envelopeUpdate).toHaveBeenCalledWith({
      where: { id: 'sign-1' },
      data: { status: 'IN_PROGRESS' },
    })
    expect(documentUpdate).toHaveBeenCalledWith({
      where: { id: 'doc-1' },
      data: expect.objectContaining({ status: 'viewed', viewedAt: expect.any(Date) }),
    })
  })

  it('preserves existing viewedAt and skips envelope bump when already IN_PROGRESS', async () => {
    const viewedAt = new Date('2026-01-02T00:00:00Z')
    envelopeFindUnique.mockResolvedValue({
      id: 'sign-2',
      status: 'IN_PROGRESS',
      documentEnvelopeId: 'doc-2',
    })
    documentFindUnique.mockResolvedValue({
      id: 'doc-2',
      status: 'sent',
      viewedAt,
    })
    documentUpdate.mockResolvedValue({})

    const { markSignEnvelopeViewedOnOpen } = await import('./sign-envelope-service')
    await markSignEnvelopeViewedOnOpen({ envelopeId: 'sign-2' })

    expect(envelopeUpdate).not.toHaveBeenCalled()
    expect(documentUpdate).toHaveBeenCalledWith({
      where: { id: 'doc-2' },
      data: { status: 'viewed', viewedAt },
    })
  })

  it('does not regress terminal DocumentEnvelope statuses', async () => {
    envelopeFindUnique.mockResolvedValue({
      id: 'sign-3',
      status: 'IN_PROGRESS',
      documentEnvelopeId: 'doc-3',
    })
    documentFindUnique.mockResolvedValue({
      id: 'doc-3',
      status: 'signed',
      viewedAt: new Date(),
    })

    const { markSignEnvelopeViewedOnOpen } = await import('./sign-envelope-service')
    await markSignEnvelopeViewedOnOpen({ envelopeId: 'sign-3' })

    expect(documentUpdate).not.toHaveBeenCalled()
  })
})
