import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./prisma', () => import('../test/universalPrismaMock'))
vi.mock('./logger', () => ({ logger: { warn: vi.fn() } }))

import { prisma } from './prisma'
import { resetUniversalPrismaMock } from '../test/universalPrismaMock'
import { exportOutcomeSamples, recordCaseOutcome } from './case-outcomes'

beforeEach(() => {
  resetUniversalPrismaMock()
  vi.mocked(prisma.assessment.findUnique).mockResolvedValue({
    id: 'asm-1',
    claimType: 'auto',
    venueState: 'CA',
    venueCounty: null,
    facts: '{}',
    predictions: [],
    evidenceFiles: [],
    insuranceDetails: [],
  } as any)
})

describe('case outcome verification', () => {
  it('resets verification when a material outcome value changes', async () => {
    vi.mocked(prisma.caseOutcome.findFirst).mockResolvedValue({
      id: 'out-1',
      outcomeType: 'settlement',
      grossAmount: 100_000,
      netToClient: null,
      resolvedAt: new Date('2026-01-01'),
      source: 'attorney_reported',
      sourceReference: null,
      evidenceMetadata: null,
      verificationStatus: 'verified',
    } as any)

    await recordCaseOutcome({
      assessmentId: 'asm-1',
      outcomeType: 'settlement',
      grossAmount: 125_000,
      resolvedAt: '2026-01-01',
      source: 'attorney_reported',
    })

    expect(prisma.caseOutcome.update).toHaveBeenCalledWith({
      where: { id: 'out-1' },
      data: expect.objectContaining({
        grossAmount: 125_000,
        verificationStatus: 'pending',
        verifiedById: null,
        verifiedAt: null,
      }),
    })
  })

  it('filters calibration exports to verified rows when requested', async () => {
    vi.mocked(prisma.caseOutcome.findMany).mockResolvedValue([])
    await exportOutcomeSamples({ verifiedOnly: true })
    expect(prisma.caseOutcome.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ verificationStatus: 'verified' }),
      }),
    )
  })
})
