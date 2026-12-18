import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./prisma', () => ({
  prisma: {
    caseTask: { findMany: vi.fn(), update: vi.fn() },
  },
}))
vi.mock('./workflow-step-tasks', () => ({ syncWorkflowItemFromTask: vi.fn(async () => undefined) }))

import { prisma } from './prisma'
import {
  BLANK,
  carrierCoverEmail,
  carrierLetterBody,
  SECURE_UPLOAD_TOKEN,
  type CarrierEmailState,
  completeLetterTasks,
  countBlanks,
  providerKey,
  type LetterContext,
} from './representation-letters'

const ctx: LetterContext = {
  leadId: 'lead1',
  assessmentId: 'a1',
  clientName: 'Jamie Lee',
  dateOfLoss: 'March 3, 2026',
  attorneyName: 'Mike Pence',
  attorneyEmail: 'mike@firm.com',
  attorneyPhone: null,
  firmName: 'Pence Law',
  firmAddressLines: [],
  firmPhone: null,
  today: 'September 24, 2026',
}

describe('carrierCoverEmail', () => {
  const fresh: CarrierEmailState = {
    defendantNames: [],
    insuredDriverName: null,
    decPageOnFile: false,
    lorAcknowledged: false,
    coverageConfirmed: false,
    policyLimitKnown: false,
    liabilityDecided: false,
    priorLetterAt: null,
  }
  const firm = { ...ctx, clientName: 'Maria Marteen', attorneyName: 'Sridhar Reddy', firmName: 'Reddy Law Firm' }

  it('references the insured by name in the header and the opening paragraph', () => {
    const { subject, body } = carrierCoverEmail(
      firm,
      { carrierName: 'GEICO', adjusterName: 'Luis Perez', claimNumber: 'GF-25-6621', policyNumber: 'P-1', insuredName: 'John Smith' },
      { ...fresh, defendantNames: ['John Smith'] },
      { withUploadLink: false },
    )
    expect(subject).toBe('Notice of Representation – Maria Marteen | Claim #GF-25-6621')
    expect(body).toMatch(/^Dear Luis Perez,/)
    expect(body).toContain('Your Insured: John Smith')
    expect(body).toContain('involving your insured, John Smith.')
    expect(body).not.toMatch(/Defendant/)
    expect(body).toContain('- Applicable policy limits and declarations page.')
    expect(body).toContain('Sridhar Reddy, Esq.\nReddy Law Firm')
    expect(body).not.toContain(SECURE_UPLOAD_TOKEN)
  })

  it('asks the carrier to confirm an unknown insured instead of leaving a blank', () => {
    const { subject, body } = carrierCoverEmail(firm, { carrierName: 'GEICO' }, { ...fresh, defendantNames: ['Ann Driver'] }, { withUploadLink: true })
    expect(subject).toBe('Notice of Representation – Maria Marteen')
    expect(body).toMatch(/^Dear Claims Department,/)
    expect(body).toContain('Your Insured: To be confirmed')
    expect(body).toContain('Claim Number: Please provide')
    expect(body).toContain('Confirmation of the named insured on the policy, and whether Ann Driver is insured under it.')
    expect(body).toContain(SECURE_UPLOAD_TOKEN)
    expect(countBlanks(body)).toBe(0)
  })

  it('keeps the policyholder, driver and defendants apart', () => {
    const { body } = carrierCoverEmail(
      firm,
      { carrierName: 'Progressive', insuredName: 'Acme Logistics LLC' },
      { ...fresh, defendantNames: ['Ann Driver'], insuredDriverName: 'Ann Driver' },
      { withUploadLink: false },
    )
    expect(body).toContain('Your Insured: Acme Logistics LLC')
    expect(body).toContain('Insured Driver: Ann Driver')
    expect(body).toContain('involving Ann Driver and your insured, Acme Logistics LLC.')
  })

  it('asks only for what is still outstanding, as a follow-up once a letter was sent', () => {
    const { subject, body } = carrierCoverEmail(
      firm,
      { carrierName: 'GEICO', adjusterName: 'Luis Perez', claimNumber: 'GF-1', insuredName: 'John Smith' },
      { ...fresh, lorAcknowledged: true, coverageConfirmed: true, policyLimitKnown: true, priorLetterAt: new Date('2026-12-01T12:00:00Z') },
      { withUploadLink: false },
    )
    expect(subject.startsWith('Follow-Up: Notice of Representation')).toBe(true)
    expect(body).toContain('We wrote on December 1, 2026')
    expect(body).not.toContain('Written acknowledgment')
    expect(body).not.toContain('Confirmation of applicable insurance coverage')
    expect(body).toContain('- The declarations page confirming the applicable policy limits.')
  })
})

describe('carrierLetterBody', () => {
  it('fills the claim details it knows and asks the carrier for the rest', () => {
    const body = carrierLetterBody(ctx, { carrierName: 'State Farm', adjusterName: 'Pat Doe', claimNumber: 'CL-9' })
    expect(body).toContain('Attn: Pat Doe')
    expect(body).toContain('Claim number: CL-9')
    expect(body).toContain('Policy number: Not yet known — please confirm')
    expect(body).toContain('Identify the policy that applies to this loss')
    expect(body).toContain('Pence Law represents Jamie Lee')
    expect(countBlanks(body)).toBe(0)
  })

  it("asks the client's own auto carrier about first-party motorist coverage", () => {
    const body = carrierLetterBody({ ...ctx, claimType: 'auto' }, { carrierName: 'Geico', insuredParty: 'client' })
    expect(body).toMatch(/uninsured\/underinsured motorist/)
    expect(body).toContain('Attn: Claims Department')
  })

  it('asks for evidence that fits the kind of case', () => {
    const auto = carrierLetterBody({ ...ctx, claimType: 'auto' }, { carrierName: 'Geico' })
    expect(auto).toMatch(/event data recorder/)
    expect(auto).toMatch(/property damage estimate/)

    const fall = carrierLetterBody({ ...ctx, claimType: 'slip_and_fall' }, { carrierName: 'Travelers' })
    expect(fall).toMatch(/surveillance and security video/)
    expect(fall).toMatch(/sweep and maintenance logs/)
    expect(fall).not.toMatch(/telematics|vehicle/i)

    const own = carrierLetterBody({ ...ctx, claimType: 'premises' }, { carrierName: 'Allstate', insuredParty: 'client' })
    expect(own).not.toMatch(/motorist/)

    expect(carrierLetterBody({ ...ctx, claimType: 'dog_bite' }, { carrierName: 'X' })).toMatch(/animal control/)
    expect(carrierLetterBody({ ...ctx, claimType: 'product_liability' }, { carrierName: 'X' })).toMatch(/do not repair, test, or discard/)
    expect(carrierLetterBody({ ...ctx, claimType: 'medmal' }, { carrierName: 'X' })).toMatch(/audit trail/)
    expect(carrierLetterBody({ ...ctx, claimType: 'wrongful_death' }, { carrierName: 'X' })).toContain('for injuries and death and damages')
  })

  it('lets a subtype narrow the claim type', () => {
    const body = carrierLetterBody({ ...ctx, claimType: 'premises', caseSubtype: 'negligent_security' }, { carrierName: 'X' })
    expect(body).toMatch(/security staffing, patrol and guard logs/)
  })
})

describe('providerKey', () => {
  it('matches provider names regardless of case and punctuation', () => {
    expect(providerKey('Bay Ortho, Inc.')).toBe(providerKey('bay ortho inc'))
  })
})

describe('completeLetterTasks', () => {
  beforeEach(() => vi.clearAllMocks())

  it('closes only the carrier task for a carrier letter', async () => {
    ;(prisma.caseTask.findMany as any).mockResolvedValue([
      { id: 't1', title: 'Send Letter of Representation (LOR)', notes: null },
      { id: 't2', title: 'Send letters of representation to providers', notes: null },
    ])
    ;(prisma.caseTask.update as any).mockImplementation(async ({ where }: any) => ({ id: where.id }))
    expect(await completeLetterTasks('a1', 'carrier_lor', 'sent')).toBe(1)
    expect((prisma.caseTask.update as any).mock.calls[0][0].where.id).toBe('t1')
  })

  it('closes only the provider task for provider letters', async () => {
    ;(prisma.caseTask.findMany as any).mockResolvedValue([
      { id: 't1', title: 'Send Letter of Representation (LOR)', notes: null },
      { id: 't2', title: 'Send letters of representation to providers', notes: null },
    ])
    ;(prisma.caseTask.update as any).mockImplementation(async ({ where }: any) => ({ id: where.id }))
    expect(await completeLetterTasks('a1', 'provider_lor', 'sent')).toBe(1)
    expect((prisma.caseTask.update as any).mock.calls[0][0].where.id).toBe('t2')
  })
})
