import { describe, expect, it, vi } from 'vitest'

vi.mock('./prisma', () => ({ prisma: {} }))

import {
  adjusterKey,
  buildClaimMilestones,
  extractPolicyFields,
  policyDisclosureBody,
  policyDisclosureDueDate,
  policyDisclosureRule,
} from './insurance-workbench'

describe('policy disclosure request', () => {
  it('uses the state statute window where one exists and 30 days elsewhere', () => {
    expect(policyDisclosureRule('ga')).toEqual({ days: 60, citation: 'O.C.G.A. § 33-3-28', state: 'GA' })
    expect(policyDisclosureRule('FL').days).toBe(30)
    expect(policyDisclosureRule('CA')).toEqual({ days: 30, citation: null, state: 'CA' })
    expect(policyDisclosureRule(null)).toEqual({ days: 30, citation: null, state: null })
  })

  it('sets the due date at 5 p.m. the given number of days out', () => {
    const due = policyDisclosureDueDate(30, new Date(2026, 0, 1, 9))
    expect([due.getFullYear(), due.getMonth(), due.getDate(), due.getHours()]).toEqual([2026, 0, 31, 17])
  })

  it('cites the statute only when the state has one and asks for missing claim numbers', () => {
    const ctx = { leadId: 'l', assessmentId: 'a', clientName: 'Ana Diaz', dateOfLoss: 'March 1, 2026', attorneyName: 'Sam Lee', attorneyEmail: null, attorneyPhone: null, firmName: 'Lee Law', firmAddressLines: [], firmPhone: null, today: 'Dec 1, 2026' }
    const ins = { carrierName: 'Acme Mutual', adjusterName: null, claimNumber: null, policyNumber: null }
    const due = new Date(2026, 11, 31, 17)
    const withStatute = policyDisclosureBody(ctx, ins, { due, citation: 'Fla. Stat. § 627.4137' })
    expect(withStatute).toContain('Pursuant to Fla. Stat. § 627.4137,')
    expect(withStatute).toContain('Claim number: Pending — please provide')
    expect(withStatute).toContain('December 31, 2026')
    expect(policyDisclosureBody(ctx, ins, { due, citation: null })).not.toContain('Pursuant to')
  })
})

const DAY = 24 * 60 * 60 * 1000

describe('extractPolicyFields', () => {
  it('reads policy, claim, per-person BI limit, contact, and coverage hints from a dec page', () => {
    const text = [
      'DECLARATIONS PAGE',
      'Policy Number: PA-1234567-89',
      'Claim No. CLM884421',
      'Bodily Injury Liability $100,000 each person / $300,000 each accident',
      'Uninsured Motorist  $50,000/$100,000',
      'Medical Payments $5,000',
      'Questions? jane.adjuster@carrier.com (555) 201-3344',
    ].join('\n')
    const out = extractPolicyFields(text)
    expect(out.policyNumber).toBe('PA-1234567-89')
    expect(out.claimNumber).toBe('CLM884421')
    expect(out.policyLimit).toBe(100000)
    expect(out.adjusterEmail).toBe('jane.adjuster@carrier.com')
    expect(out.adjusterPhone).toContain('201-3344')
    expect(out.coverageHints).toEqual(expect.arrayContaining(['um', 'medpay']))
  })

  it('reads split-limit shorthand as the per-person limit', () => {
    expect(extractPolicyFields('Limits 25/50/25').policyLimit).toBe(25000)
  })

  it('returns nothing for empty text', () => {
    expect(extractPolicyFields(null)).toEqual({})
  })
})

describe('buildClaimMilestones', () => {
  const now = new Date('2026-09-30T12:00:00Z')

  it('flags an unacknowledged LOR past 14 days as overdue', () => {
    const lorSentAt = new Date(now.getTime() - 20 * DAY)
    const m = buildClaimMilestones({
      insurance: { createdAt: new Date(now.getTime() - 25 * DAY), insuredParty: 'defendant' },
      lorSentAt,
      decRequestedAt: null,
      decReceivedAt: null,
      now,
    })
    expect(m.find((x) => x.key === 'lor_sent')?.status).toBe('done')
    expect(m.find((x) => x.key === 'lor_ack')?.status).toBe('overdue')
    expect(m.find((x) => x.key === 'dec_page')?.detail).toBe('Not requested yet')
  })

  it('tracks the policy-limits demand deadline', () => {
    const m = buildClaimMilestones({
      insurance: {
        createdAt: now,
        limitsDemandSentAt: now,
        limitsDemandDeadline: new Date(now.getTime() + 2 * DAY),
        limitsDemandStatus: 'sent',
      },
      lorSentAt: now,
      decRequestedAt: null,
      decReceivedAt: null,
      now,
    })
    expect(m.find((x) => x.key === 'limits_demand')?.status).toBe('due_soon')
  })
})

describe('adjusterKey', () => {
  it('prefers email, falls back to name + carrier', () => {
    expect(adjusterKey({ adjusterEmail: 'A@X.com', adjusterName: 'Ann' })).toBe('a@x.com')
    expect(adjusterKey({ adjusterName: 'Ann Lee', carrierName: 'Geico' })).toBe('ann lee|geico')
    expect(adjusterKey({})).toBeNull()
  })
})
