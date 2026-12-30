/**
 * Case Workspace → Workflow tab. Renders the firm's applied workflow as a live
 * VISUAL PIPELINE for this case: a horizontal phase strip (with per-phase
 * progress and current-phase highlight), then each phase's stages and typed
 * steps. Regular steps can be checked off; AI milestones are read-only and
 * derived automatically. If the case has no workflow yet, offers to apply the
 * firm's standard one.
 */
import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  CheckCircle2,
  Circle,
  Clock,
  FileText,
  User,
  Loader2,
  Sparkles,
  ListChecks,
  Flag,
  MapPin,
  AlarmClock,
  ClipboardList,
  Plus,
  Trash2,
  X,
  Info,
  ExternalLink,
  GripVertical,
  ChevronUp,
  ChevronDown,
} from 'lucide-react'
import {
  getCaseWorkflow,
  applyCaseWorkflow,
  updateCaseWorkflowStep,
  assignCaseWorkflowStep,
  addCaseWorkflowStep,
  deleteCaseWorkflowStep,
  reorderCaseWorkflowSteps,
  type CaseWorkflow,
  type CaseWorkflowPhase,
  type CaseWorkflowStage,
  type CaseWorkflowStep,
  type FirmMemberOption,
  type WorkflowStepType,
} from '../../lib/api'
import ConfirmDialog from '../../components/ConfirmDialog'

const ROLE_LABELS: Record<string, string> = {
  attorney: 'Attorney',
  paralegal: 'Paralegal',
  case_manager: 'Case manager',
  intake_specialist: 'Intake',
  legal_assistant: 'Legal assistant',
  demand_writer: 'Demand writer',
  billing_admin: 'Billing',
  firm_admin: 'Firm admin',
}

const STEP_ICON: Record<WorkflowStepType, React.ComponentType<{ className?: string }>> = {
  task: ClipboardList,
  milestone: Flag,
  checkpoint: MapPin,
  deadline: AlarmClock,
  document: FileText,
  ai_milestone: Sparkles,
}
const STEP_TONE: Record<WorkflowStepType, string> = {
  task: 'text-slate-400',
  milestone: 'text-amber-500',
  checkpoint: 'text-sky-500',
  deadline: 'text-rose-500',
  document: 'text-indigo-500',
  ai_milestone: 'text-violet-500',
}

function dueMeta(dueDate: string | null, done: boolean) {
  if (!dueDate) return null
  const ts = Date.parse(dueDate)
  if (Number.isNaN(ts)) return null
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const d = Math.round((new Date(ts).setHours(0, 0, 0, 0) - today.getTime()) / 86_400_000)
  const label = new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  if (done) return { label, cls: 'text-slate-400' }
  if (d < 0) return { label: `${label} · ${Math.abs(d)}d overdue`, cls: 'text-rose-600' }
  if (d === 0) return { label: `${label} · today`, cls: 'text-amber-600' }
  if (d <= 7) return { label: `${label} · in ${d}d`, cls: 'text-amber-600' }
  return { label, cls: 'text-slate-500' }
}

/**
 * `canManage` false leaves only checking steps off, which any case-team member
 * may do; applying, adding, reordering, reassigning, and deleting need
 * manage_assigned_cases on the server.
 */
export default function CaseWorkflowPanel({ leadId, canManage = true }: { leadId: string; canManage?: boolean }) {
  const navigate = useNavigate()
  const [loading, setLoading] = useState(true)
  const [workflow, setWorkflow] = useState<CaseWorkflow | null>(null)
  const [canApply, setCanApply] = useState(false)
  const [appliedName, setAppliedName] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [pendingId, setPendingId] = useState<string | null>(null)
  const [members, setMembers] = useState<FirmMemberOption[]>([])
  const [canAssign, setCanAssign] = useState(false)
  const [stepToDelete, setStepToDelete] = useState<CaseWorkflowStep | null>(null)
  const [panelError, setPanelError] = useState<string | null>(null)
  // Completed phases stay in the history (CP-582) but collapse by default so
  // the current phase is the focus. Users can expand any phase to review it.
  const [expandedPhases, setExpandedPhases] = useState<Record<number, boolean>>({})

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await getCaseWorkflow(leadId)
      setWorkflow(res.workflow)
      setCanApply(res.canApply)
      setAppliedName(res.appliedWorkflow?.name ?? null)
      setMembers(res.members ?? [])
      setCanAssign(res.canAssign ?? false)
    } finally {
      setLoading(false)
    }
  }, [leadId])

  useEffect(() => {
    load()
  }, [load])

  const apply = async () => {
    setBusy(true)
    try {
      const res = await applyCaseWorkflow(leadId)
      setWorkflow(res.workflow)
      setCanApply(false)
    } catch (e: any) {
      setPanelError(e?.response?.data?.error || 'Failed to apply workflow')
    } finally {
      setBusy(false)
    }
  }

  const toggle = async (step: CaseWorkflowStep) => {
    if (step.readOnly) return
    const next = step.status === 'done' ? 'pending' : 'done'
    setPendingId(step.id)
    try {
      const res = await updateCaseWorkflowStep(leadId, step.id, next)
      setWorkflow(res.workflow)
    } catch {
      load()
    } finally {
      setPendingId(null)
    }
  }

  const assign = async (step: CaseWorkflowStep, firmMemberId: string | null) => {
    if (step.readOnly) return
    setPendingId(step.id)
    try {
      const res = await assignCaseWorkflowStep(leadId, step.id, firmMemberId)
      setWorkflow(res.workflow)
    } catch (e: any) {
      setPanelError(e?.response?.data?.error || 'Failed to assign step')
      load()
    } finally {
      setPendingId(null)
    }
  }

  const addStep = async (payload: Parameters<typeof addCaseWorkflowStep>[1]) => {
    const res = await addCaseWorkflowStep(leadId, payload)
    setWorkflow(res.workflow)
  }

  const removeStep = (step: CaseWorkflowStep) => setStepToDelete(step)

  // Drag-and-drop reordering. `dropAt` is the stage + insertion index under the
  // pointer, drawn as a line so the attorney sees where the step will land.
  const [dragStepId, setDragStepId] = useState<string | null>(null)
  const [dropAt, setDropAt] = useState<{ phaseOrder: number; stageOrder: number; index: number } | null>(null)

  const moveStep = async (
    stepId: string,
    phase: CaseWorkflowPhase,
    stage: CaseWorkflowStage,
    targetIndex: number,
  ) => {
    if (!workflow) return
    const withoutStep = stage.steps.filter((s) => s.id !== stepId)
    const fromIndex = stage.steps.findIndex((s) => s.id === stepId)
    // Dropping below its own slot in the same stage shifts the target up by one.
    const index = fromIndex >= 0 && fromIndex < targetIndex ? targetIndex - 1 : targetIndex
    const clamped = Math.max(0, Math.min(index, withoutStep.length))
    if (fromIndex === clamped) return
    const moving =
      stage.steps.find((s) => s.id === stepId) ??
      workflow.phases.flatMap((p) => p.stages.flatMap((st) => st.steps)).find((s) => s.id === stepId)
    if (!moving) return
    const ordered = [...withoutStep.slice(0, clamped), moving, ...withoutStep.slice(clamped)]

    // Optimistic: show the new order immediately, then take the server's copy.
    setWorkflow({
      ...workflow,
      phases: workflow.phases.map((p) => ({
        ...p,
        stages: p.stages.map((st) =>
          p.order === phase.order && st.order === stage.order
            ? { ...st, steps: ordered }
            : { ...st, steps: st.steps.filter((s) => s.id !== stepId) },
        ),
      })),
    })
    setPendingId(stepId)
    try {
      const res = await reorderCaseWorkflowSteps(leadId, {
        phaseName: phase.name,
        phaseOrder: phase.order,
        stageName: stage.name,
        stageOrder: stage.order,
        itemIds: ordered.map((s) => s.id),
      })
      setWorkflow(res.workflow)
    } catch (e: any) {
      setPanelError(e?.response?.data?.error || 'Failed to reorder steps')
      load()
    } finally {
      setPendingId(null)
    }
  }

  const endDrag = () => {
    setDragStepId(null)
    setDropAt(null)
  }

  const confirmRemoveStep = async () => {
    const step = stepToDelete
    if (!step) return
    setPendingId(step.id)
    try {
      const res = await deleteCaseWorkflowStep(leadId, step.id)
      setWorkflow(res.workflow)
      setStepToDelete(null)
    } catch (e: any) {
      setPanelError(e?.response?.data?.error || 'Failed to delete step')
      setStepToDelete(null)
      load()
    } finally {
      setPendingId(null)
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-16 text-sm text-slate-400">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading workflow…
      </div>
    )
  }

  if (!workflow) {
    return (
      <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50 p-8 text-center">
        <div className="flex items-center justify-center gap-1.5">
          <ListChecks className="h-8 w-8 text-slate-300" />
          <WorkflowHowItWorksTip />
        </div>
        {canApply && canManage ? (
          <>
            <p className="mt-3 text-sm text-slate-600">
              This case doesn't have a workflow yet. Apply your firm's standard workflow
              {appliedName ? ` (“${appliedName}”)` : ''} to track it through the pipeline.
            </p>
            <button
              type="button"
              onClick={apply}
              disabled={busy}
              className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-60"
            >
              <Sparkles className="h-4 w-4" /> {busy ? 'Applying…' : `Apply workflow`}
            </button>
          </>
        ) : (
          <p className="mt-3 text-sm text-slate-500">
            No workflow is available. A firm admin needs to create and apply a standard workflow from the Firm
            Dashboard → Workflow tab.
          </p>
        )}
      </div>
    )
  }

  const pct = workflow.totalSteps ? Math.round((workflow.completedSteps / workflow.totalSteps) * 100) : 0

  return (
    <div className="space-y-4">
      <ConfirmDialog
        open={Boolean(stepToDelete)}
        title="Delete step?"
        message={
          stepToDelete ? (
            <>
              This will permanently delete <span className="font-semibold">"{stepToDelete.title}"</span> from this
              case's workflow. This can't be undone.
            </>
          ) : undefined
        }
        confirmLabel="Delete step"
        busy={Boolean(pendingId) && pendingId === stepToDelete?.id}
        onConfirm={() => void confirmRemoveStep()}
        onCancel={() => setStepToDelete(null)}
      />
      {panelError && (
        <div className="flex items-start justify-between gap-3 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700">
          <span>{panelError}</span>
          <button
            type="button"
            onClick={() => setPanelError(null)}
            className="shrink-0 text-rose-500 transition hover:text-rose-700"
            aria-label="Dismiss"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
      {/* Header + overall progress */}
      <div className="rounded-xl border border-slate-200 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <h3 className="truncate text-base font-semibold text-slate-900">{workflow.name}</h3>
              <WorkflowHowItWorksTip />
            </div>
            {workflow.description && <p className="mt-0.5 text-xs text-slate-500">{workflow.description}</p>}
          </div>
          <span className="text-sm font-semibold text-slate-700">
            {workflow.completedSteps}/{workflow.totalSteps} done · {pct}%
          </span>
        </div>
        <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-slate-100">
          <div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${pct}%` }} />
        </div>

        {/* Visual pipeline strip */}
        <PipelineStrip phases={workflow.phases} currentOrder={workflow.currentPhaseOrder} />
        <p className="mt-2 text-xs text-slate-500">
          Completed phases stay visible as case history. They collapse once done so the current phase stays in focus.
        </p>
      </div>

      {/* Phases → stages → steps */}
      <div className="space-y-4">
        {workflow.phases.map((phase) => {
          const isCurrent = phase.order === workflow.currentPhaseOrder
          const phaseComplete = phase.totalSteps > 0 && phase.completedSteps >= phase.totalSteps
          const phasePct = phase.totalSteps ? Math.round((phase.completedSteps / phase.totalSteps) * 100) : 0
          // Current phase always open; completed phases start collapsed (CP-582).
          const isExpanded = expandedPhases[phase.order] ?? (isCurrent || !phaseComplete)
          return (
            <div
              key={phase.order}
              className={`overflow-hidden rounded-xl border ${
                isCurrent
                  ? 'border-indigo-300 ring-1 ring-indigo-200'
                  : phaseComplete
                    ? 'border-emerald-200'
                    : 'border-slate-200'
              }`}
            >
              <button
                type="button"
                onClick={() => setExpandedPhases((prev) => ({ ...prev, [phase.order]: !isExpanded }))}
                className={`flex w-full items-center justify-between gap-2 border-b px-4 py-2.5 text-left ${
                  isCurrent
                    ? 'border-indigo-100 bg-indigo-50/60'
                    : phaseComplete
                      ? 'border-emerald-100 bg-emerald-50/50'
                      : 'border-slate-100 bg-slate-50/70'
                }`}
              >
                <div className="flex items-center gap-2">
                  <span
                    className={`flex h-6 w-6 items-center justify-center rounded-full text-xs font-bold text-white ${
                      phaseComplete ? 'bg-emerald-600' : 'bg-indigo-600'
                    }`}
                  >
                    {phaseComplete ? <CheckCircle2 className="h-3.5 w-3.5" /> : phase.order + 1}
                  </span>
                  <span className="font-semibold text-slate-900">{phase.name}</span>
                  {isCurrent && (
                    <span className="rounded-full bg-indigo-600 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">
                      Current
                    </span>
                  )}
                  {phaseComplete && !isCurrent && (
                    <span className="rounded-full bg-emerald-600 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">
                      Done
                    </span>
                  )}
                </div>
                <span className="text-xs font-medium text-slate-500">
                  {phase.completedSteps}/{phase.totalSteps} · {phasePct}% · {isExpanded ? 'Hide' : 'Show'}
                </span>
              </button>

              {isExpanded && (
                <div className="space-y-3 p-3">
                  {phase.stages.map((stage) => {
                    const stageDone = stage.steps.filter((s) => s.status === 'done' || s.status === 'skipped').length
                    return (
                      <div key={stage.order} className="rounded-lg border border-slate-200">
                        <div className="flex items-center justify-between gap-2 border-b border-slate-100 bg-white px-3 py-2">
                          <span className="text-sm font-semibold text-slate-700">{stage.name}</span>
                          <span className="text-xs text-slate-400">
                            {stageDone}/{stage.steps.length}
                          </span>
                        </div>
                        <ul
                          className={`divide-y divide-slate-100 ${
                            dragStepId && stage.steps.length === 0 ? 'min-h-[2.5rem]' : ''
                          }`}
                          onDragOver={(e) => {
                            if (!dragStepId) return
                            e.preventDefault()
                            if (e.target === e.currentTarget) {
                              setDropAt({ phaseOrder: phase.order, stageOrder: stage.order, index: stage.steps.length })
                            }
                          }}
                          onDrop={(e) => {
                            e.preventDefault()
                            const target = dropAt
                            const stepId = dragStepId
                            endDrag()
                            if (!stepId || !target || target.phaseOrder !== phase.order || target.stageOrder !== stage.order) return
                            void moveStep(stepId, phase, stage, target.index)
                          }}
                        >
                          {stage.steps.map((step, index) => {
                            const lineBefore =
                              dropAt?.phaseOrder === phase.order && dropAt.stageOrder === stage.order && dropAt.index === index
                            const lineAfter =
                              index === stage.steps.length - 1 &&
                              dropAt?.phaseOrder === phase.order &&
                              dropAt.stageOrder === stage.order &&
                              dropAt.index === stage.steps.length
                            return (
                              <StepItem
                                key={step.id}
                                step={step}
                                pending={pendingId === step.id}
                                members={members}
                                canAssign={canAssign && canManage}
                                canManage={canManage}
                                dragging={dragStepId === step.id}
                                dropLine={lineBefore ? 'before' : lineAfter ? 'after' : null}
                                canMoveUp={index > 0}
                                canMoveDown={index < stage.steps.length - 1}
                                onMoveUp={() => void moveStep(step.id, phase, stage, index - 1)}
                                onMoveDown={() => void moveStep(step.id, phase, stage, index + 2)}
                                onDragStart={(e) => {
                                  e.dataTransfer.effectAllowed = 'move'
                                  e.dataTransfer.setData('text/plain', step.id)
                                  setDragStepId(step.id)
                                }}
                                onDragOver={(e) => {
                                  if (!dragStepId) return
                                  e.preventDefault()
                                  const rect = e.currentTarget.getBoundingClientRect()
                                  const below = e.clientY > rect.top + rect.height / 2
                                  setDropAt({ phaseOrder: phase.order, stageOrder: stage.order, index: below ? index + 1 : index })
                                }}
                                onDragEnd={endDrag}
                                onToggle={() => toggle(step)}
                                onAssign={(firmMemberId) => assign(step, firmMemberId)}
                                onDelete={() => removeStep(step)}
                                onOpenTask={
                                  step.linkedTaskId
                                    ? () => navigate(`/attorney-dashboard/cases/${leadId}/tasks`)
                                    : undefined
                                }
                              />
                            )
                          })}
                        </ul>
                        {canManage && (
                          <AddStepRow
                            members={members}
                            canAssign={canAssign}
                            onAdd={(payload) =>
                              addStep({
                                ...payload,
                                phaseName: phase.name,
                                phaseOrder: phase.order,
                                stageName: stage.name,
                                stageOrder: stage.order,
                              })
                            }
                          />
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

/** Hover tip explaining how this case workflow works for the attorney / staff. */
function WorkflowHowItWorksTip() {
  return (
    <span className="group relative inline-flex shrink-0">
      <button
        type="button"
        className="rounded-full p-0.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-300"
        aria-label="How this workflow works for you"
      >
        <Info className="h-4 w-4" />
      </button>
      <span
        role="tooltip"
        className="pointer-events-none absolute left-0 top-7 z-30 hidden w-72 rounded-lg border border-slate-200 bg-white p-3 text-left text-xs leading-relaxed text-slate-600 shadow-lg group-hover:block group-focus-within:block"
      >
        <span className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wide text-slate-500">
          How this works for you
        </span>
        This is your pipeline progress map for the case. Mark day-to-day work done on the Tasks tab — matching steps
        update here automatically (and docs already on file can cross steps off too). Steps with a linked task prefer
        “Open task”; you can still override manually or add a custom step. Sparkle steps update from case activity.
        Finished phases stay as history.
      </span>
    </span>
  )
}

function PipelineStrip({
  phases,
  currentOrder,
}: {
  phases: CaseWorkflowPhase[]
  currentOrder: number | null
}) {
  if (phases.length === 0) return null
  return (
    <div className="mt-4 flex items-stretch gap-1 overflow-x-auto">
      {phases.map((phase) => {
        const pct = phase.totalSteps ? Math.round((phase.completedSteps / phase.totalSteps) * 100) : 0
        const complete = phase.totalSteps > 0 && phase.completedSteps >= phase.totalSteps
        const isCurrent = phase.order === currentOrder
        return (
          <div
            key={phase.order}
            className={`min-w-[120px] flex-1 rounded-lg border px-3 py-2 ${
              isCurrent
                ? 'border-indigo-300 bg-indigo-50'
                : complete
                  ? 'border-emerald-200 bg-emerald-50'
                  : 'border-slate-200 bg-slate-50'
            }`}
            title={`${phase.name} — ${phase.completedSteps}/${phase.totalSteps}`}
          >
            <div className="flex items-center gap-1.5">
              {complete ? (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
              ) : (
                <span
                  className={`h-3.5 w-3.5 shrink-0 rounded-full ${isCurrent ? 'bg-indigo-500' : 'bg-slate-300'}`}
                />
              )}
              <span className="min-w-0 truncate text-xs font-semibold text-slate-700">{phase.name}</span>
            </div>
            <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/70">
              <div
                className={`h-full rounded-full ${complete ? 'bg-emerald-500' : 'bg-indigo-400'}`}
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>
        )
      })}
    </div>
  )
}

function StepItem({
  step,
  pending,
  members,
  canAssign,
  canManage,
  onToggle,
  onAssign,
  onDelete,
  onOpenTask,
  dragging,
  dropLine,
  canMoveUp,
  canMoveDown,
  onMoveUp,
  onMoveDown,
  onDragStart,
  onDragOver,
  onDragEnd,
}: {
  step: CaseWorkflowStep
  pending: boolean
  members: FirmMemberOption[]
  canAssign: boolean
  canManage: boolean
  onToggle: () => void
  onAssign: (firmMemberId: string | null) => void
  onDelete: () => void
  onOpenTask?: () => void
  dragging: boolean
  dropLine: 'before' | 'after' | null
  canMoveUp: boolean
  canMoveDown: boolean
  onMoveUp: () => void
  onMoveDown: () => void
  onDragStart: (e: React.DragEvent<HTMLLIElement>) => void
  onDragOver: (e: React.DragEvent<HTMLLIElement>) => void
  onDragEnd: () => void
}) {
  const done = step.status === 'done'
  const due = dueMeta(step.dueDate, done)
  const TypeIcon = STEP_ICON[step.stepType] || ClipboardList
  // Linked steps are task-driven: show status, prefer Open task, demote manual check-off.
  const taskDriven = Boolean(step.linkedTaskId) && !step.readOnly

  return (
    <li
      draggable={canManage}
      onDragStart={canManage ? onDragStart : undefined}
      onDragOver={canManage ? onDragOver : undefined}
      onDragEnd={canManage ? onDragEnd : undefined}
      className={`group relative flex items-start gap-2 py-2.5 pl-1.5 pr-4 ${dragging ? 'opacity-40' : ''}`}
    >
      {dropLine ? (
        <span
          aria-hidden
          className={`pointer-events-none absolute inset-x-2 h-0.5 rounded bg-brand-500 ${
            dropLine === 'before' ? '-top-px' : '-bottom-px'
          }`}
        />
      ) : null}
      <div className={`flex shrink-0 flex-col items-center pt-0.5 ${canManage ? '' : 'invisible'}`}>
        <span
          className="cursor-grab text-slate-300 transition hover:text-slate-500 active:cursor-grabbing"
          title="Drag to reorder"
          aria-hidden
        >
          <GripVertical className="h-4 w-4" />
        </span>
        <button
          type="button"
          onClick={onMoveUp}
          disabled={!canManage || !canMoveUp || pending}
          className="text-slate-300 opacity-0 transition hover:text-slate-600 focus:opacity-100 disabled:invisible group-hover:opacity-100"
          aria-label="Move step up"
          title="Move up"
        >
          <ChevronUp className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={onMoveDown}
          disabled={!canManage || !canMoveDown || pending}
          className="text-slate-300 opacity-0 transition hover:text-slate-600 focus:opacity-100 disabled:invisible group-hover:opacity-100"
          aria-label="Move step down"
          title="Move down"
        >
          <ChevronDown className="h-3.5 w-3.5" />
        </button>
      </div>
      {step.readOnly ? (
        /* AI milestone: read-only, derived status. */
        <span className="mt-0.5 shrink-0" title="Tracked automatically">
          {done ? (
            <CheckCircle2 className="h-5 w-5 text-violet-500" />
          ) : (
            <Sparkles className="h-5 w-5 text-violet-300" />
          )}
        </span>
      ) : taskDriven ? (
        <span
          className="mt-0.5 shrink-0"
          title="Status follows the linked Tasks-tab item"
        >
          {pending ? (
            <Loader2 className="h-5 w-5 animate-spin text-slate-300" />
          ) : done ? (
            <CheckCircle2 className="h-5 w-5 text-emerald-500" />
          ) : (
            <Circle className="h-5 w-5 text-slate-300" />
          )}
        </span>
      ) : (
        <button
          type="button"
          onClick={onToggle}
          disabled={pending}
          className="mt-0.5 shrink-0 text-slate-300 hover:text-emerald-500 disabled:opacity-50"
          title={done ? 'Mark not done' : 'Mark done'}
        >
          {pending ? (
            <Loader2 className="h-5 w-5 animate-spin text-slate-300" />
          ) : done ? (
            <CheckCircle2 className="h-5 w-5 text-emerald-500" />
          ) : (
            <Circle className="h-5 w-5" />
          )}
        </button>
      )}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <TypeIcon className={`h-3.5 w-3.5 shrink-0 ${STEP_TONE[step.stepType] || 'text-slate-400'}`} />
          <span className={`text-sm font-medium ${done ? 'text-slate-400 line-through' : 'text-slate-800'}`}>
            {step.title}
          </span>
          {step.readOnly && (
            <span className="rounded bg-violet-50 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-violet-600 ring-1 ring-violet-200">
              {done ? 'Auto · done' : 'Auto'}
            </span>
          )}
          {taskDriven && (
            <span className="rounded bg-sky-50 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-sky-700 ring-1 ring-sky-200">
              From Tasks
            </span>
          )}
          {step.required && !step.readOnly && (
            <span className="rounded bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-rose-600 ring-1 ring-rose-200">
              Required
            </span>
          )}
          {step.blocksStage === false && (
            <span
              className="rounded bg-sky-50 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-sky-700 ring-1 ring-sky-200"
              title={
                step.stepType === 'deadline' && step.required
                  ? 'Stays open for the life of the case. It does not hold this stage open.'
                  : 'Tracked here from the Tasks tab. It does not hold this stage open.'
              }
            >
              {step.stepType === 'deadline' && step.required ? 'Ongoing deadline' : 'Tracked'}
            </span>
          )}
          {step.custom && (
            <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-emerald-600 ring-1 ring-emerald-200">
              Added
            </span>
          )}
        </div>
        {step.description && <p className="mt-0.5 text-xs text-slate-500">{step.description}</p>}
        {!!step.reviewSuggestions?.length && (
          <ul aria-label="Optional AI reviews" className="mt-2 space-y-1">
            {step.reviewSuggestions.map((suggestion) => (
              <li key={suggestion.id} className="rounded border border-sky-100 bg-sky-50 px-2 py-1 text-xs text-slate-600">
                <p className="font-medium">Optional review: {suggestion.title}</p>
                <p>{suggestion.description}</p>
              </li>
            ))}
          </ul>
        )}
        {taskDriven && (
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            {onOpenTask ? (
              <button
                type="button"
                onClick={onOpenTask}
                className="inline-flex items-center gap-1 rounded-md bg-brand-50 px-2 py-1 text-xs font-semibold text-brand-700 ring-1 ring-brand-200 transition hover:bg-brand-100"
              >
                <ExternalLink className="h-3 w-3" />
                Open task
              </button>
            ) : null}
            <button
              type="button"
              onClick={onToggle}
              disabled={pending}
              className="text-xs font-medium text-slate-400 underline-offset-2 transition hover:text-slate-600 hover:underline disabled:opacity-50"
            >
              {done ? 'Reopen here' : 'Mark done here'}
            </button>
          </div>
        )}
        <div className="mt-1 flex flex-wrap items-center gap-3 text-xs">
          {!step.readOnly && canAssign ? (
            <span
              className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 ${
                step.assignedFirmMemberId
                  ? 'bg-indigo-50 text-indigo-700 ring-1 ring-indigo-200'
                  : 'text-slate-500'
              }`}
            >
              <User className="h-3.5 w-3.5" />
              <select
                className="max-w-[160px] truncate bg-transparent pr-4 text-xs focus:outline-none disabled:opacity-60"
                value={step.assignedFirmMemberId ?? ''}
                disabled={pending}
                onChange={(e) => onAssign(e.target.value || null)}
              >
                <option value="">
                  {/confirm signed (retainer|representation)|conflict check|send retainer to client/i.test(step.title)
                    ? 'Auto'
                    : step.assigneeRole
                      ? `${ROLE_LABELS[step.assigneeRole] || step.assigneeRole} (role)`
                      : 'Unassigned'}
                </option>
                {members.map((m) => (
                  <option key={m.firmMemberId} value={m.firmMemberId}>
                    {m.name}
                  </option>
                ))}
              </select>
            </span>
          ) : /confirm signed (retainer|representation)|conflict check|send retainer to client/i.test(step.title) ? (
            <span
              className="inline-flex items-center gap-1 rounded-md bg-slate-50 px-1.5 py-0.5 text-slate-600 ring-1 ring-slate-200"
              title="System-handled by default"
            >
              <User className="h-3.5 w-3.5" />
              {step.assignedName || 'Auto'}
            </span>
          ) : step.assignedName ? (
            <span className="inline-flex items-center gap-1 text-indigo-700">
              <User className="h-3.5 w-3.5" />
              {step.assignedName}
            </span>
          ) : step.readOnly || done ? (
            <span className="inline-flex items-center gap-1 text-slate-400">
              <User className="h-3.5 w-3.5" />
              Auto
            </span>
          ) : step.assigneeRole ? (
            <span className="inline-flex items-center gap-1 text-slate-500">
              <User className="h-3.5 w-3.5" />
              {ROLE_LABELS[step.assigneeRole] || step.assigneeRole}
            </span>
          ) : null}
          {due && (
            <span className={`inline-flex items-center gap-1 ${due.cls}`}>
              <Clock className="h-3.5 w-3.5" />
              {due.label}
            </span>
          )}
          {step.templateId && (
            <span className="inline-flex items-center gap-1 text-slate-400">
              <FileText className="h-3.5 w-3.5" /> Linked doc
            </span>
          )}
        </div>
      </div>
      {step.custom && canManage && (
        <button
          type="button"
          onClick={onDelete}
          disabled={pending}
          className="mt-0.5 shrink-0 text-slate-300 transition hover:text-rose-600 disabled:opacity-50"
          title="Delete step"
          aria-label="Delete step"
        >
          <Trash2 className="h-4 w-4" />
        </button>
      )}
    </li>
  )
}

/** Inline "add an ad-hoc workflow step" control shown at the bottom of every stage. */
function AddStepRow({
  members,
  canAssign,
  onAdd,
}: {
  members: FirmMemberOption[]
  canAssign: boolean
  onAdd: (payload: {
    title: string
    firmMemberId?: string | null
    dueDate?: string | null
    required?: boolean
  }) => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState('')
  const [firmMemberId, setFirmMemberId] = useState('')
  const [dueDate, setDueDate] = useState('')
  const [required, setRequired] = useState(false)
  const [saving, setSaving] = useState(false)
  const [addError, setAddError] = useState<string | null>(null)

  const reset = () => {
    setTitle('')
    setFirmMemberId('')
    setDueDate('')
    setRequired(false)
  }

  const submit = async () => {
    if (!title.trim() || saving) return
    setSaving(true)
    setAddError(null)
    try {
      await onAdd({
        title: title.trim(),
        firmMemberId: firmMemberId || null,
        dueDate: dueDate || null,
        required,
      })
      reset()
      setOpen(false)
    } catch (e: any) {
      setAddError(e?.response?.data?.error || 'Failed to add step')
    } finally {
      setSaving(false)
    }
  }

  if (!open) {
    return (
      <div className="border-t border-slate-100 px-3 py-2">
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-brand-700 transition hover:text-brand-800"
        >
          <Plus className="h-3.5 w-3.5" /> Add step
        </button>
      </div>
    )
  }

  return (
    <div className="border-t border-slate-100 bg-slate-50/60 px-3 py-3">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold text-slate-600">New step</span>
        <button
          type="button"
          onClick={() => {
            reset()
            setOpen(false)
          }}
          className="grid h-6 w-6 place-items-center rounded text-slate-400 transition hover:bg-white hover:text-slate-600"
          aria-label="Cancel"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      <div className="mt-2 space-y-2">
        {addError && (
          <p className="rounded-lg bg-rose-50 px-2.5 py-1.5 text-xs font-medium text-rose-700">{addError}</p>
        )}
        <input
          autoFocus
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit()
          }}
          placeholder="e.g. Follow up with adjuster"
          className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm focus:border-brand-500 focus:ring-2 focus:ring-brand-500/30"
        />
        <div className="flex flex-wrap items-center gap-2">
          {canAssign && (
            <select
              value={firmMemberId}
              onChange={(e) => setFirmMemberId(e.target.value)}
              className="rounded-lg border border-slate-300 px-2 py-1.5 text-xs text-slate-700 focus:border-brand-500 focus:ring-2 focus:ring-brand-500/30"
            >
              <option value="">Unassigned</option>
              {members.map((m) => (
                <option key={m.firmMemberId} value={m.firmMemberId}>
                  {m.name}
                </option>
              ))}
            </select>
          )}
          <input
            type="date"
            value={dueDate}
            onChange={(e) => setDueDate(e.target.value)}
            className="rounded-lg border border-slate-300 px-2 py-1.5 text-xs text-slate-700 focus:border-brand-500 focus:ring-2 focus:ring-brand-500/30"
          />
          <label className="inline-flex items-center gap-1.5 text-xs text-slate-600">
            <input type="checkbox" checked={required} onChange={(e) => setRequired(e.target.checked)} />
            Required
          </label>
          <button
            type="button"
            onClick={submit}
            disabled={!title.trim() || saving}
            className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-brand-700 disabled:opacity-60"
          >
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
            Add
          </button>
        </div>
      </div>
    </div>
  )
}
