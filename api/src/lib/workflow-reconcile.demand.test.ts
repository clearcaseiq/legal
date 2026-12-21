import { describe, expect, it } from 'vitest'
import { WORKFLOW_RECONCILE_RULES, demandProgress, taskBelongsToWorkflowItem } from './workflow-reconcile'

function decide(title: string, flags: Record<string, unknown>) {
  const rule = WORKFLOW_RECONCILE_RULES.find((r) => r.match(title))
  if (!rule) return null
  return rule.satisfied({ proven: { collection: new Set(), verification: new Set() }, ...flags } as any, title) ? rule.id : null
}

const as = (state: any) => ({ state, letterId: 'dl', ref: 'demand:dl@v1' })

describe('demand progress from letters', () => {
  it('a generated draft is drafting, not approval', () => {
    expect(demandProgress([{ status: 'DRAFT', sentAt: null }])).toMatchObject({
      demandDrafted: true,
      demandApproved: false,
      demandSent: false,
      demandApprovalState: 'unapproved',
    })
  })

  it('approval is the newest letter approved through the gate', () => {
    expect(demandProgress([{ status: 'FINAL' }], 0, as('approved'))).toMatchObject({ demandApproved: true, demandRef: 'demand:dl@v1' })
    expect(demandProgress([{ status: 'SENT', sentAt: new Date() }], 0, as('sent'))).toMatchObject({
      demandApproved: true,
      demandSent: true,
      demandApprovalStale: false,
    })
  })

  it.each([
    ['stale', true],
    ['legacy', true],
    ['unapproved', true],
    ['unverifiable', false],
    ['imported', false],
    ['sent_ungated', false],
  ])('%s is not approval; reopens a completed step: %s', (state, reopens) => {
    expect(demandProgress([{ status: 'FINAL' }], 0, as(state))).toMatchObject({ demandApproved: false, demandApprovalStale: reopens })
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
    expect(decide('Attorney review & approve demand', demandProgress([{ status: 'FINAL' }], 0, as('approved')))).toBe(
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
