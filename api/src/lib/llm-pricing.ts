/**
 * Estimated OpenAI list prices, USD per million tokens, for cost reporting.
 *
 * Estimates only: they ignore cached-input discounts and batch pricing, and
 * they go stale when OpenAI changes prices. Override or extend with
 * OPENAI_PRICING_JSON, e.g. {"gpt-4o":{"input":2.5,"output":10}}.
 */
const LIST_PRICES: Record<string, { input: number; output: number }> = {
  'gpt-4o': { input: 2.5, output: 10 },
  'gpt-4o-mini': { input: 0.15, output: 0.6 },
  'gpt-4.1': { input: 2, output: 8 },
  'gpt-4.1-mini': { input: 0.4, output: 1.6 },
  'gpt-4.1-nano': { input: 0.1, output: 0.4 },
}

function overrides(): Record<string, { input: number; output: number }> {
  const raw = process.env.OPENAI_PRICING_JSON
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

/** Price row for a model id, matching dated snapshots ("gpt-4o-2024-08-06") to their family. */
export function priceFor(model: string): { input: number; output: number } | null {
  const table = { ...LIST_PRICES, ...overrides() }
  if (table[model]) return table[model]
  const family = Object.keys(table)
    .filter((k) => model.startsWith(`${k}-`))
    .sort((a, b) => b.length - a.length)[0]
  return family ? table[family] : null
}

/** Estimated USD cost of one call, or null when the model has no known price. */
export function estimateCostUsd(model: string, promptTokens: number, completionTokens: number): number | null {
  const price = priceFor(model)
  if (!price) return null
  const usd = (promptTokens * price.input + completionTokens * price.output) / 1_000_000
  return Math.round(usd * 1_000_000) / 1_000_000
}
