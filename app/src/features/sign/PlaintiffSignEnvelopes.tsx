/**
 * Plaintiff case view of ClearCaseIQ Sign envelopes (A14) + completed downloads.
 * Status parity with firm Sign list: expiry, decline reason, awaiting countersign.
 */
import { useCallback, useEffect, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import {
  downloadSignEnvelopeFile,
  listMySignEnvelopes,
  type SignEnvelopeListItem,
} from '../../lib/api-sign'
import { EmptyState, Badge, type BadgeTone } from '../shared/ui'

const OPEN_FOR_SIGN = new Set(['DRAFT', 'SENT', 'IN_PROGRESS'])

function docTypeLabel(documentType: string | null | undefined) {
  if (documentType === 'hipaa_authorization') return 'HIPAA'
  if (documentType === 'police_report_authorization') return 'Police auth'
  if (documentType === 'retainer' || documentType === 'fee_agreement') return 'Retainer'
  return null
}

function statusLabel(status: string) {
  switch (status) {
    case 'DRAFT':
      return 'Preparing'
    case 'SENT':
      return 'Awaiting your signature'
    case 'IN_PROGRESS':
      return 'In progress'
    case 'FINALIZING':
      return 'Sealing'
    case 'COMPLETED':
      return 'Completed'
    case 'DECLINED':
      return 'Declined'
    case 'EXPIRED':
      return 'Expired'
    case 'VOIDED':
      return 'Voided'
    case 'FINALIZATION_FAILED':
      return 'Seal failed'
    default:
      return status.replace(/_/g, ' ').toLowerCase()
  }
}

function formatExpiry(iso: string | null | undefined) {
  if (!iso) return null
  const d = new Date(iso)
  if (!Number.isFinite(d.getTime())) return null
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

export function PlaintiffSignEnvelopes({ assessmentId }: { assessmentId: string }) {
  const [envelopes, setEnvelopes] = useState<SignEnvelopeListItem[]>([])
  const [enabled, setEnabled] = useState(false)
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    if (!assessmentId) return
    setLoading(true)
    try {
      const data = await listMySignEnvelopes(assessmentId)
      setEnvelopes(data.envelopes)
      setEnabled(true)
    } catch {
      setEnabled(false)
      setEnvelopes([])
    } finally {
      setLoading(false)
    }
  }, [assessmentId])

  useEffect(() => {
    void load()
  }, [load])

  if (!enabled || (!loading && envelopes.length === 0)) return null

  const download = async (env: SignEnvelopeListItem, kind: 'completed' | 'certificate') => {
    setBusyId(`${env.id}:${kind}`)
    setError(null)
    try {
      await downloadSignEnvelopeFile(env.id, kind, {
        assessmentId,
        fileName: kind === 'certificate' ? `${env.title || 'certificate'}-coc.pdf` : `${env.title || 'signed'}.pdf`,
      })
    } catch (e: any) {
      setError(e?.response?.data?.error || 'Download failed')
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4">
      <h3 className="text-sm font-semibold text-slate-900">Agreements & authorizations</h3>
      {error && <p className="mt-2 text-sm text-rose-700">{error}</p>}
      {loading ? (
        <p className="mt-2 text-sm text-slate-400">Loading…</p>
      ) : envelopes.length === 0 ? (
        <EmptyState message="No signature requests." />
      ) : (
        <ul className="mt-3 divide-y divide-slate-100">
          {envelopes.map((env) => {
            const typeLabel = docTypeLabel(env.documentType)
            const canDownload = env.status === 'COMPLETED'
            const plaintiff = env.recipients.find((r) => r.role === 'plaintiff')
            const attorney = env.recipients.find((r) => r.role === 'attorney')
            const plaintiffPending =
              Boolean(plaintiff) && plaintiff!.status !== 'SIGNED' && plaintiff!.status !== 'DECLINED'
            const awaitingCountersign =
              OPEN_FOR_SIGN.has(env.status) &&
              plaintiff?.status === 'SIGNED' &&
              Boolean(attorney) &&
              attorney!.status !== 'SIGNED' &&
              attorney!.status !== 'DECLINED'
            const canSign =
              OPEN_FOR_SIGN.has(env.status) && plaintiffPending && Boolean(env.signingUrl)
            const declinedRecipient = env.recipients.find((r) => r.status === 'DECLINED' && r.declineReason)
            const expiryLabel = formatExpiry(env.expiresAt)
            const openStatuses = OPEN_FOR_SIGN.has(env.status)
            const badgeTone: BadgeTone =
              env.status === 'COMPLETED'
                ? 'success'
                : env.status === 'DECLINED' || env.status === 'VOIDED' || env.status === 'FINALIZATION_FAILED'
                  ? 'danger'
                  : env.status === 'EXPIRED' || awaitingCountersign
                    ? 'warning'
                    : 'neutral'
            return (
              <li key={env.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-slate-800">{env.title}</p>
                  <p className="text-xs text-slate-500">
                    {awaitingCountersign
                      ? 'You signed — waiting for your attorney to countersign'
                      : statusLabel(env.status)}
                    {openStatuses && expiryLabel ? ` · expires ${expiryLabel}` : ''}
                  </p>
                  {env.status === 'DECLINED' && declinedRecipient?.declineReason ? (
                    <p className="mt-1 text-xs text-slate-600">
                      Decline reason: “{declinedRecipient.declineReason}”
                    </p>
                  ) : null}
                  {env.status === 'FINALIZING' ? (
                    <p className="mt-1 text-xs text-slate-600">
                      Your signature is recorded. We’re sealing the final PDF — downloads will appear
                      here shortly.
                    </p>
                  ) : null}
                  {env.status === 'FINALIZATION_FAILED' ? (
                    <p className="mt-1 text-xs text-slate-600">
                      Your signature was recorded, but sealing the final PDF failed. Your attorney has
                      been notified and can retry the seal. Downloads are unavailable until then.
                    </p>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {typeLabel ? <Badge tone="neutral">{typeLabel}</Badge> : null}
                  <Badge tone={badgeTone}>
                    {awaitingCountersign ? 'Awaiting countersign' : statusLabel(env.status)}
                  </Badge>
                  {canSign ? (
                    <a
                      href={env.signingUrl!}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-indigo-500"
                    >
                      <ExternalLink className="h-3.5 w-3.5" /> Sign
                    </a>
                  ) : null}
                  {canDownload ? (
                    <>
                      <button
                        type="button"
                        className="rounded-lg border border-slate-200 px-2 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                        disabled={busyId === `${env.id}:completed`}
                        onClick={() => void download(env, 'completed')}
                      >
                        PDF
                      </button>
                      <button
                        type="button"
                        className="rounded-lg border border-slate-200 px-2 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                        disabled={busyId === `${env.id}:certificate`}
                        onClick={() => void download(env, 'certificate')}
                      >
                        CoC
                      </button>
                    </>
                  ) : null}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
