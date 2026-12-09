import { describe, it, expect } from 'vitest'
import { isWorkstreamBDocumentType } from './milestone-gate'

describe('Workstream B provider / decline parity helpers', () => {
  it('treats HIPAA and police as Workstream B for hipaaCapable gating', () => {
    expect(isWorkstreamBDocumentType('hipaa_authorization')).toBe(true)
    expect(isWorkstreamBDocumentType('police_report_authorization')).toBe(true)
    expect(isWorkstreamBDocumentType('retainer')).toBe(false)
  })

  it('defaults allowDecline for both Workstream B document types', () => {
    const defaultAllowDecline = (documentType: string, override?: boolean) =>
      override ??
      (documentType === 'hipaa_authorization' || documentType === 'police_report_authorization')

    expect(defaultAllowDecline('hipaa_authorization')).toBe(true)
    expect(defaultAllowDecline('police_report_authorization')).toBe(true)
    expect(defaultAllowDecline('retainer')).toBe(false)
    expect(defaultAllowDecline('retainer', true)).toBe(true)
  })
})
