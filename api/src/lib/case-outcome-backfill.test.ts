import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./prisma', () => import('../test/universalPrismaMock'))
const recordCaseOutcome = vi.fn()
vi.mock('./case-outcomes', () => ({
  recordCaseOutcome: (...args: unknown[]) => recordCaseOutcome(...args),
}))

import { prisma } from './prisma'
import { resetUniversalPrismaMock } from '../test/universalPrismaMock'
import { backfillCaseOutcomes } from './case-outcome-backfill'

beforeEach(() => {
  resetUniversalPrismaMock()
  recordCaseOutcome.mockReset()
  vi.mocked(prisma.decisionMemory.findMany).mockResolvedValue([
    {
      id: 'memory-1',
      assessmentId: 'asm-1',
      attorneyId: 'att-1',
      settlementAmount: 50_000,
      wentToTrial: false,
      outcomeAt: new Date('2026-02-01'),
      outcomeNotes: null,
    },
  ] as any)
  vi.mocked(prisma.caseOutcome.findFirst).mockResolvedValue(null)
})

describe('case outcome backfill', () => {
  it('is dry-run by default and writes nothing', async () => {
    const result = await backfillCaseOutcomes()
    expect(result).toMatchObject({ dryRun: true, eligible: 1, created: 0 })
    expect(recordCaseOutcome).not.toHaveBeenCalled()
  })

  it('skips an assessment that already has an outcome', async () => {
    vi.mocked(prisma.caseOutcome.findFirst).mockResolvedValue({ id: 'out-1' } as any)
    const result = await backfillCaseOutcomes({ dryRun: false })
    expect(result.skipped).toBe(1)
    expect(recordCaseOutcome).not.toHaveBeenCalled()
  })
})
