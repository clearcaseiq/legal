/**
 * Case health in the Overview's Detailed assessment: the score, what is pulling
 * it down, and the saved trend. Its alerts are listed in Needs your attention,
 * so they are not repeated here. Saving a snapshot keeps the trend and
 * schedules reminders for the alerts.
 */
import { useState } from 'react'
import { Activity } from 'lucide-react'
import { saveLeadHealth } from '../../lib/api'

export type CaseHealth = {
  score: number
  level: string
  factors?: Array<{ key: string; detail: string }>
  alerts?: Array<{ type: string; severity: 'warning' | 'critical'; message: string }>
  snapshots?: Array<{ id: string; score: number; createdAt: string }>
}

const LEVEL: Record<string, { label: string; style: string }> = {
  green: { label: 'On track', style: 'bg-emerald-50 text-emerald-700 ring-emerald-200' },
  yellow: { label: 'Needs attention', style: 'bg-amber-50 text-amber-700 ring-amber-200' },
  red: { label: 'At risk', style: 'bg-rose-50 text-rose-700 ring-rose-200' },
}

export default function CaseHealthCard({
  leadId,
  health,
  canSave,
  onSaved,
}: {
  leadId: string
  health: CaseHealth
  canSave: boolean
  onSaved: (health: CaseHealth) => void
}) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [savedAt, setSavedAt] = useState<string | null>(null)

  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      const data = await saveLeadHealth(leadId)
      onSaved({
        ...health,
        ...data,
        snapshots: data?.snapshot ? [data.snapshot, ...(health.snapshots ?? [])] : health.snapshots,
      })
      setSavedAt(new Date().toLocaleTimeString(undefined, { timeStyle: 'short' }))
    } catch (err: any) {
      setError(err?.response?.data?.error || 'Could not save the health snapshot.')
    } finally {
      setSaving(false)
    }
  }

  const snapshots = health.snapshots ?? []
  const factors = health.factors ?? []

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Activity className="h-4 w-4 text-slate-500" aria-hidden />
          <h4 className="text-sm font-semibold text-slate-900">Case health</h4>
          <span className="text-lg font-bold tabular-nums text-slate-900">{health.score}</span>
          <span
            className={`rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ${
              LEVEL[health.level]?.style ?? 'bg-slate-50 text-slate-700 ring-slate-200'
            }`}
          >
            {LEVEL[health.level]?.label ?? health.level}
          </span>
        </div>
        {canSave ? (
          <button
            type="button"
            onClick={save}
            disabled={saving}
            className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            {saving ? 'Saving…' : savedAt ? `Saved ${savedAt}` : 'Save snapshot'}
          </button>
        ) : null}
      </div>

      {factors.length ? (
        <ul className="mt-2 list-disc space-y-0.5 pl-5 text-sm text-slate-600">
          {factors.map((f) => (
            <li key={f.key}>{f.detail}</li>
          ))}
        </ul>
      ) : null}

      {snapshots.length ? (
        <div className="mt-3 flex flex-wrap gap-1.5 text-xs text-slate-500">
          {snapshots.slice(0, 10).map((s) => (
            <span key={s.id} className="rounded-md bg-slate-50 px-2 py-0.5 ring-1 ring-inset ring-slate-200">
              {new Date(s.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} · {s.score}
            </span>
          ))}
        </div>
      ) : null}
      {error ? <p className="mt-2 text-xs text-rose-600">{error}</p> : null}
    </section>
  )
}
