import { describe, expect, it } from 'vitest'
import { LEGAL_VERIFICATION_UNAVAILABLE, splitSharedReasons, type LegalVerification } from './legalVerification'

const verification = (...codes: string[]): LegalVerification => ({
  required: codes.length > 0,
  plaintiffNotice: null,
  reasons: codes.map((code) => ({ code, text: code })),
})

describe('splitSharedReasons', () => {
  it('lifts reasons common to every row and leaves the rest on the row', () => {
    const a = verification('attorney_review_pending', 'accrual_date_provisional')
    const b = verification('unsupported_jurisdiction', 'accrual_date_provisional')
    const { shared, own } = splitSharedReasons([a, b])
    expect(shared.map((r) => r.code)).toEqual(['accrual_date_provisional'])
    expect(own(a).map((r) => r.code)).toEqual(['attorney_review_pending'])
    expect(own(b).map((r) => r.code)).toEqual(['unsupported_jurisdiction'])
  })

  it('keeps every reason on the row when there is only one', () => {
    const only = verification('attorney_review_pending')
    const { shared, own } = splitSharedReasons([only])
    expect(shared).toEqual([])
    expect(own(only)).toHaveLength(1)
  })

  it('treats a missing result as unverified, not as verified', () => {
    const { own } = splitSharedReasons([undefined])
    expect(own(undefined)).toEqual(LEGAL_VERIFICATION_UNAVAILABLE.reasons)
    expect(LEGAL_VERIFICATION_UNAVAILABLE.required).toBe(true)
  })
})
