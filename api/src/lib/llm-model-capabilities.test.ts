import { describe, expect, it } from 'vitest'
import OpenAI from 'openai'
import type { ChatCompletionCreateParamsNonStreaming } from 'openai/resources/chat/completions'
import {
  buildLlmChatParameters,
  getLlmChatCapabilities,
  getLlmReturnedModelFamily,
  MAX_LLM_CHAT_OUTPUT_TOKENS,
  toOpenAiSdkChatRequest,
  type LlmStrictChatSchema,
} from './llm-model-capabilities'

const schema = {
  name: 'synthetic_output_v1',
  schema: {
    type: 'object',
    properties: { result: { type: 'boolean' } },
    required: ['result'],
    additionalProperties: false,
  },
} as const satisfies LlmStrictChatSchema

describe('OpenAI chat model capabilities', () => {
  it.each(['gpt-4o', 'gpt-4o-mini', 'gpt-4o-2024-08-06', 'gpt-4o-mini-2024-07-18'])(
    'keeps the explicit legacy model and legacy parameters for %s',
    (model) => {
      expect(buildLlmChatParameters({ model, maxOutputTokens: 600, temperature: 0.3 })).toEqual({
        ok: true,
        params: {
          model, store: false, max_tokens: 600, temperature: 0.3, response_format: { type: 'json_object' },
        },
      })
    },
  )

  it.each([
    ['gpt-6.1-terra', 'none'],
    ['gpt-6.2-sol', 'low'],
    ['gpt-6-luna', 'none'],
  ])('uses the audited modern request shape for %s', (model, effort) => {
    const built = buildLlmChatParameters({ model, maxOutputTokens: 600, temperature: 0.3, schema })
    if (!built.ok) throw new Error(built.code)
    const request = toOpenAiSdkChatRequest({
      ...built.params,
      messages: [{ role: 'user', content: 'Synthetic fixture' }],
    }) satisfies ChatCompletionCreateParamsNonStreaming
    expect(request).toEqual({
      model, store: false, stream: false, max_completion_tokens: 600, reasoning_effort: effort,
      messages: [{ role: 'user', content: 'Synthetic fixture' }],
      response_format: { type: 'json_schema', json_schema: { ...schema, strict: true } },
    })
  })

  it('can send strict schema output on the legacy route', () => {
    const request = buildLlmChatParameters({ model: 'gpt-4o', maxOutputTokens: 600, schema })
    expect(request).toEqual({
      ok: true,
      params: {
        model: 'gpt-4o', store: false, max_tokens: 600, response_format: {
          type: 'json_schema', json_schema: { ...schema, strict: true },
        },
      },
    })
  })

  it('preserves audited wire parameters through the pinned SDK using only a mock transport', async () => {
    let wire: unknown
    const client = new OpenAI({
      apiKey: 'synthetic-not-a-credential',
      fetch: async (_url, init) => {
        wire = JSON.parse(String(init?.body))
        return new Response('{"choices":[]}', { headers: { 'Content-Type': 'application/json' } })
      },
    })
    const built = buildLlmChatParameters({ model: 'gpt-6-luna', maxOutputTokens: 200, schema })
    if (!built.ok) throw new Error(built.code)
    await client.chat.completions.create(toOpenAiSdkChatRequest({
      ...built.params,
      messages: [{ role: 'user', content: 'Synthetic fixture' }],
    }))
    expect(wire).toEqual({
      model: 'gpt-6-luna', max_completion_tokens: 200, reasoning_effort: 'none', stream: false, store: false,
      messages: [{ role: 'user', content: 'Synthetic fixture' }],
      response_format: { type: 'json_schema', json_schema: { ...schema, strict: true } },
    })
  })

  it.each(['gpt-4o-other', 'gpt-4.1', 'gpt-6.2-sol-2026-12-29', ' gpt-4o', 'toString', '__proto__', ''])(
    'rejects unregistered exact requests with no alternate model: %s',
    (model) => {
      expect(getLlmChatCapabilities(model)).toBeNull()
      expect(buildLlmChatParameters({ model, maxOutputTokens: 600 })).toEqual({ ok: false, code: 'unsupported_model' })
    },
  )

  it('normalizes dated response labels only, not arbitrary variants', () => {
    expect(getLlmReturnedModelFamily('gpt-4o-mini-2024-07-18')).toBe('gpt-4o-mini')
    expect(getLlmReturnedModelFamily('gpt-6.2-sol-2026-12-29')).toBe('gpt-6.2-sol')
    expect(getLlmReturnedModelFamily('gpt-6.2-sol-2026-12-29\n')).toBeNull()
    expect(getLlmReturnedModelFamily('gpt-6.2-sol-2026-99-29')).toBeNull()
    expect(getLlmReturnedModelFamily('gpt-4o-mini-other')).toBeNull()
  })

  it.each([-1, 0, 0.5, Infinity, NaN, MAX_LLM_CHAT_OUTPUT_TOKENS + 1])(
    'does not issue a request with an invalid token budget: %s',
    (maxOutputTokens) => {
      expect(buildLlmChatParameters({ model: 'gpt-4o', maxOutputTokens })).toEqual({ ok: false, code: 'invalid_token_budget' })
    },
  )

  it('fails closed on invalid legacy temperature or invalid strict schema', () => {
    const input = { model: 'gpt-4o', maxOutputTokens: 600 }
    expect(buildLlmChatParameters({ ...input, temperature: NaN })).toEqual({ ok: false, code: 'invalid_temperature' })
    expect(buildLlmChatParameters({ ...input, schema: { ...schema, name: '../schema' } })).toEqual({
      ok: false, code: 'invalid_schema',
    })
    expect(buildLlmChatParameters({ ...input, schema: { ...schema, name: 'schema\n' } })).toEqual({
      ok: false, code: 'invalid_schema',
    })
    expect(buildLlmChatParameters({
      ...input, schema: { ...schema, schema: { ...schema.schema, required: [] } },
    })).toEqual({ ok: false, code: 'invalid_schema' })
  })
})
