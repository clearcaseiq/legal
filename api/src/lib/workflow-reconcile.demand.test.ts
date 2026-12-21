import { describe, expect, it } from 'vitest'
import { WORKFLOW_RECONCILE_RULES, demandProgress, taskBelongsToWorkflowItem } from './workflow-reconcile'

function decide(title: string, flags: Record<string, boolean>) {
  const rule = WORKFLOW_RECONCILE_RULES.find((r) => r.match(title))
  if (!rule) return null
  return rule.satisfied({ proven: { collection: new Set(), verification: new Set() }, ...flags } as any, title) ? rule.id : null
}

describe('demand progress from letters', () => {
  it('a generated draft is drafting, not approval', () => {
    expect(demandProgress([{ status: 'DRAFT', approvedById: null, sentAt: null }])).toEqual({
      demandDrafted: true,
      demandApproved: false,
      demandSent: false,
      demandApprovalStale: false,
    })
  })

  it('approval needs an attorney finalize through the gate', () => {
    expect(demandProgress([{ status: 'FINAL', approvedById: null }]).demandApproved).toBe(false)
    expect(demandProgress([{ status: 'FINAL', approvedById: 'atty-1' }]).demandApproved).toBe(true)
    expect(demandProgress([{ status: 'SENT', approvedById: 'atty-1', sentAt: new Date() }])).toEqual({
      demandDrafted: true,
      demandApproved: true,
      demandSent: true,
      demandApprovalStale: false,
    })
  })

  it('a finalized letter whose approval went stale is no longer approved', () => {
    expect(demandProgress([{ status: 'FINAL', approvedById: 'atty-1', approvalCurrent: false }])).toMatchObject({
      demandApproved: false,
      demandApprovalStale: true,
    })
    // A newer current approval covers it.
    expect(
      demandProgress([
        { status: 'FINAL', approvedById: 'atty-1', approvalCurrent: false },
        { status: 'FINAL', approvedById: 'atty-1', approvalCurrent: true },
      ]),
    ).toMatchObject({ demandApproved: true, demandApprovalStale: false })
  })

  it('a logged demand event counts as sent', () => {
    expect(demandProgress([], 1).demandSent).toBe(true)
    expect(demandProgress([]).demandDrafted).toBe(false)
  })
})

describe('demand workflow rules', () => {
  const drafted = demandProgress([{ status: 'DRAFT' }])

  it('a generated demand completes the drafting step', () => {
    expect(decide('Draft demand letter', drafted)).toBe('demand_draft')
    expect(decide('Draft demand letter', demandProgress([]))).toBeNull()
  })

  it('a generated demand never completes attorney approval', () => {
    expect(decide('Attorney review & approve demand', drafted)).toBeNull()
    expect(decide('Attorney review & approve demand', demandProgress([{ status: 'FINAL', approvedById: 'a' }]))).toBe(
      'demand_approve',
    )
  })

  it('sending is its own step', () => {
    expect(decide('Send demand to carrier', drafted)).toBeNull()
    expect(decide('Send demand to carrier', demandProgress([{ status: 'SENT', sentAt: new Date() }]))).toBe('demand_send')
  })

  it('a drafting task is not part of the approval step', () => {
    const approve = { id: 'wf-approve', title: 'Attorney review & approve demand' }
    expect(taskBelongsToWorkflowItem(approve, { id: 't', title: 'Draft demand letter', status: 'open' })).toBe(false)
    expect(
      taskBelongsToWorkflowItem({ id: 'wf-draft', title: 'Draft demand letter' }, { id: 't', title: 'Attorney review & approve demand', status: 'open' }),
    ).toBe(false)
  })
})
