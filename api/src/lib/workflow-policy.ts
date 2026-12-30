import { z } from 'zod'

export const WORKFLOW_POLICY_VERSION = 1

// Only server-owned blueprint code may assign a class. A title, role, or
// model suggestion cannot confer eligibility. Unknown/legacy values are locked.
export const WORKFLOW_CONTROL_CLASSES = [
  'legal', 'sol', 'consent', 'hipaa', 'conflict', 'retainer', 'compliance',
  'billing', 'approval', 'attorney_controlled', 'prerequisite', 'unclassified',
  'evidence_police_report', 'evidence_scene_photos',
] as const
export type WorkflowControlClass = typeof WORKFLOW_CONTROL_CLASSES[number]

export const REVIEW_SOURCES = {
  missing_police_report: {
    controlClass: 'evidence_police_report',
    anchorTitle: 'Request police / incident report',
    categories: ['police_report', 'police', 'incident_report'],
    title: 'Review police report availability',
    description: 'Check whether a report is relevant and already on file. This is a review suggestion only.',
  },
  missing_scene_photos: {
    controlClass: 'evidence_scene_photos',
    anchorTitle: 'Gather photos, witness statements & scene evidence',
    categories: ['photos', 'photo', 'image', 'accident_photo', 'damage_photo'],
    title: 'Review scene photo availability',
    description: 'Check whether relevant scene photos are already on file. This is a review suggestion only.',
  },
} as const
type ReviewSource = keyof typeof REVIEW_SOURCES
const sourceSchema = z.enum(['missing_police_report', 'missing_scene_photos'])
const actionSchema = z.literal('review_evidence_availability')

export type WorkflowItemDraft = {
  phaseName: string | null
  phaseOrder: number | null
  stageName: string
  stageOrder: number
  title: string
  description: string | null
  stepType: string
  aiSignal: string | null
  assigneeRole: string | null
  assignedFirmMemberId: string | null
  dueOffsetDays: number | null
  dueDate: Date | null
  required: boolean
  templateId: string | null
  sortOrder: number
  custom?: boolean
  id?: string
  status?: string
  blocksStage?: boolean | null
  controlClass?: string
  sourceWorkflowStepId?: string | null
  prerequisiteStepIds?: string[]
  sourceTaskId?: string | null
  completedAt?: Date | null
  completedById?: string | null
  updatedAt?: Date
}

const opFields = {
  actionCode: actionSchema,
  sourceRefs: z.tuple([sourceSchema]),
}
const opSchema = z.object({ stepId: z.string().min(1).max(128), ...opFields }).strict()
const wireOpSchema = z.object({ stepRef: z.string().regex(/^S[1-9]\d{0,2}$/), ...opFields }).strict()
export type AdaptOp = z.infer<typeof opSchema>
export type AdaptPlan = { ops: AdaptOp[] }
export type ReviewChoice = { stepId: string; sourceRef: ReviewSource }
export type WireChoice = { stepRef: string; sourceRefs: [ReviewSource] }

const MAX_PROPOSALS = 20
const wireSchema = z.object({ ops: z.array(wireOpSchema).max(MAX_PROPOSALS) }).strict()
const planSchema = z.object({ ops: z.array(opSchema).max(MAX_PROPOSALS) }).strict()

export function fixedReviewCopy(actionCode: string, sourceRef: string) {
  const action = actionSchema.safeParse(actionCode)
  const source = sourceSchema.safeParse(sourceRef)
  if (!action.success || !source.success) return null
  const { title, description } = REVIEW_SOURCES[source.data]
  return { title, description, required: false, blocksStage: false, reviewOnly: true }
}

export function wireChoices(choices: readonly ReviewChoice[]): WireChoice[] {
  return choices.slice(0, MAX_PROPOSALS).map(({ sourceRef }, i) => ({
    stepRef: `S${i + 1}`,
    sourceRefs: [sourceRef],
  }))
}

export function parseAdaptPlan(raw: unknown, choices: readonly ReviewChoice[]): AdaptPlan | null {
  const parsed = wireSchema.safeParse(raw)
  if (!parsed.success) return null
  const stepIds = new Map(wireChoices(choices).map(({ stepRef }, i) => [stepRef, choices[i].stepId]))
  const ops: AdaptOp[] = []
  for (const { stepRef, ...op } of parsed.data.ops) {
    const stepId = stepIds.get(stepRef)
    if (!stepId) return null
    ops.push({ stepId, ...op })
  }
  return { ops }
}

function compareStage(a: WorkflowItemDraft, b: WorkflowItemDraft) {
  return (a.phaseOrder ?? 0) - (b.phaseOrder ?? 0) || a.stageOrder - b.stageOrder
}

/** Full workflow graph: explicit prerequisites plus the stage-order gates. */
export function workflowGraph(items: readonly WorkflowItemDraft[]) {
  const byId = new Map<string, WorkflowItemDraft>()
  const blueprintIds = new Set<string>()
  const stages = new Map<string, string>()
  for (const item of items) {
    if (!item.id || byId.has(item.id) || !Number.isInteger(item.stageOrder)
      || (item.phaseOrder != null && !Number.isInteger(item.phaseOrder))) return null
    byId.set(item.id, item)
    if (item.sourceWorkflowStepId) {
      if (blueprintIds.has(item.sourceWorkflowStepId)) return null
      blueprintIds.add(item.sourceWorkflowStepId)
    }
    const slot = `${item.phaseOrder ?? 0}:${item.stageOrder}`
    const name = JSON.stringify([item.phaseName, item.stageName])
    if (stages.has(slot) && stages.get(slot) !== name) return null
    stages.set(slot, name)
  }

  const edges = new Map<string, string[]>()
  for (const [id, item] of byId) {
    const prerequisites = item.prerequisiteStepIds ?? []
    if (!Array.isArray(prerequisites) || new Set(prerequisites).size !== prerequisites.length) return null
    for (const prereqId of prerequisites) {
      const prereq = byId.get(prereqId)
      if (!prereq || compareStage(prereq, item) > 0) return null
    }
    edges.set(id, prerequisites)
  }

  const visiting = new Set<string>()
  const visited = new Set<string>()
  function acyclic(id: string): boolean {
    if (visiting.has(id)) return false
    if (visited.has(id)) return true
    visiting.add(id)
    if (!edges.get(id)!.every(acyclic)) return false
    visiting.delete(id)
    visited.add(id)
    return true
  }
  if (![...byId.keys()].every(acyclic)) return null

  const blockers = items.filter((it) => it.blocksStage !== false && it.stepType !== 'ai_milestone')
  const terminal = (it: WorkflowItemDraft) => it.status === 'done' || it.status === 'skipped'
  const activeStage = blockers.filter((it) => !terminal(it)).sort(compareStage)[0]
  const satisfied = new Map<string, boolean>()
  function strictlyDone(id: string): boolean {
    if (!satisfied.has(id)) {
      satisfied.set(id, byId.get(id)!.status === 'done' && edges.get(id)!.every(strictlyDone))
    }
    return satisfied.get(id)!
  }
  return {
    isAvailable(item: WorkflowItemDraft) {
      // Skipping a prior stage may unlock normal workflow UI under existing
      // human rules, but never by itself qualifies downstream AI suggestions.
      return !!activeStage && compareStage(item, activeStage) === 0
        && blockers.every((other) => compareStage(other, item) >= 0 || strictlyDone(other.id!))
        && edges.get(item.id!)!.every(strictlyDone)
    },
  }
}

/** No existing item is AI-editable. Only designated, pending anchors can host an external suggestion. */
export function reviewChoices(
  items: readonly WorkflowItemDraft[],
  missing: ReadonlySet<ReviewSource>,
): ReviewChoice[] {
  const graph = workflowGraph(items)
  if (!graph) return []
  const choices: ReviewChoice[] = []
  for (const item of items) {
    if (!item.id || !item.updatedAt || !item.sourceWorkflowStepId || item.status !== 'pending'
      || item.stepType !== 'task' || item.custom || item.required || item.assignedFirmMemberId
      || item.templateId || item.sourceTaskId || item.aiSignal || item.assigneeRole !== 'paralegal' || item.blocksStage !== true
      || !graph.isAvailable(item)) continue
    for (const sourceRef of missing) {
      const source = REVIEW_SOURCES[sourceRef]
      // An attorney may repurpose a case item. The original classified anchor
      // must still match its server-owned template; matching text alone never
      // makes a different step eligible.
      if (item.controlClass === source.controlClass && item.title === source.anchorTitle && !item.description) {
        choices.push({ stepId: item.id, sourceRef })
      }
    }
  }
  return choices.sort((a, b) => a.stepId.localeCompare(b.stepId) || a.sourceRef.localeCompare(b.sourceRef))
}

/** Accept the complete bounded plan or discard it. Never coerce or partially apply it. */
export function applyWorkflowAdaptPlan(
  plan: unknown,
  choices: readonly ReviewChoice[],
  limit: number,
): AdaptPlan | null {
  const parsed = planSchema.safeParse(plan)
  if (!parsed.success || parsed.data.ops.length > limit) return null
  const allowed = new Map(choices.map(({ stepId, sourceRef }) => [stepId, sourceRef]))
  const used = new Set<string>()
  for (const { stepId, sourceRefs: [sourceRef] } of parsed.data.ops) {
    if (used.has(stepId) || allowed.get(stepId) !== sourceRef) return null
    used.add(stepId)
  }
  return parsed.data
}

/** Canonical full-row comparison, including protected fields, completion and graph edges. */
export function canonicalWorkflowItems(items: readonly WorkflowItemDraft[]): string {
  return JSON.stringify([...items].sort((a, b) => (a.id ?? '').localeCompare(b.id ?? '')).map(
    (item) => Object.entries(item).sort(([a], [b]) => a.localeCompare(b)),
  ))
}

export function sameWorkflowGraph(before: readonly WorkflowItemDraft[], after: readonly WorkflowItemDraft[]) {
  return !!workflowGraph(before) && !!workflowGraph(after)
    && canonicalWorkflowItems(before) === canonicalWorkflowItems(after)
}
