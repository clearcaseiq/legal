import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('./clearcaseiq-sign-flags', async () => {
  const actual = await vi.importActual<typeof import('./clearcaseiq-sign-flags')>('./clearcaseiq-sign-flags')
  return {
    ...actual,
    isClearCaseIqSignRetainersEnabled: vi.fn(async () => false),
    isClearCaseIqSignHipaaEnabled: vi.fn(async () => false),
    isClearCaseIqSignHipaaCapableEnv: vi.fn(() => false),
  }
})

vi.mock('./connections', () => ({
  firmHasDropboxSignConnection: vi.fn(async () => false),
  resolveDropboxApiKeyForFirm: vi.fn(async () => process.env.DROPBOX_SIGN_API_KEY || null),
  listDropboxSignApiKeysForWebhookVerification: vi.fn(async () => []),
  listESignConnections: vi.fn(async () => []),
  upsertDropboxSignConnection: vi.fn(),
  disconnectESignConnection: vi.fn(),
}))

import { assertClearCaseIqSignDocumentAllowed } from './clearcaseiq-sign'
import {
  isClearCaseIqSignHipaaCapableEnv,
  isClearCaseIqSignHipaaEnabled,
  isClearCaseIqSignRetainersEnabled,
} from './clearcaseiq-sign-flags'
import { getConsentPayload } from './sign-envelope-service'
import { isProviderHipaaCapableForFirm, listESignatureProvidersForFirm } from './index'
import { CLEARCASEIQ_SIGN_WORKSTREAM_B_MILESTONES } from './milestone-gate'

describe('HIPAA send-path gates (Workstream B)', () => {
  const prevConfigured = process.env.CLEARCASEIQ_SIGN_CONFIGURED
  const prevHipaa = process.env.CLEARCASEIQ_SIGN_HIPAA_CAPABLE

  beforeEach(() => {
    vi.mocked(isClearCaseIqSignRetainersEnabled).mockResolvedValue(false)
    vi.mocked(isClearCaseIqSignHipaaEnabled).mockResolvedValue(false)
    vi.mocked(isClearCaseIqSignHipaaCapableEnv).mockReturnValue(false)
    process.env.CLEARCASEIQ_SIGN_CONFIGURED = 'true'
    process.env.CLEARCASEIQ_SIGN_HIPAA_CAPABLE = 'true'
  })

  afterEach(() => {
    if (prevConfigured === undefined) delete process.env.CLEARCASEIQ_SIGN_CONFIGURED
    else process.env.CLEARCASEIQ_SIGN_CONFIGURED = prevConfigured
    if (prevHipaa === undefined) delete process.env.CLEARCASEIQ_SIGN_HIPAA_CAPABLE
    else process.env.CLEARCASEIQ_SIGN_HIPAA_CAPABLE = prevHipaa
  })

  it('B5 is complete so production-cleared path is unblocked in code', () => {
    expect(CLEARCASEIQ_SIGN_WORKSTREAM_B_MILESTONES.B5_LEGAL_BAA_REVIEW).toBe('complete')
  })

  it('refuses ClearCaseIQ Sign HIPAA for a firm without the HIPAA toggle', async () => {
    vi.mocked(isClearCaseIqSignHipaaCapableEnv).mockReturnValue(true)
    vi.mocked(isClearCaseIqSignHipaaEnabled).mockResolvedValue(false)
    expect(await isProviderHipaaCapableForFirm('clearcaseiq_sign', 'firm-off')).toBe(false)
    const meta = (await listESignatureProvidersForFirm('firm-off')).find((p) => p.id === 'clearcaseiq_sign')
    expect(meta?.hipaaCapable).toBe(false)
  })

  it('allows ClearCaseIQ Sign HIPAA when env + firm toggle are on', async () => {
    vi.mocked(isClearCaseIqSignHipaaCapableEnv).mockReturnValue(true)
    vi.mocked(isClearCaseIqSignHipaaEnabled).mockResolvedValue(true)
    expect(() => assertClearCaseIqSignDocumentAllowed('hipaa_authorization')).not.toThrow()
    expect(await isProviderHipaaCapableForFirm('clearcaseiq_sign', 'firm-on')).toBe(true)
  })

  it('keeps Dropbox Sign declared HIPAA-capable independent of ClearCaseIQ Sign firm toggles', async () => {
    const { dropboxSignProvider } = await import('./dropbox-sign')
    expect(dropboxSignProvider.meta().hipaaCapable).toBe(true)
    vi.mocked(isClearCaseIqSignHipaaEnabled).mockResolvedValue(false)
    const cciq = (await listESignatureProvidersForFirm('firm-off')).find((p) => p.id === 'clearcaseiq_sign')
    expect(cciq?.hipaaCapable).toBe(false)
  })

  it('guest HIPAA consent differs from retainer consent', () => {
    const hipaa = getConsentPayload('hipaa_authorization')
    const retainer = getConsentPayload('retainer')
    expect(hipaa.version).toBe('cciq-esign-consent-hipaa-v1')
    expect(retainer.version).toBe('cciq-esign-consent-v1')
    expect(hipaa.text).toMatch(/PHI|protected health information/i)
  })
})
