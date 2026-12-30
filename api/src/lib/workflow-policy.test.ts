import { describe, expect, it } from 'vitest'
import {
  applyWorkflowAdaptPlan,
  fixedReviewCopy,
  parseAdaptPlan,
  reviewChoices,
  sameWorkflowGraph,
  WORKFLOW_CONTROL_CLASSES,
  type WorkflowItemDraft,
} from './workflow-policy'

const missing = new Set(['missing_police_report', 'missing_scene_photos'] as const)
const choice = { stepId: 'case-step', sourceRef: 'missing_police_report' } as const
const selection = { actionCode: 'review_evidence_availability', sourceRefs: [choice.sourceRef] } as const
function step(overrides: Partial<WorkflowItemDraft> = {}): WorkflowItemDraft {
  return {
    id: 'case-step',
    sourceWorkflowStepId: 'template-step',
    controlClass: 'evidence_police_report',
    prerequisiteStepIds: [],
    phaseName: 'Opening',
    phaseOrder: 0,
    stageName: 'Evidence',
    stageOrder: 0,
    title: 'Request police / incident report',
    description: null,
    stepType: 'task',
    aiSignal: null,
    assigneeRole: 'paralegal',
    assignedFirmMemberId: null,
    dueOffsetDays: 3,
    dueDate: new Date('2026-01-03T00:00:00Z'),
    required: false,
    templateId: null,
    sortOrder: 0,
    status: 'pending',
    blocksStage: true,
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  }
}

describe('server-owned workflow policy', () => {
  it('resolves opaque response references to stable case step IDs and renders only fixed review copy', () => {
    const choices = reviewChoices([step()], missing)
    expect(choices).toEqual([choice])
    const plan = { ops: [{ ...selection, stepRef: 'S1' }] }
    const parsed = parseAdaptPlan(plan, choices)
    expect(applyWorkflowAdaptPlan(parsed, choices, 2)).toEqual({ ops: [{ ...selection, stepId: choice.stepId }] })
    expect(fixedReviewCopy(selection.actionCode, choice.sourceRef)).toMatchObject({
      required: false, blocksStage: false, reviewOnly: true,
    })
  })

  it.each(WORKFLOW_CONTROL_CLASSES.filter((kind) => !kind.startsWith('evidence_')))(
    'does not issue choices for %s even with the same title as an approved anchor',
    (controlClass) => {
      const inputs = [step(), step({ id: 'protected', sourceWorkflowStepId: 'protected-template', controlClass })]
      expect(reviewChoices(inputs, missing)).toEqual([choice])
      expect(applyWorkflowAdaptPlan(
        { ops: [{ ...selection, stepId: 'protected' }] }, reviewChoices(inputs, missing), 1,
      )).toBeNull()
    },
  )

  it.each([
    { sourceWorkflowStepId: null }, { id: undefined }, { controlClass: 'future_unknown' },
    { title: 'Repurposed item' }, { description: 'Staff notes' }, { required: true },
    { custom: true }, { stepType: 'deadline' }, { stepType: 'ai_milestone' },
    { assignedFirmMemberId: 'member' }, { assigneeRole: 'attorney' },
    { status: 'done' }, { status: 'skipped' }, { sourceTaskId: 'task' },
    { templateId: 'document-template' }, { blocksStage: false },
  ])('does not issue a choice for an ineligible step (%j)', (overrides) => {
    expect(reviewChoices([step(overrides)], missing)).toEqual([])
  })

  it.each(['skip', 'rename', 'reschedule', 'annotate', 'retarget', 'add', 'approve', 'complete', 'delete'])(
    'does not support %s operations', (actionCode) => {
      expect(parseAdaptPlan({ ops: [{ ...selection, stepRef: 'S1', actionCode }] }, [choice])).toBeNull()
    },
  )

  it.each(WORKFLOW_CONTROL_CLASSES.filter((kind) => !kind.startsWith('evidence_')).flatMap((controlClass) =>
    ['skip', 'rename', 'reschedule', 'annotate', 'retarget', 'reorder', 'set_prerequisites',
      'add', 'approve', 'complete', 'delete', 'review_evidence_availability'].map((actionCode) => ({ controlClass, actionCode })),
  ))('rejects $actionCode against protected $controlClass', ({ controlClass, actionCode }) => {
    const items = [step(), step({ id: 'locked', sourceWorkflowStepId: 'locked-source', controlClass })]
    const choices = reviewChoices(items, missing)
    expect(choices.some(({ stepId }) => stepId === 'locked')).toBe(false)
    expect(applyWorkflowAdaptPlan({ ops: [{ ...selection, stepId: 'locked', actionCode }] }, choices, 2)).toBeNull()
  })

  it('rejects unknown fields, missing references, wrong or duplicate sources and over-limit plans', () => {
    const op = { ...selection, stepId: choice.stepId }
    expect(parseAdaptPlan({ ops: [{ ...selection, stepRef: 'S2' }] }, [choice])).toBeNull()
    expect(parseAdaptPlan({ rationale: 'review', ops: [] }, [choice])).toBeNull()
    for (const extra of [{ title: 'Review' }, { required: false }, { dueOffsetDays: 1 }, { status: 'done' }]) {
      expect(parseAdaptPlan({ ops: [{ ...selection, ...extra, stepRef: 'S1' }] }, [choice])).toBeNull()
    }
    expect(applyWorkflowAdaptPlan({ ops: [{ ...op, sourceRefs: ['missing_scene_photos'] }] }, [choice], 2)).toBeNull()
    expect(applyWorkflowAdaptPlan({ ops: [{ ...op, sourceRefs: [] }] }, [choice], 2)).toBeNull()
    expect(applyWorkflowAdaptPlan({ ops: [op, op] }, [choice], 2)).toBeNull()
    expect(applyWorkflowAdaptPlan({ ops: [op] }, [choice], 0)).toBeNull()
  })

  it('never proposes work in a closed or future stage or after a skipped prior blocker', () => {
    const gate = step({ id: 'gate', sourceWorkflowStepId: 'gate-blueprint', stageName: 'Matter', stageOrder: 0, controlClass: 'approval' })
    const target = step({ stageOrder: 1 })
    const future = step({ id: 'future', sourceWorkflowStepId: 'future-blueprint', stageName: 'Later', stageOrder: 2, controlClass: 'attorney_controlled' })
    for (const status of ['pending', 'skipped']) {
      expect(reviewChoices([{ ...gate, status }, target, future], missing)).toEqual([])
    }
    expect(reviewChoices([{ ...gate, status: 'done' }, target, future], missing)).toEqual([choice])
    expect(reviewChoices([{ ...gate, status: 'done' }, { ...target, status: 'done' }, future], missing)).toEqual([])
  })

  it('fails closed when the same blueprint origin appears twice in a snapshot', () => {
    expect(reviewChoices([step(), step({ id: 'another-case-item' })], missing)).toEqual([])
  })

  it('requires explicit transitive prerequisites and rejects missing, circular or future edges', () => {
    const gate = step({ id: 'gate', sourceWorkflowStepId: 'gate-blueprint', status: 'done', controlClass: 'legal', prerequisiteStepIds: ['root'] })
    const root = step({ id: 'root', sourceWorkflowStepId: 'root-blueprint', status: 'done', controlClass: 'prerequisite' })
    const target = step({ prerequisiteStepIds: ['gate'] })
    expect(reviewChoices([target, gate, root], missing)).toEqual([choice])
    expect(reviewChoices([target, gate], missing)).toEqual([])
    expect(reviewChoices([target, gate, { ...root, status: 'skipped' }], missing)).toEqual([])
    expect(reviewChoices([target, gate, { ...root, prerequisiteStepIds: ['case-step'] }], missing)).toEqual([])
    expect(reviewChoices([target, gate, { ...root, stageOrder: 1 }], missing)).toEqual([])
  })

  it('detects changes to protected identity, wording, schedule, assignment, prerequisite and completion', () => {
    const original = step({ id: 'protected', sourceWorkflowStepId: 'protected-blueprint', controlClass: 'approval', completedById: 'attorney' })
    const before = [step(), original]
    expect(sameWorkflowGraph(before, [...before].reverse())).toBe(true)
    for (const edit of [
      { id: 'different' }, { title: 'Updated' }, { dueDate: null }, { description: 'Updated' },
      { assigneeRole: 'intake_specialist' }, { completedById: null }, { status: 'done' },
      { required: true }, { blocksStage: false }, { stageOrder: 1 }, { sortOrder: 1 },
      { prerequisiteStepIds: ['case-step'] },
    ]) {
      expect(sameWorkflowGraph(before, [before[0], { ...original, ...edit }])).toBe(false)
    }
    expect(sameWorkflowGraph(before, [before[0]])).toBe(false)
  })
})
