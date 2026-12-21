import { describe, expect, it } from 'vitest'
import {
  caseTaskSlotMiddleware,
  claimOpenWorkSlotsForCase,
  computeWorkIdentity,
} from './task-work-slot'

/**
 * A CaseTask table with the (assessmentId, openWorkSlot) unique index, whose
 * client runs every call through the middleware the way Prisma does. Each write
 * yields first, so concurrent callers interleave like separate requests.
 */
function fakeDb() {
  const rows: any[] = []
  let seq = 0
  const tick = () => new Promise((r) => setTimeout(r, 0))
  const matches = (row: any, where: any = {}) =>
    Object.entries(where).every(([k, v]: [string, any]) => {
      if (v && typeof v === 'object' && !(v instanceof Date)) {
        if ('in' in v) return v.in.includes(row[k])
        if ('notIn' in v) return !v.notIn.includes(row[k])
        if ('not' in v) return row[k] !== v.not
      }
      return (row[k] ?? null) === v
    })
  const conflict = (row: any) =>
    row.openWorkSlot != null &&
    rows.some((r) => r !== row && r.assessmentId === row.assessmentId && r.openWorkSlot === row.openWorkSlot)
  const p2002 = () => Object.assign(new Error('Unique constraint failed'), { code: 'P2002', meta: { target: ['assessmentId', 'openWorkSlot'] } })

  const exec = async (p: any): Promise<any> => {
    await tick()
    const { action, args } = p
    if (action === 'create') {
      const row = { id: `t${++seq}`, status: 'open', mergedIntoId: null, createdById: null, openWorkSlot: null, createdAt: new Date(seq), ...args.data }
      if (conflict(row)) throw p2002()
      rows.push(row)
      return { ...row }
    }
    if (action === 'findUnique') return rows.find((r) => r.id === args.where.id) ?? null
    if (action === 'findFirst') return rows.find((r) => matches(r, args.where)) ?? null
    if (action === 'findMany') return rows.filter((r) => matches(r, args.where)).sort((a, b) => a.createdAt - b.createdAt)
    if (action === 'update' || action === 'updateMany') {
      const targets = action === 'update' ? rows.filter((r) => r.id === args.where.id) : rows.filter((r) => matches(r, args.where))
      for (const row of targets) {
        const next = { ...row, ...args.data }
        if (conflict(next)) throw p2002()
        Object.assign(row, next)
      }
      return action === 'update' ? { ...targets[0] } : { count: targets.length }
    }
    throw new Error(`unsupported ${action}`)
  }

  const client: any = { caseTask: {} }
  const middleware = caseTaskSlotMiddleware(client)
  const run = (action: string, args: any, runInTransaction = false) =>
    middleware({ model: 'CaseTask', action, args, runInTransaction, dataPath: [] } as any, exec)
  for (const action of ['create', 'findUnique', 'findFirst', 'findMany', 'update', 'updateMany']) {
    client.caseTask[action] = (args: any) => run(action, args)
  }
  return { rows, run, client }
}

describe('computeWorkIdentity', () => {
  it('slots open automated work by source step, else by once-per-case objective', () => {
    expect(computeWorkIdentity({ title: 'Draft demand letter', sourceTemplateStepId: 'wfitem:1' }).slot).toBe('src:wfitem:1')
    expect(computeWorkIdentity({ title: 'Draft demand letter' }).slot).toBe('key:demand_draft')
    expect(computeWorkIdentity({ title: 'Request records from Dr. Lee' }).slot).toBeNull()
  })

  it('never slots closed, merged or hand-made tasks', () => {
    expect(computeWorkIdentity({ title: 'Draft demand letter', status: 'done' }).slot).toBeNull()
    expect(computeWorkIdentity({ title: 'Draft demand letter', mergedIntoId: 'x' }).slot).toBeNull()
    expect(computeWorkIdentity({ title: 'Draft demand letter', createdById: 'u1' }).slot).toBeNull()
  })

  it('carries the insurance record as the case reference', () => {
    const id = computeWorkIdentity({ title: 'Follow up on limits', sourceTemplateStepId: 'insurance-followup:ins9:limits_deadline:l1' })
    expect(id.workRef).toBe('ins9')
  })
})

describe('open work slot middleware', () => {
  it('two engines racing to create the same work produce one task', async () => {
    const db = fakeDb()
    const data = () => ({ assessmentId: 'a', title: 'Draft demand letter', sourceTemplateStepId: 'wfitem:1' })
    const [a, b] = await Promise.all([db.run('create', { data: data() }), db.run('create', { data: data() })])
    expect(db.rows).toHaveLength(1)
    expect(a.id).toBe(b.id)
    expect(db.rows[0]).toMatchObject({ workKey: 'demand_draft', openWorkSlot: 'src:wfitem:1' })
  })

  it('a person can still add a second task for the same work', async () => {
    const db = fakeDb()
    await db.run('create', { data: { assessmentId: 'a', title: 'Draft demand letter' } })
    await db.run('create', { data: { assessmentId: 'a', title: 'Draft demand letter', createdById: 'u1' } })
    expect(db.rows).toHaveLength(2)
  })

  it('slots are per case', async () => {
    const db = fakeDb()
    await db.run('create', { data: { assessmentId: 'a', title: 'Draft demand letter' } })
    await db.run('create', { data: { assessmentId: 'b', title: 'Draft demand letter' } })
    expect(db.rows).toHaveLength(2)
  })

  it('closing releases the slot so the work can be raised again', async () => {
    const db = fakeDb()
    const first = await db.run('create', { data: { assessmentId: 'a', title: 'Draft demand letter' } })
    await db.run('update', { where: { id: first.id }, data: { status: 'done' } })
    expect(db.rows[0].openWorkSlot).toBeNull()
    const second = await db.run('create', { data: { assessmentId: 'a', title: 'Draft demand letter' } })
    expect(second.id).not.toBe(first.id)
    expect(second.openWorkSlot).toBe('key:demand_draft')
  })

  it('reopening reclaims a free slot and never fails when it is taken', async () => {
    const db = fakeDb()
    const first = await db.run('create', { data: { assessmentId: 'a', title: 'Draft demand letter' } })
    await db.run('updateMany', { where: { id: first.id, status: 'open' }, data: { status: 'done' } })
    await db.run('updateMany', { where: { id: first.id, status: 'done' }, data: { status: 'open' } })
    expect(db.rows[0]).toMatchObject({ status: 'open', openWorkSlot: 'key:demand_draft' })

    await db.run('update', { where: { id: first.id }, data: { status: 'done' } })
    const second = await db.run('create', { data: { assessmentId: 'a', title: 'Draft demand letter' } })
    await db.run('update', { where: { id: first.id }, data: { status: 'open' } })
    expect(db.rows.find((r) => r.id === first.id)).toMatchObject({ status: 'open', openWorkSlot: null })
    expect(db.rows.find((r) => r.id === second.id)?.openWorkSlot).toBe('key:demand_draft')
  })

  it('does not claim inside an interactive transaction', async () => {
    const db = fakeDb()
    await db.run('create', { data: { assessmentId: 'a', title: 'Draft demand letter' } }, true)
    expect(db.rows[0].openWorkSlot).toBeNull()
    expect(db.rows[0].workKey).toBe('demand_draft')
  })

  it('the sweep claims slots for older tasks once and is idempotent', async () => {
    const db = fakeDb()
    await db.run('create', { data: { assessmentId: 'a', title: 'Draft demand letter' } }, true)
    await db.run('create', { data: { assessmentId: 'a', title: 'Draft demand letter' } }, true)
    expect(await claimOpenWorkSlotsForCase(db.client, 'a')).toBe(1)
    expect(await claimOpenWorkSlotsForCase(db.client, 'a')).toBe(0)
    expect(db.rows.map((r) => r.openWorkSlot)).toEqual(['key:demand_draft', null])
    expect(db.rows).toHaveLength(2)
  })
})
