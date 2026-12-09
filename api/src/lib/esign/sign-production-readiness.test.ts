import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const featureToggle = vi.hoisted(() => ({
  findFirst: vi.fn(async () => null),
  update: vi.fn(async () => ({})),
  updateMany: vi.fn(async () => ({ count: 0 })),
  create: vi.fn(async () => ({})),
}))

vi.mock('../prisma', () => ({
  prisma: {
    featureToggle,
  },
}))

vi.mock('./clearcaseiq-sign-flags', async () => {
  const actual = await vi.importActual<typeof import('./clearcaseiq-sign-flags')>('./clearcaseiq-sign-flags')
  return {
    ...actual,
    ensureClearCaseIqSignFeatureToggles: vi.fn(async () => ({ created: 0, existing: 4 })),
  }
})

import {
  DISABLE_HIPAA_PRODUCTION_CONFIRM,
  ENABLE_HIPAA_PRODUCTION_CONFIRM,
  ENABLE_PRODUCTION_CONFIRM,
  disableClearCaseIqSignHipaaProduction,
  enableClearCaseIqSignHipaaProduction,
  enableClearCaseIqSignProductionGlobals,
  getClearCaseIqSignProductionReadiness,
} from './sign-production-readiness'
import { CLEARCASEIQ_SIGN_MILESTONES } from './milestone-gate'

describe('sign production readiness (A20 cutover)', () => {
  const prevNodeEnv = process.env.NODE_ENV
  const prevAllow = process.env.ALLOW_CLEARCASEIQ_SIGN_PRODUCTION
  const prevHipaaCapable = process.env.CLEARCASEIQ_SIGN_HIPAA_CAPABLE
  const prevConfigured = process.env.CLEARCASEIQ_SIGN_CONFIGURED

  beforeEach(() => {
    vi.clearAllMocks()
    process.env.NODE_ENV = 'test'
    delete process.env.ALLOW_CLEARCASEIQ_SIGN_PRODUCTION
    delete process.env.CLEARCASEIQ_SIGN_HIPAA_CAPABLE
    delete process.env.CLEARCASEIQ_SIGN_CONFIGURED
  })

  afterEach(() => {
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = prevNodeEnv
    if (prevAllow === undefined) delete process.env.ALLOW_CLEARCASEIQ_SIGN_PRODUCTION
    else process.env.ALLOW_CLEARCASEIQ_SIGN_PRODUCTION = prevAllow
    if (prevHipaaCapable === undefined) delete process.env.CLEARCASEIQ_SIGN_HIPAA_CAPABLE
    else process.env.CLEARCASEIQ_SIGN_HIPAA_CAPABLE = prevHipaaCapable
    if (prevConfigured === undefined) delete process.env.CLEARCASEIQ_SIGN_CONFIGURED
    else process.env.CLEARCASEIQ_SIGN_CONFIGURED = prevConfigured
  })

  it('reports production approved after A20 cutover', async () => {
    expect(CLEARCASEIQ_SIGN_MILESTONES.A20_PRODUCTION).toBe('complete')
    const report = await getClearCaseIqSignProductionReadiness()
    expect(report.productionApproved).toBe(true)
    expect(report.canEnableProduction).toBe(true)
    expect(report.blockers).toEqual([])
    expect(report.rollback[0]).toMatch(/Disable CLEARCASEIQ_SIGN_ENABLED/)
  })

  it('blocks enable on production hosts without allow flag', async () => {
    process.env.NODE_ENV = 'production'
    delete process.env.ALLOW_CLEARCASEIQ_SIGN_PRODUCTION
    const report = await getClearCaseIqSignProductionReadiness()
    expect(report.canEnableProduction).toBe(false)
    expect(report.blockers.some((b) => b.startsWith('host_allow_flag'))).toBe(true)

    await expect(
      enableClearCaseIqSignProductionGlobals({ confirm: ENABLE_PRODUCTION_CONFIRM }),
    ).rejects.toThrow(/ALLOW_CLEARCASEIQ_SIGN_PRODUCTION/)
  })

  it('enables global toggles when confirm + host allow are present', async () => {
    process.env.NODE_ENV = 'production'
    process.env.ALLOW_CLEARCASEIQ_SIGN_PRODUCTION = 'true'
    featureToggle.findFirst.mockResolvedValue(null)

    const result = await enableClearCaseIqSignProductionGlobals({
      confirm: ENABLE_PRODUCTION_CONFIRM,
      enabledBy: 'test',
    })
    expect(result.upserted.length).toBeGreaterThan(0)
    expect(featureToggle.create).toHaveBeenCalled()
  })

  it('rejects wrong confirm string', async () => {
    await expect(enableClearCaseIqSignProductionGlobals({ confirm: 'yes' })).rejects.toThrow(/confirm must/)
  })

  it('enables HIPAA separately from retainer globals', async () => {
    process.env.NODE_ENV = 'production'
    process.env.ALLOW_CLEARCASEIQ_SIGN_PRODUCTION = 'true'
    process.env.CLEARCASEIQ_SIGN_CONFIGURED = 'true'
    process.env.CLEARCASEIQ_SIGN_HIPAA_CAPABLE = 'true'
    featureToggle.findFirst.mockResolvedValue(null)
    const result = await enableClearCaseIqSignHipaaProduction({
      confirm: ENABLE_HIPAA_PRODUCTION_CONFIRM,
      enabledBy: 'test',
    })
    expect(result.upserted).toContain('CLEARCASEIQ_SIGN_HIPAA_ENABLED')
    expect(featureToggle.create).toHaveBeenCalled()
  })

  it('rejects HIPAA enable without CLEARCASEIQ_SIGN_HIPAA_CAPABLE', async () => {
    process.env.NODE_ENV = 'production'
    process.env.ALLOW_CLEARCASEIQ_SIGN_PRODUCTION = 'true'
    process.env.CLEARCASEIQ_SIGN_CONFIGURED = 'true'
    delete process.env.CLEARCASEIQ_SIGN_HIPAA_CAPABLE
    await expect(
      enableClearCaseIqSignHipaaProduction({ confirm: ENABLE_HIPAA_PRODUCTION_CONFIRM }),
    ).rejects.toThrow(/CLEARCASEIQ_SIGN_HIPAA_CAPABLE/)
  })

  it('disables only the HIPAA FeatureToggle across global + firm scopes', async () => {
    featureToggle.updateMany.mockResolvedValue({ count: 2 })
    const result = await disableClearCaseIqSignHipaaProduction({
      confirm: DISABLE_HIPAA_PRODUCTION_CONFIRM,
      disabledBy: 'test',
    })
    expect(result.disabled).toBe(2)
    expect(result.key).toBe('CLEARCASEIQ_SIGN_HIPAA_ENABLED')
    expect(featureToggle.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ key: 'CLEARCASEIQ_SIGN_HIPAA_ENABLED', enabled: true }),
        data: expect.objectContaining({ enabled: false }),
      }),
    )
  })

  it('rejects HIPAA disable with wrong confirm string', async () => {
    await expect(disableClearCaseIqSignHipaaProduction({ confirm: 'yes' })).rejects.toThrow(/confirm must/)
  })
})
