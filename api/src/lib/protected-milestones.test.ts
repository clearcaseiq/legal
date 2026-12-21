import { describe, expect, it } from 'vitest'
import { closesTask, decideProtectedCompletion, decideProtectedEdit } from './protected-milestones'
import { protectedWorkKey } from './task-identity'
import { validateMerge, type MergeableTask } from './task-merge'

describe('protected milestone completion', () => {
  it('ignores ordinary tasks', () => {
    expect(decideProtectedCompletion({ workKey: null, isAttorney: false, demandApprovalCurrent: false })).toEqual({ ok: true })
  })

  it('staff can never complete demand approval', () => {
    const d = decideProtectedCompletion({ workKey: 'demand_approve', isAttorney: false, demandApprovalCurrent: true })
    expect(d).toMatchObject({ ok: false, status: 403, code: 'PROTECTED_MILESTONE_ATTORNEY_ONLY' })
  })

  it('an attorney checkbox cannot stand in for the approval gate', () => {
    const d = decideProtectedCompletion({ workKey: 'demand_approve', isAttorney: true, demandApprovalCurrent: false })
    expect(d).toMatchObject({ ok: false, status: 409, code: 'PROTECTED_MILESTONE_GATE' })
  })

  it('an attorney may confirm approval while the gate approval is current', () => {
    expect(decideProtectedCompletion({ workKey: 'demand_approve', isAttorney: true, demandApprovalCurrent: true })).toMatchObject({ ok: true })
  })

  it('the limitations deadline is attorney-only', () => {
    expect(decideProtectedCompletion({ workKey: 'sol', isAttorney: false, demandApprovalCurrent: false })).toMatchObject({ status: 403 })
    expect(decideProtectedCompletion({ workKey: 'sol', isAttorney: true, demandApprovalCurrent: false })).toMatchObject({ ok: true })
  })

  it('every closing status counts as completion, not just done', () => {
    for (const s of ['done', 'completed', 'skipped', 'cancelled', 'deleted']) expect(closesTask(s)).toBe(true)
    for (const s of ['open', 'in_progress', undefined, null, 42]) expect(closesTask(s)).toBe(false)
  })
})

describe('recognizing a protected milestone by any identifying field', () => {
  it.each([
    [{ title: 'Attorney review & approve demand' }, 'demand_approve'],
    [{ title: 'Calendar deadline', deadlineType: 'sol' }, 'sol'],
    [{ title: 'Follow up', taskType: 'statute' }, 'sol'],
    [{ title: 'Statute of limitations deadline' }, 'sol'],
  ])('%o is %s', (source, key) => {
    expect(protectedWorkKey(source as any)).toBe(key)
  })

  it('routine administrative work is not protected', () => {
    for (const title of ['Request police / incident report', 'Collect medical bills', 'Review medical records', 'Draft demand letter', 'Send HIPAA authorization']) {
      expect(protectedWorkKey({ title })).toBeNull()
    }
  })
})

describe('editing protected milestones', () => {
  const sol = { title: 'Statute of limitations deadline', deadlineType: 'sol', taskType: 'statute' }
  const approval = { title: 'Attorney review & approve demand', taskType: 'general' }

  it('staff cannot rename or re-type a milestone into ordinary work', () => {
    expect(decideProtectedEdit({ before: approval, after: { ...approval, title: 'Review demand' }, isAttorney: false, dueDateChanged: false }))
      .toMatchObject({ ok: false, status: 403, code: 'PROTECTED_MILESTONE_IDENTITY' })
    expect(decideProtectedEdit({ before: sol, after: { title: 'Misc', deadlineType: null, taskType: 'general' }, isAttorney: false, dueDateChanged: false }))
      .toMatchObject({ ok: false, code: 'PROTECTED_MILESTONE_IDENTITY' })
  })

  it('staff may still edit the rest (notes, assignee) of a milestone', () => {
    expect(decideProtectedEdit({ before: approval, after: approval, isAttorney: false, dueDateChanged: false })).toMatchObject({ ok: true })
  })

  it('nobody moves the SOL date through a generic edit: it goes through the SOL history', () => {
    for (const isAttorney of [false, true]) {
      expect(decideProtectedEdit({ before: sol, after: sol, isAttorney, dueDateChanged: true })).toMatchObject({
        ok: false,
        status: 409,
        code: 'PROTECTED_MILESTONE_SOL_DATE',
      })
    }
  })

  it('an attorney may rename a milestone', () => {
    expect(decideProtectedEdit({ before: approval, after: { ...approval, title: 'Review demand' }, isAttorney: true, dueDateChanged: false })).toMatchObject({ ok: true })
  })

  it('ordinary tasks are untouched by these rules', () => {
    const t = { title: 'Collect medical bills' }
    expect(decideProtectedEdit({ before: t, after: { title: 'Anything' }, isAttorney: false, dueDateChanged: true })).toEqual({ ok: true })
  })
})

describe('merging protected milestones', () => {
  const task = (over: Partial<MergeableTask>): MergeableTask => ({
    id: 'x',
    assessmentId: 'a',
    title: 'Task',
    taskType: 'general',
    status: 'open',
    priority: 'medium',
    dueDate: null,
    notes: null,
    estimateMinutes: null,
    subtasks: [],
    ...over,
  })

  it('refuses to absorb an approval into other work', () => {
    const refusal = validateMerge(task({ id: 's', title: 'Draft demand letter' }), [
      task({ id: 'p', title: 'Attorney review & approve demand' }),
    ])
    expect(refusal?.code).toBe('protected_milestone')
  })

  it('allows folding a duplicate approval into the approval', () => {
    expect(
      validateMerge(task({ id: 's', title: 'Attorney review & approve demand' }), [task({ id: 'p', title: 'Approve demand' })]),
    ).toBeNull()
  })
})
