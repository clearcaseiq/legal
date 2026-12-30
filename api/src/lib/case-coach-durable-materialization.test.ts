import type { Prisma } from '@prisma/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildCaseCoach } from './case-coach'
import { reconcileRankedCoachTasks } from './case-coach-loop'

vi.mock('./case-coach', () => ({ buildCaseCoach: vi.fn() }))
vi.mock('./task-review', () => ({
  isReviewGateEnabled: () => true,
  notifyTaskReviewers: vi.fn(),
  notifyDemandDraftReviewers: vi.fn(),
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
    auditLog: { findMany: vi.fn().mockResolvedValue([]), create: vi.fn().mockResolvedValue({}) },
    caseTask: { findMany: vi.fn().mockResolvedValue([]), create: vi.fn().mockResolvedValue({ id: 'synthetic-task' }) },
  }
  return { delegates, tx: delegates as unknown as Prisma.TransactionClient }
}

describe('transaction-bound ranked coach task materialization', () => {
  beforeEach(() => {
    vi.clearAllMocks()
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
})
