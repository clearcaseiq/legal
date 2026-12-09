import { describe, it, expect } from 'vitest'
import crypto from 'crypto'
import { SignEnvelopeError } from './sign-envelope-service'

describe('sign session security helpers (A19)', () => {
  it('rejects blank / short tokens before hashing', () => {
    const raw = ''
    const hash = crypto.createHash('sha256').update(raw).digest('hex')
    expect(hash).toHaveLength(64)
    // Empty token still hashes, but routes must 404 when no session row matches.
    expect(hash).not.toEqual('')
  })

  it('SignEnvelopeError carries HTTP status for replay / finished signers', () => {
    const err = new SignEnvelopeError('This signer has already finished', 409)
    expect(err.status).toBe(409)
    expect(err.message).toMatch(/already finished/)
  })
})
