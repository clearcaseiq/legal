/**
 * Server push for attorney workspaces and claimant dashboards (socket.io).
 *
 * Browsers connect to `/v1/realtime` so the socket rides the same nginx `/v1/`
 * route as the REST API. Each connection authenticates with the same JWT the
 * REST calls carry and is placed in rooms:
 *   - `user:<userId>` for everyone (claimant pushes)
 *   - `attorney:<attorneyId>` when the user is an attorney
 *   - `firm:<lawFirmId>` for attorneys and active firm members alike
 *
 * With more than one API instance behind the load balancer, an event raised on
 * one instance must reach sockets held by the other. In production that relay
 * runs over the shared Postgres database (LISTEN/NOTIFY), or over Redis when
 * `REDIS_URL` is set; see `connectBackplane`. Local dev stays instance-local.
 *
 * Emitting is fire-and-forget: a push is a hint to refresh, never the source of
 * truth, so a failure here must never fail the request that triggered it.
 */
import type { Server as HttpServer } from 'http'
import { AsyncLocalStorage } from 'async_hooks'
import { Server } from 'socket.io'
import { createAdapter as createRedisAdapter } from '@socket.io/redis-adapter'
import { createAdapter as createPostgresAdapter } from '@socket.io/postgres-adapter'
import { Pool, type PoolConfig } from 'pg'
import { createClient } from 'redis'
import { resolveSession } from './auth'
import { prisma } from './prisma'
import { logger } from './logger'
import { canWorkCaseAssistance } from './specialist-access'

/** Everyone who works the Case Assistance queue: specialists and admins. */
const CASE_ASSISTANCE_ROOM = 'case-assistance'

export const REALTIME_PATH = '/v1/realtime'

export type LeadClaimedEvent = {
  assessmentId: string
  leadId: string | null
}

export type LeadDecidedEvent = {
  assessmentId: string
  leadId: string | null
  decision: 'accept' | 'reject'
}

export type LeadNewEvent = {
  assessmentId: string
  leadId: string | null
  introductionId: string | null
}

/** Something on a claimant's case changed (signature request, notification, …). */
export type CaseUpdatedEvent = {
  assessmentId: string | null
  kind: string
}

/** A notification row was written for this user; the bell should refetch. */
export type NotificationNewEvent = {
  kind: string | null
}

/** A chat message was written in this room; message bells and threads refetch. */
export type MessageNewEvent = {
  chatRoomId: string
  senderType: string | null
}

let io: Server | null = null

function allowedOrigins(): string[] {
  return String(process.env.CORS_ORIGINS || process.env.WEB_URL || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean)
}

export function initRealtime(httpServer: HttpServer): Server {
  if (io) return io
  const isProduction = process.env.NODE_ENV === 'production'
  const origins = allowedOrigins()

  io = new Server(httpServer, {
    path: REALTIME_PATH,
    serveClient: false,
    cors: {
      origin: (origin, callback) => {
        if (!origin || !isProduction) return callback(null, true)
        callback(null, origins.includes(origin))
      },
      credentials: true,
    },
  })

  io.use(async (socket, next) => {
    try {
      const token = typeof socket.handshake.auth?.token === 'string' ? socket.handshake.auth.token : ''
      if (!token) return next(new Error('unauthorized'))
      const session = await resolveSession(token)
      if (!session.ok) return next(new Error('unauthorized'))
      const user = session.user
      socket.data.userId = user.id
      socket.data.email = user.email
      socket.data.caseAssistance = canWorkCaseAssistance(user)
      next()
    } catch {
      next(new Error('unauthorized'))
    }
  })

  io.on('connection', async (socket) => {
    const userId: string = socket.data.userId
    const email: string | null = socket.data.email ?? null
    try {
      const [attorney, member] = await Promise.all([
        email
          ? prisma.attorney.findFirst({
              where: { email: { equals: email, mode: 'insensitive' } },
              select: { id: true, lawFirmId: true },
            })
          : Promise.resolve(null),
        (prisma as any).firmMember.findFirst({
          where: { userId, status: 'active' },
          select: { lawFirmId: true },
        }) as Promise<{ lawFirmId: string | null } | null>,
      ])
      const rooms = [`user:${userId}`]
      if (attorney) rooms.push(`attorney:${attorney.id}`)
      const firmId = attorney?.lawFirmId ?? member?.lawFirmId ?? null
      if (firmId) rooms.push(`firm:${firmId}`)
      if (socket.data.caseAssistance) rooms.push(CASE_ASSISTANCE_ROOM)
      await socket.join(rooms)
    } catch (err) {
      logger.warn('Realtime room join failed', { userId, error: (err as Error).message })
    }
  })

  connectBackplane(isProduction)
  pushOnWrites()
  logger.info(`Realtime socket server listening on ${REALTIME_PATH}`)
  return io
}

let pgPool: Pool | null = null

/**
 * Relay events between API instances. Production runs two hosts behind the
 * load balancer, so without a backplane a push raised on one host never reaches
 * a browser connected to the other, and live updates work about half the time.
 *
 * Redis when `REDIS_URL` is set; otherwise Postgres LISTEN/NOTIFY over the
 * database every instance already shares. `REALTIME_BACKPLANE=none` turns it
 * off, and `=postgres` turns it on outside production. A backplane that cannot
 * connect leaves events instance-local rather than failing startup.
 */
function connectBackplane(isProduction: boolean): void {
  const mode = String(process.env.REALTIME_BACKPLANE || '').trim().toLowerCase()
  if (mode === 'none') return

  const redisUrl = process.env.REDIS_URL?.trim()
  if (redisUrl) {
    const pub = createClient({ url: redisUrl })
    const sub = pub.duplicate()
    pub.on('error', (err) => logger.warn('Realtime Redis publisher error', { error: err.message }))
    sub.on('error', (err) => logger.warn('Realtime Redis subscriber error', { error: err.message }))
    Promise.all([pub.connect(), sub.connect()])
      .then(() => {
        io?.adapter(createRedisAdapter(pub, sub))
        logger.info('Realtime Redis adapter connected')
      })
      .catch((err: Error) => {
        logger.error('Realtime Redis adapter failed to connect; events stay instance-local', { error: err.message })
      })
    return
  }

  const databaseUrl = process.env.DATABASE_URL?.trim() || ''
  if (!/^postgres(ql)?:\/\//i.test(databaseUrl) || (!isProduction && mode !== 'postgres')) return

  const pool = new Pool({ ...pgConfigFromPrismaUrl(databaseUrl), max: 3 })
  pool.on('error', (err) => logger.warn('Realtime Postgres pool error', { error: err.message }))
  pool
    .query('SELECT 1')
    .then(() => {
      if (!io) return pool.end()
      pgPool = pool
      io.adapter(
        createPostgresAdapter(pool, {
          errorHandler: (err) => logger.warn('Realtime Postgres adapter error', { error: err.message }),
        }),
      )
      logger.info('Realtime Postgres adapter connected')
    })
    .catch((err: Error) => {
      logger.error('Realtime Postgres adapter failed to connect; events stay instance-local', { error: err.message })
      void pool.end().catch(() => undefined)
    })
}

/** Prisma-only URL parameters that `pg` would otherwise pass to the server. */
const PRISMA_URL_PARAMS = [
  'schema',
  'connection_limit',
  'pool_timeout',
  'pgbouncer',
  'statement_cache_size',
  'socket_timeout',
  'connect_timeout',
  'sslmode',
  'sslaccept',
  'sslcert',
  'sslidentity',
  'sslpassword',
]

/**
 * `pg` settings equivalent to how Prisma reads the same `DATABASE_URL`. TLS
 * follows Prisma's defaults: RDS enforces it and Prisma negotiates it without
 * checking the CA unless `sslmode=verify-full`, whereas `pg` would connect in
 * plaintext (refused) or verify against a CA bundle it does not carry.
 */
export function pgConfigFromPrismaUrl(databaseUrl: string): PoolConfig {
  const url = new URL(databaseUrl)
  const sslmode = (url.searchParams.get('sslmode') || '').toLowerCase()
  const schema = url.searchParams.get('schema')
  for (const key of PRISMA_URL_PARAMS) url.searchParams.delete(key)
  const local = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname)
  const ssl =
    sslmode === 'disable' || (local && !sslmode)
      ? false
      : sslmode === 'verify-full'
        ? true
        : { rejectUnauthorized: false }
  return {
    connectionString: url.toString(),
    ssl,
    ...(schema && schema !== 'public' ? { options: `-c search_path=${schema}` } : {}),
  }
}

/**
 * Notifications and chat messages are written from dozens of call sites across
 * two notification tables, so the push hangs off the write itself rather than
 * each caller: a new path cannot forget it.
 */
function pushOnWrites(): void {
  const client = prisma as any
  if (typeof client.$use !== 'function') return
  client.$use(async (params: any, next: (p: any) => Promise<any>) => {
    const result = await next(params)
    if (params.action === 'create' && result) {
      if (params.model === 'PlatformNotificationEvent') {
        emitNotificationNew(
          { userId: result.userId, attorneyId: result.role === 'attorney' ? result.attorneyId : null },
          { kind: result.eventType ?? null },
        )
      } else if (params.model === 'Notification') {
        emitNotificationNew({ userId: result.userId }, { kind: result.type ?? null })
      } else if (params.model === 'Message') {
        void emitMessageNew({ chatRoomId: result.chatRoomId, senderType: result.senderType ?? null })
      }
    }
    if (params.model === 'NegotiationEvent' && TASK_WRITE_ACTIONS.has(params.action)) {
      const assessmentId = result?.assessmentId ?? params.args?.where?.assessmentId ?? params.args?.data?.assessmentId
      if (typeof assessmentId === 'string') void emitNegotiationUpdated(assessmentId)
    }
    if (!readRequest.getStore() && CASE_CHANGE_MODELS[params.model] && TASK_WRITE_ACTIONS.has(params.action)) {
      const key = caseKeyOf(CASE_CHANGE_MODELS[params.model], result, params.args)
      if (key) queueCaseChanged(key, params.model)
    }
    if (!tasksListSync.getStore() && params.model === 'CaseTask' && TASK_WRITE_ACTIONS.has(params.action)) {
      const assessmentId = result?.assessmentId ?? params.args?.where?.assessmentId ?? params.args?.data?.assessmentId
      if (typeof assessmentId === 'string') void emitTasksUpdated(assessmentId)
    }
    if (!tasksListSync.getStore() && params.model === 'CaseWorkflowItem' && TASK_WRITE_ACTIONS.has(params.action)) {
      const caseWorkflowId = result?.caseWorkflowId ?? params.args?.where?.caseWorkflowId
      if (typeof caseWorkflowId === 'string') {
        void client.caseWorkflow
          .findUnique({ where: { id: caseWorkflowId }, select: { assessmentId: true } })
          .then((wf: { assessmentId: string } | null) => wf && emitTasksUpdated(wf.assessmentId))
          .catch(() => undefined)
      }
    }
    return result
  })
}

const TASK_WRITE_ACTIONS = new Set(['create', 'update', 'upsert', 'delete', 'createMany', 'updateMany', 'deleteMany'])

/**
 * Writes made while serving a GET (list syncs, lazy backfills, view stamps)
 * never push `case:changed`: the open page would refetch, the refetch would
 * write again, and the tab would never settle.
 */
const readRequest = new AsyncLocalStorage<true>()

export function realtimeRequestContext(req: { method?: string }, _res: unknown, next: () => void): void {
  if (req.method === 'GET' || req.method === 'HEAD') readRequest.run(true, next)
  else next()
}

type CaseKeyField = 'assessmentId' | 'leadId' | 'id'

/**
 * Case data an attorney's open workspace shows, and the field on each model
 * that names the case. `id` means the row is the assessment itself. Tasks and
 * negotiation events have their own events and are not listed.
 */
const CASE_CHANGE_MODELS: Record<string, { field: CaseKeyField; lead?: boolean }> = {
  Assessment: { field: 'id' },
  LeadSubmission: { field: 'assessmentId' },
  EvidenceFile: { field: 'assessmentId' },
  DocumentFinding: { field: 'assessmentId' },
  InsuranceDetail: { field: 'assessmentId' },
  InsuranceCorrespondence: { field: 'assessmentId' },
  InsuranceDocument: { field: 'assessmentId' },
  LienHolder: { field: 'assessmentId' },
  CaseExpense: { field: 'assessmentId' },
  DamageItem: { field: 'assessmentId' },
  LiabilityRecord: { field: 'assessmentId' },
  LiabilityDefendant: { field: 'assessmentId' },
  LiabilityEvidenceItem: { field: 'assessmentId' },
  ImpactStatement: { field: 'assessmentId' },
  MedicalTreatmentEntry: { field: 'assessmentId' },
  MedicalCaseRecord: { field: 'assessmentId' },
  CaseNote: { field: 'assessmentId' },
  CaseQuestionAnswer: { field: 'assessmentId' },
  Appointment: { field: 'assessmentId' },
  Consent: { field: 'assessmentId' },
  DemandLetter: { field: 'assessmentId' },
  DemandPackage: { field: 'assessmentId' },
  SignatureEnvelope: { field: 'assessmentId' },
  RetainerAgreement: { field: 'assessmentId' },
  TimeEntry: { field: 'assessmentId' },
  BillingInvoice: { field: 'assessmentId' },
  BillingPayment: { field: 'assessmentId' },
  SettlementStatement: { field: 'assessmentId' },
  DocumentRequest: { field: 'leadId', lead: true },
  CaseLetter: { field: 'leadId', lead: true },
  CaseContact: { field: 'leadId', lead: true },
  DocumentEnvelope: { field: 'leadId', lead: true },
}

type CaseKey = { assessmentId: string } | { leadId: string }

function caseKeyOf(spec: { field: CaseKeyField; lead?: boolean }, result: any, args: any): CaseKey | null {
  const pick = (v: unknown) => (typeof v === 'string' && v ? v : null)
  const value =
    pick(result?.[spec.field]) ??
    pick(args?.where?.[spec.field]) ??
    pick(args?.data?.[spec.field]) ??
    pick(args?.create?.[spec.field])
  if (!value) return null
  return spec.lead ? { leadId: value } : { assessmentId: value }
}

export type CaseChangedEvent = {
  assessmentId: string
  leadId: string
  /** Prisma models written, e.g. ['EvidenceFile', 'DocumentFinding']. */
  kinds: string[]
}

const CASE_CHANGED_FLUSH_MS = 750
const pendingCaseChanges = new Map<string, { key: CaseKey; kinds: Set<string> }>()
let caseChangedTimer: ReturnType<typeof setTimeout> | null = null

/** Coalesce a burst of writes on one case (an upload, its OCR, its findings) into one push. */
function queueCaseChanged(key: CaseKey, kind: string): void {
  if (!io) return
  const id = 'assessmentId' in key ? `a:${key.assessmentId}` : `l:${key.leadId}`
  const entry = pendingCaseChanges.get(id) ?? { key, kinds: new Set<string>() }
  entry.kinds.add(kind)
  pendingCaseChanges.set(id, entry)
  if (!caseChangedTimer) {
    caseChangedTimer = setTimeout(() => {
      caseChangedTimer = null
      const batch = [...pendingCaseChanges.values()]
      pendingCaseChanges.clear()
      for (const entry of batch) void emitCaseChanged(entry.key, [...entry.kinds])
    }, CASE_CHANGED_FLUSH_MS)
    caseChangedTimer.unref?.()
  }
}

async function emitCaseChanged(key: CaseKey, kinds: string[]): Promise<void> {
  if (!io) return
  try {
    const lead = await prisma.leadSubmission.findFirst({
      where: 'assessmentId' in key ? { assessmentId: key.assessmentId } : { id: key.leadId },
      select: { id: true, assessmentId: true, assignedAttorneyId: true, assignedAttorney: { select: { lawFirmId: true } } },
    })
    if (!lead?.assessmentId) return
    const rooms = [
      lead.assignedAttorneyId ? `attorney:${lead.assignedAttorneyId}` : null,
      lead.assignedAttorney?.lawFirmId ? `firm:${lead.assignedAttorney.lawFirmId}` : null,
    ].filter((r): r is string => Boolean(r))
    if (rooms.length) {
      io.to(rooms).emit('case:changed', { assessmentId: lead.assessmentId, leadId: lead.id, kinds } satisfies CaseChangedEvent)
    }
  } catch (err) {
    logger.warn('Realtime case:changed emit failed', { error: (err as Error).message })
  }
}

/**
 * GET /tasks (and the workflow list) sync assignments and auto-complete rows
 * before responding. Those writes are already in the response. Pushing
 * `tasks:updated` for them makes the open page fetch the list again, the next
 * fetch writes again, and the tab never stops.
 */
const tasksListSync = new AsyncLocalStorage<true>()

export function suppressTasksRealtime<T>(fn: () => Promise<T>): Promise<T> {
  return tasksListSync.run(true, fn)
}

export type TasksUpdatedEvent = {
  assessmentId: string
  leadId: string | null
}

/**
 * A task on this case changed (a paralegal completing one, say). Pushed to the
 * firm and the assigned attorney so open task lists refetch without a reload.
 */
export async function emitTasksUpdated(assessmentId: string): Promise<void> {
  if (!io) return
  try {
    const lead = await prisma.leadSubmission.findFirst({
      where: { assessmentId },
      select: { id: true, assignedAttorneyId: true, assignedAttorney: { select: { lawFirmId: true } } },
    })
    if (!lead) return
    const rooms = [
      lead.assignedAttorneyId ? `attorney:${lead.assignedAttorneyId}` : null,
      lead.assignedAttorney?.lawFirmId ? `firm:${lead.assignedAttorney.lawFirmId}` : null,
    ].filter((r): r is string => Boolean(r))
    if (rooms.length) io.to(rooms).emit('tasks:updated', { assessmentId, leadId: lead.id } satisfies TasksUpdatedEvent)
  } catch (err) {
    logger.warn('Realtime tasks:updated emit failed', { assessmentId, error: (err as Error).message })
  }
}

export type NegotiationUpdatedEvent = {
  assessmentId: string
  leadId: string | null
}

/**
 * An offer, counter or the client's decision on one changed. Pushed to both
 * sides: the attorney's Negotiation tab and the claimant's decision card.
 */
export async function emitNegotiationUpdated(assessmentId: string): Promise<void> {
  if (!io) return
  try {
    const assessment = await prisma.assessment.findUnique({
      where: { id: assessmentId },
      select: {
        userId: true,
        leadSubmission: {
          select: { id: true, assignedAttorneyId: true, assignedAttorney: { select: { lawFirmId: true } } },
        },
      },
    })
    if (!assessment) return
    const lead = assessment.leadSubmission
    const rooms = [
      assessment.userId ? `user:${assessment.userId}` : null,
      lead?.assignedAttorneyId ? `attorney:${lead.assignedAttorneyId}` : null,
      lead?.assignedAttorney?.lawFirmId ? `firm:${lead.assignedAttorney.lawFirmId}` : null,
    ].filter((r): r is string => Boolean(r))
    if (rooms.length) {
      io.to(rooms).emit('negotiation:updated', { assessmentId, leadId: lead?.id ?? null } satisfies NegotiationUpdatedEvent)
    }
  } catch (err) {
    logger.warn('Realtime negotiation:updated emit failed', { assessmentId, error: (err as Error).message })
  }
}

export function emitNotificationNew(
  recipient: { userId?: string | null; attorneyId?: string | null },
  event: NotificationNewEvent,
): void {
  if (!io) return
  const rooms = [
    ...(recipient.userId ? [`user:${recipient.userId}`] : []),
    ...(recipient.attorneyId ? [`attorney:${recipient.attorneyId}`] : []),
  ]
  if (!rooms.length) return
  try {
    io.to(rooms).emit('notification:new', event)
  } catch (err) {
    logger.warn('Realtime notification:new emit failed', { error: (err as Error).message })
  }
}

/** Push to both sides of the conversation, plus the attorney's firm for shared inboxes. */
export async function emitMessageNew(event: MessageNewEvent): Promise<void> {
  if (!io || !event.chatRoomId) return
  try {
    const room = await prisma.chatRoom.findUnique({
      where: { id: event.chatRoomId },
      select: { userId: true, attorneyId: true, attorney: { select: { lawFirmId: true } } },
    })
    if (!room) return
    const rooms = [`user:${room.userId}`, `attorney:${room.attorneyId}`]
    if (room.attorney?.lawFirmId) rooms.push(`firm:${room.attorney.lawFirmId}`)
    io.to(rooms).emit('message:new', event)
  } catch (err) {
    logger.warn('Realtime message:new emit failed', { chatRoomId: event.chatRoomId, error: (err as Error).message })
  }
}

/**
 * Drop open sockets so the HTTP server can finish closing. `io.close()` is not
 * used because it also closes the underlying HTTP server, which shutdown owns.
 */
export async function closeRealtime(): Promise<void> {
  if (!io) return
  const server = io
  io = null
  server.disconnectSockets(true)
  const pool = pgPool
  pgPool = null
  if (pool) {
    // The Postgres adapter holds a pooled client for LISTEN until its namespace
    // adapter closes, and pool.end() waits for it, so close them first.
    for (const nsp of ((server as any)._nsps?.values?.() ?? []) as Iterable<{ adapter: { close: () => unknown } }>) {
      await Promise.resolve(nsp.adapter.close()).catch(() => undefined)
    }
    await pool.end().catch(() => undefined)
  }
}

/**
 * Tell every attorney (and their firm) whose offer on this case was just closed
 * that the case is gone, so their New Matches list drops it immediately.
 */
export function emitLeadClaimed(
  event: LeadClaimedEvent,
  recipients: { attorneyIds: string[]; lawFirmIds: string[] },
): void {
  if (!io) return
  const rooms = [
    ...new Set([
      ...recipients.attorneyIds.map((id) => `attorney:${id}`),
      ...recipients.lawFirmIds.map((id) => `firm:${id}`),
    ]),
  ]
  if (!rooms.length) return
  try {
    io.to(rooms).emit('lead:claimed', event)
  } catch (err) {
    logger.warn('Realtime lead:claimed emit failed', { assessmentId: event.assessmentId, error: (err as Error).message })
  }
}

export type ClientUpdatedEvent = {
  assessmentId: string
  leadId: string | null
}

/**
 * A claimant's contact details changed (staff edit, admin edit, or the claimant
 * correcting their own profile). Pushed to the case's attorney and firm so open
 * case headers, contact cards and send dialogs refetch, and to the claimant so
 * their own open dashboard does too.
 */
export async function emitClientUpdated(assessmentId: string): Promise<void> {
  if (!io) return
  try {
    const assessment = await prisma.assessment.findUnique({
      where: { id: assessmentId },
      select: {
        userId: true,
        leadSubmission: {
          select: { id: true, assignedAttorneyId: true, assignedAttorney: { select: { lawFirmId: true } } },
        },
      },
    })
    if (!assessment) return
    const lead = assessment.leadSubmission
    const rooms = [
      lead?.assignedAttorneyId ? `attorney:${lead.assignedAttorneyId}` : null,
      lead?.assignedAttorney?.lawFirmId ? `firm:${lead.assignedAttorney.lawFirmId}` : null,
    ].filter((r): r is string => Boolean(r))
    if (rooms.length) {
      io.to(rooms).emit('client:updated', { assessmentId, leadId: lead?.id ?? null } satisfies ClientUpdatedEvent)
    }
    if (assessment.userId) emitCaseUpdated(assessment.userId, { assessmentId, kind: 'contact' })
  } catch (err) {
    logger.warn('Realtime client:updated emit failed', { assessmentId, error: (err as Error).message })
  }
}

/**
 * Tell the attorney who just accepted or declined a case, and their firm, so
 * their other sessions (web after deciding on mobile, a second tab, a
 * colleague's view) move the case without a reload.
 */
export async function emitLeadDecided(attorneyId: string, event: LeadDecidedEvent): Promise<void> {
  if (!io) return
  try {
    const attorney = await prisma.attorney.findUnique({
      where: { id: attorneyId },
      select: { lawFirmId: true },
    })
    const rooms = [`attorney:${attorneyId}`]
    if (attorney?.lawFirmId) rooms.push(`firm:${attorney.lawFirmId}`)
    io.to(rooms).emit('lead:decided', event)
  } catch (err) {
    logger.warn('Realtime lead:decided emit failed', { attorneyId, assessmentId: event.assessmentId, error: (err as Error).message })
  }
}

/**
 * Tell a claimant their case changed, so an open dashboard and notification
 * bell refetch instead of waiting for a manual refresh.
 */
export function emitCaseUpdated(userId: string, event: CaseUpdatedEvent): void {
  if (!io || !userId) return
  try {
    io.to(`user:${userId}`).emit('case:updated', event)
  } catch (err) {
    logger.warn('Realtime case:updated emit failed', { userId, kind: event.kind, error: (err as Error).message })
  }
}

/** `emitCaseUpdated` for the claimant who owns the case behind a lead. */
export async function emitCaseUpdatedForLead(leadId: string, kind: string): Promise<void> {
  if (!io || !leadId) return
  try {
    const lead = await prisma.leadSubmission.findUnique({
      where: { id: leadId },
      select: { assessmentId: true, assessment: { select: { userId: true } } },
    })
    const userId = lead?.assessment?.userId
    if (userId) emitCaseUpdated(userId, { assessmentId: lead?.assessmentId ?? null, kind })
  } catch (err) {
    logger.warn('Realtime case:updated lookup failed', { leadId, kind, error: (err as Error).message })
  }
}

/**
 * Tell an attorney (and their firm) that a case was just offered to them, so an
 * open New Matches list pulls it in without waiting for the notification poll.
 */
export async function emitLeadNew(attorneyId: string, event: LeadNewEvent): Promise<void> {
  if (!io) return
  try {
    const attorney = await prisma.attorney.findUnique({
      where: { id: attorneyId },
      select: { lawFirmId: true },
    })
    const rooms = [`attorney:${attorneyId}`]
    if (attorney?.lawFirmId) rooms.push(`firm:${attorney.lawFirmId}`)
    io.to(rooms).emit('lead:new', event)
  } catch (err) {
    logger.warn('Realtime lead:new emit failed', { attorneyId, assessmentId: event.assessmentId, error: (err as Error).message })
  }
}

export type AttorneyVerifiedEvent = {
  attorneyId: string
  isVerified: boolean
  isActive: boolean
}

/**
 * Tell an attorney and everyone on their firm that an admin changed the
 * attorney's verification or active status, so Team & Roles and the dashboard
 * verification banner update without a refresh.
 */
export async function emitAttorneyVerified(event: AttorneyVerifiedEvent): Promise<void> {
  if (!io) return
  try {
    const attorney = await prisma.attorney.findUnique({
      where: { id: event.attorneyId },
      select: { lawFirmId: true },
    })
    const rooms = [`attorney:${event.attorneyId}`]
    if (attorney?.lawFirmId) rooms.push(`firm:${attorney.lawFirmId}`)
    io.to(rooms).emit('attorney:verified', event)
  } catch (err) {
    logger.warn('Realtime attorney:verified emit failed', { attorneyId: event.attorneyId, error: (err as Error).message })
  }
}

/**
 * Tell everyone working the Case Assistance queue that a case just entered it,
 * so the new-arrival popup shows it now instead of on its next poll.
 */
export function emitAssistanceNew(event: { assessmentId: string }): void {
  if (!io) return
  try {
    io.to(CASE_ASSISTANCE_ROOM).emit('assistance:new', event)
  } catch (err) {
    logger.warn('Realtime assistance:new emit failed', { assessmentId: event.assessmentId, error: (err as Error).message })
  }
}
