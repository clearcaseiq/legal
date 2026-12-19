/**
 * One demand generation per case at a time, across every API instance.
 *
 * Generation is an LLM round-trip measured in seconds, reachable from the
 * Generate button, Regenerate, the case assistant and the coach's auto-draft.
 * Two instances (or two tabs) starting it together each pay for a narration and
 * each write a letter or a version. The in-process guard in case-coach-loop
 * only sees its own process.
 *
 * Reuses the `scheduler_leases` table and the same single-statement claim as
 * scheduler-leader.ts, for the same reason: session advisory locks do not
 * survive Prisma's connection pool. Each acquisition carries its own random
 * token, so a lease is never re-entered or released by anyone but its taker,
 * even another request on the same instance. All timestamps are the
 * database's, so clock skew between instances cannot make two holders.
 *
 * Crash recovery is the TTL: a holder that dies stops renewing, and the next
 * caller claims the row once it has expired. Live holders renew well inside it.
 *
 * A holder that stalls past its TTL may still wake up after another instance
 * has claimed the case. Its writes go through `lease.persist`, which locks the
 * lease row inside the write's own transaction and aborts unless this holder
 * still owns an unexpired lease, so a superseded holder can never save.
 */
import { randomUUID } from 'crypto'
import type { Prisma } from '@prisma/client'
import { prisma } from './prisma'
import { logger } from './logger'
import { firmIdForAssessment } from './demand-style'

export const DEMAND_LOCK_TTL_SECONDS = 120
const RENEW_INTERVAL_MS = 30_000

/** A failed auto-draft is not retried for this long, on any instance. */
export const AUTO_DRAFT_COOLDOWN_SECONDS = 30 * 60

export class DemandGenerationBusyError extends Error {
  readonly status = 409
  constructor() {
    super('A demand letter is already being generated for this case. Try again in a moment.')
    this.name = 'DemandGenerationBusyError'
  }
}

/**
 * Lease keys are scoped by the firm that owns the case, so one tenant's keys
 * never collide with, or are released by, another's.
 */
export function demandLockName(tenantId: string | null, assessmentId: string, kind: 'gen' | 'autodraft-cooldown' = 'gen') {
  return `demand-${kind}:${tenantId || 'unassigned'}:${assessmentId}`
}

async function tryClaim(name: string, holder: string, ttlSeconds: number): Promise<boolean> {
  const affected = await prisma.$executeRaw`
    INSERT INTO scheduler_leases ("name", "holder", "expiresAt", "createdAt", "updatedAt")
    VALUES (${name}, ${holder}, now() + make_interval(secs => ${ttlSeconds}::double precision), now(), now())
    ON CONFLICT ("name") DO UPDATE
    SET "holder"    = EXCLUDED."holder",
        "expiresAt" = EXCLUDED."expiresAt",
        "updatedAt" = now()
    WHERE scheduler_leases."expiresAt" < now()
  `
  return affected > 0
}

async function renew(name: string, holder: string): Promise<boolean> {
  const affected = await prisma.$executeRaw`
    UPDATE scheduler_leases
    SET "expiresAt" = now() + make_interval(secs => ${DEMAND_LOCK_TTL_SECONDS}::double precision), "updatedAt" = now()
    WHERE "name" = ${name} AND "holder" = ${holder} AND "expiresAt" > now()
  `
  return affected > 0
}

async function release(name: string, holder: string): Promise<void> {
  await prisma.$executeRaw`
    DELETE FROM scheduler_leases WHERE "name" = ${name} AND "holder" = ${holder}
  `
}

export class DemandLeaseLostError extends Error {
  readonly status = 409
  constructor() {
    super('Another request took over this demand generation. Nothing was saved; reload to see the current letter.')
    this.name = 'DemandLeaseLostError'
  }
}

export interface DemandLease {
  /**
   * Runs `write` in a transaction that first locks this holder's lease row.
   * Throws DemandLeaseLostError, writing nothing, when the lease has expired
   * or passed to another holder. A competing claim waits on the row lock
   * until the write commits.
   */
  persist<R>(write: (tx: Prisma.TransactionClient) => Promise<R>): Promise<R>
}

function leaseFor(name: string, holder: string): DemandLease {
  return {
    persist: (write) =>
      prisma.$transaction(async (tx) => {
        const held = await tx.$executeRaw`
          UPDATE scheduler_leases
          SET "expiresAt" = now() + make_interval(secs => ${DEMAND_LOCK_TTL_SECONDS}::double precision), "updatedAt" = now()
          WHERE "name" = ${name} AND "holder" = ${holder} AND "expiresAt" > now()
        `
        if (held === 0) {
          logger.warn('Demand generation write refused: lease no longer held', { name })
          throw new DemandLeaseLostError()
        }
        return write(tx)
      }),
  }
}

export interface DemandLockScope {
  assessmentId: string
  /** Owning firm; resolved from the case when omitted. */
  tenantId?: string | null
}

async function resolveTenant(scope: DemandLockScope): Promise<string | null> {
  if (scope.tenantId !== undefined) return scope.tenantId
  return firmIdForAssessment(scope.assessmentId)
}

/**
 * Runs `fn` while holding the case's generation lease, or throws
 * DemandGenerationBusyError without running it when someone else holds it.
 */
export async function withDemandGenerationLock<T>(scope: DemandLockScope, fn: (lease: DemandLease) => Promise<T>): Promise<T> {
  const name = demandLockName(await resolveTenant(scope), scope.assessmentId)
  const holder = randomUUID()
  if (!(await tryClaim(name, holder, DEMAND_LOCK_TTL_SECONDS))) {
    throw new DemandGenerationBusyError()
  }

  const timer = setInterval(() => {
    renew(name, holder)
      .then((held) => {
        if (!held) logger.warn('Demand generation lease lost before completion', { name })
      })
      .catch((error) => logger.warn('Demand generation lease renewal failed', { name, error: error?.message }))
  }, RENEW_INTERVAL_MS)
  timer.unref?.()

  try {
    return await fn(leaseFor(name, holder))
  } finally {
    clearInterval(timer)
    await release(name, holder).catch((error) =>
      logger.warn('Demand generation lease release failed; it will expire', { name, error: error?.message }),
    )
  }
}

/** Whether a failed auto-draft for this case is still cooling down on any instance. */
export async function isAutoDraftCoolingDown(scope: DemandLockScope): Promise<boolean> {
  const name = demandLockName(await resolveTenant(scope), scope.assessmentId, 'autodraft-cooldown')
  const rows = await prisma.$queryRaw<{ holder: string }[]>`
    SELECT "holder" FROM scheduler_leases WHERE "name" = ${name} AND "expiresAt" > now()
  `
  return rows.length > 0
}

export async function startAutoDraftCooldown(scope: DemandLockScope): Promise<void> {
  const name = demandLockName(await resolveTenant(scope), scope.assessmentId, 'autodraft-cooldown')
  await prisma.$executeRaw`
    INSERT INTO scheduler_leases ("name", "holder", "expiresAt", "createdAt", "updatedAt")
    VALUES (${name}, 'cooldown', now() + make_interval(secs => ${AUTO_DRAFT_COOLDOWN_SECONDS}::double precision), now(), now())
    ON CONFLICT ("name") DO UPDATE
    SET "expiresAt" = EXCLUDED."expiresAt", "updatedAt" = now()
  `
}
