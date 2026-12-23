import { beforeEach, describe, expect, it, vi } from 'vitest'

const { post } = vi.hoisted(() => ({ post: vi.fn() }))
vi.mock('./http', () => ({ default: { post, get: vi.fn() } }))
vi.mock('./pendingRegistration', () => ({
  getCaseClaimToken: () => null,
  saveCaseClaimToken: vi.fn(),
}))

import { clearSubmitIdempotencyKey, createAssessment, getSubmitIdempotencyKey, submitIntakeAssessment } from './api-plaintiff'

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

describe('submitIntakeAssessment', () => {
  beforeEach(() => {
    localStorage.clear()
    post.mockReset()
  })

  const created = { data: { assessment_id: 'asm-1', reference_code: 'CCIQ-AB12CD' } }
  const replayed = { data: { assessment_id: 'asm-1', reference_code: 'CCIQ-AB12CD', replayed: true } }

  it('retries a timed-out submit with the same key and reports no change when the answers are the same', async () => {
    post.mockRejectedValueOnce(Object.assign(new Error('timeout of 30000ms exceeded'), { code: 'ECONNABORTED' }))
    await expect(submitIntakeAssessment({ claimType: 'auto', narrative: 'a' })).rejects.toThrow('timeout')

    post.mockResolvedValueOnce(replayed)
    const result = await submitIntakeAssessment({ claimType: 'auto', narrative: 'a' })

    const keys = post.mock.calls.map(call => call[2].headers['Idempotency-Key'])
    expect(keys[0]).toBe(keys[1])
    expect(result).toEqual({ assessmentId: 'asm-1', referenceCode: 'CCIQ-AB12CD', replayed: true, answersChangedSinceCreated: false })
  })

  it('flags answers edited after the attempt that created the case', async () => {
    post.mockRejectedValueOnce(new Error('timeout'))
    await expect(submitIntakeAssessment({ claimType: 'auto', narrative: 'a' })).rejects.toThrow()

    post.mockResolvedValueOnce(replayed)
    const result = await submitIntakeAssessment({ claimType: 'auto', narrative: 'a, with more detail' })

    expect(result.answersChangedSinceCreated).toBe(true)
  })

  it('treats a first, successful submit as new', async () => {
    post.mockResolvedValueOnce(created)
    expect(await submitIntakeAssessment({ claimType: 'auto' })).toMatchObject({ replayed: false, answersChangedSinceCreated: false })
  })

  it('gives a separate draft its own key once the previous one is cleared', async () => {
    post.mockResolvedValue(created)
    await submitIntakeAssessment({ claimType: 'auto' })
    clearSubmitIdempotencyKey()
    await submitIntakeAssessment({ claimType: 'slip_fall' })

    const keys = post.mock.calls.map(call => call[2].headers['Idempotency-Key'])
    expect(keys[0]).not.toBe(keys[1])
  })
})
