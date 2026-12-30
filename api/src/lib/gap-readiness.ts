/**
 * Case Readiness — ties each Case Intelligence gap to the work that answers it.
 *
 * Gaps stay derived from case data (case-intelligence.ts). This layer only
 * reads what already exists — open tasks, open document requests, evidence on
 * file, and attorney overrides — so the Overview, Tasks and Documents describe
 * one state instead of three. Overrides (dismiss / defer / not applicable) are
 * stored as audit rows, which makes the audit trail the record itself.
 */
import { prisma } from './prisma'
import type { CaseGap, ValueImpact } from './case-intelligence'
import { resolveTaskWorkKey, taskWorkAlreadyCovered, type TaskIdentitySource } from './task-identity'
import { GAP_TASK_RULES } from './gap-task-resolution'
import { parseRequestedDocs } from './document-request-status'
import { PROOF_FILE_SELECT, proofTierForTitle, provenCategories } from './evidence-proof'

export type GapStatus =
  | 'open'
  | 'tasked'
  | 'requested'
  | 'received'
  | 'verified'
  | 'resolved'
  | 'dismissed'
  | 'deferred'
  | 'not_applicable'

export type GapOverrideState = 'dismissed' | 'deferred' | 'not_applicable'

export type GapHome = 'tasks' | 'insurance' | 'documents' | 'damages' | 'medical' | 'liability'

export interface GapOverride {
  state: GapOverrideState
  reason: string | null
  until: string | null
  byName: string | null
  at: string
}

export interface GapTracking {
  status: GapStatus
  home: GapHome
  task?: { id: string; title: string; assignedTo: string | null; assignedRole: string | null }
  documentRequestId?: string
  evidence?: { received: number; verified: number }
  override?: GapOverride
}

export type TrackedGap = CaseGap & { tracking: GapTracking }

export interface CaseReadiness {
  status: 'action_required' | 'in_progress' | 'ready'
  counts: Record<ValueImpact, number>
  outstanding: number
  awaitingVerification: number
  setAside: number
  /** Share of applicable gaps that are closed (set-aside gaps excluded). */
  completeness: number
  topPriorities: Array<{ key: string; label: string; valueImpact: ValueImpact; severity: number; status: GapStatus }>
}

/** Evidence categories that answer a gap; matches the categories buildGaps reads. */
const GAP_EVIDENCE_CATEGORIES: Record<string, string[]> = {
  police_report: ['police_report', 'incident_report'],
  liability_evidence: ['police_report', 'incident_report'],
  medical_records: ['medical_records', 'medical'],
  medical_bills: ['bills', 'medical_bills'],
  photos: ['photos', 'photo', 'image', 'injury_photos'],
  wage_proof: ['wage_loss', 'wage', 'employment', 'pay_stub'],
  imaging_mri: ['mri', 'imaging', 'x-ray', 'xray', 'ct'],
}

const GAP_HOME: Record<string, GapHome> = {
  defendant_carrier: 'insurance',
  defendant_policy_limits: 'insurance',
  first_party_coverage: 'insurance',
  coverage_unconfirmed: 'insurance',
  claim_not_opened: 'insurance',
  medical_records: 'documents',
  medical_bills: 'documents',
  photos: 'documents',
  imaging_mri: 'documents',
  product_preservation: 'documents',
  wage_proof: 'damages',
  employer_info: 'damages',
  damages_ledger_empty: 'damages',
  medical_specials_missing: 'damages',
  prior_injuries: 'medical',
  liability_evidence: 'liability',
  comparative_negligence_theory: 'liability',
  witness_statements: 'liability',
}

const OVERRIDE_ACTIONS: Record<string, GapOverrideState | 'open'> = {
  gap_dismissed: 'dismissed',
  gap_deferred: 'deferred',
  gap_not_applicable: 'not_applicable',
  gap_reopened: 'open',
}

export const GAP_AUDIT_ENTITY = 'case_gap'
const MAX_DEFER_DAYS = 180

export function gapWorkKey(gapKey: string): string | null {
  return resolveTaskWorkKey({ coachKey: `gap_${gapKey}` })
}

export function gapHome(gapKey: string): GapHome {
  return GAP_HOME[gapKey] || 'tasks'
}

export function gapOverrideAction(state: GapOverrideState | 'open'): string {
  return state === 'open' ? 'gap_reopened' : `gap_${state}`
}

export function clampDeferUntil(raw: unknown, now = new Date()): Date {
  const max = new Date(now.getTime() + MAX_DEFER_DAYS * 86400000)
  const fallback = new Date(now.getTime() + 14 * 86400000)
  const parsed = typeof raw === 'string' && raw ? new Date(raw) : null
  if (!parsed || Number.isNaN(parsed.getTime()) || parsed.getTime() <= now.getTime()) return fallback
  return parsed.getTime() > max.getTime() ? max : parsed
}

/** Latest override per gap from audit rows (oldest first); reopen and lapsed deferrals clear it. */
export function parseGapOverrides(
  rows: Array<{ action: string; metadata: string | null; createdAt: Date }>,
  now = new Date(),
): Map<string, GapOverride> {
  const out = new Map<string, GapOverride>()
  for (const row of rows) {
    const state = OVERRIDE_ACTIONS[row.action]
    if (!state) continue
    let meta: Record<string, unknown> = {}
    try {
      meta = row.metadata ? JSON.parse(row.metadata) : {}
    } catch {
      continue
    }
    const gapKey = typeof meta.gapKey === 'string' ? meta.gapKey : ''
    if (!gapKey) continue
    if (state === 'open') {
      out.delete(gapKey)
      continue
    }
    out.set(gapKey, {
      state,
      reason: typeof meta.reason === 'string' && meta.reason ? meta.reason : null,
      until: typeof meta.until === 'string' && meta.until ? meta.until : null,
      byName: typeof meta.byName === 'string' && meta.byName ? meta.byName : null,
      at: row.createdAt.toISOString(),
    })
  }
  for (const [key, o] of out) {
    if (o.state === 'deferred' && o.until && new Date(o.until).getTime() <= now.getTime()) out.delete(key)
  }
  return out
}

export interface GapLinkContext {
  openTasks: Array<{
    id: string
    title: string
    checkpointType: string | null
    notes: string | null
    assignedTo: string | null
    assignedRole: string | null
  }>
  openRequests: Array<{ id: string; requestedDocs: string | null }>
  evidenceFiles: Array<{ category: string; isVerified: boolean }>
  overrides: Map<string, GapOverride>
}

function taskCoversGap(task: GapLinkContext['openTasks'][number], gapKey: string): boolean {
  const workKey = gapWorkKey(gapKey)
  const taskKey = resolveTaskWorkKey(task)
  if (workKey && taskKey && workKey === taskKey) return true
  const title = String(task.title || '').toLowerCase().replace(/[’`]/g, "'")
  const rule = GAP_TASK_RULES.find((r) => r.key === gapKey)
  return Boolean(rule && rule.match.test(title) && !rule.exclude?.test(title))
}

export function annotateGaps(gaps: CaseGap[], ctx: GapLinkContext): TrackedGap[] {
  return gaps.map((gap) => {
    const home = gapHome(gap.key)
    const categories = GAP_EVIDENCE_CATEGORIES[gap.key]
    const files = categories ? ctx.evidenceFiles.filter((f) => categories.includes(String(f.category || '').toLowerCase())) : []
    const evidence = files.length
      ? { received: files.length, verified: files.filter((f) => f.isVerified).length }
      : undefined
    const override = ctx.overrides.get(gap.key)

    if (gap.resolved) {
      const status: GapStatus = evidence ? (evidence.verified > 0 ? 'verified' : 'received') : 'resolved'
      return { ...gap, tracking: { status, home, evidence } }
    }
    if (override) {
      return { ...gap, tracking: { status: override.state, home, evidence, override } }
    }
    const task = ctx.openTasks.find((t) => taskCoversGap(t, gap.key))
    if (task) {
      return {
        ...gap,
        tracking: {
          status: 'tasked',
          home,
          evidence,
          task: { id: task.id, title: task.title, assignedTo: task.assignedTo, assignedRole: task.assignedRole },
        },
      }
    }
    const request = gap.requestedDoc
      ? ctx.openRequests.find((r) => parseRequestedDocs(r.requestedDocs).includes(gap.requestedDoc!))
      : undefined
    if (request) {
      return { ...gap, tracking: { status: 'requested', home, evidence, documentRequestId: request.id } }
    }
    return { ...gap, tracking: { status: 'open', home, evidence } }
  })
}

const OUTSTANDING: GapStatus[] = ['open', 'tasked', 'requested']
const SET_ASIDE: GapStatus[] = ['dismissed', 'deferred', 'not_applicable']
const STATUS_RANK: Record<GapStatus, number> = {
  open: 0,
  requested: 1,
  tasked: 2,
  received: 3,
  verified: 4,
  resolved: 4,
  deferred: 5,
  dismissed: 6,
  not_applicable: 6,
}
const IMPACT_RANK: Record<ValueImpact, number> = { high: 3, medium: 2, low: 1 }

export function computeReadiness(gaps: TrackedGap[]): CaseReadiness {
  const outstanding = gaps.filter((g) => OUTSTANDING.includes(g.tracking.status))
  const counts: Record<ValueImpact, number> = { high: 0, medium: 0, low: 0 }
  for (const g of outstanding) counts[g.valueImpact] += 1
  const setAside = gaps.filter((g) => SET_ASIDE.includes(g.tracking.status)).length
  const awaitingVerification = gaps.filter((g) => g.tracking.status === 'received').length
  const applicable = gaps.length - setAside
  const closed = applicable - outstanding.length
  const completeness = applicable > 0 ? Math.round((closed / applicable) * 100) : 100
  const topPriorities = outstanding
    .slice()
    .sort(
      (a, b) =>
        b.severity - a.severity ||
        IMPACT_RANK[b.valueImpact] - IMPACT_RANK[a.valueImpact] ||
        STATUS_RANK[a.tracking.status] - STATUS_RANK[b.tracking.status],
    )
    .slice(0, 3)
    .map((g) => ({ key: g.key, label: g.label, valueImpact: g.valueImpact, severity: g.severity, status: g.tracking.status }))
  const unworkedHigh = outstanding.some((g) => g.valueImpact === 'high' && g.tracking.status === 'open')
  const status: CaseReadiness['status'] =
    outstanding.length === 0 && awaitingVerification === 0 ? 'ready' : unworkedHigh ? 'action_required' : 'in_progress'
  return { status, counts, outstanding: outstanding.length, awaitingVerification, setAside, completeness, topPriorities }
}

export async function loadGapOverrides(
  assessmentId: string,
  tx?: Pick<typeof prisma, 'auditLog'>,
): Promise<Map<string, GapOverride>> {
  try {
    const rows = await (tx ?? prisma).auditLog.findMany({
      where: { entityType: GAP_AUDIT_ENTITY, entityId: assessmentId },
      orderBy: { createdAt: 'asc' },
      select: { action: true, metadata: true, createdAt: true },
    })
    return parseGapOverrides(rows)
  } catch (error) {
    if (tx) throw error
    return new Map()
  }
}

export async function loadGapLinkContext(assessmentId: string): Promise<GapLinkContext> {
  const [openTasks, openRequests, evidenceFiles, overrides] = await Promise.all([
    prisma.caseTask
      .findMany({
        where: { assessmentId, mergedIntoId: null, status: { not: 'done' } },
        select: { id: true, title: true, checkpointType: true, notes: true, assignedTo: true, assignedRole: true },
      })
      .catch(() => [] as GapLinkContext['openTasks']),
    prisma.documentRequest
      .findMany({
        where: { lead: { assessmentId }, targetType: 'plaintiff', status: { not: 'completed' } },
        select: { id: true, requestedDocs: true },
      })
      .catch(() => [] as GapLinkContext['openRequests']),
    prisma.evidenceFile
      .findMany({ where: { assessmentId }, select: { category: true, isVerified: true } })
      .catch(() => [] as GapLinkContext['evidenceFiles']),
    loadGapOverrides(assessmentId),
  ])
  return { openTasks, openRequests, evidenceFiles, overrides }
}

/** An open task that already covers this work, so a gap click reuses it instead of duplicating. */
export async function findOpenTaskForWork(
  assessmentId: string,
  candidate: TaskIdentitySource,
): Promise<{ id: string } | null> {
  const open = await prisma.caseTask
    .findMany({
      where: { assessmentId, mergedIntoId: null, status: { not: 'done' } },
      select: { id: true, title: true, checkpointType: true, notes: true },
    })
    .catch(() => [] as Array<{ id: string; title: string; checkpointType: string | null; notes: string | null }>)
  return open.find((t) => taskWorkAlreadyCovered([t], candidate)) || null
}

const VERIFIED_CLOSE_NOTE = 'Auto-completed — verified '
const RECEIVED_CLOSE_NOTE = 'Auto-completed — received '

async function provenOnCase(assessmentId: string, tx?: Pick<typeof prisma, 'evidenceFile'>) {
  const files = await (tx ?? prisma).evidenceFile
    .findMany({ where: { assessmentId }, select: PROOF_FILE_SELECT })
    .catch((error: unknown) => {
      if (tx) throw error
      return null
    })
  return files ? provenCategories(files as any) : null
}

/**
 * Reopen tasks this system closed on evidence when that evidence is pulled back
 * (a reviewer marks the file "needs follow-up") and no other file of the same
 * kind still proves the task at its tier. Tasks a person completed stay done.
 */
export async function reopenTasksAfterEvidenceWithdrawn(
  assessmentId: string,
  category: string,
  fileName: string,
): Promise<number> {
  const cat = String(category || '').toLowerCase()
  const gapKeys = Object.entries(GAP_EVIDENCE_CATEGORIES)
    .filter(([, cats]) => cats.includes(cat))
    .map(([key]) => key)
  if (!gapKeys.length) return 0
  const proven = await provenOnCase(assessmentId)
  if (!proven) return 0

  const workKeys = new Map(gapKeys.map((k) => [gapWorkKey(k), GAP_EVIDENCE_CATEGORIES[k]] as const).filter(([w]) => w) as Array<[string, string[]]>)
  const done = await prisma.caseTask
    .findMany({
      where: {
        assessmentId,
        mergedIntoId: null,
        status: 'done',
        OR: [{ notes: { contains: VERIFIED_CLOSE_NOTE } }, { notes: { contains: RECEIVED_CLOSE_NOTE } }],
      },
      select: { id: true, title: true, checkpointType: true, notes: true },
    })
    .catch(() => [] as Array<{ id: string; title: string; checkpointType: string | null; notes: string | null }>)
  let reopened = 0
  for (const task of done) {
    const key = resolveTaskWorkKey(task)
    const cats = key ? workKeys.get(key) : undefined
    if (!cats) continue
    if (cats.some((c) => proven[proofTierForTitle(task.title)].has(c))) continue
    const note = `Reopened — ${fileName} was marked as needing follow-up.`
    const updated = await prisma.caseTask
      .updateMany({
        where: { id: task.id, status: 'done' },
        data: { status: 'open', completedAt: null, notes: task.notes ? `${task.notes}\n${note}` : note },
      })
      .catch(() => ({ count: 0 }))
    reopened += updated.count
  }
  return reopened
}

/**
 * Close AI-generated tasks whose gap is now answered by evidence at the task's
 * tier: a collection task by a usable received file, a review task only by a
 * file someone has verified (evidence-proof.ts).
 */
export async function closeTasksAnsweredByVerifiedEvidence(
  assessmentId: string,
  tx?: Pick<typeof prisma, 'caseTask' | 'evidenceFile'>,
): Promise<number> {
  const db = tx ?? prisma
  const [tasks, proven] = await Promise.all([
    db.caseTask
      .findMany({
        where: { assessmentId, mergedIntoId: null, status: { not: 'done' } },
        select: { id: true, title: true, checkpointType: true, notes: true, taskType: true },
      })
      .catch((error: unknown) => {
        if (tx) throw error
        return []
      }),
    provenOnCase(assessmentId, tx),
  ])
  if (!tasks.length || !proven) return 0
  let closed = 0
  for (const [gapKey, categories] of Object.entries(GAP_EVIDENCE_CATEGORIES)) {
    const workKey = gapWorkKey(gapKey)
    for (const task of tasks) {
      const aiGenerated =
        task.taskType === 'coach' || /^Auto-created from (Case Intelligence|AI Case Coach)/.test(task.notes || '')
      if (!aiGenerated || !workKey || resolveTaskWorkKey(task) !== workKey) continue
      const tier = proofTierForTitle(task.title)
      const hit = categories.find((c) => proven[tier].has(c))
      if (!hit) continue
      const note = `${tier === 'verification' ? VERIFIED_CLOSE_NOTE : RECEIVED_CLOSE_NOTE}${hit.replace(/_/g, ' ')} is on file.`
      const updated = await db.caseTask
        .updateMany({
          where: { id: task.id, status: { not: 'done' } },
          data: {
            status: 'done',
            completedAt: new Date(),
            notes: task.notes ? `${task.notes}\n${note}` : note,
            ...(tx ? { openWorkSlot: null } : {}),
          },
        })
        .catch((error: unknown) => {
          if (tx) throw error
          return { count: 0 }
        })
      closed += updated.count
      task.taskType = '__closed__'
    }
  }
  return closed
}
