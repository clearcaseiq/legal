import { beforeEach, describe, expect, it, vi } from 'vitest'

const prismaMock = vi.hoisted(() => ({
  assessment: { findUnique: vi.fn() },
  caseWorkflow: { findUnique: vi.fn() },
  caseWorkflowItem: { update: vi.fn() },
  caseTask: { findMany: vi.fn(), updateMany: vi.fn(), update: vi.fn(async () => ({})) },
  demandLetter: { findMany: vi.fn() },
  negotiationEvent: { count: vi.fn() },
}))
vi.mock('./prisma', () => ({ prisma: prismaMock }))
vi.mock('./case-opening', () => ({ assessmentHasHipaaOnFile: vi.fn(async () => false) }))

import { reconcileWorkflowItemsFromCaseData } from './workflow-reconcile'

const policeStep = { id: 'wi-police', title: 'Request police / incident report', status: 'pending', stepType: 'task' }
const draftStep = { id: 'wi-draft', title: 'Draft demand letter', status: 'pending', stepType: 'task' }
const approveStep = { id: 'wi-approve', title: 'Attorney review & approve demand', status: 'pending', stepType: 'task' }

function caseWith(evidenceFiles: Array<{ category: string }>, facts: Record<string, unknown> = {}) {
  prismaMock.assessment.findUnique.mockResolvedValue({
    id: 'a-1',
    facts: JSON.stringify(facts),
    leadSubmission: null,
    evidenceFiles,
    insuranceDetails: [],
  })
}

describe('case-data reconcile', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    prismaMock.caseWorkflow.findUnique.mockResolvedValue({ items: [policeStep, draftStep, approveStep] })
    prismaMock.caseTask.findMany.mockResolvedValue([])
    prismaMock.caseTask.updateMany.mockResolvedValue({ count: 1 })
    prismaMock.demandLetter.findMany.mockResolvedValue([])
    prismaMock.negotiationEvent.count.mockResolvedValue(0)
  })

  it('an intake answer is not a police report on file', async () => {
    caseWith([], { evidence: ['police_report'] })
    expect((await reconcileWorkflowItemsFromCaseData('a-1')).keys).toEqual([])
  })

  it('collection completes on a received report, without anyone reviewing it', async () => {
    caseWith([{ category: 'police_report', isVerified: false, processingStatus: 'completed' }])
    expect((await reconcileWorkflowItemsFromCaseData('a-1')).keys).toEqual(['police_report'])
  })

  it('a received file flagged for follow-up, failed, or naming someone else does not count', async () => {
    const billsStep = { id: 'wi-bills', title: 'Collect medical bills', status: 'pending', stepType: 'task' }
    for (const [step, file] of [
      [policeStep, { category: 'police_report', isVerified: false, annotations: [{ anchor: 'needs_follow_up' }] }],
      [policeStep, { category: 'police_report', isVerified: false, processingStatus: 'failed' }],
      [billsStep, { category: 'bills', isVerified: false, identityCheck: JSON.stringify({ verdict: 'mismatch', documentName: 'Jamie Lee' }) }],
    ] as const) {
      vi.clearAllMocks()
      prismaMock.caseWorkflow.findUnique.mockResolvedValue({ items: [step] })
      prismaMock.caseTask.findMany.mockResolvedValue([])
      prismaMock.demandLetter.findMany.mockResolvedValue([])
      caseWith([file as any])
      expect((await reconcileWorkflowItemsFromCaseData('a-1')).keys).toEqual([])
    }
  })

  it('flagging the only report reopens tasks the reconcile closed, not ones a person closed', async () => {
    prismaMock.caseWorkflow.findUnique.mockResolvedValue({ id: 'cw', items: [{ ...policeStep, status: 'done' }] })
    caseWith([{ category: 'police_report', isVerified: false, annotations: [{ anchor: 'needs_follow_up' }] }])
    prismaMock.caseTask.findMany.mockResolvedValue([
      { id: 'auto', title: 'Request police / incident report', status: 'done', notes: 'Auto-completed from case data — Police / incident report already on file.', sourceTemplateStepId: null },
    ])
    await reconcileWorkflowItemsFromCaseData('a-1')
    const reopenCall = prismaMock.caseTask.updateMany.mock.calls.find((c: any) => c[0].data.status === 'open')
    expect(reopenCall?.[0].where).toEqual({ id: 'auto', status: 'done' })
    expect(reopenCall?.[0].data.notes).toContain('Auto-completed from case data')
    const findCall = prismaMock.caseTask.findMany.mock.calls[0]![0]
    expect(findCall.where.notes).toEqual({ contains: 'Auto-completed from case data — Police / incident report already on file.' })
  })

  it('verification completes only once a reviewer has verified the file', async () => {
    const reviewStep = { id: 'wi-review', title: 'Review medical records', status: 'pending', stepType: 'task' }
    prismaMock.caseWorkflow.findUnique.mockResolvedValue({ items: [reviewStep] })
    caseWith([{ category: 'medical_records', isVerified: false, processingStatus: 'completed' }])
    expect((await reconcileWorkflowItemsFromCaseData('a-1')).keys).toEqual([])
    caseWith([{ category: 'medical_records', isVerified: true }])
    expect((await reconcileWorkflowItemsFromCaseData('a-1')).keys).toEqual(['medical_records'])
  })

  it('no amount of evidence approves the demand', async () => {
    caseWith([
      { category: 'police_report', isVerified: true },
      { category: 'medical_records', isVerified: true },
      { category: 'bills', isVerified: true },
    ])
    prismaMock.demandLetter.findMany.mockResolvedValue([{ status: 'DRAFT', approvedById: null, sentAt: null }])
    const { keys } = await reconcileWorkflowItemsFromCaseData('a-1')
    expect(keys).not.toContain('demand_approve')
  })

  it('an AI draft completes drafting and leaves approval open', async () => {
    caseWith([])
    prismaMock.demandLetter.findMany.mockResolvedValue([{ status: 'DRAFT', approvedById: null, sentAt: null }])
    const result = await reconcileWorkflowItemsFromCaseData('a-1')
    expect(result.keys).toEqual(['demand_draft'])
    expect(prismaMock.caseWorkflowItem.update).toHaveBeenCalledTimes(1)
    expect(prismaMock.caseWorkflowItem.update.mock.calls[0]![0].where).toEqual({ id: 'wi-draft' })
  })

  it('closes related open tasks once, guarded on still being open', async () => {
    caseWith([{ category: 'police_report' }])
    prismaMock.caseTask.findMany.mockResolvedValue([{ id: 't1', title: 'Request police / incident report', status: 'open', notes: null, sourceTemplateStepId: null }])
    await reconcileWorkflowItemsFromCaseData('a-1')
    expect(prismaMock.caseTask.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 't1', status: { in: ['open', 'in_progress'] } } }),
    )
  })
})
