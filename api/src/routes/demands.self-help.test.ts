import { beforeEach, describe, expect, it, vi } from 'vitest'
import express from 'express'
import request from 'supertest'
import JSZip from 'jszip'

const { prismaMock, analyzeMock } = vi.hoisted(() => ({
  prismaMock: {
    assessment: { findUnique: vi.fn() },
    leadSubmission: { findMany: vi.fn(), findFirst: vi.fn() },
    demandLetter: { create: vi.fn() },
    evidenceFile: { findMany: vi.fn() },
  },
  analyzeMock: vi.fn(),
}))

vi.mock('../lib/prisma', () => ({ prisma: prismaMock }))
vi.mock('../lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../lib/data-authority', () => ({ recordCaseChange: vi.fn() }))
vi.mock('../lib/assessment-access', () => ({ enforceAssessmentReadAccess: vi.fn(async () => true) }))
vi.mock('../lib/demand-package-jobs', () => ({ packageFile: vi.fn() }))
vi.mock('../lib/object-storage', () => ({ ensureLocalCopy: vi.fn() }))
vi.mock('../lib/pdf-worker', () => ({ pdfPageCount: vi.fn(), pdfPageImages: vi.fn() }))
vi.mock('../services/chatgpt', () => ({ analyzeCaseWithChatGPT: analyzeMock }))
vi.mock('./attorney-dashboard', () => ({ getAuthorizedLead: vi.fn() }))
vi.mock('../lib/auth', () => ({
  authMiddleware: (_req: any, res: any) => res.status(401).end(),
  optionalAuthMiddleware: (_req: any, _res: any, next: any) => next(),
}))

import demands from './demands'
import { buildDemandLetterDocx } from '../lib/demand-docx'

const app = express().use(express.json()).use('/v1/demands', demands)

/** QA assessment cmxyz7ilp001hqup1lj1pzf7h (QA build facea52), contact details removed. */
const QA_CASE_4_FACTS = {
  claimType: 'auto',
  venue: { state: 'CA', county: 'Los Angeles' },
  incident: {
    date: '2026-11-02',
    location: 'Los Angeles, CA',
    narrative:
      'Vehicle accident — Car accident. Incident date: 2026-11-02. Location: Los Angeles, CA. TEST CASE 4. I was stopped at a red light and another vehicle hit me from behind.. Moderate (doctor visit). Urgent care. Medical bills: $2,500 - $10,000. crashType: rear_end. faultParty: other_driver. defendantType: private',
  },
  liability: { crashType: 'rear_end', faultParty: 'other_driver', defendantType: 'private', faultBelief: 'other_party', comparativeFault: 'no', comparativeNegligence: 0 },
  injuries: [{ description: 'moderate', bodyParts: [], diagnoses: [], lifestyleImpact: [], fracture: false, tbi: false }],
  treatment: [{ type: 'urgent_care', notes: '' }],
  damages: {
    med_charges: 7500,
    intake_med_charges: 7500,
    med_charges_source: 'self_reported',
    medical_bill_range: '2500_10000',
    bills_complete: false,
    wage_loss: 0,
    future_medical: 0,
    estimated_out_of_pocket: 0,
    estimated_property_damage: 0,
  },
  intakeData: {
    injuryType: 'vehicle',
    initialCare: { facility: 'urgent_care', emsResponded: null, timing: null },
    narrative: 'TEST CASE 4. I was stopped at a red light and another vehicle hit me from behind.',
    branch: { crashType: 'rear_end', faultParty: 'other_driver', defendantType: 'private' },
  },
}

/** The model output stored on that QA case: it dated an urgent care visit nobody reported. */
const MOCKED_MODEL_ANALYSIS = {
  analysis: {
    medicalChronology: {
      summary: 'Patient visited urgent care following a rear-end collision with moderate injuries.',
      timeline: ['2026-11-02: Incident occurs', '2026-11-03: Urgent care visit for evaluation'],
      providerGroups: ['Urgent care facility'],
    },
    demandPackage: { liabilityOutline: 'Defendant rear-ended the stopped plaintiff.' },
  },
}

async function docxParagraphs(buffer: Buffer): Promise<string[]> {
  const xml = await (await JSZip.loadAsync(buffer)).file('word/document.xml')!.async('string')
  const decode = (s: string) =>
    s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
  return xml
    .split('</w:p>')
    .slice(0, -1)
    .map((p) => decode([...p.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]).join('')))
}

async function generate() {
  const res = await request(app)
    .post('/v1/demands/generate')
    .send({
      assessmentId: 'cmxyz7ilp001hqup1lj1pzf7h',
      targetAmount: 25000,
      recipient: { name: 'TEST Insurance Company', address: '123 Test Street, Los Angeles, CA 90001', email: '' },
      mode: 'pro_se',
    })
    .expect(200)
  return res.body as { demand_id: string; content: string }
}

describe('self-help demand for QA case 4 (private driver, moderate, urgent care, $2,500–$10,000)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    prismaMock.assessment.findUnique.mockResolvedValue({
      id: 'cmxyz7ilp001hqup1lj1pzf7h',
      claimType: 'auto',
      facts: JSON.stringify(QA_CASE_4_FACTS),
      chatgptAnalysis: JSON.stringify(MOCKED_MODEL_ANALYSIS),
    })
    prismaMock.leadSubmission.findMany.mockResolvedValue([])
    prismaMock.demandLetter.create.mockImplementation(async ({ data }: any) => ({ id: 'demand-qa-4', createdAt: new Date(), ...data }))
    prismaMock.evidenceFile.findMany.mockResolvedValue([])
  })

  it('states the incident date as the calendar day reported', async () => {
    const { content } = await generate()
    expect(content).toContain('November 2, 2026')
    expect(content).not.toContain('November 1, 2026')
  })

  it('states the bill range as an estimate, never $7,500 incurred', async () => {
    const { content } = await generate()
    expect(content).toContain('$2,500 to $10,000')
    expect(content).toMatch(/estimate/i)
    expect(content).not.toContain('$7,500')
    expect(content).not.toMatch(/incurred/i)
    expect(content).not.toContain('Total economic damages')
  })

  it('does not print the model-invented November 3 visit', async () => {
    const { content } = await generate()
    expect(content).not.toMatch(/2026-11-03|November 3/)
    expect(content).not.toContain('MEDICAL TREATMENT TIMELINE AND RECORDS')
    expect(content).toContain('After the collision I received care at an urgent care clinic.')
    expect(analyzeMock).not.toHaveBeenCalled()
  })

  it('never presents a severity answer as the injury', async () => {
    const { content } = await generate()
    expect(content).not.toMatch(/sustained moderate/i)
    expect(content).toContain('I was injured in this collision.')
  })

  it('tells the story in the claimant\u2019s words, without intake codes', async () => {
    const { content } = await generate()
    expect(content).toContain('I was stopped at a red light and another vehicle hit me from behind.')
    for (const code of ['crashType', 'rear_end', 'faultParty', 'other_driver', 'defendantType', 'urgent_care', 'med_charges']) {
      expect(content).not.toContain(code)
    }
  })

  it('produces a Word file with exactly the text shown on screen and in the TXT download', async () => {
    const { content } = await generate()
    const docx = await buildDemandLetterDocx({ assessmentId: 'cmxyz7ilp001hqup1lj1pzf7h', content, status: 'DRAFT', origin: 'pro_se', planned: [] })
    expect(await docxParagraphs(docx)).toEqual(content.split('\n'))
  })
})
