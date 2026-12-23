import { createHash } from 'crypto'

export const IDEMPOTENCY_HEADER = 'idempotency-key'

const KEY_PATTERN = /^[A-Za-z0-9_-]{16,128}$/

export type IdempotencyKeyParse =
  | { ok: true; key: string | null }
  | { ok: false; error: string }

/** A missing header is allowed (older clients); a present but malformed one is not. */
export function parseIdempotencyKey(header: string | string[] | undefined): IdempotencyKeyParse {
  if (header === undefined) return { ok: true, key: null }
  const value = Array.isArray(header) ? header[0] : header
  const key = value?.trim() ?? ''
  if (!KEY_PATTERN.test(key)) {
    return { ok: false, error: 'Idempotency-Key must be 16-128 characters of letters, digits, "-" or "_".' }
  }
  return { ok: true, key }
}

/**
 * Keys are scoped to the submitter so one account can never resolve to another
 * account's case. Guests share a scope; their keys are random per intake draft,
 * so holding the key is equivalent to holding the original request.
 */
export function assessmentCreationKey(key: string, userId: string | null | undefined): string {
  const scope = userId ? `user:${userId}` : 'guest'
  return createHash('sha256').update(`assessment-create\u0000${scope}\u0000${key}`).digest('hex')
}

export function isCreationKeyConflict(error: unknown): boolean {
  const e = error as { code?: string; meta?: { target?: unknown } } | null
  if (e?.code !== 'P2002') return false
  const target = e.meta?.target
  if (Array.isArray(target)) return target.includes('creationKey')
  return typeof target === 'string' && target.includes('creationKey')
}
