import { prisma } from './prisma'

const db = prisma as any

export const LEAD_QUALITY_PILOT_KEY = 'ROUTING_FEE_750_PILOT'
export const PILOT_ROUTING_FEE_CENTS = 75_000
export const DISPUTE_WINDOW_DAYS = 30
export const DISPUTE_SLA_HOURS = 72

export function disputeSlaStatus(
  report: { status: string; slaDueAt?: Date | null; resolvedAt?: Date | null },
  now = new Date(),
) {
  const terminal = ['resolved', 'dismissed'].includes(report.status)
  const breached = Boolean(report.slaDueAt && (report.resolvedAt || now).getTime() > report.slaDueAt.getTime())
  return { terminal, breached, overdue: !terminal && breached }
}

export async function isLeadQualityPilotEnabled(lawFirmId: string | null | undefined): Promise<boolean> {
  if (!lawFirmId) return false
  const toggle = await db.featureToggle.findFirst({
    where: {
      key: LEAD_QUALITY_PILOT_KEY,
      scope: 'firm',
      lawFirmId,
      enabled: true,
    },
    select: { id: true },
  })
  return Boolean(toggle)
}

export async function getDisputeEntitlement(attorneyId: string, leadId: string, now = new Date()) {
  const attorney = await db.attorney.findUnique({
    where: { id: attorneyId },
    select: { lawFirmId: true },
  })
  if (!attorney || !(await isLeadQualityPilotEnabled(attorney.lawFirmId))) {
    return { eligible: false as const, code: 'PILOT_DISABLED', message: 'Lead-quality disputes are not enabled for this firm.' }
  }

  const lead = await db.leadSubmission.findFirst({
    where: {
      id: leadId,
      assignedAttorneyId: attorneyId,
      routingLocked: true,
      status: { in: ['accepted', 'contacted', 'consulted', 'retained'] },
    },
    select: { id: true, assessmentId: true },
  })
  if (!lead) {
    return { eligible: false as const, code: 'NOT_ACCEPTED', message: 'Only a case actually accepted by this attorney can be disputed.' }
  }

  const accepted = await db.introduction.findFirst({
    where: { assessmentId: lead.assessmentId, attorneyId, status: 'ACCEPTED' },
    orderBy: { respondedAt: 'desc' },
    select: { respondedAt: true, updatedAt: true },
  })
  const acceptedAt = accepted?.respondedAt || accepted?.updatedAt
  if (!acceptedAt) {
    return { eligible: false as const, code: 'NOT_ACCEPTED', message: 'No accepted offer was found for this case.' }
  }

  const deadline = new Date(acceptedAt.getTime() + DISPUTE_WINDOW_DAYS * 24 * 60 * 60 * 1000)
  if (deadline.getTime() < now.getTime()) {
    return {
      eligible: false as const,
      code: 'WINDOW_EXPIRED',
      message: `The ${DISPUTE_WINDOW_DAYS}-day dispute window has closed.`,
      acceptedAt,
      deadline,
    }
  }

  const payment = await db.platformPayment.findFirst({
    where: {
      attorneyId,
      type: { in: ['routing_fee', 'routing_fee_subscription_credit'] },
      status: { in: ['paid', 'succeeded', 'complete', 'completed', 'no_payment_required', 'applied'] },
      metadata: { contains: `"leadId":"${leadId}"` },
    },
    orderBy: { createdAt: 'desc' },
    select: { id: true, amount: true, type: true, status: true },
  })
  if (!payment) {
    return { eligible: false as const, code: 'NOT_PAID', message: 'No settled routing fee or applied subscription case was found.' }
  }

  return { eligible: true as const, acceptedAt, deadline, payment }
}

export type RevenuePayment = {
  amount: number | null
  status: string
  createdAt: Date
  attorneyId: string
  attorney?: { lawFirmId?: string | null } | null
}

export function buildPilotRevenueReport(rows: RevenuePayment[]) {
  const settled = new Set(['paid', 'succeeded', 'complete', 'completed', 'no_payment_required'])
  const byCohort = new Map<string, { gross: number; refunds: number; skipped: number; attorneys: Set<string>; paidByAttorney: Map<string, number> }>()
  let gross = 0
  let refunds = 0
  let skipped = 0
  const paidByAttorney = new Map<string, number>()

  for (const row of rows) {
    const status = String(row.status || '').toLowerCase()
    const amount = Number(row.amount || 0)
    const cohort = row.createdAt.toISOString().slice(0, 7)
    const bucket = byCohort.get(cohort) || {
      gross: 0,
      refunds: 0,
      skipped: 0,
      attorneys: new Set<string>(),
      paidByAttorney: new Map<string, number>(),
    }
    bucket.attorneys.add(row.attorneyId)
    if (settled.has(status)) {
      gross += amount
      bucket.gross += amount
      paidByAttorney.set(row.attorneyId, (paidByAttorney.get(row.attorneyId) || 0) + 1)
      bucket.paidByAttorney.set(row.attorneyId, (bucket.paidByAttorney.get(row.attorneyId) || 0) + 1)
    } else if (status === 'refunded' || status === 'partially_refunded') {
      gross += amount
      refunds += amount
      bucket.gross += amount
      bucket.refunds += amount
      paidByAttorney.set(row.attorneyId, (paidByAttorney.get(row.attorneyId) || 0) + 1)
      bucket.paidByAttorney.set(row.attorneyId, (bucket.paidByAttorney.get(row.attorneyId) || 0) + 1)
    } else if (status.startsWith('skipped')) {
      skipped += 1
      bucket.skipped += 1
    }
    byCohort.set(cohort, bucket)
  }

  const repeatAttorneys = [...paidByAttorney.values()].filter((count) => count > 1).length
  return {
    gross,
    refunds,
    net: gross - refunds,
    skipped,
    paidCount: [...paidByAttorney.values()].reduce((sum, count) => sum + count, 0),
    repeatAttorneys,
    repeatRate: paidByAttorney.size ? repeatAttorneys / paidByAttorney.size : 0,
    cohorts: [...byCohort.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([cohort, value]) => ({
        cohort,
        gross: value.gross,
        refunds: value.refunds,
        net: value.gross - value.refunds,
        skipped: value.skipped,
        attorneys: value.attorneys.size,
        repeatAttorneys: [...value.paidByAttorney.values()].filter((count) => count > 1).length,
      })),
  }
}
