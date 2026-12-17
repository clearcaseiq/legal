import type { CaseTaskRow, TaskStageUnlock, TaskSubtask, TaskSummaryItem } from './api'

/** Statuses the tasks list treats as closed; mirrors the server's summary query. */
const CLOSED_STATUSES = new Set(['completed', 'done'])

export function isTaskDone(status?: string | null): boolean {
  return CLOSED_STATUSES.has(String(status || '').toLowerCase())
}

export function subtaskProgress(subtasks?: TaskSubtask[] | null) {
  const list = subtasks ?? []
  const done = list.filter((s) => s.done).length
  return { done, total: list.length, remaining: list.length - done }
}

/**
 * Flip one checklist item. Returns a new array so the caller can send the whole
 * list back — the server replaces `subtasks` wholesale rather than patching a
 * single entry.
 */
export function toggleSubtaskDone(subtasks: TaskSubtask[] | undefined, subtaskId: string): TaskSubtask[] {
  return (subtasks ?? []).map((s) => (s.id === subtaskId ? { ...s, done: !s.done } : s))
}

/**
 * Message for the case where ticking off a task opened the next workflow stage
 * and wrote new tasks. Without this the list silently grows and looks like a bug.
 */
export function describeStageUnlock(unlock?: TaskStageUnlock | null): string | null {
  if (!unlock || unlock.newTasks <= 0) return null
  return unlock.newTasks === 1
    ? 'That finished the stage. 1 new task was added.'
    : `That finished the stage. ${unlock.newTasks} new tasks were added.`
}

/**
 * Task types only the autonomous AI loop writes. Everything a person creates —
 * including the one-click "act on this suggestion" buttons on web — is written
 * as 'general', so these two are a reliable "Rose raised this herself" signal.
 */
export function isAiTask(taskType?: string | null): boolean {
  return taskType === 'coach' || taskType === 'question'
}

/**
 * Time entries are logged against a case as tasks but are not work items, so
 * they stay out of the tasks list exactly as the summary endpoint excludes them.
 */
export function isOpenCaseTask(task: Pick<CaseTaskRow, 'status' | 'taskType'>): boolean {
  if (String(task.taskType || '') === 'time_entry') return false
  return !isTaskDone(task.status)
}

export type TaskBuckets = {
  overdue: TaskSummaryItem[]
  today: TaskSummaryItem[]
  upcoming: TaskSummaryItem[]
  noDueDate: TaskSummaryItem[]
}

/**
 * Split one case's tasks into the same buckets the cross-case summary endpoint
 * returns, so a case-scoped list reads identically to the global one. Day
 * boundaries follow the local calendar day, matching how the server buckets.
 */
export function bucketCaseTasks(
  rows: CaseTaskRow[],
  leadId: string,
  now: Date = new Date()
): TaskBuckets {
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const todayEnd = todayStart + 24 * 60 * 60 * 1000

  const buckets: TaskBuckets = { overdue: [], today: [], upcoming: [], noDueDate: [] }

  for (const row of rows) {
    if (!isOpenCaseTask(row)) continue

    const item: TaskSummaryItem = {
      id: row.id,
      title: row.title,
      dueDate: row.dueDate ?? null,
      status: row.status,
      priority: row.priority,
      taskType: row.taskType,
      assessmentId: row.assessmentId,
      leadId,
      subtasks: row.subtasks,
    }

    const due = row.dueDate ? new Date(row.dueDate).getTime() : NaN
    if (!Number.isFinite(due)) {
      buckets.noDueDate.push(item)
    } else if (due < todayStart) {
      buckets.overdue.push(item)
    } else if (due < todayEnd) {
      buckets.today.push(item)
    } else {
      buckets.upcoming.push(item)
    }
  }

  return buckets
}

export const OTHER_TASKS_SECTION = 'Other Tasks'

export type WorkflowStageGroup<T> = { stage: string; stageOrder: number; items: T[] }
export type WorkflowPhaseGroup<T> = {
  phase: string
  phaseOrder: number
  stages: WorkflowStageGroup<T>[]
  openCount: number
  doneCount: number
  total: number
}

type WorkflowTask = {
  status?: string | null
  taskType?: string | null
  dueDate?: string | null
  priority?: string | null
  title?: string | null
  workflowPhase?: string | null
  workflowPhaseOrder?: number | null
  workflowStage?: string | null
  workflowStageOrder?: number | null
  workflowStepOrder?: number | null
}

/**
 * Same nested Phase → Stage layout as the web Tasks Queue "By workflow" view.
 * Done tasks stay in their stage (strikethrough on the row); open sorts first.
 */
export function groupTasksByWorkflow<T extends WorkflowTask>(tasks: T[]): WorkflowPhaseGroup<T>[] {
  const phaseMap = new Map<string, WorkflowPhaseGroup<T>>()
  for (const t of tasks) {
    if (String(t.taskType || '') === 'time_entry') continue
    const phase = (t.workflowPhase || '').trim() || OTHER_TASKS_SECTION
    const phaseOrder = typeof t.workflowPhaseOrder === 'number' ? t.workflowPhaseOrder : 999
    const stage = (t.workflowStage || '').trim() || (phase === OTHER_TASKS_SECTION ? OTHER_TASKS_SECTION : 'Tasks')
    const stageOrder = typeof t.workflowStageOrder === 'number' ? t.workflowStageOrder : 999
    const phaseKey = `${phaseOrder}:${phase}`
    if (!phaseMap.has(phaseKey)) {
      phaseMap.set(phaseKey, { phase, phaseOrder, stages: [], openCount: 0, doneCount: 0, total: 0 })
    }
    const pg = phaseMap.get(phaseKey)!
    let sg = pg.stages.find((s) => s.stage === stage)
    if (!sg) {
      sg = { stage, stageOrder, items: [] }
      pg.stages.push(sg)
    }
    sg.items.push(t)
    pg.total += 1
    if (isTaskDone(t.status)) pg.doneCount += 1
    else pg.openCount += 1
  }

  const priorityRank: Record<string, number> = { urgent: 0, high: 1, medium: 2, low: 3 }
  const dueMs = (t: WorkflowTask) => (t.dueDate ? new Date(t.dueDate).getTime() : Number.POSITIVE_INFINITY)
  const stepOrder = (t: WorkflowTask) => (typeof t.workflowStepOrder === 'number' ? t.workflowStepOrder : Number.MAX_SAFE_INTEGER)

  const phases = [...phaseMap.values()].sort((a, b) => a.phaseOrder - b.phaseOrder || a.phase.localeCompare(b.phase))
  for (const p of phases) {
    p.stages.sort((a, b) => a.stageOrder - b.stageOrder || a.stage.localeCompare(b.stage))
    for (const s of p.stages) {
      s.items = [...s.items].sort(
        (a, b) =>
          Number(isTaskDone(a.status)) - Number(isTaskDone(b.status)) ||
          stepOrder(a) - stepOrder(b) ||
          dueMs(a) - dueMs(b) ||
          (priorityRank[String(a.priority || '').toLowerCase()] ?? 9) - (priorityRank[String(b.priority || '').toLowerCase()] ?? 9) ||
          String(a.title || '').localeCompare(String(b.title || '')),
      )
    }
  }
  return phases
}

/** Due chip copy matching the web Queue (Overdue Nd / Due today / Due in Nd). */
export function taskDueChip(dueDate?: string | null, now: Date = new Date()): { label: string; tone: 'danger' | 'warning' | 'neutral' } | null {
  if (!dueDate) return null
  const due = new Date(dueDate)
  if (Number.isNaN(due.getTime())) return null
  const start = new Date(now)
  start.setHours(0, 0, 0, 0)
  const target = new Date(due)
  target.setHours(0, 0, 0, 0)
  const diff = Math.round((target.getTime() - start.getTime()) / 86_400_000)
  if (diff < 0) return { label: `${Math.abs(diff)}d overdue`, tone: 'danger' }
  if (diff === 0) return { label: 'Due today', tone: 'warning' }
  if (diff === 1) return { label: 'Due tomorrow', tone: 'warning' }
  if (diff <= 7) return { label: `Due in ${diff}d`, tone: 'neutral' }
  return null
}

export type TaskListEntry =
  | { kind: 'task'; task: CaseTaskRow }
  | { kind: 'group'; key: string; label: string; members: CaseTaskRow[]; doneCount: number; total: number }

/**
 * One task section laid out like the web queue: tasks sharing a parent workflow
 * (two or more) nest under it, and completed tasks are hidden unless `showDone`.
 */
export function layoutTaskSection(
  items: CaseTaskRow[],
  showDone: boolean,
): { entries: TaskListEntry[]; doneCount: number } {
  const doneCount = items.filter((t) => isTaskDone(t.status)).length
  const visible = showDone ? items : items.filter((t) => !isTaskDone(t.status))
  const groupAll = new Map<string, CaseTaskRow[]>()
  for (const t of items) {
    const key = t.objectiveGroup?.key
    if (key) groupAll.set(key, [...(groupAll.get(key) ?? []), t])
  }
  const entries: TaskListEntry[] = []
  const placed = new Set<string>()
  for (const t of visible) {
    const g = t.objectiveGroup
    const all = g ? groupAll.get(g.key) ?? [] : []
    if (!g || all.length < 2) {
      entries.push({ kind: 'task', task: t })
      continue
    }
    if (placed.has(g.key)) continue
    placed.add(g.key)
    entries.push({
      kind: 'group',
      key: g.key,
      label: g.label,
      members: visible.filter((m) => m.objectiveGroup?.key === g.key),
      doneCount: all.filter((m) => isTaskDone(m.status)).length,
      total: all.length,
    })
  }
  return { entries, doneCount }
}
