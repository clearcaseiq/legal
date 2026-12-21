import { beforeEach, describe, expect, it, vi } from 'vitest'

const prismaMock = vi.hoisted(() => ({
  assessment: { findUnique: vi.fn() },
  caseWorkflow: { findUnique: vi.fn() },
  caseWorkflowItem: { update: vi.fn() },
  caseTask: { findMany: vi.fn(), updateMany: vi.fn(), update: vi.fn(async () => ({})) },
  demandLetter: { findMany: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
  negotiationEvent: { count: vi.fn() },
}))
const hashes = vi.hoisted(() => ({ currentHashes: vi.fn() }))
const changes = vi.hoisted(() => ({ recordCaseChange: vi.fn() }))
vi.mock('./prisma', () => ({ prisma: prismaMock }))
vi.mock('./case-opening', () => ({ assessmentHasHipaaOnFile: vi.fn(async () => false) }))
vi.mock('./demand-audit/service', () => hashes)
vi.mock('./data-authority', () => changes)

import { reconcileWorkflowItemsFromCaseData } from './workflow-reconcile'

const approveStep = { id: 'wi-approve', title: 'Attorney review & approve demand', status: 'done', stepType: 'task' }
const approvedLetter = {
  id: 'dl-1',
  status: 'FINAL',
  approvedById: 'atty-1',
  sentAt: null,
  approvedDraftHash: 'draft-v1',
  approvedSourceHash: 'source-v1',
}
const completedApproval = {
  id: 'task-approve',
  title: 'Attorney review & approve demand',
  status: 'done',
  notes: 'Approved by Jordan Avery.',
  sourceTemplateStepId: null,
  completedAt: new Date('2026-12-18T17:00:00Z'),
}

describe('a finalized demand that no longer matches the case', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    prismaMock.assessment.findUnique.mockResolvedValue({
      id: 'a-1',
      facts: '{}',
      leadSubmission: null,
      evidenceFiles: [],
      insuranceDetails: [],
    })
    prismaMock.caseWorkflow.findUnique.mockResolvedValue({ id: 'cw', items: [approveStep] })
    prismaMock.caseTask.findMany.mockResolvedValue([completedApproval])
    prismaMock.caseTask.updateMany.mockResolvedValue({ count: 1 })
    prismaMock.negotiationEvent.count.mockResolvedValue(0)
    prismaMock.demandLetter.findMany.mockResolvedValue([approvedLetter])
  })

  it('leaves a current approval alone', async () => {
    hashes.currentHashes.mockResolvedValue({ draftHash: 'draft-v1', sourceHash: 'source-v1' })
    await reconcileWorkflowItemsFromCaseData('a-1')
    expect(prismaMock.caseTask.updateMany).not.toHaveBeenCalled()
    expect(prismaMock.caseWorkflowItem.update).not.toHaveBeenCalled()
  })

  it.each([
    ['the letter text was edited', { draftHash: 'draft-v2', sourceHash: 'source-v1' }],
    ['evidence, facts or figures changed', { draftHash: 'draft-v1', sourceHash: 'source-v2' }],
  ])('reopens approval when %s, keeping the record of the earlier approval', async (_why, now) => {
    hashes.currentHashes.mockResolvedValue(now)
    await reconcileWorkflowItemsFromCaseData('a-1')

    expect(prismaMock.caseWorkflowItem.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'wi-approve' }, data: expect.objectContaining({ status: 'pending' }) }),
    )
    const reopen = prismaMock.caseTask.updateMany.mock.calls.find((c: any) => c[0].data.status === 'open')!
    expect(reopen[0].where).toEqual({ id: 'task-approve', status: 'done' })
    // The prior completion and its notes are appended to, never replaced.
    expect(reopen[0].data.notes).toMatch(/^Approved by Jordan Avery\.\nPreviously completed 2026-12-18\./)
    expect(changes.recordCaseChange).toHaveBeenCalledWith(expect.objectContaining({ action: 'demand_approval_invalidated' }))
    // The letter keeps its approval fields: nothing here touches the letter.
    expect(prismaMock.demandLetter.update).not.toHaveBeenCalled()
    expect(prismaMock.demandLetter.updateMany).not.toHaveBeenCalled()
  })

  it('a letter already sent is history: changes afterwards do not reopen approval', async () => {
    prismaMock.demandLetter.findMany.mockResolvedValue([{ ...approvedLetter, status: 'SENT', sentAt: new Date() }])
    hashes.currentHashes.mockResolvedValue({ draftHash: 'draft-v2', sourceHash: 'source-v2' })
    await reconcileWorkflowItemsFromCaseData('a-1')
    expect(prismaMock.caseTask.updateMany).not.toHaveBeenCalled()
  })

  it('a re-approval through the gate completes the step again', async () => {
    prismaMock.caseWorkflow.findUnique.mockResolvedValue({ id: 'cw', items: [{ ...approveStep, status: 'pending' }] })
    prismaMock.caseTask.findMany.mockResolvedValue([{ ...completedApproval, status: 'open', completedAt: null }])
    prismaMock.demandLetter.findMany.mockResolvedValue([{ ...approvedLetter, approvedDraftHash: 'draft-v2', approvedSourceHash: 'source-v2' }])
    hashes.currentHashes.mockResolvedValue({ draftHash: 'draft-v2', sourceHash: 'source-v2' })
    const { keys } = await reconcileWorkflowItemsFromCaseData('a-1')
    expect(keys).toEqual(['demand_approve'])
  })
})
