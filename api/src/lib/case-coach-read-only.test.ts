import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  assessment: vi.fn(),
  loadInput: vi.fn(),
  syncAnswers: vi.fn(),
}))
vi.mock('./prisma', () => ({ prisma: { assessment: { findUnique: mocks.assessment } } }))
vi.mock('./underwriting-input', () => ({ loadUnderwritingInput: mocks.loadInput }))
vi.mock('./question-facts-sync', () => ({ syncAllQuestionAnswersToCaseFacts: mocks.syncAnswers }))

import { buildCaseCoach } from './case-coach'
import { buildCaseIntelligence } from './case-intelligence'

describe('read-only Rose recommendation loading', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.assessment.mockResolvedValue({ id: 'synthetic-assessment' })
    // Stop after input loading: this test is about what can happen before
    // underwriting, including when a legacy assessment is not displayable.
    mocks.loadInput.mockResolvedValue(null)
    mocks.syncAnswers.mockResolvedValue(null)
  })

  it('passes read-only through to intelligence without invoking the answer writer', async () => {
    await expect(buildCaseCoach('synthetic-assessment', { readOnly: true })).resolves.toBeNull()
    expect(mocks.loadInput).toHaveBeenCalledWith('synthetic-assessment', expect.objectContaining({ assessment: expect.anything() }))
    expect(mocks.syncAnswers).not.toHaveBeenCalled()
  })

  it('preserves legacy answer backfill for non-read-only callers', async () => {
    await buildCaseIntelligence('synthetic-assessment')
    expect(mocks.syncAnswers).toHaveBeenCalledWith('synthetic-assessment')
  })
})
