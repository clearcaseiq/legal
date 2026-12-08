import { describe, expect, it } from 'vitest'
import { groupTasksByWorkflow, taskDueChip } from './caseTasks'

const t = (partial: Record<string, unknown>) => ({
  id: String(partial.id || 'x'),
  title: String(partial.title || 'Task'),
  status: String(partial.status || 'open'),
  priority: String(partial.priority || 'medium'),
  taskType: String(partial.taskType || 'general'),
  dueDate: (partial.dueDate as string | null | undefined) ?? null,
  workflowPhase: (partial.workflowPhase as string | null | undefined) ?? null,
  workflowPhaseOrder: (partial.workflowPhaseOrder as number | null | undefined) ?? null,
  workflowStage: (partial.workflowStage as string | null | undefined) ?? null,
  workflowStageOrder: (partial.workflowStageOrder as number | null | undefined) ?? null,
  workflowStepOrder: (partial.workflowStepOrder as number | null | undefined) ?? null,
})

describe('groupTasksByWorkflow', () => {
  it('nests stages under phases like the web Queue', () => {
    const groups = groupTasksByWorkflow([
      t({ id: '1', title: 'Confirm retainer', workflowPhase: 'Intake & Setup', workflowPhaseOrder: 1, workflowStage: 'Case Opening', workflowStageOrder: 1, workflowStepOrder: 2 }),
      t({ id: '2', title: 'Request police report', workflowPhase: 'Intake & Setup', workflowPhaseOrder: 1, workflowStage: 'Records & Claims', workflowStageOrder: 2 }),
      t({ id: '3', title: 'Open matter', status: 'done', workflowPhase: 'Intake & Setup', workflowPhaseOrder: 1, workflowStage: 'Case Opening', workflowStageOrder: 1, workflowStepOrder: 1 }),
      t({ id: '4', title: 'Draft demand', workflowPhase: 'Demand', workflowPhaseOrder: 2, workflowStage: 'Demand Prep', workflowStageOrder: 1 }),
    ])

    expect(groups.map((g) => g.phase)).toEqual(['Intake & Setup', 'Demand'])
    expect(groups[0].stages.map((s) => s.stage)).toEqual(['Case Opening', 'Records & Claims'])
    expect(groups[0].openCount).toBe(2)
    expect(groups[0].doneCount).toBe(1)
    expect(groups[0].total).toBe(3)
    // Done sorts after open within a stage; workflow step order among open/done peers.
    expect(groups[0].stages[0].items.map((i) => i.id)).toEqual(['1', '3'])
  })

  it('files unlinked tasks under Other Tasks', () => {
    const groups = groupTasksByWorkflow([t({ id: '1', title: 'Ad hoc' })])
    expect(groups).toHaveLength(1)
    expect(groups[0].phase).toBe('Other Tasks')
    expect(groups[0].stages[0].stage).toBe('Other Tasks')
  })

  it('skips time entries', () => {
    expect(groupTasksByWorkflow([t({ taskType: 'time_entry' })])).toEqual([])
  })
})

describe('taskDueChip', () => {
  const now = new Date(2026, 11, 7)
  it('labels overdue and upcoming', () => {
    expect(taskDueChip(new Date(2026, 10, 28).toISOString(), now)?.label).toBe('9d overdue')
    expect(taskDueChip(new Date(2026, 11, 7).toISOString(), now)?.label).toBe('Due today')
    expect(taskDueChip(new Date(2026, 11, 10).toISOString(), now)?.label).toBe('Due in 3d')
    expect(taskDueChip(new Date(2026, 11, 20).toISOString(), now)).toBeNull()
  })
})
