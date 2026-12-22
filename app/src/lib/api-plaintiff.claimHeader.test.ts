import { beforeEach, describe, expect, it, vi } from 'vitest'

const { post } = vi.hoisted(() => ({ post: vi.fn() }))
vi.mock('./http', () => ({ default: { post, get: vi.fn() } }))
vi.mock('./pendingRegistration', () => ({
  getCaseClaimToken: (id: string) => (id === 'case-with-token' ? 'signed-claim' : null),
  saveCaseClaimToken: vi.fn(),
}))

import { analyzeCaseWithChatGPT } from './api-plaintiff'

describe('intake analysis call', () => {
  beforeEach(() => post.mockReset().mockResolvedValue({ data: {} }))

  // The API refuses to start a paid analysis for a caller who only knows the case id.
  it('sends the guest claim token so the intake browser may start the analysis', async () => {
    await analyzeCaseWithChatGPT('case-with-token')
    expect(post).toHaveBeenCalledWith('/v1/chatgpt/analyze/case-with-token', undefined, { headers: { 'X-Case-Claim': 'signed-claim' } })
  })

  it('sends no claim header when this browser has no token', async () => {
    await analyzeCaseWithChatGPT('other-case')
    expect(post).toHaveBeenCalledWith('/v1/chatgpt/analyze/other-case', undefined, { headers: undefined })
  })
})
