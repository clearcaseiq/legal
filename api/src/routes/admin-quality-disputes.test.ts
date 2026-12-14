import express from 'express'
import request from 'supertest'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  findUnique: vi.fn(),
  refund: vi.fn(),
  credit: vi.fn(),
  payment: vi.fn(),
}))

vi.mock('../lib/prisma', () => ({
  prisma: {
    qualityReport: {
      findMany: vi.fn().mockResolvedValue([]),
      findUnique: mocks.findUnique,
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      update: vi.fn(),
    },
    attorney: { findMany: vi.fn().mockResolvedValue([]), findUnique: vi.fn() },
    platformPayment: {
      findMany: vi.fn().mockResolvedValue([]),
      findFirst: mocks.payment,
      count: vi.fn().mockResolvedValue(0),
      groupBy: vi.fn().mockResolvedValue([]),
    },
  },
}))
vi.mock('../lib/auth', () => ({
  authMiddleware: (req: any, _res: any, next: any) => {
    req.user = { id: 'user-1', role: req.headers['x-test-role'], email: 'ops@example.com' }
    next()
  },
}))
vi.mock('../lib/admin-access', () => ({
  adminMiddleware: (req: any, res: any, next: any) =>
    req.user?.role === 'admin' ? next() : res.status(403).json({ error: 'Forbidden' }),
  requireAdminCapability: () => (_req: any, _res: any, next: any) => next(),
}))
vi.mock('../lib/admin-audit', () => ({ writeAdminAudit: vi.fn() }))
vi.mock('../lib/routing-fee', () => ({
  refundRoutingFeeCard: mocks.refund,
  creditRoutingFeeSubscriptionCase: mocks.credit,
}))
vi.mock('../lib/platform-notifications', () => ({ deliverDirectNotification: vi.fn() }))
vi.mock('./payments', () => ({ reconcilePlatformPaymentRows: vi.fn() }))
vi.mock('../env', () => ({ ENV: { STRIPE_SECRET_KEY: '' } }))

import router from './admin-payments'

const app = express()
app.use(express.json())
app.use('/v1/admin', router)

describe('admin lead-quality disputes', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.refund.mockResolvedValue({ refunded: true })
  })

  it('does not expose the queue to non-admin callers', async () => {
    const response = await request(app).get('/v1/admin/quality-disputes').set('x-test-role', 'attorney')
    expect(response.status).toBe(403)
  })

  it('treats a repeated resolution as idempotent and never refunds twice', async () => {
    mocks.findUnique.mockResolvedValue({
      id: 'report-1',
      leadId: 'lead-1',
      reportedBy: 'att-1',
      status: 'resolved',
      resolvedResolution: 'refund',
    })

    const response = await request(app)
      .post('/v1/admin/quality-disputes/report-1/resolve')
      .set('x-test-role', 'admin')
      .send({ resolution: 'refund', notes: 'Duplicate request' })

    expect(response.status).toBe(200)
    expect(response.body.idempotent).toBe(true)
    expect(mocks.refund).not.toHaveBeenCalled()
  })

  it('rejects credit for a card payment without calling either remedy', async () => {
    mocks.findUnique.mockResolvedValue({
      id: 'report-2',
      leadId: 'lead-2',
      reportedBy: 'att-2',
      status: 'pending',
    })
    mocks.payment.mockResolvedValue({ id: 'payment-2', type: 'routing_fee', status: 'paid' })

    const response = await request(app)
      .post('/v1/admin/quality-disputes/report-2/resolve')
      .set('x-test-role', 'admin')
      .send({ resolution: 'credit', notes: 'Issue a case credit' })

    expect(response.status).toBe(409)
    expect(response.body.error).toMatch(/only available.*subscription/i)
    expect(mocks.credit).not.toHaveBeenCalled()
    expect(mocks.refund).not.toHaveBeenCalled()
  })
})
