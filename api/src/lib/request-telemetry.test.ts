import express from 'express'
import request from 'supertest'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { logger } from './logger'
import { instrumentPrisma, requestTelemetry } from './request-telemetry'

type Middleware = (params: { model?: string; action: string }, next: (p: unknown) => Promise<unknown>) => Promise<unknown>

function fakePrisma() {
  let middleware: Middleware | null = null
  const client = {
    $use: (mw: Middleware) => { middleware = mw },
    query: (model: string, action: string, ms = 0) =>
      middleware!({ model, action }, () => new Promise((resolve) => setTimeout(() => resolve('row'), ms))),
  }
  return client
}

function lastLine() {
  const calls = [...vi.mocked(logger.info).mock.calls, ...vi.mocked(logger.warn).mock.calls]
    .filter(([msg]) => msg === 'http_request')
  return calls.at(-1)?.[1] as Record<string, unknown>
}

describe('requestTelemetry', () => {
  const db = fakePrisma()
  instrumentPrisma(db)

  const app = express()
  app.use(requestTelemetry)
  const router = express.Router()
  router.get('/sessions/:token', async (_req, res) => {
    await db.query('signSession', 'findUnique')
    await db.query('signField', 'findMany')
    res.json({ ok: true })
  })
  router.post('/boom', (_req, res) => { res.status(503).end() })
  app.use('/v1/sign', router)
  app.get('/health', (_req, res) => { res.json({ ok: true }) })

  beforeEach(() => vi.clearAllMocks())

  it('logs the route pattern, never the token or query string', async () => {
    await request(app).get('/v1/sign/sessions/sk_live_secret_token_123?email=plaintiff@example.com').expect(200)
    const line = lastLine()
    expect(line).toMatchObject({ method: 'GET', route: '/v1/sign/sessions/:token', status: 200, dbQueries: 2 })
    expect(JSON.stringify(line)).not.toMatch(/sk_live|plaintiff@|email=/)
    expect(typeof line.durationMs).toBe('number')
    expect(typeof line.dbMs).toBe('number')
  })

  it('reduces unmatched paths to two segments', async () => {
    await request(app).get('/v1/public/document-requests/secret-token/upload').expect(404)
    expect(lastLine()).toMatchObject({ route: '/v1/public/*', status: 404 })
  })

  it('reuses a well-formed upstream request ID and replaces anything else', async () => {
    const ok = await request(app).get('/v1/sign/sessions/x').set('X-Request-ID', 'abc123def4567890')
    expect(ok.headers['x-request-id']).toBe('abc123def4567890')
    expect(lastLine().requestId).toBe('abc123def4567890')

    const bad = await request(app).get('/v1/sign/sessions/x').set('X-Request-ID', '<script>alert(1)</script>')
    expect(bad.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('raises 5xx to warn so they stand out', async () => {
    await request(app).post('/v1/sign/boom').expect(503)
    expect(logger.warn).toHaveBeenCalledWith('http_request', expect.objectContaining({ status: 503, route: '/v1/sign/boom' }))
  })

  it('does not log health checks', async () => {
    await request(app).get('/health').expect(200)
    expect(logger.info).not.toHaveBeenCalled()
  })

  it('logs slow queries by model and operation only', async () => {
    await db.query('demandLetter', 'findFirst', 520)
    expect(logger.warn).toHaveBeenCalledWith('slow_query', expect.objectContaining({ model: 'demandLetter', action: 'findFirst' }))
  })
})
