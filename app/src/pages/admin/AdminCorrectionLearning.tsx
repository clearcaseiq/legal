import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  approveCorrectionExample,
  createCalibrationRun,
  dismissCorrectionDiscrepancy,
  getCalibrationRuns,
  getCorrectionLearningQueue,
  getPredictionShadow,
  reviewPredictionShadow,
} from '../../lib/api'

export default function AdminCorrectionLearning() {
  const [queue, setQueue] = useState<any[]>([])
  const [runs, setRuns] = useState<any[]>([])
  const [error, setError] = useState('')
  const [shadow, setShadow] = useState<any>(null)
  const load = async () => {
    try {
      const [q, r, s] = await Promise.all([getCorrectionLearningQueue(), getCalibrationRuns(), getPredictionShadow()])
      setQueue(q.discrepancies)
      setRuns(r.runs)
      setShadow(s.data)
    } catch (e: any) {
      setError(e?.response?.data?.error || 'Failed to load correction learning')
    }
  }
  useEffect(() => {
    void load()
  }, [])

  const approve = async (id: string) => {
    const raw = window.prompt('Example weight (0.1–10)', '1')
    if (raw == null) return
    try {
      await approveCorrectionExample(id, Number(raw))
      await load()
    } catch (e: any) {
      setError(e?.response?.data?.error || 'Approval failed')
    }
  }
  const dismiss = async (id: string) => {
    const reason = window.prompt('Why should this correction not be used?')
    if (!reason) return
    await dismissCorrectionDiscrepancy(id, reason)
    await load()
  }
  const run = async () => {
    try {
      const result = await createCalibrationRun()
      window.location.assign(`/admin/correction-learning/runs/${result.run.id}`)
    } catch (e: any) {
      setError(e?.response?.data?.error || 'Could not create calibration run')
    }
  }

  return (
    <div className="space-y-8 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Correction learning</h1>
          <p className="text-sm text-slate-600">Govern attorney corrections before they can influence calibration.</p>
        </div>
        <button onClick={() => void run()} className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white">
          Evaluate calibration
        </button>
      </div>
      {error ? <p className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{error}</p> : null}
      <section className="rounded-xl border bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Shadow evaluation</h2>
            <p className="text-sm text-slate-600">
              {shadow
                ? `${shadow.comparisonCount} comparisons, ${shadow.leakedCount} with leakage. Gate: ${shadow.gate.decision}. Live predictions stay on the heuristic.`
                : 'Loading shadow status.'}
            </p>
          </div>
          <button
            onClick={() => void reviewPredictionShadow().then((result) => setShadow(result.data)).catch((e) => setError(e?.response?.data?.error || 'Shadow review failed'))}
            className="rounded border px-3 py-2 text-sm"
          >
            Review promotion
          </button>
        </div>
      </section>
      <section>
        <h2 className="mb-3 text-lg font-semibold">Pending review</h2>
        <div className="space-y-3">
          {queue.map((item) => (
            <article key={item.id} className="rounded-xl border bg-white p-4 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <span className="rounded bg-slate-100 px-2 py-1 text-xs font-semibold uppercase">{item.severity}</span>
                  <p className="mt-2 text-sm text-slate-700">
                    Valuation, liability, evidence and acceptance deltas are materialized against the reviewed prediction.
                  </p>
                </div>
                <div className="flex gap-2">
                  <button onClick={() => void dismiss(item.id)} className="rounded border px-3 py-2 text-sm">Dismiss</button>
                  <button onClick={() => void approve(item.id)} className="rounded bg-emerald-600 px-3 py-2 text-sm font-semibold text-white">
                    Approve as example
                  </button>
                </div>
              </div>
            </article>
          ))}
          {!queue.length ? <p className="text-sm text-slate-500">No pending corrections.</p> : null}
        </div>
      </section>
      <section>
        <h2 className="mb-3 text-lg font-semibold">Calibration runs</h2>
        <div className="overflow-hidden rounded-xl border bg-white">
          {runs.map((item) => (
            <Link key={item.id} to={`/admin/correction-learning/runs/${item.id}`} className="flex justify-between border-b p-4 text-sm last:border-0">
              <span>{item.candidateVersion}</span>
              <span className="font-semibold">{item.status.replace(/_/g, ' ')}</span>
            </Link>
          ))}
        </div>
      </section>
    </div>
  )
}
