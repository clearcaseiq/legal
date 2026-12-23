import { describe, it, expect, vi, beforeEach } from 'vitest'
import request from 'supertest'

vi.mock('../services/chatgpt', () => ({
  analyzeCaseWithChatGPT: vi.fn().mockResolvedValue({ summary: 'mock analysis' }),
}))
vi.mock('../lib/prisma', () => import('../test/universalPrismaMock'))

import { buildApp } from '../build-app'
import { prisma } from '../lib/prisma'
import { resetUniversalPrismaMock } from '../test/universalPrismaMock'
import { generateToken } from '../lib/auth'
import { getCurrentVersionsMap } from '../lib/consent-templates'

const claimant = {
  id: 'user-claimant-1',
  email: 'claimant@test.local',
  role: 'client',
  isActive: true,
  emailVerified: true,
  sessionVersion: 0,
}
const auth = { Authorization: `Bearer ${generateToken(claimant.id)}` }

/** A signed-in claimant with a verified email and current consents, owning `facts`. */
function signedInOwnerOf(facts: Record<string, any>) {
  vi.mocked(prisma.user.findUnique).mockResolvedValue(claimant as any)
  const versions = getCurrentVersionsMap()
  vi.mocked(prisma.consent.findMany).mockResolvedValue(
    Object.entries(versions).map(([consentType, version]) => ({ consentType, version, expiresAt: null })) as any,
  )
  vi.mocked(prisma.assessment.findUnique).mockResolvedValue({
    ...assessmentRow,
    userId: claimant.id,
    revision: 3,
    facts: JSON.stringify(facts),
  } as any)
}

function writtenFacts() {
  const call = vi.mocked(prisma.assessment.updateMany).mock.calls.find((c: any) => typeof c[0]?.data?.facts === 'string')
  if (!call) throw new Error('facts were not written')
  return JSON.parse((call[0] as any).data.facts)
}

const assessmentRow = {
  id: 'assess-applicability-1',
  userId: null,
  claimType: 'auto',
  venueState: 'CA',
  venueCounty: 'Los Angeles',
  status: 'DRAFT',
  facts: '{}',
  createdAt: new Date(),
  updatedAt: new Date(),
}

/** A web-intake payload in which the claimant later hid answers they had given. */
function payloadWithHiddenAnswers(): Record<string, any> {
  return {
    claimType: 'auto',
    venue: { state: 'CA', county: 'Los Angeles' },
    incident: { date: '2026-06-01', narrative: 'Rear-ended at a light on the freeway off-ramp.' },
    injuries: [{ description: 'moderate', bodyParts: [{ part: 'neck', severity: 'moderate' }], diagnoses: [] }],
    treatment: [
      { type: 'er', notes: '' },
      { type: 'pt', region: 'neck', notes: '' },
      // Lower back was un-ticked after its card recorded surgery.
      { type: 'surgery', region: 'lower_back', notes: '' },
    ],
    liability: { defendantType: 'driver', faultBelief: 'mostly_me', comparativeFault: 'yes', comparativeNegligence: 0 },
    damages: {
      // Exact figure typed while "over $50,000" was selected, then the range was lowered.
      med_charges: 250000,
      intake_med_charges: 250000,
      med_charges_source: 'self_reported',
      medical_bill_range: '2500_10000',
      future_medical: 75000,
      wage_loss: 40000,
      estimated_property_damage: 9000,
    },
    consents: { tos: true, privacy: true, ml_use: true },
    intakeData: {
      injuredParty: 'self',
      injuryType: 'vehicle',
      initialCare: { facility: 'er', timing: 'same_day' },
      branch: { defendantType: 'driver', propertyDamage: false, propertyDamageCostRange: '5000_15000' },
      injuryDetails: {
        bodyParts: ['neck'],
        regionDetail: { neck: { treatments: ['pt'] }, lower_back: { treatments: ['surgery'] } },
        futureTreatment: ['not_sure'],
      },
      insuranceCoverage: { medicalBillRange: '2500_10000', medicalBillExact: '250000' },
      casePosture: { missedWork: 'no', lostWagesEstimate: '40000', faultBelief: 'mostly_me', comparativeFault: 'yes' },
    },
  }
}

function storedFacts() {
  const call = vi.mocked(prisma.assessment.create).mock.calls[0][0] as any
  return JSON.parse(call.data.facts)
}

describe('intake applicability on direct API requests', () => {
  const app = buildApp()

  beforeEach(() => {
    resetUniversalPrismaMock()
    vi.mocked(prisma.assessment.create).mockResolvedValue(assessmentRow as any)
    vi.mocked(prisma.auditLog.create).mockResolvedValue(undefined as any)
  })

  it('POST /v1/assessments stores none of the hidden answers', async () => {
    await request(app).post('/v1/assessments').send(payloadWithHiddenAnswers()).expect(200)
    const facts = storedFacts()

    expect(facts.treatment.map((t: any) => t.type)).toEqual(['er', 'pt'])
    expect(facts.damages.med_charges).toBe(7500)
    expect(facts.damages.intake_med_charges).toBe(7500)
    expect(facts.damages.future_medical).toBe(0)
    expect(facts.damages.wage_loss).toBe(0)
    expect(facts.damages.estimated_property_damage).toBe(0)
    expect(facts.liability.comparativeNegligence).toBe(0.35)
    expect(facts.intakeData.injuryDetails.regionDetail).toEqual({ neck: { treatments: ['pt'] } })
    expect(facts.intakeData.branch.propertyDamageCostRange).toBe('')
    expect(facts.medicalProfile?.surgery?.status ?? null).not.toBe('completed')
  })

  it('POST /v1/assessments/preview values the case as if the hidden answers were never given', async () => {
    const hidden = await request(app).post('/v1/assessments/preview').send(payloadWithHiddenAnswers()).expect(200)

    const clean = payloadWithHiddenAnswers()
    clean.treatment = clean.treatment.filter((t: any) => t.region !== 'lower_back')
    clean.damages = { ...clean.damages, med_charges: 7500, intake_med_charges: 7500, future_medical: 0, wage_loss: 0, estimated_property_damage: 0 }
    const cleanRes = await request(app).post('/v1/assessments/preview').send(clean).expect(200)

    expect(hidden.body).toEqual(cleanRes.body)
  })

  it('rejects a claim type that contradicts the incident type answered', async () => {
    const res = await request(app)
      .post('/v1/assessments')
      .send({ ...payloadWithHiddenAnswers(), claimType: 'medmal' })
      .expect(400)
    expect(res.body.code).toBe('inconsistent_incident_type')
    expect(prisma.assessment.create).not.toHaveBeenCalled()
  })

  describe('PATCH /v1/assessments/:id by a signed-in, verified claimant', () => {
    it('stores none of the hidden answers sent in an update', async () => {
      signedInOwnerOf({})
      const { consents, ...edit } = payloadWithHiddenAnswers()
      await request(app).patch('/v1/assessments/assess-applicability-1').set(auth).send(edit).expect(200)
      const facts = writtenFacts()

      expect(facts.treatment.map((t: any) => t.type)).toEqual(['er', 'pt'])
      expect(facts.damages).toMatchObject({ med_charges: 7500, future_medical: 0, wage_loss: 0, estimated_property_damage: 0 })
      expect(facts.liability.comparativeNegligence).toBe(0.35)
    })

    it('applies the same rules as create and preview', async () => {
      await request(app).post('/v1/assessments').send(payloadWithHiddenAnswers()).expect(200)
      const created = storedFacts()

      signedInOwnerOf({})
      const { consents, ...edit } = payloadWithHiddenAnswers()
      await request(app).patch('/v1/assessments/assess-applicability-1').set(auth).send(edit).expect(200)
      const updated = writtenFacts()

      for (const key of ['treatment', 'damages', 'liability', 'injuries', 'intakeData'] as const) {
        expect(updated[key]).toEqual(created[key])
      }
    })

    it('clears a stored value that an edit made inapplicable, even in a section the edit did not send', async () => {
      // Created while the claimant had missed work and had vehicle damage.
      const stored = payloadWithHiddenAnswers()
      stored.intakeData.casePosture = { missedWork: '1_2_weeks', lostWagesEstimate: '4000', faultBelief: 'other_party' }
      stored.intakeData.branch.propertyDamage = true
      stored.damages = { ...stored.damages, wage_loss: 4000, estimated_property_damage: 9000 }
      signedInOwnerOf(stored)

      // The edit only re-sends intake answers; `damages` is not in the body.
      const intakeData = structuredClone(stored.intakeData)
      intakeData.casePosture.missedWork = 'no'
      intakeData.branch.propertyDamage = false
      await request(app).patch('/v1/assessments/assess-applicability-1').set(auth).send({ intakeData }).expect(200)
      const facts = writtenFacts()

      expect(facts.damages.wage_loss).toBe(0)
      expect(facts.damages.estimated_property_damage).toBe(0)
      expect(facts.intakeData.casePosture.lostWagesEstimate).toBe('')
    })

    it('keeps a mobile or legacy case\'s answers when it is edited', async () => {
      const legacy = {
        claimType: 'auto',
        venue: { state: 'CA', county: 'Los Angeles' },
        injuries: [{ description: 'neck pain' }],
        treatment: [{ type: 'pt' }, { type: 'mri', region: 'neck' }],
        damages: { med_charges: 12000, future_medical: 8000, wage_loss: 3000, estimated_property_damage: 4000 },
      }
      signedInOwnerOf(legacy)
      await request(app)
        .patch('/v1/assessments/assess-applicability-1')
        .set(auth)
        .send({ insurance: { policy_limit: 100000 } })
        .expect(200)
      const facts = writtenFacts()

      expect(facts.damages).toEqual(legacy.damages)
      expect(facts.treatment).toEqual(legacy.treatment)
    })

    it('rejects a contradictory update without writing', async () => {
      signedInOwnerOf(payloadWithHiddenAnswers())
      const res = await request(app)
        .patch('/v1/assessments/assess-applicability-1')
        .set(auth)
        .send({ claimType: 'medmal' })
        .expect(400)
      expect(res.body.code).toBe('inconsistent_incident_type')
      expect(prisma.assessment.updateMany).not.toHaveBeenCalled()
    })
  })

  it('leaves a payload without intake answers (mobile, legacy) as sent', async () => {
    await request(app)
      .post('/v1/assessments')
      .send({
        claimType: 'auto',
        venue: { state: 'CA', county: 'Los Angeles' },
        incident: { date: '2026-01-15', narrative: 'Detailed narrative about a rear-end crash here.' },
        injuries: [{ description: 'neck pain' }],
        damages: { med_charges: 12000, future_medical: 8000, wage_loss: 3000 },
        consents: { tos: true, privacy: true, ml_use: true },
      })
      .expect(200)
    expect(storedFacts().damages).toMatchObject({ med_charges: 12000, future_medical: 8000, wage_loss: 3000 })
  })
})
