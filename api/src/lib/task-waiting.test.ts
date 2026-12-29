import { describe, expect, it } from 'vitest'
import { waitingFor, waitingSignals } from './task-waiting'

const at = (s: string) => new Date(`${s}T12:00:00Z`)

describe('waiting on others', () => {
  it('an open request to the client waits on the client for each requested document', () => {
    const signals = waitingSignals(
      [{ requestedDocs: JSON.stringify(['police_report', 'injury_photos']), status: 'pending', targetType: 'plaintiff', createdAt: at('2026-12-01') }],
      [],
    )
    expect(signals.get('police_report')).toMatchObject({ who: 'client', what: 'police report' })
    expect(signals.get('photos')?.who).toBe('client')
  })

  it('a request to a carrier or provider names them', () => {
    const signals = waitingSignals(
      [
        { requestedDocs: JSON.stringify(['dec_page']), status: 'partial', targetType: 'opposing_party', recipientName: 'State Farm', createdAt: at('2026-12-01') },
        { requestedDocs: JSON.stringify(['medical_records', 'medical_bills']), status: 'pending', targetType: 'opposing_party', recipientRole: 'provider', createdAt: at('2026-12-02') },
      ],
      [],
    )
    expect(signals.get('defendant_policy_limits')?.who).toBe('State Farm')
    expect(signals.get('medical_records')?.who).toBe('provider')
    expect(signals.get('bills')?.what).toBe('bills')
  })

  it('a fulfilled request waits on nobody', () => {
    const signals = waitingSignals([{ requestedDocs: '["police_report"]', status: 'completed', createdAt: at('2026-12-01') }], [])
    expect(signals.size).toBe(0)
  })

  it('an unsigned retainer or HIPAA envelope waits on the client; a client-signed one is the firm’s to countersign', () => {
    const signals = waitingSignals(
      [],
      [
        { documentType: 'retainer', status: 'viewed', title: 'Retainer', createdAt: at('2026-12-01') },
        { documentType: 'hipaa_authorization', status: 'sent', clientSignedAt: at('2026-12-03'), createdAt: at('2026-12-02') },
      ],
    )
    expect(signals.get('confirm_retainer')).toMatchObject({ who: 'client', what: 'signature on Retainer' })
    expect(signals.has('hipaa')).toBe(false)
  })

  it('reports the oldest outstanding request for a piece of work', () => {
    const signals = waitingSignals(
      [
        { requestedDocs: '["medical_records"]', status: 'pending', recipientName: 'Dr. Lin', targetType: 'opposing_party', createdAt: at('2026-12-05') },
        { requestedDocs: '["medical_records"]', status: 'pending', targetType: 'plaintiff', createdAt: at('2026-11-20') },
      ],
      [],
    )
    expect(signals.get('medical_records')?.who).toBe('client')
  })

  it('tolerates malformed requestedDocs', () => {
    expect(waitingSignals([{ requestedDocs: 'not json', status: 'pending', createdAt: at('2026-12-01') }], []).size).toBe(0)
  })

  it('a task waits when any of its work keys does', () => {
    const signals = waitingSignals([{ requestedDocs: '["medical_bills"]', status: 'pending', createdAt: at('2026-12-01') }], [])
    expect(waitingFor(['medical_records', 'bills'], signals)?.what).toBe('bills')
    expect(waitingFor(['police_report'], signals)).toBeNull()
  })
})
