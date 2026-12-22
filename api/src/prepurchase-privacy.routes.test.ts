import { beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'

// Synthetic claimant. Nothing here is, or resembles, a real person.
const CLAIMANT = {
  firstName: 'Jordan',
  lastName: 'Synthetic',
  email: 'jordan.synthetic@example.test',
  phone: '(555) 010-0199',
  zip: '90012',
}

// Canaries planted in nested data; none may appear in an unaccepted response.
const CANARY = {
  email: 'canary.7f3a@example.test',
  phone: '555-010-0177',
  claimNumber: 'CANARY-CLM-7F3A',
  party: 'Canarius Partyname',
  adjuster: 'Canaria Adjustername',
  street: '4417 Canary Lane',
}

vi.mock('./lib/auth', () => {
  const users: Record<string, any> = {
    attorney: { id: 'attorney-user-1', email: 'attorney@example.com', role: 'attorney', isActive: true },
    stranger: { id: 'attorney-user-2', email: 'stranger@example.com', role: 'attorney', isActive: true },
    otherfirm: { id: 'attorney-user-3', email: 'otherfirm@example.com', role: 'attorney', isActive: true },
    plaintiff: { id: 'claimant-user-1', email: 'jordan.synthetic@example.test', role: 'plaintiff', isActive: true },
  }
  const resolveUser = (req: any) => {
    const header = req.headers.authorization
    if (!header || !header.startsWith('Bearer ')) return null
    return users[header.substring(7)] ?? null
  }
  return {
    authMiddleware: (req: any, res: any, next: any) => {
      const user = resolveUser(req)
      if (!user) return res.status(401).json({ error: 'No token provided' })
      req.user = user
      next()
    },
    optionalAuthMiddleware: (req: any, _res: any, next: any) => {
      const user = resolveUser(req)
      if (user) req.user = user
      next()
    },
    requireRole: (roles: string[]) => (req: any, res: any, next: any) =>
      req.user && roles.includes(req.user.role) ? next() : res.status(403).json({ error: 'Insufficient privileges' }),
    generateToken: vi.fn(),
    verifyToken: vi.fn(),
    authMiddlewareAllowPendingMfa: (_req: any, _res: any, next: any) => next(),
  }
})
vi.mock('./lib/prisma', () => import('./test/universalPrismaMock'))

import { buildApp } from './build-app'
import { prisma } from './lib/prisma'
import { resetUniversalPrismaMock } from './test/universalPrismaMock'
import { createClaimToken } from './lib/claim-token'

function syntheticFacts() {
  return {
    claimType: 'auto',
    venue: { state: 'CA', county: 'Los Angeles' },
    incident: {
      date: '2026-11-02',
      location: 'Los Angeles, Los Angeles County, CA',
      narrative: `Auto accident near ${CANARY.street}. crashType: rear_end`,
      parties: [{ role: 'other_driver', name: CANARY.party, phone: CANARY.phone }],
    },
    injuries: [{ description: 'moderate', bodyParts: [{ part: 'neck', severity: 'moderate' }] }],
    treatment: [{ type: 'physical_therapy', provider: 'County PT', notes: `Front desk can reach me at ${CANARY.phone}` }],
    liability: { fault: 'other_driver', comparativeNegligence: 0, witnessName: CANARY.party },
    insurance: { carrierName: 'Acme Mutual', policy_limit: 30000, claim_number: CANARY.claimNumber, adjusterName: CANARY.adjuster, adjusterEmail: CANARY.email },
    plaintiffContext: { firstName: CLAIMANT.firstName, lastName: CLAIMANT.lastName, email: CLAIMANT.email, phone: CLAIMANT.phone },
    intakeData: {
      contact: { firstName: CLAIMANT.firstName, lastName: CLAIMANT.lastName, email: CLAIMANT.email, phone: CLAIMANT.phone },
      narrative: `I'm ${CLAIMANT.firstName} ${CLAIMANT.lastName}. Call me at ${CLAIMANT.phone}. I was rear-ended at a light.`,
      incidentZip: CLAIMANT.zip,
      injuryType: 'vehicle',
      deep: { nested: { contactBackup: CANARY.email } },
    },
    damages: { med_charges: 7500 },
  }
}

function leaksIdentity(body: unknown): string[] {
  const text = JSON.stringify(body)
  return [CLAIMANT.email, CLAIMANT.phone, '010-0199', CLAIMANT.lastName, CLAIMANT.zip, ...Object.values(CANARY), '010-0177'].filter((needle) =>
    text.includes(needle),
  )
}

describe('pre-purchase claimant privacy (synthetic lead, pending offer)', () => {
  const app = buildApp()

  let leadStatus = 'submitted'
  let introStatus: 'PENDING' | 'ACCEPTED' | 'DECLINED' | 'EXPIRED' | null = 'PENDING'
  let assignmentType = 'exclusive'
  let assignedAttorneyId: string | null = null

  beforeEach(() => {
    resetUniversalPrismaMock()
    leadStatus = 'submitted'
    introStatus = 'PENDING'
    assignmentType = 'exclusive'
    assignedAttorneyId = null
    vi.mocked(prisma.attorney.findFirst).mockImplementation(async (args: any) => {
      const email = args?.where?.email
      if (email === 'attorney@example.com') return { id: 'attorney-record-1', email, isVerified: true, lawFirmId: null } as any
      if (email === 'stranger@example.com') return { id: 'attorney-record-2', email, isVerified: true, lawFirmId: null } as any
      if (email === 'otherfirm@example.com') return { id: 'attorney-record-3', email, isVerified: true, lawFirmId: 'firm-2' } as any
      return null
    })
    vi.mocked(prisma.leadSubmission.findUnique).mockImplementation(async () => ({
      id: 'lead-1',
      assessmentId: 'asm-1',
      status: leadStatus,
      assignmentType,
      assignedAttorneyId: introStatus === 'ACCEPTED' ? 'attorney-record-1' : assignedAttorneyId,
    }) as any)
    // By default the attorney holds a PENDING offer: routed, not yet accepted or paid.
    vi.mocked(prisma.introduction.findFirst).mockImplementation(async (args: any) => {
      if (args?.where?.attorneyId !== 'attorney-record-1') return null
      const wanted = args?.where?.status
      const matches = !!introStatus && (wanted === introStatus || (wanted?.in || []).includes(introStatus))
      return matches ? ({ id: 'intro-1', status: introStatus, attorneyId: 'attorney-record-1' } as any) : null
    })
    // Only queries scoped to the routed attorney match, as the real `where` would.
    vi.mocked(prisma.leadSubmission.findFirst).mockImplementation(async (args: any) => !JSON.stringify(args?.where ?? {}).includes('attorney-record-1') ? null : ({
      id: 'lead-1',
      assessmentId: 'asm-1',
      status: leadStatus,
      submittedAt: new Date('2026-12-20T00:00:00Z'),
      evidenceChecklist: null,
      sourceDetails: null,
      assessment: {
        id: 'asm-1',
        claimType: 'auto',
        venueState: 'CA',
        venueCounty: 'Los Angeles',
        facts: JSON.stringify(syntheticFacts()),
        files: [{ originalName: 'Jordan_Synthetic_MRI.pdf', mimetype: 'application/pdf', createdAt: new Date('2026-12-20T00:00:00Z') }],
      },
      conflictChecks: [],
      qualityReports: [],
    }) as any)
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue({
      id: 'asm-1',
      userId: 'claimant-user-1',
      claimType: 'auto',
      venueState: 'CA',
      venueCounty: 'Los Angeles',
      status: 'COMPLETED',
      caseName: null,
      referenceCode: 'CCIQ-SYN001',
      facts: JSON.stringify(syntheticFacts()),
      evidenceFiles: [],
      predictions: [],
      user: { id: 'claimant-user-1', firstName: CLAIMANT.firstName, lastName: CLAIMANT.lastName, email: CLAIMANT.email },
    } as any)
  })

  it('GET /leads/:leadId does not disclose the claimant before acceptance', async () => {
    const res = await request(app).get('/v1/attorney-dashboard/leads/lead-1').set('Authorization', 'Bearer attorney')
    expect(res.status).toBe(200)
    expect(leaksIdentity(res.body)).toEqual([])
    const facts = JSON.parse(res.body.assessment.facts)
    expect(facts.intakeData).toBeUndefined()
    expect(facts.claimType).toBe('auto')
  })

  it('GET /leads/:leadId/quality does not disclose the claimant or their file names before acceptance', async () => {
    const res = await request(app).get('/v1/attorney-dashboard/leads/lead-1/quality').set('Authorization', 'Bearer attorney')
    expect(res.status).toBe(200)
    expect(leaksIdentity(res.body)).toEqual([])
  })

  it.each([
    'evidence',
    'medical-chronology',
    'document-findings',
    'insurance',
    'representation',
    'client-invite',
    'case-contacts',
    'notes',
    'demand-letters',
    'decision-intelligence',
  ])('a pending offer does not open GET /leads/:leadId/%s', async (path) => {
    const res = await request(app).get(`/v1/attorney-dashboard/leads/lead-1/${path}`).set('Authorization', 'Bearer attorney')
    expect(res.status).toBe(403)
  })

  it('discloses the claimant once the attorney has accepted the case', async () => {
    leadStatus = 'contacted'
    introStatus = 'ACCEPTED'
    const res = await request(app).get('/v1/attorney-dashboard/leads/lead-1').set('Authorization', 'Bearer attorney')
    expect(res.status).toBe(200)
    expect(leaksIdentity(res.body)).toContain(CLAIMANT.email)
    const evidence = await request(app).get('/v1/attorney-dashboard/leads/lead-1/evidence').set('Authorization', 'Bearer attorney')
    expect(evidence.status).not.toBe(403)
  })

  it.each(['damage-estimates', 'treatment-status'])(
    'an attorney holding the case id cannot change a submitted guest case through POST /assessments/:id/%s',
    async (path) => {
      vi.mocked(prisma.assessment.findUnique).mockResolvedValue({
        id: 'asm-1',
        userId: 'guest-1',
        user: { email: 'guest+asm-1@caseiq.local' },
        leadSubmission: { id: 'lead-1' },
      } as any)
      const body = path === 'damage-estimates' ? { medicalBillsEstimate: 250000 } : { stillTreating: true }
      const res = await request(app).post(`/v1/assessments/asm-1/${path}`).set('Authorization', 'Bearer attorney').send(body)
      expect(res.status).toBe(401)
      expect(prisma.assessment.update).not.toHaveBeenCalled()
    },
  )

  it('keeps the pre-purchase preview commercially useful', async () => {
    const res = await request(app).get('/v1/attorney-dashboard/leads/lead-1').set('Authorization', 'Bearer attorney')
    const facts = JSON.parse(res.body.assessment.facts)
    expect(facts).toMatchObject({
      claimType: 'auto',
      venue: { state: 'CA', county: 'Los Angeles' },
      incident: { date: '2026-11-02' },
      injuries: [{ bodyParts: [{ part: 'neck', severity: 'moderate' }] }],
      treatment: [{ type: 'physical_therapy', provider: 'County PT' }],
      liability: { fault: 'other_driver' },
      insurance: { carrierName: 'Acme Mutual', policy_limit: 30000 },
      damages: { med_charges: 7500 },
    })
    expect(facts.incident.narrative).toContain('rear_end')
  })

  it.each(['DECLINED', 'EXPIRED'] as const)('a %s offer confers no access at all', async (status) => {
    introStatus = status
    const res = await request(app).get('/v1/attorney-dashboard/leads/lead-1').set('Authorization', 'Bearer attorney')
    expect(res.status).toBe(403)
    expect(leaksIdentity(res.body)).toEqual([])
  })

  it('a pending offer stays de-identified after another firm acquires and contacts the claimant', async () => {
    // Fee unpaid or failed: the offer never became ACCEPTED, while the lead moved on for someone else.
    leadStatus = 'contacted'
    assignedAttorneyId = 'attorney-record-9'
    const detail = await request(app).get('/v1/attorney-dashboard/leads/lead-1').set('Authorization', 'Bearer attorney')
    expect(detail.status).toBe(200)
    expect(leaksIdentity(detail.body)).toEqual([])
    const quality = await request(app).get('/v1/attorney-dashboard/leads/lead-1/quality').set('Authorization', 'Bearer attorney')
    expect(leaksIdentity(quality.body)).toEqual([])
  })

  it('a verified attorney browsing the shared pool never sees who an acquired case belongs to', async () => {
    introStatus = null
    assignmentType = 'shared'
    leadStatus = 'contacted'
    assignedAttorneyId = 'attorney-record-9'
    const res = await request(app).get('/v1/attorney-dashboard/leads/lead-1').set('Authorization', 'Bearer stranger')
    expect(leaksIdentity(res.body)).toEqual([])
  })

  it('an attorney from another firm with no offer is refused', async () => {
    const res = await request(app).get('/v1/attorney-dashboard/leads/lead-1').set('Authorization', 'Bearer otherfirm')
    expect(res.status).toBe(403)
    expect(leaksIdentity(res.body)).toEqual([])
  })

  it('needs the claimant browser token for routing decisions on an account-less submitted case', async () => {
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue({ id: 'asm-1', userId: null } as any)
    for (const path of ['routing/pending-batch/decline', 'routing/authorization/withdraw']) {
      const byId = await request(app).post(`/v1/assessments/asm-1/${path}`).send({})
      expect(byId.status).toBe(401)
      const withToken = await request(app)
        .post(`/v1/assessments/asm-1/${path}`)
        .set('X-Case-Claim', createClaimToken('asm-1'))
        .send({})
      expect(withToken.status).not.toBe(401)
      const otherCase = await request(app)
        .post(`/v1/assessments/asm-1/${path}`)
        .set('X-Case-Claim', createClaimToken('asm-2'))
        .send({})
      expect(otherCase.status).toBe(401)
    }
  })

  it('refuses attorneys with no offer, claimants and anonymous callers', async () => {
    const stranger = await request(app).get('/v1/attorney-dashboard/leads/lead-1').set('Authorization', 'Bearer stranger')
    expect(stranger.status).toBe(403)
    const strangerQuality = await request(app).get('/v1/attorney-dashboard/leads/lead-1/quality').set('Authorization', 'Bearer stranger')
    expect(leaksIdentity(strangerQuality.body)).toEqual([])
    const claimant = await request(app).get('/v1/attorney-dashboard/leads/lead-1').set('Authorization', 'Bearer plaintiff')
    expect([401, 403]).toContain(claimant.status)
    const anonymous = await request(app).get('/v1/attorney-dashboard/leads/lead-1')
    expect(anonymous.status).toBe(401)
  })
})
