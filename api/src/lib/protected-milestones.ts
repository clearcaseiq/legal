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
  | 'PROTECTED_MILESTONE_LEGACY'
  | 'PROTECTED_MILESTONE_UNVERIFIABLE'
  | 'PROTECTED_MILESTONE_ATTESTATION'
  | 'PROTECTED_MILESTONE_ATTESTATION_STALE'
  | 'PROTECTED_MILESTONE_IDENTITY'
  | 'PROTECTED_MILESTONE_SOL_DATE'

export type ProtectedDecision =
  | {
      ok: true
      workKey?: string | null
      /** The demand an approval completion is for: `demand:<letterId>@v<version>`. */
      demandRef?: string | null
      /** Completed on an attorney's written attestation rather than the gate. */
      attested?: boolean
    }
  | { ok: false; status: 403 | 409; code: ProtectedCode; error: string }

/**
 * Where the approval of the case's demand stands, judged on the newest letter:
 * an older letter's approval (even one already sent) does not cover a newer
 * draft.
 *
 *   approved      approved through the gate, and the approval still matches
 *   sent          approved through the gate and sent; history, not re-checked
 *   stale         approved, but the draft or the case changed since
 *   unverifiable  approved, but the current fingerprints could not be computed
 *   legacy        approved before fingerprints were recorded: needs re-approval
 *   imported      written and sent outside ClearCaseIQ; never went through the gate
 *   sent_ungated  sent without a gate approval (before the gate existed)
 *   unapproved    a letter nobody has approved
 *   none          no letter at all
 */
export type DemandApprovalState =
  | 'approved'
  | 'sent'
  | 'stale'
  | 'unverifiable'
  | 'legacy'
  | 'imported'
  | 'sent_ungated'
  | 'unapproved'
  | 'none'

export type DemandApproval = { state: DemandApprovalState; letterId: string | null; ref: string | null }

/** States where the approval milestone is met. */
export const DEMAND_APPROVED_STATES = new Set<DemandApprovalState>(['approved', 'sent'])
/** States an attorney may close by written attestation: the letter is out, but no gate record exists. */
export const DEMAND_ATTESTABLE_STATES = new Set<DemandApprovalState>(['imported', 'sent_ungated'])

const GATE_ERROR: Partial<Record<DemandApprovalState, { code: ProtectedCode; error: string }>> = {
  legacy: {
    code: 'PROTECTED_MILESTONE_LEGACY',
    error:
      'This demand was approved before approvals were fingerprinted, so there is no record of what was approved. Rerun the quality audit and re-approve it through the approval gate.',
  },
  unverifiable: {
    code: 'PROTECTED_MILESTONE_UNVERIFIABLE',
    error: 'The approval could not be checked against the current letter and case data. Rerun the quality audit and approve again.',
  },
  imported: {
    code: 'PROTECTED_MILESTONE_ATTESTATION',
    error:
      'This demand was imported, so it never went through the approval gate. Confirm in writing that you reviewed and approved it to complete this step.',
  },
  sent_ungated: {
    code: 'PROTECTED_MILESTONE_ATTESTATION',
    error: 'This demand was sent without a recorded gate approval. Confirm in writing that you reviewed and approved it to complete this step.',
  },
}

/**
 * What an attorney affirms to close the approval for a letter that never went
 * through the gate. It says plainly that no quality audit was run.
 */
export const DEMAND_ATTESTATION_STATEMENT =
  'I personally reviewed this demand as it was sent and approve it as the firm’s demand. ' +
  'ClearCaseIQ did not run its Super Demand quality audit on this letter, and this attestation does not represent that it did.'

export const ATTESTATION_REASON_MIN = 20

export type DemandAttestation = {
  /** The attorney accepted DEMAND_ATTESTATION_STATEMENT. */
  statementAccepted: boolean
  /** Why this letter is approved without the gate, e.g. where and when it was reviewed. */
  reason: string
  /** The letter and version the attorney reviewed; must match the current demand. */
  demandRef: string
}

export function parseDemandAttestation(body: unknown): DemandAttestation | null {
  if (!body || typeof body !== 'object') return null
  const b = body as Record<string, unknown>
  return {
    statementAccepted: b.statementAccepted === true,
    reason: typeof b.reason === 'string' ? b.reason.trim() : '',
    demandRef: typeof b.demandRef === 'string' ? b.demandRef.trim() : '',
  }
}

function attestationProblem(attestation: DemandAttestation | null | undefined, ref: string | null): { code: ProtectedCode; error: string } | null {
  if (!attestation) return null
  if (!attestation.statementAccepted) {
    return { code: 'PROTECTED_MILESTONE_ATTESTATION', error: 'Confirm the attestation statement to approve this demand outside the gate.' }
  }
  if (attestation.reason.length < ATTESTATION_REASON_MIN) {
    return { code: 'PROTECTED_MILESTONE_ATTESTATION', error: `Give the reason this demand is approved outside the gate (at least ${ATTESTATION_REASON_MIN} characters).` }
  }
  if (!ref || attestation.demandRef !== ref) {
    return {
      code: 'PROTECTED_MILESTONE_ATTESTATION_STALE',
      error: `The demand changed since you opened the attestation (now ${ref ?? 'none'}). Review the current version and attest again.`,
    }
  }
  return null
}

export function decideProtectedCompletion(args: {
  workKey: string | null
  isAttorney: boolean
  demandApproval?: DemandApproval | null
  /** An attorney's attestation that they reviewed and approved an imported or ungated letter. */
  attestation?: DemandAttestation | null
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
  if (args.workKey !== 'demand_approve') return { ok: true, workKey: args.workKey }
  const approval = args.demandApproval ?? { state: 'none' as const, letterId: null, ref: null }
  if (DEMAND_APPROVED_STATES.has(approval.state)) return { ok: true, workKey: args.workKey, demandRef: approval.ref }
  if (DEMAND_ATTESTABLE_STATES.has(approval.state) && args.attestation) {
    const problem = attestationProblem(args.attestation, approval.ref)
    if (problem) return { ok: false, status: 409, ...problem }
    return { ok: true, workKey: args.workKey, demandRef: approval.ref, attested: true }
  }
  const specific = GATE_ERROR[approval.state]
  return {
    ok: false,
    status: 409,
    code: specific?.code ?? 'PROTECTED_MILESTONE_GATE',
    error:
      specific?.error ??
      'Approve the demand from the demand letter: once the quality audit passes and the approval gate is signed, finalizing it completes this step. If the case changed after approval, rerun the audit and approve again.',
  }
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

export type ApprovalLetter = {
  id: string
  status: string
  approvedById?: string | null
  approvedDraftHash?: string | null
  approvedSourceHash?: string | null
  importedFilePath?: string | null
  origin?: string | null
  currentVersion?: number | null
  createdAt?: Date | string | null
}

export const DEMAND_APPROVAL_LETTER_SELECT = {
  id: true,
  status: true,
  approvedById: true,
  approvedDraftHash: true,
  approvedSourceHash: true,
  importedFilePath: true,
  origin: true,
  currentVersion: true,
  createdAt: true,
  sentAt: true,
} as const

export function demandRef(letter: Pick<ApprovalLetter, 'id' | 'currentVersion'>): string {
  return `demand:${letter.id}@v${letter.currentVersion ?? 1}`
}

/**
 * One letter's approval. A FINAL letter's approval covers the draft and the
 * case data it was approved against; evidence, facts, the ledger or the amount
 * changing afterwards leaves it FINAL but stale (send is blocked independently
 * with `approval_stale`). Anything that cannot be checked fails closed.
 */
export async function letterApprovalState(letter: ApprovalLetter): Promise<DemandApprovalState> {
  const status = String(letter.status).toUpperCase()
  if (!letter.approvedById) {
    // An unsent imported draft can still go through the gate like any other letter.
    if (status !== 'SENT') return 'unapproved'
    return letter.origin === 'imported' || letter.importedFilePath ? 'imported' : 'sent_ungated'
  }
  if (status === 'SENT') return 'sent'
  if (status !== 'FINAL') return 'unapproved'
  if (!letter.approvedDraftHash) return 'legacy'
  const { currentHashes } = await import('./demand-audit/service')
  const now = await currentHashes(letter.id).catch(() => null)
  if (!now?.draftHash) return 'unverifiable'
  if (now.draftHash !== letter.approvedDraftHash) return 'stale'
  if (letter.approvedSourceHash) {
    if (!now.sourceHash) return 'unverifiable'
    if (now.sourceHash !== letter.approvedSourceHash) return 'stale'
  }
  return 'approved'
}

export async function approvalIsCurrent(letter: ApprovalLetter): Promise<boolean> {
  return DEMAND_APPROVED_STATES.has(await letterApprovalState(letter))
}

/** The letter in play: the newest one. */
export function relevantDemand<T extends ApprovalLetter>(letters: T[]): T | null {
  const time = (l: T) => (l.createdAt ? new Date(l.createdAt).getTime() : 0)
  return [...letters].sort((a, b) => time(b) - time(a))[0] ?? null
}

export async function demandApprovalFromLetters(letters: ApprovalLetter[]): Promise<DemandApproval> {
  const letter = relevantDemand(letters)
  if (!letter) return { state: 'none', letterId: null, ref: null }
  return { state: await letterApprovalState(letter), letterId: letter.id, ref: demandRef(letter) }
}

export async function demandApprovalFor(assessmentId: string): Promise<DemandApproval> {
  const letters = await prisma.demandLetter.findMany({ where: { assessmentId }, select: DEMAND_APPROVAL_LETTER_SELECT })
  return demandApprovalFromLetters(letters as ApprovalLetter[])
}

/** What the attorney sees about the demand approval step, in plain terms. */
const APPROVAL_EXPLANATION: Record<DemandApprovalState, string> = {
  approved: 'Approved through the Super Demand approval gate for this version.',
  sent: 'Approved through the approval gate and sent.',
  stale: 'Approved, but the letter or the case data changed afterwards. Rerun the quality audit and approve this version.',
  unverifiable: 'The approval could not be checked against the current letter. Rerun the quality audit and approve again.',
  legacy:
    'This demand was approved before ClearCaseIQ recorded exactly what an approval covered, so the approval cannot be checked against the letter. ' +
    'The original approval, its date and the approved amount are kept unchanged. Nothing has been regenerated or sent. ' +
    'Rerun the quality audit on this letter and re-approve it through the approval gate before it is sent.',
  imported:
    'This demand was written outside ClearCaseIQ and imported after it was sent, so it never went through the approval gate or the quality audit. ' +
    'An attorney can record that they reviewed and approved it.',
  sent_ungated:
    'This demand was sent before the approval gate existed, so no gate approval or quality audit is on record. ' +
    'An attorney can record that they reviewed and approved it.',
  unapproved: 'No attorney has approved the current demand. Approve it from the demand letter once the quality audit passes.',
  none: 'There is no demand letter on this case yet.',
}

export type DemandApprovalView = DemandApproval & {
  version: number | null
  status: string | null
  origin: string | null
  sentAt: string | null
  finalizedAt: string | null
  finalizedByName: string | null
  approvedDemandAmount: number | null
  explanation: string
  attestable: boolean
  reReviewRequired: boolean
  attestationStatement: string | null
  attestationReasonMin: number
}

/** The approval step's state with the facts an attorney needs to act on it. Read-only. */
export async function demandApprovalView(assessmentId: string): Promise<DemandApprovalView> {
  const letters = (await prisma.demandLetter.findMany({
    where: { assessmentId },
    select: { ...DEMAND_APPROVAL_LETTER_SELECT, finalizedAt: true, finalizedByName: true, approvedDemandAmount: true },
  })) as Array<ApprovalLetter & { finalizedAt?: Date | null; finalizedByName?: string | null; approvedDemandAmount?: number | null; sentAt?: Date | null }>
  const letter = relevantDemand(letters)
  const state = letter ? await letterApprovalState(letter).catch(() => 'unverifiable' as const) : 'none'
  const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null)
  const attestable = DEMAND_ATTESTABLE_STATES.has(state)
  return {
    state,
    letterId: letter?.id ?? null,
    ref: letter ? demandRef(letter) : null,
    version: letter?.currentVersion ?? null,
    status: letter?.status ?? null,
    origin: letter?.origin ?? null,
    sentAt: iso(letter?.sentAt),
    finalizedAt: iso(letter?.finalizedAt),
    finalizedByName: letter?.finalizedByName ?? null,
    approvedDemandAmount: letter?.approvedDemandAmount ?? null,
    explanation: APPROVAL_EXPLANATION[state],
    attestable,
    reReviewRequired: ['legacy', 'stale', 'unverifiable'].includes(state),
    attestationStatement: attestable ? DEMAND_ATTESTATION_STATEMENT : null,
    attestationReasonMin: ATTESTATION_REASON_MIN,
  }
}

export async function checkProtectedCompletion(
  assessmentId: string,
  source: ProtectedIdentitySource,
  isAttorney: boolean,
  opts: { attestation?: DemandAttestation | null } = {},
): Promise<ProtectedDecision> {
  const workKey = protectedWorkKey(source)
  if (!workKey) return { ok: true }
  const demandApproval =
    workKey === 'demand_approve' && isAttorney
      ? await demandApprovalFor(assessmentId).catch(() => ({ state: 'unverifiable' as const, letterId: null, ref: null }))
      : null
  return decideProtectedCompletion({ workKey, isAttorney, demandApproval, attestation: opts.attestation })
}

/** Workflow step ids whose linked tasks would make a `wfitem:` link protected. */
export async function workflowItemIsProtected(assessmentId: string, itemId: string): Promise<string | null> {
  const item = await (prisma as any).caseWorkflowItem
    .findUnique({ where: { id: itemId }, select: { title: true, caseWorkflow: { select: { assessmentId: true } } } })
    .catch(() => null)
  if (!item || item.caseWorkflow?.assessmentId !== assessmentId) return null
  return protectedWorkKey({ title: item.title })
}
