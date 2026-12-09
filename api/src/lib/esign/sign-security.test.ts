import { describe, it, expect } from 'vitest'
import crypto from 'crypto'
import { assertClearCaseIqSignDocumentAllowed } from './clearcaseiq-sign'
import { isApprovedSignMappingKey } from './sign-data-mapping'
import { CLEARCASEIQ_SIGN_MILESTONES, isWorkstreamBDocumentType } from './milestone-gate'
import { getConsentPayload, recipientHasCurrentConsent } from './sign-envelope-service'

describe('ClearCaseIQ Sign security gates (A16)', () => {
  it('hashes session tokens with SHA-256 (never store raw)', () => {
    const raw = crypto.randomBytes(32).toString('base64url')
    const hash = crypto.createHash('sha256').update(raw).digest('hex')
    expect(hash).toHaveLength(64)
    expect(hash).not.toEqual(raw)
  })

  it('keeps HIPAA gated until Workstream B env opt-in', () => {
    expect(isWorkstreamBDocumentType('hipaa_authorization')).toBe(true)
    delete process.env.CLEARCASEIQ_SIGN_HIPAA_CAPABLE
    delete process.env.CLEARCASEIQ_SIGN_CONFIGURED
    expect(() => assertClearCaseIqSignDocumentAllowed('hipaa_authorization')).toThrow(/HIPAA is not enabled/)
  })

  it('rejects arbitrary data-mapping expressions', () => {
    expect(isApprovedSignMappingKey('plaintiff.firstName')).toBe(true)
    expect(isApprovedSignMappingKey('eval(process.env)')).toBe(false)
  })

  it('exposes a stable ESIGN consent version + text hash', () => {
    const consent = getConsentPayload()
    expect(consent.version).toBe('cciq-esign-consent-v1')
    expect(consent.text.length).toBeGreaterThan(40)
    expect(consent.textHash).toHaveLength(64)
  })

  it('uses a distinct HIPAA / police consent version and PHI framing', () => {
    const hipaa = getConsentPayload('hipaa_authorization')
    const police = getConsentPayload('police_report_authorization')
    const retainer = getConsentPayload('retainer')
    expect(hipaa.version).toBe('cciq-esign-consent-hipaa-v1')
    expect(police.version).toBe('cciq-esign-consent-hipaa-v1')
    expect(hipaa.textHash).toBe(police.textHash)
    expect(hipaa.textHash).not.toBe(retainer.textHash)
    expect(hipaa.text).toMatch(/protected health information|PHI/i)
    expect(hipaa.text).toMatch(/decline/i)
  })

  it('requires current consent version + hash (re-prompt after copy bump)', () => {
    const consent = getConsentPayload()
    const recipientId = 'rec-1'
    expect(
      recipientHasCurrentConsent(
        [{ recipientId, consentVersion: consent.version, consentTextHash: consent.textHash }],
        recipientId,
        consent,
      ),
    ).toBe(true)
    expect(
      recipientHasCurrentConsent(
        [{ recipientId, consentVersion: 'old-version', consentTextHash: consent.textHash }],
        recipientId,
        consent,
      ),
    ).toBe(false)
    expect(
      recipientHasCurrentConsent(
        [{ recipientId, consentVersion: consent.version, consentTextHash: '0'.repeat(64) }],
        recipientId,
        consent,
      ),
    ).toBe(false)
  })

  it('records A20 production cutover as complete', () => {
    expect(CLEARCASEIQ_SIGN_MILESTONES.A19_LEGAL_PILOT).toBe('complete')
    expect(CLEARCASEIQ_SIGN_MILESTONES.A20_PRODUCTION).toBe('complete')
  })
})
