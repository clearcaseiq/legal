/**
 * Protected milestones: demand approval and the statute of limitations.
 *
 * Demand approval is recorded by an attorney finalizing the letter through the
 * Super Demand gate (quality audit + signed checklist), which completes the task
 * on its own. A checkbox — on the Tasks tab, on a Workflow step, by skipping,
 * cancelling, deleting or merging the task — must not stand in for that, and
 * staff can never do it. The limitations deadline is the attorney's call; its
 * date changes only through the SOL history (sol-lifecycle.ts).
 *
 * A task counts as protected if ANY of the fields that identify it says so, so
 * renaming it, re-typing it or editing its notes cannot take it out of scope.
 */
import { prisma } from './prisma'
import { protectedWorkKey, type ProtectedIdentitySource } from './task-identity'

export const CLOSED_TASK_STATUSES = new Set(['done', 'completed', 'skipped', 'cancelled', 'deleted'])

export function closesTask(status: unknown): boolean {
  return typeof status === 'string' && CLOSED_TASK_STATUSES.has(status)
}

export type ProtectedCode =
  | 'PROTECTED_MILESTONE_ATTORNEY_ONLY'
  | 'PROTECTED_MILESTONE_GATE'
  | 'PROTECTED_MILESTONE_IDENTITY'
  | 'PROTECTED_MILESTONE_SOL_DATE'

export type ProtectedDecision =
  | { ok: true; workKey?: string | null }
  | { ok: false; status: 403 | 409; code: ProtectedCode; error: string }

/**
 * `demandApprovalCurrent`: a SENT letter exists, or a FINAL one whose approval
 * still matches the case (see approvalIsCurrent). Imported letters marked sent
 * carry no gate record; an attorney may then confirm approval.
 */
export function decideProtectedCompletion(args: {
  workKey: string | null
  isAttorney: boolean
  demandApprovalCurrent: boolean
}): ProtectedDecision {
  if (!args.workKey) return { ok: true }
  if (!args.isAttorney) {
    return {
      ok: false,
      status: 403,
      code: 'PROTECTED_MILESTONE_ATTORNEY_ONLY',
      error:
        args.workKey === 'sol'
          ? 'Only an attorney can complete the statute of limitations deadline.'
          : 'Only an attorney can approve a demand.',
    }
  }
  if (args.workKey === 'demand_approve' && !args.demandApprovalCurrent) {
    return {
      ok: false,
      status: 409,
      code: 'PROTECTED_MILESTONE_GATE',
      error:
        'Approve the demand from the demand letter: once the quality audit passes and the approval gate is signed, finalizing it completes this step. If the case changed after approval, rerun the audit and approve again.',
    }
  }
  return { ok: true, workKey: args.workKey }
}

/**
 * Editing a protected task. Nobody but an attorney may change the fields that
 * make it a milestone; nobody may move the SOL date here, because a correction
 * needs a reason and a place in the SOL history.
 */
export function decideProtectedEdit(args: {
  before: ProtectedIdentitySource
  after: ProtectedIdentitySource
  isAttorney: boolean
  dueDateChanged: boolean
}): ProtectedDecision {
  const beforeKey = protectedWorkKey(args.before)
  if (!beforeKey) return { ok: true }
  if (beforeKey === 'sol' && args.dueDateChanged) {
    return {
      ok: false,
      status: 409,
      code: 'PROTECTED_MILESTONE_SOL_DATE',
      error: 'Correct the limitations date from the SOL panel, with a reason, so the change is recorded in the SOL history.',
    }
  }
  if (!args.isAttorney && protectedWorkKey(args.after) !== beforeKey) {
    return {
      ok: false,
      status: 403,
      code: 'PROTECTED_MILESTONE_IDENTITY',
      error: 'Only an attorney can rename or re-type a protected milestone.',
    }
  }
  return { ok: true, workKey: beforeKey }
}

/**
 * A finalized letter's approval covers the draft and the case data it was
 * approved against. Evidence, facts, the ledger or the amount changing after
 * that leaves the letter FINAL but the approval stale (send is blocked with
 * `approval_stale`). Letters approved before hashes were recorded are taken as
 * current: there is nothing to compare.
 */
export async function approvalIsCurrent(letter: {
  id: string
  approvedDraftHash?: string | null
  approvedSourceHash?: string | null
}): Promise<boolean> {
  if (!letter.approvedDraftHash) return true
  const { currentHashes } = await import('./demand-audit/service')
  const now = await currentHashes(letter.id).catch(() => null)
  if (!now) return true
  if (now.draftHash !== letter.approvedDraftHash) return false
  return !letter.approvedSourceHash || now.sourceHash === letter.approvedSourceHash
}

export async function demandApprovalIsCurrent(assessmentId: string): Promise<boolean> {
  const letters = await prisma.demandLetter
    .findMany({
      where: { assessmentId, status: { in: ['FINAL', 'SENT'] } },
      select: { id: true, status: true, approvedDraftHash: true, approvedSourceHash: true },
    })
    .catch(() => [] as Array<{ id: string; status: string; approvedDraftHash: string | null; approvedSourceHash: string | null }>)
  if (letters.some((l) => l.status === 'SENT')) return true
  for (const letter of letters) if (await approvalIsCurrent(letter)) return true
  return false
}

export async function checkProtectedCompletion(
  assessmentId: string,
  source: ProtectedIdentitySource,
  isAttorney: boolean,
): Promise<ProtectedDecision> {
  const workKey = protectedWorkKey(source)
  if (!workKey) return { ok: true }
  const demandApprovalCurrent = workKey === 'demand_approve' && isAttorney ? await demandApprovalIsCurrent(assessmentId) : false
  return decideProtectedCompletion({ workKey, isAttorney, demandApprovalCurrent })
}

/** Workflow step ids whose linked tasks would make a `wfitem:` link protected. */
export async function workflowItemIsProtected(assessmentId: string, itemId: string): Promise<string | null> {
  const item = await (prisma as any).caseWorkflowItem
    .findUnique({ where: { id: itemId }, select: { title: true, caseWorkflow: { select: { assessmentId: true } } } })
    .catch(() => null)
  if (!item || item.caseWorkflow?.assessmentId !== assessmentId) return null
  return protectedWorkKey({ title: item.title })
}
