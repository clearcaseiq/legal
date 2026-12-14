import { prisma } from '../prisma'
import type { DeliveryProviderId } from './types'

export const DELIVERY_FLAGS = {
  MASTER: 'DELIVERY_JOBS_ENABLED',
  MANUAL: 'DELIVERY_PROVIDER_MANUAL_ENABLED',
  DETERMINISTIC_MOCK: 'DELIVERY_PROVIDER_DETERMINISTIC_MOCK_ENABLED',
} as const

const PROVIDER_FLAG: Record<DeliveryProviderId, string> = {
  manual: DELIVERY_FLAGS.MANUAL,
  deterministic_mock: DELIVERY_FLAGS.DETERMINISTIC_MOCK,
}

async function flagEnabled(key: string, lawFirmId?: string | null): Promise<boolean> {
  if (lawFirmId) {
    const firm = await prisma.featureToggle.findFirst({
      where: { key, scope: 'firm', lawFirmId },
      orderBy: { updatedAt: 'desc' },
      select: { enabled: true },
    })
    if (firm) return firm.enabled
  }
  const global = await prisma.featureToggle.findFirst({
    where: { key, scope: 'global', lawFirmId: null, userId: null },
    orderBy: { updatedAt: 'desc' },
    select: { enabled: true },
  })
  return Boolean(global?.enabled)
}

export async function isDeliveryProviderEnabled(
  providerId: DeliveryProviderId,
  lawFirmId?: string | null,
): Promise<boolean> {
  if (!(await flagEnabled(DELIVERY_FLAGS.MASTER, lawFirmId))) return false
  return flagEnabled(PROVIDER_FLAG[providerId], lawFirmId)
}

export async function ensureDeliveryFeatureToggles() {
  const descriptions: Record<string, string> = {
    [DELIVERY_FLAGS.MASTER]: 'Master switch for provider-neutral delivery jobs.',
    [DELIVERY_FLAGS.MANUAL]: 'Track manual download/send delivery handoffs.',
    [DELIVERY_FLAGS.DETERMINISTIC_MOCK]: 'Enable the network-free delivery QA adapter.',
  }
  for (const key of Object.values(DELIVERY_FLAGS)) {
    const found = await prisma.featureToggle.findFirst({
      where: { key, scope: 'global', lawFirmId: null, userId: null },
      select: { id: true },
    })
    if (!found) {
      await prisma.featureToggle.create({
        data: { key, description: descriptions[key], enabled: false, scope: 'global' },
      })
    }
  }
}
