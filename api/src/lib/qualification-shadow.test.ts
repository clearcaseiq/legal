import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const calls: string[] = []
const WRITES = /^(create|createMany|update|updateMany|upsert|delete|deleteMany|executeRaw)/

const rows: Record<string, Record<string, unknown>> = {
  assessment: {
    findUnique: {
      id: 'a-1', userId: 'u-1', claimType: 'auto', manualReviewStatus: null,
      facts: JSON.stringify({
        incident: { date: '2026-09-01' }, venue: { state: 'CA' },
        injuries: [{ description: 'moderate' }], treatment: [{ type: 'pt' }],
        plaintiffContext: { email: 'pat@example.com', phone: '4155552671' },
        intakeData: { casePosture: { attorneyStatus: 'no' } },
        consents: { attorneyShare: { authorized: true } },
      }),
    },
    count: 0,
  },
  user: { findUnique: { email: 'pat@example.com', phone: '4155552671', emailVerified: true }, findMany: [] },
  caseSubmitOtp: { findMany: [{ channel: 'sms', destination: '4155552671' }] },
  consent: { findMany: [] },
  evidenceFile: { findMany: [] },
  complianceSetting: { findUnique: null },
  leadSubmission: { findMany: [] },
}

vi.mock('./prisma', () => {
  const model = (name: string) =>
    new Proxy({}, {
      get: (_t, op: string) => async () => {
        calls.push(`${name}.${op}`)
        if (WRITES.test(op)) throw new Error(`write attempted: ${name}.${op}`)
        return rows[name]?.[op] ?? (op.startsWith('findMany') ? [] : op === 'count' ? 0 : null)
      },
    })
  const raw = (name: string) => async () => {
    calls.push(`$.${name.slice(1)}`)
    if (WRITES.test(name.slice(1))) throw new Error(`write attempted: ${name}`)
    return []
  }
  return { prisma: new Proxy({}, { get: (_t, name: string) => (name.startsWith('$') ? raw(name) : model(name)) }) }
})
vi.mock('./underwriting-input', () => ({ loadUnderwritingInput: vi.fn(async () => null) }))
vi.mock('./share-authorization', () => ({
  getShareAuthorization: vi.fn(() => { throw new Error('must not be called: it migrates on read') }),
  assertShareAuthorization: vi.fn(() => { throw new Error('must not be called: it migrates on read') }),
}))

import { compareDecisions, liveGateOutcome, runQualificationShadow } from './qualification-shadow'
import type { NormalizedCase } from './case-normalization'

const normalizedCase = {
  case_id: 'a-1', claim_type: 'auto', jurisdiction_state: 'CA', statute_of_limitations_status: 'ok',
  case_type_conflicts: [], rawFacts: {}, rawPrediction: { viability: { overall: 0.5, liability: 0.5, causation: 0.5, damages: 0.5 } },
} as unknown as NormalizedCase
const options = { supportedJurisdictions: ['CA'], supportedClaimTypes: ['auto'] }

describe('qualification shadow', () => {
  beforeEach(() => { calls.length = 0 })
  afterEach(() => { delete process.env.QUALIFICATION_SHADOW })

  it('does nothing, and reads nothing, unless QUALIFICATION_SHADOW=1', async () => {
    expect(await runQualificationShadow({ normalizedCase, gateResult: { pass: true }, options })).toBeNull()
    expect(calls).toEqual([])
  })

  it('reads only, never uses the migrating consent read, and compares with the live gate', async () => {
    process.env.QUALIFICATION_SHADOW = '1'
    const result = await runQualificationShadow({ normalizedCase, gateResult: { pass: true, reason: 'ok' }, options })
    expect(result).not.toBeNull()
    expect(calls.filter((c) => WRITES.test(c.split('.')[1]))).toEqual([])
    expect(calls.length).toBeGreaterThan(0)
    expect(result!.proposed.dimensions.contactVerification).toMatchObject({ emailVerified: true, phoneVerified: true })
    expect(result!.proposed.dimensions.consent.sharing).toBe(true)
    expect(result!.proposed.caseStrength).toBe('placeholder')
    expect(result!.live.outcome).toBe('qualified')
  })

  it('keeps the incident category from the stored claim type, not the gate alias', async () => {
    process.env.QUALIFICATION_SHADOW = '1'
    const findUnique = rows.assessment.findUnique as Record<string, unknown>
    rows.assessment.findUnique = { ...findUnique, claimType: 'workplace_injury' }
    const result = await runQualificationShadow({
      normalizedCase: { ...normalizedCase, claim_type: 'workplace_injury' } as NormalizedCase,
      gateResult: { pass: true },
      options: { ...options, supportedClaimTypes: ['slip_and_fall'] },
    })
    rows.assessment.findUnique = findUnique
    expect(result!.proposed.category).toBe('workplace')
    expect(result!.proposed.flags.map((f) => f.code)).not.toContain('claim_type_unsupported')
  })

  it('never throws into the routing run', async () => {
    process.env.QUALIFICATION_SHADOW = '1'
    const broken = { ...normalizedCase, case_id: undefined } as unknown as NormalizedCase
    rows.assessment.findUnique = undefined as any
    await expect(runQualificationShadow({ normalizedCase: broken, gateResult: { pass: true }, options })).resolves.toBeNull()
  })
})

describe('compareDecisions', () => {
  it('maps the live gate onto the proposed vocabulary', () => {
    expect(liveGateOutcome({ pass: true })).toBe('qualified')
    expect(liveGateOutcome({ pass: false, reason: 'x', status: 'needs_more_info' })).toBe('needs_info')
    expect(liveGateOutcome({ pass: false, reason: 'x', status: 'manual_review' })).toBe('held_for_review')
    expect(liveGateOutcome({ pass: false, reason: 'x', status: 'not_routable_yet' })).toBe('held_for_review')
  })

  it('reports disagreement only when one side would route and the other would not', () => {
    const proposed = (outcome: string) => ({ paidLead: { outcome, blocking: [] } }) as any
    expect(compareDecisions('a', { pass: true }, proposed('qualified_with_flags')).disagrees).toBe(false)
    expect(compareDecisions('a', { pass: true }, proposed('needs_info')).disagrees).toBe(true)
    expect(compareDecisions('a', { pass: false, reason: 'x', status: 'manual_review' }, proposed('held_for_review')).disagrees).toBe(false)
  })
})
