/**
 * Check a declarations page against the policy it was delivered for and mark
 * coverage confirmed, without leaving the policy for the edit form.
 */
import { useEffect, useState } from 'react'
import { ExternalLink, ShieldCheck, X } from 'lucide-react'
import { getDecPageReview, getEvidenceObjectUrl, verifyDecPage, type DecPageReview } from '../../lib/api'

type Policy = {
  id: string
  carrierName: string
  policyNumber: string | null
  policyLimit: number | null
  policyLimitBasis: string | null
  insuredName?: string | null
}

const BASES: Array<[string, string]> = [
  ['per_person', 'Per person'],
  ['per_accident', 'Per accident'],
  ['combined_single', 'Combined single limit'],
  ['aggregate', 'Aggregate'],
]

const inputCls =
  'w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand-400 focus:ring-2 focus:ring-brand-100'
const labelCls = 'mb-1 block text-[11px] font-semibold uppercase tracking-wide text-slate-500'

export default function VerifyDecPageModal({
  leadId,
  policy,
  onClose,
  onVerified,
}: {
  leadId: string
  policy: Policy
  onClose: () => void
  onVerified: () => void
}) {
  const [review, setReview] = useState<DecPageReview | null>(null)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [policyNumber, setPolicyNumber] = useState(policy.policyNumber || '')
  const [insuredName, setInsuredName] = useState(policy.insuredName || '')
  const [limit, setLimit] = useState(policy.policyLimit ? String(policy.policyLimit) : '')
  const [basis, setBasis] = useState(policy.policyLimitBasis || '')
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let created: string | null = null
    let cancelled = false
    getDecPageReview(leadId, policy.id)
      .then(async (r) => {
        if (cancelled) return
        setReview(r)
        setPolicyNumber((v) => v || r.read.policyNumber || '')
        setInsuredName((v) => v || r.read.insuredName || '')
        setLimit((v) => v || (r.read.policyLimit ? String(r.read.policyLimit) : ''))
        if (r.file?.fileUrl && /^image\/|pdf$/.test(r.file.mimetype || '')) {
          created = await getEvidenceObjectUrl(r.file.fileUrl)
          if (cancelled) URL.revokeObjectURL(created)
          else setPreviewUrl(created)
        }
      })
      .catch(() => !cancelled && setError('Could not load the declarations page.'))
    return () => {
      cancelled = true
      if (created) URL.revokeObjectURL(created)
    }
  }, [leadId, policy.id])

  const differs = (read: string | number | null, current: string) =>
    read != null && current.trim() !== '' && String(read).toLowerCase() !== current.trim().toLowerCase()

  const confirm = async () => {
    setSaving(true)
    setError(null)
    const n = Number(limit.replace(/[^0-9.]/g, ''))
    try {
      await verifyDecPage(leadId, policy.id, {
        policyNumber: policyNumber.trim() || null,
        insuredName: insuredName.trim() || null,
        policyLimit: Number.isFinite(n) && n > 0 ? n : null,
        policyLimitBasis: basis || null,
        coverageStartDate: start || null,
        coverageEndDate: end || null,
      })
      onVerified()
    } catch (err: any) {
      setError(err?.response?.data?.error || 'Could not confirm coverage.')
    } finally {
      setSaving(false)
    }
  }

  const isImage = /^image\//.test(review?.file?.mimetype || '')

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-3" role="dialog" aria-modal="true">
      <div className="flex max-h-[calc(100vh-1.5rem)] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Verify declarations page</h2>
            <p className="mt-0.5 text-sm text-slate-500">
              {policy.carrierName}. Check the page against the policy, correct anything that differs, then confirm coverage.
            </p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600" aria-label="Close">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="grid flex-1 gap-4 overflow-y-auto px-5 py-4 md:grid-cols-[1.3fr_1fr]">
          <div className="min-h-[300px] overflow-hidden rounded-xl border border-slate-200 bg-slate-50">
            {!review ? (
              <p className="p-6 text-center text-sm text-slate-400">Loading the declarations page…</p>
            ) : !review.file ? (
              <p className="p-6 text-center text-sm text-slate-500">No declarations page is filed on this policy yet.</p>
            ) : previewUrl ? (
              isImage ? (
                <img src={previewUrl} alt={review.file.name} className="w-full object-contain" />
              ) : (
                <iframe src={previewUrl} title={review.file.name} className="h-[60vh] w-full" />
              )
            ) : (
              <p className="p-6 text-center text-sm text-slate-500">{review.file.name}</p>
            )}
            {previewUrl ? (
              <a href={previewUrl} target="_blank" rel="noreferrer" className="flex items-center gap-1 border-t border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-brand-700">
                <ExternalLink className="h-3.5 w-3.5" /> Open full size
              </a>
            ) : null}
          </div>

          <div className="space-y-3">
            {review?.read.carrierName && review.read.carrierName.toLowerCase() !== policy.carrierName.toLowerCase() ? (
              <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
                The page is issued by <span className="font-semibold">{review.read.carrierName}</span>. It stays on this policy; underwriting
                companies often differ from the carrier name on the claim.
              </p>
            ) : null}
            <label className="block">
              <span className={labelCls}>Policy number</span>
              <input className={inputCls} value={policyNumber} onChange={(e) => setPolicyNumber(e.target.value)} />
              {differs(review?.read.policyNumber ?? null, policyNumber) ? (
                <span className="mt-1 block text-xs text-amber-700">The page shows {review!.read.policyNumber}.</span>
              ) : null}
            </label>
            <label className="block">
              <span className={labelCls}>Named insured (policyholder)</span>
              <input className={inputCls} value={insuredName} onChange={(e) => setInsuredName(e.target.value)} />
              {differs(review?.read.insuredName ?? null, insuredName) ? (
                <span className="mt-1 block text-xs text-amber-700">The page shows {review!.read.insuredName}.</span>
              ) : null}
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label className="block">
                <span className={labelCls}>Bodily injury limit</span>
                <input className={inputCls} value={limit} onChange={(e) => setLimit(e.target.value)} inputMode="decimal" placeholder="e.g. 100000" />
              </label>
              <label className="block">
                <span className={labelCls}>Limit basis</span>
                <select className={inputCls} value={basis} onChange={(e) => setBasis(e.target.value)}>
                  <option value="">—</option>
                  {BASES.map(([k, l]) => (
                    <option key={k} value={k}>{l}</option>
                  ))}
                </select>
              </label>
            </div>
            {review?.read.perAccidentLimit ? (
              <p className="text-xs text-slate-500">Per-accident limit on the page: ${review.read.perAccidentLimit.toLocaleString()}</p>
            ) : null}
            <div className="grid grid-cols-2 gap-2">
              <label className="block">
                <span className={labelCls}>Coverage start</span>
                <input type="date" className={inputCls} value={start} onChange={(e) => setStart(e.target.value)} />
              </label>
              <label className="block">
                <span className={labelCls}>Coverage end</span>
                <input type="date" className={inputCls} value={end} onChange={(e) => setEnd(e.target.value)} />
              </label>
            </div>
            {error ? <p className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p> : null}
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-slate-100 px-5 py-3">
          <button type="button" onClick={onClose} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void confirm()}
            disabled={saving || !review?.file}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-sm font-semibold text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50"
          >
            <ShieldCheck className="h-4 w-4" /> {saving ? 'Confirming…' : 'Confirm coverage'}
          </button>
        </div>
      </div>
    </div>
  )
}
