import { beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'

vi.mock('./lib/prisma', () => import('./test/universalPrismaMock'))
vi.mock('./lib/correction-learning', () => ({
  approveCorrectionExample: vi.fn(),
  createCalibrationRun: vi.fn(),
  deployCalibrationRun: vi.fn(),
  rollbackCalibrationRun: vi.fn(),
}))
vi.mock('./lib/admin-audit', () => ({ writeAdminAudit: vi.fn() }))

import { buildApp } from './build-app'
import { generateToken } from './lib/auth'
import { prisma } from './lib/prisma'
import { resetUniversalPrismaMock } from './test/universalPrismaMock'
import { approveCorrectionExample } from './lib/correction-learning'
import { writeAdminAudit } from './lib/admin-audit'

const app = buildApp()
const admin = {
  id: 'admin-1',
  email: 'admin@test.local',
  role: 'admin',
  isActive: true,
  adminCapabilities: JSON.stringify(['oversight']),
}
const attorney = { id: 'attorney-1', email: 'attorney@test.local', role: 'attorney', isActive: true }
const auth = (id: string) => ({ Authorization: `Bearer ${generateToken(id)}` })

describe('admin correction learning API', () => {
  beforeEach(() => {
    resetUniversalPrismaMock()
    vi.clearAllMocks()
    vi.mocked(prisma.user.findUnique).mockImplementation(async ({ where }: any) =>
      (where.id === admin.id ? admin : attorney) as any,
    )
    vi.mocked((prisma as any).predictionDiscrepancy.findMany).mockResolvedValue([])
  })

  it('requires admin authorization for the correction queue', async () => {
    await request(app)
      .get('/v1/admin/correction-learning/discrepancies')
      .set(auth(attorney.id))
      .expect(403)
  })

  it('audits approval with weight and deterministic holdout assignment', async () => {
    vi.mocked(approveCorrectionExample).mockResolvedValue({
      id: 'example-1',
      weight: 2,
      holdout: true,
    } as any)
    await request(app)
      .post('/v1/admin/correction-learning/discrepancies/delta-1/approve')
      .set(auth(admin.id))
      .send({ weight: 2 })
      .expect(200)

    expect(approveCorrectionExample).toHaveBeenCalledWith({
      discrepancyId: 'delta-1',
      approvedById: admin.id,
      weight: 2,
    })
    expect(writeAdminAudit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'correction_example_approved',
        entityId: 'delta-1',
        metadata: expect.objectContaining({ weight: 2, holdout: true }),
      }),
    )
  })
})
