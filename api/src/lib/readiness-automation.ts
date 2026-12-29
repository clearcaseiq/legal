import type { CaseCommandCenter } from './case-command-center'
import { DEFAULT_HEURISTICS, type HeuristicsConfig } from './heuristics-config'

export type ReadinessAutomationTaskSuggestion = {
  title: string
  priority: 'high' | 'medium' | 'low'
  notes: string
  taskType: string
  checkpointType: string | null
  escalationLevel: 'none' | 'warning' | 'critical'
  dueInDays: number
  remindInDays: number
}

export type ReadinessAutomationReminderSuggestion = {
  category: 'missing_docs' | 'treatment_gap' | 'demand_ready' | 'negotiation'
  message: string
  dueInDays: number
}

export type ReadinessAutomationPlan = {
  tasks: ReadinessAutomationTaskSuggestion[]
  reminders: ReadinessAutomationReminderSuggestion[]
}

function getTaskTiming(priority: 'high' | 'medium' | 'low') {
  if (priority === 'high') return { dueInDays: 3, remindInDays: 1, escalationLevel: 'warning' as const }
  if (priority === 'medium') return { dueInDays: 5, remindInDays: 2, escalationLevel: 'warning' as const }
  return { dueInDays: 7, remindInDays: 3, escalationLevel: 'none' as const }
}

export function buildReadinessAutomationPlan(
  summary: CaseCommandCenter,
  config: HeuristicsConfig = DEFAULT_HEURISTICS,
): ReadinessAutomationPlan {
  const tasks: ReadinessAutomationTaskSuggestion[] = []
  const reminders: ReadinessAutomationReminderSuggestion[] = []
  const demandReadyMin = config.readinessLabels.demandReadyMin

  for (const item of summary.missingItems.slice(0, 3)) {
    const timing = getTaskTiming(item.priority)
    tasks.push({
      title: `Collect ${item.label}`,
      priority: item.priority,
      notes: `${item.plaintiffReason} Generated from the attorney readiness engine.`,
      taskType: 'checkpoint',
      checkpointType: item.key,
      escalationLevel: timing.escalationLevel,
      dueInDays: timing.dueInDays,
      remindInDays: timing.remindInDays,
    })
  }

  if (summary.missingItems.length > 0) {
    reminders.push({
      category: 'missing_docs',
      message: `[Readiness][missing_docs] ${summary.nextBestAction.title}: ${summary.nextBestAction.detail}`,
      dueInDays: 0,
    })
  }

  // Only assert a continuity gap when treatment chronology actually exists.
  // An empty file is "confirm treatment status", not a multi-day gap fact.
  const treatmentPosture = summary.treatmentMonitor.posture
  const chronologyCount = summary.treatmentMonitor.chronologyCount || 0
  if (treatmentPosture === 'gap' && chronologyCount >= 2 && summary.treatmentMonitor.largestGapDays >= 45) {
    tasks.push({
      title: 'Resolve treatment continuity gap',
      priority: 'high',
      notes: `${summary.treatmentMonitor.status}. ${summary.treatmentMonitor.recommendedAction}`,
      taskType: 'checkpoint',
      checkpointType: 'treatment_gap',
      escalationLevel: 'warning',
      dueInDays: 2,
      remindInDays: 1,
    })
    reminders.push({
      category: 'treatment_gap',
      message: `[Readiness][treatment_gap] ${summary.treatmentMonitor.status}. ${summary.treatmentMonitor.recommendedAction}`,
      dueInDays: 0,
    })
    // Raise this whenever the clinical position is unclear, whether or not
    // records are outstanding.
    //
    // It used to also require `medical_records` to be in `missingItems`, which
    // inverted the incentive: that item clears as soon as a file is categorised
    // as medical records, so a claimant who uploaded everything suppressed the
    // task. Since completing a treatment task is what lets `treatmentComplete`
    // turn true, and no task means it can never turn true, the best-documented
    // cases were the ones whose stage froze on Treatment. Whether care has
    // finished is a clinical question; how many files are attached does not
    // answer it either way.
  } else if (treatmentPosture === 'unknown' || chronologyCount < 2) {
    const recordsOutstanding = summary.missingItems.some((item) => item.key === 'medical_records')
    tasks.push({
      title: 'Confirm current treatment status with client',
      priority: 'high',
      notes: recordsOutstanding
        ? 'Treatment status is not confirmed yet and medical records are not on file. Confirm whether the client is still treating before treating a gap as fact.'
        : 'Records are on file but nothing records whether the client has finished treating. Confirm status, or mark maximum medical improvement, so the case can move on to records and demand.',
      taskType: 'checkpoint',
      checkpointType: 'treatment_status',
      escalationLevel: 'warning',
      dueInDays: 3,
      remindInDays: 1,
    })
  }

  if (summary.negotiationSummary.eventCount > 0) {
    tasks.push({
      title: 'Review negotiation posture',
      priority: 'medium',
      notes: `${summary.negotiationSummary.posture} ${summary.negotiationSummary.recommendedMove}`,
      taskType: 'negotiation_deadline',
      checkpointType: null,
      escalationLevel: 'warning',
      dueInDays: 2,
      remindInDays: 1,
    })
    reminders.push({
      category: 'negotiation',
      message: `[Readiness][negotiation] ${summary.negotiationSummary.posture} ${summary.negotiationSummary.recommendedMove}`,
      dueInDays: 0,
    })
  }

  // Demand drafting is gated on the shared demand gate, never on the readiness
  // score alone. A high score only says the file is well organized; it says
  // nothing about whether the client has finished treating, and a demand sent
  // before maximum medical improvement anchors the negotiation at a number that
  // excludes care the client has not received yet. That cannot be undone.
  const demandGate = summary.demandGate
  if (demandGate?.ready && (summary.readiness.score >= demandReadyMin || summary.nextBestAction.actionType === 'prepare_demand')) {
    tasks.push({
      title: 'Move file into demand drafting',
      priority: 'medium',
      notes: `${summary.readiness.detail} ${demandGate.detail}`,
      taskType: 'demand_deadline',
      checkpointType: null,
      escalationLevel: 'warning',
      dueInDays: 2,
      remindInDays: 1,
    })
    reminders.push({
      category: 'demand_ready',
      message: `[Readiness][demand_ready] ${summary.readiness.label}: ${summary.nextBestAction.detail}`,
      dueInDays: 0,
    })
  } else if (demandGate && !demandGate.ready && summary.readiness.score >= demandReadyMin) {
    // The file reads as demand-ready on organization alone, so name the one
    // thing actually holding it back rather than staying silent.
    const blocker = demandGate.blockers[0]
    tasks.push({
      title: 'Confirm treatment is complete before demand drafting',
      priority: 'high',
      notes: `The file is organized enough for demand work, but it is not clear to demand yet. ${demandGate.blockers.map((b) => b.detail).join(' ')}`,
      taskType: 'checkpoint',
      checkpointType: 'medical_checkpoint',
      escalationLevel: 'warning',
      dueInDays: 3,
      remindInDays: 1,
    })
    reminders.push({
      category: 'treatment_gap',
      message: `[Readiness][treatment_gap] Demand blocked: ${blocker?.title || 'treatment status unconfirmed'}. ${blocker?.detail || ''}`.trim(),
      dueInDays: 0,
    })
  }

  return { tasks, reminders }
}

const STAGE_SEQUENCE = [
  'OPENING',
  'INVESTIGATION',
  'TREATMENT',
  'RECORD_COLLECTION',
  'DEMAND_PREPARATION',
  'DEMAND_SENT',
  'NEGOTIATION',
  'SETTLEMENT_PENDING',
  'DISBURSEMENT',
  'CLOSED',
]

type SuggestionPhase = 'pre_demand' | 'negotiation'

function phaseOfTask(task: ReadinessAutomationTaskSuggestion): SuggestionPhase {
  return task.taskType === 'negotiation_deadline' ? 'negotiation' : 'pre_demand'
}

function phaseOfReminder(reminder: ReadinessAutomationReminderSuggestion): SuggestionPhase {
  return reminder.category === 'negotiation' ? 'negotiation' : 'pre_demand'
}

/**
 * Whether a suggestion fits where the case is. Evidence, treatment and demand
 * drafting belong before the demand goes out; negotiation review belongs while
 * the demand is out or being negotiated; nothing is suggested once the case is
 * settling or closed. An unknown stage keeps everything.
 */
export function suggestionFitsStage(phase: SuggestionPhase, stage: string | null | undefined): boolean {
  const idx = STAGE_SEQUENCE.indexOf(String(stage || '').toUpperCase())
  if (idx < 0) return true
  if (idx >= STAGE_SEQUENCE.indexOf('SETTLEMENT_PENDING')) return false
  const demandOut = idx >= STAGE_SEQUENCE.indexOf('DEMAND_SENT')
  return phase === 'negotiation' ? demandOut : !demandOut
}

export function filterPlanForStage(plan: ReadinessAutomationPlan, stage: string | null | undefined): ReadinessAutomationPlan {
  return {
    tasks: plan.tasks.filter((t) => suggestionFitsStage(phaseOfTask(t), stage)),
    reminders: plan.reminders.filter((r) => suggestionFitsStage(phaseOfReminder(r), stage)),
  }
}
