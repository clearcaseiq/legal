import { describe, it, expect, vi, beforeEach } from 'vitest'
import request from 'supertest'

vi.mock('../lib/prisma', () => import('../test/universalPrismaMock'))
vi.mock('../lib/claimant-contact', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/claimant-contact')>()),
  updateClaimantContact: vi.fn(async ({ patch }: any) => ({
    ok: true,
    contact: { email: patch.email ?? null, phone: patch.phone ? '+14155550123' : null },
    loginEmailUnchanged: false,
  })),
}))
vi.mock('../lib/sms-consent', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/sms-consent')>()),
  recordSmsConsent: vi.fn().mockResolvedValue(true),
}))

import { buildApp } from '../build-app'
import { prisma } from '../lib/prisma'
import { createClaimToken } from '../lib/claim-token'
import { updateClaimantContact } from '../lib/claimant-contact'
import { recordSmsConsent } from '../lib/sms-consent'
import { resetUniversalPrismaMock } from '../test/universalPrismaMock'

const ID = 'cmxyz7ilp001hqup1lj1pzf7h'

function caseWith(facts: Record<string, unknown>) {
  vi.mocked(prisma.assessment.findUnique).mockResolvedValue({ userId: null, facts: JSON.stringify(facts) } as any)
}

describe('POST /v1/assessments/:id/contact (results page, contact skipped at intake)', () => {
  const app = buildApp()

  beforeEach(() => {
    resetUniversalPrismaMock()
    vi.mocked(updateClaimantContact).mockClear()
    vi.mocked(recordSmsConsent).mockClear()
  })

  it('refuses a caller who only knows the case id', async () => {
    caseWith({ intakeData: {} })
    await request(app).post(`/v1/assessments/${ID}/contact`).send({ email: 'a@example.com' }).expect(403)
    expect(updateClaimantContact).not.toHaveBeenCalled()
  })

  it('refuses a claim token minted for a different case', async () => {
    caseWith({ intakeData: {} })
    await request(app)
      .post(`/v1/assessments/${ID}/contact`)
      .set('x-case-claim', createClaimToken('some-other-case'))
      .send({ email: 'a@example.com' })
      .expect(403)
    expect(updateClaimantContact).not.toHaveBeenCalled()
  })

  it('saves contact for the browser holding the claim token, and records SMS consent for the phone', async () => {
    caseWith({ intakeData: {} })
    const res = await request(app)
      .post(`/v1/assessments/${ID}/contact`)
      .set('x-case-claim', createClaimToken(ID))
      .send({ email: 'a@example.com', phone: '(415) 555-0123', smsConsent: { version: '1.0', locale: 'en' } })
      .expect(200)
    expect(res.body).toEqual({ saved: ['email', 'phone'], alreadyOnFile: [] })
    expect(vi.mocked(updateClaimantContact).mock.calls[0][0]).toMatchObject({
      assessmentId: ID,
      patch: { email: 'a@example.com', phone: '(415) 555-0123' },
    })
    expect(vi.mocked(recordSmsConsent).mock.calls[0][0]).toMatchObject({ phone: '+14155550123', source: 'results_contact' })
  })

  it('never replaces contact already on the case', async () => {
    caseWith({ plaintiffContext: { email: 'owner@example.com' } })
    const res = await request(app)
      .post(`/v1/assessments/${ID}/contact`)
      .set('x-case-claim', createClaimToken(ID))
      .send({ email: 'attacker@example.com', phone: '4155550123' })
      .expect(200)
    expect(res.body).toEqual({ saved: ['phone'], alreadyOnFile: ['email'] })
    expect(vi.mocked(updateClaimantContact).mock.calls[0][0].patch).toEqual({ phone: '4155550123' })
  })

  it('treats intake contact as on file too', async () => {
    caseWith({ intakeData: { contact: { email: 'intake@example.com', phone: '4155550199' } } })
    const res = await request(app)
      .post(`/v1/assessments/${ID}/contact`)
      .set('x-case-claim', createClaimToken(ID))
      .send({ email: 'new@example.com' })
      .expect(200)
    expect(res.body).toEqual({ saved: [], alreadyOnFile: ['email'] })
    expect(updateClaimantContact).not.toHaveBeenCalled()
  })

  it('asks for at least one way to reach the claimant', async () => {
    caseWith({ intakeData: {} })
    await request(app)
      .post(`/v1/assessments/${ID}/contact`)
      .set('x-case-claim', createClaimToken(ID))
      .send({ email: '', phone: '' })
      .expect(400)
  })
})
