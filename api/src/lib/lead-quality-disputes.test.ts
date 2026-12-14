import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./prisma', () => import('../test/universalPrismaMock'))

import { prisma } from './prisma'
import { resetUniversalPrismaMock } from '../test/universalPrismaMock'
import {
  buildPilotRevenueReport,
  disputeSlaStatus,
  getDisputeEntitlement,
} from './lead-quality-disputes'

const db = prisma as any

beforeEach(() => resetUniversalPrismaMock())

describe('lead-quality dispute policy', () => {
  it('marks open overdue reports breached without making resolved reports overdue', () => {
    const due = new Date('2026-12-01T00:00:00Z')
    const now = new Date('2026-12-02T00:00:00Z')
    expect(disputeSlaStatus({ status: 'pending', slaDueAt: due }, now)).toEqual({
      terminal: false,
      breached: true,
      overdue: true,
    })
    expect(disputeSlaStatus({ status: 'resolved', slaDueAt: due, resolvedAt: now }, now)).toEqual({
      terminal: true,
      breached: true,
      overdue: false,
    })
  })

  it('rejects a visible lead unless this attorney actually accepted it', async () => {
    db.attorney.findUnique.mockResolvedValue({ lawFirmId: 'firm-1' })
    db.featureToggle.findFirst.mockResolvedValue({ id: 'toggle-1' })
    db.leadSubmission.findFirst.mockResolvedValue(null)

    await expect(getDisputeEntitlement('att-1', 'lead-1')).resolves.toMatchObject({
      eligible: false,
      code: 'NOT_ACCEPTED',
    })
  })

  it('requires a settled payment after accepted entitlement is established', async () => {
    db.attorney.findUnique.mockResolvedValue({ lawFirmId: 'firm-1' })
    db.featureToggle.findFirst.mockResolvedValue({ id: 'toggle-1' })
    db.leadSubmission.findFirst.mockResolvedValue({ id: 'lead-1', assessmentId: 'asm-1' })
    db.introduction.findFirst.mockResolvedValue({
      respondedAt: new Date('2026-12-01T00:00:00Z'),
      updatedAt: new Date('2026-12-01T00:00:00Z'),
    })
    db.platformPayment.findFirst.mockResolvedValue(null)

    await expect(
      getDisputeEntitlement('att-1', 'lead-1', new Date('2026-12-02T00:00:00Z')),
    ).resolves.toMatchObject({ eligible: false, code: 'NOT_PAID' })
  })
})

describe('pilot revenue cohorts', () => {
  it('reports gross, refunds, net, skipped, repeat and monthly cohorts', () => {
    const report = buildPilotRevenueReport([
      { amount: 750, status: 'paid', createdAt: new Date('2026-10-01Z'), attorneyId: 'a1' },
      { amount: 750, status: 'paid', createdAt: new Date('2026-10-15Z'), attorneyId: 'a1' },
      { amount: 750, status: 'refunded', createdAt: new Date('2026-11-01Z'), attorneyId: 'a2' },
      { amount: 750, status: 'skipped_stripe_not_configured', createdAt: new Date('2026-11-02Z'), attorneyId: 'a3' },
    ])

    expect(report).toMatchObject({
      gross: 2250,
      refunds: 750,
      net: 1500,
      skipped: 1,
      paidCount: 3,
      repeatAttorneys: 1,
      repeatRate: 0.5,
    })
    expect(report.cohorts).toHaveLength(2)
    expect(report.cohorts[0]).toMatchObject({ cohort: '2026-10', gross: 1500, repeatAttorneys: 1 })
  })
})
