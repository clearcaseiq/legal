/**
 * Duplicate-submission regressions for POST /v1/assessments.
 *
 * A retry after a timeout, a double click or two tabs submitting the same intake
 * used to create a second case and a second paid analysis. With an
 * Idempotency-Key the repeat resolves to the case the first request created,
 * and the creation side effects run once.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'

const { analyzeMock } = vi.hoisted(() => ({ analyzeMock: vi.fn() }))

vi.mock('./services/chatgpt', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./services/chatgpt')>()),
  analyzeCaseWithChatGPT: analyzeMock,
}))

vi.mock('./lib/auth', () => {
  const users: Record<string, any> = {
    plaintiff: { id: 'user-1', email: 'plaintiff@example.com', role: 'user', isActive: true },
    other: { id: 'user-2', email: 'other@example.com', role: 'user', isActive: true },
  }
  const resolveUser = (req: any) => {
    const header = req.headers.authorization
    if (!header || !header.startsWith('Bearer ')) return null
    return users[header.substring(7)] ?? null
  }
  return {
    authMiddleware: (req: any, res: any, next: any) => {
      const user = resolveUser(req)
      if (!user) return res.status(401).json({ error: 'No token provided' })
      req.user = user
      next()
    },
    optionalAuthMiddleware: (req: any, _res: any, next: any) => {
      const user = resolveUser(req)
      if (user) req.user = user
      next()
    },
    requireRole: () => (_req: any, _res: any, next: any) => next(),
    generateToken: vi.fn(),
    verifyToken: vi.fn(),
    authMiddlewareAllowPendingMfa: (_req: any, _res: any, next: any) => next(),
  }
})

vi.mock('./lib/prisma', () => import('./test/universalPrismaMock'))

import { buildApp } from './build-app'
import { prisma } from './lib/prisma'
import { resetUniversalPrismaMock } from './test/universalPrismaMock'
import { assessmentCreationKey, parseIdempotencyKey } from './lib/assessment-idempotency'

const intake = {
  claimType: 'auto',
  venue: { state: 'CA', county: 'Los Angeles' },
  incident: { date: '2026-01-15', narrative: 'Rear-ended at a stop light on the way to work.' },
  injuries: [{ description: 'neck pain' }],
  damages: {},
  consents: { tos: true, privacy: true, ml_use: true },
}

const KEY = '0f6c2a4e-8d1b-4c3a-9e57-2b8d4f1a6c90'

type Row = { id: string; userId: string | null; status: string; createdAt: Date; referenceCode: string | null }

/**
 * In-memory assessments and assessment_creation_keys tables. The case and its
 * key row commit together, and a duplicate key rolls back the whole create, as
 * the nested write does in Postgres.
 */
function installStore() {
  const rows = new Map<string, Row>()
  const keys = new Map<string, string>()
  let seq = 0
  const tick = () => new Promise(resolve => setTimeout(resolve, 5))

  vi.mocked(prisma.assessment.findUnique).mockImplementation((async ({ where }: any) => rows.get(where.id) ?? null) as any)
  vi.mocked(prisma.assessmentCreationKey.findUnique).mockImplementation((async ({ where }: any) => {
    const assessmentId = keys.get(where.key)
    return assessmentId ? { assessmentId } : null
  }) as any)

  vi.mocked(prisma.assessment.create).mockImplementation((async ({ data }: any) => {
    // Let concurrent requests pass their pre-check before either insert lands.
    await tick()
    const key: string | undefined = data.creationKey?.create?.key
    if (key && keys.has(key)) {
      throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002', meta: { target: ['key'] } })
    }
    const row: Row = { id: `asm-${++seq}`, userId: data.userId ?? null, status: data.status, createdAt: new Date(), referenceCode: null }
    rows.set(row.id, row)
    if (key) keys.set(key, row.id)
    return row
  }) as any)

  vi.mocked(prisma.assessment.update).mockImplementation((async ({ where, data }: any) => {
    const row = rows.get(where.id)
    if (row && data.referenceCode) row.referenceCode = data.referenceCode
    return row ?? {}
  }) as any)

  return { rows, keys }
}

describe('POST /v1/assessments idempotency', () => {
  const app = buildApp()
  let rows: Map<string, Row>
  let keys: Map<string, string>

  beforeEach(() => {
    resetUniversalPrismaMock()
    analyzeMock.mockReset()
    analyzeMock.mockResolvedValue({ summary: 'ok' })
    const store = installStore()
    rows = store.rows
    keys = store.keys
  })

  it('resolves a retried guest submit to the first case and analyses it once', async () => {
    const first = await request(app).post('/v1/assessments').set('Idempotency-Key', KEY).send(intake).expect(200)
    const retry = await request(app).post('/v1/assessments').set('Idempotency-Key', KEY).send(intake).expect(200)

    expect(retry.body.assessment_id).toBe(first.body.assessment_id)
    expect(retry.body.reference_code).toBe(first.body.reference_code)
    expect(retry.headers['idempotent-replayed']).toBe('true')
    expect(retry.body.replayed).toBe(true)
    expect(first.body.replayed).toBeUndefined()
    expect(retry.body.claim_token).toEqual(expect.any(String))
    expect(rows.size).toBe(1)
    await vi.waitFor(() => expect(analyzeMock).toHaveBeenCalledTimes(1))
  })

  it('creates exactly one case when the same submit arrives concurrently', async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        request(app).post('/v1/assessments').set('Authorization', 'Bearer plaintiff').set('Idempotency-Key', KEY).send(intake),
      ),
    )

    expect(results.map(r => r.status)).toEqual([200, 200, 200, 200, 200])
    expect(new Set(results.map(r => r.body.assessment_id)).size).toBe(1)
    expect(rows.size).toBe(1)
    expect(keys.size).toBe(1)
    await vi.waitFor(() => expect(analyzeMock).toHaveBeenCalledTimes(1))
  })

  it('survives a restart: the key is resolved from the database, not process memory', async () => {
    const creationKey = assessmentCreationKey(KEY, 'user-1')
    rows.set('asm-before-restart', {
      id: 'asm-before-restart', userId: 'user-1', status: 'DRAFT', createdAt: new Date(), referenceCode: 'CCIQ-AAAAAA',
    })
    keys.set(creationKey, 'asm-before-restart')

    const res = await request(app)
      .post('/v1/assessments')
      .set('Authorization', 'Bearer plaintiff')
      .set('Idempotency-Key', KEY)
      .send(intake)
      .expect(200)

    expect(res.body).toMatchObject({ assessment_id: 'asm-before-restart', reference_code: 'CCIQ-AAAAAA' })
    expect(prisma.assessment.create).not.toHaveBeenCalled()
    expect(analyzeMock).not.toHaveBeenCalled()
  })

  it('scopes keys to the submitter, so another account never resolves to this case', async () => {
    const mine = await request(app).post('/v1/assessments').set('Authorization', 'Bearer plaintiff').set('Idempotency-Key', KEY).send(intake).expect(200)
    const theirs = await request(app).post('/v1/assessments').set('Authorization', 'Bearer other').set('Idempotency-Key', KEY).send(intake).expect(200)
    const guest = await request(app).post('/v1/assessments').set('Idempotency-Key', KEY).send(intake).expect(200)

    expect(new Set([mine.body.assessment_id, theirs.body.assessment_id, guest.body.assessment_id]).size).toBe(3)
    expect(rows.get(theirs.body.assessment_id)?.userId).toBe('user-2')
  })

  it('refuses to replay a guest case that an account has since claimed', async () => {
    const first = await request(app).post('/v1/assessments').set('Idempotency-Key', KEY).send(intake).expect(200)
    rows.get(first.body.assessment_id)!.userId = 'user-1'

    const res = await request(app).post('/v1/assessments').set('Idempotency-Key', KEY).send(intake).expect(409)

    expect(res.body.code).toBe('idempotency_key_reused')
    expect(res.body.claim_token).toBeUndefined()
  })

  it('rejects a malformed key before creating anything', async () => {
    const res = await request(app).post('/v1/assessments').set('Idempotency-Key', 'short').send(intake).expect(400)

    expect(res.body.code).toBe('invalid_idempotency_key')
    expect(prisma.assessment.create).not.toHaveBeenCalled()
  })

  it('still creates a case per request for clients that send no key', async () => {
    await request(app).post('/v1/assessments').send(intake).expect(200)
    await request(app).post('/v1/assessments').send(intake).expect(200)

    expect(rows.size).toBe(2)
    const { data } = vi.mocked(prisma.assessment.create).mock.calls[0][0] as any
    expect(data.creationKey).toBeUndefined()
  })

  it('stores only a hash of the key and never echoes or logs the key', async () => {
    const { logger } = await import('./lib/logger')
    const spies = (['info', 'warn', 'error', 'debug'] as const).map(level => vi.spyOn(logger, level))

    const res = await request(app).post('/v1/assessments').set('Idempotency-Key', KEY).send(intake).expect(200)
    await request(app).post('/v1/assessments').set('Idempotency-Key', KEY).send(intake).expect(200)

    const { data } = vi.mocked(prisma.assessment.create).mock.calls[0][0] as any
    const stored = data.creationKey.create.key
    expect(stored).toMatch(/^[0-9a-f]{64}$/)
    expect(stored).not.toContain(KEY)
    expect(JSON.stringify(res.body)).not.toContain(KEY)
    expect(JSON.stringify(res.headers)).not.toContain(KEY)
    const logged = JSON.stringify(spies.flatMap(spy => spy.mock.calls))
    expect(logged).not.toContain(KEY)
    expect(logged).not.toContain(stored)
    spies.forEach(spy => spy.mockRestore())
  })

  it('records whether a create carried a key, so keyless legacy traffic can be measured', async () => {
    const { logger } = await import('./lib/logger')
    const info = vi.spyOn(logger, 'info')

    await request(app).post('/v1/assessments').set('Idempotency-Key', KEY).send(intake).expect(200)
    await request(app).post('/v1/assessments').send(intake).expect(200)

    const created = info.mock.calls.filter(([msg]) => msg === 'Assessment created').map(([, meta]) => (meta as any).keyed)
    expect(created).toEqual([true, false])
    info.mockRestore()
  })
})

describe('parseIdempotencyKey', () => {
  it('accepts UUIDs and hex keys, allows a missing header and rejects junk', () => {
    expect(parseIdempotencyKey(undefined)).toEqual({ ok: true, key: null })
    expect(parseIdempotencyKey(KEY)).toEqual({ ok: true, key: KEY })
    expect(parseIdempotencyKey('a'.repeat(32))).toEqual({ ok: true, key: 'a'.repeat(32) })
    expect(parseIdempotencyKey('').ok).toBe(false)
    expect(parseIdempotencyKey('has spaces in it ok?').ok).toBe(false)
    expect(parseIdempotencyKey('x'.repeat(129)).ok).toBe(false)
  })
})
