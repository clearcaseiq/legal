/**
 * The limitations deadline as the attorney relies on it: what the rules
 * calculated, who verified or corrected it and why, whether it is docketed,
 * and how it ended. Staff see it read-only; every change is an attorney's and
 * is kept in the history.
 */
import { useCallback, useEffect, useState } from 'react'
import { CalendarClock, ChevronDown, ChevronRight, Loader2, Lock, ShieldCheck } from 'lucide-react'
import { getLeadSol, postLeadSolAction, type SolEventRow, type SolLifecycle } from '../../lib/api'

const STAGE_LABEL: Record<SolLifecycle['stage'], string> = {
  uncalculated: 'Not calculated',
  calculated: 'Calculated — not yet verified',
  verified: 'Verified by an attorney',
  calendared: 'Verified and docketed',
  filed: 'Suit filed',
  resolved: 'Resolved without suit',
}

const EVENT_LABEL: Record<string, string> = {
  calculated: 'Calculated',
  verified: 'Verified',
  corrected: 'Corrected',
  calendared: 'Docketed',
  filed: 'Suit filed',
  resolved: 'Resolved',
  reopened: 'Case reopened',
}

const ymd = (v?: string | null) => (v ? v.slice(0, 10) : null)
const show = (v?: string | null) =>
  v ? new Date(`${v.slice(0, 10)}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '—'

type Mode = null | 'correct' | 'resolve'

export default function SolLifecyclePanel({
  leadId,
  isAttorney,
  reloadKey,
  onChanged,
}: {
  leadId: string
  isAttorney: boolean
  /** Changes when the case's tasks change, so a docketing elsewhere shows here. */
  reloadKey?: unknown
  onChanged: () => Promise<void> | void
}) {
  const [data, setData] = useState<{ lifecycle: SolLifecycle; events: SolEventRow[] } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [mode, setMode] = useState<Mode>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [date, setDate] = useState('')
  const [reason, setReason] = useState('')
  const [outcome, setOutcome] = useState<'filed' | 'resolved'>('resolved')

  const load = useCallback(async () => {
    try {
      setData(await getLeadSol(leadId))
      setError(null)
    } catch (err: any) {
      setError(err?.response?.data?.error || 'Could not load the limitations deadline.')
    }
  }, [leadId])

  useEffect(() => {
    void load()
  }, [load, reloadKey])

  const act = async (action: 'verify' | 'correct' | 'resolve', body: Parameters<typeof postLeadSolAction>[2]) => {
    setBusy(true)
    try {
      setData(await postLeadSolAction(leadId, action, body))
      setMode(null)
      setReason('')
      setDate('')
      setError(null)
      await onChanged()
    } catch (err: any) {
      setError(err?.response?.data?.error || 'Could not update the limitations deadline.')
    } finally {
      setBusy(false)
    }
  }

  if (!data) {
    return error ? <p className="px-4 py-3 text-xs text-rose-600">{error}</p> : null
  }
  const s = data.lifecycle
  const retired = s.stage === 'filed' || s.stage === 'resolved'

  return (
    <div className="border-b border-slate-100 bg-amber-50/40 px-4 py-3" aria-label="Statute of limitations">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 text-sm font-semibold text-slate-800">
            <CalendarClock className="h-4 w-4 text-amber-600" />
            {s.effectiveDate ? show(s.effectiveDate) : 'No limitations date yet'}
            <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-600 ring-1 ring-slate-200">
              {STAGE_LABEL[s.stage]}
            </span>
          </p>
          <ul className="mt-1 space-y-0.5 text-[11px] text-slate-500">
            {s.calculatedDate ? <li>Rules calculate {show(s.calculatedDate)}.</li> : null}
            {s.verified ? (
              <li>
                {s.dateSource === 'corrected' ? 'Corrected' : 'Verified'} by {s.verified.by || 'an attorney'}
                {s.verified.reason ? `: ${s.verified.reason}` : ''}.
              </li>
            ) : null}
            {s.needsReverification ? (
              <li className="font-semibold text-rose-600">The case facts changed after verification and now give a different date. Verify again.</li>
            ) : null}
            {s.calendared ? (
              <li className={s.calendarStale ? 'font-semibold text-amber-700' : ''}>
                Docketed for {show(s.calendared.date)}
                {s.calendarStale ? ' — no longer matches; the task will move to the date in force.' : '.'}
              </li>
            ) : (
              <li>Not docketed yet.</li>
            )}
            {s.reportedOutcome ? (
              <li className="font-semibold text-amber-700">
                {s.reportedOutcome.kind === 'filed' ? 'Filing' : 'Resolution'} reported by {s.reportedOutcome.by || 'staff'}
                {s.reportedOutcome.reason ? ` (${s.reportedOutcome.reason})` : ''}. The deadline stays live until an attorney confirms it.
              </li>
            ) : null}
          </ul>
        </div>
        {isAttorney ? (
          <div className="flex shrink-0 flex-wrap gap-1.5">
            {!retired && s.effectiveDate && (!s.verified || s.needsReverification) ? (
              <button
                type="button"
                disabled={busy}
                // After the facts move, Verify adopts the new calculation; keeping the old date is a Correction, with a reason.
                onClick={() => void act('verify', s.needsReverification || s.dateSource === 'calculated' ? {} : { solDate: ymd(s.effectiveDate)! })}
                className="inline-flex h-7 items-center gap-1 rounded-md bg-emerald-600 px-2.5 text-[11px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                title={s.needsReverification ? `Rely on the recalculated date, ${show(s.calculatedDate)}` : 'Confirm this is the date to rely on'}
              >
                {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />} Verify
              </button>
            ) : null}
            {!retired ? (
              <button
                type="button"
                onClick={() => setMode((m) => (m === 'correct' ? null : 'correct'))}
                className="inline-flex h-7 items-center rounded-md border border-slate-300 bg-white px-2.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
              >
                Correct date
              </button>
            ) : null}
            {(!retired || s.outcomeNeedsAttorney) ? (
              <button
                type="button"
                onClick={() => {
                  setOutcome(s.reportedOutcome?.kind ?? 'resolved')
                  setMode((m) => (m === 'resolve' ? null : 'resolve'))
                }}
                className="inline-flex h-7 items-center rounded-md border border-slate-300 bg-white px-2.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
              >
                {s.outcomeNeedsAttorney ? 'Confirm outcome' : 'Retire deadline'}
              </button>
            ) : null}
          </div>
        ) : (
          <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-semibold text-slate-500" title="Only an attorney can verify, correct or retire the limitations deadline.">
            <Lock className="h-3.5 w-3.5" /> Attorney only
          </span>
        )}
      </div>

      {mode ? (
        <form
          className="mt-3 grid gap-2 rounded-lg border border-slate-200 bg-white p-3 sm:grid-cols-[auto_1fr_auto]"
          onSubmit={(e) => {
            e.preventDefault()
            if (mode === 'correct') void act('correct', { solDate: date, reason })
            else void act('resolve', { outcome, reason })
          }}
        >
          {mode === 'correct' ? (
            <input
              type="date"
              required
              value={date}
              onChange={(e) => setDate(e.target.value)}
              aria-label="Corrected limitations date"
              className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
            />
          ) : (
            <select
              value={outcome}
              onChange={(e) => setOutcome(e.target.value as 'filed' | 'resolved')}
              aria-label="How the deadline was met"
              className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
            >
              <option value="filed">Suit filed</option>
              <option value="resolved">Resolved without suit</option>
            </select>
          )}
          <input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            required={mode === 'correct' || outcome === 'resolved'}
            placeholder={mode === 'correct' ? 'Why the date changes (kept in the history)' : 'How it was resolved'}
            aria-label="Reason"
            className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
          />
          <button
            type="submit"
            disabled={busy}
            className="inline-flex items-center justify-center gap-1 rounded-md bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-700 disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null} Save
          </button>
        </form>
      ) : null}

      {error ? <p className="mt-2 text-xs text-rose-600">{error}</p> : null}

      {data.events.length ? (
        <div className="mt-2">
          <button
            type="button"
            onClick={() => setHistoryOpen((v) => !v)}
            aria-expanded={historyOpen}
            className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-500 hover:text-slate-700"
          >
            {historyOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            History ({data.events.length})
          </button>
          {historyOpen ? (
            <ol className="mt-1 space-y-1 border-l border-slate-200 pl-3 text-[11px] text-slate-600">
              {data.events.map((e) => (
                <li key={e.id}>
                  <span className="font-semibold">{EVENT_LABEL[e.kind] || e.kind}</span>
                  {e.solDate ? ` ${show(e.solDate)}` : ''}
                  {e.previousSolDate && e.kind !== 'calculated' ? ` (was ${show(e.previousSolDate)})` : ''}
                  {' · '}
                  {e.actorName || e.actorRole} · {new Date(e.createdAt).toLocaleDateString()}
                  {e.reason ? <span className="block text-slate-500">{e.reason}</span> : null}
                </li>
              ))}
            </ol>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
