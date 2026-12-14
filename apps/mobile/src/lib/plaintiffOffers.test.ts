import { describe, expect, it } from 'vitest'
import { isOfferDecisionAllowed, offerDecisionState, offerExpiryLabel } from './plaintiffOffers'

describe('plaintiff offer decisions', () => {
  const now = Date.parse('2026-12-14T12:00:00.000Z')

  it('allows a pending unexpired decision', () => {
    const offer = { clientDecision: 'pending' as const, expiresAt: '2026-12-15T12:00:00.000Z' }
    expect(offerDecisionState(offer, now)).toBe('pending')
    expect(isOfferDecisionAllowed(offer, now)).toBe(true)
    expect(offerExpiryLabel(offer.expiresAt, now)).toBe('Expires in 24 hours')
  })

  it('blocks an expired pending decision', () => {
    const offer = { clientDecision: 'pending' as const, expiresAt: '2026-12-14T11:59:59.000Z' }
    expect(offerDecisionState(offer, now)).toBe('expired')
    expect(isOfferDecisionAllowed(offer, now)).toBe(false)
  })

  it('preserves a completed decision even after expiry', () => {
    expect(
      offerDecisionState({ clientDecision: 'accepted', expiresAt: '2026-12-01T00:00:00.000Z' }, now)
    ).toBe('accepted')
  })
})
