import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./prisma', () => import('../test/universalPrismaMock'))

import { prisma } from './prisma'
import { resetUniversalPrismaMock } from '../test/universalPrismaMock'
import { isRoutingEnabled } from './matching-rules-config'

describe('isRoutingEnabled', () => {
  beforeEach(() => {
    resetUniversalPrismaMock()
  })

  it('reads the admin switch from the matching rules row', async () => {
    vi.mocked(prisma.routingConfig.findUnique).mockResolvedValue({
      key: 'matching_rules',
      value: JSON.stringify({ routingEnabled: false }),
    } as any)

    await expect(isRoutingEnabled()).resolves.toBe(false)
    expect(prisma.routingConfig.findUnique).toHaveBeenCalledWith({ where: { key: 'matching_rules' } })
  })

  it('routes when the row leaves the switch on', async () => {
    vi.mocked(prisma.routingConfig.findUnique).mockResolvedValue({
      key: 'matching_rules',
      value: JSON.stringify({ routingEnabled: true }),
    } as any)

    await expect(isRoutingEnabled()).resolves.toBe(true)
  })

  it('falls back to the default when no rules have been saved', async () => {
    vi.mocked(prisma.routingConfig.findUnique).mockResolvedValue(null)

    await expect(isRoutingEnabled()).resolves.toBe(true)
  })

  it('keeps the pause in force when the switch cannot be read', async () => {
    // The config loader answers a read error with its defaults, which have
    // routing on. The pause check must not inherit that.
    vi.mocked(prisma.routingConfig.findUnique).mockRejectedValue(new Error('connection reset'))

    await expect(isRoutingEnabled()).resolves.toBe(false)
  })

  it('keeps the pause in force when the saved rules are not valid JSON', async () => {
    vi.mocked(prisma.routingConfig.findUnique).mockResolvedValue({
      key: 'matching_rules',
      value: '{not json',
    } as any)

    await expect(isRoutingEnabled()).resolves.toBe(false)
  })
})
