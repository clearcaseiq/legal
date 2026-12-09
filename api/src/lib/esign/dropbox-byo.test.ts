import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import crypto from 'crypto'

vi.mock('../prisma', () => ({
  prisma: {
    eSignConnection: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      upsert: vi.fn(),
      delete: vi.fn(),
    },
  },
}))

vi.mock('../cms/crypto', () => ({
  encryptSecret: vi.fn((v: string) => `enc:v1:iv:tag:${Buffer.from(v).toString('hex')}`),
  decryptSecret: vi.fn((v: string | null) => {
    if (!v) return null
    if (!v.startsWith('enc:v1:')) return v
    const hex = v.split(':').pop() || ''
    return Buffer.from(hex, 'hex').toString('utf8')
  }),
}))

import { prisma } from '../prisma'
import {
  firmHasDropboxSignConnection,
  resolveDropboxApiKeyForFirm,
  listDropboxSignApiKeysForWebhookVerification,
} from './connections'
import { dropboxSignProvider, withDropboxApiKey, withDropboxApiKeyCandidates } from './dropbox-sign'
import { enrichDropboxSignMetaForFirm } from './index'

describe('firm BYO Dropbox Sign', () => {
  const prevEnv = process.env.DROPBOX_SIGN_API_KEY

  beforeEach(() => {
    vi.clearAllMocks()
    delete process.env.DROPBOX_SIGN_API_KEY
  })

  afterEach(() => {
    if (prevEnv === undefined) delete process.env.DROPBOX_SIGN_API_KEY
    else process.env.DROPBOX_SIGN_API_KEY = prevEnv
  })

  it('prefers the firm API key over the host env key', async () => {
    process.env.DROPBOX_SIGN_API_KEY = 'platform-key'
    vi.mocked(prisma.eSignConnection.findUnique).mockResolvedValue({
      id: 'conn-1',
      lawFirmId: 'firm-1',
      provider: 'dropbox_sign',
      apiKeyEncrypted: 'enc:v1:iv:tag:' + Buffer.from('firm-key').toString('hex'),
      status: 'connected',
    } as any)

    await expect(resolveDropboxApiKeyForFirm('firm-1')).resolves.toBe('firm-key')
    await expect(firmHasDropboxSignConnection('firm-1')).resolves.toBe(true)
  })

  it('falls back to host DROPBOX_SIGN_API_KEY when the firm has no connection', async () => {
    process.env.DROPBOX_SIGN_API_KEY = 'platform-key'
    vi.mocked(prisma.eSignConnection.findUnique).mockResolvedValue(null)
    await expect(resolveDropboxApiKeyForFirm('firm-1')).resolves.toBe('platform-key')
    await expect(firmHasDropboxSignConnection('firm-1')).resolves.toBe(false)
  })

  it('marks Dropbox configured for a firm with a BYO key even without host env', async () => {
    vi.mocked(prisma.eSignConnection.findUnique).mockResolvedValue({
      id: 'conn-1',
      lawFirmId: 'firm-1',
      provider: 'dropbox_sign',
      apiKeyEncrypted: 'enc:v1:iv:tag:' + Buffer.from('firm-key').toString('hex'),
      status: 'connected',
    } as any)

    const meta = await enrichDropboxSignMetaForFirm(
      {
        id: 'dropbox_sign',
        label: 'Dropbox Sign',
        configured: false,
        hipaaCapable: true,
      },
      'firm-1',
    )
    expect(meta.configured).toBe(true)
    expect(meta.notes).toMatch(/your firm's Dropbox Sign account/i)
  })

  it('runs API calls under withDropboxApiKey so meta.configured reflects the firm key', async () => {
    expect(dropboxSignProvider.meta().configured).toBe(false)
    await withDropboxApiKey('firm-key', async () => {
      expect(dropboxSignProvider.meta().configured).toBe(true)
    })
    expect(dropboxSignProvider.meta().configured).toBe(false)
  })

  it('verifies webhook HMAC against firm candidate keys', async () => {
    const firmKey = 'firm-webhook-key'
    const eventTime = '1700000000'
    const eventType = 'signature_request_all_signed'
    const eventHash = crypto.createHmac('sha256', firmKey).update(`${eventTime}${eventType}`).digest('hex')
    const body = JSON.stringify({
      event: { event_time: eventTime, event_type: eventType, event_hash: eventHash },
      signature_request: { signature_request_id: 'sr-1', is_complete: true },
    })

    const event = await withDropboxApiKeyCandidates([firmKey], () =>
      dropboxSignProvider.parseWebhook(body, { 'content-type': 'application/json' }),
    )
    expect(event?.externalEnvelopeId).toBe('sr-1')
    expect(event?.status).toBe('signed')
  })

  it('lists platform + firm keys for webhook verification', async () => {
    process.env.DROPBOX_SIGN_API_KEY = 'platform-key'
    vi.mocked(prisma.eSignConnection.findMany).mockResolvedValue([
      {
        apiKeyEncrypted: 'enc:v1:iv:tag:' + Buffer.from('firm-a').toString('hex'),
      },
      {
        apiKeyEncrypted: 'enc:v1:iv:tag:' + Buffer.from('platform-key').toString('hex'),
      },
    ] as any)

    const keys = await listDropboxSignApiKeysForWebhookVerification()
    expect(keys).toEqual(['platform-key', 'firm-a'])
  })
})
