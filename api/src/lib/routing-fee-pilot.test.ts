import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./prisma', () => import('../test/universalPrismaMock'))
vi.mock('./matching-rules-config', () => ({
  getMatchingRules: vi.fn().mockResolvedValue({ routingFeePaymentsEnabled: false }),
}))

import { prisma } from './prisma'
import { resetUniversalPrismaMock } from '../test/universalPrismaMock'
import { getRoutingFeePilot, setRoutingFeePilotFirm } from './routing-fee-pilot'

const db = prisma as any

beforeEach(() => resetUniversalPrismaMock())

describe('routing fee pilot', () => {
  it('reports the fee off when no firm toggle is enabled', async () => {
    db.featureToggle.findFirst.mockResolvedValue(null)
    await expect(getRoutingFeePilot()).resolves.toMatchObject({
      enabled: false,
      feeCents: 100,
      globalPaymentsEnabled: false,
    })
  })

  it('enables one firm at $1 and turns every other firm pilot off', async () => {
    db.lawFirm.findUnique.mockResolvedValue({ id: 'firm-1', name: 'Reddy Law Frim' })
    db.featureToggle.findFirst.mockResolvedValue(null)

    await expect(setRoutingFeePilotFirm('firm-1')).resolves.toMatchObject({
      enabled: true,
      lawFirmId: 'firm-1',
      lawFirmName: 'Reddy Law Frim',
      feeCents: 100,
      globalPaymentsEnabled: false,
    })

    expect(db.featureToggle.updateMany).toHaveBeenCalledWith({
      where: {
        key: 'ROUTING_FEE_750_PILOT',
        scope: 'firm',
        enabled: true,
        NOT: { lawFirmId: 'firm-1' },
      },
      data: { enabled: false },
    })
    expect(db.featureToggle.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ key: 'ROUTING_FEE_750_PILOT', lawFirmId: 'firm-1', enabled: true, scope: 'firm' }),
    })
  })

  it('rejects an unknown firm before changing toggles', async () => {
    db.lawFirm.findUnique.mockResolvedValue(null)
    await expect(setRoutingFeePilotFirm('missing')).rejects.toThrow('Firm not found')
    expect(db.featureToggle.updateMany).not.toHaveBeenCalled()
  })
})
