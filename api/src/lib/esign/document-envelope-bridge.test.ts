import { describe, it, expect } from 'vitest'
import { resolveBridgedViewStatus, toDocumentEnvelopeStatus } from './document-envelope-bridge'

describe('toDocumentEnvelopeStatus', () => {
  it('maps FINALIZATION_FAILED to failed (not open/sent)', () => {
    expect(toDocumentEnvelopeStatus('FINALIZATION_FAILED')).toBe('failed')
  })

  it('maps FINALIZING to sealing while seal is in flight', () => {
    expect(toDocumentEnvelopeStatus('FINALIZING')).toBe('sealing')
  })

  it('maps COMPLETED to signed', () => {
    expect(toDocumentEnvelopeStatus('COMPLETED')).toBe('signed')
  })
})

describe('resolveBridgedViewStatus', () => {
  it('keeps sent when no recipient has opened', () => {
    expect(resolveBridgedViewStatus('SENT', [{ status: 'NOTIFIED' }])).toBe('sent')
    expect(resolveBridgedViewStatus('IN_PROGRESS', [{ status: 'PENDING' }])).toBe('sent')
  })

  it('projects viewed after first open while SignatureEnvelope is still open', () => {
    expect(resolveBridgedViewStatus('SENT', [{ status: 'VIEWED', viewedAt: new Date() }])).toBe('viewed')
    expect(resolveBridgedViewStatus('IN_PROGRESS', [{ status: 'CONSENTED' }])).toBe('viewed')
    expect(resolveBridgedViewStatus('SENT', [{ status: 'SIGNED' }])).toBe('viewed')
  })

  it('does not override terminal bridge statuses', () => {
    expect(resolveBridgedViewStatus('COMPLETED', [{ status: 'SIGNED' }])).toBe('signed')
    expect(resolveBridgedViewStatus('DECLINED', [{ status: 'VIEWED' }])).toBe('declined')
    expect(resolveBridgedViewStatus('VOIDED', [{ viewedAt: new Date() }])).toBe('voided')
  })
})
