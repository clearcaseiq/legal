import { useEffect, useState } from 'react'
import { useParams } from 'react-router-dom'
import { deployCalibrationRun, getCalibrationRun, rollbackCalibrationRun } from '../../lib/api'

function Metric({ label, before, after }: { label: string; before: number; after: number }) {
  return (
    <div className="rounded-lg border p-3">
      <div className="text-xs font-semibold uppercase text-slate-500">{label}</div>
      <div className="mt-1 text-sm">{(before * 100).toFixed(1)}% → {(after * 100).toFixed(1)}%</div>
    </div>
  )
}

export default function AdminCalibrationRunDetail() {
  const { id = '' } = useParams()
  const [run, setRun] = useState<any>(null)
  const [error, setError] = useState('')
  const load = () => getCalibrationRun(id).then((value) => setRun(value.run)).catch((e) => setError(e?.response?.data?.error || 'Failed to load run'))
  useEffect(() => {
    void load()
  }, [id])
  if (!run) return <div className="p-6 text-sm">{error || 'Loading…'}</div>
  const deploy = async () => {
    if (!window.confirm('Deploy this calibration? This is an explicit model activation.')) return
    try {
      await deployCalibrationRun(id)
      load()
    } catch (e: any) {
      setError(e?.response?.data?.error || 'Deployment rejected')
      load()
    }
  }
  const rollback = async () => {
    const reason = window.prompt('Rollback reason')
    if (!reason) return
    await rollbackCalibrationRun(id, reason)
    load()
  }
  return (
    <div className="space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-bold">{run.candidateVersion}</h1>
        <p className="text-sm text-slate-600">Dataset {run.datasetHash} · {run.datasetSize} samples · {run.holdoutSize} holdout</p>
      </div>
      {error ? <p className="rounded bg-rose-50 p-3 text-sm text-rose-700">{error}</p> : null}
      <div className="grid gap-3 md:grid-cols-2">
        <Metric label="Training median error" before={run.beforeMetrics.medianAbsPctError} after={run.afterMetrics.medianAbsPctError} />
        <Metric label="Holdout median error" before={run.holdoutBeforeMetrics.medianAbsPctError} after={run.holdoutAfterMetrics.medianAbsPctError} />
        <Metric label="Training coverage" before={run.beforeMetrics.bandCoverage} after={run.afterMetrics.bandCoverage} />
        <Metric label="Holdout coverage" before={run.holdoutBeforeMetrics.bandCoverage} after={run.holdoutAfterMetrics.bandCoverage} />
      </div>
      <pre className="overflow-auto rounded-xl bg-slate-950 p-4 text-xs text-slate-100">{JSON.stringify(run.candidateCalibration, null, 2)}</pre>
      <div className="flex gap-3">
        {run.status === 'pending_approval' ? (
          <button onClick={() => void deploy()} className="rounded bg-brand-600 px-4 py-2 text-sm font-semibold text-white">Approve and deploy</button>
        ) : null}
        {run.status === 'deployed' ? (
          <button onClick={() => void rollback()} className="rounded bg-rose-700 px-4 py-2 text-sm font-semibold text-white">Roll back</button>
        ) : null}
        <span className="rounded bg-slate-100 px-3 py-2 text-sm font-semibold">{run.status.replace(/_/g, ' ')}</span>
      </div>
    </div>
  )
}
