/**
 * Case workspace control to send a published ClearCaseIQ Sign template.
 * Retainers countersign; HIPAA / police are plaintiff-only.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Check, Copy, Loader2, MessageSquare, Send } from 'lucide-react'
import {
  createSignEnvelope,
  listSignTemplates,
  remindSignEnvelope,
  type SignTemplate,
} from '../../lib/api-sign'

function isHipaaLike(documentType: string | null | undefined) {
  return documentType === 'hipaa_authorization' || documentType === 'police_report_authorization'
}

export function SignSendFromCase({
  leadId,
  attorneyId,
  documentTypes,
}: {
  leadId: string
  attorneyId?: string | null
  /** When set, only show templates of these document types. */
  documentTypes?: string[]
}) {
  const [templates, setTemplates] = useState<SignTemplate[]>([])
  const [templateId, setTemplateId] = useState('')
  const [enabled, setEnabled] = useState<boolean | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [textBusy, setTextBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [envelopeId, setEnvelopeId] = useState<string | null>(null)
  const [plaintiffUrl, setPlaintiffUrl] = useState<string | null>(null)
  const [attorneyUrl, setAttorneyUrl] = useState<string | null>(null)
  const [copied, setCopied] = useState<'plaintiff' | 'attorney' | null>(null)

  const load = useCallback(async () => {
    try {
      const data = await listSignTemplates({ status: 'published' })
      let published = data.templates.filter((t) => t.status === 'published' || t.publishedVersion)
      if (documentTypes?.length) {
        published = published.filter((t) => documentTypes.includes(t.documentType || ''))
      }
      setTemplates(published)
      setEnabled(true)
      setLoadError(null)
      setTemplateId((prev) => (published.some((t) => t.id === prev) ? prev : published[0]?.id || ''))
    } catch (e: any) {
      const code = e?.response?.data?.code
      setEnabled(false)
      setTemplates([])
      setLoadError(
        code === 'clearcaseiq_sign_disabled'
          ? 'ClearCaseIQ Sign is not enabled for this firm.'
          : e?.response?.data?.error || 'ClearCaseIQ Sign templates unavailable.',
      )
    }
  }, [documentTypes])

  useEffect(() => {
    void load()
  }, [load])

  const selected = useMemo(() => templates.find((t) => t.id === templateId) || null, [templates, templateId])
  const hipaaLike = isHipaaLike(selected?.documentType)

  if (enabled === null) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-500">
        <Loader2 className="mr-2 inline h-4 w-4 animate-spin" /> Checking ClearCaseIQ Sign…
      </div>
    )
  }

  if (!enabled) {
    return (
      <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
        {loadError || 'ClearCaseIQ Sign is not available.'}
      </div>
    )
  }

  if (templates.length === 0) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-600">
        No published ClearCaseIQ Sign templates
        {documentTypes?.length ? ` for ${documentTypes.join(', ')}` : ''}. Publish one under Firm Templates,
        or use the platform send options below (retainer / HIPAA / police) when ClearCaseIQ Sign is enabled for
        this firm.
      </div>
    )
  }

  const copy = async (which: 'plaintiff' | 'attorney', url: string) => {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(which)
      window.setTimeout(() => setCopied(null), 1500)
    } catch {
      setError('Could not copy link')
    }
  }

  const send = async () => {
    if (!templateId) return
    setBusy(true)
    setError(null)
    setMessage(null)
    setEnvelopeId(null)
    setPlaintiffUrl(null)
    setAttorneyUrl(null)
    try {
      const result = await createSignEnvelope({
        leadId,
        templateId,
        attorneyId: attorneyId || undefined,
      })
      setEnvelopeId(result.envelopeId)
      setPlaintiffUrl(result.plaintiffSigningUrl || null)
      setAttorneyUrl(result.attorneySigningUrl || null)
      setMessage(
        result.missingMappings?.length
          ? `Sent. Missing mappings: ${result.missingMappings.join(', ')}. Plaintiff link ready.`
          : hipaaLike
            ? 'Sent with ClearCaseIQ Sign. The client can sign or decline.'
            : 'Sent with ClearCaseIQ Sign. Plaintiff has been notified; confirm engagement after countersign.',
      )
      void load()
    } catch (e: any) {
      setError(e?.response?.data?.error || 'Could not send ClearCaseIQ Sign envelope')
    } finally {
      setBusy(false)
    }
  }

  const textClient = async () => {
    if (!envelopeId) return
    setTextBusy(true)
    setError(null)
    try {
      const result = await remindSignEnvelope(envelopeId, { channel: 'text' })
      setMessage(
        result.deliveredTo
          ? `Reminder texted to ${result.deliveredTo}.`
          : 'Reminder texted to the client.',
      )
    } catch (e: any) {
      setError(e?.response?.data?.error || 'Could not text the client signing link')
    } finally {
      setTextBusy(false)
    }
  }

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4">
      <h3 className="text-sm font-semibold text-slate-900">Send with ClearCaseIQ Sign</h3>
      <p className="mt-1 text-xs text-slate-500">
        {hipaaLike
          ? 'HIPAA / police authorizations: client signs alone and may decline.'
          : 'Uses a published Sign template. Client signs first; you countersign; then confirm engagement.'}
      </p>
      <div className="mt-3 flex flex-wrap items-end gap-2">
        <label className="min-w-[12rem] flex-1 text-xs font-medium text-slate-600">
          Template
          <select
            className="mt-1 w-full rounded-lg border border-slate-200 px-2 py-2 text-sm"
            value={templateId}
            onChange={(e) => setTemplateId(e.target.value)}
          >
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
                {t.documentType ? ` (${t.documentType})` : ''}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          disabled={busy || !templateId}
          onClick={() => void send()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50"
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
          Send for signature
        </button>
      </div>
      {message && <p className="mt-2 text-sm text-emerald-700">{message}</p>}
      {error && <p className="mt-2 text-sm text-rose-700">{error}</p>}
      {(plaintiffUrl || attorneyUrl) && (
        <div className="mt-3 space-y-2 rounded-lg border border-slate-100 bg-slate-50 p-3">
          {plaintiffUrl ? (
            <div className="flex flex-wrap items-center gap-2">
              <p className="min-w-0 flex-1 truncate text-xs text-slate-600">
                <span className="font-semibold text-slate-800">Client link:</span> {plaintiffUrl}
              </p>
              <button
                type="button"
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-semibold text-slate-700"
                onClick={() => void copy('plaintiff', plaintiffUrl)}
              >
                {copied === 'plaintiff' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                Copy
              </button>
              {envelopeId ? (
                <button
                  type="button"
                  disabled={textBusy}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-semibold text-slate-700 disabled:opacity-50"
                  onClick={() => void textClient()}
                >
                  {textBusy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <MessageSquare className="h-3.5 w-3.5" />
                  )}
                  Text link
                </button>
              ) : null}
            </div>
          ) : null}
          {attorneyUrl ? (
            <div className="flex flex-wrap items-center gap-2">
              <p className="min-w-0 flex-1 truncate text-xs text-slate-600">
                <span className="font-semibold text-slate-800">Countersign link:</span> {attorneyUrl}
              </p>
              <button
                type="button"
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-semibold text-slate-700"
                onClick={() => void copy('attorney', attorneyUrl)}
              >
                {copied === 'attorney' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                Copy
              </button>
            </div>
          ) : null}
        </div>
      )}
    </div>
  )
}
