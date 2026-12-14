import { prisma } from './prisma'

/**
 * Platform acquisition funnel for the $1 pilot case fee.
 *
 * Qualified → routed → accepted → paid → retained, plus repeat purchases
 * counted from paid cases. Contribution margin is net routing-fee cash minus
 * an estimated card-processing cost. This report does not enable charging.
 */

const COLLECTED = new Set(['paid', 'succeeded', 'complete', 'completed'])
const SUBSCRIPTION = new Set(['applied', 'subscription_applied'])
const REFUNDED = new Set(['refunded', 'partially_refunded'])
const ACCEPTED_STATUSES = new Set(['accepted', 'contacted', 'consulted', 'retained'])

/** Published US card rate. Not a Stripe balance-transaction fee. */
const STRIPE_PERCENT = 0.029
const STRIPE_FIXED_DOLLARS = 0.3

export type AcquisitionLead = {
  id: string
  status: string
  submittedAt: Date
  routingLocked: boolean
  assignedAttorneyId: string | null
  introductionCount: number
}

export type AcquisitionPayment = {
  attorneyId: string
  leadId: string | null
  amount: number | null
  status: string
  createdAt: Date
}

export type FunnelStage = {
  key: 'qualified' | 'routed' | 'accepted' | 'paid' | 'retained' | 'repeatPurchased'
  label: string
  count: number
  /** Share of the parent stage. Null on the first stage. */
  stepConversion: number | null
  conversionFrom: 'qualified' | 'routed' | 'accepted' | 'paid' | null
  note: string
}

export type AcquisitionCohort = {
  cohort: string
  qualified: number
  routed: number
  accepted: number
  paid: number
  retained: number
  repeatPurchased: number
  collected: number
  refunds: number
  net: number
  contribution: number
}

export type AcquisitionFunnel = {
  windowDays: number
  stages: FunnelStage[]
  retainedUnpaid: number
  subscriptionCovered: number
  waived: number
  collected: number
  refunds: number
  net: number
  estimatedProcessorFees: number
  contribution: number
  /** Null when there is no net cash to divide by. */
  margin: number | null
  processorFeeNote: string
  cohorts: AcquisitionCohort[]
}

export function leadIdFromPaymentMetadata(metadata: string | null | undefined): string | null {
  if (!metadata) return null
  try {
    const parsed = JSON.parse(metadata) as { leadId?: unknown }
    if (typeof parsed?.leadId === 'string' && parsed.leadId.trim()) return parsed.leadId.trim()
  } catch {
    // Some rows store a fragment instead of a JSON object.
  }
  const match = metadata.match(/"leadId":"([^"]+)"/)
  return match?.[1] || null
}

function roundMoney(value: number) {
  return Math.round(value * 100) / 100
}

function processorFee(amount: number) {
  return amount * STRIPE_PERCENT + STRIPE_FIXED_DOLLARS
}

function isCollected(status: string) {
  return COLLECTED.has(status.toLowerCase())
}

function isSubscription(status: string) {
  return SUBSCRIPTION.has(status.toLowerCase())
}

function isRefunded(status: string) {
  return REFUNDED.has(status.toLowerCase())
}

function isSettled(status: string) {
  return isCollected(status) || isSubscription(status)
}

function isAccepted(lead: AcquisitionLead) {
  if (String(lead.status || '').toLowerCase() === 'rejected') return false
  return lead.routingLocked || ACCEPTED_STATUSES.has(String(lead.status || '').toLowerCase())
}

function isRouted(lead: AcquisitionLead) {
  return lead.introductionCount > 0 || isAccepted(lead)
}

type LeadMoney = {
  paid: boolean
  subscription: boolean
  waived: boolean
  collected: number
  refunds: number
  processorFees: number
  paidAt: number | null
  attorneyId: string | null
}

function moneyForLead(rows: AcquisitionPayment[]): LeadMoney {
  const ordered = [...rows].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
  let collected = 0
  let refunds = 0
  let processorFees = 0
  let paid = false
  let subscription = false
  let waived = false
  let paidAt: number | null = null
  let attorneyId: string | null = null

  for (const row of ordered) {
    const status = String(row.status || '')
    const amount = Number(row.amount || 0)
    if (isCollected(status)) {
      collected += amount
      processorFees += processorFee(amount)
      paid = true
      subscription = false
      paidAt = row.createdAt.getTime()
      attorneyId = row.attorneyId
    } else if (isRefunded(status)) {
      refunds += amount
      paid = false
      subscription = false
      paidAt = null
      attorneyId = null
    } else if (isSubscription(status)) {
      paid = true
      subscription = true
      paidAt = row.createdAt.getTime()
      attorneyId = row.attorneyId
    } else if (status.toLowerCase().startsWith('skipped')) {
      waived = true
    }
  }

  return {
    paid,
    subscription: paid && subscription,
    waived: !paid && waived,
    collected: roundMoney(collected),
    refunds: roundMoney(refunds),
    processorFees: roundMoney(processorFees),
    paidAt,
    attorneyId,
  }
}

function earliestSettledAt(byLead: Map<string, AcquisitionPayment[]>, payments: AcquisitionPayment[]) {
  const earliest = new Map<string, number>()
  const mark = (attorneyId: string | null, at: number | null) => {
    if (!attorneyId || at == null) return
    const prev = earliest.get(attorneyId)
    if (prev == null || at < prev) earliest.set(attorneyId, at)
  }
  for (const rows of byLead.values()) {
    const money = moneyForLead(rows)
    if (money.paid) mark(money.attorneyId, money.paidAt)
  }
  for (const row of payments) {
    if (row.leadId || !isSettled(row.status)) continue
    mark(row.attorneyId, row.createdAt.getTime())
  }
  return earliest
}

function rate(part: number, whole: number) {
  return whole > 0 ? part / whole : 0
}

export function buildAcquisitionFunnel(input: {
  leads: AcquisitionLead[]
  payments: AcquisitionPayment[]
  windowDays: number
}): AcquisitionFunnel {
  const byLead = new Map<string, AcquisitionPayment[]>()
  for (const payment of input.payments) {
    if (!payment.leadId) continue
    const list = byLead.get(payment.leadId) || []
    list.push(payment)
    byLead.set(payment.leadId, list)
  }
  const firstSettled = earliestSettledAt(byLead, input.payments)

  let qualified = 0
  let routed = 0
  let accepted = 0
  let paid = 0
  let retained = 0
  let repeatPurchased = 0
  let retainedUnpaid = 0
  let subscriptionCovered = 0
  let waived = 0
  let collected = 0
  let refunds = 0
  let processorFees = 0

  const cohorts = new Map<string, AcquisitionCohort & { processorFees: number }>()

  for (const lead of input.leads) {
    qualified += 1
    const leadRouted = isRouted(lead)
    const leadAccepted = isAccepted(lead)
    const money = moneyForLead(byLead.get(lead.id) || [])
    const leadPaid = leadAccepted && money.paid
    const leadRetained = leadPaid && String(lead.status || '').toLowerCase() === 'retained'
    const attorneyId = money.attorneyId || lead.assignedAttorneyId
    const firstAt = attorneyId ? firstSettled.get(attorneyId) : undefined
    const leadRepeat = Boolean(leadPaid && money.paidAt != null && firstAt != null && money.paidAt > firstAt)
    if (leadRouted) routed += 1
    if (leadAccepted) accepted += 1
    if (leadPaid) paid += 1
    if (leadRetained) retained += 1
    if (leadRepeat) repeatPurchased += 1
    if (!leadPaid && String(lead.status || '').toLowerCase() === 'retained') retainedUnpaid += 1
    if (leadPaid && money.subscription) subscriptionCovered += 1
    if (money.waived) waived += 1
    collected += money.collected
    refunds += money.refunds
    processorFees += money.processorFees

    const cohortKey = lead.submittedAt.toISOString().slice(0, 7)
    const cohort = cohorts.get(cohortKey) || {
      cohort: cohortKey,
      qualified: 0,
      routed: 0,
      accepted: 0,
      paid: 0,
      retained: 0,
      repeatPurchased: 0,
      collected: 0,
      refunds: 0,
      net: 0,
      contribution: 0,
      processorFees: 0,
    }
    cohort.qualified += 1
    if (leadRouted) cohort.routed += 1
    if (leadAccepted) cohort.accepted += 1
    if (leadPaid) cohort.paid += 1
    if (leadRetained) cohort.retained += 1
    if (leadRepeat) cohort.repeatPurchased += 1
    cohort.collected = roundMoney(cohort.collected + money.collected)
    cohort.refunds = roundMoney(cohort.refunds + money.refunds)
    cohort.processorFees = roundMoney(cohort.processorFees + money.processorFees)
    cohort.net = roundMoney(cohort.collected - cohort.refunds)
    cohort.contribution = roundMoney(cohort.net - cohort.processorFees)
    cohorts.set(cohortKey, cohort)
  }

  collected = roundMoney(collected)
  refunds = roundMoney(refunds)
  processorFees = roundMoney(processorFees)
  const net = roundMoney(collected - refunds)
  const contribution = roundMoney(net - processorFees)

  const stages: FunnelStage[] = [
    {
      key: 'qualified',
      label: 'Qualified',
      count: qualified,
      stepConversion: null,
      conversionFrom: null,
      note: 'Submitted for attorney review',
    },
    {
      key: 'routed',
      label: 'Routed',
      count: routed,
      stepConversion: rate(routed, qualified),
      conversionFrom: 'qualified',
      note: 'At least one attorney was introduced',
    },
    {
      key: 'accepted',
      label: 'Accepted',
      count: accepted,
      stepConversion: rate(accepted, routed),
      conversionFrom: 'routed',
      note: 'An attorney accepted the case',
    },
    {
      key: 'paid',
      label: 'Paid',
      count: paid,
      stepConversion: rate(paid, accepted),
      conversionFrom: 'accepted',
      note: 'Routing fee settled, or a subscription case credit was applied',
    },
    {
      key: 'retained',
      label: 'Retained',
      count: retained,
      stepConversion: rate(retained, paid),
      conversionFrom: 'paid',
      note: 'Retainer signed after the fee settled',
    },
    {
      key: 'repeatPurchased',
      label: 'Repeat purchased',
      count: repeatPurchased,
      stepConversion: rate(repeatPurchased, paid),
      conversionFrom: 'paid',
      note: 'A later settled fee from an attorney who already paid once',
    },
  ]

  return {
    windowDays: input.windowDays,
    stages,
    retainedUnpaid,
    subscriptionCovered,
    waived,
    collected,
    refunds,
    net,
    estimatedProcessorFees: processorFees,
    contribution,
    margin: net > 0 ? contribution / net : null,
    processorFeeNote:
      'Card processing is estimated at 2.9% + $0.30 per collected charge. This is not the Stripe balance transaction, and a refund does not reverse the estimate.',
    cohorts: [...cohorts.values()]
      .sort((a, b) => a.cohort.localeCompare(b.cohort))
      .map(({ processorFees: _processorFees, ...cohort }) => cohort),
  }
}

export async function loadAcquisitionFunnel(windowDays: number, lawFirmId?: string | null): Promise<AcquisitionFunnel> {
  const since = windowDays > 0 ? new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000) : null
  const attorneyIds = lawFirmId
    ? (await prisma.attorney.findMany({ where: { lawFirmId }, select: { id: true } })).map((attorney) => attorney.id)
    : null
  const leadWhere = {
    ...(since ? { submittedAt: { gte: since } } : {}),
    ...(attorneyIds
      ? {
          OR: [
            { assignedAttorneyId: { in: attorneyIds } },
            { assessment: { introductions: { some: { attorneyId: { in: attorneyIds } } } } },
          ],
        }
      : {}),
  }
  const [leads, payments] = await Promise.all([
    prisma.leadSubmission.findMany({
      where: attorneyIds && attorneyIds.length === 0 ? { id: { in: [] } } : leadWhere,
      select: {
        id: true,
        status: true,
        submittedAt: true,
        routingLocked: true,
        assignedAttorneyId: true,
        assessment: { select: { _count: { select: { introductions: true } } } },
      },
    }),
    prisma.platformPayment.findMany({
      where: {
        type: { in: ['routing_fee', 'routing_fee_subscription_credit'] },
        ...(attorneyIds ? { attorneyId: { in: attorneyIds } } : {}),
      },
      select: { attorneyId: true, amount: true, status: true, createdAt: true, metadata: true },
    }),
  ])

  return buildAcquisitionFunnel({
    windowDays,
    leads: leads.map((lead) => ({
      id: lead.id,
      status: lead.status,
      submittedAt: lead.submittedAt,
      routingLocked: lead.routingLocked,
      assignedAttorneyId: lead.assignedAttorneyId,
      introductionCount: lead.assessment?._count.introductions ?? 0,
    })),
    payments: payments.map((payment) => ({
      attorneyId: payment.attorneyId,
      leadId: leadIdFromPaymentMetadata(payment.metadata),
      amount: payment.amount,
      status: payment.status,
      createdAt: payment.createdAt,
    })),
  })
}
