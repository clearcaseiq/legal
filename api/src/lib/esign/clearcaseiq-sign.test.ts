import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'

vi.mock('./clearcaseiq-sign-flags', () => ({
  isClearCaseIqSignRetainersEnabled: vi.fn(async () => false),
  isClearCaseIqSignHipaaEnabled: vi.fn(async () => false),
  isClearCaseIqSignHipaaCapableEnv: vi.fn(() => false),
}))

vi.mock('./connections', () => ({
  firmHasDropboxSignConnection: vi.fn(async () => false),
  resolveDropboxApiKeyForFirm: vi.fn(async () => process.env.DROPBOX_SIGN_API_KEY || null),
  listDropboxSignApiKeysForWebhookVerification: vi.fn(async () => []),
  listESignConnections: vi.fn(async () => []),
  upsertDropboxSignConnection: vi.fn(),
  disconnectESignConnection: vi.fn(),
}))

import { clearcaseiqSignProvider, assertClearCaseIqSignDocumentAllowed } from './clearcaseiq-sign'
import { toDocumentEnvelopeStatus } from './document-envelope-bridge'
import { ESignNotConfiguredError } from './types'
import {
  getESignatureProvider,
  listESignatureProviders,
  listESignatureProvidersForFirm,
  preferClearCaseIqSignProviders,
} from './index'
import {
  isClearCaseIqSignHipaaCapableEnv,
  isClearCaseIqSignHipaaEnabled,
  isClearCaseIqSignRetainersEnabled,
} from './clearcaseiq-sign-flags'

describe('clearcaseiq_sign provider', () => {
  const prevProvider = process.env.ESIGN_PROVIDER
  const prevConfigured = process.env.CLEARCASEIQ_SIGN_CONFIGURED
  const prevHipaa = process.env.CLEARCASEIQ_SIGN_HIPAA_CAPABLE

  beforeEach(() => {
    vi.mocked(isClearCaseIqSignRetainersEnabled).mockResolvedValue(false)
    vi.mocked(isClearCaseIqSignHipaaEnabled).mockResolvedValue(false)
    vi.mocked(isClearCaseIqSignHipaaCapableEnv).mockReturnValue(false)
  })

  afterEach(() => {
    if (prevProvider === undefined) delete process.env.ESIGN_PROVIDER
    else process.env.ESIGN_PROVIDER = prevProvider
    if (prevConfigured === undefined) delete process.env.CLEARCASEIQ_SIGN_CONFIGURED
    else process.env.CLEARCASEIQ_SIGN_CONFIGURED = prevConfigured
    if (prevHipaa === undefined) delete process.env.CLEARCASEIQ_SIGN_HIPAA_CAPABLE
    else process.env.CLEARCASEIQ_SIGN_HIPAA_CAPABLE = prevHipaa
  })

  it('is listed first in the provider registry', () => {
    const ids = listESignatureProviders().map((p) => p.id)
    expect(ids[0]).toBe('clearcaseiq_sign')
    expect(ids).toContain('dropbox_sign')
  })

  it('is not HIPAA-capable until HIPAA env opt-in', () => {
    expect(clearcaseiqSignProvider.meta().hipaaCapable).toBe(false)
    vi.mocked(isClearCaseIqSignHipaaCapableEnv).mockReturnValue(true)
    expect(clearcaseiqSignProvider.meta().hipaaCapable).toBe(true)
  })

  it('firm-scoped list hides HIPAA until firm toggle is on', async () => {
    process.env.CLEARCASEIQ_SIGN_CONFIGURED = 'true'
    vi.mocked(isClearCaseIqSignHipaaCapableEnv).mockReturnValue(true)
    vi.mocked(isClearCaseIqSignHipaaEnabled).mockResolvedValue(false)
    vi.mocked(isClearCaseIqSignRetainersEnabled).mockResolvedValue(true)
    const forFirm = await listESignatureProvidersForFirm('firm-1')
    const cciq = forFirm.find((p) => p.id === 'clearcaseiq_sign')
    expect(cciq?.configured).toBe(true)
    expect(cciq?.hipaaCapable).toBe(false)

    vi.mocked(isClearCaseIqSignHipaaEnabled).mockResolvedValue(true)
    const enabled = await listESignatureProvidersForFirm('firm-1')
    expect(enabled.find((p) => p.id === 'clearcaseiq_sign')?.hipaaCapable).toBe(true)
  })

  it('firm-scoped list marks ClearCaseIQ Sign unconfigured when firm toggles are off', async () => {
    process.env.CLEARCASEIQ_SIGN_CONFIGURED = 'true'
    vi.mocked(isClearCaseIqSignRetainersEnabled).mockResolvedValue(false)
    vi.mocked(isClearCaseIqSignHipaaEnabled).mockResolvedValue(false)
    const forFirm = await listESignatureProvidersForFirm('firm-1')
    expect(forFirm.find((p) => p.id === 'clearcaseiq_sign')?.configured).toBe(false)
  })

  it('preferClearCaseIqSignProviders puts ClearCaseIQ Sign first when available', () => {
    const ordered = preferClearCaseIqSignProviders([
      { id: 'dropbox_sign', label: 'Dropbox', configured: true, hipaaCapable: true },
      { id: 'clearcaseiq_sign', label: 'CCIQ', configured: true, hipaaCapable: true },
    ])
    expect(ordered.map((p) => p.id)).toEqual(['clearcaseiq_sign', 'dropbox_sign'])
  })

  it('rejects HIPAA document types when HIPAA env is off', () => {
    expect(() => assertClearCaseIqSignDocumentAllowed('hipaa_authorization')).toThrow(/HIPAA is not enabled/)
    expect(() => assertClearCaseIqSignDocumentAllowed('police_report_authorization')).toThrow(/HIPAA is not enabled/)
  })

  it('allows HIPAA document types when HIPAA env is on', () => {
    vi.mocked(isClearCaseIqSignHipaaCapableEnv).mockReturnValue(true)
    expect(() => assertClearCaseIqSignDocumentAllowed('hipaa_authorization')).not.toThrow()
  })

  it('allows retainer document types', () => {
    expect(() => assertClearCaseIqSignDocumentAllowed('retainer')).not.toThrow()
  })

  it('reports configured only when opted in', () => {
    delete process.env.ESIGN_PROVIDER
    delete process.env.CLEARCASEIQ_SIGN_CONFIGURED
    expect(clearcaseiqSignProvider.meta().configured).toBe(false)

    process.env.CLEARCASEIQ_SIGN_CONFIGURED = 'true'
    expect(clearcaseiqSignProvider.meta().configured).toBe(true)
  })

  it('is resolvable by explicit id', () => {
    expect(getESignatureProvider('clearcaseiq_sign').id).toBe('clearcaseiq_sign')
  })

  it('createEnvelope refuses HIPAA when HIPAA toggle is off', async () => {
    vi.mocked(isClearCaseIqSignHipaaCapableEnv).mockReturnValue(true)
    vi.mocked(isClearCaseIqSignHipaaEnabled).mockResolvedValue(false)
    await expect(
      clearcaseiqSignProvider.createEnvelope({
        documentType: 'hipaa_authorization',
        title: 'HIPAA',
        signerName: 'A',
        signerEmail: 'a@example.com',
        filePath: '/tmp/x.pdf',
      }),
    ).rejects.toBeInstanceOf(ESignNotConfiguredError)
  })

  it('createEnvelope throws not-configured when retainers toggle is off', async () => {
    vi.mocked(isClearCaseIqSignRetainersEnabled).mockResolvedValue(false)
    await expect(
      clearcaseiqSignProvider.createEnvelope({
        documentType: 'retainer',
        title: 'Retainer',
        signerName: 'A',
        signerEmail: 'a@example.com',
        filePath: '/tmp/x.pdf',
      }),
    ).rejects.toBeInstanceOf(ESignNotConfiguredError)
  })

  it('createEnvelope requires lead/attorney metadata when toggles are on', async () => {
    vi.mocked(isClearCaseIqSignRetainersEnabled).mockResolvedValue(true)
    await expect(
      clearcaseiqSignProvider.createEnvelope({
        documentType: 'retainer',
        title: 'Retainer',
        signerName: 'A',
        signerEmail: 'a@example.com',
        filePath: '/tmp/x.pdf',
      }),
    ).rejects.toThrow(/metadata\.leadId/)
  })

  it('exposes reminder and correct-email provider methods', () => {
    expect(typeof clearcaseiqSignProvider.sendReminder).toBe('function')
    expect(typeof clearcaseiqSignProvider.updateSignerEmail).toBe('function')
  })
})

describe('toDocumentEnvelopeStatus', () => {
  it('maps ClearCaseIQ Sign states onto DocumentEnvelope statuses', () => {
    expect(toDocumentEnvelopeStatus('DRAFT')).toBe('draft')
    expect(toDocumentEnvelopeStatus('SENT')).toBe('sent')
    expect(toDocumentEnvelopeStatus('IN_PROGRESS')).toBe('sent')
    expect(toDocumentEnvelopeStatus('FINALIZING')).toBe('sealing')
    expect(toDocumentEnvelopeStatus('COMPLETED')).toBe('signed')
    expect(toDocumentEnvelopeStatus('DECLINED')).toBe('declined')
    expect(toDocumentEnvelopeStatus('VOIDED')).toBe('voided')
    expect(toDocumentEnvelopeStatus('EXPIRED')).toBe('expired')
    expect(toDocumentEnvelopeStatus('FINALIZATION_FAILED')).toBe('failed')
  })
})

describe('documenso provider surface', () => {
  it('exposes reminder, void, and correct-email methods', async () => {
    const { documensoProvider } = await import('./documenso')
    expect(typeof documensoProvider.sendReminder).toBe('function')
    expect(typeof documensoProvider.voidEnvelope).toBe('function')
    expect(typeof documensoProvider.updateSignerEmail).toBe('function')
  })
})
