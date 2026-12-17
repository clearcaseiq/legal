import { describe, expect, it } from 'vitest'
import { carrierLetterFacts, limitVerification, policyIssues } from './insurance-review'
import { carrierLetterBody, type LetterContext } from './representation-letters'
import { fullName } from './esign/firm-template-doc'

const ctx: LetterContext = {
  leadId: 'l1',
  assessmentId: 'a1',
  clientName: 'Shivam Apple',
  dateOfLoss: 'November 16, 2026',
  attorneyName: 'Sri Reddy',
  attorneyEmail: null,
  attorneyPhone: null,
  firmName: 'Reddy Law Firm',
  firmAddressLines: [],
  firmPhone: null,
  today: 'December 17, 2026',
}

describe('carrier letter', () => {
  it('asks the carrier for a missing claim number instead of leaving a blank', () => {
    const body = carrierLetterBody(ctx, { carrierName: 'State Form', adjusterName: 'Test Adjuster', policyNumber: '897979879' })
    expect(body).toContain('Claim number: Pending — please provide')
    expect(body).toContain('provide the claim number assigned to this loss')
    expect(body).toContain('RE: Notice of Representation — Shivam Apple')
    expect(body).not.toMatch(/Claim number: _{4,}/)
  })

  it('only asks for acknowledgment once the claim and adjuster are known', () => {
    const body = carrierLetterBody(ctx, { carrierName: 'State Form', adjusterName: 'Test Adjuster', claimNumber: '5325252352', policyNumber: '1' })
    expect(body).toContain('Claim number: 5325252352')
    expect(body).toContain('- Acknowledge this notice in writing.')
  })

  it('does not repeat a surname already in the first-name field', () => {
    expect(fullName('Shivam Apple', 'Apple')).toBe('Shivam Apple')
    expect(fullName('Shivam', 'Apple')).toBe('Shivam Apple')
  })
})

describe('carrierLetterFacts', () => {
  it('marks what is verified, entered or missing and explains the adaptation', () => {
    const { facts, recommendation } = carrierLetterFacts(
      ctx,
      { carrierName: 'State Form', adjusterName: 'Test Adjuster', policyNumber: '897979879', claimNumber: null },
      { decPageOnFile: false },
    )
    const status = Object.fromEntries(facts.map((f) => [f.key, f.status]))
    expect(status).toMatchObject({ carrier: 'entered', policy: 'entered', claim: 'missing', adjuster: 'entered', firm: 'entered' })
    expect(recommendation).toContain('The claim number is not on file yet')
  })

  it('treats carrier and policy number as verified once a declarations page is filed', () => {
    const { facts } = carrierLetterFacts(ctx, { carrierName: 'State Form', policyNumber: 'P1', claimNumber: 'C1', adjusterName: 'A' }, { decPageOnFile: true })
    expect(facts.find((f) => f.key === 'policy')?.status).toBe('verified')
  })
})

describe('policyIssues', () => {
  it('flags first-party coverage recorded as the defendant insurer', () => {
    const issues = policyIssues({ carrierName: 'X', insuredParty: 'defendant', coverageType: 'um' }, { decPageOnFile: false })
    expect(issues.map((i) => i.key)).toContain('first_party_on_defendant')
  })

  it('separates entered limits from verified ones and asks for the limit basis', () => {
    const policy = { carrierName: 'X', insuredParty: 'defendant', coverageType: 'liability', policyLimit: 50000, coverageConfirmed: true }
    expect(policyIssues(policy, { decPageOnFile: false }).map((i) => i.key)).toEqual([
      'limit_basis_unknown',
      'limit_unverified',
      'confirmed_without_document',
    ])
    expect(limitVerification(policy, { decPageOnFile: false })).toBe('entered')
    expect(limitVerification(policy, { decPageOnFile: true })).toBe('verified')
    expect(policyIssues({ ...policy, policyLimitBasis: 'per_person' }, { decPageOnFile: true })).toEqual([])
  })
})
