import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./prisma', () => import('../test/universalPrismaMock'))
vi.mock('./claim-token', () => ({
  verifyClaimToken: (token: string) => (token === 'good-token' ? 'assess-1' : null),
}))

import { prisma } from './prisma'
import { resetUniversalPrismaMock } from '../test/universalPrismaMock'
import { canAccessAssessment, canReadAssessment, canWriteClaimantIntake, enforceAssessmentAccess, enforceAssessmentReadAccess, withoutClaimantContact } from './assessment-access'

function assessment(overrides: Partial<any> = {}) {
  return {
    id: 'assess-1',
    userId: 'user-1',
    lawFirmId: null,
    leadSubmission: null,
    ...overrides,
  }
}

function mockResponse() {
  const res = {
    setHeader: vi.fn(),
    status: vi.fn(),
    json: vi.fn(),
  }
  res.status.mockReturnValue(res)
  return res
}

describe('enforceAssessmentReadAccess claim token', () => {
  beforeEach(() => {
    resetUniversalPrismaMock()
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue(assessment() as any)
  })

  it('lets the guest who just submitted keep reading with their claim token', async () => {
    const res = mockResponse()

    const allowed = await enforceAssessmentReadAccess({
      assessmentId: 'assess-1',
      user: null,
      res: res as any,
      route: 'GET /assessments/:id',
      claimToken: 'good-token',
    })

    expect(allowed).toBe(true)
    expect(res.status).not.toHaveBeenCalled()
    expect(res.setHeader).toHaveBeenCalledWith('X-Robots-Tag', 'noindex, nofollow, noarchive')
  })

  it('does not let a claim token write, or open a different case', async () => {
    const write = mockResponse()
    const otherCase = mockResponse()

    expect(await enforceAssessmentReadAccess({
      assessmentId: 'assess-1',
      user: null,
      res: write as any,
      route: 'POST',
      access: 'write',
      claimToken: 'good-token',
    })).toBe(false)
    expect(write.status).toHaveBeenCalledWith(401)

    expect(await enforceAssessmentReadAccess({
      assessmentId: 'assess-1',
      user: null,
      res: otherCase as any,
      route: 'GET /assessments/:id',
      claimToken: 'token-for-someone-else',
    })).toBe(false)
    expect(otherCase.status).toHaveBeenCalledWith(401)
  })
})

describe('canReadAssessment', () => {
  beforeEach(() => {
    resetUniversalPrismaMock()
    vi.mocked(prisma.attorney.findFirst).mockResolvedValue(null as any)
    vi.mocked(prisma.firmMember.findMany).mockResolvedValue([] as any)
    vi.mocked(prisma.introduction.findFirst).mockResolvedValue(null as any)
  })

  it('reports not found for an unknown assessment', async () => {
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue(null as any)

    const result = await canReadAssessment('nope', null)

    expect(result).toMatchObject({ allowed: false, status: 404 })
  })

  it('allows an anonymous read of a pre-account intake', async () => {
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue(assessment({ userId: null }) as any)

    const result = await canReadAssessment('assess-1', null)

    expect(result).toMatchObject({ allowed: true, anonymous: true })
  })

  it('requires authentication once the case has an owner', async () => {
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue(assessment() as any)

    const result = await canReadAssessment('assess-1', null)

    expect(result).toMatchObject({ allowed: false, status: 401 })
  })

  describe('a guest case sent for review', () => {
    const routedGuest = (userId: string | null, email?: string) =>
      assessment({
        userId,
        user: email ? { email } : null,
        leadSubmission: { assignedAttorneyId: null, assignmentType: 'exclusive', status: 'submitted' },
      })

    it('is no longer readable by id alone, with or without a guest-case owner row', async () => {
      for (const row of [routedGuest(null), routedGuest('guest-u', 'guest+assess-1@caseiq.local')]) {
        vi.mocked(prisma.assessment.findUnique).mockResolvedValue(row as any)
        expect(await canReadAssessment('assess-1', null)).toMatchObject({ allowed: false, status: 401 })
      }
    })

    it('stays readable for the browser holding its claim token', async () => {
      vi.mocked(prisma.assessment.findUnique).mockResolvedValue(routedGuest(null) as any)
      const res = mockResponse()
      const access = await enforceAssessmentAccess({ assessmentId: 'assess-1', user: null, res: res as any, route: 'GET', claimToken: 'good-token' })
      expect(access).toEqual({ allowed: true, idOnly: false })
      expect(res.status).not.toHaveBeenCalled()
    })

    it('refuses an attorney whose offer on it is only pending', async () => {
      vi.mocked(prisma.assessment.findUnique).mockResolvedValue(routedGuest(null) as any)
      vi.mocked(prisma.attorney.findFirst).mockResolvedValue({ id: 'att-2', lawFirmId: null } as any)
      expect(await canReadAssessment('assess-1', { id: 'att-user', email: 'a@example.test' })).toMatchObject({ allowed: false, status: 403 })
    })

    it('still opens for the attorney who accepted it', async () => {
      vi.mocked(prisma.assessment.findUnique).mockResolvedValue(routedGuest(null) as any)
      vi.mocked(prisma.attorney.findFirst).mockResolvedValue({ id: 'att-1', lawFirmId: null } as any)
      vi.mocked(prisma.introduction.findFirst).mockResolvedValue({ id: 'i1', status: 'ACCEPTED' } as any)
      expect(await canReadAssessment('assess-1', { id: 'att-user', email: 'a@example.test' })).toMatchObject({ allowed: true })
    })

    it('keeps the claim-token rule for writes, so the claimant can still add documents', async () => {
      vi.mocked(prisma.assessment.findUnique).mockResolvedValue(routedGuest(null) as any)
      expect(await canAccessAssessment('assess-1', null, 'write')).toMatchObject({ allowed: true, anonymous: true })
      const noToken = mockResponse()
      expect(await enforceAssessmentReadAccess({ assessmentId: 'assess-1', user: null, res: noToken as any, route: 'POST', access: 'write' })).toBe(false)
      expect(noToken.status).toHaveBeenCalledWith(401)
    })
  })

  it('allows the owning plaintiff', async () => {
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue(assessment() as any)

    const result = await canReadAssessment('assess-1', { id: 'user-1' })

    expect(result.allowed).toBe(true)
  })

  it('refuses an unrelated logged-in user', async () => {
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue(assessment() as any)

    const result = await canReadAssessment('assess-1', { id: 'someone-else' })

    expect(result).toMatchObject({ allowed: false, status: 403 })
  })

  describe('case assistance specialists', () => {
    const specialist = { id: 'spec-1', role: 'specialist' }

    beforeEach(() => {
      vi.mocked(prisma.assessment.findUnique).mockResolvedValue(assessment() as any)
    })

    it('allows the specialist the case is assigned to', async () => {
      vi.mocked(prisma.caseAssistance.findUnique).mockResolvedValue({
        assignedSpecialistId: 'spec-1',
      } as any)

      expect((await canReadAssessment('assess-1', specialist)).allowed).toBe(true)
    })

    it('allows any specialist to read the unassigned pool they can pick up', async () => {
      vi.mocked(prisma.caseAssistance.findUnique).mockResolvedValue({
        assignedSpecialistId: null,
      } as any)

      expect((await canReadAssessment('assess-1', specialist)).allowed).toBe(true)
    })

    it('refuses a case another specialist owns', async () => {
      // The workbench itself scopes to your own cases plus the unassigned pool;
      // file reads must not be a wider door than the screen that links to them.
      vi.mocked(prisma.caseAssistance.findUnique).mockResolvedValue({
        assignedSpecialistId: 'spec-2',
      } as any)

      expect(await canReadAssessment('assess-1', specialist)).toMatchObject({
        allowed: false,
        status: 403,
      })
    })

    it('refuses a case that never entered the assistance queue', async () => {
      vi.mocked(prisma.caseAssistance.findUnique).mockResolvedValue(null as any)

      expect(await canReadAssessment('assess-1', specialist)).toMatchObject({
        allowed: false,
        status: 403,
      })
    })
  })

  it('allows an admin', async () => {
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue(assessment() as any)

    const result = await canReadAssessment('assess-1', { id: 'admin-1', role: 'admin' })

    expect(result.allowed).toBe(true)
  })

  it('allows the attorney holding the case', async () => {
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue(
      assessment({ leadSubmission: { assignedAttorneyId: 'att-1', assignmentType: 'exclusive', status: 'retained', routingLocked: true } }) as any,
    )
    vi.mocked(prisma.attorney.findFirst).mockResolvedValue({ id: 'att-1', lawFirmId: 'firm-1' } as any)

    const result = await canReadAssessment('assess-1', { id: 'user-att', email: 'a@f.com' })

    expect(result.allowed).toBe(true)
  })

  // Routing assigns the lead and stamps the firm when it offers the case, and a
  // decline or expiry clears neither.
  it('refuses the attorney routing assigned while the case is unlocked (pending, declined or expired offer)', async () => {
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue(
      assessment({ leadSubmission: { assignedAttorneyId: 'att-1', assignmentType: 'shared', status: 'submitted', routingLocked: false } }) as any,
    )
    vi.mocked(prisma.attorney.findFirst).mockResolvedValue({ id: 'att-1', lawFirmId: 'firm-1' } as any)
    vi.mocked(prisma.introduction.findFirst).mockResolvedValue(null)

    const result = await canReadAssessment('assess-1', { id: 'user-att', email: 'a@f.com' })

    expect(result.allowed).toBe(false)
  })

  it('refuses members of the firm routing stamped on an unlocked case', async () => {
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue(
      assessment({ lawFirmId: 'firm-1', leadSubmission: { assignedAttorneyId: 'att-1', assignmentType: 'shared', status: 'submitted', routingLocked: false } }) as any,
    )
    vi.mocked(prisma.attorney.findFirst).mockResolvedValue({ id: 'att-colleague', lawFirmId: 'firm-1' } as any)
    vi.mocked(prisma.firmMember.findMany).mockResolvedValue([{ lawFirmId: 'firm-1' }] as any)
    vi.mocked(prisma.introduction.findFirst).mockResolvedValue(null)

    const result = await canReadAssessment('assess-1', { id: 'user-colleague', email: 'c@f.com' })

    expect(result.allowed).toBe(false)
  })

  it('refuses a firm whose stale stamp outlived a rival firm accepting the case', async () => {
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue(
      assessment({ lawFirmId: 'firm-1', leadSubmission: { assignedAttorneyId: 'att-rival', assignmentType: 'exclusive', status: 'contacted', routingLocked: true } }) as any,
    )
    vi.mocked(prisma.attorney.findFirst).mockResolvedValue({ id: 'att-colleague', lawFirmId: 'firm-1' } as any)
    vi.mocked(prisma.firmMember.findMany).mockResolvedValue([{ lawFirmId: 'firm-1' }] as any)
    vi.mocked(prisma.introduction.findFirst).mockResolvedValue(null)
    vi.mocked(prisma.attorney.count).mockResolvedValue(0)

    const result = await canReadAssessment('assess-1', { id: 'user-colleague', email: 'c@f.com' })

    expect(result.allowed).toBe(false)
  })

  it('allows members of the firm holding a locked case', async () => {
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue(
      assessment({ lawFirmId: 'firm-1', leadSubmission: { assignedAttorneyId: 'att-1', assignmentType: 'exclusive', status: 'contacted', routingLocked: true } }) as any,
    )
    vi.mocked(prisma.attorney.findFirst).mockResolvedValue({ id: 'att-colleague', lawFirmId: 'firm-1' } as any)
    vi.mocked(prisma.firmMember.findMany).mockResolvedValue([{ lawFirmId: 'firm-1' }] as any)
    vi.mocked(prisma.introduction.findFirst).mockResolvedValue(null)
    vi.mocked(prisma.attorney.count).mockResolvedValue(1)

    const result = await canReadAssessment('assess-1', { id: 'user-colleague', email: 'c@f.com' })

    expect(result.allowed).toBe(true)
  })

  it('refuses an attorney whose offer is still pending; the case itself needs an accepted one', async () => {
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue(
      assessment({ leadSubmission: { assignedAttorneyId: 'other', assignmentType: 'shared', status: 'submitted' } }) as any,
    )
    vi.mocked(prisma.attorney.findFirst).mockResolvedValue({ id: 'att-2', lawFirmId: null } as any)
    vi.mocked(prisma.introduction.findFirst).mockImplementation(async (args: any) =>
      args?.where?.status === 'ACCEPTED' ? null : ({ id: 'intro-1', status: 'PENDING' } as any),
    )

    const result = await canReadAssessment('assess-1', { id: 'user-att2', email: 'b@f.com' })

    expect(result).toMatchObject({ allowed: false, status: 403 })
    expect(prisma.introduction.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ status: 'ACCEPTED' }),
    }))
  })

  it('does not let a pending marketplace offer authorize a write', async () => {
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue(
      assessment({ leadSubmission: { assignedAttorneyId: 'other', assignmentType: 'shared', status: 'submitted' } }) as any,
    )
    vi.mocked(prisma.attorney.findFirst).mockResolvedValue({ id: 'att-2', lawFirmId: null } as any)
    vi.mocked(prisma.introduction.findFirst).mockResolvedValue(null as any)

    const result = await canAccessAssessment(
      'assess-1',
      { id: 'user-att2', email: 'b@f.com' },
      'write',
    )

    expect(result).toMatchObject({ allowed: false, status: 403 })
    expect(prisma.introduction.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ status: 'ACCEPTED' }),
    }))
  })

  it.each(['DECLINED', 'EXPIRED'])('refuses an attorney whose introduction is %s', async (status) => {
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue(assessment() as any)
    vi.mocked(prisma.attorney.findFirst).mockResolvedValue({ id: 'att-2', lawFirmId: null } as any)
    vi.mocked(prisma.introduction.findFirst).mockResolvedValue(null as any)

    const result = await canReadAssessment('assess-1', { id: 'user-att2', email: 'b@f.com' })

    expect(result).toMatchObject({ allowed: false, status: 403 })
    expect(prisma.introduction.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ status: 'ACCEPTED' }),
    }))
  })

  it('allows an accepted introduction to authorize a write', async () => {
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue(assessment() as any)
    vi.mocked(prisma.attorney.findFirst).mockResolvedValue({ id: 'att-2', lawFirmId: null } as any)
    vi.mocked(prisma.introduction.findFirst).mockImplementation(async (args: any) =>
      args?.where?.status === 'ACCEPTED'
        ? ({ id: 'intro-1', status: 'ACCEPTED' } as any)
        : null,
    )

    const result = await canAccessAssessment(
      'assess-1',
      { id: 'user-att2', email: 'b@f.com' },
      'write',
    )

    expect(result.allowed).toBe(true)
  })

  it('refuses an attorney with no offer on the case', async () => {
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue(
      assessment({ leadSubmission: { assignedAttorneyId: 'other', assignmentType: 'exclusive', status: 'retained' } }) as any,
    )
    vi.mocked(prisma.attorney.findFirst).mockResolvedValue({ id: 'att-3', lawFirmId: 'firm-9' } as any)

    const result = await canReadAssessment('assess-1', { id: 'user-att3', email: 'c@f.com' })

    expect(result).toMatchObject({ allowed: false, status: 403 })
  })

  it('allows staff at the firm holding the case', async () => {
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue(assessment({ lawFirmId: 'firm-1' }) as any)
    vi.mocked(prisma.firmMember.findMany).mockResolvedValue([{ lawFirmId: 'firm-1' }] as any)

    const result = await canReadAssessment('assess-1', { id: 'user-staff' })

    expect(result.allowed).toBe(true)
  })

  it('refuses staff at a different firm', async () => {
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue(assessment({ lawFirmId: 'firm-1' }) as any)
    vi.mocked(prisma.firmMember.findMany).mockResolvedValue([{ lawFirmId: 'firm-2' }] as any)

    const result = await canReadAssessment('assess-1', { id: 'user-staff' })

    expect(result).toMatchObject({ allowed: false, status: 403 })
  })

  it('does not treat stale Attorney.lawFirmId as active firm membership', async () => {
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue(assessment({ lawFirmId: 'firm-1' }) as any)
    vi.mocked(prisma.attorney.findFirst).mockResolvedValue({ id: 'att-4', lawFirmId: 'firm-1' } as any)
    vi.mocked(prisma.firmMember.findMany).mockResolvedValue([] as any)

    const result = await canReadAssessment('assess-1', { id: 'user-att4', email: 'stale@f.com' })

    expect(result).toMatchObject({ allowed: false, status: 403 })
  })
})

describe('canWriteClaimantIntake', () => {
  beforeEach(() => resetUniversalPrismaMock())

  const load = (row: Partial<any> | null) =>
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue(row ? (assessment(row) as any) : null)

  it('lets the browser holding the case claim token write an unsent ownerless case, and nobody else', async () => {
    const token = 'good-token'
    load({ userId: null, user: null, leadSubmission: null })
    expect(await canWriteClaimantIntake('assess-1', null, token)).toMatchObject({ allowed: true, anonymous: true })
    expect(await canWriteClaimantIntake('assess-1', null)).toMatchObject({ allowed: false, status: 401 })
    expect(await canWriteClaimantIntake('assess-1', null, 'token-for-another-case')).toMatchObject({ allowed: false, status: 401 })
    load({ userId: 'guest-1', user: { email: 'guest+assess-1@caseiq.local' }, leadSubmission: null })
    expect(await canWriteClaimantIntake('assess-1', null, token)).toMatchObject({ allowed: true })
    expect(await canWriteClaimantIntake('assess-1', null)).toMatchObject({ allowed: false, status: 401 })
  })

  it('stops treating the id as a credential once the case is sent for review', async () => {
    load({ userId: null, user: null, leadSubmission: { id: 'lead-1' } })
    expect(await canWriteClaimantIntake('assess-1', null)).toMatchObject({ allowed: false, status: 401 })
    load({ userId: 'guest-1', user: { email: 'guest+assess-1@caseiq.local' }, leadSubmission: { id: 'lead-1' } })
    expect(await canWriteClaimantIntake('assess-1', { id: 'attorney-user-1' })).toMatchObject({ allowed: false, status: 401 })
  })

  it('allows only the owner on an owned case, submitted or not', async () => {
    load({ userId: 'user-1', user: { email: 'jordan.synthetic@example.test' }, leadSubmission: { id: 'lead-1' } })
    expect(await canWriteClaimantIntake('assess-1', { id: 'user-1' })).toMatchObject({ allowed: true })
    expect(await canWriteClaimantIntake('assess-1', { id: 'attorney-user-1' })).toMatchObject({ allowed: false, status: 403 })
    expect(await canWriteClaimantIntake('assess-1', null)).toMatchObject({ allowed: false, status: 403 })
  })

  it('answers 404 for an unknown case', async () => {
    load(null)
    expect(await canWriteClaimantIntake('missing', null)).toMatchObject({ allowed: false, status: 404 })
  })
})

describe('enforceAssessmentAccess and claimant contact', () => {
  beforeEach(() => {
    resetUniversalPrismaMock()
  })

  const run = (claimToken?: string) =>
    enforceAssessmentAccess({ assessmentId: 'assess-1', user: null, res: mockResponse() as any, route: 'GET /assessments/:id', claimToken })

  it('marks an ownerless case read by its id alone, as QA case cmxyz7ilp001hqup1lj1pzf7h was', async () => {
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue(assessment({ userId: null }) as any)
    expect(await run()).toEqual({ allowed: true, idOnly: true })
  })

  it('treats the browser holding the claim token as the claimant', async () => {
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue(assessment({ userId: null }) as any)
    expect(await run('good-token')).toEqual({ allowed: true, idOnly: false })
  })

  it('strips name and contact details, and keeps the rest of the case', () => {
    const facts = {
      incident: { date: '2026-11-02' },
      plaintiffContext: { email: 'sri@example.com', phone: '+16465550100', firstName: 'Sri', lastName: 'R', attorneyStatus: 'no' },
      intakeData: { narrative: 'Hit from behind.', contact: { email: 'sri@example.com', phone: '+16465550100' } },
    }
    const out = withoutClaimantContact(facts)
    expect(JSON.stringify(out)).not.toMatch(/sri@example\.com|6465550100|"Sri"/)
    expect(out.plaintiffContext).toEqual({ attorneyStatus: 'no' })
    expect(out.intakeData).toEqual({ narrative: 'Hit from behind.' })
    expect(out.incident).toEqual({ date: '2026-11-02' })
    expect(facts.plaintiffContext.email).toBe('sri@example.com')
  })
})
