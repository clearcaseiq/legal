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

  it('reports B5 complete and legal cleared when host/toggles allow production', async () => {
    expect(CLEARCASEIQ_SIGN_WORKSTREAM_B_MILESTONES.B5_LEGAL_BAA_REVIEW).toBe('complete')
    process.env.CLEARCASEIQ_SIGN_CONFIGURED = 'true'
    process.env.CLEARCASEIQ_SIGN_HIPAA_CAPABLE = 'true'
    featureToggle.findFirst.mockImplementation(async (args: any) => {
      const key = args?.where?.key
      if (
        key === 'CLEARCASEIQ_SIGN_ENABLED' ||
        key === 'CLEARCASEIQ_SIGN_HIPAA_ENABLED' ||
        key === 'CLEARCASEIQ_SIGN_EXTERNAL_SIGNING_ENABLED'
      ) {
        return { id: `ft-${key}` }
      }
      return null
    })
    const report = await getClearCaseIqSignHipaaReadiness()
    expect(report.engineeringReady).toBe(true)
    expect(report.legalCleared).toBe(true)
    expect(report.b5Status).toBe('complete')
    expect(report.canTreatAsProductionCleared).toBe(true)
    expect(report.blockers.some((b) => b.includes('b5_legal_baa'))).toBe(false)
    expect(report.checks.some((c) => c.id === 'b5_legal_baa' && c.status === 'pass')).toBe(true)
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
