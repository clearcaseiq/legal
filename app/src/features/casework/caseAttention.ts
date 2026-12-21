/**
 * "Needs your attention" on the case Overview: one prioritized list built from
 * the signals the workspace already loads (readiness gaps, case-health alerts,
 * the demand gate, open deadlines, the statute of limitations).
 *
 * The same piece of work used to surface up to four times (a readiness gap, a
 * health alert, a demand-gate blocker and the task already created for it), so
 * every item is keyed by the work it stands for and shown once. Readiness gaps
 * already carry the task that covers them, which is what keeps this list from
 * offering to create a second one.
 */
import type { CaseGapStatus, CaseIntelligenceGap } from '../../lib/api'

export type AttentionSeverity = 'critical' | 'high' | 'medium' | 'low'

export type AttentionTask = {
  id: string
  title: string
  dueDate?: string | null
  status?: string | null
  taskType?: string | null
  deadlineType?: string | null
  assignedTo?: string | null
  assignedRole?: string | null
}

export type AttentionItem = {
  key: string
  severity: AttentionSeverity
  /** Deadlines and limitation clocks: always shown, never folded away. */
  pinned: boolean
  title: string
  detail?: string
  kind: 'sol' | 'deadline' | 'gap' | 'demand_gate' | 'health'
  gap?: CaseIntelligenceGap
  task?: AttentionTask
  /** Workspace section that holds the work. */
  section?: string
  /** Also holding back the demand. */
  blocksDemand?: boolean
  dueDate?: string | null
}

export type HealthAlert = { type: string; severity: 'warning' | 'critical'; message: string }
export type DemandBlocker = { key: string; title: string; detail: string }
export type SolSummary = { daysRemaining: number | null; expiresAt: string | null }

const OUTSTANDING: CaseGapStatus[] = ['open', 'tasked', 'requested', 'received']
const SEVERITY_RANK: Record<AttentionSeverity, number> = { critical: 0, high: 1, medium: 2, low: 3 }
const DAY = 86_400_000
const SOL_WARN_DAYS = 180
const SOL_CRITICAL_DAYS = 90

/** Demand-gate blockers and the readiness gaps that describe the same missing work. */
const BLOCKER_GAPS: Record<string, string[]> = {
  treatment_incomplete: ['treatment_status', 'treatment_gap'],
  no_medical_records: ['medical_records'],
  no_documented_specials: ['medical_specials_missing', 'bills', 'damages_ledger_empty'],
  liability_not_established: ['liability_evidence', 'police_report'],
  liability_theory_missing: ['comparative_negligence_theory', 'liability_evidence'],
  impact_evidence_missing: ['daily_impact'],
}

/** Health alerts other items on this list already state. */
const HEALTH_DUPLICATES = new Set(['deadline_risk', 'evidence_gaps'])

const isOpen = (t: AttentionTask) => !['done', 'completed', 'cancelled'].includes(String(t.status || '').toLowerCase())
export const isSolTask = (t: AttentionTask) =>
  t.deadlineType === 'sol' || t.taskType === 'statute' || /^statute of limitations/i.test(t.title || '')
const isHardDeadline = (t: AttentionTask) =>
  isSolTask(t) || ['deadline', 'filing'].includes(String(t.taskType || '')) || Boolean(t.deadlineType)

function gapStatus(gap: CaseIntelligenceGap): CaseGapStatus {
  return gap.tracking?.status ?? (gap.resolved ? 'resolved' : 'open')
}

function dayStart(value: string | Date): number {
  const d = new Date(value)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}

function daysUntil(value: string | null | undefined, now: Date): number | null {
  if (!value) return null
  const t = Date.parse(value)
  if (Number.isNaN(t)) return null
  return Math.round((dayStart(new Date(t)) - dayStart(now)) / DAY)
}

const shortDate = (value: string) =>
  new Date(value).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })

function solItem(tasks: AttentionTask[], sol: SolSummary | null, now: Date): AttentionItem | null {
  const docketed = tasks.filter(isSolTask).find(isOpen)
  if (docketed?.dueDate) {
    const days = daysUntil(docketed.dueDate, now)
    const computed = daysUntil(sol?.expiresAt, now)
    if (days != null && computed != null && Math.abs(computed - days) > 1) {
      return {
        key: 'sol',
        kind: 'sol',
        severity: 'critical',
        pinned: true,
        title: 'Docketed SOL differs from the computed date',
        detail: `Docketed ${shortDate(docketed.dueDate)} · computed ${shortDate(sol!.expiresAt!)}. Confirm which governs.`,
        task: docketed,
        section: 'tasks',
        dueDate: docketed.dueDate,
      }
    }
    if (days != null && days <= SOL_WARN_DAYS) {
      return {
        key: 'sol',
        kind: 'sol',
        severity: days <= SOL_CRITICAL_DAYS ? 'critical' : 'high',
        pinned: true,
        title: days < 0 ? 'Statute of limitations has passed' : `Statute of limitations in ${days} days`,
        detail: `Docketed for ${shortDate(docketed.dueDate)}.`,
        task: docketed,
        section: 'tasks',
        dueDate: docketed.dueDate,
      }
    }
    return null
  }
  return {
    key: 'sol',
    kind: 'sol',
    severity: 'critical',
    pinned: true,
    title: 'Statute of limitations is not docketed',
    detail: sol?.expiresAt
      ? `Computed expiry ${shortDate(sol.expiresAt)}${sol.daysRemaining != null ? ` (${sol.daysRemaining} days)` : ''}. Verify and docket it.`
      : 'Confirm the limitation date and docket it.',
    section: 'tasks',
    dueDate: sol?.expiresAt ?? null,
  }
}

export function buildAttentionItems(args: {
  gaps: CaseIntelligenceGap[]
  tasks: AttentionTask[]
  healthAlerts: HealthAlert[]
  demandBlockers: DemandBlocker[]
  /** False once the demand has gone out; blockers stop applying then. */
  demandPending: boolean
  sol: SolSummary | null
  now?: Date
}): AttentionItem[] {
  const now = args.now ?? new Date()
  const items: AttentionItem[] = []

  const sol = solItem(args.tasks, args.sol, now)
  if (sol) items.push(sol)

  const outstanding = args.gaps.filter((g) => OUTSTANDING.includes(gapStatus(g)))
  const outstandingKeys = new Set(outstanding.map((g) => g.key))
  const blockers = args.demandPending ? args.demandBlockers : []
  const blockedGapKeys = new Set(blockers.flatMap((b) => BLOCKER_GAPS[b.key] ?? []))
  const coveredTaskIds = new Set<string>()

  for (const gap of outstanding) {
    const status = gapStatus(gap)
    const linked = gap.tracking?.task
    if (linked) coveredTaskIds.add(linked.id)
    const fullTask = linked ? args.tasks.find((t) => t.id === linked.id) : undefined
    items.push({
      key: `gap:${gap.key}`,
      kind: 'gap',
      severity: gap.valueImpact === 'high' ? 'high' : gap.valueImpact === 'medium' ? 'medium' : 'low',
      pinned: false,
      title: gap.label,
      detail:
        status === 'received'
          ? `${gap.tracking?.evidence?.received ?? 0} file(s) received; verify them.`
          : status === 'requested'
            ? 'Requested from the client.'
            : undefined,
      gap,
      task: linked ? { ...linked, ...fullTask } : undefined,
      section: status === 'received' ? 'documents' : linked ? 'tasks' : gap.tracking?.home,
      blocksDemand: blockedGapKeys.has(gap.key),
      dueDate: fullTask?.dueDate ?? null,
    })
  }

  for (const blocker of blockers) {
    if ((BLOCKER_GAPS[blocker.key] ?? []).some((k) => outstandingKeys.has(k))) continue
    items.push({
      key: `gate:${blocker.key}`,
      kind: 'demand_gate',
      severity: 'high',
      pinned: false,
      title: blocker.title,
      detail: blocker.detail,
      section: 'demand',
      blocksDemand: true,
    })
  }

  for (const task of args.tasks) {
    if (!isOpen(task) || isSolTask(task) || coveredTaskIds.has(task.id)) continue
    const days = daysUntil(task.dueDate, now)
    if (days == null || days > 7) continue
    const hard = isHardDeadline(task)
    items.push({
      key: `task:${task.id}`,
      kind: 'deadline',
      severity: days < 0 ? (hard ? 'critical' : 'high') : hard ? 'high' : 'medium',
      pinned: hard,
      title: task.title,
      detail: days < 0 ? `Overdue by ${-days} day${days === -1 ? '' : 's'}` : days === 0 ? 'Due today' : `Due in ${days} day${days === 1 ? '' : 's'}`,
      task,
      section: 'tasks',
      dueDate: task.dueDate,
    })
  }

  const seenHealth = new Set<string>()
  for (const alert of args.healthAlerts) {
    if (HEALTH_DUPLICATES.has(alert.type) || seenHealth.has(alert.message)) continue
    seenHealth.add(alert.message)
    items.push({
      key: `health:${alert.message}`,
      kind: 'health',
      severity: alert.severity === 'critical' ? 'critical' : 'medium',
      pinned: false,
      title: alert.message,
      section: alert.type === 'stalled_case' && /contact/i.test(alert.message) ? 'notes' : alert.type === 'value_leakage' || /negotiation/i.test(alert.message) ? 'negotiation' : undefined,
    })
  }

  const due = (i: AttentionItem) => (i.dueDate ? Date.parse(i.dueDate) || Infinity : Infinity)
  return items.sort(
    (a, b) =>
      Number(b.pinned) - Number(a.pinned) ||
      SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
      Number(Boolean(b.blocksDemand)) - Number(Boolean(a.blocksDemand)) ||
      due(a) - due(b) ||
      a.title.localeCompare(b.title),
  )
}
