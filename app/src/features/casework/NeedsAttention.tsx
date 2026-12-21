/**
 * The Overview's prioritized work list. Items come from `buildAttentionItems`,
 * which has already merged readiness gaps, stage-relevant health alerts, demand
 * blockers, deadlines and the statute of limitations into one entry per piece
 * of work. Deadlines and limitation clocks are pinned and never folded away.
 */
import { useState } from 'react'
import { AlertOctagon, AlertTriangle, ChevronDown, Circle, Loader2 } from 'lucide-react'
import type { CaseGapOverrideState } from '../../lib/api'
import type { AttentionItem, AttentionSeverity } from './caseAttention'
import { ACTION_META, type CaseIntelligenceState } from './CaseIntelligencePanel'

const VISIBLE = 5

const SEVERITY_META: Record<AttentionSeverity, { Icon: typeof Circle; cls: string; label: string }> = {
  critical: { Icon: AlertOctagon, cls: 'text-rose-600', label: 'Critical' },
  high: { Icon: AlertTriangle, cls: 'text-amber-600', label: 'High' },
  medium: { Icon: Circle, cls: 'text-amber-400', label: 'Medium' },
  low: { Icon: Circle, cls: 'text-slate-300', label: 'Low' },
}

const SECTION_LABEL: Record<string, string> = {
  tasks: 'Tasks',
  documents: 'Documents',
  insurance: 'Insurance',
  damages: 'Damages',
  medical: 'Medical',
  liability: 'Liability',
  demand: 'Demand',
  negotiation: 'Negotiation',
  notes: 'Notes',
}

function dueLabel(value?: string | null) {
  if (!value) return null
  const t = Date.parse(value)
  return Number.isNaN(t) ? null : `due ${new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`
}

export default function NeedsAttention({
  items,
  loading,
  intel,
  onGoSection,
}: {
  items: AttentionItem[]
  /** Some sources are still loading; the list may grow. */
  loading: boolean
  intel: CaseIntelligenceState
  onGoSection: (section: string) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const [asideFor, setAsideFor] = useState<string | null>(null)
  const [asideReason, setAsideReason] = useState('')
  const [asideBusy, setAsideBusy] = useState(false)
  const [asideError, setAsideError] = useState<string | null>(null)

  const pinned = items.filter((i) => i.pinned)
  const rest = items.filter((i) => !i.pinned)
  const shown = expanded ? rest : rest.slice(0, VISIBLE)
  const hidden = rest.length - shown.length

  const setAside = async (item: AttentionItem, state: CaseGapOverrideState) => {
    if (!item.gap) return
    setAsideBusy(true)
    setAsideError(null)
    try {
      await intel.setGapState(item.gap, state, asideReason)
      setAsideFor(null)
      setAsideReason('')
    } catch (e: any) {
      setAsideError(e?.response?.data?.error || 'Could not update this item')
    } finally {
      setAsideBusy(false)
    }
  }

  const row = (item: AttentionItem) => {
    const meta = SEVERITY_META[item.severity]
    const gap = item.gap
    const status = gap?.tracking?.status ?? 'open'
    const primary = gap && status === 'open' && !item.task ? gap.actions[0] : undefined
    const actionState = primary && gap ? intel.actioned[`${gap.key}:${primary}`] : undefined
    const task = item.task
    const taskLine = task
      ? [task.title !== item.title ? task.title : null, task.assignedTo || task.assignedRole, dueLabel(task.dueDate)].filter(Boolean).join(' · ')
      : null
    return (
      <li key={item.key} className="py-2.5">
        <div className="flex items-start gap-2.5">
          <meta.Icon className={`mt-0.5 h-4 w-4 shrink-0 ${meta.cls}`} aria-label={meta.label} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="text-sm font-medium text-slate-900">{item.title}</span>
              {item.blocksDemand ? (
                <span className="rounded-full bg-rose-50 px-2 py-0.5 text-[10px] font-semibold text-rose-700 ring-1 ring-inset ring-rose-200">Blocks demand</span>
              ) : null}
            </div>
            {item.detail ? <p className="text-xs text-slate-500">{item.detail}</p> : null}
            {taskLine ? <p className="text-xs text-indigo-700">Task: {taskLine}</p> : null}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {primary ? (
              <button
                type="button"
                disabled={!!actionState}
                onClick={() => void intel.runAction(gap!, primary)}
                className="inline-flex items-center gap-1 rounded-lg bg-white px-2 py-1 text-xs font-semibold text-slate-700 ring-1 ring-inset ring-slate-200 hover:bg-brand-50 hover:text-brand-700 disabled:opacity-60"
              >
                {actionState === 'loading' ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
                {ACTION_META[primary].label}
              </button>
            ) : null}
            {item.section ? (
              <button type="button" onClick={() => onGoSection(item.section!)} className="text-xs font-semibold text-brand-700 hover:underline">
                {task ? 'Open task' : SECTION_LABEL[item.section] ?? 'Open'} →
              </button>
            ) : null}
            {gap ? (
              <button
                type="button"
                onClick={() => {
                  setAsideFor(asideFor === item.key ? null : item.key)
                  setAsideReason('')
                  setAsideError(null)
                }}
                className="text-xs font-medium text-slate-400 hover:text-slate-700"
              >
                Set aside
              </button>
            ) : null}
          </div>
        </div>
        {asideFor === item.key ? (
          <div className="ml-6 mt-2 rounded-lg bg-slate-50 p-2 ring-1 ring-inset ring-slate-200">
            <input
              value={asideReason}
              onChange={(e) => setAsideReason(e.target.value)}
              placeholder="Reason (recorded in the audit trail)"
              maxLength={500}
              className="w-full rounded-md border border-slate-200 bg-white px-2 py-1 text-xs"
            />
            <div className="mt-2 flex flex-wrap gap-1.5">
              {([
                ['dismissed', 'Dismiss'],
                ['deferred', 'Defer 2 weeks'],
                ['not_applicable', 'Not applicable'],
              ] as const).map(([state, label]) => (
                <button
                  key={state}
                  type="button"
                  disabled={asideBusy}
                  onClick={() => void setAside(item, state)}
                  className="rounded-md bg-white px-2 py-1 text-xs font-semibold text-slate-700 ring-1 ring-inset ring-slate-200 hover:bg-slate-100 disabled:opacity-60"
                >
                  {label}
                </button>
              ))}
              <button type="button" onClick={() => setAsideFor(null)} className="px-2 py-1 text-xs text-slate-500">
                Cancel
              </button>
            </div>
            {asideError ? <p className="mt-1 text-xs text-rose-700">{asideError}</p> : null}
          </div>
        ) : null}
      </li>
    )
  }

  return (
    <section aria-labelledby="needs-attention" className="rounded-xl border border-slate-200 bg-white p-4">
      <div className="flex items-center justify-between gap-2">
        <h3 id="needs-attention" className="text-sm font-semibold text-slate-900">
          Needs your attention{items.length ? ` (${items.length})` : ''}
        </h3>
        {loading ? <Loader2 className="h-4 w-4 animate-spin text-slate-400" aria-label="Loading" /> : null}
      </div>
      {items.length === 0 ? (
        <p className="mt-2 text-sm text-slate-500">{loading ? 'Checking the case…' : 'Nothing needs your attention right now.'}</p>
      ) : (
        <ul className="mt-1 divide-y divide-slate-100">
          {pinned.map(row)}
          {shown.map(row)}
        </ul>
      )}
      {hidden > 0 || expanded ? (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900"
        >
          {expanded ? 'Show fewer' : `Show ${hidden} more`}
          <ChevronDown className={`h-3.5 w-3.5 transition-transform ${expanded ? 'rotate-180' : ''}`} />
        </button>
      ) : null}
    </section>
  )
}
