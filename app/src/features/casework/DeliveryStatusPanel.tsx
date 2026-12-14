import { useCallback, useEffect, useState } from 'react'
import {
  cancelDeliveryJob,
  listDeliveryJobs,
  retryDeliveryJob,
  type DeliveryJob,
} from '../../lib/api'

const RETRYABLE = new Set(['failed'])
const CANCELLABLE = new Set(['queued', 'processing', 'retry_scheduled', 'awaiting_manual', 'submitted'])

export default function DeliveryStatusPanel({
  leadId,
  documentId,
}: {
  leadId: string
  documentId?: string | null
}) {
  const [jobs, setJobs] = useState<DeliveryJob[]>([])
  const [busy, setBusy] = useState<string | null>(null)

  const load = useCallback(async () => {
    const all = await listDeliveryJobs(leadId)
    setJobs(
      all.filter(
        (job) =>
          !documentId ||
          job.caseLetterId === documentId ||
          job.demandLetterId === documentId ||
          job.documentRequestId === documentId,
      ),
    )
  }, [leadId, documentId])

  useEffect(() => {
    void load().catch(() => setJobs([]))
  }, [load])

  if (!jobs.length) return null
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-3">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Delivery status</h3>
      <div className="mt-2 space-y-2">
        {jobs.map((job) => (
          <div key={job.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2 first:border-0 first:pt-0">
            <div>
              <p className="text-sm font-semibold text-slate-800">
                {job.capability.replace(/_/g, ' ')} · {job.status.replace(/_/g, ' ')}
              </p>
              <p className="text-xs text-slate-500">
                {job.providerId.replace(/_/g, ' ')} · attempt {job.attemptsCount}/{job.maxAttempts}
                {job.lastError ? ` · ${job.lastError}` : ''}
              </p>
            </div>
            <div className="flex gap-2">
              {RETRYABLE.has(job.status) ? (
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={async () => {
                    setBusy(job.id)
                    try {
                      await retryDeliveryJob(leadId, job.id)
                      await load()
                    } finally {
                      setBusy(null)
                    }
                  }}
                  className="rounded-lg border border-slate-300 px-2 py-1 text-xs font-semibold text-slate-700 disabled:opacity-50"
                >
                  Retry
                </button>
              ) : null}
              {CANCELLABLE.has(job.status) ? (
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={async () => {
                    setBusy(job.id)
                    try {
                      await cancelDeliveryJob(leadId, job.id)
                      await load()
                    } finally {
                      setBusy(null)
                    }
                  }}
                  className="rounded-lg border border-slate-300 px-2 py-1 text-xs font-semibold text-slate-700 disabled:opacity-50"
                >
                  Cancel
                </button>
              ) : null}
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}
