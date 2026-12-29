import { beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'

vi.mock('./lib/prisma', () => import('./test/universalPrismaMock'))

const { processEvidenceFileForExtraction, runCaseRecalculation } = vi.hoisted(() => ({
  processEvidenceFileForExtraction: vi.fn(),
  runCaseRecalculation: vi.fn(),
}))
vi.mock('./lib/evidence-processing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./lib/evidence-processing')>()),
  processEvidenceFileForExtraction,
}))
vi.mock('./lib/case-recalculation', () => ({ runCaseRecalculation }))

import { buildApp } from './build-app'
import { generateToken } from './lib/auth'
import { createClaimToken } from './lib/claim-token'
import { prisma } from './lib/prisma'
import { resetUniversalPrismaMock } from './test/universalPrismaMock'

const app = buildApp()

const GUEST_EMAIL = 'guest+asm-guest@caseiq.local'
const guestFile = {
  id: 'file-guest',
  userId: 'guest-user',
  assessmentId: 'asm-guest',
  filePath: '/nonexistent/synthetic.pdf',
  user: { email: GUEST_EMAIL },
  assessment: { userId: 'guest-user' },
}
const guestCase = {
  id: 'asm-guest',
  userId: 'guest-user',
  lawFirmId: null,
  user: { email: GUEST_EMAIL },
  leadSubmission: null,
}
const stranger = { id: 'stranger-1', email: 'stranger@example.com', role: 'client', isActive: true }

function mockFile(file: Record<string, unknown>) {
  vi.mocked(prisma.evidenceFile.findUnique).mockResolvedValue(file as any)
  vi.mocked(prisma.assessment.findUnique).mockResolvedValue(guestCase as any)
}

describe('guest evidence file mutations need the case claim token', () => {
  beforeEach(() => {
    resetUniversalPrismaMock()
    processEvidenceFileForExtraction.mockReset().mockResolvedValue({ ok: true })
    runCaseRecalculation.mockReset()
    vi.mocked(prisma.user.findUnique).mockResolvedValue(stranger as any)
  })

  for (const [label, send] of [
    ['DELETE', () => request(app).delete('/v1/evidence/file-guest')],
    ['POST /process', () => request(app).post('/v1/evidence/file-guest/process')],
  ] as const) {
    describe(label, () => {
      it('refuses an anonymous caller holding only the file id', async () => {
        mockFile(guestFile)
        const res = await send()
        expect([401, 404]).toContain(res.status)
        expect(prisma.evidenceFile.delete).not.toHaveBeenCalled()
        expect(processEvidenceFileForExtraction).not.toHaveBeenCalled()
      })

      it("refuses a claim token minted for a different case", async () => {
        mockFile(guestFile)
        const res = await send().set('X-Case-Claim', createClaimToken('asm-other'))
        expect([401, 404]).toContain(res.status)
        expect(prisma.evidenceFile.delete).not.toHaveBeenCalled()
        expect(processEvidenceFileForExtraction).not.toHaveBeenCalled()
      })

      it('refuses a guest-owned file that is not attached to a case', async () => {
        mockFile({ ...guestFile, assessmentId: null, assessment: null })
        const res = await send().set('X-Case-Claim', createClaimToken('asm-guest'))
        expect(res.status).toBe(404)
        expect(prisma.evidenceFile.delete).not.toHaveBeenCalled()
        expect(processEvidenceFileForExtraction).not.toHaveBeenCalled()
      })

      it('refuses a signed-in stranger', async () => {
        mockFile(guestFile)
        const res = await send()
          .set('Authorization', `Bearer ${generateToken(stranger.id)}`)
          .set('X-Case-Claim', createClaimToken('asm-guest'))
        expect(res.status).toBe(404)
        expect(prisma.evidenceFile.delete).not.toHaveBeenCalled()
        expect(processEvidenceFileForExtraction).not.toHaveBeenCalled()
      })

      it("allows the browser holding the case's claim token", async () => {
        mockFile(guestFile)
        const res = await send().set('X-Case-Claim', createClaimToken('asm-guest'))
        expect(res.status).toBe(200)
        if (label === 'DELETE') expect(prisma.evidenceFile.delete).toHaveBeenCalledWith({ where: { id: 'file-guest' } })
        else expect(processEvidenceFileForExtraction).toHaveBeenCalledWith('file-guest')
      })
    })
  }

  it('still lets a signed-in owner delete their own file without a token', async () => {
    mockFile({ ...guestFile, userId: stranger.id, user: { email: stranger.email }, assessment: { userId: stranger.id } })
    const res = await request(app)
      .delete('/v1/evidence/file-guest')
      .set('Authorization', `Bearer ${generateToken(stranger.id)}`)
    expect(res.status).toBe(200)
    expect(prisma.evidenceFile.delete).toHaveBeenCalled()
  })
})
