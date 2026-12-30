import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { PrismaClient } from '@prisma/client'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createCoachTaskSyncQueue, enqueueCoachTaskSync, recoverCoachTaskSync } from './case-coach-task-sync-queue'

const connection = process.env.CASE_AI_TEST_DATABASE_URL
describe.skipIf(!connection)('deterministic coach task queue on disposable PostgreSQL', () => {
  const schema = `coach_sync_${randomUUID().replace(/-/g, '')}`
  let pg: Client
  let db: PrismaClient

  beforeAll(async () => {
    const url = new URL(connection!)
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.pathname !== '/case_ai_test') {
      throw new Error('Use a disposable local case_ai_test database for synthetic tests')
    }
    pg = new Client({ connectionString: connection })
    await pg.connect()
    await pg.query(`CREATE SCHEMA "${schema}"; SET search_path TO "${schema}";`)
    await pg.query('CREATE TABLE assessments (id TEXT PRIMARY KEY, writes INTEGER NOT NULL DEFAULT 0)')
    await pg.query(await readFile(resolve(__dirname, '../../prisma/migrations/20261230201000_case_coach_task_sync/migration.sql'), 'utf8'))
    await pg.query('CREATE TABLE synthetic_outbox (assessment_id TEXT NOT NULL)')
    url.searchParams.set('schema', schema)
    db = new PrismaClient({ datasourceUrl: url.toString() })
  })

  afterAll(async () => {
    await db?.$disconnect()
    if (pg) {
      await pg.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
      await pg.end()
    }
  })

  const add = async (id: string) => {
    await db.$executeRaw`INSERT INTO assessments (id) VALUES (${id})`
  }
  const writes = async (id: string) => (await db.$queryRaw<Array<{ writes: number }>>`
    SELECT writes FROM assessments WHERE id = ${id}
  `)[0].writes

  it('can persist admission in the same transaction as the authorizing mutation', async () => {
    const id = 'rolled-back-event'
    await add(id)
    await expect(db.$transaction(async (tx) => {
      await enqueueCoachTaskSync(tx, id)
      throw new Error('event rolled back')
    })).rejects.toThrow('event rolled back')
    expect(await db.caseCoachTaskSync.findUnique({ where: { assessmentId: id } })).toBeNull()
  })

  it('coalesces concurrent admissions and gives one worker the case', async () => {
    const id = 'one-task-sync'
    await add(id)
    await Promise.all([enqueueCoachTaskSync(db, id), enqueueCoachTaskSync(db, id)])
    const worker = createCoachTaskSyncQueue(db, async (tx, assessmentId) => {
      await tx.$executeRaw`UPDATE assessments SET writes = writes + 1 WHERE id = ${assessmentId}`
    })
    const results = await Promise.all([worker.runNext(), worker.runNext()])
    expect(results.sort()).toEqual(['done', 'idle'])
    expect(await writes(id)).toBe(1)
  })

  it('keeps new work scheduled when a material event arrives during reconciliation', async () => {
    const id = 'changed-during-sync'
    await add(id)
    await enqueueCoachTaskSync(db, id)
    let markStarted!: () => void
    let release!: () => void
    const started = new Promise<void>((done) => { markStarted = done })
    const active = new Promise<void>((done) => { release = done })
    const reconcile = vi.fn<Parameters<typeof createCoachTaskSyncQueue>[1]>().mockImplementationOnce(async () => {
      markStarted()
      await active
    }).mockResolvedValue(undefined)
    const worker = createCoachTaskSyncQueue(db, reconcile)
    const first = worker.runNext()
    await Promise.race([started, first.then(() => { throw new Error('worker did not take the event') })])
    const next = enqueueCoachTaskSync(db, id)
    release()
    expect(await first).toBe('done')
    await next
    expect(await worker.runNext()).toBe('done')
    expect(await worker.runNext()).toBe('idle')
    expect(reconcile).toHaveBeenCalledTimes(2)
  })

  it('rolls back partial writes, defers retries, and reopens terminal work only on a new event', async () => {
    const id = 'retry-task-sync'
    await add(id)
    await enqueueCoachTaskSync(db, id)
    const reconcile = vi.fn<Parameters<typeof createCoachTaskSyncQueue>[1]>().mockImplementation(async (tx, assessmentId) => {
      await tx.$executeRaw`UPDATE assessments SET writes = writes + 1 WHERE id = ${assessmentId}`
      await tx.$executeRaw`INSERT INTO synthetic_outbox (assessment_id) VALUES (${assessmentId})`
      throw new Error('synthetic task write failed')
    })
    const worker = createCoachTaskSyncQueue(db, reconcile)
    const where = { assessmentId: id }
    for (let attempt = 1; attempt <= 4; attempt++) {
      if (attempt > 1) await db.caseCoachTaskSync.update({ where, data: { availableAt: new Date(0) } })
      expect(await worker.runNext()).toBe(attempt === 4 ? 'failed' : 'retry')
      const beforeRecovery = await db.caseCoachTaskSync.findUnique({ where })
      await recoverCoachTaskSync(db, id)
      expect(await db.caseCoachTaskSync.findUnique({ where })).toEqual(beforeRecovery)
      expect(await worker.runNext()).toBe('idle')
      expect(await writes(id)).toBe(0)
    }
    expect(reconcile).toHaveBeenCalledTimes(4)
    await enqueueCoachTaskSync(db, id)
    reconcile.mockImplementation(async (tx, assessmentId) => {
      await tx.$executeRaw`UPDATE assessments SET writes = writes + 1 WHERE id = ${assessmentId}`
      await tx.$executeRaw`INSERT INTO synthetic_outbox (assessment_id) VALUES (${assessmentId})`
    })
    expect(await worker.runNext()).toBe('done')
    expect(await writes(id)).toBe(1)
    expect(await db.$queryRaw`SELECT assessment_id FROM synthetic_outbox`).toEqual([{ assessment_id: id }])
  })

  it('recovers missing work without retrying committed writes after a separate follow-up fails', async () => {
    const id = 'missing-admission'
    await add(id)
    await recoverCoachTaskSync(db, id)
    const followUp = vi.fn().mockRejectedValue(new Error('synthetic stage sync failure'))
    const worker = createCoachTaskSyncQueue(db, async (tx, assessmentId) => {
      await tx.$executeRaw`UPDATE assessments SET writes = writes + 1 WHERE id = ${assessmentId}`
    }, followUp)
    await expect(worker.runNext()).rejects.toThrow('synthetic stage sync failure')
    expect(await worker.runNext()).toBe('idle')
    expect(followUp).toHaveBeenCalledTimes(1)
    expect(followUp).toHaveBeenCalledWith(id)
    expect(await writes(id)).toBe(1)
  })
})
