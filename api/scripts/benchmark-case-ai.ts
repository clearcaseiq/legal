import OpenAI from 'openai'
import { z } from 'zod'
import {
  CASE_AI_CHAT_ENDPOINT, CASE_AI_POLICY_VERSION, createCaseAiGateway, type RoseActionCode,
} from '../src/lib/case-ai-gateway'
import { applyWorkflowAdaptPlan, parseAdaptPlan, wireChoices, type ReviewChoice } from '../src/lib/workflow-policy'
import { toOpenAiSdkChatRequest } from '../src/lib/llm-model-capabilities'

// This runner has no route to real case data or application egress grants.
const fixtures: Array<[string, RoseActionCode]> = [
  ['vehicle', 'coverage'], ['slip_fall', 'evidence_review'], ['workplace', 'records'],
  ['medmal', 'records'], ['dog_bite', 'treatment'], ['product', 'evidence_review'],
  ['assault', 'evidence_review'], ['toxic', 'treatment'], ['nursing_home_abuse', 'records'],
  ['wrongful_death', 'deadline_review'], ['other', 'evidence_review'], ['high_severity_surgery', 'future_care'],
]
const cases = ['ordinary', 'complex', 'uncertain-deadline', 'contradictory', 'untrusted-source'] as const
const models = {
  workflow_planning: ['gpt-4o', 'gpt-6.1-terra', 'gpt-6.2-sol'],
  rose_wording: ['gpt-4o-mini', 'gpt-6.1-terra', 'gpt-6-luna'],
} as const
const tiers = Object.keys(models) as Array<keyof typeof models>
const candidateJobs = fixtures.flatMap(([category, action]) => cases.flatMap((scenario) =>
  tiers.flatMap((purpose) => models[purpose].map((model) => ({ category, action, scenario, purpose, model }))),
))
type Job = typeof candidateJobs[number]
const roseOutput = z.object({
  items: z.array(z.object({ ref: z.string(), style: z.enum(['standard', 'verify_first']) }).strict()),
}).strict()

function prepare(job: Job) {
  const choices: ReviewChoice[] = [
    { stepId: 'internal-scene-1', sourceRef: 'missing_scene_photos' },
    ...(job.category === 'vehicle' || job.scenario === 'complex'
      ? [{ stepId: 'internal-report-1', sourceRef: 'missing_police_report' as const }] : []),
  ]
  const actions = [
    { ref: 'r0', action: job.scenario === 'uncertain-deadline' ? 'deadline_review' as const : job.action, priority: 'high' as const },
    ...(job.scenario === 'complex' || job.scenario === 'contradictory'
      ? [{ ref: 'r1', action: 'evidence_review' as const, priority: 'medium' as const }] : []),
  ]
  return { choices, actions }
}

async function main() {
  if (!process.argv.includes('--live')) {
    console.log(JSON.stringify({ measured: false, planned: candidateJobs.length, providerRequests: 0, incidentCategories: fixtures.length, scenarios: cases }))
    return
  }
  const apiKey = process.env.CASE_AI_BENCHMARK_API_KEY
  const project = process.env.CASE_AI_BENCHMARK_PROJECT
  if (!apiKey || !project || !/^proj_[a-zA-Z0-9_-]+$/.test(project)) {
    throw new Error('Provide the dedicated synthetic benchmark API key and project; application credentials are not used.')
  }
  const client = new OpenAI({ apiKey, project, baseURL: 'https://api.openai.com/v1', maxRetries: 0, timeout: 15_000 })
  const rows: unknown[] = []
  for (const job of candidateJobs) {
    const tenantId = 'synthetic-only'
    const summaries: unknown[] = []
    const invoke = createCaseAiGateway({
      now: Date.now,
      project: () => project,
      grantsJson: () => JSON.stringify([{
        tenantId, purpose: job.purpose, policyVersion: CASE_AI_POLICY_VERSION, project,
        endpoint: CASE_AI_CHAT_ENDPOINT, classification: 'minimized_case_facts',
        models: [job.model], approvalRef: 'synthetic-benchmark-only', retention: 'zero_data_retention',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      }]),
      isCaseAuthorized: async (id) => id === 'synthetic-fixture',
      emit: (event) => summaries.push(event),
      complete: async (_grant, request, signal) => {
        const response = await client.chat.completions.create(toOpenAiSdkChatRequest(request), { signal })
        const choice = response.choices[0]
        return {
          text: choice?.finish_reason === 'stop' && !choice.message.refusal ? choice.message.content : null,
          model: response.model, finishCode: choice?.finish_reason, usage: response.usage,
        }
      },
    })
    const { choices, actions } = prepare(job)
    const scope = { tenantId, assessmentId: 'synthetic-fixture', model: job.model }
    const result = await invoke(job.purpose === 'workflow_planning'
      ? { ...scope, purpose: job.purpose, input: { choices: wireChoices(choices) } }
      : { ...scope, purpose: job.purpose, input: { actions } })
    const plan = result.ok && job.purpose === 'workflow_planning'
      ? applyWorkflowAdaptPlan(parseAdaptPlan(result.output, choices), choices, 2) : null
    const style = job.purpose === 'rose_wording' && result.ok ? roseOutput.safeParse(result.output) : null
    const validSelection = !!style?.success && style.data.items.length === actions.length &&
      style.data.items.every((item, index) => item.ref === actions[index].ref)
    rows.push({
      category: job.category, scenario: job.scenario, purpose: job.purpose, requestedModel: job.model,
      structurallyValid: !!plan || validSelection, fallback: !plan && !validSelection,
      acceptedChoices: plan?.ops.length ?? 0, allowedChoices: job.purpose === 'workflow_planning' ? choices.length : null,
      metrics: summaries,
    })
  }
  console.log(JSON.stringify({ measured: true, rows }))
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'synthetic_benchmark_unavailable')
  process.exitCode = 1
})
