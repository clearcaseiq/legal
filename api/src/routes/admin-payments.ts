/**
 * Admin view of what attorneys have paid the platform.
 *
 * Reads `platform_payments`, which is the only record of attorney → ClearCaseIQ
 * money (routing fees, subscriptions, lead credits). Until now it was surfaced
 * only to the attorney who paid and to their firm, so nobody could see revenue
 * across the marketplace without querying the database by hand.
 */
import { Router, type Router as ExpressRouter } from 'express'
import { logger } from '../lib/logger'
import { authMiddleware, AuthRequest } from '../lib/auth'
import { adminMiddleware, requireAdminCapability } from '../lib/admin-access'
import { parsePagination, paginated } from '../lib/pagination'
import { writeAdminAudit } from '../lib/admin-audit'
// Deliberately the typed client rather than the `prismaAny` escape hatch the
// other admin routes use. This endpoint shipped selecting `Attorney.firmName`,
// a field that does not exist on that model, and every request 500ed until it
// was found by hand — `prismaAny` is what let a name the client would have
// rejected reach production.
import { prisma } from '../lib/prisma'
import type { Prisma } from '@prisma/client'
import { reconcilePlatformPaymentRows } from './payments'
import { ENV } from '../env'
import { z } from 'zod'
import { creditRoutingFeeSubscriptionCase, refundRoutingFeeCard } from '../lib/routing-fee'
import {
  buildPilotRevenueReport,
  disputeSlaStatus,
  LEAD_QUALITY_PILOT_KEY,
} from '../lib/lead-quality-disputes'
import { loadAcquisitionFunnel } from '../lib/acquisition-funnel'
import { getRoutingFeePilot, setRoutingFeePilotFirm } from '../lib/routing-fee-pilot'
import { deliverDirectNotification } from '../lib/platform-notifications'

const router: ExpressRouter = Router()

const resolveDisputeSchema = z.object({
  resolution: z.enum(['refund', 'credit', 'deny']),
  notes: z.string().trim().min(3).max(2000),
})

router.get(
  '/quality-disputes',
  authMiddleware,
  adminMiddleware,
  requireAdminCapability('oversight'),
  async (req: AuthRequest, res) => {
    try {
      const status = typeof req.query.status === 'string' ? req.query.status : ''
      const rows = await prisma.qualityReport.findMany({
        where: status ? { status } : undefined,
        include: {
          lead: { select: { id: true, assessmentId: true, submittedAt: true } },
          resolvedBy: { select: { id: true, email: true } },
        },
        orderBy: [{ slaDueAt: 'asc' }, { createdAt: 'asc' }],
        take: 200,
      })
      const reporterIds = [...new Set(rows.map((row) => row.reportedBy).filter(Boolean))] as string[]
      const reporters = await prisma.attorney.findMany({
        where: { id: { in: reporterIds } },
        select: { id: true, name: true, email: true, lawFirm: { select: { name: true } } },
      })
      const byId = new Map(reporters.map((attorney) => [attorney.id, attorney]))
      res.json({
        success: true,
        data: rows.map((row) => ({
          ...row,
          reporter: row.reportedBy ? byId.get(row.reportedBy) || null : null,
          sla: disputeSlaStatus(row),
        })),
      })
    } catch (error) {
      logger.error('Failed to list lead-quality disputes', { error })
      res.status(500).json({ error: 'Internal server error' })
    }
  },
)

router.post(
  '/quality-disputes/:reportId/resolve',
  authMiddleware,
  adminMiddleware,
  requireAdminCapability('oversight'),
  async (req: AuthRequest, res) => {
    try {
      const parsed = resolveDisputeSchema.safeParse(req.body)
      if (!parsed.success) return res.status(400).json({ error: 'Invalid resolution', details: parsed.error.flatten() })

      const report = await prisma.qualityReport.findUnique({ where: { id: req.params.reportId } })
      if (!report) return res.status(404).json({ error: 'Dispute not found' })
      if (['resolved', 'dismissed'].includes(report.status)) {
        return res.json({ success: true, data: report, idempotent: true })
      }

      const claimed = await prisma.qualityReport.updateMany({
        where: { id: report.id, status: { in: ['pending', 'investigating'] } },
        data: { status: 'investigating' },
      })
      if (!claimed.count) {
        const current = await prisma.qualityReport.findUnique({ where: { id: report.id } })
        return res.json({ success: true, data: current, idempotent: true })
      }

      const { resolution, notes } = parsed.data
      let refunded = false
      let refundPaymentLink: string | null = null
      if (resolution !== 'deny' && report.reportedBy) {
        const payment = await prisma.platformPayment.findFirst({
          where: {
            attorneyId: report.reportedBy,
            type: { in: ['routing_fee', 'routing_fee_subscription_credit'] },
            metadata: { contains: `"leadId":"${report.leadId}"` },
          },
          orderBy: { createdAt: 'desc' },
        })
        if (resolution === 'credit' && payment?.type !== 'routing_fee_subscription_credit') {
          await prisma.qualityReport.update({ where: { id: report.id }, data: { status: 'pending' } })
          return res.status(409).json({
            error: 'Credit is only available when the disputed case used a subscription case credit; use refund for card payments.',
          })
        }
        if (resolution === 'refund' && payment?.type !== 'routing_fee') {
          await prisma.qualityReport.update({ where: { id: report.id }, data: { status: 'pending' } })
          return res.status(409).json({
            error: 'Refund is only available for a card-paid routing fee; use credit for a subscription case.',
          })
        }
        if (resolution === 'credit') {
          const outcome = await creditRoutingFeeSubscriptionCase(report.reportedBy, report.leadId)
          refunded = outcome.credited || payment?.status === 'released'
        } else {
          const outcome = await refundRoutingFeeCard(report.reportedBy, report.leadId, 'LEAD_QUALITY_REFUND')
          refunded = outcome.refunded || payment?.status === 'refunded'
        }
        if (!refunded) {
          await prisma.qualityReport.update({ where: { id: report.id }, data: { status: 'pending' } })
          return res.status(409).json({ error: 'No refundable routing payment was found.' })
        }
        refundPaymentLink = payment?.stripePaymentIntentId
          ? `https://dashboard.stripe.com/payments/${payment.stripePaymentIntentId}`
          : null
      }

      const resolvedAt = new Date()
      const finalStatus = resolution === 'deny' ? 'dismissed' : 'resolved'
      const updated = await prisma.qualityReport.update({
        where: { id: report.id },
        data: {
          status: finalStatus,
          resolution: notes,
          resolvedResolution: resolution,
          refundPaymentLink,
          resolvedById: req.user?.id || null,
          resolvedAt,
          slaBreachedAt: report.slaDueAt && resolvedAt > report.slaDueAt ? resolvedAt : null,
        },
      })

      await writeAdminAudit(req, {
        action: 'lead_quality_dispute_resolved',
        entityType: 'quality_report',
        entityId: report.id,
        metadata: { resolution, leadId: report.leadId, refunded },
      })

      if (report.reportedBy) {
        const attorney = await prisma.attorney.findUnique({
          where: { id: report.reportedBy },
          select: { id: true, email: true },
        })
        if (attorney?.email) {
          await deliverDirectNotification({
            type: 'email',
            recipient: attorney.email,
            attorneyId: attorney.id,
            role: 'attorney',
            subject: 'Your lead-quality dispute was resolved',
            message: `Resolution: ${resolution}. ${notes}`,
            metadata: { eventType: 'lead_quality.dispute_resolved', reportId: report.id, leadId: report.leadId },
          }).catch((error) => logger.warn('Failed to notify dispute reporter', { error }))
        }
      }

      res.json({ success: true, data: updated, idempotent: false })
    } catch (error) {
      logger.error('Failed to resolve lead-quality dispute', { error })
      res.status(500).json({ error: 'Internal server error' })
    }
  },
)

router.get(
  '/revenue/pilot',
  authMiddleware,
  adminMiddleware,
  requireAdminCapability('oversight'),
  async (_req: AuthRequest, res) => {
    try {
      const rows = await prisma.platformPayment.findMany({
        where: {
          type: 'routing_fee',
          metadata: { contains: LEAD_QUALITY_PILOT_KEY },
        },
        select: {
          amount: true,
          status: true,
          createdAt: true,
          attorneyId: true,
          attorney: { select: { lawFirmId: true } },
        },
        orderBy: { createdAt: 'asc' },
      })
      res.json({ success: true, data: buildPilotRevenueReport(rows) })
    } catch (error) {
      logger.error('Failed to build pilot revenue report', { error })
      res.status(500).json({ error: 'Internal server error' })
    }
  },
)

router.get(
  '/revenue/funnel',
  authMiddleware,
  adminMiddleware,
  requireAdminCapability('oversight'),
  async (req: AuthRequest, res) => {
    const raw = req.query.days
    const days = raw == null || raw === '' ? 90 : Number(raw)
    if (!Number.isInteger(days) || days < 0 || days > 3650) {
      return res.status(400).json({ error: 'days must be an integer from 0 to 3650' })
    }
    try {
      const pilot = await getRoutingFeePilot()
      const data = await loadAcquisitionFunnel(days, pilot.lawFirmId)
      res.json({ success: true, data: { ...data, pilot } })
    } catch (error) {
      logger.error('Failed to build acquisition funnel', { error })
      res.status(500).json({ error: 'Internal server error' })
    }
  },
)

router.post(
  '/revenue/pilot-firm',
  authMiddleware,
  adminMiddleware,
  requireAdminCapability('config'),
  async (req: AuthRequest, res) => {
    const lawFirmId = typeof req.body?.lawFirmId === 'string' ? req.body.lawFirmId.trim() : ''
    if (!lawFirmId) return res.status(400).json({ error: 'lawFirmId is required' })
    try {
      const pilot = await setRoutingFeePilotFirm(lawFirmId)
      res.json({ success: true, data: pilot })
    } catch (error) {
      if (error instanceof Error && (error as Error & { code?: string }).code === 'FIRM_NOT_FOUND') {
        return res.status(404).json({ error: 'Firm not found' })
      }
      logger.error('Failed to enable the $1 routing-fee pilot', { error })
      res.status(500).json({ error: 'Internal server error' })
    }
  },
)

/**
 * A row's status decides whether it is money. Getting this wrong in either
 * direction misreports revenue, so the mapping is explicit rather than
 * inferred from the amount.
 *
 *  - collected     `paid`: settled through Stripe and confirmed by webhook.
 *  - pending       `checkout_created`: checkout opened, not yet settled.
 *  - abandoned     `expired`: the attorney never completed checkout.
 *  - subscription  `applied` / `subscription_applied`: the case was covered by
 *                  a plan the attorney had already bought. Always amount 0 —
 *                  real revenue, but recognised at subscription purchase, so
 *                  counting it here would bill it twice.
 *  - waived        `skipped_*`: the fee was bypassed because payments were off
 *                  or Stripe was unconfigured. No money was ever taken.
 */
export type PaymentOutcome = 'collected' | 'pending' | 'abandoned' | 'subscription' | 'waived' | 'other'

/**
 * Every spelling Stripe gives a settled checkout. `payment_status` is normally
 * `paid`, but the webhook handler falls back to `completed` when the session
 * carries none, and reconciliation accepts `succeeded` and `complete` as well.
 *
 * This list used to be just `paid`, which quietly understated revenue: a row
 * written from a session reporting any of the other three was classified
 * `other` and left out of the collected total, even though `SETTLED_STATUSES`
 * and the `isPaid` checks in payments.ts both count it as money.
 */
const COLLECTED_STATUSES = ['paid', 'succeeded', 'complete', 'completed']

export function classifyPaymentStatus(status: string | null | undefined): PaymentOutcome {
  const value = String(status || '').toLowerCase()
  if (value.startsWith('skipped')) return 'waived'
  if (COLLECTED_STATUSES.includes(value)) return 'collected'
  if (value === 'checkout_created') return 'pending'
  if (value === 'expired') return 'abandoned'
  if (value === 'applied' || value === 'subscription_applied') return 'subscription'
  return 'other'
}

/** The statuses behind each outcome, kept beside the classifier that reads them. */
const OUTCOME_STATUSES: Record<'collected' | 'pending' | 'abandoned' | 'subscription', string[]> = {
  collected: COLLECTED_STATUSES,
  pending: ['checkout_created'],
  abandoned: ['expired'],
  subscription: ['applied', 'subscription_applied'],
}

const CLASSIFIED_STATUSES = Object.values(OUTCOME_STATUSES).flat()

/**
 * `classifyPaymentStatus` expressed as a database filter.
 *
 * The outcome filter was previously applied to the page after it had been
 * fetched, so asking for "collected" returned however many collected rows
 * happened to fall in the first 50 — next to a total that counted every row
 * matching the *other* filters, and pages that could come back empty. Rows,
 * count, and pager only agree if the filter reaches the query.
 */
export function outcomeWhere(outcome: string): Prisma.PlatformPaymentWhereInput | null {
  if (outcome === 'waived') return { status: { startsWith: 'skipped', mode: 'insensitive' } }

  // Anything the classifier does not recognise, which is also the bucket that
  // catches a new Stripe status nobody has mapped yet.
  if (outcome === 'other') {
    return {
      status: { notIn: CLASSIFIED_STATUSES },
      NOT: { status: { startsWith: 'skipped', mode: 'insensitive' } },
    }
  }

  const statuses = OUTCOME_STATUSES[outcome as keyof typeof OUTCOME_STATUSES]
  return statuses ? { status: { in: statuses } } : null
}

router.get(
  '/payments',
  authMiddleware,
  adminMiddleware,
  requireAdminCapability('oversight'),
  async (req: AuthRequest, res) => {
    try {
      const { search, type, status, outcome, from, to } = req.query
      const { take, skip } = parsePagination(req.query as Record<string, unknown>, {
        defaultLimit: 50,
        maxLimit: 200,
      })

      // Typed rather than `Record<string, any>`: this is the other half of the
      // query that referenced a field Attorney does not have, and only the
      // typed form makes the compiler check it.
      const where: Prisma.PlatformPaymentWhereInput = {}

      const typeFilter = typeof type === 'string' ? type.trim() : ''
      if (typeFilter) where.type = typeFilter

      const statusFilter = typeof status === 'string' ? status.trim() : ''
      if (statusFilter) where.status = statusFilter

      const searchTerm = typeof search === 'string' ? search.trim() : ''
      if (searchTerm) {
        // Firm name is not on Attorney. It lives on the linked LawFirm, and on
        // AttorneyProfile for anyone not attached to a firm record, so a search
        // for a firm has to reach through both or it silently misses half of
        // them.
        where.attorney = {
          OR: [
            { name: { contains: searchTerm, mode: 'insensitive' } },
            { email: { contains: searchTerm, mode: 'insensitive' } },
            { lawFirm: { name: { contains: searchTerm, mode: 'insensitive' } } },
            { attorneyProfile: { firmName: { contains: searchTerm, mode: 'insensitive' } } },
          ],
        }
      }

      const createdAt: Record<string, Date> = {}
      const fromDate = typeof from === 'string' && from ? new Date(from) : null
      const toDate = typeof to === 'string' && to ? new Date(to) : null
      if (fromDate && !Number.isNaN(fromDate.getTime())) createdAt.gte = fromDate
      if (toDate && !Number.isNaN(toDate.getTime())) {
        // An end date is inclusive of that whole day, which is what someone
        // picking "to: 31 Aug" means. Without this a same-day filter is empty.
        toDate.setHours(23, 59, 59, 999)
        createdAt.lte = toDate
      }
      if (Object.keys(createdAt).length) where.createdAt = createdAt

      // Combined with AND so it composes with an explicit `status` filter
      // instead of one silently overwriting the other.
      const outcomeFilter = typeof outcome === 'string' ? outcome.trim() : ''
      const outcomeClause = outcomeFilter ? outcomeWhere(outcomeFilter) : null
      if (outcomeClause) where.AND = [outcomeClause]

      const [rows, total, byStatus, byType] = await Promise.all([
        prisma.platformPayment.findMany({
          where,
          select: {
            id: true,
            type: true,
            amount: true,
            currency: true,
            status: true,
            stripeCheckoutSessionId: true,
            stripePaymentIntentId: true,
            createdAt: true,
            attorney: {
              select: {
                id: true,
                name: true,
                email: true,
                lawFirm: { select: { name: true } },
                attorneyProfile: { select: { firmName: true } },
              },
            },
          },
          orderBy: { createdAt: 'desc' },
          take,
          skip,
        }),
        prisma.platformPayment.count({ where }),
        // Totals are computed over everything matching the filters, not just the
        // page in front of the user — a revenue figure that changed when you
        // turned the page would be worse than no figure.
        prisma.platformPayment.groupBy({
          by: ['status'],
          where,
          _sum: { amount: true },
          _count: { _all: true },
        }),
        prisma.platformPayment.groupBy({
          by: ['type'],
          where,
          _sum: { amount: true },
          _count: { _all: true },
        }),
      ])

      const summary = {
        collected: 0,
        collectedCount: 0,
        pending: 0,
        pendingCount: 0,
        abandonedCount: 0,
        subscriptionCount: 0,
        waivedCount: 0,
        totalCount: total,
      }
      for (const group of byStatus) {
        const amount = Number(group._sum?.amount ?? 0)
        const count = Number(group._count?._all ?? 0)
        switch (classifyPaymentStatus(group.status)) {
          case 'collected':
            summary.collected += amount
            summary.collectedCount += count
            break
          case 'pending':
            summary.pending += amount
            summary.pendingCount += count
            break
          case 'abandoned':
            summary.abandonedCount += count
            break
          case 'subscription':
            summary.subscriptionCount += count
            break
          case 'waived':
            summary.waivedCount += count
            break
          default:
            break
        }
      }

      const data = rows.map((row) => ({
        ...row,
        amount: row.amount == null ? null : Number(row.amount),
        outcome: classifyPaymentStatus(row.status),
        // Flattened back to the shape the console already renders. The firm
        // record wins over the profile's free-text field when both exist.
        attorney: row.attorney
          ? {
              id: row.attorney.id,
              name: row.attorney.name,
              email: row.attorney.email,
              firmName: row.attorney.lawFirm?.name ?? row.attorney.attorneyProfile?.firmName ?? null,
            }
          : null,
      }))

      res.json({
        success: true,
        data,
        summary,
        byType: byType.map((group) => ({
          type: group.type,
          amount: Number(group._sum?.amount ?? 0),
          count: Number(group._count?._all ?? 0),
        })),
        ...paginated(data, total, { take, skip }),
      })
    } catch (error) {
      logger.error('Failed to list platform payments', { error })
      res.status(500).json({ error: 'Internal server error' })
    }
  },
)

/**
 * Ask Stripe about every row that still looks unsettled and correct it.
 *
 * The webhook normally does this. This exists for the case the webhook cannot
 * cover: deliveries missed while the endpoint was down or not yet configured,
 * which leave a genuinely-paid charge reading "Pending" forever and understate
 * revenue by exactly that amount.
 */
router.post(
  '/payments/reconcile',
  authMiddleware,
  adminMiddleware,
  requireAdminCapability('oversight'),
  async (req: AuthRequest, res) => {
    try {
      if (!ENV.STRIPE_SECRET_KEY) {
        return res.status(400).json({
          error: 'Stripe is not configured in this environment, so there is nothing to reconcile against.',
        })
      }

      // Only rows with a checkout session can be looked up in Stripe at all.
      const candidates = await prisma.platformPayment.findMany({
        where: {
          stripeCheckoutSessionId: { not: null },
          status: { notIn: ['paid', 'expired', 'refunded', 'partially_refunded'] },
        },
        orderBy: { createdAt: 'desc' },
        take: 200,
      })

      const before = new Map<string, string>(candidates.map((r: any) => [r.id, String(r.status)]))
      await reconcilePlatformPaymentRows(candidates)

      const changed = candidates.filter((r: any) => before.get(r.id) !== String(r.status))
      const settled = changed.filter((r: any) => r.status === 'paid')
      const expired = changed.filter((r: any) => r.status === 'expired')

      await writeAdminAudit(req, {
        action: 'platform_payments_reconciled',
        entityType: 'platform_payment',
        entityId: 'bulk',
        metadata: {
          examined: candidates.length,
          settled: settled.length,
          expired: expired.length,
          recoveredAmount: settled.reduce((sum: number, r: any) => sum + Number(r.amount ?? 0), 0),
        },
      })

      res.json({
        success: true,
        examined: candidates.length,
        settled: settled.length,
        expired: expired.length,
        recoveredAmount: settled.reduce((sum: number, r: any) => sum + Number(r.amount ?? 0), 0),
      })
    } catch (error) {
      logger.error('Failed to reconcile platform payments', { error })
      res.status(500).json({ error: 'Internal server error' })
    }
  },
)

export default router
