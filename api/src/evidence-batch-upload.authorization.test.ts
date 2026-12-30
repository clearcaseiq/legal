import fs from 'fs'
import path from 'path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'

vi.mock('./lib/prisma', () => import('./test/universalPrismaMock'))

const { ensureCaseOwnerUserId } = vi.hoisted(() => ({
  ensureCaseOwnerUserId: vi.fn(),
}))
vi.mock('./lib/case-owner', () => ({ ensureCaseOwnerUserId }))
vi.mock('./lib/client-consent-guard', async (importOriginal) => ({
  ...await importOriginal<typeof import('./lib/client-consent-guard')>(),
  getClientConsentCompliance: vi.fn(async () => ({ ok: true, missing: [], outdated: [] })),
}))
vi.mock('./lib/object-storage', async (importOriginal) => ({
  ...await importOriginal<typeof import('./lib/object-storage')>(),
  persistUploadedFiles: vi.fn(async () => undefined),
}))
vi.mock('./lib/evidence-processing', async (importOriginal) => ({
  ...await importOriginal<typeof import('./lib/evidence-processing')>(),
  analyzeTextFileRelevance: vi.fn(async () => null),
  shouldAutoProcessEvidence: vi.fn(() => false),
}))
vi.mock('./services/chatgpt', async (importOriginal) => ({
  ...await importOriginal<typeof import('./services/chatgpt')>(),
  analyzeCaseWithChatGPT: vi.fn(async () => null),
}))
vi.mock('./lib/case-recalculation', async (importOriginal) => ({
  ...await importOriginal<typeof import('./lib/case-recalculation')>(),
  runCaseRecalculation: vi.fn(async () => undefined),
}))
vi.mock('./lib/case-coach-task-sync', () => ({
  scheduleCoachTaskSync: vi.fn(async () => true),
}))

import { buildApp } from './build-app'
import { generateToken } from './lib/auth'
import { prisma } from './lib/prisma'
import { resetUniversalPrismaMock } from './test/universalPrismaMock'
import { buildCaseCoach } from './lib/case-coach'
import { buildCaseIntelligence } from './lib/case-intelligence'
import { scheduleCoachTaskSync } from './lib/case-coach-task-sync'
import { deterministicCaseCoach, roseWordingInput } from './services/case-coach-narrator'

const app = buildApp()
const attacker = {
  id: 'attacker-1',
  email: 'attacker@example.com',
  role: 'client',
  isActive: true,
}

describe('POST /v1/evidence/upload-multiple authorization', () => {
  beforeEach(() => {
    resetUniversalPrismaMock()
    vi.mocked(scheduleCoachTaskSync).mockClear()
    ensureCaseOwnerUserId.mockReset()
    vi.mocked(prisma.user.findUnique).mockResolvedValue(attacker as any)
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue({
      id: 'assessment-1',
      userId: 'owner-1',
      lawFirmId: null,
      user: { email: 'owner@example.com' },
      leadSubmission: null,
    } as any)
    vi.mocked(prisma.attorney.findFirst).mockResolvedValue(null as any)
    vi.mocked(prisma.firmMember.findMany).mockResolvedValue([] as any)
  })

  it('rejects before owner resolution and removes every multer file', async () => {
    const marker = `rejected-${Date.now()}-${Math.random().toString(16).slice(2)}`
    const uploadDir = path.join(process.cwd(), 'uploads', 'evidence')

    const res = await request(app)
      .post('/v1/evidence/upload-multiple')
      .set('Authorization', `Bearer ${generateToken(attacker.id)}`)
      .field('assessmentId', 'assessment-1')
      .attach('files', Buffer.from('first'), `${marker}-1.txt`)
      .attach('files', Buffer.from('second'), `${marker}-2.txt`)

    expect(res.status).toBe(403)
    expect(ensureCaseOwnerUserId).not.toHaveBeenCalled()
    expect(prisma.evidenceFile.create).not.toHaveBeenCalled()
    expect(scheduleCoachTaskSync).not.toHaveBeenCalled()

    const leftovers = fs.existsSync(uploadDir)
      ? fs.readdirSync(uploadDir).filter((name) => name.includes(marker))
      : []
    expect(leftovers).toEqual([])
  })

  it('files an authorized synthetic document and builds a grounded Rose recommendation without exposing document text', async () => {
    const owner = { ...attacker, id: 'owner-1', email: 'owner@example.test', emailVerified: true }
    const documentText = 'SYNTHETIC_DOCUMENT_MARKER; alleged injury and unsupported filing date'
    const evidenceFiles: Record<string, unknown>[] = []
    vi.mocked(prisma.user.findUnique).mockResolvedValue(owner as any)
    vi.mocked(prisma.assessment.findUnique).mockImplementation(async () => ({
      id: 'assessment-1', userId: owner.id, user: owner, claimType: 'auto', venueState: 'CA', venueCounty: null,
      facts: JSON.stringify({ narrative: 'SYNTHETIC_NARRATIVE_MARKER', incident: {} }),
      insuranceDetails: [], revision: 1, evidenceFiles,
    }) as any)
    vi.mocked(prisma.evidenceFile.create).mockImplementation(async ({ data }) => {
      const row = { ...data, id: 'synthetic-evidence', aiSummary: documentText, extractedData: [] }
      evidenceFiles.push(row)
      return row as any
    })
    vi.mocked(prisma.evidenceProcessingJob.create).mockResolvedValue({ id: 'synthetic-job' } as any)
    vi.mocked(prisma.caseTask.findMany).mockResolvedValue([])
    const before = await buildCaseIntelligence('assessment-1', { readOnly: true })
    expect(before?.known.find(({ key }) => key === 'evidence')?.value).toBe('None uploaded yet')
    try {
      const res = await request(app)
        .post('/v1/evidence/upload-multiple')
        .set('Authorization', `Bearer ${generateToken(owner.id)}`)
        .field('assessmentId', 'assessment-1')
        .field('category', 'medical_records')
        .attach('files', Buffer.from(documentText), 'synthetic-record.txt')
      expect(res.status).toBe(201)
      expect(evidenceFiles).toHaveLength(1)
      expect(scheduleCoachTaskSync).toHaveBeenCalledTimes(1)
      expect(scheduleCoachTaskSync).toHaveBeenCalledWith('assessment-1', 'document_upload')
      const intelligence = await buildCaseIntelligence('assessment-1', { readOnly: true })
      expect(intelligence?.known.find(({ key }) => key === 'evidence')?.value).toBe('Medical records')

      const after = await buildCaseCoach('assessment-1', { readOnly: true })
      expect(after).not.toBeNull()
      expect(after!.insights).not.toHaveLength(0)
      expect(after!.insights.some((item) => item.key === 'gap_medical_records')).toBe(false)
      expect(JSON.stringify(roseWordingInput(after!))).not.toMatch(/SYNTHETIC_|owner@example|alleged injury/)
      expect(JSON.stringify(deterministicCaseCoach(after!))).not.toMatch(/SYNTHETIC_|unsupported filing date/)
    } finally {
      for (const file of evidenceFiles) {
        if (typeof file.filePath === 'string') fs.rmSync(file.filePath, { force: true })
      }
    }
  })
})
