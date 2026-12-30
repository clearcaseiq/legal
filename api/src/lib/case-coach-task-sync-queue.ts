import { randomUUID } from 'node:crypto'
import type { Prisma, PrismaClient } from '@prisma/client'

type Tx = Prisma.TransactionClient
type Pending = { assessmentId: string; generation: string; attempts: number }
const MAX_ATTEMPTS = 4
const RETRY_DELAY_MS = 5_000
const TX_TIMEOUT_MS = 20_000

/**
 * Persist from an authorized mutation (its own transaction client may be
 * passed in). Reconciliation reads current state, so later events coalesce
 * without storing event payloads. A newer event can revive a failed case.
 */
export async function enqueueCoachTaskSync(tx: Pick<Tx, '$executeRaw'>, assessmentId: string) {
  const generation = randomUUID()
  await tx.$executeRaw`
    INSERT INTO "case_coach_task_sync" ("assessmentId", "generation")
    VALUES (${assessmentId}, ${generation})
    ON CONFLICT ("assessmentId") DO UPDATE SET
      "generation" = EXCLUDED."generation",
      "attempts" = 0,
      "availableAt" = CASE
        WHEN "case_coach_task_sync"."failedAt" IS NOT NULL THEN clock_timestamp()
        ELSE "case_coach_task_sync"."availableAt"
      END,
      "failedAt" = NULL
  `
}

/** Recovery sweep fills a missing queue row without resetting a live retry or a
 * terminal generation. A fresh material mutation can revive a terminal row. */
export async function recoverCoachTaskSync(tx: Pick<Tx, '$executeRaw'>, assessmentId: string) {
  await tx.$executeRaw`
    INSERT INTO "case_coach_task_sync" ("assessmentId", "generation")
    VALUES (${assessmentId}, ${randomUUID()})
    ON CONFLICT ("assessmentId") DO NOTHING
  `
}

/**
 * The callback must keep every write inside the supplied transaction and must
 * not call providers, send notifications, or start asynchronous side effects.
 * The row lock fences concurrent workers and releases on process failure;
 * completion and task mutations commit together or both roll back.
 */
export function createCoachTaskSyncQueue(
  db: PrismaClient,
  reconcile: (tx: Tx, assessmentId: string) => Promise<void>,
  afterCommit?: (assessmentId: string) => Promise<void>,
) {
  return {
    async runNext(): Promise<'idle' | 'done' | 'retry' | 'failed' | 'superseded'> {
      let claimed: Pending | undefined
      let completed: string | null
      try {
        completed = await db.$transaction(async (tx): Promise<string | null> => {
          const [job] = await tx.$queryRaw<Pending[]>`
            SELECT "assessmentId", "generation", "attempts"
            FROM "case_coach_task_sync"
            WHERE "failedAt" IS NULL AND "availableAt" <= clock_timestamp()
            ORDER BY "availableAt", "assessmentId"
            LIMIT 1 FOR UPDATE SKIP LOCKED
          `
          if (!job) return null
          claimed = job
          await reconcile(tx, job.assessmentId)
          await tx.caseCoachTaskSync.delete({ where: { assessmentId: job.assessmentId } })
          return job.assessmentId
        }, { timeout: TX_TIMEOUT_MS, isolationLevel: 'Serializable' })
      } catch (error) {
        if (!claimed) throw error
        const { assessmentId, generation, attempts } = claimed
        const count = attempts + 1
        const terminal = count >= MAX_ATTEMPTS
        const delay = RETRY_DELAY_MS * 2 ** attempts
        // The failed transaction has already rolled back. Do not penalize a
        // newer event or a job another worker already retried or completed.
        const updated = await db.$executeRaw`
          UPDATE "case_coach_task_sync"
          SET "attempts" = ${count},
              "availableAt" = clock_timestamp() + (${delay}::integer * INTERVAL '1 millisecond'),
              "failedAt" = CASE WHEN ${terminal} THEN clock_timestamp() ELSE NULL END
          WHERE "assessmentId" = ${assessmentId} AND "generation" = ${generation}
            AND "attempts" = ${attempts}
        `
        return updated === 0 ? 'superseded' : terminal ? 'failed' : 'retry'
      }
      if (completed === null) return 'idle'
      // Outside the transaction and retry path: callers must not re-run the
      // committed task writes because an independent follow-up failed.
      if (afterCommit) await afterCommit(completed)
      return 'done'
    },
  }
}
