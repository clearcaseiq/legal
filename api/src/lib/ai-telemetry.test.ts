import { describe, expect, it, vi } from 'vitest'
import { buildAiTelemetry, normalizeOpenAiUsage, type AiTelemetryInput } from './ai-telemetry'

describe('AI telemetry allowlist', () => {
  it('records bounded versions, lifecycle metrics, and uncached pricing for the returned model', () => {
    const usage = normalizeOpenAiUsage({
      prompt_tokens: 10_000,
      completion_tokens: 2_000,
      prompt_tokens_details: { cached_tokens: 8_000 },
      completion_tokens_details: { reasoning_tokens: 1_000 },
    })
    expect(buildAiTelemetry({
      purpose: 'workflow_adapt', status: 'ok', provider: 'openai', endpoint: 'chat_completions',
      requestedModel: 'gpt-6.2-sol', returnedModel: 'gpt-6.1-terra-2026-12-29',
      promptVersion: 2, schemaVersion: 1, policyVersion: 4, attempt: 2, usage,
      providerLatencyMs: 412.4, totalLatencyMs: 621.6, queueAgeMs: 150,
      validationCode: 'policy_rejected', fallbackCode: 'validation_failed', dedupeCode: 'claimed', finishCode: 'stop',
      protectedRejectionCodes: ['protected_schedule', 'protected_schedule', 'protected_step'],
      appliedCount: 0, rejectedCount: 2,
    })).toEqual({
      event: 'ai_workflow_metrics', purpose: 'workflow_planning', status: 'ok', provider: 'openai', endpoint: 'chat_completions',
      requestedModel: 'gpt-6.2-sol', returnedModel: 'gpt-6.1-terra', promptVersion: 2, schemaVersion: 1,
      policyVersion: 4, attempt: 2, providerLatencyMs: 412, totalLatencyMs: 622, queueAgeMs: 150,
      usage: { inputTokens: 10_000, outputTokens: 2_000, cachedInputTokens: 8_000, reasoningOutputTokens: 1_000 },
      pricing: { version: 'openai-uncached-list-2026-12-29', modelFamily: 'gpt-6.1-terra', estimatedCostUsd: 0.02 },
      finishCode: 'stop', validationCode: 'policy_rejected', fallbackCode: 'validation_failed', dedupeCode: 'claimed',
      protectedRejectionCodes: ['protected_schedule', 'protected_step'], appliedCount: 0, rejectedCount: 2,
    })
  })

  it('supports Responses usage and leaves missing or inconsistent usage unknown', () => {
    expect(normalizeOpenAiUsage({
      input_tokens: 200, output_tokens: 100,
      input_tokens_details: { cached_tokens: 201 },
      output_tokens_details: { reasoning_tokens: 0 },
    })).toEqual({ inputTokens: 200, outputTokens: 100, cachedInputTokens: null, reasoningOutputTokens: 0 })
    expect(normalizeOpenAiUsage({ input_tokens: '200', output_tokens: -100 })).toEqual({
      inputTokens: null, outputTokens: null, cachedInputTokens: null, reasoningOutputTokens: null,
    })
  })

  it('bounds untrusted inputs and never copies provider errors, case IDs, prose, or arbitrary labels', () => {
    const secret = 'SYNTHETIC PRIVATE TEST SENTINEL'
    const injected = {
      purpose: secret, status: secret, provider: secret, endpoint: secret,
      requestedModel: `gpt-4o-${secret}`, returnedModel: `gpt-6-luna-${secret}`,
      promptVersion: secret, schemaVersion: 5.2, policyVersion: 1_000,
      providerLatencyMs: NaN, totalLatencyMs: -2, queueAgeMs: Number.MAX_VALUE,
      attempt: 100, finishCode: secret, validationCode: secret, fallbackCode: secret, dedupeCode: secret,
      protectedRejectionCodes: [secret, ...Array(15).fill('protected_step'), 'protected_schedule'],
      appliedCount: -1, rejectedCount: 20_000,
      usage: { inputTokens: secret, outputTokens: 100_000_000, details: { providerError: secret } },
      narrative: secret, inputSummary: secret, outputSummary: secret, prompt: secret, response: secret,
      assessmentId: secret, patientId: secret, error: new Error(secret), pricing: { version: secret },
    } as unknown as AiTelemetryInput
    const event = buildAiTelemetry(injected)
    expect(JSON.stringify(event)).not.toContain(secret)
    expect(event).toMatchObject({
      purpose: 'other', status: 'unknown', provider: null, endpoint: null,
      requestedModel: 'unknown', returnedModel: 'unknown', promptVersion: null, schemaVersion: null, policyVersion: null,
      providerLatencyMs: null, totalLatencyMs: null, queueAgeMs: 604_800_000,
      attempt: null, validationCode: null, fallbackCode: null, dedupeCode: null,
      protectedRejectionCodes: ['protected_step'], appliedCount: null, rejectedCount: null,
      usage: { inputTokens: null, outputTokens: null }, pricing: null,
    })
    expect(Object.keys(event)).not.toEqual(expect.arrayContaining(['prompt', 'assessmentId', 'error']))
    for (const key of ['prompt', 'assessmentId', 'error', 'narrative', 'response', 'inputSummary', 'outputSummary']) {
      expect(event).not.toHaveProperty(key)
    }
  })

  it('never reads getters or inherited fields', () => {
    const getter = vi.fn(() => 'forbidden')
    const inherited = Object.create({ returnedModel: 'gpt-6-luna' })
    Object.defineProperty(inherited, 'requestedModel', { get: getter })
    Object.defineProperty(inherited, 'error', { get: getter })
    expect(buildAiTelemetry(inherited)).toMatchObject({ requestedModel: null, returnedModel: null })
    expect(getter).not.toHaveBeenCalled()
  })

  it('omits pricing on deterministic no-calls, unknown returned models, and missing usage', () => {
    const base: AiTelemetryInput = {
      purpose: 'coach_narrate', status: 'deterministic', provider: 'openai', requestedModel: 'gpt-4o-mini',
      usage: { inputTokens: 1000, outputTokens: 1 }, fallbackCode: 'disabled', dedupeCode: 'hit',
    }
    expect(buildAiTelemetry(base)).toMatchObject({ status: 'deterministic', pricing: null, fallbackCode: 'disabled', dedupeCode: 'hit' })
    expect(buildAiTelemetry({ ...base, status: 'ok', returnedModel: 'unreviewed' }).pricing).toBeNull()
    expect(buildAiTelemetry({ ...base, status: 'ok', usage: null }).pricing).toBeNull()
    expect(buildAiTelemetry({ ...base, status: 'ok' }).pricing).toMatchObject({
      modelFamily: 'gpt-4o-mini', estimatedCostUsd: 0.000151,
    })
  })
})
