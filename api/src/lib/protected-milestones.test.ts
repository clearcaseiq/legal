import { beforeEach, describe, expect, it, vi } from 'vitest'

const hashes = vi.hoisted(() => ({ currentHashes: vi.fn() }))
vi.mock('./demand-audit/service', () => hashes)
vi.mock('./prisma', () => ({ prisma: {} }))

import {
  closesTask,
  decideProtectedCompletion,
  decideProtectedEdit,
  demandApprovalFromLetters,
  letterApprovalState,
  DEMAND_ATTESTATION_STATEMENT,
  type DemandAttestation,
  type DemandApproval,
  type DemandApprovalState,
} from './protected-milestones'
import { protectedWorkKey } from './task-identity'
import { validateMerge, type MergeableTask } from './task-merge'

const approval = (state: DemandApprovalState): DemandApproval => ({ state, letterId: 'dl-2', ref: 'demand:dl-2@v3' })

describe('protected milestone completion', () => {
  it('ignores ordinary tasks', () => {
    expect(decideProtectedCompletion({ workKey: null, isAttorney: false })).toEqual({ ok: true })
  })

  it('staff can never complete demand approval', () => {
    const d = decideProtectedCompletion({ workKey: 'demand_approve', isAttorney: false, demandApproval: approval('approved') })
    expect(d).toMatchObject({ ok: false, status: 403, code: 'PROTECTED_MILESTONE_ATTORNEY_ONLY' })
  })

  it('an attorney checkbox cannot stand in for the approval gate', () => {
    for (const state of ['unapproved', 'stale', 'none'] as const) {
      const d = decideProtectedCompletion({ workKey: 'demand_approve', isAttorney: true, demandApproval: approval(state) })
      expect(d).toMatchObject({ ok: false, status: 409, code: 'PROTECTED_MILESTONE_GATE' })
    }
  })

  it('an attorney may confirm a current gate approval, bound to that demand and version', () => {
    for (const state of ['approved', 'sent'] as const) {
      expect(decideProtectedCompletion({ workKey: 'demand_approve', isAttorney: true, demandApproval: approval(state) })).toEqual({
        ok: true,
        workKey: 'demand_approve',
        demandRef: 'demand:dl-2@v3',
      })
    }
  })

  it('a legacy approval (no fingerprints) is its own state and needs re-approval, not a checkbox', () => {
    const d = decideProtectedCompletion({
      workKey: 'demand_approve',
      isAttorney: true,
      demandApproval: approval('legacy'),
      attestation: { statementAccepted: true, reason: 'I approved this letter in 2025 already.', demandRef: 'demand:dl-2@v3' },
    })
    expect(d).toMatchObject({ ok: false, status: 409, code: 'PROTECTED_MILESTONE_LEGACY' })
  })

  it('an approval that cannot be checked fails closed', () => {
    const d = decideProtectedCompletion({ workKey: 'demand_approve', isAttorney: true, demandApproval: approval('unverifiable') })
    expect(d).toMatchObject({ ok: false, code: 'PROTECTED_MILESTONE_UNVERIFIABLE' })
  })

  it('an imported or ungated sent demand never satisfies the gate silently: it takes a written attestation', () => {
    for (const state of ['imported', 'sent_ungated'] as const) {
      expect(decideProtectedCompletion({ workKey: 'demand_approve', isAttorney: true, demandApproval: approval(state) })).toMatchObject({
        ok: false,
        code: 'PROTECTED_MILESTONE_ATTESTATION',
      })
      const attest = (over: Partial<DemandAttestation>) =>
        decideProtectedCompletion({
          workKey: 'demand_approve',
          isAttorney: true,
          demandApproval: approval(state),
          attestation: { statementAccepted: true, reason: 'Reviewed the letter sent 12/01 and approve it.', demandRef: 'demand:dl-2@v3', ...over },
        })
      expect(attest({ statementAccepted: false })).toMatchObject({ ok: false, code: 'PROTECTED_MILESTONE_ATTESTATION' })
      expect(attest({ reason: 'ok' })).toMatchObject({ ok: false, code: 'PROTECTED_MILESTONE_ATTESTATION' })
      expect(attest({ demandRef: 'demand:dl-2@v2' })).toMatchObject({ ok: false, code: 'PROTECTED_MILESTONE_ATTESTATION_STALE' })
      expect(attest({})).toEqual({ ok: true, workKey: 'demand_approve', demandRef: 'demand:dl-2@v3', attested: true })
    }
  })

  it('an attestation never completes a draft, a stale or a legacy approval', () => {
    for (const state of ['unapproved', 'stale', 'legacy', 'unverifiable', 'none'] as const) {
      const d = decideProtectedCompletion({
        workKey: 'demand_approve',
        isAttorney: true,
        demandApproval: approval(state),
        attestation: { statementAccepted: true, reason: 'Reviewed it carefully, approve it as sent.', demandRef: 'demand:dl-2@v3' },
      })
      expect(d.ok).toBe(false)
    }
  })

  it('the attestation statement says no quality audit was run', () => {
    expect(DEMAND_ATTESTATION_STATEMENT).toMatch(/did not run its Super Demand quality audit/)
  })

  it('the limitations deadline is attorney-only', () => {
    expect(decideProtectedCompletion({ workKey: 'sol', isAttorney: false })).toMatchObject({ status: 403 })
    expect(decideProtectedCompletion({ workKey: 'sol', isAttorney: true })).toMatchObject({ ok: true })
  })

  it('every closing status counts as completion, not just done', () => {
    for (const s of ['done', 'completed', 'skipped', 'cancelled', 'deleted']) expect(closesTask(s)).toBe(true)
    for (const s of ['open', 'in_progress', undefined, null, 42]) expect(closesTask(s)).toBe(false)
  })
})

describe('demand approval state, per letter', () => {
  const final = { id: 'dl-1', status: 'FINAL', approvedById: 'atty', approvedDraftHash: 'd1', approvedSourceHash: 's1', currentVersion: 2 }

  beforeEach(() => hashes.currentHashes.mockReset())

  it('is approved only while the draft and the case match what was approved', async () => {
    hashes.currentHashes.mockResolvedValue({ draftHash: 'd1', sourceHash: 's1' })
    expect(await letterApprovalState(final)).toBe('approved')
    hashes.currentHashes.mockResolvedValue({ draftHash: 'd2', sourceHash: 's1' })
    expect(await letterApprovalState(final)).toBe('stale')
    hashes.currentHashes.mockResolvedValue({ draftHash: 'd1', sourceHash: 's2' })
    expect(await letterApprovalState(final)).toBe('stale')
  })

  it('fails closed when the current fingerprints cannot be computed', async () => {
    hashes.currentHashes.mockImplementation(() => Promise.reject(new Error('db down')))
    expect(await letterApprovalState(final)).toBe('unverifiable')
    hashes.currentHashes.mockResolvedValue(null)
    expect(await letterApprovalState(final)).toBe('unverifiable')
    hashes.currentHashes.mockResolvedValue({ draftHash: 'd1', sourceHash: null })
    expect(await letterApprovalState(final)).toBe('unverifiable')
  })

  it('names approvals recorded before fingerprints as legacy, without trying to compare', async () => {
    expect(await letterApprovalState({ ...final, approvedDraftHash: null, approvedSourceHash: null })).toBe('legacy')
    expect(hashes.currentHashes).not.toHaveBeenCalled()
  })

  it('an imported sent letter is imported, not approved; an unsent import is just unapproved', async () => {
    expect(await letterApprovalState({ id: 'i', status: 'SENT', origin: 'imported', approvedById: null })).toBe('imported')
    expect(await letterApprovalState({ id: 'i', status: 'SENT', importedFilePath: 'uploads/x.docx' })).toBe('imported')
    expect(await letterApprovalState({ id: 'i', status: 'DRAFT', origin: 'imported' })).toBe('unapproved')
    expect(await letterApprovalState({ id: 's', status: 'SENT', origin: 'attorney', approvedById: null })).toBe('sent_ungated')
  })

  it('an older sent demand does not cover a newer unapproved draft', async () => {
    const letters = [
      { id: 'dl-1', status: 'SENT', approvedById: 'atty', approvedDraftHash: 'd1', currentVersion: 1, createdAt: '2026-10-01' },
      { id: 'dl-2', status: 'DRAFT', approvedById: null, currentVersion: 3, createdAt: '2026-12-01' },
    ]
    expect(await demandApprovalFromLetters(letters)).toEqual({ state: 'unapproved', letterId: 'dl-2', ref: 'demand:dl-2@v3' })
    // Once the newer one is finalized through the gate, approval is bound to it.
    hashes.currentHashes.mockResolvedValue({ draftHash: 'd2', sourceHash: 's2' })
    letters[1] = { ...letters[1]!, status: 'FINAL', approvedById: 'atty', approvedDraftHash: 'd2', approvedSourceHash: 's2' } as any
    expect(await demandApprovalFromLetters(letters)).toEqual({ state: 'approved', letterId: 'dl-2', ref: 'demand:dl-2@v3' })
  })

  it('a newer imported sent letter after an approved one is judged on its own', async () => {
    hashes.currentHashes.mockResolvedValue({ draftHash: 'd1', sourceHash: 's1' })
    const letters = [
      { ...final, createdAt: '2026-10-01' },
      { id: 'imp', status: 'SENT', origin: 'imported', approvedById: null, createdAt: '2026-12-01' },
    ]
    expect((await demandApprovalFromLetters(letters)).state).toBe('imported')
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
