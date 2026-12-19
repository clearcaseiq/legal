/**
 * Runs the generation lease against a real Postgres. Skipped unless
 * DEMAND_LOCK_PG_URL points at a database with the app schema applied
 * (never a shared or production database: it writes scheduler_leases rows).
 *
 * Each call is routed round-robin across separate PrismaClients, so concurrent
 * claims arrive on different connections the way they would from separate API
 * instances.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PrismaClient } from '@prisma/client'

const url = process.env.DEMAND_LOCK_PG_URL

const clients = url ? [0, 1, 2].map(() => new PrismaClient({ datasources: { db: { url } } })) : []
let turn = 0
const next = () => clients[turn++ % clients.length]

vi.mock('./prisma', () => ({
  prisma: {
    $executeRaw: (...args: unknown[]) => (next() as any).$executeRaw(...args),
    $queryRaw: (...args: unknown[]) => (next() as any).$queryRaw(...args),
    $transaction: (fn: any) => (next() as any).$transaction(fn),
  },
}))
vi.mock('./demand-style', () => ({ firmIdForAssessment: vi.fn(async () => null) }))

import {
  DemandGenerationBusyError,
  DemandLeaseLostError,
  demandLockName,
  isAutoDraftCoolingDown,
  startAutoDraftCooldown,
  withDemandGenerationLock,
} from './demand-generation-lock'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe.skipIf(!url)('demand generation lease on Postgres', () => {
  const db = () => clients[0]

  beforeAll(async () => {
    await Promise.all(clients.map((c) => c.$connect()))
  })
  beforeEach(async () => {
    await db().$executeRaw`DELETE FROM scheduler_leases WHERE "name" LIKE 'demand-%'`
  })
  afterAll(async () => {
    await db().$executeRaw`DELETE FROM scheduler_leases WHERE "name" LIKE 'demand-%'`
    await Promise.all(clients.map((c) => c.$disconnect()))
  })

  it('admits exactly one of 25 simultaneous requests for the same case', async () => {
    let running = 0
    let maxRunning = 0
    // Held long enough that every claim arrives while it is held, even on
    // connections the pool has to open first.
    const attempts = Array.from({ length: 25 }, () =>
      withDemandGenerationLock({ assessmentId: 'case-1', tenantId: 'firm-a' }, async () => {
        running += 1
        maxRunning = Math.max(maxRunning, running)
        await sleep(2_000)
        running -= 1
        return 'drafted'
      }),
    )
    const results = await Promise.allSettled(attempts)
    const won = results.filter((r) => r.status === 'fulfilled')
    const busy = results.filter((r) => r.status === 'rejected' && r.reason instanceof DemandGenerationBusyError)

    expect(won).toHaveLength(1)
    expect(busy).toHaveLength(24)
    expect(maxRunning).toBe(1)
  })

  it('lets the next request in once the holder finishes', async () => {
    await withDemandGenerationLock({ assessmentId: 'case-1', tenantId: 'firm-a' }, async () => undefined)
    await expect(
      withDemandGenerationLock({ assessmentId: 'case-1', tenantId: 'firm-a' }, async () => 'second'),
    ).resolves.toBe('second')
  })

  it('does not let one firm block another, or different cases block each other', async () => {
    const hold = (tenantId: string, assessmentId: string) =>
      withDemandGenerationLock({ assessmentId, tenantId }, () => sleep(150).then(() => `${tenantId}/${assessmentId}`))
    const results = await Promise.all([hold('firm-a', 'case-1'), hold('firm-b', 'case-1'), hold('firm-a', 'case-2')])
    expect(results).toEqual(['firm-a/case-1', 'firm-b/case-1', 'firm-a/case-2'])
  })

  it('recovers a lease left by a crashed instance once it expires', async () => {
    const name = demandLockName('firm-a', 'case-1')
    await db().$executeRaw`
      INSERT INTO scheduler_leases ("name", "holder", "expiresAt", "createdAt", "updatedAt")
      VALUES (${name}, 'crashed-instance', now() + interval '1 hour', now(), now())`
    await expect(
      withDemandGenerationLock({ assessmentId: 'case-1', tenantId: 'firm-a' }, async () => 'x'),
    ).rejects.toBeInstanceOf(DemandGenerationBusyError)

    await db().$executeRaw`UPDATE scheduler_leases SET "expiresAt" = now() - interval '1 second' WHERE "name" = ${name}`
    await expect(
      withDemandGenerationLock({ assessmentId: 'case-1', tenantId: 'firm-a' }, async () => 'recovered'),
    ).resolves.toBe('recovered')
    const left = await db().$queryRaw<unknown[]>`SELECT 1 FROM scheduler_leases WHERE "name" = ${name}`
    expect(left).toHaveLength(0)
  })

  it('never deletes a lease that a later holder took over', async () => {
    const name = demandLockName('firm-a', 'case-1')
    await withDemandGenerationLock({ assessmentId: 'case-1', tenantId: 'firm-a' }, async () => {
      // Simulate this holder stalling past its TTL and another instance claiming the case.
      await db().$executeRaw`UPDATE scheduler_leases SET "holder" = 'other-instance' WHERE "name" = ${name}`
    })
    const rows = await db().$queryRaw<{ holder: string }[]>`SELECT "holder" FROM scheduler_leases WHERE "name" = ${name}`
    expect(rows).toEqual([{ holder: 'other-instance' }])
  })

  // A probe row stands in for the letter a holder would save.
  const probe = 'demand-probe:case-1'
  const writeProbe = (tx: any, holder: string) =>
    tx.$executeRaw`
      INSERT INTO scheduler_leases ("name", "holder", "expiresAt", "createdAt", "updatedAt")
      VALUES (${probe}, ${holder}, now() + interval '1 hour', now(), now())`
  const probeRows = () => db().$queryRaw<{ holder: string }[]>`SELECT "holder" FROM scheduler_leases WHERE "name" = ${probe}`

  it('lets the live holder persist its result', async () => {
    await withDemandGenerationLock({ assessmentId: 'case-1', tenantId: 'firm-a' }, (lease) => lease.persist((tx) => writeProbe(tx, 'live')))
    expect(await probeRows()).toEqual([{ holder: 'live' }])
  })

  it('refuses to persist for a holder whose lease expired and passed to another instance', async () => {
    const name = demandLockName('firm-a', 'case-1')
    let outcome: unknown
    await withDemandGenerationLock({ assessmentId: 'case-1', tenantId: 'firm-a' }, async (lease) => {
      // This holder stalls past its TTL and a second instance claims the case.
      await db().$executeRaw`UPDATE scheduler_leases SET "expiresAt" = now() - interval '1 second' WHERE "name" = ${name}`
      await expect(
        withDemandGenerationLock({ assessmentId: 'case-1', tenantId: 'firm-a' }, (other) => other.persist((tx) => writeProbe(tx, 'new-holder'))),
      ).resolves.toBeDefined()
      outcome = await lease.persist((tx) => writeProbe(tx, 'stale-holder')).catch((e) => e)
    })
    expect(outcome).toBeInstanceOf(DemandLeaseLostError)
    expect(await probeRows()).toEqual([{ holder: 'new-holder' }])
  })

  it('refuses to persist after the lease expired even if nobody has claimed it yet', async () => {
    const name = demandLockName('firm-a', 'case-1')
    const outcome = await withDemandGenerationLock({ assessmentId: 'case-1', tenantId: 'firm-a' }, async (lease) => {
      await db().$executeRaw`UPDATE scheduler_leases SET "expiresAt" = now() - interval '1 second' WHERE "name" = ${name}`
      return lease.persist((tx) => writeProbe(tx, 'expired')).catch((e) => e)
    })
    expect(outcome).toBeInstanceOf(DemandLeaseLostError)
    expect(await probeRows()).toEqual([])
  })

  it('makes a takeover wait until an in-flight persist commits', async () => {
    const name = demandLockName('firm-a', 'case-1')
    const order: string[] = []
    await withDemandGenerationLock({ assessmentId: 'case-1', tenantId: 'firm-a' }, async (lease) => {
      const writing = lease.persist(async (tx) => {
        await writeProbe(tx, 'first')
        // The lease row stays locked while this write is open; a rival's claim must wait.
        await sleep(300)
        order.push('first-committed')
      })
      await sleep(50)
      const rival = clients[1].$executeRaw`
        UPDATE scheduler_leases SET "holder" = 'rival' WHERE "name" = ${name}`.then(() => order.push('rival-claimed'))
      await Promise.all([writing, rival])
    })
    expect(order).toEqual(['first-committed', 'rival-claimed'])
  })

  it('shares the auto-draft cooldown across instances without blocking manual generation', async () => {
    const scope = { assessmentId: 'case-1', tenantId: 'firm-a' }
    expect(await isAutoDraftCoolingDown(scope)).toBe(false)
    await startAutoDraftCooldown(scope)
    expect(await isAutoDraftCoolingDown(scope)).toBe(true)
    expect(await isAutoDraftCoolingDown({ ...scope, tenantId: 'firm-b' })).toBe(false)
    await expect(withDemandGenerationLock(scope, async () => 'manual')).resolves.toBe('manual')
  })
})
