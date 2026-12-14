import { beforeEach, describe, expect, it, vi } from 'vitest'

const findFirst = vi.hoisted(() => vi.fn())
vi.mock('../prisma', () => ({
  prisma: { featureToggle: { findFirst, create: vi.fn() } },
}))

import { isDeliveryProviderEnabled } from './flags'

describe('delivery feature flags', () => {
  beforeEach(() => findFirst.mockReset())

  it('defaults off when no toggle exists', async () => {
    findFirst.mockResolvedValue(null)
    await expect(isDeliveryProviderEnabled('manual', 'firm-1')).resolves.toBe(false)
  })

  it('requires both master and provider flags', async () => {
    findFirst
      .mockResolvedValueOnce({ enabled: true }) // firm master
      .mockResolvedValueOnce({ enabled: false }) // firm provider
    await expect(isDeliveryProviderEnabled('manual', 'firm-1')).resolves.toBe(false)
  })

  it('honors an explicit firm enable over global defaults', async () => {
    findFirst
      .mockResolvedValueOnce({ enabled: true }) // firm master
      .mockResolvedValueOnce({ enabled: true }) // firm provider
    await expect(isDeliveryProviderEnabled('manual', 'firm-1')).resolves.toBe(true)
  })
})
