import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../prisma', () => ({
  prisma: {
    featureToggle: { findFirst: vi.fn(async () => null) },
    lawFirm: { findUnique: vi.fn() },
  },
}))

import { CLEARCASEIQ_SIGN_MILESTONES } from './milestone-gate'
import { getClearCaseIqSignPilotReadiness } from './sign-pilot-readiness'
import { prisma } from '../prisma'

describe('sign pilot readiness (A19)', () => {
  beforeEach(() => {
    vi.mocked(prisma.featureToggle.findFirst).mockResolvedValue(null as any)
  })

  it('reports engineering-ready and production unblocked after A20', async () => {
    const report = await getClearCaseIqSignPilotReadiness()
    expect(report.readyForInternalPilot).toBe(true)
    expect(report.productionBlocked).toBe(false)
    expect(CLEARCASEIQ_SIGN_MILESTONES.A20_PRODUCTION).toBe('complete')
    expect(report.checks.some((c) => c.id === 'consent_copy' && c.status === 'manual')).toBe(true)
    expect(report.checks.some((c) => c.id === 'hipaa_workstream_b' && c.status === 'pass')).toBe(true)
  })

  it('exposes versioned consent for counsel review', async () => {
    const report = await getClearCaseIqSignPilotReadiness()
    expect(report.consent.version).toMatch(/^cciq-esign-consent/)
    expect(report.consent.textHash).toHaveLength(64)
  })
})
