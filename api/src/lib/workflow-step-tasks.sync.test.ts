import { beforeEach, describe, expect, it, vi } from 'vitest'

type Row = Record<string, any>
const db = vi.hoisted(() => ({ tasks: [] as Row[], seq: 0 }))
const tick = () => new Promise((r) => setTimeout(r, 1))

const matches = (row: Row, where: Row = {}) =>
  Object.entries(where).every(([k, v]) => {
    if (k === 'id' && v && typeof v === 'object' && 'in' in v) return (v.in as string[]).includes(row.id)
    return (row[k] ?? null) === v
  })

const prismaMock = vi.hoisted(() => ({
  caseWorkflow: { findUnique: vi.fn() },
  firmMember: { findUnique: vi.fn().mockResolvedValue(null) },
  caseTask: {
    findMany: vi.fn(async ({ where }: any) => {
      await tick()
      return db.tasks.filter((t) => matches(t, where))
    }),
    create: vi.fn(async ({ data }: any) => {
      await tick()
      const row = { id: `t${++db.seq}`, mergedIntoId: null, createdAt: new Date(Date.now() + db.seq), ...data }
      db.tasks.push(row)
      return row
    }),
    update: vi.fn(async ({ where, data }: any) => Object.assign(db.tasks.find((t) => t.id === where.id)!, data)),
    updateMany: vi.fn(async ({ where, data }: any) => {
      const rows = db.tasks.filter((t) => matches(t, where))
      rows.forEach((t) => Object.assign(t, data))
      return { count: rows.length }
    }),
  },
}))
vi.mock('./prisma', () => ({ prisma: prismaMock }))
vi.mock('./sole-firm-attorney', () => ({
  findSoleAttorneyForAssessment: vi.fn().mockResolvedValue(null),
  applySoleAttorneyAssignee: (a: any) => a,
}))

import { syncWorkflowStepTasks } from './workflow-step-tasks'
import { findSoleAttorneyForAssessment } from './sole-firm-attorney'

const step = {
  id: 'wi-1',
  title: 'Evaluate offer vs. case value',
  stepType: 'task',
  status: 'pending',
  stageOrder: 5,
  stageName: 'Negotiation',
  phaseName: 'Negotiation',
  assigneeRole: 'attorney',
  caseWorkflowId: 'cw-1',
}

describe('syncWorkflowStepTasks', () => {
  beforeEach(() => {
    db.tasks = []
    db.seq = 0
    vi.clearAllMocks()
    vi.mocked(findSoleAttorneyForAssessment).mockResolvedValue(null)
    prismaMock.caseWorkflow.findUnique.mockResolvedValue({ id: 'cw-1', items: [step] })
  })

  it('creates one task when the tasks list and the workflow sync at the same time', async () => {
    await Promise.all([syncWorkflowStepTasks('a-1'), syncWorkflowStepTasks('a-1'), syncWorkflowStepTasks('a-1')])
    expect(db.tasks.filter((t) => t.mergedIntoId == null)).toHaveLength(1)
    expect(prismaMock.caseTask.create).toHaveBeenCalledTimes(1)
  })

  it('merges duplicates an earlier race left behind into the oldest task', async () => {
    const base = { assessmentId: 'a-1', sourceTemplateStepId: 'wfitem:wi-1', title: step.title, status: 'open', mergedIntoId: null }
    db.tasks.push(
      { ...base, id: 'old', createdAt: new Date('2026-10-01') },
      { ...base, id: 'dup', createdAt: new Date('2026-10-01T00:00:01Z') },
    )
    await syncWorkflowStepTasks('a-1')
    expect(db.tasks.find((t) => t.id === 'dup')).toMatchObject({ mergedIntoId: 'old', status: 'done' })
    expect(db.tasks.find((t) => t.id === 'old')).toMatchObject({ mergedIntoId: null, status: 'open' })
    expect(prismaMock.caseTask.create).not.toHaveBeenCalled()
  })

  it('leaves manually created tasks and completed history exactly as they were', async () => {
    const manual = {
      id: 'manual',
      assessmentId: 'a-1',
      sourceTemplateStepId: null,
      title: step.title,
      status: 'open',
      mergedIntoId: null,
      assignedUserId: 'para-1',
      assignedTo: 'Pat Clerk',
      priority: 'high',
      dueDate: new Date('2027-01-05'),
      notes: 'Client asked us to wait for the second offer.',
      createdAt: new Date('2026-09-01'),
    }
    const history = {
      id: 'history',
      assessmentId: 'a-1',
      sourceTemplateStepId: 'wfitem:wi-old',
      title: 'Evaluate first offer',
      status: 'done',
      mergedIntoId: null,
      completedAt: new Date('2026-09-15'),
      notes: 'Rejected: below specials.',
      createdAt: new Date('2026-09-02'),
    }
    db.tasks.push(structuredClone(manual), structuredClone(history))
    await syncWorkflowStepTasks('a-1')
    await syncWorkflowStepTasks('a-1')
    // The step adopts the person's task (so finishing it finishes the step) instead of adding a copy...
    expect(db.tasks.filter((t) => t.title === step.title)).toHaveLength(1)
    // ...and only the link changes: what they wrote is theirs.
    expect(db.tasks.find((t) => t.id === 'manual')).toEqual({ ...manual, sourceTemplateStepId: 'wfitem:wi-1' })
    expect(db.tasks.find((t) => t.id === 'history')).toEqual(history)
  })

  it('refreshing a workflow task keeps the notes appended after it was created', async () => {
    const trail = 'Previously completed 2026-12-18. Reopened — the case changed after the attorney approved the demand.'
    db.tasks.push({
      id: 'wf',
      assessmentId: 'a-1',
      sourceTemplateStepId: 'wfitem:wi-1',
      title: step.title,
      status: 'open',
      mergedIntoId: null,
      assignedRole: 'attorney',
      priority: 'low',
      dueDate: null,
      notes: `From workflow: Old phase\n${trail}`,
      createdAt: new Date('2026-10-01'),
    })
    await syncWorkflowStepTasks('a-1')
    expect(db.tasks.find((t) => t.id === 'wf')).toMatchObject({
      notes: `From workflow: Negotiation · Negotiation\n${trail}`,
      priority: 'medium',
    })
  })

  it('does not clear a sole-attorney assignment on a role-only step, then write it back', async () => {
    vi.mocked(findSoleAttorneyForAssessment).mockResolvedValue({
      userId: 'attorney-1',
      name: 'Attorney',
      role: 'attorney',
      lawFirmId: 'firm-1',
    })
    const paralegal = {
      ...step,
      id: 'wi-para',
      title: 'Request medical records',
      assigneeRole: 'paralegal',
      stageOrder: 1,
      stageName: 'Case Opening',
      phaseName: 'Case Opening',
    }
    prismaMock.caseWorkflow.findUnique.mockResolvedValue({ id: 'cw-1', items: [paralegal] })
    db.tasks.push({
      id: 't-para',
      assessmentId: 'a-1',
      sourceTemplateStepId: 'wfitem:wi-para',
      title: paralegal.title,
      status: 'open',
      mergedIntoId: null,
      assignedRole: 'paralegal',
      assignedUserId: 'attorney-1',
      assignedTo: 'Attorney',
      notes: 'From workflow: Case Opening · Case Opening',
      priority: 'medium',
      dueDate: null,
      createdAt: new Date('2026-10-01'),
    })

    await syncWorkflowStepTasks('a-1')
    prismaMock.caseTask.update.mockClear()
    await syncWorkflowStepTasks('a-1')

    expect(db.tasks.find((t) => t.id === 't-para')).toMatchObject({
      assignedUserId: 'attorney-1',
      assignedTo: 'Attorney',
      status: 'open',
    })
    expect(prismaMock.caseTask.update).not.toHaveBeenCalled()
  })
})
