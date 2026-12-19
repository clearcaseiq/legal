import { beforeEach, describe, expect, it, vi } from 'vitest'
import express from 'express'
import request from 'supertest'

const { prismaMock, getAuthorizedLeadMock } = vi.hoisted(() => ({
  prismaMock: {
    demandLetter: { findUnique: vi.fn() },
    leadSubmission: { findFirst: vi.fn() },
    assessment: { findUnique: vi.fn() },
    attorney: { findFirst: vi.fn() },
    introduction: { findFirst: vi.fn() },
    firmMember: { findFirst: vi.fn() },
    caseWorkflow: { findUnique: vi.fn() },
  },
  getAuthorizedLeadMock: vi.fn(),
}))

vi.mock('../lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('./attorney-dashboard', () => ({ getAuthorizedLead: getAuthorizedLeadMock }))
vi.mock('../lib/demand-docx', () => ({ buildDemandLetterDocx: vi.fn(async () => Buffer.from('DOCX')) }))
vi.mock('../lib/demand-package-jobs', () => ({ packageFile: vi.fn() }))
vi.mock('../services/chatgpt', () => ({ analyzeCaseWithChatGPT: vi.fn() }))
vi.mock('../lib/auth', () => {
  const users: Record<string, any> = {
    client: { id: 'client-1', email: 'client@example.com', role: 'user' },
    attorney: { id: 'attorney-user', email: 'attorney@firm.example', role: 'user' },
    paralegal: { id: 'paralegal-user', email: 'paralegal@firm.example', role: 'user' },
    outsider: { id: 'outsider-user', email: 'outsider@other.example', role: 'user' },
  }
  const resolve = (req: any) => users[String(req.headers.authorization || '').replace('Bearer ', '')] ?? null
  return {
    authMiddleware: (req: any, res: any, next: any) => {
      req.user = resolve(req)
      return req.user ? next() : res.status(401).json({ error: 'No token provided' })
    },
    optionalAuthMiddleware: (req: any, _res: any, next: any) => {
      req.user = resolve(req) ?? undefined
      next()
    },
  }
})

import demands from './demands'

const app = express().use(express.json()).use('/v1/demands', demands)

const letter = (origin: string) => ({
  id: 'demand-1',
  assessmentId: 'asm-1',
  origin,
  content: 'DEMAND',
  recipient: JSON.stringify({ name: 'Adjuster' }),
  status: 'DRAFT',
  targetAmount: 18500,
  createdAt: new Date(),
  sentAt: null,
})

describe('demand letter read and Word export access', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    prismaMock.leadSubmission.findFirst.mockResolvedValue({ id: 'lead-1' })
    prismaMock.assessment.findUnique.mockResolvedValue({ userId: 'client-1' })
    prismaMock.firmMember.findFirst.mockResolvedValue(null)
    getAuthorizedLeadMock.mockImplementation(async (req: any) =>
      ['attorney-user', 'paralegal-user'].includes(req.user?.id)
        ? { lead: { id: 'lead-1' } }
        : { error: { status: 403, message: 'Not authorized' } },
    )
  })

  it.each([
    ['attorney', 200],
    ['paralegal', 200],
    ['client', 403],
    ['outsider', 403],
  ])('a firm-drafted letter: %s gets %i', async (who, status) => {
    prismaMock.demandLetter.findUnique.mockResolvedValue(letter('attorney'))
    await request(app).get('/v1/demands/demand-1/docx').set('Authorization', `Bearer ${who}`).expect(status)
    await request(app).get('/v1/demands/demand-1').set('Authorization', `Bearer ${who}`).expect(status)
  })

  it('checks the case team on the identified case, not a pending offer', async () => {
    prismaMock.demandLetter.findUnique.mockResolvedValue(letter('ai'))
    await request(app).get('/v1/demands/demand-1/docx').set('Authorization', 'Bearer paralegal').expect(200)
    expect(getAuthorizedLeadMock).toHaveBeenCalledWith(expect.anything(), 'lead-1', { allowFirmMember: true, caseInHand: true })
  })

  it('refuses an anonymous caller a firm-drafted letter', async () => {
    prismaMock.demandLetter.findUnique.mockResolvedValue(letter('attorney'))
    await request(app).get('/v1/demands/demand-1/docx').expect(403)
  })

  it('keeps a self-help letter downloadable by its author without a login', async () => {
    prismaMock.demandLetter.findUnique.mockResolvedValue(letter('pro_se'))
    await request(app).get('/v1/demands/demand-1/docx').expect(200)
  })

  it('refuses the client a firm-drafted letter on a case with no lead', async () => {
    prismaMock.leadSubmission.findFirst.mockResolvedValue(null)
    prismaMock.demandLetter.findUnique.mockResolvedValue(letter('attorney'))
    await request(app).get('/v1/demands/demand-1/docx').set('Authorization', 'Bearer client').expect(403)
  })
})
