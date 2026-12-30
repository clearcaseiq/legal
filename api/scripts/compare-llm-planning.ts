/**
 * Multi-provider bake-off for Workflow adapt planning.
 *
 * Compares providers that have keys configured:
 *   - OpenAI (gpt-4o planning model)
 *   - Anthropic Claude (Messages API; planning model defaults to Sonnet)
 *   - Baichuan
 *   - DeepSeek (optional)
 *
 * Uses synthetic keys-only packs (no PHI). Scores JSON validity, patch
 * apply-rate via applyWorkflowAdaptPlan, latency, and rough token cost.
 *
 * Usage (from api/):
 *   npx tsx scripts/compare-llm-planning.ts --dry-run  # no provider calls
 *   npx tsx scripts/compare-llm-planning.ts
 *   npx tsx scripts/compare-llm-planning.ts --out ../tmp/llm-planning-bakeoff.json
 *   npx tsx scripts/compare-llm-planning.ts --providers openai,claude
 *
 * Requires at least one provider key. Set ANTHROPIC_API_KEY to include Claude.
 */
import assert from 'node:assert/strict'
import fs from 'fs'
import path from 'path'
import OpenAI from 'openai'
import { ENV } from '../src/env'
import {
  applyWorkflowAdaptPlan,
  buildAdaptPrompt,
  parseAdaptPlan,
} from '../src/lib/workflow-adapt'
import { wireChoices, type ReviewChoice } from '../src/lib/workflow-policy'

type ProviderId = 'openai' | 'claude' | 'baichuan' | 'deepseek'

type ProviderRun = {
  provider: ProviderId
  model: string
  fixtureId: string
  ok: boolean
  error?: string
  latencyMs: number
  promptTokens?: number
  completionTokens?: number
  totalTokens?: number
  estimatedCostUsd?: number
  jsonParsed: boolean
  opCount: number
  appliedCount: number
  rejectedCount: number
  rejectedReasons: string[]
  ops: string[]
  rationale?: string
  rawPreview?: string
}

type ProviderSpec = {
  id: ProviderId
  model: string
  /** OpenAI-compatible chat.completions client (omit for Anthropic). */
  client?: OpenAI
  anthropic?: { apiKey: string; baseUrl: string }
  /** Some providers reject non-1 temperature or system role. */
  temperature: number
  maxTokens: number
  useJsonObjectFormat: boolean
  mergeSystemIntoUser: boolean
}

// Rough public list prices (USD / 1M tokens) — ranking only.
const PRICE: Record<string, { in: number; out: number }> = {
  'gpt-4o': { in: 2.5, out: 10 },
  'gpt-4o-mini': { in: 0.15, out: 0.6 },
  'claude-sonnet-4-5': { in: 3, out: 15 },
  'claude-sonnet-4-5-20250929': { in: 3, out: 15 },
  'claude-sonnet-4-6': { in: 3, out: 15 },
  'claude-sonnet-5': { in: 2, out: 10 },
  'claude-3-5-sonnet-latest': { in: 3, out: 15 },
  'claude-haiku-4-5-20251001': { in: 1, out: 5 },
  'claude-haiku-4-5': { in: 1, out: 5 },
  'claude-3-5-haiku-latest': { in: 0.8, out: 4 },
  'Baichuan4-Air': { in: 0.1, out: 0.1 },
  'Baichuan4-Turbo': { in: 0.5, out: 0.5 },
  'deepseek-chat': { in: 0.27, out: 1.1 },
  default: { in: 1, out: 3 },
}

function priceForModel(model: string): { in: number; out: number } {
  if (PRICE[model]) return PRICE[model]
  if (/claude.*haiku/i.test(model)) return PRICE['claude-3-5-haiku-latest']
  if (/claude.*sonnet/i.test(model)) return PRICE['claude-sonnet-4-5']
  return PRICE.default
}

function estimateCost(model: string, promptTokens: number, completionTokens: number): number {
  const p = priceForModel(model)
  return (promptTokens * p.in + completionTokens * p.out) / 1_000_000
}

function extractJsonText(text: string): string {
  const trimmed = text.trim()
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenced?.[1]) return fenced[1].trim()
  const start = trimmed.indexOf('{')
  const end = trimmed.lastIndexOf('}')
  if (start >= 0 && end > start) return trimmed.slice(start, end + 1)
  return trimmed.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim()
}

async function completeAnthropic(params: {
  apiKey: string
  baseUrl: string
  model: string
  system: string
  user: string
  temperature: number
  maxTokens: number
}): Promise<{ text: string; promptTokens?: number; completionTokens?: number; totalTokens?: number; finishReason?: string }> {
  const url = `${params.baseUrl.replace(/\/$/, '')}/v1/messages`
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': params.apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: params.model,
      max_tokens: params.maxTokens,
      temperature: params.temperature,
      system: params.system,
      messages: [{ role: 'user', content: params.user }],
    }),
  })
  const raw = await res.text()
  let body: any
  try {
    body = JSON.parse(raw)
  } catch {
    throw new Error(`anthropic_non_json_status_${res.status}: ${raw.slice(0, 200)}`)
  }
  if (!res.ok) {
    const msg = body?.error?.message || body?.message || raw.slice(0, 200)
    throw new Error(`anthropic_${res.status}: ${msg}`)
  }
  const text = Array.isArray(body?.content)
    ? body.content
        .filter((b: any) => b?.type === 'text')
        .map((b: any) => String(b.text || ''))
        .join('\n')
    : ''
  const promptTokens = body?.usage?.input_tokens
  const completionTokens = body?.usage?.output_tokens
  return {
    text,
    promptTokens,
    completionTokens,
    totalTokens:
      promptTokens != null && completionTokens != null ? promptTokens + completionTokens : undefined,
    finishReason: body?.stop_reason,
  }
}

const FIXTURES = [
  {
    id: 'auto_day1_hipaa',
    gapKeys: ['gap_hipaa_auth', 'gap_medical_records', 'gap_police_report'],
  },
  {
    id: 'auto_no_police',
    gapKeys: ['gap_medical_records', 'gap_um_uim', 'gap_hipaa_auth'],
  },
  {
    id: 'premises_records',
    gapKeys: ['gap_medical_records', 'gap_photos', 'gap_hipaa_auth'],
  },
]

function eligibleChoices(fixture: (typeof FIXTURES)[number]) {
  const choices: ReviewChoice[] = [
    { stepId: 'synthetic-evidence-1', sourceRef: 'missing_police_report' },
    { stepId: 'synthetic-evidence-2', sourceRef: 'missing_scene_photos' },
  ]
  return choices.filter(({ sourceRef }) => fixture.gapKeys.some((key) =>
    sourceRef === 'missing_scene_photos' ? key === 'gap_photos' : key === 'gap_police_report',
  ))
}

async function runOne(params: {
  spec: ProviderSpec
  fixture: (typeof FIXTURES)[number]
}): Promise<ProviderRun> {
  const { spec } = params
  const eligible = eligibleChoices(params.fixture)
  const userPrompt = buildAdaptPrompt(eligible, 2)
  const system =
    'Select only from the supplied fixed review choices. Return valid JSON as specified. Do not write prose or modify workflow steps.'
  const messages = spec.mergeSystemIntoUser
    ? [{ role: 'user' as const, content: `${system}\n\n${userPrompt}` }]
    : [
        { role: 'system' as const, content: system },
        { role: 'user' as const, content: userPrompt },
      ]

  const started = Date.now()
  try {
    let text = ''
    let promptTokens: number | undefined
    let completionTokens: number | undefined
    let totalTokens: number | undefined
    let finishReason: string | undefined
    let reasoningTokens: number | undefined

    if (spec.anthropic) {
      const completion = await completeAnthropic({
        apiKey: spec.anthropic.apiKey,
        baseUrl: spec.anthropic.baseUrl,
        model: spec.model,
        system,
        user: userPrompt,
        temperature: spec.temperature,
        maxTokens: spec.maxTokens,
      })
      text = completion.text
      promptTokens = completion.promptTokens
      completionTokens = completion.completionTokens
      totalTokens = completion.totalTokens
      finishReason = completion.finishReason
    } else if (spec.client) {
      const body: any = {
        model: spec.model,
        messages,
        temperature: spec.temperature,
        max_tokens: spec.maxTokens,
      }
      if (spec.useJsonObjectFormat) {
        body.response_format = { type: 'json_object' }
      }
      const completion = await spec.client.chat.completions.create(body)
      const msg: any = completion.choices[0]?.message
      text = String(msg?.content || '')
      const usage = completion.usage
      promptTokens = usage?.prompt_tokens
      completionTokens = usage?.completion_tokens
      totalTokens = usage?.total_tokens
      finishReason = completion.choices[0]?.finish_reason || undefined
      reasoningTokens = (usage as any)?.completion_tokens_details?.reasoning_tokens
    } else {
      throw new Error('provider_misconfigured_no_client')
    }

    const latencyMs = Date.now() - started
    let jsonParsed = false
    let response: unknown
    let parseError: string | undefined
    try {
      const cleaned = extractJsonText(text)
      response = JSON.parse(cleaned)
      jsonParsed = true
    } catch (e: any) {
      jsonParsed = false
      parseError = e?.message || 'json_parse_failed'
    }
    const plan = jsonParsed ? parseAdaptPlan(response, eligible) : null
    const applied = plan ? applyWorkflowAdaptPlan(plan, eligible, 2) : null

    return {
      provider: spec.id,
      model: spec.model,
      fixtureId: params.fixture.id,
      ok: !!applied,
      error: applied
        ? undefined
        : (jsonParsed ? 'invalid_proposal' : parseError) ||
          `finish=${finishReason || '?'} contentLen=${text.length} reasoningTokens=${reasoningTokens ?? '?'}`,
      latencyMs,
      promptTokens,
      completionTokens,
      totalTokens,
      estimatedCostUsd:
        promptTokens != null && completionTokens != null
          ? estimateCost(spec.model, promptTokens, completionTokens)
          : undefined,
      jsonParsed,
      opCount: plan?.ops.length ?? 0,
      appliedCount: applied?.ops.length ?? 0,
      rejectedCount: applied ? 0 : (plan?.ops.length || Number(jsonParsed)),
      rejectedReasons: jsonParsed && !applied ? ['invalid_proposal'] : [],
      ops: applied?.ops.map((o) => o.actionCode) ?? [],
    }
  } catch (e: any) {
    return {
      provider: spec.id,
      model: spec.model,
      fixtureId: params.fixture.id,
      ok: false,
      error: e?.message || String(e),
      latencyMs: Date.now() - started,
      jsonParsed: false,
      opCount: 0,
      appliedCount: 0,
      rejectedCount: 0,
      rejectedReasons: [],
      ops: [],
    }
  }
}

function summarize(runs: ProviderRun[]) {
  const ids = [...new Set(runs.map((r) => r.provider))]
  const out: Record<string, any> = {}
  for (const id of ids) {
    const rows = runs.filter((r) => r.provider === id)
    if (!rows.length) {
      out[id] = null
      continue
    }
    const ok = rows.filter((r) => r.ok).length
    const avg = (fn: (r: ProviderRun) => number) =>
      rows.reduce((s, r) => s + fn(r), 0) / rows.length
    out[id] = {
      runs: rows.length,
      successRate: ok / rows.length,
      avgLatencyMs: Math.round(avg((r) => r.latencyMs)),
      avgApplied: Number(avg((r) => r.appliedCount).toFixed(2)),
      avgRejected: Number(avg((r) => r.rejectedCount).toFixed(2)),
      avgOps: Number(avg((r) => r.opCount).toFixed(2)),
      totalCostUsd: Number(rows.reduce((s, r) => s + (r.estimatedCostUsd || 0), 0).toFixed(5)),
      model: rows[0]?.model,
      errors: rows.filter((r) => !r.ok).map((r) => r.error).filter(Boolean),
    }
  }
  return out
}

function resolveProviders(filter?: Set<string>): ProviderSpec[] {
  const all: ProviderSpec[] = []
  if (ENV.OPENAI_API_KEY) {
    all.push({
      id: 'openai',
      model: ENV.OPENAI_PLANNING_MODEL || 'gpt-4o',
      client: new OpenAI({ apiKey: ENV.OPENAI_API_KEY }),
      temperature: 0.3,
      maxTokens: 1600,
      useJsonObjectFormat: true,
      mergeSystemIntoUser: false,
    })
  }
  if (ENV.ANTHROPIC_API_KEY) {
    all.push({
      id: 'claude',
      model: ENV.ANTHROPIC_PLANNING_MODEL || ENV.ANTHROPIC_MODEL || 'claude-sonnet-4-5',
      anthropic: {
        apiKey: ENV.ANTHROPIC_API_KEY,
        baseUrl: ENV.ANTHROPIC_BASE_URL || 'https://api.anthropic.com',
      },
      temperature: 0.3,
      maxTokens: 1600,
      useJsonObjectFormat: false,
      mergeSystemIntoUser: false,
    })
  }
  if (ENV.BAICHUAN_API_KEY) {
    all.push({
      id: 'baichuan',
      model: ENV.BAICHUAN_MODEL || 'Baichuan4-Air',
      client: new OpenAI({
        apiKey: ENV.BAICHUAN_API_KEY,
        baseURL: ENV.BAICHUAN_BASE_URL || 'https://api.baichuan-ai.com/v1',
      }),
      temperature: 0.3,
      maxTokens: 2048,
      // Some Baichuan accounts are picky about response_format / system role.
      useJsonObjectFormat: false,
      mergeSystemIntoUser: true,
    })
  }
  if (ENV.DEEPSEEK_API_KEY) {
    all.push({
      id: 'deepseek',
      model: ENV.DEEPSEEK_MODEL || 'deepseek-chat',
      client: new OpenAI({
        apiKey: ENV.DEEPSEEK_API_KEY,
        baseURL: ENV.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/v1',
      }),
      temperature: 0.3,
      maxTokens: 2048,
      useJsonObjectFormat: true,
      mergeSystemIntoUser: false,
    })
  }
  if (!filter || filter.size === 0) return all
  return all.filter((p) => filter.has(p.id))
}

async function main() {
  if (process.argv.includes('--dry-run')) {
    for (const fixture of FIXTURES) {
      const eligible = eligibleChoices(fixture)
      const prompt = buildAdaptPrompt(eligible, 2)
      const anonymous = wireChoices(eligible)
      assert.deepEqual(JSON.parse(prompt).choices, anonymous)
      assert.ok(eligible.every(({ stepId }) => !prompt.includes(stepId)))
      const response = { ops: anonymous.map((choice) => ({ ...choice, actionCode: 'review_evidence_availability' })) }
      const applied = applyWorkflowAdaptPlan(parseAdaptPlan(response, eligible), eligible, 2)
      assert.equal(applied?.ops.length, eligible.length)
    }
    console.log(JSON.stringify({ fixtures: FIXTURES.length, providerCalls: 0 }))
    return
  }

  const outIdx = process.argv.indexOf('--out')
  const outPath =
    outIdx >= 0 && process.argv[outIdx + 1]
      ? path.resolve(process.argv[outIdx + 1])
      : path.resolve(__dirname, '../../tmp/llm-planning-bakeoff.json')

  const providersIdx = process.argv.indexOf('--providers')
  const filter =
    providersIdx >= 0 && process.argv[providersIdx + 1]
      ? new Set(
          process.argv[providersIdx + 1]
            .split(',')
            .map((s) => s.trim().toLowerCase())
            .filter(Boolean),
        )
      : undefined

  const providers = resolveProviders(filter)
  if (!providers.length) {
    console.error(
      'No providers configured. Set OPENAI_API_KEY and/or ANTHROPIC_API_KEY and/or BAICHUAN_API_KEY and/or DEEPSEEK_API_KEY.',
    )
    process.exit(1)
  }

  console.log('PHI mode for prompts: keys_only')
  console.log(
    'Providers:',
    providers.map((p) => `${p.id}/${p.model}`).join(', '),
  )
  console.log('Fixtures:', FIXTURES.map((f) => f.id).join(', '))

  const runs: ProviderRun[] = []
  for (const fixture of FIXTURES) {
    for (const spec of providers) {
      console.log(`\n--- fixture ${fixture.id} / ${spec.id} ---`)
      const row = await runOne({ spec, fixture })
      runs.push(row)
      console.log(
        JSON.stringify({
          ok: row.ok,
          latencyMs: row.latencyMs,
          applied: row.appliedCount,
          ops: row.ops,
          error: row.error,
        }),
      )
    }
  }

  const summary = summarize(runs)
  const report = {
    generatedAt: new Date().toISOString(),
    phiMode: 'keys_only',
    useCase: 'workflow_adapt_planning',
    providers: providers.map((p) => ({ id: p.id, model: p.model })),
    summary,
    runs,
  }

  fs.mkdirSync(path.dirname(outPath), { recursive: true })
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2))
  console.log('\n=== SUMMARY ===')
  console.log(JSON.stringify(summary, null, 2))
  console.log('Wrote', outPath)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
