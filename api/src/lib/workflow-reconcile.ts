/**
 * Keep the Workflow tab honest without attorneys working on it.
 *
 * Two reconcile paths:
 *  1. Tasks → Workflow: a step may map to many Tasks-tab rows (workflow
 *     materialization, Case Coach, Day-1 opening). When every related task is
 *     done, the Workflow step is done; if any related task reopens, it reopens.
 *  2. Case data → Workflow: evidence / envelopes / claim # prove the step even
 *     when no open task remains (same spirit as Missing Information cross-off).
 *
 * AI milestones stay signal-derived in serializeCaseWorkflow.
 */
import { prisma } from './prisma'
import { logger } from './logger'
import {
  parseWorkflowItemIdFromTaskKey,
  workflowItemTaskKey,
} from './workflow-step-tasks'
import { assessmentHasHipaaOnFile } from './case-opening'
import { normalizeTaskTitle, protectedWorkKey, resolveTaskWorkKey } from './task-identity'
import { isManualIntakeCase } from './attorney-case-origin'
import { isStepExcludedForManualIntake } from './case-workflow'
import { PROOF_FILE_SELECT, proofTierForTitle, provenCategories, type ProofTier } from './evidence-proof'
import {
  DEMAND_APPROVAL_LETTER_SELECT,
  DEMAND_APPROVED_STATES,
  demandApprovalFromLetters,
  type ApprovalLetter,
  type DemandApproval,
  type DemandApprovalState,
} from './protected-milestones'

type ReconcileCtx = {
  assessmentId: string
  /** Evidence categories proven at each tier (see evidence-proof.ts). */
  proven: Record<ProofTier, Set<string>>
  signedRetainer: boolean
  sentRetainer: boolean
  claimOpened: boolean
  medicalSpecialsOnFile: boolean
  conflictCleared: boolean
  welcomeSent: boolean
  hasHipaa: boolean
  demandDrafted: boolean
  demandApproved: boolean
  demandSent: boolean
  /** The newest letter needs (re-)approval: stale, unverifiable, legacy or never approved. */
  demandApprovalStale: boolean
  demandApprovalState: DemandApprovalState
  /** `demand:<letterId>@v<version>` of the newest letter. */
  demandRef: string | null
}

/**
 * States that reopen a completed approval step: the newest letter is not
 * covered by any approval. `unverifiable` never satisfies approval but does not
 * reopen either, since a failed hash computation is not evidence of a change.
 */
const REAPPROVAL_STATES = new Set<DemandApprovalState>(['stale', 'legacy', 'unapproved'])

function hasCat(set: Set<string>, needles: string[]): boolean {
  for (const n of needles) {
    const low = n.toLowerCase()
    for (const v of set) if (v.includes(low)) return true
  }
  return false
}

const PHOTO_CATS = ['photos', 'photo', 'image', 'injury_photos']
const RECORD_CATS = ['medical_records', 'medical']
const BILL_CATS = ['bills', 'medical_bills']
const POLICE_CATS = ['police_report', 'police', 'incident_report']

/** Evidence on file at the tier the step's own wording asks for. */
function proves(ctx: ReconcileCtx, title: string, needles: string[]): boolean {
  return hasCat(ctx.proven[proofTierForTitle(title)], needles)
}

/**
 * Demand progress from the letters themselves. A generated draft (Rose's or a
 * person's) is drafting. Approval is only an attorney finalizing the newest
 * letter through the Super Demand gate (see letterApprovalState): an older
 * letter's approval, an imported letter or a sent-but-ungated one is not.
 */
export function demandProgress(
  letters: Array<{ status: string; sentAt?: Date | string | null }>,
  demandEvents = 0,
  approval: DemandApproval = { state: letters.length ? 'unapproved' : 'none', letterId: null, ref: null },
): Pick<ReconcileCtx, 'demandDrafted' | 'demandApproved' | 'demandSent' | 'demandApprovalStale' | 'demandApprovalState' | 'demandRef'> {
  return {
    demandDrafted: letters.length > 0,
    demandApproved: DEMAND_APPROVED_STATES.has(approval.state),
    demandSent: letters.some((l) => Boolean(l.sentAt)) || demandEvents > 0,
    demandApprovalStale: REAPPROVAL_STATES.has(approval.state),
    demandApprovalState: approval.state,
    demandRef: approval.ref,
  }
}


async function loadReconcileCtx(assessmentId: string): Promise<ReconcileCtx | null> {
  const assessment = await prisma.assessment
    .findUnique({
      where: { id: assessmentId },
      select: {
        id: true,
        facts: true,
        leadSubmission: { select: { id: true } },
        // Received files prove collection steps; reviewed files prove review steps.
        // Intake answers ("I have the police report") prove neither.
        evidenceFiles: { select: PROOF_FILE_SELECT },
        insuranceDetails: {
          where: { archivedAt: null },
          select: { claimNumber: true, claimStatus: true },
        },
      },
    })
    .catch(() => null)
  if (!assessment) return null

  let facts: Record<string, any> = {}
  try {
    facts = assessment.facts ? JSON.parse(assessment.facts) : {}
  } catch {
    facts = {}
  }

  const proven = provenCategories((assessment.evidenceFiles || []) as any)

  const leadId = assessment.leadSubmission?.id || null
  const envelopes = leadId
    ? await prisma.documentEnvelope
        .findMany({
          where: { leadId },
          select: { documentType: true, status: true, title: true },
        })
        .catch(() => [] as Array<{ documentType: string | null; status: string; title: string | null }>)
    : []

  const retainerEnvelopes = envelopes.filter((e) => {
    const t = `${e.documentType || ''} ${e.title || ''}`.toLowerCase()
    return t.includes('retainer') || t.includes('representation') || t.includes('fee agreement')
  })
  const signedRetainer = retainerEnvelopes.some((e) => String(e.status).toLowerCase() === 'signed')
  const sentRetainer = retainerEnvelopes.some((e) =>
    ['sent', 'delivered', 'viewed', 'signed'].includes(String(e.status).toLowerCase()),
  )
  const welcomeSent = envelopes.some((e) => {
    const t = `${e.documentType || ''} ${e.title || ''}`.toLowerCase()
    return /welcome|engagement/.test(t) && ['sent', 'delivered', 'viewed', 'signed'].includes(String(e.status).toLowerCase())
  })

  const claimNumberOnFacts = Boolean(
    String(facts?.insurance?.claim_number || facts?.insurance?.claimNumber || '').trim(),
  )
  const claimOpened =
    claimNumberOnFacts ||
    (assessment.insuranceDetails || []).some(
      (d) =>
        (typeof d.claimNumber === 'string' && d.claimNumber.trim()) ||
        (d.claimStatus && d.claimStatus !== 'not_opened'),
    )

  const medicalSpecialsOnFile =
    Number(facts?.damages?.med_charges || facts?.damages?.medical_bills || 0) > 0 ||
    Number(facts?.medicalTimeline?.billedTotal || 0) > 0

  // Conflict is "cleared" once a check exists and is resolved / low / none.
  let conflictCleared = false
  if (leadId) {
    const check = await prisma.conflictCheck
      .findFirst({
        where: { leadId },
        orderBy: { createdAt: 'desc' },
        select: { riskLevel: true, conflictType: true, isResolved: true, acknowledgedAt: true },
      })
      .catch(() => null)
    if (check) {
      const risk = String(check.riskLevel || 'low').toLowerCase()
      const type = String(check.conflictType || 'none').toLowerCase()
      conflictCleared =
        Boolean(check.isResolved) ||
        Boolean(check.acknowledgedAt) ||
        type === 'none' ||
        risk === 'low'
    }
  }

  const [hasHipaa, letters, demandEvents] = await Promise.all([
    assessmentHasHipaaOnFile(assessmentId).catch(() => false),
    // A failed read must not look like "no letters": that would leave a stale approval standing.
    prisma.demandLetter
      .findMany({ where: { assessmentId }, select: DEMAND_APPROVAL_LETTER_SELECT })
      .then((rows) => rows as Array<ApprovalLetter & { sentAt: Date | null }>)
      .catch(() => null),
    prisma.negotiationEvent.count({ where: { assessmentId, eventType: 'demand' } }).catch(() => 0),
  ])
  const approval: DemandApproval = letters
    ? await demandApprovalFromLetters(letters).catch(() => ({ state: 'unverifiable' as const, letterId: null, ref: null }))
    : { state: 'unverifiable', letterId: null, ref: null }

  return {
    ...demandProgress(letters ?? [], demandEvents, approval),
    assessmentId,
    proven,
    signedRetainer,
    sentRetainer,
    claimOpened,
    medicalSpecialsOnFile,
    conflictCleared,
    welcomeSent,
    hasHipaa,
  }
}

type Rule = {
  id: string
  match: (title: string) => boolean
  satisfied: (ctx: ReconcileCtx, title: string) => boolean
  reason: string
}

/** @internal exported for unit tests */
export const WORKFLOW_RECONCILE_RULES: Rule[] = [
  {
    id: 'conflict_check',
    match: (t) => /conflict check/i.test(t) || /open matter.*conflict/i.test(t),
    satisfied: (ctx) => ctx.conflictCleared,
    reason: 'Conflict screen already on file.',
  },
  {
    id: 'send_retainer',
    match: (t) => /^send retainer to client$/i.test(t) || /send retainer for signature/i.test(t),
    satisfied: (ctx) => ctx.sentRetainer || ctx.signedRetainer,
    reason: 'Retainer envelope already sent / signed.',
  },
  {
    id: 'confirm_retainer',
    match: (t) => /confirm signed (retainer|representation)/i.test(t),
    satisfied: (ctx) => ctx.signedRetainer,
    reason: 'Signed retainer already on file.',
  },
  {
    id: 'welcome_packet',
    match: (t) => /welcome packet/i.test(t) || /welcome letter/i.test(t),
    satisfied: (ctx) => ctx.welcomeSent,
    reason: 'Welcome / engagement packet already sent.',
  },
  {
    id: 'police_report',
    match: (t) => /police\s*\/\s*incident report/i.test(t) || /police.?incident report/i.test(t),
    satisfied: (ctx, t) => proves(ctx, t, POLICE_CATS),
    reason: 'Police / incident report already on file.',
  },
  {
    id: 'open_insurance_claim',
    match: (t) => /open insurance claim/i.test(t) || /open (the )?claim/i.test(t),
    satisfied: (ctx) => ctx.claimOpened,
    reason: 'Insurance claim number / opened claim already on file.',
  },
  {
    id: 'hipaa',
    match: (t) => /hipaa/i.test(t),
    satisfied: (ctx) => ctx.hasHipaa,
    reason: 'HIPAA authorization already on file.',
  },
  {
    id: 'photos',
    match: (t) => /gather photos/i.test(t) || /photos?, witness/i.test(t),
    satisfied: (ctx, t) => proves(ctx, t, PHOTO_CATS),
    reason: 'Photos already on file.',
  },
  {
    id: 'medical_records',
    match: (t) =>
      /(?:collect|request|secure|obtain)\s+medical records?/i.test(t) ||
      (/medical records?/i.test(t) && !/bills/i.test(t)),
    satisfied: (ctx, t) => proves(ctx, t, RECORD_CATS),
    reason: 'Medical records already on file.',
  },
  {
    id: 'medical_bills',
    match: (t) =>
      /(?:collect|request|secure|obtain)\s+medical bills?/i.test(t) ||
      (/medical bills?/i.test(t) && !/records?/i.test(t)) ||
      (/collect (medical )?bills\b/i.test(t) && !/records?/i.test(t)),
    satisfied: (ctx, t) => proves(ctx, t, BILL_CATS),
    reason: 'Medical bills already on file.',
  },
  {
    id: 'medical_records_bills',
    match: (t) => /medical records?\s*(&|and)\s*bills/i.test(t) || /all medical records(?:\s*&?\s*bills)?/i.test(t),
    satisfied: (ctx, t) => proves(ctx, t, RECORD_CATS) && proves(ctx, t, BILL_CATS),
    reason: 'Medical records and bills already on file.',
  },
  {
    id: 'special_damages',
    match: (t) => /special damages/i.test(t) || /itemize.*damages/i.test(t) || /compile.*damages/i.test(t),
    satisfied: (ctx) => ctx.medicalSpecialsOnFile,
    reason: 'Medical specials already captured on the file.',
  },
  // Demand steps match on work key, not title words: "Attorney review & approve
  // demand" mentions the demand too, and must never pick up the drafting rule.
  {
    id: 'demand_draft',
    match: (t) => resolveTaskWorkKey({ title: t }) === 'demand_draft',
    satisfied: (ctx) => ctx.demandDrafted,
    reason: 'A demand letter has been generated.',
  },
  {
    id: 'demand_approve',
    match: (t) => resolveTaskWorkKey({ title: t }) === 'demand_approve',
    satisfied: (ctx) => ctx.demandApproved,
    reason: 'An attorney finalized the demand through the approval gate.',
  },
  {
    id: 'demand_send',
    match: (t) => resolveTaskWorkKey({ title: t }) === 'demand_send',
    satisfied: (ctx) => ctx.demandSent,
    reason: 'The demand was sent.',
  },
]

type TaskRow = {
  id: string
  title: string
  status: string
  notes?: string | null
  sourceTemplateStepId?: string | null
  completedAt?: Date | null
}

const OPEN_TASK_STATUSES = new Set(['open', 'in_progress'])
const DONE_TASK_STATUSES = new Set(['done', 'skipped', 'cancelled'])

/** True when a Tasks-tab row is about the same work as a Workflow step. */
export function taskBelongsToWorkflowItem(
  item: { id: string; title: string; sourceTaskId?: string | null },
  task: TaskRow,
): boolean {
  if (item.sourceTaskId && item.sourceTaskId === task.id) return true
  const linkedId = parseWorkflowItemIdFromTaskKey(task.sourceTemplateStepId)
  if (linkedId && linkedId === item.id) return true
  if (task.sourceTemplateStepId === workflowItemTaskKey(item.id)) return true

  const itemTitle = normalizeTaskTitle(item.title)
  const taskTitle = normalizeTaskTitle(task.title)
  if (itemTitle && taskTitle) {
    if (itemTitle === taskTitle) return true
    if (
      (itemTitle.length >= 12 || taskTitle.length >= 12) &&
      (itemTitle.includes(taskTitle) || taskTitle.includes(itemTitle))
    ) {
      return true
    }
  }

  const itemWork = resolveTaskWorkKey({ title: item.title })
  const taskWork = resolveTaskWorkKey({ title: task.title, notes: task.notes })
  if (itemWork && taskWork && itemWork === taskWork) return true

  const itemRule = WORKFLOW_RECONCILE_RULES.find((r) => r.match(item.title))
  if (itemRule && itemRule.match(String(task.title || ''))) return true

  return false
}

export function tasksRelatedToWorkflowItem<T extends TaskRow>(
  item: { id: string; title: string; sourceTaskId?: string | null },
  tasks: T[],
): T[] {
  return tasks.filter((t) => taskBelongsToWorkflowItem(item, t))
}

async function setWorkflowItemStatus(
  itemId: string,
  status: 'done' | 'pending',
  completedAt: Date | null,
): Promise<void> {
  await (prisma as any).caseWorkflowItem.update({
    where: { id: itemId },
    data: {
      status,
      completedAt,
      ...(status === 'pending' ? { completedById: null } : {}),
    },
  })
}

/**
 * Close every related open CaseTask when a Workflow step is done/skipped
 * (inverse of Tasks → Workflow “all related must be done”).
 *
 * Protected milestones (demand approval, SOL) are left open unless the caller
 * has already cleared that milestone's own bar (`allowProtected`): a step that
 * merely resembles one must not close it as a side effect.
 */
export async function closeRelatedOpenTasksForWorkflowItem(
  assessmentId: string,
  item: { id: string; title: string; sourceTaskId?: string | null },
  reason: string,
  only?: (task: TaskRow) => boolean,
  opts: { allowProtected?: boolean; workRef?: string | null } = {},
): Promise<number> {
  const noteLine = reason.startsWith('Auto-completed')
    ? reason
    : `Closed with workflow step — ${reason}`
  const tasks = await prisma.caseTask.findMany({
    where: { assessmentId, mergedIntoId: null, status: { in: ['open', 'in_progress'] } },
    select: {
      id: true,
      title: true,
      status: true,
      notes: true,
      sourceTemplateStepId: true,
      completedAt: true,
      checkpointType: true,
      deadlineType: true,
      taskType: true,
    },
  })
  const related = tasksRelatedToWorkflowItem(item, tasks)
    .filter((t) => !only || only(t))
    .filter((t) => opts.allowProtected || !protectedWorkKey(t as any))
  let closed = 0
  for (const task of related) {
    // Guarded on still-open so concurrent reconciles close it (and note it) once.
    const result = await prisma.caseTask.updateMany({
      where: { id: task.id, status: { in: ['open', 'in_progress'] } },
      data: {
        status: 'done',
        completedAt: new Date(),
        notes: `${task.notes || ''}\n${noteLine}`.trim(),
        // Ensure the task stays linked for future syncs.
        sourceTemplateStepId: task.sourceTemplateStepId || workflowItemTaskKey(item.id),
        ...(opts.workRef ? { workRef: opts.workRef } : {}),
      },
    })
    closed += result.count
  }
  return closed
}

/**
 * When a Workflow step is reopened, reopen CaseTasks linked via wfitem:<id>.
 * Title-matched peers that were completed independently are left alone.
 */
export async function reopenLinkedTasksForWorkflowItem(
  assessmentId: string,
  itemId: string,
): Promise<number> {
  const key = workflowItemTaskKey(itemId)
  const item = await (prisma as any).caseWorkflowItem
    .findUnique({ where: { id: itemId }, select: { sourceTaskId: true } })
    .catch(() => null)
  const tasks = await prisma.caseTask.findMany({
    where: {
      assessmentId,
      mergedIntoId: null,
      OR: [{ sourceTemplateStepId: key }, ...(item?.sourceTaskId ? [{ id: item.sourceTaskId }] : [])],
      status: { in: ['done', 'skipped'] },
    },
    select: { id: true },
  })
  for (const task of tasks) {
    await prisma.caseTask.update({
      where: { id: task.id },
      data: { status: 'open', completedAt: null },
    })
  }
  return tasks.length
}

/**
 * Mirror Tasks-tab completion onto Workflow steps.
 * One Workflow step can own many tasks; it completes only when every related
 * task is done (and at least one related task exists).
 */
export async function reconcileWorkflowItemsFromTasks(
  assessmentId: string,
): Promise<{ completed: number; reopened: number }> {
  if (!assessmentId) return { completed: 0, reopened: 0 }

  const cw = await (prisma as any).caseWorkflow
    .findUnique({
      where: { assessmentId },
      include: {
        items: {
          where: { stepType: { not: 'ai_milestone' } },
        },
      },
    })
    .catch(() => null)
  if (!cw?.items?.length) return { completed: 0, reopened: 0 }

  const tasks = await prisma.caseTask.findMany({
    where: { assessmentId, mergedIntoId: null },
    select: {
      id: true,
      title: true,
      status: true,
      notes: true,
      sourceTemplateStepId: true,
      completedAt: true,
    },
  })

  let completed = 0
  let reopened = 0

  for (const item of cw.items) {
    const related = tasksRelatedToWorkflowItem(item, tasks)
    if (related.length === 0) continue

    const openRelated = related.filter((t) => OPEN_TASK_STATUSES.has(String(t.status)))
    const doneRelated = related.filter((t) => DONE_TASK_STATUSES.has(String(t.status)))

    // Link any related tasks that aren't tied to a workflow item yet.
    for (const t of related) {
      const linked = parseWorkflowItemIdFromTaskKey(t.sourceTemplateStepId)
      if (linked) continue
      if (t.sourceTemplateStepId && t.sourceTemplateStepId !== workflowItemTaskKey(item.id)) continue
      await prisma.caseTask
        .update({
          where: { id: t.id },
          data: { sourceTemplateStepId: workflowItemTaskKey(item.id) },
        })
        .catch(() => undefined)
      t.sourceTemplateStepId = workflowItemTaskKey(item.id)
    }

    if (openRelated.length === 0 && doneRelated.length > 0) {
      if (item.status !== 'done') {
        const latestDone = doneRelated
          .map((t) => (t.completedAt ? new Date(t.completedAt).getTime() : 0))
          .reduce((a, b) => Math.max(a, b), 0)
        await setWorkflowItemStatus(item.id, 'done', latestDone ? new Date(latestDone) : new Date())
        completed += 1
      }
    } else if (openRelated.length > 0 && (item.status === 'done' || item.status === 'skipped')) {
      await setWorkflowItemStatus(item.id, 'pending', null)
      reopened += 1
    }
  }

  if (completed || reopened) {
    logger.info('Reconciled workflow items from tasks', { assessmentId, completed, reopened })
  }
  return { completed, reopened }
}

const EVIDENCE_RULE_IDS = new Set(['police_report', 'photos', 'medical_records', 'medical_bills', 'medical_records_bills'])

/**
 * The evidence that closed a step was withdrawn (flagged for follow-up) and
 * nothing else proves it. Reopen only the tasks this reconcile closed for that
 * reason; a task a person completed stays done, and the note trail is kept.
 */
async function reopenTasksClosedOnEvidence(
  assessmentId: string,
  item: { id: string; title: string; sourceTaskId?: string | null },
  rule: Rule,
): Promise<number> {
  const marker = `Auto-completed from case data — ${rule.reason}`
  const done = await prisma.caseTask.findMany({
    where: { assessmentId, mergedIntoId: null, status: 'done', notes: { contains: marker } },
    select: { id: true, title: true, status: true, notes: true, sourceTemplateStepId: true },
  })
  let reopened = 0
  for (const task of tasksRelatedToWorkflowItem(item, done)) {
    const result = await prisma.caseTask.updateMany({
      where: { id: task.id, status: 'done' },
      data: {
        status: 'open',
        completedAt: null,
        notes: `${task.notes || ''}\nReopened — the document that completed this is no longer usable.`.trim(),
      },
    })
    reopened += result.count
  }
  return reopened
}

const REOPEN_WHY: Record<string, { note: string; action: string }> = {
  stale: {
    note: 'Reopened — the case changed after the attorney approved the demand. Rerun the Demand Quality Audit and approve again.',
    action: 'demand_approval_invalidated',
  },
  legacy: {
    note: 'Reopened for review — this demand was approved before approvals were fingerprinted, so what was approved cannot be checked. Rerun the Demand Quality Audit and re-approve it.',
    action: 'demand_approval_legacy_review',
  },
  unapproved: {
    note: 'Reopened — a newer demand needs approval; the earlier approval covered a different letter.',
    action: 'demand_approval_superseded',
  },
}

/**
 * The newest letter is not covered by an approval: the approved one went stale,
 * was approved before fingerprints were recorded, or a newer letter replaced it.
 * Reopen the approval step and every task tied to it, whoever completed them.
 * Nothing about the earlier approval is erased: the letter keeps its approval
 * fields, the audit log keeps `demand_letter_finalized`, and each task's notes
 * record when it was completed and for which demand.
 */
async function reopenStaleDemandApproval(
  assessmentId: string,
  item: { id: string; title: string; sourceTaskId?: string | null; completedAt?: Date | null },
  ctx: Pick<ReconcileCtx, 'demandApprovalState' | 'demandRef'>,
): Promise<number> {
  const why = REOPEN_WHY[ctx.demandApprovalState] ?? REOPEN_WHY.stale!
  await setWorkflowItemStatus(item.id, 'pending', null)
  const done: Array<TaskRow & { workRef?: string | null }> = await (prisma as any).caseTask.findMany({
    where: { assessmentId, mergedIntoId: null, status: 'done' },
    select: { id: true, title: true, status: true, notes: true, sourceTemplateStepId: true, completedAt: true, workRef: true },
  })
  let reopened = 0
  for (const task of tasksRelatedToWorkflowItem(item, done)) {
    const when = task.completedAt ? new Date(task.completedAt).toISOString().slice(0, 10) : 'earlier'
    const forWhat = task.workRef ? ` for ${task.workRef}` : ''
    const result = await prisma.caseTask.updateMany({
      where: { id: task.id, status: 'done' },
      data: {
        status: 'open',
        completedAt: null,
        notes: `${task.notes || ''}\nPreviously completed ${when}${forWhat}. ${why.note}`.trim(),
      },
    })
    reopened += result.count
  }
  const { recordCaseChange } = await import('./data-authority')
  void recordCaseChange({
    assessmentId,
    source: 'reconcile',
    action: why.action,
    entityType: 'demand',
    summary: `Demand approval reopened (${ctx.demandApprovalState}${ctx.demandRef ? `, now ${ctx.demandRef}` : ''}).`,
    actor: { type: 'system', label: 'Workflow' },
  })
  logger.info('Reopened demand approval', { assessmentId, itemId: item.id, reopened, state: ctx.demandApprovalState })
  return reopened
}

/**
 * Auto-complete Workflow steps that case data already proves (no open task required).
 * Also closes any still-open related Tasks-tab rows for those steps.
 */
export async function reconcileWorkflowItemsFromCaseData(
  assessmentId: string,
): Promise<{ completed: number; keys: string[] }> {
  if (!assessmentId) return { completed: 0, keys: [] }

  const ctx = await loadReconcileCtx(assessmentId)
  if (!ctx) return { completed: 0, keys: [] }

  const cw = await (prisma as any).caseWorkflow
    .findUnique({
      where: { assessmentId },
      include: {
        items: {
          where: { status: { in: ['pending', 'skipped', 'done'] }, stepType: { not: 'ai_milestone' } },
        },
      },
    })
    .catch(() => null)

  if (!cw?.items?.length) return { completed: 0, keys: [] }

  const keys: string[] = []
  let reopened = 0
  for (const item of cw.items) {
    const title = String(item.title || '')
    const rule = WORKFLOW_RECONCILE_RULES.find((r) => r.match(title))
    if (!rule) continue
    if (!rule.satisfied(ctx, title)) {
      if (item.status === 'done' && EVIDENCE_RULE_IDS.has(rule.id)) {
        reopened += await reopenTasksClosedOnEvidence(assessmentId, item, rule)
      }
      if (item.status === 'done' && rule.id === 'demand_approve' && ctx.demandApprovalStale) {
        await reopenStaleDemandApproval(assessmentId, item, ctx)
      }
      continue
    }
    if (item.status === 'done') continue
    await setWorkflowItemStatus(item.id, 'done', new Date())
    await closeRelatedOpenTasksForWorkflowItem(
      assessmentId,
      item,
      `Auto-completed from case data — ${rule.reason}`,
      undefined,
      // The approval rule is satisfied only by an attorney's current gate approval,
      // and the task records which demand and version that approval covered.
      rule.id === 'demand_approve' ? { allowProtected: true, workRef: ctx.demandRef } : {},
    )
    keys.push(rule.id)
  }
  if (reopened) await reconcileWorkflowItemsFromTasks(assessmentId)

  if (keys.length) {
    logger.info('Reconciled workflow items from case data', {
      assessmentId,
      completed: keys.length,
      keys,
    })
  }
  return { completed: keys.length, keys }
}

/**
 * Take the welcome packet step off a manual intake case whose workflow was
 * applied before such cases stopped getting it. Pending steps and their open
 * tasks only: a packet someone already sent stays on the record.
 */
export async function dropManualIntakeExcludedSteps(assessmentId: string): Promise<number> {
  if (!assessmentId) return 0
  const assessment = await prisma.assessment
    .findUnique({ where: { id: assessmentId }, select: { facts: true } })
    .catch(() => null)
  let facts: unknown = null
  try {
    facts = assessment?.facts ? JSON.parse(assessment.facts) : null
  } catch {
    facts = null
  }
  if (!isManualIntakeCase(facts)) return 0

  const items: Array<{ id: string; title: string }> = await (prisma as any).caseWorkflowItem.findMany({
    where: { caseWorkflow: { assessmentId }, status: 'pending' },
    select: { id: true, title: true },
  })
  const excluded = items.filter((it) => isStepExcludedForManualIntake(it.title))
  if (!excluded.length) return 0

  await prisma.caseTask.updateMany({
    where: {
      assessmentId,
      status: { in: ['open', 'in_progress'] },
      sourceTemplateStepId: { in: excluded.map((it) => workflowItemTaskKey(it.id)) },
    },
    data: { status: 'deleted' },
  })
  await (prisma as any).caseWorkflowItem.deleteMany({ where: { id: { in: excluded.map((it) => it.id) } } })
  logger.info('Dropped manual-intake-excluded workflow steps', { assessmentId, count: excluded.length })
  return excluded.length
}

/**
 * Full Workflow sync: Tasks-tab state first, then case-data proof.
 * Call on Workflow GET, Tasks GET, and after any task status change.
 */
export async function reconcileWorkflowProgress(assessmentId: string): Promise<{
  fromTasks: { completed: number; reopened: number }
  fromCaseData: { completed: number; keys: string[] }
}> {
  await dropManualIntakeExcludedSteps(assessmentId).catch((error: any) =>
    logger.warn('Dropping manual-intake workflow steps failed', { assessmentId, error: error?.message }),
  )
  const fromTasks = await reconcileWorkflowItemsFromTasks(assessmentId)
  const fromCaseData = await reconcileWorkflowItemsFromCaseData(assessmentId)
  return { fromTasks, fromCaseData }
}
