import { describe, expect, it } from 'vitest'
import {
  availableProviders,
  findOutstanding,
  initialSendDocType,
  needsCountersign,
  selectableTemplates,
  sendsAsType,
  validateSend,
} from './esignSend'

describe('esignSend', () => {
  it('maps the web ?doc= deep link to the starting document type', () => {
    expect(initialSendDocType('retainer')).toBe('retainer')
    expect(initialSendDocType('police')).toBe('police_report_authorization')
    expect(initialSendDocType('hipaa_authorization')).toBe('hipaa_authorization')
    expect(initialSendDocType(undefined)).toBe('hipaa_authorization')
  })

  it('offers only HIPAA-capable providers for HIPAA and police authorizations', () => {
    const providers = [
      { id: 'a', configured: true, hipaaCapable: false },
      { id: 'b', configured: true, hipaaCapable: true },
      { id: 'c', configured: false, hipaaCapable: true },
    ]
    expect(availableProviders(providers, 'hipaa_authorization').map((p) => p.id)).toEqual(['b'])
    expect(availableProviders(providers, 'police_report_authorization').map((p) => p.id)).toEqual(['b'])
    expect(availableProviders(providers, 'retainer').map((p) => p.id)).toEqual(['a', 'b'])
  })

  it('prefers ClearCaseIQ Sign first for retainers and HIPAA when configured', () => {
    const providers = [
      { id: 'dropbox_sign', configured: true, hipaaCapable: true },
      { id: 'clearcaseiq_sign', configured: true, hipaaCapable: true },
    ]
    expect(availableProviders(providers, 'retainer').map((p) => p.id)).toEqual([
      'clearcaseiq_sign',
      'dropbox_sign',
    ])
    expect(availableProviders(providers, 'hipaa_authorization').map((p) => p.id)[0]).toBe(
      'clearcaseiq_sign',
    )
  })

  it('filters firm templates by document type and resolves the send type', () => {
    const templates = [
      { id: '1', name: 'Contingency Agreement', suggestedDocumentType: 'other' },
      { id: '2', name: 'Medical release', suggestedDocumentType: 'hipaa_authorization' },
      { id: '3', name: 'Intake letter', suggestedDocumentType: 'fee_agreement' },
      { id: '4', name: 'Police report auth', suggestedDocumentType: 'police_report_authorization' },
    ]
    expect(selectableTemplates(templates, 'retainer', 'firm').map((t) => t.id)).toEqual(['1'])
    expect(selectableTemplates(templates, 'hipaa_authorization', 'firm').map((t) => t.id)).toEqual(['2'])
    expect(selectableTemplates(templates, 'police_report_authorization', 'firm').map((t) => t.id)).toEqual(['4'])
    expect(selectableTemplates(templates, 'firm_template', 'platform')).toHaveLength(4)
    expect(sendsAsType('firm_template', 'platform', templates[2])).toBe('fee_agreement')
    expect(sendsAsType('retainer', 'firm', templates[0])).toBe('retainer')
    expect(sendsAsType('police_report_authorization', 'firm', templates[3])).toBe('police_report_authorization')
    expect(needsCountersign(sendsAsType('firm_template', 'platform', templates[2]))).toBe(true)
    expect(needsCountersign('hipaa_authorization')).toBe(false)
  })

  it('detects an open envelope of the same kind', () => {
    const envelopes = [
      { documentType: 'retainer', title: 'Retainer — Ann', status: 'signed' },
      { documentType: 'hipaa_authorization', title: 'HIPAA — Ann', status: 'sent' },
    ]
    expect(findOutstanding(envelopes, 'retainer', 'platform')).toBeUndefined()
    expect(findOutstanding(envelopes, 'hipaa_authorization', 'platform')?.title).toBe('HIPAA — Ann')
  })

  it('validates the send form like the web', () => {
    const base = { docType: 'retainer' as const, source: 'platform' as const, signerName: 'Ann', signerEmail: 'ann@x.com', hasTemplates: false, hasFile: false }
    expect(validateSend({ ...base, signerEmail: '' })).toMatch(/required/)
    expect(validateSend({ ...base, countersigner: { name: 'Bo', email: 'bad' } })).toMatch(/countersigning/)
    expect(validateSend({ ...base, countersigner: { name: 'Bo', email: 'bo@firm.com' } })).toBeNull()
    expect(validateSend({ ...base, docType: 'fee_agreement' })).toMatch(/PDF/)
    expect(validateSend({ ...base, docType: 'firm_template' })).toMatch(/No firm templates/)
  })
})
