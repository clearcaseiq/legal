import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./prisma', () => import('../test/universalPrismaMock'))
vi.mock('./case-intelligence', () => ({
  buildCaseIntelligence: vi.fn(),
  FIRST_PARTY_COVERAGE_GAP_KEY: 'first_party_coverage',
}))
vi.mock('./demand-readiness', () => ({
  deriveTreatmentPosture: vi.fn(() => ({ posture: 'unknown', detail: 'No treatment history on file.' })),
  evaluateDemandGate: vi.fn(() => ({ ready: false, detail: '', blockers: [] })),
  hasTreatmentCompletionSignal: vi.fn().mockResolvedValue(false),
}))

import { prisma } from './prisma'
import { resetUniversalPrismaMock } from '../test/universalPrismaMock'
import { buildCaseIntelligence } from './case-intelligence'
import { buildCaseCoach } from './case-coach'

const intelMock = vi.mocked(buildCaseIntelligence)

function intelligence(daysRemaining: number | null) {
  return {
    gaps: [],
    summary: {
      sol: {
        daysRemaining,
        expiresAt: daysRemaining == null ? null : new Date(Date.now() + daysRemaining * 24 * 3600 * 1000),
      },
      economic: { medicalBills: 0, wageLoss: 0 },
      readiness: { score: 20 },
      documentation: { score: 20 },
    },
  }
}

describe('case coach SOL insights', () => {
  beforeEach(() => {
    resetUniversalPrismaMock()
    intelMock.mockReset()
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue({ id: 'assess-1', facts: '{}' } as any)
    vi.mocked(prisma.caseTask.findMany).mockResolvedValue([] as any)
  })

  it('prioritizes attorney review for a passed estimate without asserting expiration', async () => {
    intelMock.mockResolvedValue(intelligence(-412) as any)

    const result = await buildCaseCoach('assess-1')
    const sol = result?.insights.find((i) => i.key === 'sol_expired')

    expect(sol).toBeDefined()
    expect(sol?.priority).toBe('critical')
    expect(sol?.title).toContain('Estimated filing date')
    expect(sol?.why).toContain('Counsel should verify')
    expect(sol?.impact).toContain('does not determine whether the claim is timely')
    expect(JSON.stringify(sol)).not.toMatch(/ran 412 days ago|-412|time-barred/)
    expect(result?.insights.some((i) => i.key === 'sol_urgency')).toBe(false)
  })

  it('ranks an upcoming estimated date without stating a conclusive deadline', async () => {
    intelMock.mockResolvedValue(intelligence(45) as any)

    const result = await buildCaseCoach('assess-1')
    const sol = result?.insights.find((i) => i.key === 'sol_urgency')

    expect(sol).toBeDefined()
    expect(sol?.why).toContain('estimated filing date')
    expect(sol?.why).toContain('counsel confirm')
    expect(JSON.stringify(sol)).not.toMatch(/leaves 45 days|forfeits/)
    expect(result?.insights.some((i) => i.key === 'sol_expired')).toBe(false)
  })

  it('raises no deadline insight when the filing date is comfortably out', async () => {
    intelMock.mockResolvedValue(intelligence(600) as any)

    const result = await buildCaseCoach('assess-1')

    expect(result?.insights.some((i) => i.key === 'sol_urgency' || i.key === 'sol_expired')).toBe(false)
  })
})
