import OpenAI from 'openai'
import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import { prisma } from './prisma'
import { logger } from './logger'
import { buildLlmChatParameters, toOpenAiSdkChatRequest } from './llm-model-capabilities'
import { buildAiTelemetry, normalizeOpenAiUsage, type AiTelemetryInput } from './ai-telemetry'

export const CASE_AI_POLICY_VERSION = 'case-ai-minimized-v1'
export const CASE_AI_CHAT_ENDPOINT = 'https://api.openai.com/v1/chat/completions'
export const CASE_AI_CONSENT_TYPE = 'case_ai_processing'
const purposes = ['workflow_planning', 'rose_wording'] as const
export type CaseAiPurpose = typeof purposes[number]

export const CASE_AI_GAP_CODES = [
  'medical_records', 'medical_bills', 'product_preservation', 'product_manufacturer',
  'police_report', 'defendant_identity', 'photos', 'wage_proof', 'daily_impact',
  'defendant_carrier', 'first_party_coverage', 'imaging_mri', 'narrative_injury_unconfirmed',
  'prior_injuries', 'witness_statements', 'employer_info', 'damages_ledger_empty',
  'medical_specials_missing', 'liability_evidence', 'comparative_negligence_theory',
  'coverage_unconfirmed', 'claim_not_opened',
] as const

export const ROSE_ACTION_CODES = [
  'deadline_review', 'records', 'coverage', 'treatment', 'liens', 'future_care',
  'demand_review', 'evidence_review', 'other',
] as const
export type RoseActionCode = typeof ROSE_ACTION_CODES[number]

const roseRef = z.string().regex(/^r[0-5]$/)
const stepRef = z.string().regex(/^S(?:[1-9]|1\d|20)$/)
const priority = z.enum(['critical', 'high', 'medium', 'low'])
const scopeModels = [
  'gpt-4o', 'gpt-4o-mini', 'gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-6-luna',
  'gpt-4o-2024-08-06', 'gpt-4o-mini-2024-07-18',
] as const
const modelSchema = z.enum(scopeModels)

const reviewSources = ['missing_police_report', 'missing_scene_photos'] as const
const planningInput = z.object({
  choices: z.array(z.object({
    stepRef,
    sourceRefs: z.tuple([z.enum(reviewSources)]),
  }).strict()).min(1).max(20),
}).strict().refine(({ choices }) => choices.every((choice, index) => choice.stepRef === `S${index + 1}`))

const roseInput = z.object({
  actions: z.array(z.object({ ref: roseRef, action: z.enum(ROSE_ACTION_CODES), priority }).strict()).min(1).max(6),
}).strict().refine(({ actions }) => actions.every((item, index) => item.ref === `r${index}`))

export type PlanningCaseAiInput = z.infer<typeof planningInput>
export type RoseCaseAiInput = z.infer<typeof roseInput>

const grantSchema = z.object({
  tenantId: z.string().min(1).max(120),
  purpose: z.enum(purposes),
  policyVersion: z.literal(CASE_AI_POLICY_VERSION),
  classification: z.literal('minimized_case_facts'),
  endpoint: z.literal(CASE_AI_CHAT_ENDPOINT),
  project: z.string().regex(/^proj_[a-zA-Z0-9_-]+$/).max(120),
  models: z.array(modelSchema).min(1).max(scopeModels.length),
  approvalRef: z.string().min(1).max(120),
  retention: z.enum(['zero_data_retention', 'modified_abuse_monitoring']),
  expiresAt: z.string().datetime({ offset: true }),
}).strict()
type Grant = z.infer<typeof grantSchema>
const caseApprovalSchema = z.object({
  tenantId: grantSchema.shape.tenantId,
  project: grantSchema.shape.project,
  purposes: z.array(z.enum(purposes)).min(1).max(purposes.length),
  approvalRef: grantSchema.shape.approvalRef,
}).strict()

const planningOutputSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['ops'],
  properties: {
    ops: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['stepRef', 'actionCode', 'sourceRefs'],
        properties: {
          stepRef: { type: 'string' },
          actionCode: { type: 'string', enum: ['review_evidence_availability'] },
          sourceRefs: { type: 'array', items: { type: 'string', enum: reviewSources } },
        },
      },
    },
  },
} as const

const roseOutputSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['items'],
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['ref', 'style'],
        properties: { ref: { type: 'string' }, style: { type: 'string', enum: ['standard', 'verify_first'] } },
      },
    },
  },
} as const

type CaseAiRequest = {
  assessmentId: string
  tenantId: string
  model: string
} & (
  | { purpose: 'rose_wording'; input: RoseCaseAiInput }
  | { purpose: 'workflow_planning'; input: PlanningCaseAiInput }
)

export type CaseAiResult =
  | { ok: true; output: unknown }
  | { ok: false; reason: 'invalid_input' | 'not_authorized' | 'unavailable' | 'invalid_output' | 'rate_limited' }

type GatewayDeps = {
  isCaseAuthorized: (assessmentId: string, grant: Grant, now: number) => Promise<boolean>
  grantsJson: () => string | undefined
  project: () => string | undefined
  now: () => number
  complete: (grant: Grant, request: CaseAiProviderRequest, signal?: AbortSignal) => Promise<ProviderResult>
  emit?: (event: ReturnType<typeof buildAiTelemetry>) => void
}

type CaseAiProviderRequest = Extract<ReturnType<typeof buildLlmChatParameters>, { ok: true }>['params'] & {
  messages: Array<{ role: 'system' | 'user'; content: string }>
}
type ProviderResult = { text: string | null; model?: string; usage?: unknown; finishCode?: AiTelemetryInput['finishCode'] }

const INSTRUCTIONS: Record<CaseAiPurpose, string> = {
  workflow_planning: 'Select optional review items from the supplied choices. Each submitted op must contain the supplied stepRef and sourceRefs for one choice and the actionCode review_evidence_availability. Do not invent prose, facts, due dates, or approval actions. Return an empty ops array if no safe option applies.',
  rose_wording: 'Select a copy style for each action in the supplied order. Return the same reference for each action. Choose verify_first when verification should be emphasized; otherwise choose standard. Do not write prose.',
}

function findGrant(scope: Pick<CaseAiRequest, 'tenantId' | 'purpose' | 'model'>, json: string | undefined, project: string | undefined, now: number): Grant | null {
  const model = modelSchema.safeParse(scope.model)
  if (!model.success || !scope.tenantId || !project) return null
  try {
    const matches = z.array(grantSchema).max(500).parse(JSON.parse(json || '[]')).filter((entry) =>
      entry.tenantId === scope.tenantId && entry.purpose === scope.purpose &&
      entry.project === project && entry.models.includes(model.data) && Date.parse(entry.expiresAt) > now,
    )
    return matches.length === 1 ? matches[0] : null
  } catch {
    return null
  }
}

export function createCaseAiGateway(deps: GatewayDeps) {
  return async (request: CaseAiRequest, signal?: AbortSignal): Promise<CaseAiResult> => {
    const started = deps.now()
    const metricsBase = {
      purpose: request.purpose === 'workflow_planning' ? 'workflow_adapt' as const : 'coach_narrate' as const,
      provider: 'openai' as const,
      endpoint: 'chat_completions' as const,
      requestedModel: request.model,
      promptVersion: 1, schemaVersion: 1, policyVersion: 1,
    }
    const emit = (event: Omit<AiTelemetryInput, keyof typeof metricsBase>) => {
      try {
        deps.emit?.(buildAiTelemetry({ ...metricsBase, ...event, totalLatencyMs: deps.now() - started }))
      } catch {
        // A metrics sink failure must not change processing behavior.
      }
    }
    const deny = () => {
      emit({ status: 'deterministic', validationCode: 'not_run', fallbackCode: 'egress_denied' })
      return { ok: false, reason: 'not_authorized' } as const
    }
    const policy = request.purpose === 'workflow_planning' ? planningInput : request.purpose === 'rose_wording' ? roseInput : null
    const input = policy?.safeParse(request.input)
    if (!input?.success) {
      emit({ status: 'deterministic', validationCode: 'policy_rejected', fallbackCode: 'egress_denied' })
      return { ok: false, reason: 'invalid_input' }
    }
    // Both the operational grant and the case approval must agree.
    const grant = findGrant(request, deps.grantsJson(), deps.project(), deps.now())
    if (!grant || !request.assessmentId || signal?.aborted) return deny()
    try {
      if (!await deps.isCaseAuthorized(request.assessmentId, grant, deps.now()) || Date.parse(grant.expiresAt) <= deps.now()) return deny()
    } catch {
      return deny()
    }

    // Only the re-parsed projection reaches the wire. Request IDs, the grant,
    // underlying operation context and extra properties never enter messages.
    const params = buildLlmChatParameters({
      model: request.model,
      maxOutputTokens: request.purpose === 'rose_wording' ? 350 : 1200,
      schema: request.purpose === 'rose_wording'
        ? { name: 'rose_wording_v1', schema: roseOutputSchema }
        : { name: 'workflow_planning_v1', schema: planningOutputSchema },
    })
    if (!params.ok) return deny()
    let response: ProviderResult
    const providerStarted = deps.now()
    try {
      response = await deps.complete(grant, {
        ...params.params,
        messages: [{ role: 'system', content: INSTRUCTIONS[request.purpose] }, { role: 'user', content: JSON.stringify(input.data) }],
      }, signal)
    } catch (error) {
      // Do not log provider error strings; they can echo request data.
      const rateLimited = error instanceof OpenAI.RateLimitError
      emit({ status: 'error', providerLatencyMs: deps.now() - providerStarted, fallbackCode: rateLimited ? 'rate_limited' : 'provider_error' })
      return { ok: false, reason: rateLimited ? 'rate_limited' : 'unavailable' }
    }
    const usage = {
      returnedModel: response.model, finishCode: response.finishCode,
      usage: normalizeOpenAiUsage(response.usage), providerLatencyMs: deps.now() - providerStarted,
    }
    if (!response.text || response.text.length > 30_000) {
      emit({ ...usage, status: 'error', validationCode: response.text ? 'oversize' : 'refusal', fallbackCode: 'validation_failed' })
      return { ok: false, reason: 'invalid_output' }
    }
    try {
      const output: unknown = JSON.parse(response.text)
      // Domain validation is performed by the workflow and Rose policies.
      emit({ ...usage, status: 'ok', validationCode: 'not_run' })
      return { ok: true, output }
    } catch {
      emit({ ...usage, status: 'error', validationCode: 'malformed_json', fallbackCode: 'validation_failed' })
      return { ok: false, reason: 'invalid_output' }
    }
  }
}

async function caseApproval(db: Prisma.TransactionClient, assessmentId: string, grant: Grant, now: number) {
    const [workflow, approval] = await Promise.all([
      db.caseWorkflow.findUnique({ where: { assessmentId }, select: { lawFirmId: true, status: true } }),
      db.consent.findFirst({
        where: { assessmentId, consentType: CASE_AI_CONSENT_TYPE },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { version: true, granted: true, grantedAt: true, revokedAt: true, expiresAt: true, metadata: true },
      }),
    ])
    if (workflow?.lawFirmId !== grant.tenantId || workflow.status !== 'active' || !approval?.granted || !approval.grantedAt ||
        +approval.grantedAt > now || approval.revokedAt || !approval.expiresAt || +approval.expiresAt <= Date.now() ||
        approval.version !== CASE_AI_POLICY_VERSION) return false
    try {
      const parsed = caseApprovalSchema.safeParse(JSON.parse(approval.metadata || 'null'))
      return parsed.success && parsed.data.tenantId === grant.tenantId && parsed.data.project === grant.project &&
        parsed.data.approvalRef === grant.approvalRef && parsed.data.purposes.includes(grant.purpose)
    } catch {
      return false
    }
}

export async function isCaseAiProcessingAllowed(db: Prisma.TransactionClient, scope: Omit<CaseAiRequest, 'input'>) {
  if (!process.env.CASE_AI_OPENAI_API_KEY) return false
  const now = Date.now()
  const grant = findGrant(scope, process.env.CASE_AI_PROCESSING_GRANTS, process.env.CASE_AI_OPENAI_PROJECT, now)
  return !!grant && await caseApproval(db, scope.assessmentId, grant, now)
}

export const requestCaseAi = createCaseAiGateway({
  grantsJson: () => process.env.CASE_AI_PROCESSING_GRANTS,
  project: () => process.env.CASE_AI_OPENAI_PROJECT,
  now: Date.now,
  isCaseAuthorized: (assessmentId, grant, now) => prisma.$transaction(
    (tx) => caseApproval(tx, assessmentId, grant, now),
    { isolationLevel: 'RepeatableRead' },
  ),
  emit: (event) => logger.info('Case AI operational metrics', event),
  complete: async (grant, request, signal) => {
    const apiKey = process.env.CASE_AI_OPENAI_API_KEY
    if (!apiKey) throw new Error('credentials_unavailable')
    const client = new OpenAI({
      apiKey,
      project: grant.project,
      baseURL: 'https://api.openai.com/v1',
      maxRetries: 0,
      timeout: 15_000,
    })
    const response = await client.chat.completions.create(toOpenAiSdkChatRequest(request), { signal })
    const choice = response.choices[0]
    return {
      text: choice?.finish_reason === 'stop' && !choice.message.refusal ? choice.message.content : null,
      model: response.model, usage: response.usage,
      finishCode: choice?.message.refusal ? 'refusal' : choice?.finish_reason,
    }
  },
})
