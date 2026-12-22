import { beforeEach, describe, expect, it, vi } from 'vitest'
import express from 'express'
import request from 'supertest'

const { prismaMock, analyzeMock } = vi.hoisted(() => ({
  prismaMock: {
    assessment: { findUnique: vi.fn(), update: vi.fn() },
    attorney: { findFirst: vi.fn() },
    firmMember: { findMany: vi.fn() },
    introduction: { findFirst: vi.fn() },
    caseAssistance: { findUnique: vi.fn() },
  },
  analyzeMock: vi.fn(),
}))

vi.mock('../lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('../lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../services/chatgpt', () => ({ analyzeCaseWithChatGPT: analyzeMock }))
vi.mock('../lib/claim-token', () => ({
  verifyClaimToken: (token: string) => (token === 'good-token' ? 'asm-1' : null),
  caseClaimHeader: (h?: string) => h?.trim() || null,
}))
vi.mock('../lib/auth', () => {
  const users: Record<string, any> = {
    owner: { id: 'owner-1', email: 'owner@example.com', role: 'user' },
    declined: { id: 'atty-user', email: 'declined@firm.example', role: 'user' },
  }
  const resolve = (req: any) => users[String(req.headers.authorization || '').replace('Bearer ', '')]
  return {
    authMiddleware: (req: any, res: any, next: any) => ((req.user = resolve(req)) ? next() : res.status(401).end()),
    optionalAuthMiddleware: (req: any, _res: any, next: any) => {
      req.user = resolve(req)
      next()
    },
  }
})

import chatgpt from './chatgpt'

const app = express().use(express.json()).use('/v1/chatgpt', chatgpt)
const stored = JSON.stringify({ analysis: { medicalChronology: { timeline: [] } } })

function caseRow(userId: string | null) {
  return {
    id: 'asm-1',
    userId,
    lawFirmId: null,
    user: userId ? { email: 'owner@example.com' } : null,
    leadSubmission: null,
    facts: '{}',
    evidenceFiles: [],
    chatgptAnalysis: stored,
    chatgptAnalysisDate: new Date(),
  }
}

describe('AI analysis access', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    prismaMock.firmMember.findMany.mockResolvedValue([])
    prismaMock.introduction.findFirst.mockResolvedValue(null)
    prismaMock.attorney.findFirst.mockResolvedValue(null)
    analyzeMock.mockResolvedValue({ analysis: {}, confidence: 0.5 })
  })

  it('refuses an attorney whose offer was declined, which the old route-local check allowed', async () => {
    prismaMock.assessment.findUnique.mockResolvedValue(caseRow('owner-1'))
    prismaMock.attorney.findFirst.mockResolvedValue({ id: 'atty-1', lawFirmId: null })
    await request(app).get('/v1/chatgpt/analysis/asm-1').set('Authorization', 'Bearer declined').expect(403)
  })

  it('still serves the owner and the browser holding the claim token', async () => {
    prismaMock.assessment.findUnique.mockResolvedValue(caseRow('owner-1'))
    await request(app).get('/v1/chatgpt/analysis/asm-1').set('Authorization', 'Bearer owner').expect(200)
    await request(app).get('/v1/chatgpt/analysis/asm-1').set('x-case-claim', 'good-token').expect(200)
  })

  it('does not start a paid analysis for a caller holding only the case id', async () => {
    prismaMock.assessment.findUnique.mockResolvedValue(caseRow(null))
    await request(app).post('/v1/chatgpt/analyze/asm-1').expect(403)
    expect(analyzeMock).not.toHaveBeenCalled()
  })

  it('lets the claimant\u2019s own browser rerun it', async () => {
    prismaMock.assessment.findUnique.mockResolvedValue(caseRow(null))
    await request(app).post('/v1/chatgpt/analyze/asm-1').set('x-case-claim', 'good-token').expect(200)
    expect(analyzeMock).toHaveBeenCalledTimes(1)
  })
})
