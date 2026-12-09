import { describe, it, expect, vi, beforeEach } from 'vitest'

const {
  finalizationGroupBy,
  notificationGroupBy,
  finalizationFindMany,
  notificationFindMany,
} = vi.hoisted(() => ({
  finalizationGroupBy: vi.fn(),
  notificationGroupBy: vi.fn(),
  finalizationFindMany: vi.fn(),
  notificationFindMany: vi.fn(),
}))

vi.mock('../prisma', () => ({
  prisma: {
    signatureFinalizationJob: {
      groupBy: finalizationGroupBy,
      findMany: finalizationFindMany,
    },
    signatureNotification: {
      groupBy: notificationGroupBy,
      findMany: notificationFindMany,
    },
  },
}))

describe('getClearCaseIqSignOpsHealth', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    finalizationGroupBy.mockResolvedValue([
      { status: 'dead', _count: { _all: 1 } },
      { status: 'failed', _count: { _all: 2 } },
      { status: 'succeeded', _count: { _all: 10 } },
    ])
    notificationGroupBy.mockResolvedValue([
      { status: 'failed', _count: { _all: 3 } },
      { status: 'queued', _count: { _all: 1 } },
      { status: 'sent', _count: { _all: 40 } },
    ])
    finalizationFindMany.mockImplementation(async ({ where }: { where: { status: string } }) => {
      if (where.status === 'dead') {
        return [
          {
            id: 'job-dead',
            envelopeId: 'env-1',
            attemptCount: 5,
            lastError: 'boom',
            updatedAt: new Date('2026-01-01T00:00:00Z'),
            envelope: { id: 'env-1', title: 'Retainer', leadId: 'lead-1', status: 'FINALIZATION_FAILED' },
          },
        ]
      }
      return [
        {
          id: 'job-fail',
          envelopeId: 'env-2',
          attemptCount: 2,
          lastError: 'retry',
          availableAt: new Date('2026-01-01T01:00:00Z'),
          updatedAt: new Date('2026-01-01T01:00:00Z'),
          envelope: { id: 'env-2', title: 'HIPAA', leadId: 'lead-2', status: 'FINALIZATION_FAILED' },
        },
      ]
    })
    notificationFindMany.mockResolvedValue([
      {
        id: 'n1',
        envelopeId: 'env-3',
        kind: 'signed_copy_ready',
        channel: 'email',
        attemptCount: 5,
        error: 'smtp down',
        updatedAt: new Date('2026-01-01T02:00:00Z'),
        envelope: { id: 'env-3', title: 'Auth' },
      },
    ])
  })

  it('summarizes dead/failed seals and failed outbox rows', async () => {
    const { getClearCaseIqSignOpsHealth } = await import('./sign-ops-health')
    const report = await getClearCaseIqSignOpsHealth({ limit: 10 })
    expect(report.summary.deadJobs).toBe(1)
    expect(report.summary.failedJobs).toBe(2)
    expect(report.summary.failedNotifications).toBe(3)
    expect(report.summary.queuedNotifications).toBe(1)
    expect(report.deadJobs[0]?.title).toBe('Retainer')
    expect(report.failedNotifications[0]?.kind).toBe('signed_copy_ready')
  })
})
