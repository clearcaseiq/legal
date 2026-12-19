import { afterEach, describe, expect, it } from 'vitest'
import { estimateCostUsd, priceFor } from './llm-pricing'

describe('estimateCostUsd', () => {
  afterEach(() => {
    delete process.env.OPENAI_PRICING_JSON
  })

  it('prices input and output tokens separately', () => {
    // 10k in at $2.50/M + 2k out at $10/M
    expect(estimateCostUsd('gpt-4o', 10_000, 2_000)).toBeCloseTo(0.045, 6)
    expect(estimateCostUsd('gpt-4o-mini', 10_000, 2_000)).toBeCloseTo(0.0027, 6)
  })

  it('matches a dated snapshot to its family, not to a shorter prefix', () => {
    expect(priceFor('gpt-4o-mini-2024-07-18')).toEqual(priceFor('gpt-4o-mini'))
    expect(priceFor('gpt-4o-2024-08-06')).toEqual(priceFor('gpt-4o'))
  })

  it('returns null for an unknown model rather than guessing', () => {
    expect(estimateCostUsd('some-new-model', 1000, 1000)).toBeNull()
  })

  it('honours OPENAI_PRICING_JSON overrides', () => {
    process.env.OPENAI_PRICING_JSON = JSON.stringify({ 'some-new-model': { input: 1, output: 2 } })
    expect(estimateCostUsd('some-new-model', 1_000_000, 1_000_000)).toBe(3)
  })
})
