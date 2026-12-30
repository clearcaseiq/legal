/**
 * Keep one task per objective when Rose, the Day-1 checklist and workflow
 * templates overlap.
 *
 * Creation paths already check objective identity before inserting, but rows
 * created before that check (or by two engines racing) can still duplicate.
 * This folds the duplicate into the task that already owns the objective, the
 * same way a manual merge does: the duplicate is closed and tagged with
 * `mergedIntoId` (so the AI loops never recreate it), its reasoning is added to
 * the survivor, and its workflow-step link and Day-1 milestone move across so
 * Workflow and the stage gate follow the survivor. The survivor's assignment,
 * due date, dependencies and history are untouched.
 */
import { prisma } from './prisma'
import { logger } from './logger'
import { AI_AUTHOR_NAME } from './ai-author'
import { isSameUnitOfWork } from './task-identity'
import { computeWorkIdentity } from './task-work-slot'

export const ROSE_FINDING_PREFIX = 'Rose finding:'
const WORKFLOW_KEY_PREFIX = 'wfitem:'

export type DedupeRow = {
  id: string
  title: string
  checkpointType: string | null
  notes: string | null
  status: string
  taskType: string | null
  reviewStatus: string | null
  createdByName: string | null
  createdById: string | null
  assignedUserId: string | null
  sourceTemplateStepId: string | null
  milestoneType: string | null
  createdAt: Date
}

export function isRoseTask(t: Pick<DedupeRow, 'taskType' | 'reviewStatus' | 'createdByName'>): boolean {
  return t.taskType === 'coach' || t.reviewStatus === 'pending' || t.createdByName === AI_AUTHOR_NAME
}

function workflowLink(t: Pick<DedupeRow, 'sourceTemplateStepId'>): string | null {
  const key = t.sourceTemplateStepId || ''
  return key.startsWith(WORKFLOW_KEY_PREFIX) ? key : null
}

/** The finding a Rose task carries, without the engine's prefixes. */
function findingFrom(notes: string | null): string {
  return String(notes || '')
    .split('\n')[0]
    .replace(/^(Case Coach:|Rose finding:)\s*/i, '')
    .trim()
}

/**
 * Whether `dupe` may be folded into `keeper`. Rose suggestions fold into any
 * standard task or an older suggestion. Standard tasks fold only when the
 * system created them, into an older task, and never across two different
 * people or two different workflow steps.
 */
function canFold(dupe: DedupeRow, keeper: DedupeRow): boolean {
  const older = keeper.createdAt.getTime() < dupe.createdAt.getTime()
  const dupeLink = workflowLink(dupe)
  const keeperLink = workflowLink(keeper)
  if (dupeLink && keeperLink && dupeLink !== keeperLink) return false
  if (isRoseTask(dupe)) return !isRoseTask(keeper) || older
  if (isRoseTask(keeper) || !older || dupe.createdById) return false
  if (dupe.assignedUserId && keeper.assignedUserId && dupe.assignedUserId !== keeper.assignedUserId) return false
  return true
}

/**
 * Pairs of (duplicate → surviving task). Pure, for tests. `busy` holds tasks
 * with logged time or comments, which are left for a person to merge.
 */
export function planDuplicateFolds(
  rows: DedupeRow[],
  busy: Set<string> = new Set(),
): Array<{ dupe: DedupeRow; keeper: DedupeRow }> {
  const live = rows.filter((r) => r.status !== 'deleted')
  const absorbed = new Set<string>()
  const folds: Array<{ dupe: DedupeRow; keeper: DedupeRow }> = []
  // An approved Rose task is a person's now; leave it for a manual merge.
  const dupes = live
    .filter(
      (r) =>
        r.status !== 'done' &&
        r.taskType !== 'question' &&
        !busy.has(r.id) &&
        !(isRoseTask(r) && r.reviewStatus === 'approved'),
    )
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
  for (const dupe of dupes) {
    if (absorbed.has(dupe.id)) continue
    const keeper = live
      .filter((k) => k.id !== dupe.id && !absorbed.has(k.id))
      .sort(
        (a, b) =>
          Number(isRoseTask(a)) - Number(isRoseTask(b)) ||
          Number(a.status === 'done') - Number(b.status === 'done') ||
          a.createdAt.getTime() - b.createdAt.getTime(),
      )
      .find((k) => isSameUnitOfWork(dupe, k) && canFold(dupe, k))
    if (!keeper) continue
    absorbed.add(dupe.id)
    folds.push({ dupe, keeper })
  }
  return folds
}

/** Add a Rose finding to an open task once; re-runs and completed tasks write nothing. */
export async function enrichTaskWithFinding(
  task: { id?: string; status?: string; notes?: string | null },
  why: string | undefined,
  tx?: Pick<typeof prisma, 'caseTask'>,
): Promise<void> {
  const finding = String(why || '').trim()
  if (!task.id || !finding || task.status === 'done') return
  if ((task.notes || '').includes(ROSE_FINDING_PREFIX) || (task.notes || '').includes(finding)) return
  const notes = task.notes ? `${task.notes}\n${ROSE_FINDING_PREFIX} ${finding}` : `${ROSE_FINDING_PREFIX} ${finding}`
  await (tx ?? prisma).caseTask
    .updateMany({ where: { id: task.id, status: { not: 'done' } }, data: { notes } })
    .catch((e: any) => {
      if (tx) throw e
      logger.warn('Task enrich failed', { taskId: task.id, error: e?.message })
    })
  task.notes = notes
}

type DedupeDb = Pick<typeof prisma, 'caseTask' | 'timeEntry' | 'caseCommentThread' | 'auditLog'>

function dedupeFallback<T>(tx: DedupeDb | undefined, value: T, error: unknown): T {
  if (tx) throw error
  return value
}

async function tasksWithActivity(ids: string[], tx?: DedupeDb): Promise<Set<string>> {
  if (!ids.length) return new Set()
  const db = tx ?? prisma
  const [entries, threads] = await Promise.all([
    db.timeEntry
      .findMany({ where: { caseTaskId: { in: ids } }, select: { caseTaskId: true } })
      .catch((error: unknown) => dedupeFallback(tx, [], error)),
    db.caseCommentThread
      .findMany({ where: { caseTaskId: { in: ids } } as any, select: { caseTaskId: true } as any })
      .catch((error: unknown) => dedupeFallback(tx, [], error)),
  ])
  return new Set(
    [...entries, ...(threads as Array<{ caseTaskId: string | null }>)]
      .map((r) => r.caseTaskId)
      .filter((id): id is string => Boolean(id)),
  )
}

export async function consolidateDuplicateTasks(assessmentId: string, tx?: DedupeDb): Promise<number> {
  const db = tx ?? prisma
  const rows = await db.caseTask
    .findMany({
      where: { assessmentId, mergedIntoId: null },
      select: {
        id: true,
        title: true,
        checkpointType: true,
        notes: true,
        status: true,
        taskType: true,
        reviewStatus: true,
        createdByName: true,
        createdById: true,
        assignedUserId: true,
        sourceTemplateStepId: true,
        workRef: true,
        milestoneType: true,
        createdAt: true,
      },
    })
    .catch((error: unknown) => dedupeFallback(tx, [], error))
  if (planDuplicateFolds(rows).length === 0) return 0
  const busy = await tasksWithActivity(rows.filter((r) => r.status !== 'done').map((r) => r.id), tx)
  const folds = planDuplicateFolds(rows, busy)
  let merged = 0
  for (const { dupe, keeper } of folds) {
    const closed = await db.caseTask
      .updateMany({
        where: { id: dupe.id, mergedIntoId: null, status: { not: 'done' } },
        data: {
          status: 'done',
          completedAt: new Date(),
          mergedIntoId: keeper.id,
          reviewStatus: null,
          assignedUserId: null,
          assignedTo: null,
          ...(tx ? { openWorkSlot: null } : {}),
        },
      })
      .catch((error: unknown) => dedupeFallback(tx, { count: 0 }, error))
    if (!closed.count) continue
    merged += 1

    const carry: Record<string, string> = {}
    const dupeLink = workflowLink(dupe)
    if (dupeLink && !workflowLink(keeper)) carry.sourceTemplateStepId = dupeLink
    if (dupe.milestoneType && !keeper.milestoneType) carry.milestoneType = dupe.milestoneType
    if (Object.keys(carry).length) {
      const current = rows.find((row) => row.id === keeper.id)
      const identity = tx && carry.sourceTemplateStepId
        ? computeWorkIdentity({ ...keeper, sourceTemplateStepId: carry.sourceTemplateStepId, workRef: current?.workRef })
        : null
      await db.caseTask
        .update({
          where: { id: keeper.id },
          data: { ...carry, ...(identity ? { workKey: identity.workKey, workRef: identity.workRef, openWorkSlot: identity.slot } : {}) },
        })
        .catch((e: any) => {
          if (tx) throw e
          logger.warn('Duplicate fold: carry-over failed', { keeperId: keeper.id, error: e?.message })
        })
      Object.assign(keeper, carry)
    }
    if (isRoseTask(dupe)) await enrichTaskWithFinding(keeper, findingFrom(dupe.notes), tx)

    await db.auditLog
      .create({
        data: {
          action: 'task_merged_away',
          entityType: 'case_task',
          entityId: dupe.id,
          metadata: JSON.stringify({
            into: keeper.id,
            intoTitle: keeper.title,
            title: dupe.title,
            source: 'objective_dedupe',
          }),
        },
      })
      .catch((error: unknown) => dedupeFallback(tx, undefined, error))
  }
  if (merged && !tx) logger.info('Folded duplicate tasks into existing objectives', { assessmentId, merged })
  return merged
}
