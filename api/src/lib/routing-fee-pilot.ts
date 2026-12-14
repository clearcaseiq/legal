import { prisma } from './prisma'
import { getMatchingRules } from './matching-rules-config'
import { LEAD_QUALITY_PILOT_KEY, PILOT_ROUTING_FEE_CENTS } from './lead-quality-disputes'

export type RoutingFeePilot = {
  enabled: boolean
  lawFirmId: string | null
  lawFirmName: string | null
  feeCents: number
  globalPaymentsEnabled: boolean
}

/**
 * The $1 case fee is on for at most one firm. Global charging stays off.
 * Attorneys at the enabled firm pay the pilot amount when they accept a routed case.
 */
export async function getRoutingFeePilot(): Promise<RoutingFeePilot> {
  const [toggle, rules] = await Promise.all([
    prisma.featureToggle.findFirst({
      where: { key: LEAD_QUALITY_PILOT_KEY, scope: 'firm', enabled: true },
      orderBy: { updatedAt: 'desc' },
      include: { lawFirm: { select: { id: true, name: true } } },
    }),
    getMatchingRules(),
  ])
  return {
    enabled: Boolean(toggle?.lawFirmId),
    lawFirmId: toggle?.lawFirmId ?? null,
    lawFirmName: toggle?.lawFirm?.name ?? null,
    feeCents: PILOT_ROUTING_FEE_CENTS,
    globalPaymentsEnabled: Boolean(rules.routingFeePaymentsEnabled),
  }
}

export async function setRoutingFeePilotFirm(lawFirmId: string): Promise<RoutingFeePilot> {
  const firm = await prisma.lawFirm.findUnique({ where: { id: lawFirmId }, select: { id: true, name: true } })
  if (!firm) {
    const error = new Error('Firm not found')
    ;(error as Error & { code?: string }).code = 'FIRM_NOT_FOUND'
    throw error
  }

  await prisma.featureToggle.updateMany({
    where: { key: LEAD_QUALITY_PILOT_KEY, scope: 'firm', enabled: true, NOT: { lawFirmId } },
    data: { enabled: false },
  })

  const existing = await prisma.featureToggle.findFirst({
    where: { key: LEAD_QUALITY_PILOT_KEY, scope: 'firm', lawFirmId },
    select: { id: true },
  })
  if (existing) {
    await prisma.featureToggle.update({
      where: { id: existing.id },
      data: { enabled: true, description: '$1 case fee for this firm only. Global charging stays off.' },
    })
  } else {
    await prisma.featureToggle.create({
      data: {
        key: LEAD_QUALITY_PILOT_KEY,
        scope: 'firm',
        lawFirmId,
        enabled: true,
        description: '$1 case fee for this firm only. Global charging stays off.',
      },
    })
  }

  const rules = await getMatchingRules()
  return {
    enabled: true,
    lawFirmId: firm.id,
    lawFirmName: firm.name,
    feeCents: PILOT_ROUTING_FEE_CENTS,
    globalPaymentsEnabled: Boolean(rules.routingFeePaymentsEnabled),
  }
}
