import { describe, expect, it } from 'vitest'
import {
  filterCounts,
  groupByParent,
  isAwaitingReview,
  isPinnedMilestone,
  matchesFilter,
  milestoneLock,
  waitingLabel,
  type WorkspaceTask,
} from './taskWorkspace'

const now = new Date('2026-12-21T15:00:00')
const ctx = { userId: 'me', now }
const medical = { key: 'medical', label: 'Medical records & bills' }
const demand = { key: 'demand', label: 'Demand' }

const task = (over: Partial<WorkspaceTask> & { id: string }): WorkspaceTask => ({ title: over.id, status: 'open', priority: 'medium', ...over })

describe('filters', () => {
  const tasks = [
    task({ id: 'mine', assignedUserId: 'me', dueDate: '2026-12-30' }),
    task({ id: 'theirs', assignedUserId: 'pat' }),
    task({ id: 'nobody', assignedRole: 'paralegal' }),
    task({ id: 'late', assignedUserId: 'pat', dueDate: '2026-12-01' }),
    task({ id: 'client-todo', assignedRole: 'client' }),
    task({ id: 'records-out', assignedUserId: 'me', waitingOn: { who: 'Dr. Lin', what: 'medical records', since: '2026-12-01' } }),
    task({ id: 'done', assignedUserId: 'me', status: 'done', dueDate: '2026-11-01' }),
    task({ id: 'rose', reviewStatus: 'pending', taskType: 'coach' }),
  ]
  const ids = (f: Parameters<typeof matchesFilter>[1]) => tasks.filter((t) => matchesFilter(t, f, ctx)).map((t) => t.id)

  it('All open hides completed tasks and Rose proposals', () => {
    expect(ids('open')).toEqual(['mine', 'theirs', 'nobody', 'late', 'client-todo', 'records-out'])
  })

  it('My tasks is assigned to me personally', () => {
    expect(ids('mine')).toEqual(['mine', 'records-out'])
  })

  it('Unassigned has no person; the client’s own to-dos are not unassigned', () => {
    expect(ids('unassigned')).toEqual(['nobody'])
  })

  it('Overdue is open and past due, by calendar day', () => {
    expect(ids('overdue')).toEqual(['late'])
    expect(matchesFilter(task({ id: 'today', dueDate: '2026-12-21T08:00:00' }), 'overdue', ctx)).toBe(false)
  })

  it('Waiting on others: an outstanding request, or the client’s to do', () => {
    expect(ids('waiting')).toEqual(['client-todo', 'records-out'])
  })

  it('counts each filter', () => {
    expect(filterCounts(tasks, ctx)).toEqual({ open: 6, mine: 2, unassigned: 1, overdue: 1, waiting: 2 })
  })

  it('My tasks matches nothing when signed-in user is unknown', () => {
    expect(matchesFilter(task({ id: 'x', assignedUserId: null }), 'mine', { now })).toBe(false)
  })
})

describe('filtered counts match displayed work', () => {
  const tasks = [
    task({ id: 'mine', assignedUserId: 'me', parent: medical }),
    task({ id: 'theirs', assignedUserId: 'pat', parent: medical }),
    task({ id: 'approve', parent: demand, protectedMilestone: 'demand_approve', assignedUserId: 'atty' }),
    task({ id: 'sol', parent: { key: 'deadlines', label: 'Deadlines' }, protectedMilestone: 'sol', assignedUserId: 'me' }),
  ]

  it('every filter: shown rows = counted rows + pinned milestones, and pinned rows are never counted', () => {
    for (const f of ['open', 'mine', 'unassigned', 'overdue', 'waiting'] as const) {
      const shown = groupByParent(tasks, f, ctx).flatMap((g) => g.open)
      const pinned = shown.filter((t) => isPinnedMilestone(t, f, ctx))
      expect(shown.length - pinned.length).toBe(filterCounts(tasks, ctx)[f])
      expect(pinned.every((t) => t.protectedMilestone)).toBe(true)
    }
  })

  it('a milestone that matches the filter is counted, not pinned', () => {
    expect(isPinnedMilestone(tasks[3], 'mine', ctx)).toBe(false)
    expect(isPinnedMilestone(tasks[2], 'mine', ctx)).toBe(true)
    expect(filterCounts(tasks, ctx).mine).toBe(2)
  })
})

describe('parent work items', () => {
  const tasks = [
    task({ id: 'records', parent: medical, dueDate: '2026-12-28' }),
    task({ id: 'bills', parent: medical, priority: 'high', dueDate: '2026-12-28' }),
    task({ id: 'hipaa', parent: medical, status: 'done', completedAt: '2026-12-10' }),
    task({ id: 'hipaa-2', parent: medical, status: 'done', completedAt: '2026-12-15' }),
    task({ id: 'draft', parent: demand, status: 'done' }),
    task({ id: 'approve', parent: demand, protectedMilestone: 'demand_approve', assignedUserId: 'atty' }),
    task({ id: 'sol', parent: { key: 'deadlines', label: 'Deadlines' }, protectedMilestone: 'sol', dueDate: '2028-03-10' }),
    task({ id: 'misc' }),
    task({ id: 'proposal', parent: medical, reviewStatus: 'pending' }),
  ]

  it('groups by canonical parent in case order, keeping every task row', () => {
    const groups = groupByParent(tasks, 'open', ctx)
    expect(groups.map((g) => g.key)).toEqual(['deadlines', 'medical', 'demand', 'other'])
    const med = groups.find((g) => g.key === 'medical')!
    expect(med.open.map((t) => t.id)).toEqual(['bills', 'records'])
    expect(med.next?.id).toBe('bills')
    expect({ total: med.total, doneCount: med.doneCount }).toEqual({ total: 4, doneCount: 2 })
    // Completed work is kept, most recent first, for the history toggle.
    expect(med.completed.map((t) => t.id)).toEqual(['hipaa-2', 'hipaa'])
    // Rose proposals are in the tray, not the parent.
    expect(med.open.some((t) => t.id === 'proposal')).toBe(false)
  })

  it('under a narrower filter, empty parents drop out but open milestones stay', () => {
    const groups = groupByParent(tasks, 'mine', ctx)
    expect(groups.map((g) => g.key)).toEqual(['deadlines', 'demand'])
    expect(groups[1]!.open.map((t) => t.id)).toEqual(['approve'])
  })

  it('a parent whose work is all done stays listed under All open', () => {
    const groups = groupByParent([task({ id: 'a', parent: medical, status: 'done' })], 'open', ctx)
    expect(groups).toHaveLength(1)
    expect(groups[0]!.open).toHaveLength(0)
    expect(groupByParent([task({ id: 'a', parent: medical, status: 'done' })], 'overdue', ctx)).toHaveLength(0)
  })

  it('milestones lead their parent', () => {
    const groups = groupByParent(
      [task({ id: 'send', parent: demand, dueDate: '2026-12-22' }), task({ id: 'approve', parent: demand, protectedMilestone: 'demand_approve' })],
      'open',
      ctx,
    )
    expect(groups[0]!.open.map((t) => t.id)).toEqual(['approve', 'send'])
    expect(groups[0]!.hasProtected).toBe(true)
  })
})

describe('Rose tray', () => {
  it('holds open tasks awaiting review only', () => {
    expect(isAwaitingReview(task({ id: 'a', reviewStatus: 'pending' }))).toBe(true)
    expect(isAwaitingReview(task({ id: 'b', reviewStatus: 'approved' }))).toBe(false)
    expect(isAwaitingReview(task({ id: 'c', reviewStatus: 'pending', status: 'deleted' }))).toBe(false)
  })
})

describe('protected milestones', () => {
  const approve = task({ id: 'a', protectedMilestone: 'demand_approve' })
  const sol = task({ id: 's', protectedMilestone: 'sol' })

  it('demand approval never completes from the checkbox, for anyone', () => {
    expect(milestoneLock(approve, true)).toMatchObject({ checkbox: true, structural: false })
    expect(milestoneLock(approve, false)).toMatchObject({ checkbox: true, structural: true })
  })

  it('the SOL deadline is locked for staff and open to attorneys', () => {
    expect(milestoneLock(sol, false)).toMatchObject({ checkbox: true, structural: true })
    // Ticking it is not a filing or a resolution; the SOL panel is.
    expect(milestoneLock(sol, true)).toMatchObject({ checkbox: true, structural: false })
    expect(milestoneLock(sol, true)?.reason).toMatch(/SOL panel/)
  })

  it('ordinary work has no lock', () => {
    expect(milestoneLock(task({ id: 'x' }), false)).toBeNull()
  })
})

it('labels how long the firm has been waiting', () => {
  expect(waitingLabel({ who: 'client', what: 'police report', since: '2026-12-14T15:00:00' }, now)).toBe(
    'Waiting on client for police report · 7d',
  )
})
