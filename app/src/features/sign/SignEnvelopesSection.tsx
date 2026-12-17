/**
 * Firm dashboard list of ClearCaseIQ Sign envelopes + confirm-engagement (A14–A15).
 * Workstream B: HIPAA / police show type badges; void/remind/download/events for open/completed.
 */
import { currentAppPath, signingHref } from './signingHref'
import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Copy, ExternalLink, FileSignature, Loader2 } from 'lucide-react'
import {
  confirmSignRetainerEngagement,
  correctSignSignerEmail,
  downloadSignEnvelopeFile,
  listSignEnvelopeEvents,
  listSignEnvelopes,
  remindSignEnvelope,
  retrySignFinalization,
  voidSignEnvelope,
  type SignEnvelopeEvent,
  type SignEnvelopeListItem,
} from '../../lib/api-sign'
import { ChannelButton } from '../../components/EnvelopeList'
import { SectionCard, EmptyState, Badge } from '../shared/ui'

const btnPrimary =
  'inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-60'
const btnOutline =
  'inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60'

function docTypeLabel(documentType: string | null | undefined) {
  if (documentType === 'hipaa_authorization') return 'HIPAA'
  if (documentType === 'police_report_authorization') return 'Police auth'
  if (documentType === 'retainer' || documentType === 'fee_agreement') return 'Retainer'
  return null
}

function isAuthType(documentType: string | null | undefined) {
  return documentType === 'hipaa_authorization' || documentType === 'police_report_authorization'
}

const REMINDABLE = new Set(['DRAFT', 'SENT', 'IN_PROGRESS'])
const VOIDABLE = new Set(['DRAFT', 'SENT', 'IN_PROGRESS', 'FINALIZING', 'FINALIZATION_FAILED'])

function sendAgainDocParam(documentType: string | null | undefined) {
  if (documentType === 'police_report_authorization') return 'police_report_authorization'
  if (documentType === 'fee_agreement') return 'fee_agreement'
  if (documentType === 'retainer') return 'retainer'
  if (documentType === 'hipaa_authorization') return 'hipaa_authorization'
  return documentType || 'retainer'
}

export function SignEnvelopesSection() {
  const navigate = useNavigate()
  const [enabled, setEnabled] = useState<boolean | null>(null)
  const [envelopes, setEnvelopes] = useState<SignEnvelopeListItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [eventsFor, setEventsFor] = useState<string | null>(null)
  const [events, setEvents] = useState<SignEnvelopeEvent[]>([])
  const [eventsLoading, setEventsLoading] = useState(false)
  const [fixEmailFor, setFixEmailFor] = useState<string | null>(null)
  const [fixEmailValue, setFixEmailValue] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const data = await listSignEnvelopes()
      setEnabled(true)
      setEnvelopes(data.envelopes)
    } catch (e: any) {
      const code = e?.response?.data?.code
      if (code === 'clearcaseiq_sign_disabled' || e?.response?.status === 403 || e?.response?.status === 404) {
        setEnabled(false)
        setEnvelopes([])
      } else {
        setEnabled(false)
        setError(e?.response?.data?.error || null)
      }
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  if (enabled === false && !loading) return null

  const confirm = async (retainerId: string) => {
    setBusyId(retainerId)
    try {
      await confirmSignRetainerEngagement(retainerId)
      await load()
    } catch (e: any) {
      setError(e?.response?.data?.error || 'Confirm engagement failed')
    } finally {
      setBusyId(null)
    }
  }

  const runAction = async (id: string, action: () => Promise<unknown>, fallback: string) => {
    setBusyId(id)
    setError(null)
    try {
      await action()
      await load()
    } catch (e: any) {
      setError(e?.response?.data?.error || fallback)
    } finally {
      setBusyId(null)
    }
  }

  const toggleEvents = async (envelopeId: string) => {
    if (eventsFor === envelopeId) {
      setEventsFor(null)
      setEvents([])
      return
    }
    setEventsFor(envelopeId)
    setEventsLoading(true)
    setError(null)
    try {
      const data = await listSignEnvelopeEvents(envelopeId)
      setEvents(data.events)
    } catch (e: any) {
      setError(e?.response?.data?.error || 'Could not load audit events')
      setEvents([])
    } finally {
      setEventsLoading(false)
    }
  }

  const copyLink = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url)
    } catch {
      setError('Could not copy signing link')
    }
  }

  return (
    <SectionCard
      title={
        <span className="inline-flex items-center gap-2">
          <FileSignature className="h-4 w-4" /> ClearCaseIQ Sign agreements
        </span>
      }
      trailing={
        loading ? (
          <span className="inline-flex items-center gap-1 text-xs text-slate-400">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading
          </span>
        ) : undefined
      }
    >
      <p className="mb-4 text-sm text-slate-500">
        ClearCaseIQ Sign retainers and authorizations. For retainers, confirm engagement after all parties sign
        (signing alone does not auto-retain). HIPAA / police authorizations are plaintiff-only.
      </p>
      {error && (
        <div className="mb-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700 ring-1 ring-rose-200">{error}</div>
      )}
      {loading ? (
        <p className="py-4 text-center text-sm text-slate-400">Loading…</p>
      ) : envelopes.length === 0 ? (
        <EmptyState message="No ClearCaseIQ Sign envelopes yet. Publish a Sign template and send it from a case." />
      ) : (
        <ul className="divide-y divide-slate-100">
          {envelopes.map((env) => {
            const retainer = env.retainerAgreement
            const docType = env.documentType || ''
            const auth = isAuthType(docType)
            const typeLabel = docTypeLabel(docType)
            const canConfirm =
              !auth &&
              retainer &&
              !retainer.engagementConfirmedAt &&
              (retainer.retainerStatus === 'EXECUTED' || env.status === 'COMPLETED')
            const attorneyPending = env.recipients.some(
              (r) => r.role === 'attorney' && r.status !== 'SIGNED' && r.status !== 'DECLINED',
            )
            const canRemind = REMINDABLE.has(env.status)
            const canVoid = VOIDABLE.has(env.status)
            const canRetryFinalize = env.status === 'FINALIZATION_FAILED'
            const canDownload = env.status === 'COMPLETED'
            const canLink = REMINDABLE.has(env.status) && Boolean(env.signingUrl) && !attorneyPending
            const canCountersignLink = Boolean(env.countersignUrl) && attorneyPending && REMINDABLE.has(env.status)
            const plaintiff = env.recipients.find((r) => r.role === 'plaintiff')
            const declinedRecipient = env.recipients.find((r) => r.status === 'DECLINED' && r.declineReason)
            const canFixEmail =
              REMINDABLE.has(env.status) && Boolean(plaintiff) && plaintiff?.status !== 'SIGNED' && !attorneyPending
            const canSendAgain =
              (env.status === 'DECLINED' || env.status === 'EXPIRED') && Boolean(env.leadId)
            return (
              <li key={env.id} className="py-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-slate-900">{env.title}</p>
                    <p className="text-xs text-slate-500">
                      {env.recipients.map((r) => `${r.role}: ${r.status}`).join(' · ')}
                      {plaintiff?.email ? ` · ${plaintiff.email}` : ''}
                      {env.expiresAt
                        ? ` · expires ${new Date(env.expiresAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}`
                        : ''}
                    </p>
                    {env.status === 'DECLINED' && declinedRecipient?.declineReason ? (
                      <p className="mt-1 text-xs text-slate-600">
                        Decline reason: “{declinedRecipient.declineReason}”
                      </p>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {typeLabel ? <Badge tone={auth ? 'blue' : 'neutral'}>{typeLabel}</Badge> : null}
                    <Badge>{env.status}</Badge>
                    {retainer?.engagementConfirmedAt ? (
                      <Badge tone="success">Engagement confirmed</Badge>
                    ) : canConfirm ? (
                      <button
                        type="button"
                        className={btnPrimary}
                        disabled={busyId === retainer!.id}
                        onClick={() => void confirm(retainer!.id)}
                      >
                        {busyId === retainer!.id ? 'Confirming…' : 'Confirm engagement'}
                      </button>
                    ) : null}
                    {canLink ? (
                      <>
                        <button
                          type="button"
                          className={btnOutline}
                          onClick={() => void copyLink(env.signingUrl!)}
                          title="Copy client signing link"
                        >
                          <Copy className="h-3.5 w-3.5" /> Link
                        </button>
                        <button
                          type="button"
                          className={btnOutline}
                          onClick={() => window.open(env.signingUrl!, '_blank', 'noopener')}
                          title="Open client signing link"
                        >
                          <ExternalLink className="h-3.5 w-3.5" /> Open
                        </button>
                      </>
                    ) : null}
                    {canCountersignLink ? (
                      <>
                        <button
                          type="button"
                          className={btnOutline}
                          onClick={() => void copyLink(env.countersignUrl!)}
                          title="Copy attorney countersign link"
                        >
                          <Copy className="h-3.5 w-3.5" /> Countersign
                        </button>
                        <button
                          type="button"
                          className={btnOutline}
                          onClick={() => window.location.assign(signingHref(env.countersignUrl!, currentAppPath()))}
                          title="Open attorney countersign link"
                        >
                          <ExternalLink className="h-3.5 w-3.5" /> Open
                        </button>
                      </>
                    ) : null}
                    {canFixEmail ? (
                      <button
                        type="button"
                        className={btnOutline}
                        disabled={busyId === env.id}
                        onClick={() => {
                          setFixEmailFor(env.id)
                          setFixEmailValue(plaintiff?.email || '')
                        }}
                      >
                        Fix email
                      </button>
                    ) : null}
                    {canRemind ? (
                      <ChannelButton
                        label="Remind"
                        busy={busyId === env.id}
                        className={btnOutline}
                        onSend={(channel) =>
                          void runAction(
                            env.id,
                            async () => {
                              await remindSignEnvelope(env.id, { channel })
                            },
                            channel === 'text' ? 'Text reminder failed' : 'Email reminder failed',
                          )
                        }
                      />
                    ) : null}
                    {canRetryFinalize ? (
                      <button
                        type="button"
                        className={btnPrimary}
                        disabled={busyId === env.id}
                        onClick={() =>
                          void (async () => {
                            setBusyId(env.id)
                            setError(null)
                            try {
                              const result = await retrySignFinalization(env.id)
                              await load()
                              if (result.result !== 'succeeded') {
                                setError('Finalization still failing — check audit events')
                              }
                            } catch (e: any) {
                              setError(e?.response?.data?.error || 'Retry finalization failed')
                            } finally {
                              setBusyId(null)
                            }
                          })()
                        }
                      >
                        Retry seal
                      </button>
                    ) : null}
                    {canSendAgain ? (
                      <button
                        type="button"
                        className={btnPrimary}
                        onClick={() =>
                          navigate(
                            `/attorney-dashboard/cases/${env.leadId}/documents?view=signatures&doc=${encodeURIComponent(
                              sendAgainDocParam(docType),
                            )}`,
                          )
                        }
                      >
                        Send again
                      </button>
                    ) : null}
                    {canVoid ? (
                      <button
                        type="button"
                        className={btnOutline}
                        disabled={busyId === env.id}
                        onClick={() => {
                          if (!window.confirm('Void this signature request? The signing link will stop working.')) return
                          void runAction(env.id, () => voidSignEnvelope(env.id), 'Void failed')
                        }}
                      >
                        Void
                      </button>
                    ) : null}
                    {canDownload ? (
                      <>
                        <button
                          type="button"
                          className={btnOutline}
                          disabled={busyId === env.id}
                          onClick={() =>
                            void runAction(
                              env.id,
                              () =>
                                downloadSignEnvelopeFile(env.id, 'completed', {
                                  fileName: `${env.title || 'signed'}.pdf`,
                                }),
                              'Download failed',
                            )
                          }
                        >
                          PDF
                        </button>
                        <button
                          type="button"
                          className={btnOutline}
                          disabled={busyId === env.id}
                          onClick={() =>
                            void runAction(
                              env.id,
                              () =>
                                downloadSignEnvelopeFile(env.id, 'certificate', {
                                  fileName: `${env.title || 'certificate'}-coc.pdf`,
                                }),
                              'Certificate download failed',
                            )
                          }
                        >
                          CoC
                        </button>
                      </>
                    ) : null}
                    <button type="button" className={btnOutline} onClick={() => void toggleEvents(env.id)}>
                      {eventsFor === env.id ? 'Hide audit' : 'Audit'}
                    </button>
                  </div>
                </div>
                {fixEmailFor === env.id ? (
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <input
                      type="email"
                      value={fixEmailValue}
                      onChange={(e) => setFixEmailValue(e.target.value)}
                      placeholder="corrected@example.com"
                      className="min-w-[220px] flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
                    />
                    <button
                      type="button"
                      className={btnPrimary}
                      disabled={busyId === env.id || !fixEmailValue.trim()}
                      onClick={() =>
                        void runAction(
                          env.id,
                          async () => {
                            await correctSignSignerEmail(env.id, fixEmailValue.trim())
                            setFixEmailFor(null)
                            setFixEmailValue('')
                          },
                          'Could not update recipient email',
                        )
                      }
                    >
                      {busyId === env.id ? 'Sending…' : 'Re-send'}
                    </button>
                    <button
                      type="button"
                      className={btnOutline}
                      onClick={() => {
                        setFixEmailFor(null)
                        setFixEmailValue('')
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                ) : null}
                {eventsFor === env.id ? (
                  <div className="mt-3 rounded-lg border border-slate-100 bg-slate-50 px-3 py-2">
                    {eventsLoading ? (
                      <p className="text-xs text-slate-500">Loading audit events…</p>
                    ) : events.length === 0 ? (
                      <p className="text-xs text-slate-500">No audit events recorded yet.</p>
                    ) : (
                      <ul className="space-y-1.5">
                        {events.map((ev) => (
                          <li key={ev.id} className="text-xs text-slate-600">
                            <span className="font-mono text-[11px] text-slate-400">
                              {new Date(ev.createdAt).toLocaleString()}
                            </span>{' '}
                            <span className="font-semibold text-slate-800">{ev.eventType}</span>
                            {ev.eventHash ? (
                              <span className="ml-1 font-mono text-[10px] text-slate-400">
                                {ev.eventHash.slice(0, 10)}…
                              </span>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ) : null}
              </li>
            )
          })}
        </ul>
      )}
    </SectionCard>
  )
}
