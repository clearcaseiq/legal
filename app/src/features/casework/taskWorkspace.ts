/**
 * The case Tasks tab as parent work items: filters, grouping, Rose's tray and
 * protected-milestone locks. Pure functions over the rows GET /tasks returns;
 * each row keeps its own id, assignee, dates, priority and history, and the
 * parent is only a heading.
 */

export type WorkspaceTask = {
  id: string
  title: string
  status?: string | null
  reviewStatus?: string | null
  priority?: string | null
  dueDate?: string | null
  completedAt?: string | null
  taskType?: string | null
  assignedUserId?: string | null
  assignedRole?: string | null
  /** Canonical parent (Retainer, Medical records & bills, Demand, …), from the work key. */
  parent?: { key: string; label: string } | null
  /** 'demand_approve' | 'sol' when the task is an attorney milestone. */
  protectedMilestone?: string | null
  /** Set while the firm waits on someone outside it for this work. */
  waitingOn?: { who: string; what: string; since: string } | null
}

export type TaskFilter = 'open' | 'mine' | 'unassigned' | 'overdue' | 'waiting'

export const TASK_FILTERS: Array<{ id: TaskFilter; label: string }> = [
  { id: 'open', label: 'All open' },
  { id: 'mine', label: 'My tasks' },
  { id: 'unassigned', label: 'Unassigned' },
  { id: 'overdue', label: 'Overdue' },
  { id: 'waiting', label: 'Waiting on others' },
]

/** Same order as TASK_PARENTS on the server: the life of a case. */
const PARENT_ORDER = [
  'deadlines',
  'retainer',
  'defendant_claim',
  'client_coverage',
  'medical',
  'treatment',
  'liability',
  'damages',
  'liens',
  'demand',
  'client_questions',
]
export const OTHER_PARENT = { key: 'other', label: 'Other tasks' }

const CLOSED = new Set(['done', 'completed', 'skipped', 'cancelled', 'deleted'])
const CLIENT_ROLES = new Set(['client', 'plaintiff'])
const PRIORITY_RANK: Record<string, number> = { urgent: 0, high: 1, medium: 2, low: 3 }

export const isClosedTask = (t: WorkspaceTask) => CLOSED.has(String(t.status || '').toLowerCase())

/** Rose's suggestions wait in the tray until someone accepts or dismisses each one. */
export const isAwaitingReview = (t: WorkspaceTask) => String(t.reviewStatus || '').toLowerCase() === 'pending' && !isClosedTask(t)

function dayStart(value: string | null | undefined): number {
  const t = value ? Date.parse(value) : NaN
  if (Number.isNaN(t)) return Infinity
  const d = new Date(t)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

export function isOverdue(t: WorkspaceTask, now = new Date()): boolean {
  const today = new Date(now)
  today.setHours(0, 0, 0, 0)
  return !isClosedTask(t) && dayStart(t.dueDate) < today.getTime()
}

/** Waiting on the client, a carrier, a provider: a request is out, or the task is the client's to do. */
export function isWaitingOnOthers(t: WorkspaceTask): boolean {
  return Boolean(t.waitingOn) || CLIENT_ROLES.has(String(t.assignedRole || '').toLowerCase())
}

export function matchesFilter(t: WorkspaceTask, filter: TaskFilter, ctx: { userId?: string | null; now?: Date }): boolean {
  if (isClosedTask(t) || isAwaitingReview(t)) return false
  switch (filter) {
    case 'open':
      return true
    case 'mine':
      return Boolean(ctx.userId) && t.assignedUserId === ctx.userId
    case 'unassigned':
      return !t.assignedUserId && !CLIENT_ROLES.has(String(t.assignedRole || '').toLowerCase())
    case 'overdue':
      return isOverdue(t, ctx.now)
    case 'waiting':
      return isWaitingOnOthers(t)
  }
}

/**
 * An open attorney milestone shown although it does not match the filter. It
 * is listed so it is never out of sight, but it is not counted in the filter.
 */
export function isPinnedMilestone(t: WorkspaceTask, filter: TaskFilter, ctx: { userId?: string | null; now?: Date }): boolean {
  return Boolean(t.protectedMilestone) && !isClosedTask(t) && !isAwaitingReview(t) && !matchesFilter(t, filter, ctx)
}

export function filterCounts(tasks: WorkspaceTask[], ctx: { userId?: string | null; now?: Date }): Record<TaskFilter, number> {
  const counts = { open: 0, mine: 0, unassigned: 0, overdue: 0, waiting: 0 } as Record<TaskFilter, number>
  for (const t of tasks) for (const f of TASK_FILTERS) if (matchesFilter(t, f.id, ctx)) counts[f.id] += 1
  return counts
}

/** Milestones first, then overdue and soonest, then priority, then title. */
export function workOrder(a: WorkspaceTask, b: WorkspaceTask): number {
  return (
    Number(Boolean(b.protectedMilestone)) - Number(Boolean(a.protectedMilestone)) ||
    dayStart(a.dueDate) - dayStart(b.dueDate) ||
    (PRIORITY_RANK[String(a.priority || 'medium').toLowerCase()] ?? 2) - (PRIORITY_RANK[String(b.priority || 'medium').toLowerCase()] ?? 2) ||
    String(a.title || '').localeCompare(String(b.title || ''))
  )
}

export type ParentGroup<T extends WorkspaceTask> = {
  key: string
  label: string
  /** Open tasks that pass the filter, in work order. */
  open: T[]
  /** Completed tasks in this parent, most recent first; shown only on request. */
  completed: T[]
  /** Every non-proposal task in the parent, for "X of Y done". */
  total: number
  doneCount: number
  next: T | null
  hasProtected: boolean
}

/**
 * Parent work items for the current filter. A parent shows when it has open
 * work matching the filter; with the default filter a parent whose work is all
 * done still shows, collapsed to its count, so finished work stays findable.
 * An open protected milestone shows under every filter.
 */
export function groupByParent<T extends WorkspaceTask>(
  tasks: T[],
  filter: TaskFilter,
  ctx: { userId?: string | null; now?: Date },
): ParentGroup<T>[] {
  const groups = new Map<string, ParentGroup<T>>()
  for (const t of tasks) {
    if (isAwaitingReview(t)) continue
    const parent = t.parent || OTHER_PARENT
    let g = groups.get(parent.key)
    if (!g) {
      g = { key: parent.key, label: parent.label, open: [], completed: [], total: 0, doneCount: 0, next: null, hasProtected: false }
      groups.set(parent.key, g)
    }
    g.total += 1
    if (isClosedTask(t)) {
      g.doneCount += 1
      g.completed.push(t)
      continue
    }
    if (t.protectedMilestone) g.hasProtected = true
    if (matchesFilter(t, filter, ctx) || t.protectedMilestone) g.open.push(t)
  }
  const rank = (key: string) => {
    const i = PARENT_ORDER.indexOf(key)
    return i === -1 ? PARENT_ORDER.length : i
  }
  const completedAt = (t: T) => Date.parse(t.completedAt || '') || 0
  return [...groups.values()]
    .map((g) => {
      g.open.sort(workOrder)
      g.completed.sort((a, b) => completedAt(b) - completedAt(a))
      g.next = g.open[0] ?? null
      return g
    })
    .filter((g) => g.open.length > 0 || (filter === 'open' && g.total > 0))
    .sort((a, b) => rank(a.key) - rank(b.key) || a.label.localeCompare(b.label))
}

export type MilestoneLock = {
  /** The completion checkbox is not the way to finish this task, for this user. */
  checkbox: boolean
  /** Staff may not delete it or merge it away. */
  structural: boolean
  reason: string
}

/**
 * Mirrors the API's protected-milestone rules so the UI never offers what the
 * server refuses. Demand approval completes only when an attorney finalizes the
 * letter through the approval gate; the limitations deadline only by an attorney.
 */
export function milestoneLock(t: WorkspaceTask, isAttorney: boolean): MilestoneLock | null {
  if (t.protectedMilestone === 'demand_approve') {
    return {
      checkbox: true,
      structural: !isAttorney,
      reason: isAttorney
        ? 'Completes when you finalize the demand: the quality audit passes and the approval gate is signed. An imported or pre-gate letter is attested from the Demand approval panel.'
        : 'Attorney approval. Completes when an attorney finalizes the demand through the approval gate.',
    }
  }
  if (t.protectedMilestone === 'sol') {
    return isAttorney
      ? {
          checkbox: true,
          structural: false,
          reason: 'Limitations deadline. Retire it from the SOL panel by recording that suit was filed or the claim resolved; that closes this task.',
        }
      : { checkbox: true, structural: true, reason: 'Limitations deadline. Only an attorney can verify, correct or retire it.' }
  }
  return null
}

export function waitingLabel(w: NonNullable<WorkspaceTask['waitingOn']>, now = new Date()): string {
  const days = Math.max(0, Math.floor((now.getTime() - Date.parse(w.since)) / 86_400_000))
  return `Waiting on ${w.who} for ${w.what}${days ? ` · ${days}d` : ''}`
}
