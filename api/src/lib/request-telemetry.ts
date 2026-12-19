import { AsyncLocalStorage } from 'async_hooks'
import crypto from 'crypto'
import type { NextFunction, Request, Response } from 'express'
import { logger } from './logger'

/**
 * One structured line per API request: route pattern, method, status, duration,
 * database time and a correlation ID shared with nginx.
 *
 * What it must never record is decided here rather than at each call site. The
 * route is Express's pattern (`/sessions/:token`), not the URL, so e-sign
 * session tokens, password-reset tokens and shared-package links never reach a
 * log. Query strings, bodies, headers and user identity are not read at all.
 * Paths no route matched are reduced to their first two segments for the same
 * reason.
 */

type RequestStats = { requestId: string; dbMs: number; dbQueries: number }

const store = new AsyncLocalStorage<RequestStats>()

const REQUEST_ID = /^[A-Za-z0-9-]{8,64}$/
const SLOW_REQUEST_MS = Number(process.env.SLOW_REQUEST_MS) || 2000
const SLOW_QUERY_MS = Number(process.env.SLOW_QUERY_MS) || 500
const SKIPPED_PATHS = new Set(['/health', '/health/ready'])

function routePattern(req: Request): string {
  const route = (req as any).route?.path
  if (typeof route === 'string') return `${req.baseUrl}${route}` || '/'
  const segments = req.path.split('/').filter(Boolean).slice(0, 2)
  return `/${segments.join('/')}${segments.length === 2 ? '/*' : ''}`
}

export function requestTelemetry(req: Request, res: Response, next: NextFunction) {
  // nginx sends its $request_id so one ID joins the two logs; anything that
  // does not look like an ID is replaced rather than echoed back.
  const inbound = req.get('x-request-id')
  const requestId = inbound && REQUEST_ID.test(inbound) ? inbound : crypto.randomUUID()
  ;(req as any).id = requestId
  res.setHeader('X-Request-ID', requestId)

  if (SKIPPED_PATHS.has(req.path)) return next()

  const started = process.hrtime.bigint()
  const stats: RequestStats = { requestId, dbMs: 0, dbQueries: 0 }
  let logged = false

  const done = () => {
    if (logged) return
    logged = true
    const durationMs = Number(process.hrtime.bigint() - started) / 1e6
    const entry = {
      requestId,
      method: req.method,
      route: routePattern(req),
      status: res.writableFinished ? res.statusCode : 499,
      durationMs: Math.round(durationMs),
      dbMs: Math.round(stats.dbMs),
      dbQueries: stats.dbQueries,
    }
    if (res.statusCode >= 500 || durationMs >= SLOW_REQUEST_MS) logger.warn('http_request', entry)
    else logger.info('http_request', entry)
  }
  res.once('finish', done)
  res.once('close', done)

  store.run(stats, next)
}

/**
 * Attributes Prisma time to the request that caused it. `$use` runs inside the
 * caller's async context, so the store above is visible here; work started
 * outside a request (jobs, timers) simply has no store and is not counted.
 * Slow queries log the model and operation only, never their arguments.
 */
const instrumented = new WeakSet<object>()

export function instrumentPrisma(client: { $use?: (mw: any) => void }) {
  if (typeof client.$use !== 'function' || instrumented.has(client)) return
  instrumented.add(client)
  client.$use(async (params: { model?: string; action: string }, next: (p: unknown) => Promise<unknown>) => {
    const started = process.hrtime.bigint()
    try {
      return await next(params)
    } finally {
      const ms = Number(process.hrtime.bigint() - started) / 1e6
      const stats = store.getStore()
      if (stats) {
        stats.dbMs += ms
        stats.dbQueries += 1
      }
      if (ms >= SLOW_QUERY_MS) {
        logger.warn('slow_query', {
          model: params.model ?? 'raw',
          action: params.action,
          durationMs: Math.round(ms),
          requestId: stats?.requestId ?? null,
        })
      }
    }
  })
}
