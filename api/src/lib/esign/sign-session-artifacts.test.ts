import { describe, it, expect, vi, beforeEach } from 'vitest'

const {
  findUnique,
  findFirst,
  ensureLocalCopy,
} = vi.hoisted(() => ({
  findUnique: vi.fn(),
  findFirst: vi.fn(),
  ensureLocalCopy: vi.fn(async () => true),
}))

vi.mock('../prisma', () => ({
  prisma: {
    signatureSession: { findUnique },
    signatureEnvelope: { findFirst },
  },
}))

vi.mock('../object-storage', () => ({
  persistUpload: vi.fn(),
  ensureLocalCopy: (...args: unknown[]) => ensureLocalCopy(...args),
}))

vi.mock('../logger', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}))

vi.mock('./signature-events', () => ({
  appendSignatureEvent: vi.fn(),
}))

vi.mock('../app-url', () => ({ webUrl: (p: string) => `https://app.test${p}` }))

describe('guest session artifact helpers', () => {
  beforeEach(() => {
    findUnique.mockReset()
    findFirst.mockReset()
    ensureLocalCopy.mockReset()
    ensureLocalCopy.mockResolvedValue(true)
  })

  it('reports completed/certificate availability for a finished signer', async () => {
    findUnique.mockResolvedValue({
      status: 'completed',
      recipient: { status: 'SIGNED' },
      envelope: {
        id: 'env-1',
        status: 'COMPLETED',
        documents: [
          { kind: 'completed', filePath: '/tmp/completed.pdf' },
          { kind: 'certificate', filePath: '/tmp/certificate.pdf' },
        ],
      },
    })

    const { getSessionArtifactStatus } = await import('./sign-envelope-service')
    const status = await getSessionArtifactStatus('raw-token')
    expect(status).toEqual({
      envelopeStatus: 'COMPLETED',
      completed: true,
      certificate: true,
      failed: false,
    })
  })

  it('reports failed when seal finalization failed', async () => {
    findUnique.mockResolvedValue({
      status: 'completed',
      recipient: { status: 'SIGNED' },
      envelope: {
        id: 'env-fail',
        status: 'FINALIZATION_FAILED',
        documents: [],
      },
    })

    const { getSessionArtifactStatus } = await import('./sign-envelope-service')
    const status = await getSessionArtifactStatus('raw-token')
    expect(status).toEqual({
      envelopeStatus: 'FINALIZATION_FAILED',
      completed: false,
      certificate: false,
      failed: true,
    })
  })

  it('rejects downloads until the recipient has finished', async () => {
    findUnique.mockResolvedValue({
      status: 'active',
      recipient: { status: 'VIEWED' },
      envelope: { id: 'env-1', status: 'SENT', documents: [] },
    })

    const { getSessionArtifactStatus } = await import('./sign-envelope-service')
    await expect(getSessionArtifactStatus('raw-token')).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(/Finish signing/i),
    })
  })

  it('returns 409 from download while finalization is still running', async () => {
    findUnique.mockResolvedValue({
      status: 'completed',
      recipient: { status: 'SIGNED' },
      envelope: {
        id: 'env-1',
        status: 'FINALIZING',
        documents: [],
      },
    })

    const { getSessionArtifactDownload } = await import('./sign-envelope-service')
    await expect(getSessionArtifactDownload({ rawToken: 'raw-token', kind: 'completed' })).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(/not available yet/i),
    })
  })

  it('soft-opens a finished guest session as terminal signed (downloads allowed)', async () => {
    findUnique.mockResolvedValue({
      id: 'sess-1',
      status: 'completed',
      expiresAt: new Date(Date.now() + 86_400_000),
      recipientId: 'rec-1',
      recipient: { id: 'rec-1', name: 'Pat', email: 'p@x.com', role: 'plaintiff', status: 'SIGNED' },
      envelope: {
        id: 'env-1',
        title: 'Retainer',
        status: 'COMPLETED',
        documents: [{ id: 'd1', kind: 'frozen', pageCount: 2, filePath: '/tmp/f.pdf' }],
        fields: [],
        recipients: [{ status: 'SIGNED' }, { status: 'SIGNED' }],
        consents: [],
        template: { documentType: 'retainer' },
      },
    })

    const { getSessionViewByRawToken } = await import('./sign-envelope-service')
    const view = await getSessionViewByRawToken('raw-token')
    expect(view.terminal?.kind).toBe('signed')
    expect(view.terminal?.canDownloadArtifacts).toBe(true)
    expect(view.terminal?.allSigned).toBe(true)
  })

  it('soft-opens voided agreements without artifact downloads', async () => {
    findUnique.mockResolvedValue({
      id: 'sess-2',
      status: 'active',
      expiresAt: new Date(Date.now() + 86_400_000),
      recipientId: 'rec-2',
      recipient: { id: 'rec-2', name: 'Pat', email: 'p@x.com', role: 'plaintiff', status: 'VIEWED' },
      envelope: {
        id: 'env-2',
        title: 'Retainer',
        status: 'VOIDED',
        documents: [],
        fields: [],
        recipients: [{ status: 'VIEWED' }],
        consents: [],
        template: { documentType: 'retainer' },
      },
    })

    const { getSessionViewByRawToken } = await import('./sign-envelope-service')
    const view = await getSessionViewByRawToken('raw-token')
    expect(view.terminal?.kind).toBe('voided')
    expect(view.terminal?.canDownloadArtifacts).toBe(false)
  })
})
