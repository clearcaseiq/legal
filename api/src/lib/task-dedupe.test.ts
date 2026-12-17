import { describe, expect, it, vi } from 'vitest'

vi.mock('./prisma', () => ({ prisma: {} }))

import { planDuplicateFolds, type DedupeRow } from './task-dedupe'
import { findCoveringTask, objectiveGroupFor, resolveTaskWorkKeys } from './task-identity'

function row(over: Partial<DedupeRow> & { id: string; title: string }): DedupeRow {
  return {
    checkpointType: null,
    notes: null,
    status: 'open',
    taskType: 'milestone',
    reviewStatus: null,
    createdByName: 'ClearCaseIQ',
    createdById: null,
    assignedUserId: null,
    sourceTemplateStepId: null,
    milestoneType: null,
    createdAt: new Date('2026-12-01T00:00:00Z'),
    ...over,
  }
}

const COVERAGE_DAY1 = "Confirm client's own applicable coverage (UM/UIM, MedPay, PIP)"
const COVERAGE_TEMPLATE = "Verify client's insurance coverage"
const later = new Date('2026-12-03T00:00:00Z')

describe('objective identity', () => {
  it('treats the coverage task wordings from each engine as one objective', () => {
    const titles = [
      "Confirm client's own applicable coverage (UM/UIM, MedPay, PIP)",
      "Confirm the client's own coverage (UM/UIM, PIP/MedPay)",
      "Verify client's insurance coverage",
    ]
    for (const title of titles) expect(resolveTaskWorkKeys({ title })).toEqual(['first_party_coverage'])
  })

  it('gives a compound defendant title both objectives, so either half is covered', () => {
    const compound = { title: 'Identify defendant and insurance carrier' }
    expect(resolveTaskWorkKeys(compound)).toEqual(['defendant_identity', 'defendant_carrier'])
    expect(findCoveringTask([compound], { title: 'Confirm defendant insurance carrier / claim number' })).toBe(compound)
  })

  it('keeps distinct objectives apart', () => {
    expect(resolveTaskWorkKeys({ title: 'Verify defendant policy limits' })).toEqual(['defendant_policy_limits'])
    expect(resolveTaskWorkKeys({ title: 'Identify and log claims adjuster' })).toEqual(['claims_adjuster'])
    expect(resolveTaskWorkKeys({ title: 'Verify client contact information' })).toEqual([])
    expect(findCoveringTask([{ title: 'Send retainer to client' }], { title: 'Confirm scope of representation' })).toBeUndefined()
  })

  it('groups related milestones under one parent', () => {
    expect(objectiveGroupFor(resolveTaskWorkKeys({ title: 'Confirm scope of representation' }))?.key).toBe('retainer')
    expect(objectiveGroupFor(resolveTaskWorkKeys({ title: 'Open insurance claim(s)' }))?.key).toBe('defendant_insurance')
    expect(objectiveGroupFor(resolveTaskWorkKeys({ title: 'Request police / incident report' }))).toBeNull()
  })
})

describe('planDuplicateFolds', () => {
  it('folds a pending Rose task into the workflow task for the same objective', () => {
    const workflow = row({ id: 'w', title: "Confirm client's own applicable coverage (UM/UIM, MedPay, PIP)" })
    const rose = row({
      id: 'r',
      title: "Confirm the client's own coverage (UM/UIM, PIP/MedPay)",
      taskType: 'coach',
      reviewStatus: 'pending',
      createdByName: 'Rose',
      createdAt: new Date('2026-12-02T00:00:00Z'),
    })
    const folds = planDuplicateFolds([workflow, rose])
    expect(folds.map((f) => [f.dupe.id, f.keeper.id])).toEqual([['r', 'w']])
  })

  it('folds into a completed task when the objective is already done', () => {
    const done = row({ id: 'd', title: "Confirm client's own applicable coverage (UM/UIM, MedPay, PIP)", status: 'done' })
    const rose = row({ id: 'r', title: "Confirm the client's own coverage (UM/UIM, PIP/MedPay)", taskType: 'coach' })
    expect(planDuplicateFolds([done, rose])[0]?.keeper.id).toBe('d')
  })

  it('leaves approved Rose tasks and distinct objectives alone', () => {
    const workflow = row({ id: 'w', title: "Confirm client's own applicable coverage (UM/UIM, MedPay, PIP)" })
    const approved = row({ id: 'a', title: "Confirm the client's own coverage (UM/UIM, PIP/MedPay)", taskType: 'coach', reviewStatus: 'approved' })
    const limits = row({ id: 'l', title: 'Verify defendant policy limits', taskType: 'coach', reviewStatus: 'pending' })
    expect(planDuplicateFolds([workflow, approved, limits])).toEqual([])
  })

  it('folds a newer system template task into the older Day-1 task', () => {
    const day1 = row({ id: 'd', title: COVERAGE_DAY1, milestoneType: 'case_opening' })
    const template = row({ id: 't', title: COVERAGE_TEMPLATE, sourceTemplateStepId: 'wfitem:wi-9', createdAt: later })
    expect(planDuplicateFolds([day1, template]).map((f) => [f.dupe.id, f.keeper.id])).toEqual([['t', 'd']])
  })

  it('never folds a task a person created, one with activity, or across assignees or workflow steps', () => {
    const day1 = row({ id: 'd', title: COVERAGE_DAY1, assignedUserId: 'u1', sourceTemplateStepId: 'wfitem:a' })
    const manual = row({ id: 'm', title: COVERAGE_TEMPLATE, createdById: 'user-1', createdAt: later })
    expect(planDuplicateFolds([day1, manual])).toEqual([])
    const busy = row({ id: 'b', title: COVERAGE_TEMPLATE, createdAt: later })
    expect(planDuplicateFolds([day1, busy], new Set(['b']))).toEqual([])
    const otherPerson = row({ id: 'o', title: COVERAGE_TEMPLATE, assignedUserId: 'u2', createdAt: later })
    expect(planDuplicateFolds([day1, otherPerson])).toEqual([])
    const otherStep = row({ id: 's', title: COVERAGE_TEMPLATE, sourceTemplateStepId: 'wfitem:b', createdAt: later })
    expect(planDuplicateFolds([day1, otherStep])).toEqual([])
  })
})
