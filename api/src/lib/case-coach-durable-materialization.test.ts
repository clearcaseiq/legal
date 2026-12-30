import type { Prisma } from '@prisma/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildCaseCoach } from './case-coach'
import { reconcileCoachTaskEvent, reconcileRankedCoachTasks } from './case-coach-loop'
import { syncBaselineQuestionTasks } from './question-tasks'

vi.mock('./case-coach', () => ({ buildCaseCoach: vi.fn() }))
vi.mock('./question-tasks', () => ({ syncBaselineQuestionTasks: vi.fn() }))
vi.mock('./task-review', async (importOriginal) => ({
  ...await importOriginal<typeof import('./task-review')>(),
  isReviewGateEnabled: () => true,
}))

function fixture() {
  const delegates = {
    assessment: { findUnique: vi.fn().mockResolvedValue({ closedAt: null }) },
    introduction: {
      findFirst: vi.fn().mockResolvedValue({
        id: 'synthetic-introduction',
        attorney: { id: 'synthetic-attorney', name: 'Fictional Attorney', claimedByUserId: 'synthetic-user' },
      }),
    },
    leadSubmission: { findFirst: vi.fn().mockResolvedValue(null) },
    evidenceFile: { findMany: vi.fn().mockResolvedValue([]) },
    user: { findUnique: vi.fn().mockResolvedValue({ id: 'synthetic-user', email: 'reviewer@example.test' }) },
    platformNotificationEvent: { createMany: vi.fn().mockResolvedValue({ count: 2 }) },
    auditLog: { findMany: vi.fn().mockResolvedValue([]), create: vi.fn().mockResolvedValue({}) },
    caseTask: { findMany: vi.fn().mockResolvedValue([]), create: vi.fn().mockResolvedValue({ id: 'synthetic-task' }) },
  }
  return { delegates, tx: delegates as unknown as Prisma.TransactionClient }
}

describe('transaction-bound ranked coach task materialization', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(syncBaselineQuestionTasks).mockResolvedValue([])
    vi.mocked(buildCaseCoach).mockResolvedValue({
      assessmentId: 'synthetic-case',
      generatedAt: '2027-01-01',
      modelVersion: 'deterministic',
      headline: 'Review evidence availability',
      insights: [{
        key: 'gap_medical_records',
        title: 'Review evidence availability',
        category: 'evidence',
        priority: 'high',
        priorityScore: 90,
        why: 'Review the evidence already on file.',
        impact: 'Review only',
        valueImpact: 'high',
        actions: ['assign_paralegal'],
      }],
    })
  })

  it('uses the supplied transaction for the read-only engine, held task, and audit', async () => {
    const { delegates, tx } = fixture()
    await expect(reconcileRankedCoachTasks(tx, 'synthetic-case')).resolves.toEqual({
      created: 1, pending: ['Review evidence availability'],
    })
    expect(buildCaseCoach).toHaveBeenCalledWith('synthetic-case', { readOnly: true, db: tx })
    expect(delegates.caseTask.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ reviewStatus: 'pending', assignedUserId: null, taskType: 'coach' }),
    }))
    expect(delegates.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ action: 'task_created', entityId: 'synthetic-task' }),
    }))
  })

  it('does not materialize tasks after the case is closed', async () => {
    const { delegates, tx } = fixture()
    delegates.assessment.findUnique.mockResolvedValue({ closedAt: new Date('2027-01-01') })
    await expect(reconcileRankedCoachTasks(tx, 'synthetic-case')).resolves.toEqual({ created: 0, pending: [] })
    expect(buildCaseCoach).not.toHaveBeenCalled()
    expect(delegates.caseTask.create).not.toHaveBeenCalled()
  })

  it('does not turn a pending offer into task authority', async () => {
    const { delegates, tx } = fixture()
    delegates.introduction.findFirst.mockResolvedValue(null)
    await expect(reconcileRankedCoachTasks(tx, 'synthetic-case')).resolves.toEqual({ created: 0, pending: [] })
    expect(delegates.introduction.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ status: { in: ['ACCEPTED', 'accepted'] } }),
    }))
    expect(delegates.leadSubmission.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ status: { in: ['contacted', 'consulted', 'retained'] } }),
    }))
    expect(buildCaseCoach).not.toHaveBeenCalled()
  })

  it('propagates partial failures so the queue can roll back and retry', async () => {
    const { delegates, tx } = fixture()
    delegates.auditLog.create.mockRejectedValue(new Error('synthetic DB failure'))
    await expect(reconcileRankedCoachTasks(tx, 'synthetic-case')).rejects.toThrow('synthetic DB failure')
    expect(delegates.caseTask.create).toHaveBeenCalledTimes(1)
  })

  it('writes one case-detail-free review record per channel for both task sets', async () => {
    const { delegates, tx } = fixture()
    vi.mocked(syncBaselineQuestionTasks).mockResolvedValue(['PRIVATE_QUESTION_TITLE'])
    await reconcileCoachTaskEvent(tx, 'synthetic-case')
    expect(syncBaselineQuestionTasks).toHaveBeenCalledTimes(1)
    expect(syncBaselineQuestionTasks).toHaveBeenCalledWith(
      'synthetic-case', { tx, requireRetained: false, deferNotify: true },
    )
    expect(delegates.user.findUnique).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'synthetic-user', isActive: true },
    }))
    const [{ data }] = delegates.platformNotificationEvent.createMany.mock.calls[0]
    expect(delegates.platformNotificationEvent.createMany).toHaveBeenCalledTimes(1)
    expect(data).toMatchObject([
      { channel: 'in_app', status: 'pending', userId: 'synthetic-user' },
      { channel: 'email', status: 'pending', userId: 'synthetic-user' },
    ])
    expect(data[1].subject).toMatch(/Review 2 tasks/)
    expect(data[1].body).not.toMatch(/PRIVATE_QUESTION_TITLE|Review evidence availability/)
  })

  it('fails the task transaction when the review delivery records cannot persist', async () => {
    const { delegates, tx } = fixture()
    delegates.platformNotificationEvent.createMany.mockRejectedValue(new Error('synthetic outbox failure'))
    await expect(reconcileCoachTaskEvent(tx, 'synthetic-case')).rejects.toThrow('synthetic outbox failure')
    expect(delegates.caseTask.create).toHaveBeenCalledTimes(1)
    expect(delegates.auditLog.create).toHaveBeenCalledTimes(1)
  })
})
