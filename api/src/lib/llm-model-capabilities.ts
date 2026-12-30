import type { ChatCompletionCreateParamsNonStreaming } from 'openai/resources/chat/completions'

type LegacyChat = {
  readonly tokenParameter: 'max_tokens'
  readonly allowsTemperature: true
}

type ModernChat = {
  readonly tokenParameter: 'max_completion_tokens'
  readonly allowsTemperature: false
  readonly reasoningEffort: 'none' | 'low'
}

const LEGACY_CHAT = Object.freeze({ tokenParameter: 'max_tokens', allowsTemperature: true } as const)
const MODERN_CHAT_NO_REASONING = Object.freeze({
  tokenParameter: 'max_completion_tokens', allowsTemperature: false, reasoningEffort: 'none',
} as const)
const MODERN_CHAT_LOW_REASONING = Object.freeze({
  tokenParameter: 'max_completion_tokens', allowsTemperature: false, reasoningEffort: 'low',
} as const)

/** Capabilities observed in the synthetic audit. These are not routing defaults. */
const CHAT_PROFILES = Object.freeze({
  'gpt-4o': LEGACY_CHAT,
  'gpt-4o-mini': LEGACY_CHAT,
  'gpt-6.1-terra': MODERN_CHAT_NO_REASONING,
  'gpt-6.2-sol': MODERN_CHAT_LOW_REASONING,
  'gpt-6-luna': MODERN_CHAT_NO_REASONING,
})

export type LlmModelFamily = keyof typeof CHAT_PROFILES

type KnownSnapshot = 'gpt-4o-2024-08-06' | 'gpt-4o-mini-2024-07-18'
export type LlmChatModel = LlmModelFamily | KnownSnapshot

const KNOWN_SNAPSHOTS = Object.freeze({
  'gpt-4o-2024-08-06': 'gpt-4o',
  'gpt-4o-mini-2024-07-18': 'gpt-4o-mini',
} as const satisfies Record<KnownSnapshot, LlmModelFamily>)

export type LlmChatCapabilities = {
  readonly model: LlmChatModel
  readonly family: LlmModelFamily
  readonly supportsStrictJsonSchema: true
} & (LegacyChat | ModernChat)

export function getLlmChatCapabilities(model: unknown): LlmChatCapabilities | null {
  if (typeof model !== 'string') return null
  const family = Object.hasOwn(CHAT_PROFILES, model) ? model as LlmModelFamily
    : Object.hasOwn(KNOWN_SNAPSHOTS, model) ? KNOWN_SNAPSHOTS[model as KnownSnapshot]
    : null
  return family == null ? null : {
    model: model as LlmChatModel,
    family,
    supportsStrictJsonSchema: true,
    ...CHAT_PROFILES[family],
  }
}

const MODEL_FAMILIES = Object.keys(CHAT_PROFILES) as LlmModelFamily[]

/** Recognize dated provider response IDs for analytics only, never for requests. */
export function getLlmReturnedModelFamily(model: unknown): LlmModelFamily | null {
  const exact = getLlmChatCapabilities(model)
  if (exact) return exact.family
  if (typeof model !== 'string' || model.length > 32) return null
  return MODEL_FAMILIES.find((family) => model.length === family.length + 11 && model.startsWith(`${family}-`) &&
    /^20\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/.test(model.slice(family.length + 1))) ?? null
}

export type LlmStrictChatSchema = {
  /** json_schema name accepted by Chat Completions. */
  name: string
  schema: {
    type: 'object'
    properties: Record<string, unknown>
    required: readonly string[]
    additionalProperties: false
    description?: string
  }
}

export type LlmChatParametersInput = {
  model: string
  maxOutputTokens: number
  /** Used only for legacy models; modern requests omit temperature. */
  temperature?: number
  /** Omit explicitly for JSON object mode. Presence never falls back to JSON object mode. */
  schema?: LlmStrictChatSchema
}

export type LlmChatParameters = Required<Pick<ChatCompletionCreateParamsNonStreaming, 'model' | 'response_format' | 'store'>> & {
  model: LlmChatModel
  store: false
} & (
  { max_tokens: number; temperature?: number; max_completion_tokens?: never; reasoning_effort?: never } |
  { max_completion_tokens: number; reasoning_effort: 'none' | 'low'; max_tokens?: never; temperature?: never }
)

export type LlmChatParameterError = 'unsupported_model' | 'invalid_token_budget' | 'invalid_temperature' | 'invalid_schema'

export type LlmChatParameterResult =
  | { ok: true; params: LlmChatParameters }
  | { ok: false; code: LlmChatParameterError }

// Application guardrail, not a claim about individual provider context windows.
export const MAX_LLM_CHAT_OUTPUT_TOKENS = 16_384

function validSchema(input: LlmStrictChatSchema | null): input is LlmStrictChatSchema {
  if (!input || typeof input.name !== 'string' || !input.name.length || input.name.length > 64 ||
      /[^a-zA-Z0-9_-]/.test(input.name)) return false
  const { schema } = input
  if (!schema || schema.type !== 'object' || schema.additionalProperties !== false ||
      !schema.properties || typeof schema.properties !== 'object' || Array.isArray(schema.properties) ||
      !Array.isArray(schema.required)) return false
  const keys = Object.keys(schema.properties)
  const required = new Set(schema.required)
  return schema.required.length === keys.length && keys.length === required.size && keys.every((key) => required.has(key))
}

/** Shapes one explicitly selected request without changing model, calling a provider, or retrying. */
export function buildLlmChatParameters(input: LlmChatParametersInput): LlmChatParameterResult {
  const profile = getLlmChatCapabilities(input.model)
  if (!profile) return { ok: false, code: 'unsupported_model' }
  const { maxOutputTokens, temperature, schema } = input
  if (!Number.isInteger(maxOutputTokens) || maxOutputTokens < 1 || maxOutputTokens > MAX_LLM_CHAT_OUTPUT_TOKENS) {
    return { ok: false, code: 'invalid_token_budget' }
  }
  if (profile.allowsTemperature && temperature !== undefined &&
      (!Number.isFinite(temperature) || temperature < 0 || temperature > 2)) {
    return { ok: false, code: 'invalid_temperature' }
  }
  if (schema !== undefined && !validSchema(schema)) return { ok: false, code: 'invalid_schema' }
  const response_format = schema === undefined
    ? { type: 'json_object' } as const
    : { type: 'json_schema', json_schema: { name: schema.name, strict: true, schema: schema.schema } } as const
  const base = { model: profile.model, store: false as const, response_format }

  return profile.allowsTemperature
    ? { ok: true, params: { ...base, max_tokens: maxOutputTokens, ...(temperature !== undefined ? { temperature } : {}) } }
    : { ok: true, params: { ...base, max_completion_tokens: maxOutputTokens, reasoning_effort: profile.reasoningEffort } }
}

/** The pinned OpenAI 6.1 SDK can send `none`, but its type predates that wire value. */
export function toOpenAiSdkChatRequest(
  request: LlmChatParameters & Pick<ChatCompletionCreateParamsNonStreaming, 'messages'>,
): ChatCompletionCreateParamsNonStreaming {
  const { reasoning_effort: effort, ...shape } = request
  return effort === undefined
    ? { ...shape, stream: false }
    : { ...shape, stream: false, reasoning_effort: effort as ChatCompletionCreateParamsNonStreaming['reasoning_effort'] }
}
