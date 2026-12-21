/**
 * The demand approval step as the attorney must act on it. A demand approved
 * before approvals were fingerprinted needs a re-review through the gate; a
 * letter written outside ClearCaseIQ, or sent before the gate existed, can be
 * closed by an attorney's attestation. The attestation is plainly not a quality
 * audit, and nothing here changes the letter, its amount or its history.
 */
import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, FileSignature, Loader2, Lock, ShieldCheck } from 'lucide-react'
import { getLeadDemandApproval, updateLeadTask, type DemandApprovalView } from '../../lib/api'

const STATE_LABEL: Record<DemandApprovalView['state'], string> = {
  approved: 'Approved through the gate',
  sent: 'Approved and sent',
  stale: 'Approval out of date',
  unverifiable: 'Approval could not be checked',
  legacy: 'Re-review required',
  imported: 'Imported — not audited',
  sent_ungated: 'Sent before the gate — not audited',
  unapproved: 'Awaiting approval',
  none: 'No demand yet',
}

const day = (v?: string | null) =>
  v ? new Date(v).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : null

export default function DemandApprovalPanel({
  leadId,
  approvalTaskId,
  attorneyName,
  reloadKey,
  onChanged,
  onOpenDemand,
}: {
  leadId: string
  /** The open demand-approval task the attestation completes. */
  approvalTaskId: string | null
  attorneyName?: string | null
  reloadKey?: unknown
  onChanged: () => Promise<void> | void
  onOpenDemand: () => void
}) {
  const [view, setView] = useState<DemandApprovalView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [accepted, setAccepted] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      setView(await getLeadDemandApproval(leadId))
      setError(null)
    } catch (err: any) {
      setError(err?.response?.data?.error || 'Could not load the demand approval.')
    }
  }, [leadId])

  useEffect(() => {
    void load()
  }, [load, reloadKey])

  if (!view) return error ? <p className="px-4 py-3 text-xs text-rose-600">{error}</p> : null
  if (view.state === 'none') return null

  const needsAction = view.reReviewRequired || (view.attestable && !view.attestation)
  const reasonOk = reason.trim().length >= view.attestationReasonMin

  const submit = async () => {
    if (!approvalTaskId || !view.ref) return
    setBusy(true)
    try {
      await updateLeadTask(leadId, approvalTaskId, {
        status: 'done',
        approvalAttestation: { statementAccepted: accepted, reason: reason.trim(), demandRef: view.ref },
      })
      setOpen(false)
      setAccepted(false)
      setReason('')
      await load()
      await onChanged()
    } catch (err: any) {
      setError(err?.response?.data?.error || 'Could not record the attestation.')
      // A newer version may have arrived; show it before the attorney tries again.
      if (err?.response?.data?.code === 'PROTECTED_MILESTONE_ATTESTATION_STALE') await load()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className={`border-b border-slate-100 px-4 py-3 ${needsAction ? 'bg-amber-50/50' : 'bg-slate-50/40'}`}
      aria-label="Demand approval"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-1.5 text-sm font-semibold text-slate-800">
            {needsAction ? <AlertTriangle className="h-4 w-4 text-amber-600" /> : <ShieldCheck className="h-4 w-4 text-emerald-600" />}
            Demand approval
            <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-600 ring-1 ring-slate-200">
              {STATE_LABEL[view.state]}
            </span>
            {view.ref ? <span className="font-mono text-[11px] font-normal text-slate-500">{view.ref}</span> : null}
          </p>
          <p className="mt-1 max-w-2xl text-[11px] leading-relaxed text-slate-600">{view.explanation}</p>
          {view.state === 'legacy' && (view.finalizedByName || view.finalizedAt || view.approvedDemandAmount != null) ? (
            <p className="mt-1 text-[11px] text-slate-500">
              Original approval kept on record
              {view.finalizedByName ? ` · ${view.finalizedByName}` : ''}
              {view.finalizedAt ? ` · ${day(view.finalizedAt)}` : ''}
              {view.approvedDemandAmount != null ? ` · approved amount $${view.approvedDemandAmount.toLocaleString()}` : ''}
            </p>
          ) : null}
          {view.attestation ? (
            <p className="mt-1 text-[11px] text-slate-600">
              Attested by {view.attestation.attorneyName || 'an attorney'}
              {view.attestation.attestedAt ? ` on ${day(view.attestation.attestedAt)}` : ''} (not a quality audit)
              {view.attestation.reason ? `: ${view.attestation.reason}` : ''}
            </p>
          ) : null}
        </div>
        <div className="flex shrink-0 flex-wrap gap-1.5">
          {view.reReviewRequired ? (
            <button
              type="button"
              onClick={onOpenDemand}
              className="inline-flex h-7 items-center gap-1 rounded-md bg-brand-600 px-2.5 text-[11px] font-semibold text-white hover:bg-brand-700"
            >
              Re-review demand
            </button>
          ) : null}
          {view.attestable && !view.attestation ? (
            view.canAttest && approvalTaskId ? (
              <button
                type="button"
                onClick={() => setOpen((v) => !v)}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
              >
                <FileSignature className="h-3.5 w-3.5" /> Attest approval
              </button>
            ) : (
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-500" title="Only an attorney can attest a demand approval.">
                <Lock className="h-3.5 w-3.5" /> Attorney only
              </span>
            )
          ) : null}
        </div>
      </div>

      {open && view.attestationStatement ? (
        <form
          className="mt-3 space-y-2 rounded-lg border border-slate-200 bg-white p-3"
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
          }}
        >
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-[11px] text-slate-600">
            <dt className="font-semibold">Demand</dt>
            <dd className="font-mono">
              {view.letterId} · version {view.version ?? 1}
              {view.sentAt ? ` · sent ${day(view.sentAt)}` : ''}
            </dd>
            <dt className="font-semibold">Recorded as</dt>
            <dd>{attorneyName || 'you'}, with today’s date and time</dd>
          </dl>
          <label className="flex items-start gap-2 text-xs text-slate-700">
            <input
              type="checkbox"
              checked={accepted}
              onChange={(e) => setAccepted(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-slate-300"
            />
            <span>{view.attestationStatement}</span>
          </label>
          <textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={2}
            aria-label="Reason"
            placeholder="Why this demand is approved outside the gate — e.g. reviewed the signed letter sent to the carrier on 12/01"
            className="w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm"
          />
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-slate-500">
              {reasonOk ? '' : `At least ${view.attestationReasonMin} characters.`}
            </span>
            <button
              type="submit"
              disabled={busy || !accepted || !reasonOk}
              className="inline-flex items-center gap-1 rounded-md bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-700 disabled:opacity-50"
            >
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null} Record attestation
            </button>
          </div>
        </form>
      ) : null}

      {error ? <p className="mt-2 text-xs text-rose-600">{error}</p> : null}
    </div>
  )
}
