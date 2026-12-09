import { describe, it, expect, afterEach } from 'vitest'
import {
  CLEARCASEIQ_SIGN_WORKSTREAM_B_MILESTONES,
  assertWorkstreamBMilestoneReady,
  isWorkstreamBDocumentType,
} from './milestone-gate'
import { validateSignTemplateFields } from './sign-template-fields'
import { normalizeSignDocumentType } from './signature-template-categories'
import { isClearCaseIqSignHipaaCapableEnv } from './clearcaseiq-sign-flags'
import { assertClearCaseIqSignDocumentAllowed } from './clearcaseiq-sign'

describe('Workstream B — HIPAA / police authorizations', () => {
  const prevConfigured = process.env.CLEARCASEIQ_SIGN_CONFIGURED
  const prevHipaa = process.env.CLEARCASEIQ_SIGN_HIPAA_CAPABLE

  afterEach(() => {
    if (prevConfigured === undefined) delete process.env.CLEARCASEIQ_SIGN_CONFIGURED
    else process.env.CLEARCASEIQ_SIGN_CONFIGURED = prevConfigured
    if (prevHipaa === undefined) delete process.env.CLEARCASEIQ_SIGN_HIPAA_CAPABLE
    else process.env.CLEARCASEIQ_SIGN_HIPAA_CAPABLE = prevHipaa
  })

  it('marks B1–B4 complete and keeps B5 legal/BAA pending', () => {
    expect(CLEARCASEIQ_SIGN_WORKSTREAM_B_MILESTONES.B1_HIPAA_FLAGS_PROVIDER).toBe('complete')
    expect(CLEARCASEIQ_SIGN_WORKSTREAM_B_MILESTONES.B4_SECURITY_TESTS).toBe('complete')
    expect(CLEARCASEIQ_SIGN_WORKSTREAM_B_MILESTONES.B5_LEGAL_BAA_REVIEW).toBe('pending_approval')
    expect(() => assertWorkstreamBMilestoneReady('B5_LEGAL_BAA_REVIEW')).toThrow(/pending_approval/)
  })

  it('classifies HIPAA and police-report as Workstream B', () => {
    expect(isWorkstreamBDocumentType('hipaa_authorization')).toBe(true)
    expect(isWorkstreamBDocumentType('police_report_authorization')).toBe(true)
    expect(isWorkstreamBDocumentType('retainer')).toBe(false)
  })

  it('allows HIPAA template document types and plaintiff-only layouts', () => {
    expect(normalizeSignDocumentType('hipaa_authorization')).toBe('hipaa_authorization')
    const result = validateSignTemplateFields(
      [
        {
          id: 'f_client_sig',
          fieldType: 'signature',
          page: 0,
          x: 0.1,
          y: 0.7,
          width: 0.35,
          height: 0.06,
          recipientRole: 'plaintiff',
          required: true,
          readOnly: false,
        },
        {
          id: 'f_client_date',
          fieldType: 'date_signed',
          page: 0,
          x: 0.55,
          y: 0.72,
          width: 0.25,
          height: 0.04,
          recipientRole: 'plaintiff',
          required: true,
          readOnly: false,
        },
      ],
      { pageCount: 1, documentType: 'hipaa_authorization' },
    )
    expect('fields' in result).toBe(true)
  })

  it('gates HIPAA capability on env + does not allow without it', () => {
    delete process.env.CLEARCASEIQ_SIGN_CONFIGURED
    delete process.env.CLEARCASEIQ_SIGN_HIPAA_CAPABLE
    expect(isClearCaseIqSignHipaaCapableEnv()).toBe(false)
    expect(() => assertClearCaseIqSignDocumentAllowed('hipaa_authorization')).toThrow(/HIPAA is not enabled/)

    process.env.CLEARCASEIQ_SIGN_CONFIGURED = 'true'
    process.env.CLEARCASEIQ_SIGN_HIPAA_CAPABLE = 'true'
    expect(isClearCaseIqSignHipaaCapableEnv()).toBe(true)
    expect(() => assertClearCaseIqSignDocumentAllowed('hipaa_authorization')).not.toThrow()
  })
})

describe('Workstream B decline semantics', () => {
  it('HIPAA layouts do not require attorney countersignature fields', () => {
    const withAttorney = validateSignTemplateFields(
      [
        {
          id: 'f_client_sig',
          fieldType: 'signature',
          page: 0,
          x: 0.1,
          y: 0.7,
          width: 0.3,
          height: 0.05,
          recipientRole: 'plaintiff',
          required: true,
          readOnly: false,
        },
        {
          id: 'f_atty',
          fieldType: 'signature',
          page: 0,
          x: 0.5,
          y: 0.7,
          width: 0.3,
          height: 0.05,
          recipientRole: 'attorney',
          required: true,
          readOnly: false,
        },
      ],
      { pageCount: 1, documentType: 'hipaa_authorization' },
    )
    expect('error' in withAttorney).toBe(true)
    if ('error' in withAttorney) expect(withAttorney.error).toMatch(/countersigned|attorney fields/i)
  })
})
