import { beforeEach, describe, expect, it, vi } from 'vitest'
import { workflowPlanningAdapter, buildAdaptPrompt } from './workflow-adapt'
import type { WorkflowItemDraft } from './workflow-policy'

const mocks = vi.hoisted(() => ({
  db: {} as any,
  authorize: vi.fn(),
  createCompletion: vi.fn(),
}))
vi.mock('../env', () => ({ ENV: { OPENAI_PLANNING_MODEL: 'gpt-4o', WORKFLOW_AI_ADAPT: true, WORKFLOW_AI_ADAPT_MAX_OPS: 4, WORKFLOW_AI_ADAPT_MAX_ADDS: 2 } }))
vi.mock('./logger', () => ({ logger: { info: vi.fn() } }))
vi.mock('./case-ai-gateway', () => ({
  CASE_AI_POLICY_VERSION: 'test',
  isCaseAiProcessingAllowed: mocks.authorize,
  requestCaseAi: mocks.createCompletion,
}))

const revision = new Date('2026-01-01T00:00:00Z')
const first: WorkflowItemDraft = {
  id: 'database-police-id', sourceWorkflowStepId: 'original-1', controlClass: 'evidence_police_report',
  phaseName: 'Intake', phaseOrder: 0, stageName: 'Evidence', stageOrder: 0,
  title: 'Request police / incident report', description: null, stepType: 'task', aiSignal: null,
  assigneeRole: 'paralegal', assignedFirmMemberId: null, dueOffsetDays: 2, dueDate: null,
  required: false, templateId: null, sortOrder: 0, status: 'pending', blocksStage: true,
  prerequisiteStepIds: [], updatedAt: revision,
}
const second: WorkflowItemDraft = {
  ...first, id: 'database-scene-id', sourceWorkflowStepId: 'original-2', controlClass: 'evidence_scene_photos',
  title: 'Gather photos, witness statements & scene evidence', sortOrder: 1,
}
const gate: WorkflowItemDraft = {
  ...first, id: 'database-gate-id', sourceWorkflowStepId: 'original-gate', controlClass: 'approval',
  title: 'Attorney review & approve demand', stageName: 'Demand', stageOrder: 1,
  description: 'Existing approval policy', status: 'done', required: true,
  assigneeRole: 'attorney', completedById: 'existing-attorney', completedAt: revision,
}
const validOps = [
  { stepRef: 'S1', actionCode: 'review_evidence_availability', sourceRefs: ['missing_police_report'] },
  { stepRef: 'S2', actionCode: 'review_evidence_availability', sourceRefs: ['missing_scene_photos'] },
]
const completion = (ops = validOps, finishReason = 'stop') => finishReason === 'stop'
  ? { ok: true, output: { ops } } : { ok: false, reason: 'invalid_output' }

type TestWorkflow = {
  id: string; assessmentId: string; lawFirmId: string; status: string; sourceWorkflowId: string
  aiAdaptRevision: number; updatedAt: Date; items: WorkflowItemDraft[]
}
const freshWorkflow = (): TestWorkflow => ({
  id: 'workflow', assessmentId: 'case', lawFirmId: 'firm', status: 'active', sourceWorkflowId: 'firm-template',
  aiAdaptRevision: 0, updatedAt: revision, items: [first, second, gate],
})
const scope = { assessmentId: 'case', tenantId: 'firm', actorUserId: 'user' }
const rolledBack = new Error('test publication rejected')
// The job coordinator tests exercise leases, actor authorization and durable
// transaction fencing; this harness verifies the registered adapter contract.
async function run() {
  const adapter = workflowPlanningAdapter()
  if (!await adapter.isAllowed(mocks.db, scope)) return { adapted: false, reason: 'forbidden' }
  const before = await adapter.prepare(mocks.db, scope)
  if (!before) return { adapted: false, reason: 'no_choices' }
  const result = await adapter.dispatch(before.request, new AbortController().signal, scope)
  const plan = result.kind === 'ok' ? adapter.validate(result.value, before) : null
  if (!plan) return { adapted: false, reason: 'no_ops' }
  try {
    return await mocks.db.$transaction(async (tx: any) => {
      if (!await adapter.isAllowed(tx, scope)) return { adapted: false, reason: 'forbidden' }
      if (!await adapter.publish!(tx, scope, before, plan)) throw rolledBack
      return { adapted: true, appliedCount: (plan as { ops: unknown[] }).ops.length, rationale: null }
    })
  } catch (error) {
    if (error === rolledBack) return { adapted: false, reason: 'stale_workflow' }
    throw error
  }
}

describe('persisting Workflow AI review suggestions', () => {
  let live: TestWorkflow
  let actualEvidence: Array<{ category: string }>
  let published: any[]
  let tx: any
  let writeFailure: number
  let alterAfterWrite: boolean

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.authorize.mockResolvedValue(true)
    mocks.createCompletion.mockResolvedValue(completion())
    live = structuredClone(freshWorkflow())
    actualEvidence = []
    published = []
    writeFailure = 0
    alterAfterWrite = false
    mocks.db.caseWorkflow = { findUnique: vi.fn(async () => structuredClone(live)) }
    mocks.db.evidenceFile = { findMany: vi.fn(async () => structuredClone(actualEvidence)) }
    mocks.db.workflowReviewSuggestion = { findMany: vi.fn(async () => structuredClone(published)) }
    mocks.db.$transaction = vi.fn(async (fn: (db: any) => Promise<unknown>) => {
      const state = structuredClone(live)
      const pendingPublished = structuredClone(published)
      let writes = 0
      tx = {
        caseWorkflow: {
          findUnique: vi.fn(async () => structuredClone(state)),
          updateMany: vi.fn(async () => {
            state.aiAdaptRevision++
            return { count: 1 }
          }),
        },
        evidenceFile: { findMany: vi.fn(async () => structuredClone(actualEvidence)) },
        workflowReviewSuggestion: {
          findMany: vi.fn(async () => structuredClone(pendingPublished)),
          upsert: vi.fn(async ({ create }) => {
            if (++writes === writeFailure) throw new Error('injected write failure')
            pendingPublished.push(create)
            if (alterAfterWrite) state.items[2].completedById = null
          }),
        },
      }
      const result = await fn(tx)
      live = state
      published = pendingPublished
      return result
    })
  })

  it('uses the same model with minimized input, reauthorizes inside the serializable write, and leaves gates unchanged', async () => {
    expect(await run()).toMatchObject({ adapted: true, appliedCount: 2, rationale: null })
    expect(mocks.authorize.mock.calls.map(([db]) => db)).toEqual([mocks.db, tx])
    expect(live.items).toEqual(freshWorkflow().items)
    expect(live.aiAdaptRevision).toBe(1)
    expect(published).toHaveLength(2)
    expect(published[0]).toMatchObject({ stepId: first.id, policyVersion: 1, stepRevision: revision })
    const request = mocks.createCompletion.mock.calls[0][0]
    expect(request.model).toBe('gpt-4o')
    expect(JSON.stringify(request.input)).not.toContain(first.id)
    expect(JSON.stringify(request.input)).not.toContain(first.title)
    expect(JSON.stringify(request.input)).not.toContain(gate.description)
    expect(buildAdaptPrompt([{ stepId: 'private-id', sourceRef: 'missing_police_report' }], 1)).toContain('"stepRef":"S1"')
  })

  it('does not call the model or write for an initially forbidden actor', async () => {
    mocks.authorize.mockResolvedValue(false)
    expect(await run()).toMatchObject({ adapted: false, reason: 'forbidden' })
    expect(mocks.createCompletion).not.toHaveBeenCalled()
    expect(mocks.db.$transaction).not.toHaveBeenCalled()
  })

  it('discards a response when the case authorization was revoked during planning', async () => {
    mocks.authorize.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    expect(await run()).toMatchObject({ adapted: false, reason: 'forbidden' })
    expect(tx.caseWorkflow.updateMany).not.toHaveBeenCalled()
    expect(published).toEqual([])
  })

  it.each(['step', 'parent', 'evidence'] as const)('discards a response when %s changes during planning', async (part) => {
    mocks.createCompletion.mockImplementationOnce(async () => {
      if (part === 'step') live.items[2].completedById = 'different-attorney'
      if (part === 'parent') live.aiAdaptRevision++
      if (part === 'evidence') actualEvidence.push({ category: 'police_report' })
      return completion()
    })
    expect(await run()).toMatchObject({ adapted: false, reason: 'stale_workflow' })
    expect(tx.caseWorkflow.updateMany).not.toHaveBeenCalled()
    expect(published).toEqual([])
  })

  it('cannot duplicate an already published suggestion when the plan is requested again', async () => {
    expect(await run()).toMatchObject({ adapted: true, appliedCount: 2 })
    expect(await run()).toMatchObject({ adapted: false, reason: 'no_choices' })
    expect(mocks.createCompletion).toHaveBeenCalledTimes(1)
    expect(published).toHaveLength(2)
  })

  it('rolls back metadata and earlier suggestions if a later insert fails', async () => {
    writeFailure = 2
    await expect(run()).rejects.toThrow('injected write failure')
    expect(live.aiAdaptRevision).toBe(0)
    expect(published).toEqual([])
  })

  it('rolls back when the post-write protected graph changes', async () => {
    alterAfterWrite = true
    expect(await run()).toMatchObject({ adapted: false, reason: 'stale_workflow' })
    expect(live.items).toEqual(freshWorkflow().items)
    expect(live.aiAdaptRevision).toBe(0)
    expect(published).toEqual([])
  })

  it('does not publish an incomplete response or retry it', async () => {
    mocks.createCompletion.mockResolvedValueOnce(completion(validOps, 'length'))
    expect(await run()).toMatchObject({ adapted: false, reason: 'no_ops' })
    expect(mocks.createCompletion).toHaveBeenCalledTimes(1)
    expect(mocks.db.$transaction).not.toHaveBeenCalled()
  })
})
