/**
 * AI ranks server-issued choices for review. It cannot change any workflow
 * item, task, gate, authorization, schedule, or attorney approval.
 */
import type { Prisma } from '@prisma/client'
import { ENV } from '../env'
import { logger } from './logger'
import { z } from 'zod'
import { CASE_AI_POLICY_VERSION, isCaseAiProcessingAllowed, requestCaseAi, type PlanningCaseAiInput } from './case-ai-gateway'
import type { CaseAiAdapter } from './case-ai-jobs'
import { buildAiTelemetry, type AiTelemetryProtectedRejectionCode } from './ai-telemetry'
import {
  applyWorkflowAdaptPlan,
  canonicalWorkflowItems,
  parseAdaptPlan,
  reviewChoices,
  REVIEW_SOURCES,
  sameWorkflowGraph,
  wireChoices,
  WORKFLOW_POLICY_VERSION,
  type AdaptPlan,
  type ReviewChoice,
} from './workflow-policy'

export type { AdaptOp, AdaptPlan, WorkflowItemDraft } from './workflow-policy'
export { applyWorkflowAdaptPlan, parseAdaptPlan } from './workflow-policy'

const reviewSources = Object.keys(REVIEW_SOURCES) as Array<keyof typeof REVIEW_SOURCES>
const evidenceCategories = [...new Set<string>(reviewSources.flatMap((source) => [...REVIEW_SOURCES[source].categories]))]
export const WORKFLOW_ADAPT_SYSTEM_PROMPT =
  'Select only useful options from the supplied workflow review choices. Return the requested JSON schema only.'
const configuredLimit = () => Math.min(20, ENV.WORKFLOW_AI_ADAPT_MAX_OPS, ENV.WORKFLOW_AI_ADAPT_MAX_ADDS)

/** Transport receives no narratives, workflow prose, evidence contents or persistent IDs. */
export function buildAdaptPrompt(choices: readonly ReviewChoice[], limit = configuredLimit()): string {
  return JSON.stringify({
    policyVersion: WORKFLOW_POLICY_VERSION,
    task: 'Recommend only review suggestions. Copy the stepRef and sourceRefs of an offered choice exactly. Use an empty ops array if none apply.',
    maximumOps: limit,
    choices: wireChoices(choices),
    response: { ops: [{ actionCode: 'review_evidence_availability', stepRef: 'S1', sourceRefs: ['missing_police_report'] }] },
  })
}

async function loadWorkflow(db: Prisma.TransactionClient, assessmentId: string) {
  return db.caseWorkflow.findUnique({ where: { assessmentId }, include: { items: true } })
}
type StoredWorkflow = NonNullable<Awaited<ReturnType<typeof loadWorkflow>>>

async function availableChoices(db: Prisma.TransactionClient, workflow: StoredWorkflow) {
  const candidates = reviewChoices(workflow.items, new Set(reviewSources))
  if (!candidates.length) return []
  const files = await db.evidenceFile.findMany({
    where: {
      assessmentId: workflow.assessmentId,
      isVerified: true,
      OR: [{ category: { in: evidenceCategories } }, { subcategory: { in: evidenceCategories } }],
    },
    select: { category: true, subcategory: true },
    distinct: ['category', 'subcategory'],
  })
  const present = new Set(files.flatMap((file) => [file.category, file.subcategory]))
  const missing = new Set(reviewSources.filter((source) => !REVIEW_SOURCES[source].categories.some((category) => present.has(category))))
  const available = candidates.filter((choice) => missing.has(choice.sourceRef))
  if (!available.length) return []
  const stored = await db.workflowReviewSuggestion.findMany({
    where: {
      stepId: { in: available.map((choice) => choice.stepId) },
      actionCode: 'review_evidence_availability',
      policyVersion: WORKFLOW_POLICY_VERSION,
    },
    select: { stepId: true, stepRevision: true, sourceRef: true },
  })
  const updatedAt = new Map(workflow.items.map((item) => [item.id, item.updatedAt.getTime()]))
  return available.filter((choice) => !stored.some((row) =>
    row.stepId === choice.stepId && row.sourceRef === choice.sourceRef
    && row.stepRevision.getTime() === updatedAt.get(choice.stepId),
  )).slice(0, 20)
}

function workflowRevision(workflow: StoredWorkflow) {
  return JSON.stringify([
    workflow.id, workflow.assessmentId, workflow.lawFirmId, workflow.status,
    workflow.sourceWorkflowId, workflow.updatedAt, workflow.aiAdaptRevision,
    canonicalWorkflowItems(workflow.items),
  ])
}

async function writeReviewSuggestions(tx: Prisma.TransactionClient, current: StoredWorkflow, validated: AdaptPlan) {
  const updated = await tx.caseWorkflow.updateMany({
    where: { id: current.id, assessmentId: current.assessmentId, status: 'active', updatedAt: current.updatedAt, aiAdaptRevision: current.aiAdaptRevision },
    data: { aiAdaptRevision: { increment: 1 }, aiAdaptedAt: new Date(), aiAdaptRationale: null, aiAdaptRunId: null },
  })
  if (updated.count !== 1) return false
  const items = new Map(current.items.map((it) => [it.id, it]))
  for (const { stepId, actionCode, sourceRefs: [sourceRef] } of validated.ops) {
    const stepRevision = items.get(stepId)!.updatedAt
    await tx.workflowReviewSuggestion.upsert({
      where: { stepId_actionCode_sourceRef: { stepId, actionCode, sourceRef } },
      create: { stepId, actionCode, sourceRef, stepRevision, policyVersion: WORKFLOW_POLICY_VERSION },
      update: { stepRevision, policyVersion: WORKFLOW_POLICY_VERSION },
    })
  }
  const after = await loadWorkflow(tx, current.assessmentId)
  return !!after && sameWorkflowGraph(current.items, after.items)
}

const adapterMaterial = z.object({
  revision: z.string(),
  choices: z.array(z.object({ stepId: z.string(), sourceRef: z.enum(['missing_police_report', 'missing_scene_photos']) })).max(20),
})

const proposedOps = z.object({ ops: z.array(z.object({
  stepRef: z.string().max(128).optional(),
  actionCode: z.string().max(64).optional(),
}).passthrough()).max(20) })
const rejectedActionCodes = new Map<string, AiTelemetryProtectedRejectionCode>([
  ['rename', 'protected_text'], ['annotate', 'protected_text'], ['reschedule', 'protected_schedule'],
  ['skip', 'protected_transition'], ['complete', 'protected_transition'], ['approve', 'protected_actor'],
  ['retarget', 'protected_actor'], ['reorder', 'protected_dependency'], ['set_prerequisites', 'protected_dependency'],
  ['add', 'required_addition'], ['delete', 'protected_identity'],
])

function protectedRejectionCodes(value: unknown, choices: ReviewChoice[]) {
  const parsed = proposedOps.safeParse(value)
  if (!parsed.success) return []
  const refs = new Set(wireChoices(choices).map(({ stepRef }) => stepRef))
  const codes = new Set<AiTelemetryProtectedRejectionCode>()
  for (const op of parsed.data.ops) {
    const reason = rejectedActionCodes.get(op.actionCode ?? '')
    if (reason) codes.add(reason)
    if (op.stepRef && !refs.has(op.stepRef)) codes.add('protected_identity')
  }
  return [...codes]
}

export function workflowPlanningAdapter(): CaseAiAdapter {
  const model = ENV.OPENAI_PLANNING_MODEL
  const purpose = 'workflow_planning' as const
  return {
    operation: 'workflow_adapt', provider: 'openai', model,
    promptVersion: 'workflow_planning_v1', policyVersion: `${CASE_AI_POLICY_VERSION}:${WORKFLOW_POLICY_VERSION}`,
    cooldownMs: ENV.WORKFLOW_AI_ADAPT_GAP_COOLDOWN_MS,
    isAllowed: (tx, scope) => ENV.WORKFLOW_AI_ADAPT && configuredLimit() > 0
      ? isCaseAiProcessingAllowed(tx, { ...scope, purpose, model })
      : Promise.resolve(false),
    async prepare(tx, scope) {
      const current = await loadWorkflow(tx, scope.assessmentId)
      if (!current || current.status !== 'active' || current.lawFirmId !== scope.tenantId) return null
      const choices = await availableChoices(tx, current)
      if (!choices.length) return null
      return {
        material: { revision: workflowRevision(current), choices },
        request: { choices: wireChoices(choices) },
        reservedTokens: 6500,
      }
    },
    async dispatch(input, signal, scope) {
      const { assessmentId, tenantId } = scope
      const result = await requestCaseAi({ assessmentId, tenantId, model, purpose, input: input as PlanningCaseAiInput }, signal)
      if (result.ok) return { kind: 'ok', value: result.output }
      if (result.reason === 'rate_limited') return { kind: 'rejected_before_processing' }
      return { kind: result.reason === 'unavailable' ? 'ambiguous' : 'invalid' }
    },
    validate(value, snapshot) {
      const material = adapterMaterial.safeParse(snapshot.material)
      if (!material.success) return null
      const { choices } = material.data
      const result = applyWorkflowAdaptPlan(parseAdaptPlan(value, choices), choices, configuredLimit())
      const protectedCodes = result ? [] : protectedRejectionCodes(value, choices)
      logger.info('Case AI workflow validation', buildAiTelemetry({
        purpose: 'workflow_adapt', status: result ? 'ok' : 'deterministic',
        policyVersion: WORKFLOW_POLICY_VERSION, schemaVersion: 1, promptVersion: 1,
        validationCode: result ? 'passed' : protectedCodes.length ? 'protected_mutation' : 'policy_rejected',
        fallbackCode: result ? 'none' : 'policy_rejected',
        protectedRejectionCodes: protectedCodes,
        appliedCount: 0,
        rejectedCount: result ? 0 : (proposedOps.safeParse(value).data?.ops.length ?? 1),
      }))
      if (!result) return null
      const refs = new Map(wireChoices(choices).map(({ stepRef }, i) => [choices[i].stepId, stepRef]))
      return { ops: result.ops.map(({ stepId, ...op }) => ({ ...op, stepRef: refs.get(stepId)! })) }
    },
    async publish(tx, scope, snapshot, value) {
      const saved = adapterMaterial.safeParse(snapshot.material)
      const current = await loadWorkflow(tx, scope.assessmentId)
      if (!saved.success || !current || workflowRevision(current) !== saved.data.revision || current.lawFirmId !== scope.tenantId) return false
      const choices = await availableChoices(tx, current)
      if (JSON.stringify(choices) !== JSON.stringify(saved.data.choices)) return false
      const validated = applyWorkflowAdaptPlan(parseAdaptPlan(value, choices), choices, configuredLimit())
      if (!validated) return false
      return !validated.ops.length || writeReviewSuggestions(tx, current, validated)
    },
  }
}
