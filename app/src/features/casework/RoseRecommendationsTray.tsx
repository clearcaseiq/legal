/**
 * Rose's suggestions for this case, one at a time: review the details, add it
 * as a live task, or dismiss it with a reason. Nothing here becomes work until
 * a person accepts it.
 */
import { useState } from 'react'
import { BadgeCheck, Bot, ChevronDown, ChevronRight, Eye, Loader2, X } from 'lucide-react'
import { approveLeadTask, deleteLeadTask, type TaskDismissReason } from '../../lib/api'

export type RoseSuggestion = {
  id: string
  title: string
  notes?: string | null
  dueDate?: string | null
  priority?: string | null
  parent?: { key: string; label: string } | null
}

const DISMISS_OPTIONS: Array<{ id: TaskDismissReason; label: string }> = [
  { id: 'already_done', label: 'Already done' },
  { id: 'not_relevant', label: 'Not relevant to this case' },
  { id: 'wrong_timing', label: 'Not now' },
  { id: 'duplicate', label: 'Duplicate of another task' },
  { id: 'other', label: 'Other' },
]

type Props = {
  leadId: string
  suggestions: RoseSuggestion[]
  canManage: boolean
  onReview: (taskId: string) => void
  onChanged: () => Promise<void> | void
  onMessage: (tone: 'ok' | 'err', text: string) => void
}

export default function RoseRecommendationsTray({ leadId, suggestions, canManage, onReview, onChanged, onMessage }: Props) {
  const [open, setOpen] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [dismissing, setDismissing] = useState<string | null>(null)

  if (!suggestions.length) return null

  const accept = async (s: RoseSuggestion) => {
    setBusy(s.id)
    try {
      await approveLeadTask(leadId, s.id)
      onMessage('ok', `Added "${s.title}" to the case.`)
      await onChanged()
    } catch (err: any) {
      onMessage('err', err?.response?.data?.error || 'Could not add that task.')
    } finally {
      setBusy(null)
    }
  }

  const dismiss = async (s: RoseSuggestion, reason: TaskDismissReason) => {
    setBusy(s.id)
    try {
      await deleteLeadTask(leadId, s.id, reason)
      setDismissing(null)
      onMessage('ok', `Dismissed "${s.title}". Restore it from Deleted tasks if needed.`)
      await onChanged()
    } catch (err: any) {
      onMessage('err', err?.response?.data?.error || 'Could not dismiss that suggestion.')
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="rounded-xl border border-violet-200 bg-violet-50/40" aria-label="Rose recommendations">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-2 px-4 py-2.5 text-left"
      >
        <span className="flex items-center gap-2">
          {open ? <ChevronDown className="h-4 w-4 text-violet-400" /> : <ChevronRight className="h-4 w-4 text-violet-400" />}
          <Bot className="h-4 w-4 text-violet-600" />
          <span className="text-sm font-semibold text-slate-800">Rose recommends</span>
          <span className="rounded-full bg-violet-100 px-2 py-0.5 text-[11px] font-semibold text-violet-700">{suggestions.length}</span>
        </span>
        <span className="text-[11px] text-slate-500">Not tasks until you add them</span>
      </button>
      {open ? (
        <ul className="divide-y divide-violet-100 border-t border-violet-100 bg-white/70">
          {suggestions.map((s) => {
            const rowBusy = busy === s.id
            return (
              <li key={s.id} className="px-4 py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-slate-800">{s.title}</p>
                    {s.parent || s.notes ? (
                      <p className="truncate text-[11px] text-slate-500">
                        {[s.parent?.label, s.notes?.split('\n')[0]].filter(Boolean).join(' · ')}
                      </p>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onReview(s.id)}
                      className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 text-[11px] font-semibold text-slate-600 transition hover:bg-slate-50"
                      title="Open the suggestion's details"
                    >
                      <Eye className="h-3.5 w-3.5" /> Review
                    </button>
                    {canManage ? (
                      <>
                        <button
                          type="button"
                          onClick={() => void accept(s)}
                          disabled={rowBusy}
                          className="inline-flex h-7 items-center gap-1 rounded-md bg-emerald-600 px-2 text-[11px] font-semibold text-white transition hover:bg-emerald-700 disabled:opacity-50"
                          title="Add it as a live task and assign it"
                        >
                          {rowBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <BadgeCheck className="h-3.5 w-3.5" />} Add task
                        </button>
                        <button
                          type="button"
                          onClick={() => setDismissing((cur) => (cur === s.id ? null : s.id))}
                          disabled={rowBusy}
                          aria-expanded={dismissing === s.id}
                          className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] font-semibold text-slate-500 transition hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50"
                        >
                          <X className="h-3.5 w-3.5" /> Dismiss
                        </button>
                      </>
                    ) : null}
                  </div>
                </div>
                {dismissing === s.id ? (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5" role="group" aria-label="Why dismiss it?">
                    <span className="text-[11px] font-semibold text-slate-500">Why?</span>
                    {DISMISS_OPTIONS.map((o) => (
                      <button
                        key={o.id}
                        type="button"
                        onClick={() => void dismiss(s, o.id)}
                        disabled={rowBusy}
                        className="rounded-full border border-slate-200 bg-white px-2.5 py-0.5 text-[11px] font-medium text-slate-600 transition hover:border-rose-300 hover:text-rose-700 disabled:opacity-50"
                      >
                        {o.label}
                      </button>
                    ))}
                  </div>
                ) : null}
              </li>
            )
          })}
        </ul>
      ) : null}
    </section>
  )
}
