import type { PlaintiffNegotiationEntry } from './api'

export type OfferDecisionState = 'pending' | 'accepted' | 'declined' | 'expired' | 'informational'

export function offerDecisionState(
  entry: Pick<PlaintiffNegotiationEntry, 'clientDecision' | 'expiresAt'>,
  now = Date.now()
): OfferDecisionState {
  if (entry.clientDecision === 'accepted' || entry.clientDecision === 'declined') {
    return entry.clientDecision
  }
  const expiry = entry.expiresAt ? Date.parse(entry.expiresAt) : Number.NaN
  if (Number.isFinite(expiry) && expiry <= now) return 'expired'
  return entry.clientDecision === 'pending' ? 'pending' : 'informational'
}

export function isOfferDecisionAllowed(
  entry: Pick<PlaintiffNegotiationEntry, 'clientDecision' | 'expiresAt'>,
  now = Date.now()
): boolean {
  return offerDecisionState(entry, now) === 'pending'
}

export function offerExpiryLabel(expiresAt?: string | null, now = Date.now()): string | null {
  if (!expiresAt) return null
  const value = Date.parse(expiresAt)
  if (!Number.isFinite(value)) return null
  if (value <= now) return 'Expired'
  const hours = Math.ceil((value - now) / 3_600_000)
  if (hours < 48) return `Expires in ${hours} hour${hours === 1 ? '' : 's'}`
  const days = Math.ceil(hours / 24)
  return `Expires in ${days} days`
}
