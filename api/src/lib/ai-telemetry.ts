import { getLlmChatCapabilities, getLlmReturnedModelFamily, type LlmChatModel, type LlmModelFamily } from './llm-model-capabilities'

const PURPOSE = ['workflow_planning', 'rose_wording', 'intelligent_questions', 'demand_draft', 'other'] as const
const STATUS = ['ok', 'error', 'skipped', 'deterministic'] as const
const PROVIDER = ['openai'] as const
const ENDPOINT = ['chat_completions', 'responses'] as const
const FINISH = ['stop', 'length', 'content_filter', 'tool_calls', 'function_call', 'refusal', 'incomplete'] as const
const VALIDATION = [
  'passed', 'not_run', 'malformed_json', 'invalid_schema', 'oversize', 'refusal', 'key_mismatch',
  'ungrounded_claim', 'policy_rejected', 'protected_mutation', 'invalid_input', 'invalid_output', 'stale',
] as const
const FALLBACK = [
  'none', 'no_model', 'unsupported_model', 'egress_denied', 'no_input', 'disabled', 'budget_exhausted',
  'timeout', 'rate_limited', 'provider_error', 'validation_failed', 'policy_rejected', 'circuit_open', 'stale',
] as const
const DEDUPE = ['none', 'claimed', 'hit', 'coalesced', 'cooldown', 'lease_lost', 'stale'] as const
const PROTECTED = [
  'protected_step', 'unclassified_step', 'protected_identity', 'protected_text', 'protected_actor',
  'protected_schedule', 'protected_dependency', 'protected_transition', 'missing_prerequisite',
  'premature_advance', 'required_addition',
] as const

type Value<T extends readonly string[]> = T[number]
export type AiTelemetryPurpose = Value<typeof PURPOSE> | 'workflow_adapt' | 'coach_narrate'
export type AiTelemetryValidationCode = Value<typeof VALIDATION>
export type AiTelemetryFallbackCode = Value<typeof FALLBACK>
export type AiTelemetryDedupeCode = Value<typeof DEDUPE>
export type AiTelemetryProtectedRejectionCode = Value<typeof PROTECTED>

const MAX_TOKENS = 10_000_000
const MAX_LATENCY_MS = 7 * 24 * 60 * 60 * 1000
const MAX_COUNT = 10_000
const MAX_VERSION = 255
const MAX_ATTEMPT = 16
const MAX_PROTECTED_CODES = 16

export type AiTelemetryUsage = Readonly<{
  inputTokens: number | null
  outputTokens: number | null
  cachedInputTokens: number | null
  reasoningOutputTokens: number | null
}>

export interface AiTelemetryInput {
  purpose: AiTelemetryPurpose
  status: Value<typeof STATUS>
  provider?: Value<typeof PROVIDER>
  endpoint?: Value<typeof ENDPOINT>
  requestedModel?: string | null
  returnedModel?: string | null
  /** Small revision numbers from code, never hashes or user-supplied strings. */
  promptVersion?: number
  schemaVersion?: number
  policyVersion?: number
  providerLatencyMs?: number
  totalLatencyMs?: number
  queueAgeMs?: number
  attempt?: number
  usage?: Partial<AiTelemetryUsage> | null
  finishCode?: Value<typeof FINISH>
  validationCode?: AiTelemetryValidationCode
  fallbackCode?: AiTelemetryFallbackCode
  dedupeCode?: AiTelemetryDedupeCode
  protectedRejectionCodes?: readonly AiTelemetryProtectedRejectionCode[]
  appliedCount?: number
  rejectedCount?: number
}

// Standard uncached list rates from the synthetic audit, USD per million tokens.
// This fixed version (independent of environment overrides) is an estimate, not billing.
const PRICING_VERSION = 'openai-uncached-list-2026-12-29'
const PRICES = {
  'gpt-4o': { input: 2.50, output: 10 },
  'gpt-4o-mini': { input: 0.15, output: 0.60 },
  'gpt-6.1-terra': { input: 1, output: 5 },
  'gpt-6.2-sol': { input: 2, output: 10 },
  'gpt-6-luna': { input: 0.10, output: 0.50 },
} as const satisfies Record<LlmModelFamily, { input: number; output: number }>

function own(value: unknown, key: PropertyKey): unknown {
  if (!value || typeof value !== 'object') return undefined
  try {
    // Skip inherited fields and accessors; neither the object nor arbitrary values are serialized.
    return Object.getOwnPropertyDescriptor(value, key)?.value
  } catch {
    return undefined
  }
}

function count(value: unknown, max: number, min = 0): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max ? value : null
}

function milliseconds(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.min(MAX_LATENCY_MS, Math.round(value))
    : null
}

function category<T extends readonly string[]>(labels: T, value: unknown): T[number] | null {
  return typeof value === 'string' && labels.includes(value) ? value : null
}

function tokenUsage(input: unknown, output: unknown, cached: unknown, reasoning: unknown): AiTelemetryUsage {
  const inputTokens = count(input, MAX_TOKENS)
  const outputTokens = count(output, MAX_TOKENS)
  return {
    inputTokens,
    outputTokens,
    cachedInputTokens: count(cached, inputTokens ?? MAX_TOKENS),
    reasoningOutputTokens: count(reasoning, outputTokens ?? MAX_TOKENS),
  }
}

/** Project only numeric usage from OpenAI Chat Completions or Responses. */
export function normalizeOpenAiUsage(usage: unknown): AiTelemetryUsage {
  const responses = own(usage, 'input_tokens') !== undefined || own(usage, 'output_tokens') !== undefined
  return tokenUsage(
    own(usage, responses ? 'input_tokens' : 'prompt_tokens'),
    own(usage, responses ? 'output_tokens' : 'completion_tokens'),
    own(own(usage, responses ? 'input_tokens_details' : 'prompt_tokens_details'), 'cached_tokens'),
    own(own(usage, responses ? 'output_tokens_details' : 'completion_tokens_details'), 'reasoning_tokens'),
  )
}

function estimatePricing(family: LlmModelFamily | null, usage: AiTelemetryUsage) {
  if (!family || usage.inputTokens === null || usage.outputTokens === null) return null
  const rate = PRICES[family]
  return {
    version: PRICING_VERSION as typeof PRICING_VERSION,
    modelFamily: family,
    // Cached tokens are already part of input, and reasoning tokens are part of output.
    // Cached discounts are intentionally not applied; this is the uncached list-price estimate.
    estimatedCostUsd: Math.round(usage.inputTokens * rate.input + usage.outputTokens * rate.output) / 1_000_000,
  }
}

function protectedCodes(value: unknown): AiTelemetryProtectedRejectionCode[] {
  if (!Array.isArray(value)) return []
  const size = own(value, 'length')
  if (typeof size !== 'number') return []
  const seen = new Set<AiTelemetryProtectedRejectionCode>()
  for (let i = 0; i < Math.min(size, MAX_PROTECTED_CODES); i++) {
    const code = category(PROTECTED, own(value, i))
    if (code) seen.add(code)
  }
  return [...seen]
}

function modelLabel(raw: unknown, returned: boolean): LlmChatModel | 'unknown' | null {
  if (raw == null) return null
  // Exact known IDs may be emitted. Unreviewed dated provider IDs are reduced to a family.
  return getLlmChatCapabilities(raw)?.model ?? (returned ? getLlmReturnedModelFamily(raw) : null) ?? 'unknown'
}

/**
 * The only data safe for the metrics sink is this result, never the source object.
 * The helper neither logs nor persists anything; emit for actual attempts and deterministic/no-call outcomes.
 */
export function buildAiTelemetry(input: AiTelemetryInput) {
  const field = (key: keyof AiTelemetryInput) => own(input, key)
  const requestedModel = modelLabel(field('requestedModel'), false)
  const returnedModel = modelLabel(field('returnedModel'), true)
  const usageInput = field('usage')
  const usage = tokenUsage(
    own(usageInput, 'inputTokens'), own(usageInput, 'outputTokens'),
    own(usageInput, 'cachedInputTokens'), own(usageInput, 'reasoningOutputTokens'),
  )
  const status = category(STATUS, field('status')) ?? 'unknown'
  const provider = category(PROVIDER, field('provider'))

  return {
    event: 'ai_workflow_metrics' as const,
    purpose: purposeLabel(field('purpose')),
    status,
    provider,
    endpoint: category(ENDPOINT, field('endpoint')),
    requestedModel,
    returnedModel,
    promptVersion: count(field('promptVersion'), MAX_VERSION, 1),
    schemaVersion: count(field('schemaVersion'), MAX_VERSION, 1),
    policyVersion: count(field('policyVersion'), MAX_VERSION, 1),
    providerLatencyMs: milliseconds(field('providerLatencyMs')),
    totalLatencyMs: milliseconds(field('totalLatencyMs')),
    queueAgeMs: milliseconds(field('queueAgeMs')),
    attempt: count(field('attempt'), MAX_ATTEMPT, 1),
    usage,
    pricing: provider === 'openai' && status !== 'deterministic' && status !== 'skipped'
      ? estimatePricing(getLlmChatCapabilities(returnedModel ?? requestedModel)?.family ?? null, usage)
      : null,
    finishCode: category(FINISH, field('finishCode')),
    validationCode: category(VALIDATION, field('validationCode')),
    fallbackCode: category(FALLBACK, field('fallbackCode')),
    dedupeCode: category(DEDUPE, field('dedupeCode')),
    protectedRejectionCodes: protectedCodes(field('protectedRejectionCodes')),
    appliedCount: count(field('appliedCount'), MAX_COUNT),
    rejectedCount: count(field('rejectedCount'), MAX_COUNT),
  }
}

export type AiTelemetryEvent = ReturnType<typeof buildAiTelemetry>

function purposeLabel(value: unknown): Value<typeof PURPOSE> {
  if (value === 'workflow_adapt') return 'workflow_planning'
  if (value === 'coach_narrate') return 'rose_wording'
  return category(PURPOSE, value) ?? 'other'
}
