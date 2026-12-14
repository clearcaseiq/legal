import { useCallback, useEffect, useState } from 'react'
import { CheckCircle, Loader2, XCircle } from 'lucide-react'
import {
  getAdminCaseOutcomes,
  reviewAdminCaseOutcome,
  type AdminCaseOutcome,
} from '../../lib/api'
import { formatDate } from '../../lib/formatters'
import { SectionCard } from '../../features/shared/ui'

const money = (value: number | null) =>
  value == null
    ? 'No monetary recovery'
    : new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency: 'USD',
        maximumFractionDigits: 0,
      }).format(value)

export default function AdminCaseOutcomeReview() {
  const [rows, setRows] = useState<AdminCaseOutcome[]>([])
  const [pendingCount, setPendingCount] = useState(0)
  const [loading, setLoading] = useState(true)
  const [actingId, setActingId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      setLoading(true)
      const result = await getAdminCaseOutcomes({ status: 'pending', limit: 100 })
      setRows(result.data || [])
      setPendingCount(result.pendingCount || 0)
    } catch {
      setError('Failed to load final case outcomes.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const review = async (row: AdminCaseOutcome, action: 'verify' | 'reject') => {
    const note =
      action === 'reject'
        ? window.prompt('Why is this outcome being rejected?')?.trim()
        : undefined
    if (action === 'reject' && !note) return
    try {
      setActingId(row.id)
      setError(null)
      await reviewAdminCaseOutcome(row.id, action, note)
      await load()
    } catch {
      setError('Outcome review failed.')
    } finally {
      setActingId(null)
    }
  }

  return (
    <SectionCard title={`${pendingCount.toLocaleString()} final outcomes awaiting review`}>
      {error && <p className="mb-3 text-sm text-rose-600">{error}</p>}
      {loading ? (
        <p className="py-6 text-center text-sm text-slate-500">Loading final outcomes…</p>
      ) : rows.length === 0 ? (
        <p className="py-6 text-center text-sm text-slate-500">No final outcomes are waiting.</p>
      ) : (
        <div className="space-y-3">
          {rows.map((row) => (
            <div key={row.id} className="flex flex-wrap items-start justify-between gap-4 rounded-xl border border-slate-200 p-4 dark:border-slate-700">
              <div>
                <p className="font-semibold text-slate-900 dark:text-slate-100">
                  {row.caseName || row.claimType || row.assessmentId}
                </p>
                <p className="text-xl font-bold">{money(row.grossAmount)}</p>
                <p className="text-sm text-slate-500">
                  {row.outcomeType} • {row.source} • resolved {row.resolvedAt ? formatDate(row.resolvedAt) : 'date unknown'}
                </p>
                {row.notes && <p className="mt-1 text-sm text-slate-600">{row.notes}</p>}
              </div>
              <div className="flex gap-2">
                <button className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50" disabled={actingId === row.id} onClick={() => void review(row, 'verify')}>
                  {actingId === row.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle className="h-4 w-4" />} Verify
                </button>
                <button className="inline-flex items-center gap-1 rounded-lg border border-rose-200 px-3 py-1.5 text-sm font-semibold text-rose-600 disabled:opacity-50" disabled={actingId === row.id} onClick={() => void review(row, 'reject')}>
                  <XCircle className="h-4 w-4" /> Reject
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </SectionCard>
  )
}
