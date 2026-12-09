import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const featureToggle = vi.hoisted(() => ({
  findFirst: vi.fn(async () => null),
}))

vi.mock('../prisma', () => ({
  prisma: {
    featureToggle,
  },
}))

import { getClearCaseIqSignHipaaReadiness } from './sign-hipaa-readiness'
import { CLEARCASEIQ_SIGN_WORKSTREAM_B_MILESTONES } from './milestone-gate'

describe('sign HIPAA readiness (B5 legal/BAA)', () => {
  const prevConfigured = process.env.CLEARCASEIQ_SIGN_CONFIGURED
  const prevHipaa = process.env.CLEARCASEIQ_SIGN_HIPAA_CAPABLE

  beforeEach(() => {
    vi.clearAllMocks()
    delete process.env.CLEARCASEIQ_SIGN_CONFIGURED
    delete process.env.CLEARCASEIQ_SIGN_HIPAA_CAPABLE
    featureToggle.findFirst.mockResolvedValue(null)
  })

  afterEach(() => {
    if (prevConfigured === undefined) delete process.env.CLEARCASEIQ_SIGN_CONFIGURED
    else process.env.CLEARCASEIQ_SIGN_CONFIGURED = prevConfigured
    if (prevHipaa === undefined) delete process.env.CLEARCASEIQ_SIGN_HIPAA_CAPABLE
    else process.env.CLEARCASEIQ_SIGN_HIPAA_CAPABLE = prevHipaa
  })

  it('keeps B5 pending and reports engineering ready without legal clearance', async () => {
    expect(CLEARCASEIQ_SIGN_WORKSTREAM_B_MILESTONES.B5_LEGAL_BAA_REVIEW).toBe('pending_approval')
    const report = await getClearCaseIqSignHipaaReadiness()
    expect(report.engineeringReady).toBe(true)
    expect(report.legalCleared).toBe(false)
    expect(report.canTreatAsProductionCleared).toBe(false)
    expect(report.b5Status).toBe('pending_approval')
    expect(report.blockers.some((b) => b.includes('b5_legal_baa'))).toBe(true)
    expect(report.counselChecklist.length).toBeGreaterThan(2)
    expect(report.checks.some((c) => c.id === 'b5_legal_baa' && c.status === 'manual')).toBe(true)
  })

  it('surfaces host HIPAA capable env when set', async () => {
    process.env.CLEARCASEIQ_SIGN_CONFIGURED = 'true'
    process.env.CLEARCASEIQ_SIGN_HIPAA_CAPABLE = 'true'
    const report = await getClearCaseIqSignHipaaReadiness()
    expect(report.hipaaCapableEnv).toBe(true)
    expect(report.checks.some((c) => c.id === 'hipaa_capable_env' && c.status === 'pass')).toBe(true)
  })

  it('includes rollback and env hints for ops', async () => {
    const report = await getClearCaseIqSignHipaaReadiness()
    expect(report.rollback[0]).toMatch(/CLEARCASEIQ_SIGN_HIPAA_ENABLED/)
    expect(report.envHints.some((h) => h.includes('HIPAA_CAPABLE'))).toBe(true)
  })
})
