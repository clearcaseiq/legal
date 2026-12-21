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
  sentAt: null as Date | null,
  approvedDraftHash: 'draft-v1' as string | null,
  approvedSourceHash: 'source-v1' as string | null,
  currentVersion: 2,
  createdAt: new Date('2026-12-10T00:00:00Z'),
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

  it('a re-approval through the gate completes the step again, bound to that demand and version', async () => {
    prismaMock.caseWorkflow.findUnique.mockResolvedValue({ id: 'cw', items: [{ ...approveStep, status: 'pending' }] })
    prismaMock.caseTask.findMany.mockResolvedValue([{ ...completedApproval, status: 'open', completedAt: null }])
    prismaMock.demandLetter.findMany.mockResolvedValue([{ ...approvedLetter, approvedDraftHash: 'draft-v2', approvedSourceHash: 'source-v2' }])
    hashes.currentHashes.mockResolvedValue({ draftHash: 'draft-v2', sourceHash: 'source-v2' })
    const { keys } = await reconcileWorkflowItemsFromCaseData('a-1')
    expect(keys).toEqual(['demand_approve'])
    const close = prismaMock.caseTask.updateMany.mock.calls.find((c: any) => c[0].data.status === 'done')!
    expect(close[0].data.workRef).toBe('demand:dl-1@v2')
  })

  it('fails closed but does not reopen when the approval cannot be checked', async () => {
    hashes.currentHashes.mockRejectedValue(new Error('prepare failed'))
    await reconcileWorkflowItemsFromCaseData('a-1')
    expect(prismaMock.caseTask.updateMany).not.toHaveBeenCalled()

    // ...and an unverifiable approval never completes a pending step.
    prismaMock.caseWorkflow.findUnique.mockResolvedValue({ id: 'cw', items: [{ ...approveStep, status: 'pending' }] })
    const { keys } = await reconcileWorkflowItemsFromCaseData('a-1')
    expect(keys).toEqual([])
    expect(prismaMock.caseWorkflowItem.update).not.toHaveBeenCalled()
  })

  it('a legacy approval (no fingerprints) reopens for review under its own name', async () => {
    prismaMock.demandLetter.findMany.mockResolvedValue([{ ...approvedLetter, approvedDraftHash: null, approvedSourceHash: null }])
    await reconcileWorkflowItemsFromCaseData('a-1')
    const reopen = prismaMock.caseTask.updateMany.mock.calls.find((c: any) => c[0].data.status === 'open')!
    expect(reopen[0].data.notes).toMatch(/approved before approvals were fingerprinted/)
    expect(changes.recordCaseChange).toHaveBeenCalledWith(expect.objectContaining({ action: 'demand_approval_legacy_review' }))
    expect(hashes.currentHashes).not.toHaveBeenCalled()
  })

  it('an older sent demand does not satisfy a newer unapproved draft; the old approval stays on record', async () => {
    const sent = { ...approvedLetter, status: 'SENT', sentAt: new Date('2026-11-01'), createdAt: new Date('2026-10-01') }
    const newer = { id: 'dl-2', status: 'DRAFT', approvedById: null, sentAt: null, approvedDraftHash: null, approvedSourceHash: null, currentVersion: 1, createdAt: new Date('2026-12-15') }
    prismaMock.demandLetter.findMany.mockResolvedValue([sent, newer])
    prismaMock.caseTask.findMany.mockResolvedValue([{ ...completedApproval, workRef: 'demand:dl-1@v2' }])
    await reconcileWorkflowItemsFromCaseData('a-1')

    expect(prismaMock.caseWorkflowItem.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'wi-approve' }, data: expect.objectContaining({ status: 'pending' }) }),
    )
    const reopen = prismaMock.caseTask.updateMany.mock.calls.find((c: any) => c[0].data.status === 'open')!
    expect(reopen[0].data.notes).toMatch(/Previously completed 2026-12-18 for demand:dl-1@v2\. Reopened — a newer demand needs approval/)
    expect(changes.recordCaseChange).toHaveBeenCalledWith(expect.objectContaining({ action: 'demand_approval_superseded' }))
    expect(prismaMock.demandLetter.update).not.toHaveBeenCalled()
    expect(prismaMock.demandLetter.updateMany).not.toHaveBeenCalled()
  })

  it('an imported demand never completes the approval step', async () => {
    prismaMock.caseWorkflow.findUnique.mockResolvedValue({ id: 'cw', items: [{ ...approveStep, status: 'pending' }] })
    prismaMock.demandLetter.findMany.mockResolvedValue([
      { id: 'imp', status: 'SENT', origin: 'imported', importedFilePath: 'uploads/demand-imports/x.docx', approvedById: null, sentAt: new Date(), createdAt: new Date() },
    ])
    const { keys } = await reconcileWorkflowItemsFromCaseData('a-1')
    expect(keys).not.toContain('demand_approve')
  })

  it('a letter that cannot be read is not "no letters": nothing reopens or completes', async () => {
    prismaMock.demandLetter.findMany.mockRejectedValue(new Error('timeout'))
    await reconcileWorkflowItemsFromCaseData('a-1')
    expect(prismaMock.caseTask.updateMany).not.toHaveBeenCalled()
    expect(prismaMock.caseWorkflowItem.update).not.toHaveBeenCalled()
  })
})
