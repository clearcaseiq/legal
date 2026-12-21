import { describe, expect, it } from 'vitest'
import {
  caseTaskSlotMiddleware,
  claimOpenWorkSlotsForCase,
  computeWorkIdentity,
  reconcileOpenWorkSlots,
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
    if (action === 'createMany') {
      for (const data of Array.isArray(args.data) ? args.data : [args.data]) {
        const row = { id: `t${++seq}`, status: 'open', mergedIntoId: null, createdById: null, openWorkSlot: null, createdAt: new Date(seq), ...data }
        if (conflict(row)) throw p2002()
        rows.push(row)
      }
      return { count: Array.isArray(args.data) ? args.data.length : 1 }
    }
    const copy = (r: any) => (r ? { ...r } : null)
    if (action === 'findUnique') return copy(rows.find((r) => r.id === args.where.id))
    if (action === 'findFirst') return copy(rows.find((r) => matches(r, args.where)))
    if (action === 'findMany') return rows.filter((r) => matches(r, args.where)).sort((a, b) => a.createdAt - b.createdAt).map(copy)
    if (action === 'update' || action === 'updateMany') {
      const targets = action === 'update' ? rows.filter((r) => r.id === args.where.id) : rows.filter((r) => matches(r, args.where))
      for (const row of targets) {
        const next = { ...row, ...args.data }
        if (next.openWorkSlot != null && rows.some((r) => r !== row && r.assessmentId === next.assessmentId && r.openWorkSlot === next.openWorkSlot)) {
          throw p2002()
        }
        Object.assign(row, next)
      }
      return action === 'update' ? { ...targets[0] } : { count: targets.length }
    }
    throw new Error(`unsupported ${action}`)
  }

  const audit: any[] = []
  const client: any = { caseTask: {}, auditLog: { create: async (args: any) => audit.push(args.data) } }
  const middleware = caseTaskSlotMiddleware(client)
  const run = (action: string, args: any, runInTransaction = false) =>
    middleware({ model: 'CaseTask', action, args, runInTransaction, dataPath: [] } as any, exec)
  for (const action of ['create', 'createMany', 'findUnique', 'findFirst', 'findMany', 'update', 'updateMany']) {
    client.caseTask[action] = (args: any) => run(action, args)
  }
  return { rows, run, client, audit }
}

describe('computeWorkIdentity', () => {
  it('slots once-per-case work by objective, whichever engine raised it', () => {
    const workflow = computeWorkIdentity({ title: 'Send retainer to client', sourceTemplateStepId: 'wfitem:1' })
    const rose = computeWorkIdentity({ title: 'Get the retainer signed', notes: 'coachKey=send_retainer' })
    const readiness = computeWorkIdentity({ title: 'Retainer', checkpointType: 'send_retainer' })
    expect([workflow.slot, rose.slot, readiness.slot]).toEqual(['key:send_retainer', 'key:send_retainer', 'key:send_retainer'])
    expect(computeWorkIdentity({ title: 'Draft demand letter', sourceTemplateStepId: 'wfitem:9' }).slot).toBe('key:demand_draft')
  })

  it('keeps work that repeats or is entity-specific apart', () => {
    // Records from two providers, recurring check-ins: one per workflow step, none by objective alone.
    expect(computeWorkIdentity({ title: 'Request records from Dr. Lee' }).slot).toBeNull()
    expect(computeWorkIdentity({ title: 'Request medical records', sourceTemplateStepId: 'wfitem:2' }).slot).toBe('src:wfitem:2')
    expect(computeWorkIdentity({ title: 'Request medical records', sourceTemplateStepId: 'wfitem:3' }).slot).toBe('src:wfitem:3')
    expect(computeWorkIdentity({ title: 'Monitor ongoing treatment' }).slot).toBeNull()
    // Each insurance letter's follow-up is its own task, even for a once-per-case objective.
    const a = computeWorkIdentity({ title: 'Follow up on policy limits', sourceTemplateStepId: 'insurance-followup:ins1:limits_deadline:l1' })
    const b = computeWorkIdentity({ title: 'Follow up on policy limits', sourceTemplateStepId: 'insurance-followup:ins2:limits_deadline:l2' })
    expect(a.slot).not.toBe(b.slot)
    // Two defendants' carriers, scoped by policy.
    expect(computeWorkIdentity({ title: 'Confirm defendant carrier', workRef: 'ins1' }).slot).toBe('key:defendant_carrier:ins1')
    expect(computeWorkIdentity({ title: 'Confirm defendant carrier', workRef: 'ins2' }).slot).toBe('key:defendant_carrier:ins2')
    // Question and grounding sources keep their own slot.
    expect(computeWorkIdentity({ title: 'Questions for the plaintiff', sourceTemplateStepId: 'questions:group' }).slot).toBe('src:questions:group')
  })

  it("a demand version on an approval records what was approved; it does not make a second approval slot", () => {
    expect(computeWorkIdentity({ title: 'Attorney review & approve demand', workRef: 'demand:dl-1@v2' }).slot).toBe('key:demand_approve')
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
    expect(db.rows[0]).toMatchObject({ workKey: 'demand_draft', openWorkSlot: 'key:demand_draft' })
  })

  it('workflow, Rose and readiness racing on the same work produce one task', async () => {
    const db = fakeDb()
    const results = await Promise.all([
      db.run('create', { data: { assessmentId: 'a', title: 'Send retainer to client', sourceTemplateStepId: 'wfitem:1' } }),
      db.run('create', { data: { assessmentId: 'a', title: 'Get the retainer signed', notes: 'coachKey=send_retainer' } }),
      db.run('create', { data: { assessmentId: 'a', title: 'Retainer', checkpointType: 'send_retainer' } }),
    ])
    expect(db.rows).toHaveLength(1)
    expect(new Set(results.map((r) => r.id)).size).toBe(1)
  })

  it('does not fold distinct provider, policy, recurring or hand-made work', async () => {
    const db = fakeDb()
    for (const data of [
      { title: 'Request medical records', sourceTemplateStepId: 'wfitem:2' },
      { title: 'Request medical records', sourceTemplateStepId: 'wfitem:3' },
      { title: 'Request records from Dr. Lee' },
      { title: 'Request records from Dr. Lee' },
      { title: 'Monitor ongoing treatment' },
      { title: 'Monitor ongoing treatment' },
      { title: 'Follow up on policy limits', sourceTemplateStepId: 'insurance-followup:ins1:limits_deadline:l1' },
      { title: 'Follow up on policy limits', sourceTemplateStepId: 'insurance-followup:ins2:limits_deadline:l2' },
      { title: 'Send retainer to client' },
      { title: 'Send retainer to client', createdById: 'u1' },
    ]) {
      await db.run('create', { data: { assessmentId: 'a', ...data } })
    }
    expect(db.rows).toHaveLength(10)
    const result = await reconcileOpenWorkSlots(db.client, 'a')
    expect(result.folded).toBe(0)
    expect(db.rows.every((r) => r.status === 'open' && !r.mergedIntoId)).toBe(true)
  })

  it('createMany records identity; the sweep then claims the slot and folds the extra with history', async () => {
    const db = fakeDb()
    await db.run('createMany', {
      data: [
        { assessmentId: 'a', title: 'Draft demand letter', assignedTo: 'Pat' },
        { assessmentId: 'a', title: 'Draft the demand', notes: 'coachKey=demand_draft' },
      ],
    })
    expect(db.rows.map((r) => [r.workKey, r.openWorkSlot])).toEqual([
      ['demand_draft', null],
      ['demand_draft', null],
    ])
    expect(await reconcileOpenWorkSlots(db.client, 'a')).toEqual({ claimed: 1, released: 0, folded: 1 })
    const [keeper, dupe] = db.rows
    expect(keeper).toMatchObject({ status: 'open', openWorkSlot: 'key:demand_draft' })
    expect(dupe).toMatchObject({ status: 'done', mergedIntoId: keeper.id, openWorkSlot: null })
    expect(db.audit[0]).toMatchObject({ action: 'task_merged_away', entityId: dupe.id })
    expect(JSON.parse(db.audit[0].metadata)).toMatchObject({ into: keeper.id, source: 'slot_reconcile' })
    // Idempotent.
    expect(await reconcileOpenWorkSlots(db.client, 'a')).toEqual({ claimed: 0, released: 0, folded: 0 })
  })

  it('the keeper keeps its assignment; the extra one\'s assignee is noted, not lost', async () => {
    const db = fakeDb()
    await db.run('create', { data: { assessmentId: 'a', title: 'Draft demand letter', assignedUserId: 'u-pat', assignedTo: 'Pat' } }, true)
    await db.run('create', { data: { assessmentId: 'a', title: 'Draft demand letter', assignedUserId: 'u-kim', assignedTo: 'Kim' } }, true)
    await reconcileOpenWorkSlots(db.client, 'a')
    expect(db.rows[0]).toMatchObject({ assignedUserId: 'u-pat', openWorkSlot: 'key:demand_draft' })
    expect(db.rows[0].notes).toMatch(/It was assigned to Kim/)
  })

  it('re-slots tasks holding a pre-unification source slot, then folds the duplicate', async () => {
    const db = fakeDb()
    db.rows.push(
      { id: 'wf', assessmentId: 'a', title: 'Send retainer to client', sourceTemplateStepId: 'wfitem:1', status: 'open', mergedIntoId: null, createdById: null, openWorkSlot: 'src:wfitem:1', createdAt: new Date(1) },
      { id: 'rose', assessmentId: 'a', title: 'Get the retainer signed', notes: 'coachKey=send_retainer', status: 'open', mergedIntoId: null, createdById: null, openWorkSlot: 'key:send_retainer', createdAt: new Date(2) },
    )
    const result = await reconcileOpenWorkSlots(db.client, 'a')
    expect(result).toMatchObject({ released: 1, folded: 1 })
    // The current holder of the canonical slot keeps it and takes over the workflow link.
    expect(db.rows.find((r) => r.id === 'rose')).toMatchObject({ status: 'open', openWorkSlot: 'key:send_retainer', sourceTemplateStepId: 'wfitem:1' })
    expect(db.rows.find((r) => r.id === 'wf')).toMatchObject({ status: 'done', mergedIntoId: 'rose' })
  })

  it('concurrent reopens of the same work: one takes the slot, the sweep folds the other', async () => {
    const db = fakeDb()
    const first = await db.run('create', { data: { assessmentId: 'a', title: 'Draft demand letter' } })
    await db.run('update', { where: { id: first.id }, data: { status: 'done' } })
    const second = await db.run('create', { data: { assessmentId: 'a', title: 'Draft demand letter' } })
    await db.run('update', { where: { id: second.id }, data: { status: 'done' } })
    await Promise.all([
      db.run('updateMany', { where: { id: first.id, status: 'done' }, data: { status: 'open' } }),
      db.run('updateMany', { where: { id: second.id, status: 'done' }, data: { status: 'open' } }),
    ])
    const open = db.rows.filter((r) => r.status === 'open')
    expect(open).toHaveLength(2)
    expect(open.filter((r) => r.openWorkSlot === 'key:demand_draft')).toHaveLength(1)
    await reconcileOpenWorkSlots(db.client, 'a')
    expect(db.rows.filter((r) => r.status === 'open')).toHaveLength(1)
    expect(db.rows.filter((r) => r.mergedIntoId)).toHaveLength(1)
  })

  it('a create that loses the slot returns the holder; an update that loses it proceeds without one', async () => {
    const db = fakeDb()
    const holder = await db.run('create', { data: { assessmentId: 'a', title: 'Draft demand letter' } })
    const loser = await db.run('create', { data: { assessmentId: 'a', title: 'Draft demand letter' } })
    expect(loser.id).toBe(holder.id)
    const manual = await db.run('create', { data: { assessmentId: 'a', title: 'Draft demand letter', createdById: 'u1' } })
    // Handing the hand-made task to the system makes it automated work; the slot is taken.
    await db.run('update', { where: { id: manual.id }, data: { createdById: null } })
    expect(db.rows.find((r) => r.id === manual.id)).toMatchObject({ createdById: null, openWorkSlot: null })
    await reconcileOpenWorkSlots(db.client, 'a')
    expect(db.rows.find((r) => r.id === manual.id)).toMatchObject({ status: 'done', mergedIntoId: holder.id })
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
