import { beforeEach, describe, expect, it, vi } from 'vitest'

const { post } = vi.hoisted(() => ({ post: vi.fn() }))
vi.mock('./http', () => ({ default: { post, get: vi.fn() } }))
vi.mock('./pendingRegistration', () => ({
  getCaseClaimToken: () => null,
  saveCaseClaimToken: vi.fn(),
}))

import { clearSubmitIdempotencyKey, createAssessment, getSubmitIdempotencyKey } from './api-plaintiff'

describe('assessment submit idempotency key', () => {
  beforeEach(() => {
    localStorage.clear()
    post.mockReset().mockResolvedValue({ data: { assessment_id: 'asm-1' } })
  })

  it('keeps one key per draft, so a retry after a timeout or reload reuses it', () => {
    const first = getSubmitIdempotencyKey()
    expect(first).toMatch(/^[A-Za-z0-9_-]{16,128}$/)
    expect(getSubmitIdempotencyKey()).toBe(first)
  })

  it('starts a new key once the draft is cleared', () => {
    const first = getSubmitIdempotencyKey()
    clearSubmitIdempotencyKey()
    expect(getSubmitIdempotencyKey()).not.toBe(first)
  })

  it('sends the key as the Idempotency-Key header', async () => {
    await createAssessment({ claimType: 'auto' }, { idempotencyKey: 'key-0123456789abcdef' })
    expect(post).toHaveBeenCalledWith('/v1/assessments', { claimType: 'auto' }, { headers: { 'Idempotency-Key': 'key-0123456789abcdef' } })
  })

  it('sends no header for callers without a key', async () => {
    await createAssessment({ claimType: 'auto' })
    expect(post).toHaveBeenCalledWith('/v1/assessments', { claimType: 'auto' }, undefined)
  })
})
