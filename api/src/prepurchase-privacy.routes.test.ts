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
    firmadmin: { id: 'attorney-user-4', email: 'firmadmin@example.com', role: 'attorney', isActive: true },
    firmstaff: { id: 'staff-user-1', email: 'paralegal@example.com', role: 'attorney', isActive: true },
    outsidestaff: { id: 'staff-user-2', email: 'outside.paralegal@example.com', role: 'attorney', isActive: true },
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

// Firm roles for the synthetic firm (firm-1) whose attorney holds the offer, and
// for a member of an unrelated firm. Every other caller belongs to no firm.
vi.mock('./lib/firm-access', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/firm-access')>()
  const ALL = ['view_all_cases', 'review_cases', 'view_case_documents', 'edit_cases']
  const roles: Record<string, any> = {
    'attorney-user-4': { lawFirmId: 'firm-1', role: 'firm_admin', permissions: ALL },
    'staff-user-1': { lawFirmId: 'firm-1', role: 'paralegal', permissions: ALL },
    'staff-user-2': { lawFirmId: 'firm-2', role: 'paralegal', permissions: ALL },
  }
  const access = async (_db: unknown, user: any) => {
    const role = roles[user?.id]
    return role ? { ...role, userId: user.id, memberId: `member-${user.id}` } : null
  }
  return { ...actual, resolveFirmAccess: access, resolveMemberAccess: access }
})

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
  let routed = false

  beforeEach(() => {
    resetUniversalPrismaMock()
    leadStatus = 'submitted'
    introStatus = 'PENDING'
    assignmentType = 'exclusive'
    assignedAttorneyId = null
    routed = false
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
      // Acceptance is the only thing in this suite that locks the case, as in `claimCaseForAttorney`.
      routingLocked: introStatus === 'ACCEPTED',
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

  it('keeps the pre-purchase preview commercially useful without the claimant’s own words', async () => {
    const res = await request(app).get('/v1/attorney-dashboard/leads/lead-1').set('Authorization', 'Bearer attorney')
    const facts = JSON.parse(res.body.assessment.facts)
    expect(facts).toMatchObject({
      claimType: 'auto',
      venue: { state: 'CA', county: 'Los Angeles' },
      incident: { date: '2026-11' },
      injuries: [{ bodyParts: [{ part: 'neck', severity: 'moderate' }] }],
      treatment: [{ type: 'physical_therapy' }],
      liability: { fault: 'other_driver' },
      insurance: { policy_limit: 30000 },
      damages: { med_charges: 7500 },
    })
    expect(facts.incident.narrative).toBeUndefined()
    expect(res.body.assessment.prePurchaseSummary).toMatchObject({
      headline: 'Auto · Los Angeles County, CA',
      injuries: { overallSeverity: 'moderate', bodyParts: [{ part: 'neck', severity: 'moderate' }] },
      treatment: { types: ['physical_therapy'] },
      damages: { medicalCharges: '$5k–$10k' },
      insurance: { policyLimit: '$30,000' },
    })
  })

  it('an adversarial story reaches no unaccepted response: unknown, lowercase and misspelled names, minors, employers, handles', async () => {
    const story = [
      'jordan synthetic here, sometimes spelled Jordon Synthetik.',
      'Thaddeus Quorrington saw it. My daughter Mabel Canarychild (7) attends Canary Elementary.',
      'I work at Canaryworks Logistics. Reach me at @jordan_canary_ig or facebook.com/jordan.canary.7,',
      'jordan.s+canary@example.test, 555.010.0123, +1 555 010 0125. I live at 88 Canary Ridge Rd Apt 4B.',
    ].join(' ')
    const facts = {
      ...syntheticFacts(),
      incident: { date: '2026-11-02', narrative: story, timeline: [{ label: 'Called Thaddeus Quorrington', order: 1 }] },
      injuries: [{ description: 'moderate', otherDescription: 'Quorrington bumper', minor: { name: 'Mabel Canarychild', school: 'Canary Elementary', age: 7 } }],
      liability: { fault: 'other_driver', deep: { nested: { ref: 'pn-99887766', plate: '8cny123', who: 'quorrington' } } },
    }
    vi.mocked(prisma.leadSubmission.findFirst).mockImplementation(async (args: any) =>
      !JSON.stringify(args?.where ?? {}).includes('attorney-record-1')
        ? null
        : ({
            id: 'lead-1',
            assessmentId: 'asm-1',
            status: 'submitted',
            submittedAt: new Date('2026-12-20T00:00:00Z'),
            evidenceChecklist: null,
            sourceDetails: null,
            assessment: {
              id: 'asm-1', claimType: 'auto', venueState: 'CA', venueCounty: 'Los Angeles', caseName: 'Synthetic v. Quorrington',
              facts: JSON.stringify(facts),
              files: [{ originalName: 'Mabel Canarychild school note.pdf', mimetype: 'application/pdf', createdAt: new Date('2026-12-20T00:00:00Z') }],
            },
            conflictChecks: [],
            qualityReports: [],
          }) as any,
    )
    for (const path of ['', '/quality']) {
      const res = await request(app).get(`/v1/attorney-dashboard/leads/lead-1${path}`).set('Authorization', 'Bearer attorney')
      expect(res.status).toBe(200)
      const needles = [/synthetic(?!_)/i, /synthetik/i, /quorrington/i, /canarychild/i, /canary elementary/i, /canaryworks/i, /jordan_canary/i, /facebook\.com/i, /jordan\.s\+canary/i, /555[\s.-]?010/, /canary ridge/i, /99887766/, /8cny123/i]
      const leakedAt = (value: unknown, at: string): string[] =>
        typeof value === 'string'
          ? needles.filter((n) => n.test(value)).map((n) => `${at} ${n}`)
          : value && typeof value === 'object'
            ? Object.entries(value).flatMap(([k, v]) => leakedAt(k === 'facts' && typeof v === 'string' ? JSON.parse(v) : v, `${at}.${k}`))
            : []
      expect(leakedAt(res.body, path || 'detail')).toEqual([])
    }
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

  describe('firm colleagues of the attorney holding the offer', () => {
    beforeEach(() => {
      const attorneyLookup = vi.mocked(prisma.attorney.findFirst).getMockImplementation()!
      vi.mocked(prisma.attorney.findFirst).mockImplementation(async (args: any) => {
        if (args?.where?.email === 'firmadmin@example.com') {
          return { id: 'attorney-record-4', email: 'firmadmin@example.com', isVerified: true, lawFirmId: 'firm-1' } as any
        }
        return attorneyLookup(args)
      })
      vi.mocked((prisma as any).firmMember.findFirst).mockImplementation(async (args: any) => {
        const userId = args?.where?.userId
        if (userId === 'staff-user-1') return { id: 'member-staff-1', lawFirmId: 'firm-1', role: 'paralegal' }
        if (userId === 'staff-user-2') return { id: 'member-staff-2', lawFirmId: 'firm-2', role: 'paralegal' }
        return null
      })
      // The firm-ownership lookup as the database would answer it: the offer is
      // held by attorney-record-1 at firm-1, and an accepted-only query matches
      // only once that offer is ACCEPTED.
      const leadLookup = vi.mocked(prisma.leadSubmission.findFirst).getMockImplementation()!
      vi.mocked(prisma.leadSubmission.findFirst).mockImplementation(async (args: any) => {
        const where = JSON.stringify(args?.where ?? {})
        if (where.includes('"assignedAttorney":{"lawFirmId"')) {
          if (!where.includes('"lawFirmId":"firm-1"') || !introStatus) return null
          // `routed`: assigned to attorney-record-1 and stamped to firm-1 at offer time, as the
          // routing engine does; the row matches unless the query also demands the lock.
          if (routed && introStatus !== 'ACCEPTED') return where.includes('"routingLocked":true') ? null : ({ id: 'lead-1' } as any)
          if (!where.includes('"introductions"')) return introStatus === 'ACCEPTED' ? ({ id: 'lead-1' } as any) : null
          if (where.includes('"status":"ACCEPTED"')) return introStatus === 'ACCEPTED' ? ({ id: 'lead-1' } as any) : null
          const excluded: string[] = args?.where?.OR?.find((t: any) => t?.assessment?.introductions)?.assessment
            .introductions.some.status?.notIn ?? []
          return excluded.includes(introStatus) ? null : ({ id: 'lead-1' } as any)
        }
        return leadLookup(args)
      })
    })

    it.each(['firmadmin', 'firmstaff'])(
      'a %s at the offer-holding firm cannot open the identified case before acceptance',
      async (caller) => {
        for (const path of ['evidence', 'medical-chronology', 'insurance', 'case-contacts', 'demand-letters']) {
          const res = await request(app).get(`/v1/attorney-dashboard/leads/lead-1/${path}`).set('Authorization', `Bearer ${caller}`)
          expect(res.status, `${caller} GET ${path}`).toBe(403)
          expect(leaksIdentity(res.body)).toEqual([])
        }
      },
    )

    it.each(['DECLINED', 'EXPIRED'] as const)('a colleague’s %s offer opens nothing for the firm admin', async (status) => {
      introStatus = status
      const res = await request(app).get('/v1/attorney-dashboard/leads/lead-1/evidence').set('Authorization', 'Bearer firmadmin')
      expect(res.status).toBe(403)
    })

    // A solo attorney is their own firm admin, so this is also the attorney who
    // turned the offer down reaching it again through their firm.
    it.each(['DECLINED', 'EXPIRED'] as const)('a colleague’s %s offer does not keep the preview open to the firm', async (status) => {
      introStatus = status
      for (const path of ['', '/quality']) {
        const res = await request(app).get(`/v1/attorney-dashboard/leads/lead-1${path}`).set('Authorization', 'Bearer firmadmin')
        expect([403, 404], `firmadmin GET lead${path} answered ${res.status}`).toContain(res.status)
        expect(leaksIdentity(res.body)).toEqual([])
      }
    })

    it('a colleague’s open offer still shows the firm admin the de-identified preview', async () => {
      const res = await request(app).get('/v1/attorney-dashboard/leads/lead-1').set('Authorization', 'Bearer firmadmin')
      expect(res.status).toBe(200)
      expect(leaksIdentity(res.body)).toEqual([])
    })

    it('a firm admin cannot mark a pending offer retained, bypassing acceptance and its fee', async () => {
      const res = await request(app)
        .post('/v1/attorney-dashboard/leads/lead-1/status')
        .set('Authorization', 'Bearer firmadmin')
        .send({ status: 'retained' })
      expect(res.status).toBe(403)
      expect(prisma.leadSubmission.update).not.toHaveBeenCalled()
    })

    it('the firm admin reaches the case once the colleague has accepted it', async () => {
      introStatus = 'ACCEPTED'
      leadStatus = 'contacted'
      const res = await request(app).get('/v1/attorney-dashboard/leads/lead-1/evidence').set('Authorization', 'Bearer firmadmin')
      expect(res.status).not.toBe(403)
    })

    describe('in the state routing leaves: offeree assigned, firm stamped, case unlocked', () => {
      const IDENTIFIED = ['evidence', 'medical-chronology', 'insurance', 'case-contacts', 'notes', 'case-file', 'client-invite', 'intelligence', 'command-center']
      beforeEach(() => {
        routed = true
        assignedAttorneyId = 'attorney-record-1'
        vi.mocked(prisma.assessment.findUnique).mockImplementation(async () => ({
          id: 'asm-1', userId: 'claimant-1', lawFirmId: 'firm-1', user: { email: 'claimant@example.com' },
          leadSubmission: { assignedAttorneyId: 'attorney-record-1', assignmentType: 'shared', status: 'submitted', routingLocked: false },
        }) as any)
      })

      it.each(['PENDING', 'DECLINED', 'EXPIRED'] as const)('the assigned attorney with a %s offer cannot open the identified case', async (status) => {
        introStatus = status
        for (const path of IDENTIFIED) {
          const res = await request(app).get(`/v1/attorney-dashboard/leads/lead-1/${path}`).set('Authorization', 'Bearer attorney')
          expect(res.status, `GET ${path}`).toBe(403)
          expect(leaksIdentity(res.body)).toEqual([])
        }
        const asm = await request(app).get('/v1/assessments/asm-1').set('Authorization', 'Bearer attorney')
        expect(asm.status).toBe(403)
      })

      it.each(['firmadmin', 'firmstaff'])('a %s at the stamped firm cannot open the identified case', async (caller) => {
        for (const path of IDENTIFIED) {
          const res = await request(app).get(`/v1/attorney-dashboard/leads/lead-1/${path}`).set('Authorization', `Bearer ${caller}`)
          expect(res.status, `${caller} GET ${path}`).toBe(403)
          expect(leaksIdentity(res.body)).toEqual([])
        }
      })

      it('the pending offer itself stays reviewable, de-identified', async () => {
        const res = await request(app).get('/v1/attorney-dashboard/leads/lead-1').set('Authorization', 'Bearer attorney')
        expect(res.status).toBe(200)
        expect(leaksIdentity(res.body)).toEqual([])
      })
    })

    it('staff of an unrelated firm are refused even after acceptance', async () => {
      introStatus = 'ACCEPTED'
      leadStatus = 'contacted'
      for (const path of ['', '/evidence', '/quality']) {
        const res = await request(app).get(`/v1/attorney-dashboard/leads/lead-1${path}`).set('Authorization', 'Bearer outsidestaff')
        expect(res.status, `GET lead${path}`).toBe(403)
        expect(leaksIdentity(res.body)).toEqual([])
      }
    })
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

describe('demand letters before acquisition', () => {
  const app = buildApp()
  let introStatus: string

  beforeEach(() => {
    resetUniversalPrismaMock()
    introStatus = 'PENDING'
    const db = prisma as any
    db.attorney.findFirst.mockResolvedValue({ id: 'att-1', lawFirmId: null })
    db.introduction.findFirst.mockImplementation(async (args: any) => {
      const wanted = args?.where?.status
      return !wanted || wanted === introStatus ? { id: 'intro-1', status: introStatus } : null
    })
    db.leadSubmission.findFirst.mockResolvedValue(null)
    db.firmMember.findFirst.mockResolvedValue(null)
    db.caseWorkflow.findUnique.mockResolvedValue(null)
    db.demandLetter.findMany.mockResolvedValue([{ id: 'demand-1', targetAmount: 30000, status: 'DRAFT', createdAt: new Date() }])
  })

  it('does not list a case’s letters to an attorney whose offer is pending, declined or expired', async () => {
    ;(prisma as any).assessment.findUnique.mockResolvedValue({ userId: 'claimant-user-1' })
    for (const status of ['PENDING', 'DECLINED', 'EXPIRED']) {
      introStatus = status
      const res = await request(app).get('/v1/demands/assessment/asm-1').set('Authorization', 'Bearer attorney')
      expect(res.status).toBe(403)
    }
    introStatus = 'ACCEPTED'
    const accepted = await request(app).get('/v1/demands/assessment/asm-1').set('Authorization', 'Bearer attorney')
    expect(accepted.status).toBe(200)
  })

  it('does not treat an account-less case as open to any signed-in user', async () => {
    ;(prisma as any).assessment.findUnique.mockResolvedValue({ userId: null })
    ;(prisma as any).attorney.findFirst.mockResolvedValue(null)
    const res = await request(app).get('/v1/demands/assessment/asm-1').set('Authorization', 'Bearer plaintiff')
    expect(res.status).toBe(403)
  })
})
