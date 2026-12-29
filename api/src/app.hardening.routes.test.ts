import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'

const { analyzeCaseWithChatGPTMock } = vi.hoisted(() => ({
  analyzeCaseWithChatGPTMock: vi.fn(),
}))
const { computeFeaturesMock, predictViabilityMock, simulateScenarioMock } = vi.hoisted(() => ({
  computeFeaturesMock: vi.fn(),
  predictViabilityMock: vi.fn(),
  simulateScenarioMock: vi.fn(),
}))

vi.mock('./services/chatgpt', () => ({
  analyzeCaseWithChatGPT: analyzeCaseWithChatGPTMock,
}))
vi.mock('./lib/prediction', () => ({
  computeFeatures: computeFeaturesMock,
  predictViability: predictViabilityMock,
  simulateScenario: simulateScenarioMock,
}))

vi.mock('./lib/auth', () => {
  const users: Record<string, any> = {
    plaintiff: {
      id: 'user-1',
      email: 'plaintiff@example.com',
      firstName: 'Pat',
      lastName: 'Plaintiff',
      role: 'user',
      isActive: true,
    },
    attorney: {
      id: 'attorney-1',
      email: 'attorney@example.com',
      firstName: 'Ari',
      lastName: 'Attorney',
      role: 'user',
      isActive: true,
    },
    admin: {
      id: 'admin-1',
      email: 'admin@example.com',
      firstName: 'Ada',
      lastName: 'Admin',
      role: 'admin',
      isActive: true,
    },
  }

  function resolveUser(req: any) {
    const header = req.headers.authorization
    if (!header || !header.startsWith('Bearer ')) return null
    return users[header.substring(7)] ?? null
  }

  return {
    authMiddleware: (req: any, res: any, next: any) => {
      const user = resolveUser(req)
      if (!user) {
        return res.status(401).json({ error: 'No token provided' })
      }
      req.user = user
      next()
    },
    optionalAuthMiddleware: (req: any, _res: any, next: any) => {
      const user = resolveUser(req)
      if (user) req.user = user
      next()
    },
    requireRole: (roles: string[]) => (req: any, res: any, next: any) => {
      if (!req.user || !roles.includes(req.user.role)) {
        return res.status(403).json({ error: 'Insufficient privileges' })
      }
      next()
    },
    generateToken: vi.fn(),
    verifyToken: vi.fn(),
    authMiddlewareAllowPendingMfa: (_req: any, _res: any, next: any) => next(),
  }
})

vi.mock('./lib/prisma', () => import('./test/universalPrismaMock'))

import { buildApp } from './build-app'
import { createServer } from './server'
import { prisma } from './lib/prisma'
import { resetUniversalPrismaMock } from './test/universalPrismaMock'

describe('HTTP hardening regressions', () => {
  const app = buildApp()
  const originalEnv = { ...process.env }

  beforeEach(() => {
    process.env = { ...originalEnv }
    resetUniversalPrismaMock()
    analyzeCaseWithChatGPTMock.mockReset()
    analyzeCaseWithChatGPTMock.mockResolvedValue({
      assessmentId: 'asm-1',
      confidence: 0.91,
      analysisDate: '2026-04-04T00:00:00.000Z',
      analysis: {
        caseStrength: { overall: 70, liability: 70, causation: 70, damages: 70, evidence: 70 },
      },
    })
    computeFeaturesMock.mockReset()
    computeFeaturesMock.mockReturnValue({ claimType: 'auto' })
    predictViabilityMock.mockReset()
    predictViabilityMock.mockResolvedValue({
      viability: { overall: 0.82 },
      value_bands: { low: 10000, high: 25000 },
      explainability: { drivers: ['rear_end'] },
      severity: { level: 2, label: 'moderate' },
    })
    simulateScenarioMock.mockReset()
    simulateScenarioMock.mockReturnValue({ deltas: { overall: 0.07 } })
  })

  afterEach(() => {
    process.env = { ...originalEnv }
  })

  it('fails fast in production when session secrets are missing', () => {
    process.env.NODE_ENV = 'production'
    delete process.env.SESSION_SECRET
    delete process.env.JWT_SECRET
    process.env.CORS_ORIGINS = 'https://app.caseiq.example'

    expect(() => createServer()).toThrow(/SESSION_SECRET|JWT_SECRET/)
  })

  it('fails fast in production when CORS origins are not configured', () => {
    process.env.NODE_ENV = 'production'
    process.env.SESSION_SECRET = 'prod-session-secret-for-test'
    delete process.env.CORS_ORIGINS
    delete process.env.WEB_URL

    expect(() => createServer()).toThrow(/CORS_ORIGINS|WEB_URL/)
  })

  it('rejects placeholder production CORS origins', () => {
    process.env.NODE_ENV = 'production'
    process.env.SESSION_SECRET = 'prod-session-secret-for-test'
    process.env.CORS_ORIGINS = 'https://yourdomain.com'

    expect(() => createServer()).toThrow(/placeholder/)
  })

  // api.clearcaseiq.com is its own host, so the web app's robots.txt has no say
  // over it. Search Console was crawling this origin and counting it against the
  // site's crawl budget.
  it('GET /robots.txt disallows crawling of the API origin', async () => {
    const res = await request(app).get('/robots.txt')

    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toMatch(/text\/plain/)
    expect(res.text).toContain('User-agent: *')
    expect(res.text).toContain('Disallow: /')
  })

  it('marks every response noindex, including ones a crawler already holds', async () => {
    for (const path of ['/robots.txt', '/health', '/v1/assessments']) {
      const res = await request(app).get(path)
      expect(res.headers['x-robots-tag'], `${path} is missing the header`).toBe('noindex, nofollow')
    }
  })

  it('POST /v1/predict allows anonymous prediction for unclaimed (guest) assessments', async () => {
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue({
      id: 'asm-1',
      userId: null,
      facts: '{}',
      claimType: 'auto',
    } as any)
    vi.mocked(prisma.prediction.create).mockResolvedValue({ id: 'pred-1' } as any)
    vi.mocked(prisma.assessment.update).mockResolvedValue({ id: 'asm-1', status: 'COMPLETED' } as any)

    const res = await request(app)
      .post('/v1/predict')
      .send({ assessmentId: 'asm-1' })
      .expect(200)

    expect(res.body).toMatchObject({
      assessment_id: 'asm-1',
      model_version: 'ca-pi-underwriting-v1',
      previous_model_version: 'heuristic-v1.0',
      underwriting: expect.objectContaining({
        modelVersion: 'ca-pi-underwriting-v1',
      }),
    })
    expect(predictViabilityMock).toHaveBeenCalled()
  })

  it('POST /v1/predict rejects anonymous prediction for assessments linked to a user', async () => {
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue({
      id: 'asm-1',
      userId: 'user-1',
      facts: '{}',
      claimType: 'auto',
      user: { email: 'real@example.com' },
    } as any)

    const res = await request(app)
      .post('/v1/predict')
      .send({ assessmentId: 'asm-1' })
      .expect(401)

    expect(res.body).toEqual({ error: 'Authentication required' })
    expect(predictViabilityMock).not.toHaveBeenCalled()
  })

  it('POST /v1/predict allows anonymous prediction when assessment owner is guest shadow user (evidence upload)', async () => {
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue({
      id: 'asm-1',
      userId: 'guest-user-id',
      facts: '{}',
      claimType: 'auto',
      user: { email: 'guest+asm-1@caseiq.local' },
    } as any)
    vi.mocked(prisma.prediction.create).mockResolvedValue({ id: 'pred-1' } as any)
    vi.mocked(prisma.assessment.update).mockResolvedValue({ id: 'asm-1', status: 'COMPLETED' } as any)

    const res = await request(app)
      .post('/v1/predict')
      .send({ assessmentId: 'asm-1' })
      .expect(200)

    expect(res.body).toMatchObject({ assessment_id: 'asm-1' })
    expect(predictViabilityMock).toHaveBeenCalled()
  })

  it('POST /v1/predict rejects non-owner access to an assessment', async () => {
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue({
      id: 'asm-1',
      userId: 'someone-else',
      facts: '{}',
    } as any)

    const res = await request(app)
      .post('/v1/predict')
      .set('Authorization', 'Bearer plaintiff')
      .send({ assessmentId: 'asm-1' })
      .expect(403)

    expect(res.body).toEqual({ error: 'Unauthorized' })
    expect(predictViabilityMock).not.toHaveBeenCalled()
    expect(prisma.prediction.create).not.toHaveBeenCalled()
    expect(prisma.assessment.update).not.toHaveBeenCalled()
  })

  it('POST /v1/predict persists predictions for the assessment owner', async () => {
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue({
      id: 'asm-1',
      userId: 'user-1',
      facts: '{}',
      claimType: 'auto',
      revision: 4,
    } as any)
    vi.mocked(prisma.prediction.create).mockResolvedValue({ id: 'pred-1' } as any)
    vi.mocked(prisma.assessment.update).mockResolvedValue({ id: 'asm-1', status: 'COMPLETED' } as any)

    const res = await request(app)
      .post('/v1/predict')
      .set('Authorization', 'Bearer plaintiff')
      .send({ assessmentId: 'asm-1' })
      .expect(200)

    expect(res.body).toMatchObject({
      assessment_id: 'asm-1',
      model_version: 'ca-pi-underwriting-v1',
      previous_model_version: 'heuristic-v1.0',
      underwriting: expect.objectContaining({
        modelVersion: 'ca-pi-underwriting-v1',
      }),
    })
    expect(computeFeaturesMock).toHaveBeenCalledWith(expect.objectContaining({ id: 'asm-1' }))
    expect(predictViabilityMock).toHaveBeenCalledWith({ claimType: 'auto' })
    expect(prisma.prediction.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        assessmentId: 'asm-1',
        modelVersion: 'ca-pi-underwriting-v1',
        viability: expect.any(String),
        bands: expect.any(String),
        explain: expect.any(String),
        assessmentRevision: 4,
        triggerEventId: 'mock-id',
        inputHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        inputSnapshot: expect.any(String),
      }),
    })
    const predictionData = vi.mocked(prisma.prediction.create).mock.calls.at(-1)?.[0]?.data as any
    expect(JSON.parse(predictionData.inputSnapshot)).toMatchObject({
      assessmentRevision: 4,
      modelConfiguration: { modelVersion: 'ca-pi-underwriting-v1' },
    })
    expect(prisma.assessment.update).toHaveBeenCalledWith({
      where: { id: 'asm-1' },
      data: { status: 'COMPLETED' },
    })
  })

  it('GET /v1/predict/:assessmentId returns compact history for the owner', async () => {
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue({ userId: 'user-1' } as any)
    vi.mocked(prisma.prediction.findMany).mockResolvedValue([
      {
        id: 'pred-1',
        modelVersion: 'v1.0',
        viability: JSON.stringify({ overall: 0.82 }),
        bands: JSON.stringify({ low: 10000, high: 25000 }),
        explain: JSON.stringify({ drivers: ['rear_end'] }),
        createdAt: '2026-04-06T00:00:00.000Z',
      },
    ] as any)

    const res = await request(app)
      .get('/v1/predict/asm-1')
      .set('Authorization', 'Bearer plaintiff')
      .expect(200)

    expect(res.body).toEqual([
      {
        id: 'pred-1',
        model_version: 'v1.0',
        viability: { overall: 0.82 },
        value_bands: { low: 10000, high: 25000 },
        explainability: { drivers: ['rear_end'] },
        created_at: '2026-04-06T00:00:00.000Z',
      },
    ])
    expect(prisma.assessment.findUnique).toHaveBeenCalledWith({
      where: { id: 'asm-1' },
      select: { userId: true },
    })
    expect(prisma.prediction.findMany).toHaveBeenCalledWith({
      where: { assessmentId: 'asm-1' },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        modelVersion: true,
        viability: true,
        bands: true,
        explain: true,
        createdAt: true,
      },
    })
  })

  it('GET /v1/predict/:assessmentId rejects non-owner access to history', async () => {
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue({ userId: 'someone-else' } as any)

    const res = await request(app)
      .get('/v1/predict/asm-1')
      .set('Authorization', 'Bearer plaintiff')
      .expect(403)

    expect(res.body).toEqual({ error: 'Unauthorized' })
    expect(prisma.prediction.findMany).not.toHaveBeenCalled()
  })

  it('upserts structured attorney feedback against one immutable prediction version', async () => {
    vi.mocked(prisma.attorney.findFirst).mockResolvedValue({
      id: 'attorney-profile-1',
      email: 'attorney@example.com',
      name: 'Ari Attorney',
      lawFirmId: 'firm-1',
      isVerified: true,
    } as any)
    vi.mocked(prisma.attorney.findUnique).mockResolvedValue({ lawFirmId: 'firm-1' } as any)
    vi.mocked(prisma.leadSubmission.findUnique).mockResolvedValue({
      id: 'lead-1',
      assessmentId: 'asm-1',
      assignedAttorneyId: 'attorney-profile-1',
      assignmentType: 'direct',
      routingLocked: true,
    } as any)
    vi.mocked(prisma.prediction.findFirst).mockResolvedValue({ id: 'pred-7' } as any)
    vi.mocked(prisma.assessment.update).mockResolvedValue({ revision: 9, lawFirmId: 'firm-1' } as any)

    const first = {
      predictionId: 'pred-7',
      liability: { disagrees: true, score: 65, notes: 'Comparative fault is overstated.' },
      evidence: { disagrees: true, additions: ['Traffic camera footage'], removals: [] },
      valuation: {
        disagrees: true,
        settlementLow: 40_000,
        settlementExpected: 65_000,
        settlementHigh: 90_000,
        notes: 'Confirmed limits support a higher range.',
      },
    }
    await request(app)
      .put('/v1/attorney-dashboard/leads/lead-1/prediction-review')
      .set('Authorization', 'Bearer attorney')
      .send(first)
      .expect(200)

    await request(app)
      .put('/v1/attorney-dashboard/leads/lead-1/prediction-review')
      .set('Authorization', 'Bearer attorney')
      .send({ ...first, liability: { disagrees: false, score: null, notes: null } })
      .expect(200)

    expect(prisma.attorneyCaseReview.upsert).toHaveBeenCalledTimes(2)
    for (const [call] of vi.mocked(prisma.attorneyCaseReview.upsert).mock.calls) {
      expect(call.where).toEqual({
        attorneyId_predictionId: {
          attorneyId: 'attorney-profile-1',
          predictionId: 'pred-7',
        },
      })
    }
    expect(prisma.prediction.update).not.toHaveBeenCalled()
    expect(prisma.caseChangeEvent.create).toHaveBeenCalledTimes(2)
  })

  it('rejects an attorney review when the prediction belongs to another case', async () => {
    vi.mocked(prisma.attorney.findFirst).mockResolvedValue({
      id: 'attorney-profile-1',
      email: 'attorney@example.com',
      lawFirmId: 'firm-1',
      isVerified: true,
    } as any)
    vi.mocked(prisma.attorney.findUnique).mockResolvedValue({ lawFirmId: 'firm-1' } as any)
    vi.mocked(prisma.leadSubmission.findUnique).mockResolvedValue({
      id: 'lead-1',
      assessmentId: 'asm-1',
      assignedAttorneyId: 'attorney-profile-1',
      assignmentType: 'direct',
      routingLocked: true,
    } as any)
    vi.mocked(prisma.prediction.findFirst).mockResolvedValue(null as any)

    await request(app)
      .put('/v1/attorney-dashboard/leads/lead-1/prediction-review')
      .set('Authorization', 'Bearer attorney')
      .send({ predictionId: 'pred-other', liability: { disagrees: true } })
      .expect(404)

    expect(prisma.attorneyCaseReview.upsert).not.toHaveBeenCalled()
  })

  /**
   * The intake funnel reports every claimant's path through the wizard in
   * aggregate. Nothing in it is per-person, but it is still commercial and
   * operational detail that belongs to staff, and it sits on a router where
   * every other route is admin-only — a new one that quietly was not would be
   * hard to notice by reading.
   */
  it('GET /v1/admin/intake-funnel is admin-only', async () => {
    await request(app).get('/v1/admin/intake-funnel').expect(401)

    await request(app)
      .get('/v1/admin/intake-funnel')
      .set('Authorization', 'Bearer plaintiff')
      .expect(403)

    expect(prisma.intakeLead.findMany).not.toHaveBeenCalled()
  })

  /**
   * Inbound CMS sync reads a firm's entire caseload and creates a case per
   * matter. Unauthenticated it would be a way to make an arbitrary firm's
   * connection pull, so the gate is asserted rather than assumed.
   */
  it('POST /v1/integrations/import-sync requires a session', async () => {
    await request(app)
      .post('/v1/integrations/import-sync')
      .send({ connectionId: 'conn-1' })
      .expect(401)

    expect(prisma.cmsConnection.findUnique).not.toHaveBeenCalled()
  })

  it('POST /v1/integrations/connections/:id/inbound-sync requires a session', async () => {
    await request(app)
      .post('/v1/integrations/connections/conn-1/inbound-sync')
      .send({ enabled: true })
      .expect(401)

    expect(prisma.cmsConnection.update).not.toHaveBeenCalled()
  })

  it('POST /v1/chatgpt/analyze serializes evidence using hardened fields', async () => {
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue({
      id: 'asm-1',
      userId: 'user-1',
      facts: JSON.stringify({
        claimType: 'auto',
        venue: { state: 'CA' },
        incident: { date: '2025-01-01', narrative: 'Rear-end collision' },
      }),
      evidenceFiles: [
        {
          id: 'file-1',
          filename: 'record.pdf',
          category: 'medical_records',
          processingStatus: 'completed',
          aiSummary: 'Medical chronology extracted',
          aiHighlights: JSON.stringify(['2025-01-10', '$4,200']),
        },
      ],
    } as any)
    vi.mocked(prisma.assessment.update).mockResolvedValue({} as any)

    const res = await request(app)
      .post('/v1/chatgpt/analyze/asm-1')
      .set('Authorization', 'Bearer plaintiff')
      .expect(200)

    expect(res.body.success).toBe(true)
    expect(analyzeCaseWithChatGPTMock).toHaveBeenCalledOnce()
    expect(analyzeCaseWithChatGPTMock).toHaveBeenCalledWith(
      expect.objectContaining({
        assessmentId: 'asm-1',
        caseData: expect.objectContaining({
          evidence: [
            {
              id: 'file-1',
              filename: 'record.pdf',
              category: 'medical_records',
              processingStatus: 'completed',
              summary: 'Medical chronology extracted',
              highlights: ['2025-01-10', '$4,200'],
            },
          ],
        }),
      }),
    )
  })

  it('POST /v1/chatgpt/analyze rejects anonymous access to owned assessments', async () => {
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue({
      id: 'asm-locked',
      userId: 'user-1',
      facts: JSON.stringify({}),
      evidenceFiles: [],
    } as any)

    const res = await request(app)
      .post('/v1/chatgpt/analyze/asm-locked')
      .expect(401)

    expect(res.body.error).toMatch(/authentication required/i)
    expect(analyzeCaseWithChatGPTMock).not.toHaveBeenCalled()
  })

  it('GET /v1/evidence includes guest-uploaded files for the assessment owner', async () => {
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue({ userId: 'user-1' } as any)
    vi.mocked(prisma.evidenceFile.findMany).mockResolvedValue([{ id: 'file-1' }] as any)

    const res = await request(app)
      .get('/v1/evidence')
      .query({ assessmentId: 'asm-guest' })
      .set('Authorization', 'Bearer plaintiff')
      .expect(200)

    expect(res.body).toEqual([{ id: 'file-1' }])
    expect(prisma.evidenceFile.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          assessmentId: 'asm-guest',
        }),
      }),
    )
    expect(prisma.evidenceFile.findMany.mock.calls[0][0].where.userId).toBeUndefined()
  })

  it('GET /v1/evidence/insights/summary aggregates extracted-data signals', async () => {
    vi.mocked(prisma.evidenceFile.findMany).mockResolvedValue([
      {
        category: 'medical_records',
        extractedData: [{ dates: JSON.stringify(['2024-10-15']), totalAmount: 2500 }],
      },
      {
        category: 'photos',
        extractedData: [{ dates: JSON.stringify(['2025-02-01']), totalAmount: 0 }],
      },
    ] as any)
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue({
      id: 'asm-1',
      facts: JSON.stringify({ incident: { date: '2025-01-10' } }),
      evidenceFiles: [],
    } as any)

    const res = await request(app)
      .get('/v1/evidence/insights/summary')
      .query({ assessmentId: 'asm-1' })
      .set('Authorization', 'Bearer plaintiff')
      .expect(200)

    expect(res.body.scope).toBe('assessment')
    expect(res.body.gaps).toEqual(expect.arrayContaining(['police_report', 'bills']))
    expect(res.body.contradictions).toContain('Evidence dates precede reported incident date')
    expect(res.body.severitySignals).toEqual({
      score: 0.36,
      drivers: ['1 medical records', '$2,500 extracted amount'],
    })
    expect(res.body.liabilitySignals).toEqual({
      score: 0.2,
      drivers: ['0 police reports', 'Photos available'],
    })
    expect(res.body.medicalChronology).toEqual(['2024-10-15', '2025-02-01'])
  })

  it('PUT /v1/attorney-dashboard/settings persists JSON encoded preferences', async () => {
    vi.mocked(prisma.attorneyDashboard.upsert).mockResolvedValue({
      id: 'dash-1',
      attorneyId: 'attorney-1',
      leadFilters: '{"caseTypes":["auto"]}',
      exclusivitySettings: '{"exclusiveOnly":true}',
      pricingModel: 'subscription',
    } as any)

    const body = {
      leadFilters: { caseTypes: ['auto'] },
      exclusivitySettings: { exclusiveOnly: true },
      pricingModel: 'subscription',
    }

    const res = await request(app)
      .put('/v1/attorney-dashboard/settings')
      .set('Authorization', 'Bearer attorney')
      .send(body)
      .expect(200)

    expect(res.body.pricingModel).toBe('subscription')
    expect(prisma.attorneyDashboard.upsert).toHaveBeenCalledWith({
      where: { attorneyId: 'attorney-1' },
      update: {
        leadFilters: JSON.stringify(body.leadFilters),
        exclusivitySettings: JSON.stringify(body.exclusivitySettings),
        pricingModel: 'subscription',
      },
      create: {
        attorneyId: 'attorney-1',
        leadFilters: JSON.stringify(body.leadFilters),
        exclusivitySettings: JSON.stringify(body.exclusivitySettings),
        pricingModel: 'subscription',
      },
    })
  })

  it('GET /v1/attorney-dashboard/analytics/funnel computes average conversion rate', async () => {
    vi.mocked(prisma.leadAnalytics.findMany).mockResolvedValue([
      {
        periodStart: '2026-01-01',
        totalLeads: 10,
        leadsAccepted: 4,
        leadsConverted: 2,
      },
      {
        periodStart: '2026-02-01',
        totalLeads: 20,
        leadsAccepted: 10,
        leadsConverted: 5,
      },
    ] as any)

    const res = await request(app)
      .get('/v1/attorney-dashboard/analytics/funnel')
      .set('Authorization', 'Bearer attorney')
      .expect(200)

    expect(res.body.funnelData).toHaveLength(2)
    expect(res.body.funnelData[0]).toMatchObject({
      leads: 10,
      contacted: 4,
      consulted: 3,
      retained: 2,
      conversionRate: 20,
    })
    expect(res.body.averageConversionRate).toBe(22.5)
  })

  // The assessment list, the legacy file store and demand generation were all
  // reachable without credentials. Together they were a chain rather than three
  // separate holes: the list handed out real assessment ids, and the other two
  // turned an id into a document inventory and a letter full of case facts.
  describe('anonymous case-data exposure', () => {
    it('GET /v1/assessments returns nothing to an anonymous caller', async () => {
      const res = await request(app).get('/v1/assessments').expect(200)

      expect(res.body).toEqual([])
      // The bug was an empty `where`, which reads as "no filter" and returned
      // every claimant's case, so assert the query never ran at all.
      expect(prisma.assessment.findMany).not.toHaveBeenCalled()
    })

    it('GET /v1/assessments scopes results to the authenticated caller', async () => {
      vi.mocked(prisma.assessment.findMany).mockResolvedValue([
        { id: 'asm-1', predictions: [], leadSubmission: null },
      ] as any)

      await request(app)
        .get('/v1/assessments')
        .set('Authorization', 'Bearer plaintiff')
        .expect(200)

      expect(prisma.assessment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { userId: 'user-1' } }),
      )
    })

    it('GET /v1/files/assessment/:id refuses an anonymous read of an owned case', async () => {
      vi.mocked(prisma.assessment.findUnique).mockResolvedValue({
        id: 'asm-1',
        userId: 'user-1',
        user: { email: 'plaintiff@example.com' },
      } as any)

      await request(app).get('/v1/files/assessment/asm-1').expect(401)

      expect(prisma.file.findMany).not.toHaveBeenCalled()
    })

    it('GET /v1/files/assessment/:id refuses a signed-in stranger', async () => {
      vi.mocked(prisma.assessment.findUnique).mockResolvedValue({
        id: 'asm-1',
        userId: 'someone-else',
        user: { email: 'other@example.com' },
      } as any)

      await request(app)
        .get('/v1/files/assessment/asm-1')
        .set('Authorization', 'Bearer attorney')
        .expect(403)

      expect(prisma.file.findMany).not.toHaveBeenCalled()
    })

    it('GET /v1/files/assessment/:id still serves pre-account intake, which has no owner yet', async () => {
      vi.mocked(prisma.assessment.findUnique).mockResolvedValue({
        id: 'asm-guest',
        userId: null,
        user: null,
      } as any)
      vi.mocked(prisma.file.findMany).mockResolvedValue([
        { id: 'file-1', originalName: 'x.pdf', status: 'UPLOADED', summary: null, createdAt: new Date() },
      ] as any)

      const res = await request(app).get('/v1/files/assessment/asm-guest').expect(200)

      expect(res.body).toHaveLength(1)
    })

    it('POST /v1/files/upload requires a session', async () => {
      await request(app).post('/v1/files/upload').expect(401)
    })

    it('POST /v1/demands/generate refuses an anonymous draft of an owned case', async () => {
      vi.mocked(prisma.assessment.findUnique).mockResolvedValue({
        id: 'asm-1',
        userId: 'user-1',
        user: { email: 'plaintiff@example.com' },
      } as any)

      await request(app)
        .post('/v1/demands/generate')
        .send({
          assessmentId: 'asm-1',
          targetAmount: 50000,
          recipient: { name: 'Adjuster', address: '1 Main St' },
        })
        .expect(401)
    })

    it('POST /v1/demands/generate refuses a signed-in stranger', async () => {
      vi.mocked(prisma.assessment.findUnique).mockResolvedValue({
        id: 'asm-1',
        userId: 'someone-else',
        user: { email: 'other@example.com' },
      } as any)

      await request(app)
        .post('/v1/demands/generate')
        .set('Authorization', 'Bearer attorney')
        .send({
          assessmentId: 'asm-1',
          targetAmount: 50000,
          recipient: { name: 'Adjuster', address: '1 Main St' },
        })
        .expect(403)
    })
  })

  // Evidence, executed retainers and bar credentials all live under /uploads,
  // which was an open static mount.
  describe('/uploads authorization', () => {
    it('serves avatars without a session, since <img> cannot send a token', async () => {
      const server = createServer()

      const res = await request(server).get('/uploads/avatars/pat.jpg')

      // The fixture does not exist on disk, so a 404 from express.static is the
      // success signal here: the request was not turned away by the gate.
      expect(res.status).toBe(404)
    })

    it('serves firm logos without a session, for the same reason avatars are open', async () => {
      const server = createServer()

      // A firm logo is published on the firm's public profile and marketplace
      // listing, and renders in a plain <img> that cannot carry a bearer token.
      // Gating it returned 401 to the browser, which drew a broken image on the
      // firm's own settings page right after a successful upload.
      const res = await request(server).get('/uploads/firm-logos/kia-law.png')

      expect(res.status).toBe(404)
    })

    it('never serves imported demand originals statically, even with a session', async () => {
      const server = createServer()

      const res = await request(server)
        .get('/uploads/demand-imports/abc-demand.pdf')
        .set('Authorization', 'Bearer attorney')

      expect(res.status).toBe(404)
      expect(res.body).toEqual({ error: 'Not found' })
    })

    it('refuses anonymous reads of evidence', async () => {
      const server = createServer()
      vi.mocked(prisma.evidenceFile.findFirst).mockResolvedValue({ assessmentId: 'asm-1' } as any)
      vi.mocked(prisma.assessment.findUnique).mockResolvedValue({
        id: 'asm-1',
        userId: 'user-1',
        user: { email: 'plaintiff@example.com' },
      } as any)

      await request(server).get('/uploads/evidence/records.pdf').expect(401)
    })

    it('refuses a signed-in stranger reading evidence from another case', async () => {
      const server = createServer()
      vi.mocked(prisma.evidenceFile.findFirst).mockResolvedValue({ assessmentId: 'asm-1' } as any)
      vi.mocked(prisma.assessment.findUnique).mockResolvedValue({
        id: 'asm-1',
        userId: 'someone-else',
        user: { email: 'other@example.com' },
      } as any)

      await request(server)
        .get('/uploads/evidence/records.pdf')
        .set('Authorization', 'Bearer attorney')
        .expect(403)
    })

    it('refuses anonymous reads of signed documents even with no case to resolve', async () => {
      const server = createServer()

      await request(server).get('/uploads/signed-documents/env-1.pdf').expect(401)
    })

    it('rejects traversal attempts before they reach the static handler', async () => {
      const server = createServer()

      await request(server).get('/uploads/evidence/%2e%2e%2fsigned-documents%2fenv-1.pdf').expect(400)
    })
  })
})
