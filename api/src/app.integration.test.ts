import { describe, it, expect, vi, beforeEach } from 'vitest'
import request from 'supertest'

vi.mock('./services/chatgpt', () => ({
  analyzeCaseWithChatGPT: vi.fn().mockResolvedValue({ summary: 'mock analysis' }),
}))

vi.mock('./lib/assessment-routing', () => ({
  startAssessmentRouting: vi.fn().mockResolvedValue({
    success: false,
    gatePassed: false,
    gateReason: 'HIPAA authorization is required before sending your case to attorneys.',
    gateStatus: 'needs_more_info',
    routedTo: [],
    errors: ['HIPAA authorization is required before sending your case to attorneys.'],
  }),
}))

vi.mock('./lib/case-submit-otp', () => ({
  isCaseSubmitOtpRequired: vi.fn(() => true),
  issueCaseSubmitOtp: vi.fn(),
  verifyCaseSubmitOtp: vi.fn().mockResolvedValue({ ok: true, otpId: 'otp-1' }),
  consumeCaseSubmitOtp: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('./lib/prisma', () => import('./test/universalPrismaMock'))

import { buildApp } from './build-app'
import { prisma } from './lib/prisma'
import { CONSENT_TEMPLATES } from './lib/consent-templates'
import { resetUniversalPrismaMock } from './test/universalPrismaMock'
import { createClaimToken } from './lib/claim-token'

const assessmentRow = {
  id: 'assess-int-test-1',
  userId: null as string | null,
  claimType: 'auto',
  venueState: 'CA',
  venueCounty: 'Los Angeles',
  status: 'DRAFT',
  facts: '{}',
  chatgptAnalysis: null as string | null,
  chatgptAnalysisDate: null as Date | null,
  similarCases: null as string | null,
  similarCasesUpdatedAt: null as Date | null,
  caseTierId: null as string | null,
  createdAt: new Date(),
  updatedAt: new Date(),
}

describe('HTTP API (integration)', () => {
  const app = buildApp()

  beforeEach(() => {
    resetUniversalPrismaMock()
    vi.mocked(prisma.assessment.create).mockResolvedValue(assessmentRow as any)
    vi.mocked(prisma.auditLog.create).mockResolvedValue(undefined as any)
    vi.mocked(prisma.prediction.create).mockResolvedValue(undefined as any)
  })

  it('GET /health returns ok', async () => {
    const res = await request(app).get('/health').expect(200)
    expect(res.body.ok).toBe(true)
    expect(res.body.timestamp).toBeDefined()
  })

  it('GET / returns API meta', async () => {
    const res = await request(app).get('/').expect(200)
    expect(res.body.name).toContain('ClearCaseIQ')
    expect(res.body.endpoints.assessments).toBe('/v1/assessments')
  })

  it('GET /unknown returns 404', async () => {
    const res = await request(app).get('/no-such-route').expect(404)
    expect(res.body.error).toBe('Not found')
  })

  it('POST /v1/assessments rejects invalid body', async () => {
    const res = await request(app).post('/v1/assessments').send({ claimType: 'auto' }).expect(400)
    expect(res.body.error).toBe('Invalid input')
  })

  it('POST /v1/assessments creates assessment when valid', async () => {
    const body = {
      claimType: 'auto',
      venue: { state: 'CA', county: 'Los Angeles' },
      incident: { date: '2026-01-15', narrative: 'Detailed narrative about a rear-end crash here.' },
      injuries: [{ description: 'neck pain' }],
      damages: {},
      consents: { tos: true, privacy: true, ml_use: true },
    }
    const res = await request(app).post('/v1/assessments').send(body).expect(200)
    expect(res.body.assessment_id).toBe('assess-int-test-1')
    expect(prisma.assessment.create).toHaveBeenCalledOnce()
  })

  it('POST /v1/assessments records the platform disclosure acknowledgement against the case', async () => {
    vi.mocked(prisma.consent.create).mockResolvedValue({ id: 'consent-disclosure-1' } as any)
    const acknowledgedAt = '2026-08-02T17:04:11.000Z'

    await request(app)
      .post('/v1/assessments')
      .send({
        claimType: 'auto',
        venue: { state: 'CA', county: 'Los Angeles' },
        incident: { date: '2026-01-15', narrative: 'Detailed narrative about a rear-end crash here.' },
        injuries: [{ description: 'neck pain' }],
        damages: {},
        consents: { tos: true, privacy: true, ml_use: true },
        platformDisclosureAckAt: acknowledgedAt,
      })
      .expect(200)

    const { data } = vi.mocked(prisma.consent.create).mock.calls[0][0] as any
    expect(data.consentType).toBe('platform_disclosure')
    expect(data.assessmentId).toBe('assess-int-test-1')
    // The time the claimant ticked the box, not the time the case was created —
    // the two are minutes apart and only the first one is the acknowledgement.
    expect(data.grantedAt.toISOString()).toBe(acknowledgedAt)
    expect(data.version).toBe(CONSENT_TEMPLATES.platform_disclosure.version)
  })

  it('POST /v1/assessments still creates the case when the acknowledgement is absent', async () => {
    await request(app)
      .post('/v1/assessments')
      .send({
        claimType: 'auto',
        venue: { state: 'CA', county: 'Los Angeles' },
        incident: { date: '2026-01-15', narrative: 'Detailed narrative about a rear-end crash here.' },
        injuries: [{ description: 'neck pain' }],
        damages: {},
        consents: { tos: true, privacy: true, ml_use: true },
      })
      .expect(200)

    // A browser that cleared storage between acknowledging and submitting must
    // not lose the case over a missing audit field.
    expect(prisma.assessment.create).toHaveBeenCalledOnce()
    expect(prisma.consent.create).not.toHaveBeenCalled()
  })

  it('POST /v1/assessments/:id/submit-for-review succeeds without HIPAA but flags medical sharing as limited', async () => {
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue({
      ...assessmentRow,
      facts: JSON.stringify({
        consents: { tos: true, privacy: true, ml_use: true, hipaa: false },
      }),
      leadSubmission: null,
      predictions: [{ viability: JSON.stringify({ overall: 0.61, liability: 0.58, causation: 0.57, damages: 0.72 }) }],
    } as any)
    vi.mocked(prisma.assessment.update).mockResolvedValue({} as any)
    vi.mocked(prisma.leadSubmission.create).mockResolvedValue({ id: 'lead-1' } as any)

    const res = await request(app)
      .post('/v1/assessments/assess-int-test-1/submit-for-review')
      .set('X-Case-Claim', createClaimToken('assess-int-test-1'))
      .send({
        firstName: 'Taylor',
        email: 'taylor@example.com',
        phone: '(555) 111-2222',
      })
      .expect(200)

    // HIPAA is not required to submit; the case is accepted with medical sharing
    // gated downstream until the plaintiff authorizes it.
    expect(res.body.submitted).toBe(true)
    expect(prisma.leadSubmission.create).toHaveBeenCalledOnce()
    const createArg = vi.mocked(prisma.leadSubmission.create).mock.calls[0]?.[0] as any
    expect(createArg.data.sourceDetails).toContain('limited_non_medical')
    expect(createArg.data.sourceDetails).toContain('"canShareMedicalData":false')
  })

  it('POST /v1/assessments/:id/submit-for-review updates the existing lead when a held case is sent again', async () => {
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue({
      ...assessmentRow,
      facts: JSON.stringify({ consents: { tos: true, privacy: true, ml_use: true, hipaa: false } }),
      leadSubmission: null,
      predictions: [{ viability: JSON.stringify({ overall: 0.61, liability: 0.58, causation: 0.57, damages: 0.72 }) }],
    } as any)
    vi.mocked(prisma.assessment.update).mockResolvedValue({} as any)
    // A case held at the pre-routing gate: submitted, but never offered to anyone.
    vi.mocked(prisma.leadSubmission.findUnique).mockResolvedValue({
      status: 'submitted',
      routingLocked: false,
      assignedAttorneyId: null,
    } as any)
    vi.mocked(prisma.leadSubmission.update).mockResolvedValue({ id: 'lead-1' } as any)

    const res = await request(app)
      .post('/v1/assessments/assess-int-test-1/submit-for-review')
      .set('X-Case-Claim', createClaimToken('assess-int-test-1'))
      .send({ firstName: 'Taylor', email: 'taylor@example.com', phone: '(555) 111-2222' })
      .expect(200)

    expect(res.body.submitted).toBe(true)
    expect(prisma.leadSubmission.create).not.toHaveBeenCalled()
    const updateArg = vi.mocked(prisma.leadSubmission.update).mock.calls[0]?.[0] as any
    // The hold has to clear, or routing will not reconsider the case.
    expect(updateArg.data.lifecycleState).toBe('routing_active')
    expect(updateArg.data.status).toBe('submitted')
  })

  it('POST /v1/assessments/:id/submit-for-review keeps the attorney order when the case is already held', async () => {
    // The reported failure. A case held for manual review already has a lead
    // row, and unlike the test above, the production query returns it on the
    // assessment — the two read the same row. The route used to answer
    // `{ ok: true }` on sight of it and write nothing, so a claimant who then
    // ranked their attorneys had that order thrown away behind a success
    // screen, and the admin release later found no slate to honour.
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue({
      ...assessmentRow,
      facts: JSON.stringify({ consents: { tos: true, privacy: true, ml_use: true, hipaa: false } }),
      leadSubmission: { id: 'lead-1', sourceType: 'routing_engine', status: 'submitted' },
      predictions: [{ viability: JSON.stringify({ overall: 0.61, liability: 0.58, causation: 0.57, damages: 0.72 }) }],
    } as any)
    vi.mocked(prisma.assessment.update).mockResolvedValue({} as any)
    vi.mocked(prisma.leadSubmission.findUnique).mockResolvedValue({
      status: 'submitted',
      routingLocked: false,
      assignedAttorneyId: null,
      sourceType: 'routing_engine',
    } as any)
    vi.mocked(prisma.leadSubmission.update).mockResolvedValue({ id: 'lead-1' } as any)
    vi.mocked(prisma.attorney.findMany).mockResolvedValue([
      { id: 'attorney-a' },
      { id: 'attorney-b' },
    ] as any)

    const res = await request(app)
      .post('/v1/assessments/assess-int-test-1/submit-for-review')
      .set('X-Case-Claim', createClaimToken('assess-int-test-1'))
      .send({
        firstName: 'Jose',
        email: 'jose@example.com',
        phone: '(555) 333-4444',
        rankedAttorneyIds: ['attorney-a', 'attorney-b'],
        attorneyShareAuthorized: true,
      })
      .expect(200)

    expect(res.body.submitted).toBe(true)

    // Routing reads the lead copy, so the order has to land there in sequence.
    const updateArg = vi.mocked(prisma.leadSubmission.update).mock.calls[0]?.[0] as any
    expect(updateArg.data.sourceDetails).toContain('"rankedAttorneyIds":["attorney-a","attorney-b"]')
    expect(updateArg.data.lifecycleState).toBe('routing_active')

    // And on the facts, which is what the case report and admin screens read.
    expect(prisma.assessment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          facts: expect.stringContaining('"rankedAttorneyIds":["attorney-a","attorney-b"]'),
        }),
      })
    )
  })

  it('POST /v1/assessments/:id/submit-for-review refuses to resend a case already with an attorney', async () => {
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue({
      ...assessmentRow,
      facts: JSON.stringify({ consents: { tos: true, privacy: true, ml_use: true, hipaa: false } }),
      leadSubmission: null,
      predictions: [{ viability: JSON.stringify({ overall: 0.61, liability: 0.58, causation: 0.57, damages: 0.72 }) }],
    } as any)
    vi.mocked(prisma.assessment.update).mockResolvedValue({} as any)
    vi.mocked(prisma.leadSubmission.findUnique).mockResolvedValue({
      status: 'contacted',
      routingLocked: true,
      assignedAttorneyId: 'attorney-1',
    } as any)

    await request(app)
      .post('/v1/assessments/assess-int-test-1/submit-for-review')
      .set('X-Case-Claim', createClaimToken('assess-int-test-1'))
      .send({ firstName: 'Taylor', email: 'taylor@example.com', phone: '(555) 111-2222' })
      .expect(409)

    // Rewriting the row would restart the response clock underneath the attorney
    // already working the case.
    expect(prisma.leadSubmission.update).not.toHaveBeenCalled()
    expect(prisma.leadSubmission.create).not.toHaveBeenCalled()
  })

  it('POST /v1/assessments/:id/claim-verification sends the code to the address on the case, not the new one', async () => {
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue({
      ...assessmentRow,
      facts: JSON.stringify({ plaintiffContext: { email: 'old@example.com' } }),
      user: null,
    } as any)
    const { issueCaseSubmitOtp } = await import('./lib/case-submit-otp')
    vi.mocked(issueCaseSubmitOtp).mockResolvedValue({
      ok: true,
      channel: 'email',
      maskedDestination: 'o**@example.com',
      expiresAt: new Date(),
      resendAfterSeconds: 30,
    })

    const changed = await request(app)
      .post('/v1/assessments/assess-int-test-1/claim-verification')
      .send({ email: 'new@example.com' })
      .expect(200)
    expect(changed.body).toMatchObject({ required: true, destination: 'o**@example.com' })
    expect(vi.mocked(issueCaseSubmitOtp)).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'old@example.com', purpose: 'claim' }),
    )

    vi.mocked(issueCaseSubmitOtp).mockClear()
    const same = await request(app)
      .post('/v1/assessments/assess-int-test-1/claim-verification')
      .send({ email: 'OLD@example.com' })
      .expect(200)
    expect(same.body).toEqual({ required: false })
    expect(vi.mocked(issueCaseSubmitOtp)).not.toHaveBeenCalled()
  })

  it('POST /v1/assessments/:id/claim-verification/verify exchanges a valid code for a claim token', async () => {
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue({
      ...assessmentRow,
      facts: JSON.stringify({ plaintiffContext: { email: 'old@example.com' } }),
      user: null,
    } as any)
    const res = await request(app)
      .post('/v1/assessments/assess-int-test-1/claim-verification/verify')
      .send({ code: '123456' })
      .expect(200)
    expect(typeof res.body.claim_token).toBe('string')
    const { verifyClaimToken } = await import('./lib/claim-token')
    expect(verifyClaimToken(res.body.claim_token)).toBe('assess-int-test-1')
  })

  it('POST /v1/assessments/:id/claim-verification refuses a case a real account already holds', async () => {
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue({
      ...assessmentRow,
      userId: 'owner-1',
      facts: JSON.stringify({ plaintiffContext: { email: 'old@example.com' } }),
      user: { email: 'old@example.com', passwordHash: 'hash', provider: 'local' },
    } as any)
    await request(app)
      .post('/v1/assessments/assess-int-test-1/claim-verification/verify')
      .send({ code: '123456' })
      .expect(409)
  })

  it('POST /v1/assessments/:id/submit-for-review persists HIPAA consent when provided', async () => {
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue({
      ...assessmentRow,
      facts: JSON.stringify({
        consents: { tos: true, privacy: true, ml_use: true, hipaa: false },
      }),
      leadSubmission: null,
      predictions: [{ viability: JSON.stringify({ overall: 0.61, liability: 0.58, causation: 0.57, damages: 0.72 }) }],
    } as any)
    vi.mocked(prisma.assessment.update).mockResolvedValue({} as any)
    vi.mocked(prisma.leadSubmission.create).mockResolvedValue({ id: 'lead-1' } as any)

    const ok = await request(app)
      .post('/v1/assessments/assess-int-test-1/submit-for-review')
      .set('X-Case-Claim', createClaimToken('assess-int-test-1'))
      .send({
        firstName: 'Taylor',
        email: 'taylor@example.com',
        phone: '(555) 111-2222',
        hipaa: true,
      })
      .expect(200)

    expect(ok.body.submitted).toBe(true)
    // Facts go through the guarded write in lib/case-facts, so the consent lands
    // scoped to the revision it was read at rather than as a blind overwrite.
    expect(prisma.assessment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'assess-int-test-1' }),
        data: expect.objectContaining({
          facts: expect.stringContaining('"hipaa":true'),
        }),
      })
    )
    expect(prisma.leadSubmission.create).toHaveBeenCalledOnce()
  })

  it('POST /v1/sol/calculate returns SOL payload', async () => {
    const res = await request(app)
      .post('/v1/sol/calculate')
      .send({
        incidentDate: '2024-01-01',
        venue: { state: 'CA', county: 'Los Angeles' },
        claimType: 'auto',
      })
      .expect(200)
    expect(res.body.claim_type).toBe('auto')
    expect(res.body.daysRemaining).toBeDefined()
    expect(res.body.status).toMatch(/safe|warning|critical/)
    expect(res.body.citations.map((c: { citation: string }) => c.citation)).toEqual(['Cal. Code Civ. Proc. § 335.1'])
    expect(res.body.authority).toMatchObject({
      status: 'source_checked',
      attorneyReviewStatus: 'pending',
      defendantType: 'unknown',
      accrualDateBasis: 'incident_provisional',
      requiresAttorneyDeadlineVerification: true,
      reasons: ['attorney_review_pending', 'defendant_type_unknown', 'accrual_date_provisional'],
    })
    expect(res.body.authority.verification).toMatchObject({
      required: true,
      plaintiffNotice: 'Your filing deadline requires legal verification. Please speak with an attorney promptly.',
    })
  })

  it.each([
    ['2023-02-30', 'INVALID_DATE'],
    ['not a date', 'INVALID_DATE'],
    ['03/04/2023', 'AMBIGUOUS_DATE'],
  ])('POST /v1/sol/calculate rejects %s instead of guessing a date', async (incidentDate, code) => {
    const res = await request(app)
      .post('/v1/sol/calculate')
      .send({ incidentDate, venue: { state: 'FL' }, claimType: 'auto' })
      .expect(400)
    expect(res.body.code).toBe(code)
    expect(res.body.expiresAt).toBeUndefined()
  })

  it('POST /v1/sol/calculate keeps the deadline and flags attorney verification when authority is unverified', async () => {
    const res = await request(app)
      .post('/v1/sol/calculate')
      .send({
        incidentDate: '2025-06-01',
        venue: { state: 'MO' },
        claimType: 'auto',
      })
      .expect(200)
    expect(res.body.expiresAt).toBeDefined()
    expect(res.body.daysRemaining).toEqual(expect.any(Number))
    expect(res.body.citations).toEqual([])
    expect(res.body.authority).toMatchObject({
      status: 'not_verified',
      requiresAttorneyDeadlineVerification: true,
      reasons: ['unsupported_jurisdiction', 'defendant_type_unknown', 'accrual_date_provisional'],
      message: 'Legal authority not yet verified for this jurisdiction and claim type.',
    })
    expect(res.body.authority.deadlineNotice).toMatch(/deadline may still apply/)
  })

  it('POST /v1/sol/calculate uses recorded case facts, so claimants see the attorney-side date', async () => {
    const body = { incidentDate: '2025-06-15', venue: { state: 'CA' }, claimType: 'auto' }
    const facts = { intakeData: { incidentDateApproximate: true, branch: { defendantType: 'government' } } }
    const plain = await request(app).post('/v1/sol/calculate').send(body)
    const withFacts = await request(app).post('/v1/sol/calculate').send({ ...body, facts })
    expect(plain.body.expiresAt).toContain('2027-06-15')
    expect(plain.body.governmentClaim).toBeNull()
    expect(withFacts.body.expiresAt).toContain('2027-06-01')
    expect(withFacts.body.governmentClaim.dueAt).toContain('2025-12-01')
  })

  it('POST /v1/sol/calculate cites the CA government claim statute only for a government defendant', async () => {
    const res = await request(app)
      .post('/v1/sol/calculate')
      .send({
        incidentDate: '2025-06-01',
        venue: { state: 'CA' },
        claimType: 'auto',
        defendantType: 'government',
      })
      .expect(200)
    expect(res.body.citations.map((c: { citation: string }) => c.citation)).toEqual(['Cal. Gov. Code § 911.2'])
    expect(res.body.authority.requiresAttorneyDeadlineVerification).toBe(true)
  })

  it('GET /v1/sol/rules/CA returns rules object', async () => {
    const res = await request(app).get('/v1/sol/rules/CA').expect(200)
    expect(res.body.state).toBe('CA')
    expect(res.body.rules.auto.years).toBe(2)
  })

  it('POST /v1/predict/simulate returns deltas', async () => {
    const res = await request(app)
      .post('/v1/predict/simulate')
      .send({ base: {}, toggles: { increased_medical: true } })
      .expect(200)
    expect(res.body.deltas.overall).toBe(0.07)
  })
})
