import { beforeEach, describe, expect, it, vi } from 'vitest'

const prismaMock = vi.hoisted(() => ({
  caseSolEvent: { findMany: vi.fn(), create: vi.fn() },
  caseTask: { findMany: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
  assessment: { findUnique: vi.fn() },
}))
vi.mock('./prisma', () => ({ prisma: prismaMock }))

import { foldSolEvents, recordSolOutcome, solDeadlineEntry, type SolEvent } from './sol-lifecycle'

let clock = 0
const at = () => new Date(Date.UTC(2026, 0, 1) + clock++ * 60_000)
const ev = (kind: string, extra: Partial<SolEvent> = {}): SolEvent => ({
  kind,
  actorRole: kind === 'calculated' ? 'system' : 'attorney',
  actorName: kind === 'calculated' ? 'SOL rules' : 'Jordan Avery',
  createdAt: at(),
  ...extra,
})
const d = (s: string) => new Date(`${s}T00:00:00Z`)
const ymd = (x: Date | null | undefined) => x?.toISOString().slice(0, 10) ?? null

describe('SOL lifecycle stages', () => {
  beforeEach(() => {
    clock = 0
  })

  it('nothing recorded is uncalculated', () => {
    expect(foldSolEvents([]).stage).toBe('uncalculated')
  })

  it('calculation alone is a starting point, not a date to rely on', () => {
    const s = foldSolEvents([ev('calculated', { solDate: d('2028-03-10') })])
    expect(s).toMatchObject({ stage: 'calculated', dateSource: 'calculated', verified: null })
    expect(ymd(s.effectiveDate)).toBe('2028-03-10')
  })

  it('calculated, verified, calendared, filed: each a distinct stage', () => {
    const events = [ev('calculated', { solDate: d('2028-03-10') })]
    events.push(ev('verified', { solDate: d('2028-03-10') }))
    expect(foldSolEvents(events).stage).toBe('verified')
    events.push(ev('calendared', { solDate: d('2028-03-10'), actorRole: 'staff', actorName: 'Pat Clerk' }))
    expect(foldSolEvents(events).stage).toBe('calendared')
    events.push(ev('filed'))
    expect(foldSolEvents(events)).toMatchObject({ stage: 'filed', outcomeNeedsAttorney: false })
  })

  it('docketing by staff is routine; it does not make an unverified date verified', () => {
    const s = foldSolEvents([
      ev('calculated', { solDate: d('2028-03-10') }),
      ev('calendared', { solDate: d('2028-03-10'), actorRole: 'staff' }),
    ])
    expect(s.stage).toBe('calculated')
    expect(s.calendared?.role).toBe('staff')
  })

  it('an attorney correction wins over the rules and keeps its reason', () => {
    const s = foldSolEvents([
      ev('calculated', { solDate: d('2028-03-10') }),
      ev('corrected', { solDate: d('2027-09-01'), previousSolDate: d('2028-03-10'), reason: 'Government claim: 6-month notice' }),
    ])
    expect(s).toMatchObject({ stage: 'verified', dateSource: 'corrected' })
    expect(ymd(s.effectiveDate)).toBe('2027-09-01')
    expect(s.verified?.reason).toBe('Government claim: 6-month notice')
  })

  it('facts that move the date after verification flag it, and work to the earlier date meanwhile', () => {
    const s = foldSolEvents([
      ev('calculated', { solDate: d('2028-03-10') }),
      ev('verified', { solDate: d('2028-03-10') }),
      ev('calculated', { solDate: d('2028-01-15') }),
    ])
    expect(s).toMatchObject({ needsReverification: true, verified: null, stage: 'calculated' })
    expect(ymd(s.effectiveDate)).toBe('2028-01-15')
  })

  it('a later calculation does not push a verified date out', () => {
    const s = foldSolEvents([
      ev('calculated', { solDate: d('2028-03-10') }),
      ev('verified', { solDate: d('2028-03-10') }),
      ev('calculated', { solDate: d('2028-09-01') }),
    ])
    expect(ymd(s.effectiveDate)).toBe('2028-03-10')
    expect(s.needsReverification).toBe(true)
  })

  it('a docketed date that no longer matches is stale', () => {
    const s = foldSolEvents([
      ev('verified', { solDate: d('2028-03-10') }),
      ev('calendared', { solDate: d('2028-03-10'), actorRole: 'staff' }),
      ev('corrected', { solDate: d('2027-12-01'), reason: 'Minor tolling ended' }),
    ])
    expect(s.calendarStale).toBe(true)
    expect(s.stage).toBe('verified')
  })

  it('staff can record a filing or resolution but an attorney must confirm it', () => {
    const s = foldSolEvents([ev('verified', { solDate: d('2028-03-10') }), ev('resolved', { actorRole: 'staff', actorName: 'Pat Clerk' })])
    expect(s).toMatchObject({ stage: 'resolved', outcomeNeedsAttorney: true })
  })

  it('reopening a resolved case restores the deadline; filing stays filed', () => {
    const base = [ev('verified', { solDate: d('2028-03-10') }), ev('resolved')]
    expect(foldSolEvents([...base, ev('reopened')]).stage).toBe('verified')
    expect(foldSolEvents([ev('verified', { solDate: d('2028-03-10') }), ev('filed'), ev('reopened')]).stage).toBe('filed')
  })

  it('order is by time, not by array position', () => {
    const late = ev('corrected', { solDate: d('2027-01-01'), reason: 'r' })
    const early = { ...ev('verified', { solDate: d('2028-03-10') }), createdAt: new Date(Date.UTC(2025, 0, 1)) }
    expect(ymd(foldSolEvents([late, early]).effectiveDate)).toBe('2027-01-01')
  })
})

describe('recording a filing or resolution', () => {
  const solTask = { id: 'sol-task', title: 'Statute of limitations deadline', notes: 'Due 2028-03-10', dueDate: d('2028-03-10') }

  beforeEach(() => {
    vi.clearAllMocks()
    prismaMock.caseSolEvent.findMany.mockResolvedValue([ev('verified', { solDate: d('2028-03-10') })])
    prismaMock.caseSolEvent.create.mockImplementation(async ({ data }: any) => ({ ...data, createdAt: new Date() }))
    prismaMock.caseTask.findMany.mockResolvedValue([solTask])
  })

  it("an attorney's filing retires the SOL task, appending to its notes", async () => {
    const s = await recordSolOutcome('a-1', { kind: 'filed', actorRole: 'attorney', actorName: 'Jordan Avery' })
    expect(s.stage).toBe('filed')
    expect(prismaMock.caseSolEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({ kind: 'filed', actorRole: 'attorney' }) })
    const call = prismaMock.caseTask.updateMany.mock.calls[0]![0]
    expect(call.where).toEqual({ id: 'sol-task', status: { in: ['open', 'in_progress'] } })
    expect(call.data.status).toBe('done')
    expect(call.data.notes).toMatch(/^Due 2028-03-10\nDeadline satisfied — suit filed/)
  })

  it("staff's record leaves the deadline open for an attorney to confirm", async () => {
    const s = await recordSolOutcome('a-1', { kind: 'resolved', actorRole: 'staff', actorName: 'Pat Clerk' })
    expect(s.outcomeNeedsAttorney).toBe(true)
    expect(prismaMock.caseTask.updateMany).not.toHaveBeenCalled()
    expect(prismaMock.caseTask.update.mock.calls[0]![0].data.notes).toContain('An attorney must confirm')
  })

  it('an attorney confirming a staff record adds a row instead of rewriting it', async () => {
    prismaMock.caseSolEvent.findMany.mockResolvedValue([
      ev('verified', { solDate: d('2028-03-10') }),
      ev('filed', { actorRole: 'staff', actorName: 'Pat Clerk' }),
    ])
    const s = await recordSolOutcome('a-1', { kind: 'filed', actorRole: 'attorney', actorName: 'Jordan Avery' })
    expect(prismaMock.caseSolEvent.create).toHaveBeenCalledTimes(1)
    expect(s.outcomeNeedsAttorney).toBe(false)
  })

  it('recording the same outcome twice does not duplicate history', async () => {
    prismaMock.caseSolEvent.findMany.mockResolvedValue([ev('verified', { solDate: d('2028-03-10') }), ev('filed')])
    prismaMock.caseTask.findMany.mockResolvedValue([])
    await recordSolOutcome('a-1', { kind: 'filed', actorRole: 'attorney' })
    expect(prismaMock.caseSolEvent.create).not.toHaveBeenCalled()
  })
})

describe('Deadlines board entry', () => {
  const now = d('2027-03-10')
  const rules = { status: 'ok', expiresAt: d('2028-03-10'), daysRemaining: 366, rule: { notes: 'CCP 335.1' } }

  it('uses the rules date until an attorney verifies one', () => {
    const entry = solDeadlineEntry(foldSolEvents([ev('calculated', { solDate: d('2028-03-10') })]), rules, now)
    expect(ymd(entry?.dueDate)).toBe('2028-03-10')
    expect(entry?.note).toBe('CCP 335.1')
  })

  it("shows the attorney's corrected date, not the recomputed one", () => {
    const life = foldSolEvents([
      ev('calculated', { solDate: d('2028-03-10') }),
      ev('corrected', { solDate: d('2028-09-10'), reason: 'tolling' }),
    ])
    const entry = solDeadlineEntry(life, rules, now)
    expect(ymd(entry?.dueDate)).toBe('2028-09-10')
    expect(entry?.daysRemaining).toBe(550)
    expect(entry?.note).toBe('Corrected by Jordan Avery')
  })

  it.each(['filed', 'resolved'])('drops off the board once %s', (kind) => {
    const life = foldSolEvents([ev('verified', { solDate: d('2028-03-10') }), ev(kind)])
    expect(solDeadlineEntry(life, rules, now)).toBeNull()
  })

  it('comes back when a resolved case is reopened', () => {
    const life = foldSolEvents([ev('verified', { solDate: d('2028-03-10') }), ev('resolved'), ev('reopened')])
    expect(ymd(solDeadlineEntry(life, rules, now)?.dueDate)).toBe('2028-03-10')
  })
})
