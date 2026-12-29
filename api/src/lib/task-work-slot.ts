/**
 * One open task per unit of automated work, enforced by the database.
 *
 * Every engine (workflow materialization, Rose, readiness, insurance follow-ups)
 * checks for an existing task before inserting, but those checks are
 * read-then-write and the engines run concurrently (per upload, on case open,
 * on the sweep), so two runs can both see nothing and both insert. Each open,
 * automatically created task therefore claims a slot in `openWorkSlot`, which is
 * unique per case: the same source step (`src:wfitem:…`), or for once-per-case
 * work the canonical objective (`key:demand_draft`). Closing or merging a task
 * releases its slot; reopening reclaims it when free.
 *
 * Hand-made tasks never take a slot: a person adding a second task is a choice.
 * Writes inside interactive transactions don't claim one either, because a
 * unique violation aborts the whole transaction; the sweep claims those later.
 *
 * The middleware never makes a write fail. A losing create returns the task
 * that holds the slot; a losing update or reopen proceeds without a slot.
 */
import type { Prisma, PrismaClient } from '@prisma/client'
import { isSingleInstanceWork, resolveTaskWorkKey } from './task-identity'

const CLOSED_STATUSES = new Set(['done', 'completed', 'deleted', 'cancelled', 'skipped'])

/** Fields that decide a task's work identity or whether it is open. */
const SLOT_FIELDS = ['status', 'mergedIntoId', 'title', 'checkpointType', 'notes', 'sourceTemplateStepId', 'createdById', 'workRef']

export type SlotSource = {
  status?: string | null
  mergedIntoId?: string | null
  createdById?: string | null
  sourceTemplateStepId?: string | null
  title?: string | null
  checkpointType?: string | null
  notes?: string | null
  workRef?: string | null
}

export function workRefFromSource(sourceTemplateStepId: string | null | undefined): string | null {
  const m = /^insurance-followup:([^:]+)/.exec(String(sourceTemplateStepId || ''))
  return m ? m[1]! : null
}

/**
 * A reference that makes the same objective separate work: an insurance policy
 * (two carriers, two limits requests). A demand reference only records which
 * version an approval covered; it does not make a second approval task.
 */
function slotScope(workRef: string | null): string | null {
  return workRef && !workRef.startsWith('demand:') ? workRef : null
}

/**
 * The slot an open automated task holds. Once-per-case work has one canonical
 * slot whichever engine raised it: a workflow step, Rose and the readiness
 * checklist asking for "Send retainer" are the same task. Other sources keep
 * their own slot, because their source names distinct work (one follow-up per
 * insurance letter, one question group, one grounding proposal), and work that
 * legitimately repeats (records per provider, recurring check-ins) is not
 * single-instance, so it is never folded by objective alone.
 */
export function computeWorkIdentity(row: SlotSource): { workKey: string | null; workRef: string | null; slot: string | null } {
  const workKey = resolveTaskWorkKey(row)
  const workRef = row.workRef ?? workRefFromSource(row.sourceTemplateStepId)
  const open = !CLOSED_STATUSES.has(String(row.status || 'open')) && !row.mergedIntoId
  let slot: string | null = null
  if (open && !row.createdById) {
    const source = row.sourceTemplateStepId || null
    const scope = slotScope(workRef)
    if (isSingleInstanceWork(workKey) && (!source || source.startsWith('wfitem:'))) {
      slot = `key:${workKey}${scope ? `:${scope}` : ''}`
    } else if (source) {
      slot = `src:${source}`
    }
  }
  return { workKey, workRef, slot }
}

export function isSlotConflict(error: any): boolean {
  if (error?.code !== 'P2002') return false
  const target = error?.meta?.target
  return Array.isArray(target) ? target.includes('openWorkSlot') : String(target || '').includes('openWorkSlot')
}

/** Plain value of an update field (`x` or `{ set: x }`); undefined for relative operations. */
function scalar(value: unknown): unknown {
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return 'set' in (value as any) ? (value as any).set : undefined
  }
  return value
}

function touchesSlot(data: Record<string, unknown>): boolean {
  return SLOT_FIELDS.some((k) => k in data)
}

function closes(data: Record<string, unknown>): boolean {
  const status = scalar(data.status)
  return (typeof status === 'string' && CLOSED_STATUSES.has(status)) || Boolean(scalar(data.mergedIntoId))
}

const ROW_SELECT = {
  id: true,
  assessmentId: true,
  status: true,
  mergedIntoId: true,
  createdById: true,
  sourceTemplateStepId: true,
  title: true,
  checkpointType: true,
  notes: true,
  workRef: true,
  openWorkSlot: true,
} as const

type SlotClient = Pick<PrismaClient, 'caseTask'> & { auditLog?: { create: (args: any) => Promise<unknown> } }

/** Give an open automated task its slot if it is free. Returns true when claimed. */
export async function claimOpenWorkSlot(client: SlotClient, id: string): Promise<boolean> {
  const row: any = await (client.caseTask as any).findUnique({ where: { id }, select: ROW_SELECT }).catch(() => null)
  if (!row) return false
  const { workKey, workRef, slot } = computeWorkIdentity(row)
  if (!slot || row.openWorkSlot === slot) return false
  try {
    await (client.caseTask as any).update({ where: { id }, data: { openWorkSlot: slot, workKey, workRef } })
    return true
  } catch (error) {
    if (isSlotConflict(error)) return false
    throw error
  }
}

/**
 * Claim slots for a case's open automated tasks that have none, oldest first,
 * so tasks created before the guard existed (or inside transactions) are covered.
 */
export async function claimOpenWorkSlotsForCase(client: SlotClient, assessmentId: string): Promise<number> {
  const rows: Array<{ id: string }> = await (client.caseTask as any)
    .findMany({
      where: {
        assessmentId,
        mergedIntoId: null,
        createdById: null,
        openWorkSlot: null,
        status: { notIn: [...CLOSED_STATUSES] },
      },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    })
    .catch(() => [])
  let claimed = 0
  for (const row of rows) if (await claimOpenWorkSlot(client, row.id)) claimed += 1
  return claimed
}

const RECONCILE_SELECT = {
  ...ROW_SELECT,
  assignedUserId: true,
  assignedTo: true,
  createdAt: true,
} as const

/** Which of several open tasks for one slot keeps it: the holder, else the one furthest along, assigned, oldest. */
function keeperOrder(a: any, b: any, slot: string): number {
  return (
    Number(b.openWorkSlot === slot) - Number(a.openWorkSlot === slot) ||
    Number(b.status === 'in_progress') - Number(a.status === 'in_progress') ||
    Number(Boolean(b.assignedUserId)) - Number(Boolean(a.assignedUserId)) ||
    new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime() ||
    String(a.id).localeCompare(String(b.id))
  )
}

/**
 * Leave no open automated work without its slot. Tasks whose stored slot is no
 * longer canonical (created before identities were unified, or inside a
 * transaction) are re-slotted; where two open tasks are the same work, the
 * extra one is folded into the keeper the way a manual merge does it: closed
 * with `mergedIntoId`, never deleted, its assignee and notes recorded on the
 * keeper, and a `task_merged_away` audit row written. Hand-made tasks and
 * work without a slot (per-provider records, recurring work) are untouched.
 */
export async function reconcileOpenWorkSlots(
  client: SlotClient,
  assessmentId: string,
): Promise<{ claimed: number; released: number; folded: number }> {
  const rows: any[] = await (client.caseTask as any)
    .findMany({
      where: { assessmentId, mergedIntoId: null, createdById: null, status: { notIn: [...CLOSED_STATUSES] } },
      select: RECONCILE_SELECT,
      orderBy: { createdAt: 'asc' },
    })
    .catch(() => [])
  const groups = new Map<string, any[]>()
  let released = 0
  for (const row of rows) {
    const { workKey, workRef, slot } = computeWorkIdentity(row)
    if (row.openWorkSlot && row.openWorkSlot !== slot) {
      // Release before anyone claims, so a stale slot never blocks its rightful holder.
      await (client.caseTask as any).update({ where: { id: row.id }, data: { openWorkSlot: null, workKey, workRef } })
      row.openWorkSlot = null
      released += 1
    }
    if (slot) groups.set(slot, [...(groups.get(slot) || []), row])
  }

  let claimed = 0
  let folded = 0
  for (const [slot, members] of groups) {
    const [keeper, ...extras] = [...members].sort((a, b) => keeperOrder(a, b, slot))
    const keeperHeldSlot = keeper.openWorkSlot === slot
    for (const dupe of extras) {
      if (dupe.openWorkSlot === slot) continue
      const result = await (client.caseTask as any).updateMany({
        where: { id: dupe.id, mergedIntoId: null, status: { notIn: [...CLOSED_STATUSES] } },
        data: { status: 'done', completedAt: new Date(), mergedIntoId: keeper.id, openWorkSlot: null },
      })
      if (!result?.count) continue
      folded += 1
      const carried = [
        `Merged duplicate "${dupe.title}" (${dupe.id}) into this task.`,
        dupe.assignedTo || dupe.assignedUserId ? `It was assigned to ${dupe.assignedTo || dupe.assignedUserId}.` : '',
      ]
        .filter(Boolean)
        .join(' ')
      // The keeper takes over the duplicate's workflow step, so the step follows it.
      const carryLink =
        String(dupe.sourceTemplateStepId || '').startsWith('wfitem:') && !String(keeper.sourceTemplateStepId || '').startsWith('wfitem:')
          ? { sourceTemplateStepId: dupe.sourceTemplateStepId }
          : {}
      const notes = `${keeper.notes || ''}\n${carried}`.trim()
      await (client.caseTask as any).update({ where: { id: keeper.id }, data: { notes, ...carryLink } })
      keeper.notes = notes
      if (carryLink.sourceTemplateStepId) keeper.sourceTemplateStepId = carryLink.sourceTemplateStepId
      await client.auditLog
        ?.create({
          data: {
            action: 'task_merged_away',
            entityType: 'case_task',
            entityId: dupe.id,
            metadata: JSON.stringify({
              into: keeper.id,
              intoTitle: keeper.title,
              title: dupe.title,
              slot,
              status: dupe.status,
              assignedUserId: dupe.assignedUserId ?? null,
              assignedTo: dupe.assignedTo ?? null,
              source: 'slot_reconcile',
            }),
          },
        })
        .catch(() => undefined)
    }
    if (!keeperHeldSlot) {
      // Updating the keeper's notes above may already have claimed it through the middleware.
      await claimOpenWorkSlot(client, keeper.id)
      const after = await (client.caseTask as any).findUnique({ where: { id: keeper.id }, select: { openWorkSlot: true } }).catch(() => null)
      if (after?.openWorkSlot === slot) claimed += 1
    }
  }
  return { claimed, released, folded }
}

export function caseTaskSlotMiddleware(client: SlotClient): Prisma.Middleware {
  return async (params, next) => {
    if (params.model !== 'CaseTask') return next(params)
    const data = params.args?.data as Record<string, any> | undefined

    if (params.action === 'create' && data && !('openWorkSlot' in data)) {
      const { workKey, workRef, slot } = computeWorkIdentity(data)
      if (data.workKey === undefined) data.workKey = workKey
      if (data.workRef === undefined) data.workRef = workRef
      if (!slot || params.runInTransaction) return next(params)
      data.openWorkSlot = slot
      try {
        return await next(params)
      } catch (error) {
        if (!isSlotConflict(error)) throw error
        const assessmentId = data.assessmentId ?? data.assessment?.connect?.id
        const holder = await (client.caseTask as any).findFirst({
          where: { assessmentId, openWorkSlot: slot },
          ...(params.args.select ? { select: params.args.select } : {}),
          ...(params.args.include ? { include: params.args.include } : {}),
        })
        if (holder) return holder
        delete data.openWorkSlot
        return next(params)
      }
    }

    if (params.action === 'createMany' && params.args?.data) {
      const rows = Array.isArray(params.args.data) ? params.args.data : [params.args.data]
      for (const row of rows) {
        const { workKey, workRef } = computeWorkIdentity(row)
        if (row.workKey === undefined) row.workKey = workKey
        if (row.workRef === undefined) row.workRef = workRef
      }
      return next(params)
    }

    if (params.action === 'update' && data && !('openWorkSlot' in data) && touchesSlot(data)) {
      if (closes(data)) {
        data.openWorkSlot = null
        return next(params)
      }
      const before: any = await (client.caseTask as any)
        .findUnique({ where: params.args.where, select: ROW_SELECT })
        .catch(() => null)
      if (!before) return next(params)
      const merged: SlotSource = { ...before }
      for (const key of SLOT_FIELDS) {
        const value = key in data ? scalar(data[key]) : undefined
        if (value !== undefined) (merged as any)[key] = value
      }
      const { workKey, workRef, slot } = computeWorkIdentity(merged)
      data.workKey = workKey
      data.workRef = workRef
      if (slot === before.openWorkSlot) return next(params)
      data.openWorkSlot = params.runInTransaction && slot ? before.openWorkSlot : slot
      try {
        return await next(params)
      } catch (error) {
        if (!isSlotConflict(error)) throw error
        data.openWorkSlot = null
        return next(params)
      }
    }

    if (params.action === 'updateMany' && data && !('openWorkSlot' in data) && touchesSlot(data)) {
      if (closes(data)) {
        data.openWorkSlot = null
        return next(params)
      }
      if (params.runInTransaction) return next(params)
      const ids: Array<{ id: string }> = await (client.caseTask as any)
        .findMany({ where: params.args.where, select: { id: true } })
        .catch(() => [])
      const result = await next(params)
      for (const { id } of ids) await claimOpenWorkSlot(client, id).catch(() => false)
      return result
    }

    return next(params)
  }
}
