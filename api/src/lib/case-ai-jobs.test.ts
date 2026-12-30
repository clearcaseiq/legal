import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { PrismaClient } from '@prisma/client'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { caseAiFingerprint, createCaseAiJobs, type CaseAiAdapter, type CaseAiScope } from './case-ai-jobs'

const secret = 'synthetic-only-fingerprint-key-do-not-deploy'
const scope = (assessmentId: string): CaseAiScope => ({ tenantId: `test-firm-${assessmentId}`, assessmentId, actorUserId: 'test-actor' })
const model = {
  operation: 'coach_narrate', provider: 'synthetic', model: 'fixed', promptVersion: 'p1', policyVersion: 'r1',
} as const

describe('case AI fingerprints', () => {
  it('ignores map insertion order but changes for material, order, model or tenant', () => {
    const snapshot = { request: { b: 2, a: ['x', 'y'] }, material: { evidence: ['received'] }, reservedTokens: 700 }
    const first = caseAiFingerprint(secret, scope('case'), model, snapshot)
    const hash = (overrides = {}) => caseAiFingerprint(secret, scope('case'), model, { ...snapshot, ...overrides })
    expect(hash({ request: { a: ['x', 'y'], b: 2 } })).toBe(first)
    expect(hash({ request: { a: ['y', 'x'], b: 2 } })).not.toBe(first)
    expect(hash({ material: { evidence: ['verified'] } })).not.toBe(first)
    expect(caseAiFingerprint(secret, { ...scope('case'), tenantId: 'elsewhere' }, model, snapshot)).not.toBe(first)
    expect(caseAiFingerprint(secret, scope('case'), { ...model, model: 'other' }, snapshot)).not.toBe(first)
  })

  it('fails closed without a suitable key or with non-JSON material', () => {
    const snapshot = { request: {}, material: {}, reservedTokens: 600 }
    expect(() => caseAiFingerprint('', scope('case'), model, snapshot)).toThrow()
    expect(() => caseAiFingerprint(secret, scope('case'), model, { ...snapshot, material: { invalid: NaN } })).toThrow()
  })
})

const connection = process.env.CASE_AI_TEST_DATABASE_URL
describe.skipIf(!connection)('case AI jobs against disposable local PostgreSQL schema', () => {
  let pg: Client
  let db: PrismaClient
  const schema = `case_ai_${randomUUID().replace(/-/g, '')}`
  const jobs = () => createCaseAiJobs(db, {
    fingerprintSecret: secret,
    authorize: async (tx, { assessmentId }) => !!(await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM assessments WHERE id = ${assessmentId} AND authorized
    `).length,
  })
  const adapter = (options: Partial<CaseAiAdapter> = {}): CaseAiAdapter => ({
    ...model, cooldownMs: 0,
    isAllowed: async () => true,
    prepare: async (tx, { assessmentId }) => {
      const [row] = await tx.$queryRaw<Array<{ revision: number }>>`
        SELECT revision FROM assessments WHERE id = ${assessmentId}
      `
      return row && { material: row.revision, request: { action: 'review' }, reservedTokens: 600 }
    },
    dispatch: async () => ({ kind: 'ok', value: { style: 'standard' } }),
    validate: (value) => typeof value === 'object' && value !== null && 'style' in value && value.style === 'standard'
      ? { style: value.style } : null,
    ...options,
  })
  const insert = async (target: CaseAiScope) => {
    await db.$executeRaw`INSERT INTO assessments (id) VALUES (${target.assessmentId})`
  }
  const unblock = async (target: CaseAiScope) => {
    const now = new Date(Date.now() - 10_000)
    await db.caseAiJob.updateMany({ where: { assessmentId: target.assessmentId }, data: { availableAt: now } })
    await db.caseAiJobLane.updateMany({ where: { assessmentId: target.assessmentId }, data: { nextDispatchAt: now } })
  }

  beforeAll(async () => {
    const url = new URL(connection!)
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.pathname !== '/case_ai_test') {
      throw new Error('Use a disposable local case_ai_test database for synthetic tests')
    }
    pg = new Client({ connectionString: connection })
    await pg.connect()
    await pg.query(`CREATE SCHEMA "${schema}"; SET search_path TO "${schema}";`)
    await pg.query('CREATE TABLE assessments (id TEXT PRIMARY KEY, authorized BOOLEAN NOT NULL DEFAULT true, revision INTEGER NOT NULL DEFAULT 1)')
    await pg.query(await readFile(path.resolve(__dirname, '../../prisma/migrations/20261229110000_case_ai_job_lifecycle/migration.sql'), 'utf8'))
    await pg.query(`
      CREATE TABLE firm_workflow_steps ("id" TEXT PRIMARY KEY);
      CREATE TABLE case_workflows ("id" TEXT PRIMARY KEY);
      CREATE TABLE case_workflow_items ("id" TEXT PRIMARY KEY, "caseWorkflowId" TEXT NOT NULL);
      INSERT INTO firm_workflow_steps VALUES ('legacy-template-step');
      INSERT INTO case_workflows VALUES ('legacy-workflow');
      INSERT INTO case_workflow_items VALUES ('legacy-step', 'legacy-workflow');
    `)
    await pg.query(await readFile(path.resolve(__dirname, '../../prisma/migrations/20261229180000_workflow_adaptation_policy/migration.sql'), 'utf8'))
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

  it('migrates existing workflow rows without classifying them or adding graph edges', async () => {
    const stored = await pg.query('SELECT "controlClass", "sourceWorkflowStepId", "prerequisiteStepIds" FROM case_workflow_items WHERE id = $1', ['legacy-step'])
    expect(stored.rows).toEqual([{ controlClass: 'unclassified', sourceWorkflowStepId: null, prerequisiteStepIds: [] }])
    const approvals = await pg.query('SELECT 1 FROM workflow_review_suggestions')
    expect(approvals.rows).toEqual([])
  })

  it('claims once across two workers and reads only fresh, authorized cached results', async () => {
    const target = scope('double-worker')
    await insert(target)
    const send = vi.fn<CaseAiAdapter['dispatch']>().mockResolvedValue({ kind: 'ok', value: { style: 'standard' } })
    const a = adapter({ dispatch: send })
    const [one, two] = [jobs(), jobs()]
    const admissions = await Promise.all([one.enqueue(target, 'manual', a), two.enqueue(target, 'answer_saved', a)])
    expect(admissions.map(({ status }) => status).sort()).toEqual(['deduplicated', 'queued'])
    await Promise.all([one.runNext([a]), two.runNext([a])])
    expect(send).toHaveBeenCalledTimes(1)
    expect(await one.readCache(target, a)).toEqual({ style: 'standard' })
    expect(await one.readCache(target, a, { action: 'different' })).toBeNull()
    await db.$executeRaw`UPDATE assessments SET revision = 2 WHERE id = ${target.assessmentId}`
    expect(await one.readCache(target, a)).toBeNull()
    await db.$executeRaw`UPDATE assessments SET authorized = false WHERE id = ${target.assessmentId}`
    expect((await one.enqueue(target, 'manual', a)).status).toBe('not_authorized')
  })

  it('keeps new material deferred through the cooldown and drops stale publication', async () => {
    const target = scope('deferred')
    await insert(target)
    const queue = jobs()
    let networkStarted!: () => void
    const started = new Promise<void>((resolve) => { networkStarted = resolve })
    let networkDone!: (result: Awaited<ReturnType<CaseAiAdapter['dispatch']>>) => void
    const pending = new Promise<Awaited<ReturnType<CaseAiAdapter['dispatch']>>>((resolve) => { networkDone = resolve })
    const publish = vi.fn<NonNullable<CaseAiAdapter['publish']>>().mockResolvedValue(true)
    const send = vi.fn<CaseAiAdapter['dispatch']>()
      .mockImplementationOnce(async () => { networkStarted(); return pending })
      .mockResolvedValue({ kind: 'ok', value: { style: 'standard' } })
    const a = adapter({ cooldownMs: 60_000, dispatch: send, publish })
    await queue.enqueue(target, 'manual', a)
    const work = queue.runNext([a])
    await started
    await db.$executeRaw`UPDATE assessments SET revision = 2 WHERE id = ${target.assessmentId}`
    expect((await queue.enqueue(target, 'evidence_verified', a)).status).toBe('queued')
    networkDone({ kind: 'ok', value: { style: 'standard' } })
    await work
    expect(publish).not.toHaveBeenCalled()
    expect(await queue.readCache(target, a)).toBeNull()
    expect(await queue.runNext([a])).toBe('idle')
    await unblock(target)
    await queue.runNext([a])
    expect(send).toHaveBeenCalledTimes(2)
    expect(publish).toHaveBeenCalledTimes(1)
  })

  it('does not retry a revoked actor, ambiguous send, or expired dispatch lease', async () => {
    const target = scope('revoked')
    await insert(target)
    const queue = jobs()
    const send = vi.fn<CaseAiAdapter['dispatch']>().mockRejectedValue(new Error('synthetic timeout'))
    const a = adapter({ dispatch: send })
    await queue.enqueue(target, 'manual', a)
    await db.$executeRaw`UPDATE assessments SET authorized = false WHERE id = ${target.assessmentId}`
    await queue.runNext([a])
    expect(send).not.toHaveBeenCalled()
    await db.$executeRaw`UPDATE assessments SET authorized = true, revision = 2 WHERE id = ${target.assessmentId}`
    await queue.enqueue(target, 'manual', a)
    await queue.runNext([a])
    expect(await queue.runNext([a])).toBe('idle')
    const ambiguous = await db.caseAiJob.findFirstOrThrow({ where: { assessmentId: target.assessmentId, status: 'ambiguous' } })
    await db.caseAiJob.update({
      where: { id: ambiguous.id },
      data: { status: 'dispatching', leaseUntil: new Date(Date.now() - 10_000) },
    })
    expect(await queue.runNext([a])).toBe('idle')
    expect(send).toHaveBeenCalledTimes(1)
    expect((await db.caseAiJob.findUniqueOrThrow({ where: { id: ambiguous.id } })).status).toBe('ambiguous')
  })

  it('retries only proven rejection with bounded attempts and reserved spend', async () => {
    const target = scope('known-rejection')
    await insert(target)
    const queue = jobs()
    const send = vi.fn<CaseAiAdapter['dispatch']>().mockResolvedValue({ kind: 'rejected_before_processing', retryAfterMs: 50_000 })
    const a = adapter({ provider: 'synthetic-rejection', dispatch: send })
    await queue.enqueue(target, 'manual', a)
    for (let i = 0; i < 3; i++) {
      await unblock(target)
      await queue.runNext([a])
      expect(await queue.runNext([a])).toBe('idle')
    }
    expect(send).toHaveBeenCalledTimes(3)
    const job = await db.caseAiJob.findFirstOrThrow({ where: { assessmentId: target.assessmentId } })
    expect(job.status).toBe('terminal')
    expect(await db.caseAiTokenDebit.count({ where: { provider: a.provider } })).toBe(3)
  })

  it('backs off for token capacity without spending an attempt', async () => {
    const target = scope('budget')
    await insert(target)
    const queue = jobs()
    const a = adapter({ provider: 'synthetic-budget' })
    const send = vi.spyOn(a, 'dispatch')
    await db.caseAiTokenDebit.create({ data: {
      assessmentId: target.assessmentId, tenantId: target.tenantId, provider: a.provider, tokens: 24_000,
    } })
    await queue.enqueue(target, 'manual', a)
    await queue.runNext([a])
    const job = await db.caseAiJob.findFirstOrThrow({ where: { assessmentId: target.assessmentId } })
    expect(job).toMatchObject({ status: 'queued', attempts: 0 })
    expect(job.availableAt.getTime()).toBeGreaterThan(Date.now() + 50 * 60_000)
    expect(send).not.toHaveBeenCalled()
  })

  it('rolls back publication and never re-sends after a publication exception', async () => {
    const target = scope('publication')
    await insert(target)
    const queue = jobs()
    const a = adapter({
      provider: 'synthetic-publication',
      publish: async (tx) => {
        await tx.$executeRaw`UPDATE assessments SET revision = 2 WHERE id = ${target.assessmentId}`
        throw new Error('synthetic write failure')
      },
    })
    const send = vi.spyOn(a, 'dispatch')
    await queue.enqueue(target, 'manual', a)
    await expect(queue.runNext([a])).rejects.toThrow('synthetic write failure')
    expect(await queue.readCache(target, a)).toBeNull()
    const [row] = await db.$queryRaw<Array<{ revision: number }>>`
      SELECT revision FROM assessments WHERE id = ${target.assessmentId}
    `
    expect(row.revision).toBe(1)
    await db.caseAiJob.updateMany({ where: { assessmentId: target.assessmentId },
      data: { leaseUntil: new Date(Date.now() - 10_000) } })
    expect(await queue.runNext([a])).toBe('idle')
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('fences a late worker after lease expiry and defers another operation on the same case', async () => {
    const target = scope('late-worker')
    await insert(target)
    const queue = jobs()
    let start!: () => void
    const started = new Promise<void>((resolve) => { start = resolve })
    let finish!: () => void
    const release = new Promise<void>((resolve) => { finish = resolve })
    const publish = vi.fn<NonNullable<CaseAiAdapter['publish']>>().mockResolvedValue(true)
    const first = adapter({ publish, dispatch: async () => {
      start()
      await release
      return { kind: 'ok', value: { style: 'standard' } }
    } })
    const second = adapter({ operation: 'workflow_adapt', provider: 'synthetic-workflow' })
    const dispatchSecond = vi.spyOn(second, 'dispatch')
    await queue.enqueue(target, 'manual', first)
    const processing = queue.runNext([first])
    await Promise.race([started, processing.then(() => { throw new Error('Expected the first dispatch to start') })])
    await queue.enqueue(target, 'manual', second)
    await queue.runNext([second])
    expect(dispatchSecond).not.toHaveBeenCalled()
    await db.caseAiJob.updateMany({ where: { assessmentId: target.assessmentId, status: 'dispatching' },
      data: { leaseUntil: new Date(Date.now() - 10_000) } })
    try {
      await queue.runNext([first, second])
    } finally {
      finish()
      await processing
    }
    expect(publish).not.toHaveBeenCalled()
    expect(await queue.readCache(target, first)).toBeNull()
    expect((await db.caseAiJob.findFirstOrThrow({ where: { assessmentId: target.assessmentId, operation: first.operation } })).status).toBe('ambiguous')
  })
})
