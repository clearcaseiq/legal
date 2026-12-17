/**
 * Guest / recipient signing experience for ClearCaseIQ Sign (A8–A10).
 * Route: /sign/session/:token — token is the only credential.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { Ban, Check, Loader2, PenLine } from 'lucide-react'
import { getStoredRole } from '../../lib/auth'
import { BackButton } from '../shared/ui'
import {
  acceptSignSessionConsent,
  completeSignSession,
  declineSignSession,
  downloadSignSessionArtifact,
  getSignSession,
  getSignSessionArtifactStatus,
  getSignSessionPdfObjectUrl,
  signSessionFieldImageSrc,
  type SignSessionPayload,
} from '../../lib/api-sign'

type PageImage = { url: string; aspect: number }

const PAGE_BASE_WIDTH = 720

function signingReturnPath(recipientRole: string | null | undefined): string {
  const stored = getStoredRole()
  if (stored === 'attorney' || stored === 'staff') return '/attorney-dashboard/cases/tasks'
  if (stored === 'admin') return '/admin'
  if (stored === 'specialist') return '/assistance'
  if (stored === 'plaintiff') return '/dashboard?tab=tasks'
  const role = (recipientRole || '').toLowerCase()
  if (role === 'attorney' || role === 'additional_attorney' || role === 'staff') {
    return '/attorney-dashboard/cases/tasks'
  }
  return '/dashboard?tab=tasks'
}

function safeReturnPath(raw: string | null): string | null {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//') || raw.includes('://')) return null
  return raw
}

export default function SignSessionPage() {
  const { token = '' } = useParams<{ token: string }>()
  const location = useLocation()
  const navigate = useNavigate()
  const [session, setSession] = useState<SignSessionPayload | null>(null)
  const [pages, setPages] = useState<PageImage[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [consentChecked, setConsentChecked] = useState(false)
  const [consentDone, setConsentDone] = useState(false)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [allSigned, setAllSigned] = useState(false)
  const [artifactsReady, setArtifactsReady] = useState(false)
  const [artifactsFailed, setArtifactsFailed] = useState(false)
  const [artifactBusy, setArtifactBusy] = useState<'completed' | 'certificate' | null>(null)
  const [fieldText, setFieldText] = useState<Record<string, string>>({})
  const [declineOpen, setDeclineOpen] = useState(false)
  const [declineReason, setDeclineReason] = useState('')
  const [sigMode, setSigMode] = useState<'draw' | 'type'>('draw')
  const [typedName, setTypedName] = useState('')
  const [initialsMode, setInitialsMode] = useState<'draw' | 'type'>('draw')
  const [typedInitials, setTypedInitials] = useState('')
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const initialsCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const drawing = useRef(false)
  const drawingInitials = useRef(false)

  const load = useCallback(async () => {
    if (!token) {
      setError('Missing signing link')
      setLoading(false)
      return
    }
    setLoading(true)
    setError(null)
    let objectUrl: string | null = null
    try {
      const data = await getSignSession(token)
      setSession(data)
      if (data.terminal) {
        setDone(true)
        setConsentDone(true)
        setConsentChecked(true)
        setAllSigned(Boolean(data.terminal.allSigned))
        if (data.terminal.kind === 'declined') {
          setSession({ ...data, status: 'DECLINED' })
        }
        setPages([])
        return
      }
      setConsentDone(data.consent.accepted)
      setConsentChecked(data.consent.accepted)
      setTypedName((prev) => prev || data.recipient.name || '')
      const initial: Record<string, string> = {}
      for (const f of data.fields) {
        if (f.frozenValue) initial[f.id] = f.frozenValue
      }
      setFieldText(initial)
      if (data.document.available) {
        objectUrl = await getSignSessionPdfObjectUrl(token)
        const pdfjs = await import('pdfjs-dist')
        pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs'
        const doc = await pdfjs.getDocument({ url: objectUrl }).promise
        const rendered: PageImage[] = []
        for (let i = 1; i <= doc.numPages; i++) {
          const page = await doc.getPage(i)
          const base = page.getViewport({ scale: 1 })
          const viewport = page.getViewport({ scale: (PAGE_BASE_WIDTH * 2) / base.width })
          const canvas = document.createElement('canvas')
          canvas.width = viewport.width
          canvas.height = viewport.height
          await page.render({ canvasContext: canvas.getContext('2d')!, viewport }).promise
          rendered.push({ url: canvas.toDataURL('image/png'), aspect: base.height / base.width })
        }
        setPages(rendered)
        await doc.destroy()
      }
    } catch (e: any) {
      setError(e?.response?.data?.error || 'This signing link is invalid or expired.')
    } finally {
      if (objectUrl) URL.revokeObjectURL(objectUrl)
      setLoading(false)
    }
  }, [token])

  useEffect(() => {
    void load()
  }, [load])

  const onPadFactory =
    (
      canvasRefLocal: React.RefObject<HTMLCanvasElement | null>,
      drawingRef: React.MutableRefObject<boolean>,
    ) =>
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      const canvas = canvasRefLocal.current
      if (!canvas) return
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      const rect = canvas.getBoundingClientRect()
      const x = ((e.clientX - rect.left) / rect.width) * canvas.width
      const y = ((e.clientY - rect.top) / rect.height) * canvas.height
      if (e.type === 'pointerdown') {
        drawingRef.current = true
        canvas.setPointerCapture(e.pointerId)
        ctx.beginPath()
        ctx.moveTo(x, y)
        return
      }
      if (!drawingRef.current) return
      if (e.type === 'pointerup' || e.type === 'pointercancel') {
        drawingRef.current = false
        return
      }
      ctx.lineWidth = 2.5
      ctx.lineCap = 'round'
      ctx.strokeStyle = '#0f172a'
      ctx.lineTo(x, y)
      ctx.stroke()
    }

  const onPad = onPadFactory(canvasRef, drawing)
  const onInitialsPad = onPadFactory(initialsCanvasRef, drawingInitials)

  const clearPad = (which: 'signature' | 'initials' = 'signature') => {
    const canvas = which === 'initials' ? initialsCanvasRef.current : canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, canvas.width, canvas.height)
  }

  const typedSignatureDataUrl = (name: string, opts?: { height?: number; fontSize?: number }): string | null => {
    const text = name.trim()
    if (!text) return null
    const canvas = document.createElement('canvas')
    canvas.width = 640
    canvas.height = opts?.height ?? 160
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.fillStyle = '#0f172a'
    ctx.font = `italic ${opts?.fontSize ?? 48}px "Segoe Script", "Brush Script MT", cursive`
    ctx.textBaseline = 'middle'
    ctx.fillText(text, 24, canvas.height / 2)
    return canvas.toDataURL('image/png')
  }

  const fieldOptions = (configJson: string | null | undefined): string[] => {
    if (!configJson) return []
    try {
      const cfg = JSON.parse(configJson)
      if (!Array.isArray(cfg?.options)) return []
      return cfg.options.map((o: unknown) => String(o)).filter(Boolean)
    } catch {
      return []
    }
  }

  const acceptConsent = async () => {
    if (!consentChecked || !token) return
    setBusy(true)
    try {
      await acceptSignSessionConsent(token)
      setConsentDone(true)
    } catch (e: any) {
      setError(e?.response?.data?.error || 'Could not record consent')
    } finally {
      setBusy(false)
    }
  }

  const submit = async () => {
    if (!token || !session) return
    setBusy(true)
    setError(null)
    try {
      const myFields = session.fields.filter((f) => f.recipientId === session.recipient.id)
      const needsSignature = myFields.some((f) => f.fieldType === 'signature')
      const needsInitials = myFields.some((f) => f.fieldType === 'initials')
      const canvas = canvasRef.current
      const signatureDataUrl = needsSignature
        ? sigMode === 'type'
          ? typedSignatureDataUrl(typedName || session.recipient.name || '')
          : canvas && !isCanvasBlank(canvas)
            ? canvas.toDataURL('image/png')
            : null
        : null
      if (needsSignature && !signatureDataUrl) {
        setError(sigMode === 'type' ? 'Type your full name to sign.' : 'Draw your signature before submitting.')
        setBusy(false)
        return
      }
      const initialsCanvas = initialsCanvasRef.current
      const initialsDataUrl = needsInitials
        ? initialsMode === 'type'
          ? typedSignatureDataUrl(typedInitials || initialsFromName(session.recipient.name), {
              height: 120,
              fontSize: 40,
            })
          : initialsCanvas && !isCanvasBlank(initialsCanvas)
            ? initialsCanvas.toDataURL('image/png')
            : signatureDataUrl
        : null
      if (needsInitials && !initialsDataUrl) {
        setError(initialsMode === 'type' ? 'Type your initials.' : 'Draw your initials before submitting.')
        setBusy(false)
        return
      }
      const fieldValues = myFields
        .filter((f) => !f.readOnly && f.fieldType !== 'signature' && f.fieldType !== 'initials')
        .map((f) => ({ fieldId: f.id, valueText: fieldText[f.id] || '' }))
      const result = await completeSignSession(token, {
        fieldValues,
        signatureDataUrl,
        initialsDataUrl,
      })
      setAllSigned(Boolean(result.allSigned))
      setDone(true)
    } catch (e: any) {
      setError(e?.response?.data?.error || 'Could not complete signing')
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    const terminal = session?.terminal
    const allowArtifacts =
      done &&
      allSigned &&
      Boolean(token) &&
      session?.status !== 'DECLINED' &&
      (!terminal || terminal.canDownloadArtifacts) &&
      terminal?.kind !== 'voided' &&
      terminal?.kind !== 'expired' &&
      terminal?.kind !== 'revoked'
    if (!allowArtifacts) return
    let cancelled = false
    let attempts = 0
    setArtifactsFailed(false)
    const probe = async () => {
      try {
        const status = await getSignSessionArtifactStatus(token)
        if (cancelled) return
        if (status.failed || status.envelopeStatus === 'FINALIZATION_FAILED') {
          setArtifactsFailed(true)
          setArtifactsReady(false)
          return
        }
        if (status.completed || status.certificate) {
          setArtifactsReady(true)
          setArtifactsFailed(false)
          return
        }
      } catch {
        /* keep polling while finalization runs */
      }
      if (!cancelled && attempts < 24) {
        attempts += 1
        window.setTimeout(() => void probe(), 1500)
      } else if (!cancelled) {
        // Timed out waiting for seal — leave downloads disabled with a clear cue.
        setArtifactsFailed(true)
      }
    }
    void probe()
    return () => {
      cancelled = true
    }
  }, [done, allSigned, token, session?.status, session?.terminal])

  const leaveSigning = () => {
    const native = (window as unknown as { ReactNativeWebView?: { postMessage: (msg: string) => void } }).ReactNativeWebView
    if (native) {
      native.postMessage(JSON.stringify({ type: 'sign_back' }))
      return
    }
    const requested = safeReturnPath(new URLSearchParams(location.search).get('return'))
    if (requested) {
      navigate(requested)
      return
    }
    const stored = getStoredRole()
    if (stored) {
      navigate(signingReturnPath(session?.recipient.role))
      return
    }
    if (location.key !== 'default') {
      navigate(-1)
      return
    }
    navigate(signingReturnPath(session?.recipient.role))
  }

  const decline = async () => {
    if (!token) return
    setBusy(true)
    setError(null)
    try {
      const reason = declineReason.trim() || undefined
      await declineSignSession(token, reason)
      setDeclineOpen(false)
      setDone(true)
      setSession((s) => (s ? { ...s, status: 'DECLINED' } : s))
    } catch (e: any) {
      setError(e?.response?.data?.error || 'Could not decline')
    } finally {
      setBusy(false)
    }
  }

  if (loading) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center text-slate-500">
        <Loader2 className="mr-2 h-5 w-5 animate-spin" /> Loading agreement…
      </div>
    )
  }

  if (error && !session) {
    return (
      <div className="mx-auto max-w-lg px-4 py-16 text-center">
        <h1 className="text-xl font-semibold text-slate-900">Unable to open signing link</h1>
        <p className="mt-2 text-sm text-slate-600">{error}</p>
        <div className="mt-6 flex justify-center">
          <BackButton onClick={leaveSigning} label="Back to tasks" />
        </div>
      </div>
    )
  }

  if (done) {
    const docType = session?.documentType || ''
    const isAuth =
      docType === 'hipaa_authorization' || docType === 'police_report_authorization'
    const terminalKind = session?.terminal?.kind
    const declined = session?.status === 'DECLINED' || terminalKind === 'declined'
    const closedOut =
      terminalKind === 'voided' || terminalKind === 'expired' || terminalKind === 'revoked'
    const title = declined
      ? 'Decline recorded'
      : terminalKind === 'voided'
        ? 'Agreement voided'
        : terminalKind === 'expired'
          ? 'Link expired'
          : terminalKind === 'revoked'
            ? 'Link revoked'
            : 'Signature submitted'
    const body = declined
      ? session?.terminal?.message ||
        'Your attorney has been notified. You can close this window — the signing link will no longer work.'
      : closedOut
        ? session?.terminal?.message || 'This signing link is no longer available.'
        : allSigned
          ? artifactsFailed
            ? 'Your signature was recorded, but sealing the final PDF failed. Your attorney has been notified and can retry the seal from the case.'
            : artifactsReady
              ? 'Your signed copy is ready to download.'
              : 'Sealing your signed copy… this usually takes a few seconds.'
          : isAuth
            ? 'You can close this window. A copy of this authorization will appear on your case shortly.'
            : 'You can close this window. A copy will be available on your case once everyone has signed.'
    const showDownloads =
      !declined &&
      !closedOut &&
      allSigned &&
      !artifactsFailed &&
      (!session?.terminal || session.terminal.canDownloadArtifacts)
    return (
      <div className="mx-auto max-w-lg px-4 py-16 text-center">
        <div
          className={`mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full ${
            declined || closedOut ? 'bg-slate-100 text-slate-600' : 'bg-emerald-100 text-emerald-700'
          }`}
        >
          {declined || closedOut ? <Ban className="h-6 w-6" /> : <Check className="h-6 w-6" />}
        </div>
        <h1 className="text-xl font-semibold text-slate-900">{title}</h1>
        <p className="mt-2 text-sm text-slate-600">{body}</p>
        <div className="mt-6 flex justify-center">
          <BackButton onClick={leaveSigning} label="Back to tasks" />
        </div>
        {showDownloads ? (
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50"
              disabled={!artifactsReady || artifactBusy !== null}
              onClick={() =>
                void (async () => {
                  setArtifactBusy('completed')
                  try {
                    await downloadSignSessionArtifact(token, 'completed', {
                      fileName: `${session?.title || 'signed'}.pdf`,
                    })
                  } catch (e: any) {
                    setError(e?.response?.data?.error || 'Download failed')
                  } finally {
                    setArtifactBusy(null)
                  }
                })()
              }
            >
              {artifactBusy === 'completed' ? 'Downloading…' : 'Download PDF'}
            </button>
            <button
              type="button"
              className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 disabled:opacity-50"
              disabled={!artifactsReady || artifactBusy !== null}
              onClick={() =>
                void (async () => {
                  setArtifactBusy('certificate')
                  try {
                    await downloadSignSessionArtifact(token, 'certificate', {
                      fileName: `${session?.title || 'signed'}-coc.pdf`,
                    })
                  } catch (e: any) {
                    setError(e?.response?.data?.error || 'Download failed')
                  } finally {
                    setArtifactBusy(null)
                  }
                })()
              }
            >
              {artifactBusy === 'certificate' ? 'Downloading…' : 'Certificate'}
            </button>
          </div>
        ) : null}
        {error ? <p className="mt-3 text-sm text-rose-700">{error}</p> : null}
      </div>
    )
  }

  return (
    <div className="mx-auto max-w-4xl px-4 py-8">
      <div className="mb-6 flex items-start gap-3">
        <div className="rounded-lg bg-slate-900 p-2 text-white">
          <PenLine className="h-5 w-5" />
        </div>
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">ClearCaseIQ Sign</p>
          <h1 className="text-2xl font-semibold text-slate-900">{session?.title}</h1>
          <p className="text-sm text-slate-600">
            Signing as {session?.recipient.name} ({session?.recipient.role})
          </p>
          {(() => {
            const sessionExp = session?.sessionExpiresAt ? new Date(session.sessionExpiresAt).getTime() : null
            const envelopeExp = session?.envelopeExpiresAt ? new Date(session.envelopeExpiresAt).getTime() : null
            const candidates = [sessionExp, envelopeExp].filter((t): t is number => Number.isFinite(t))
            if (!candidates.length) return null
            const soonest = Math.min(...candidates)
            const msLeft = soonest - Date.now()
            if (msLeft <= 0) return null
            const hoursLeft = msLeft / 3_600_000
            const label = new Date(soonest).toLocaleString(undefined, {
              month: 'short',
              day: 'numeric',
              year: 'numeric',
              hour: 'numeric',
              minute: '2-digit',
            })
            const urgent = hoursLeft <= 48
            return (
              <p className={`mt-1 text-sm ${urgent ? 'font-medium text-amber-700' : 'text-slate-500'}`}>
                {urgent ? 'Link expires soon — ' : 'This signing link expires '}
                {label}
                {hoursLeft < 24 ? ` (${Math.max(1, Math.round(hoursLeft))}h left)` : hoursLeft < 72 ? ` (${Math.round(hoursLeft)}h left)` : ''}
              </p>
            )
          })()}
        </div>
      </div>

      {error && (
        <div className="mb-4 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700 ring-1 ring-rose-200">{error}</div>
      )}

      {!consentDone ? (
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="text-lg font-semibold text-slate-900">
            {session?.documentType === 'hipaa_authorization' ||
            session?.documentType === 'police_report_authorization'
              ? 'Electronic signature consent (medical / authorization)'
              : 'Electronic signature consent'}
          </h2>
          {session?.consent.requiresRenewal ? (
            <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200">
              The electronic signature consent copy was updated. Please review and accept again to continue.
            </p>
          ) : null}
          <p className="mt-3 text-sm leading-relaxed text-slate-700">{session?.consent.text}</p>
          <label className="mt-4 flex items-start gap-2 text-sm text-slate-800">
            <input
              type="checkbox"
              className="mt-1"
              checked={consentChecked}
              onChange={(e) => setConsentChecked(e.target.checked)}
            />
            <span>I agree to sign this document electronically (consent version {session?.consent.version}).</span>
          </label>
          <button
            type="button"
            disabled={!consentChecked || busy}
            onClick={() => void acceptConsent()}
            className="mt-4 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
          >
            {busy ? 'Saving…' : 'Continue to document'}
          </button>
        </div>
      ) : (
        <div className="space-y-6">
          <div className="space-y-4">
            {pages.map((page, idx) => (
              <div key={idx} className="relative overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
                <img src={page.url} alt={`Page ${idx + 1}`} className="block w-full" />
                {session?.fields
                  .filter((f) => f.page === idx)
                  .map((f) => {
                    const completed = Boolean(f.completed)
                    const imageSrc = completed ? signSessionFieldImageSrc(f.imageUrl) : null
                    const displayText =
                      completed
                        ? f.submittedValueText || f.frozenValue || ''
                        : f.frozenValue || ''
                    return (
                      <div
                        key={f.id}
                        className={
                          completed
                            ? 'absolute overflow-hidden border border-emerald-500/50 bg-white/80 px-0.5 text-[10px] text-slate-800'
                            : 'absolute border border-indigo-400/70 bg-indigo-50/40 px-1 text-[10px] text-indigo-900'
                        }
                        style={{
                          left: `${f.x * 100}%`,
                          top: `${f.y * 100}%`,
                          width: `${f.width * 100}%`,
                          height: `${f.height * 100}%`,
                        }}
                        title={
                          completed
                            ? `${f.label || f.fieldType}${f.completedByRole ? ` (${f.completedByRole})` : ''} — signed`
                            : f.label || f.fieldType
                        }
                      >
                        {imageSrc ? (
                          <img
                            src={imageSrc}
                            alt={f.label || f.fieldType}
                            className="h-full w-full object-contain object-left"
                            draggable={false}
                          />
                        ) : completed ? (
                          <span className="block truncate px-0.5 leading-tight">
                            {displayText || f.label || f.fieldType}
                          </span>
                        ) : (
                          <>
                            {f.label || f.fieldType}
                            {f.frozenValue ? `: ${f.frozenValue}` : ''}
                          </>
                        )}
                      </div>
                    )
                  })}
              </div>
            ))}
            {pages.length === 0 && (
              <p className="rounded-lg border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500">
                Document preview unavailable. You can still complete the fields below.
              </p>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <h2 className="text-base font-semibold text-slate-900">Your fields</h2>
            <div className="mt-3 space-y-3">
              {session?.fields
                .filter((f) => f.recipientId === session.recipient.id && f.fieldType !== 'signature' && f.fieldType !== 'initials')
                .map((f) => {
                  const options = fieldOptions(f.configJson)
                  if (f.fieldType === 'checkbox') {
                    return (
                      <label key={f.id} className="flex items-start gap-2 text-sm">
                        <input
                          type="checkbox"
                          className="mt-1"
                          checked={fieldText[f.id] === 'true'}
                          disabled={f.readOnly}
                          onChange={(e) =>
                            setFieldText((prev) => ({ ...prev, [f.id]: e.target.checked ? 'true' : '' }))
                          }
                        />
                        <span className="font-medium text-slate-700">
                          {f.label || 'Checkbox'}
                          {f.required ? ' *' : ''}
                        </span>
                      </label>
                    )
                  }
                  if (f.fieldType === 'radio' && options.length > 0) {
                    return (
                      <fieldset key={f.id} className="text-sm">
                        <legend className="font-medium text-slate-700">
                          {f.label || 'Choice'}
                          {f.required ? ' *' : ''}
                        </legend>
                        <div className="mt-2 space-y-1.5">
                          {options.map((opt) => (
                            <label key={opt} className="flex items-center gap-2">
                              <input
                                type="radio"
                                name={`field-${f.id}`}
                                checked={fieldText[f.id] === opt}
                                disabled={f.readOnly}
                                onChange={() => setFieldText((prev) => ({ ...prev, [f.id]: opt }))}
                              />
                              <span>{opt}</span>
                            </label>
                          ))}
                        </div>
                      </fieldset>
                    )
                  }
                  if (f.fieldType === 'dropdown' && options.length > 0) {
                    return (
                      <label key={f.id} className="block text-sm">
                        <span className="font-medium text-slate-700">
                          {f.label || 'Select'}
                          {f.required ? ' *' : ''}
                        </span>
                        <select
                          className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 disabled:bg-slate-50"
                          value={fieldText[f.id] || ''}
                          disabled={f.readOnly}
                          onChange={(e) => setFieldText((prev) => ({ ...prev, [f.id]: e.target.value }))}
                        >
                          <option value="">Choose…</option>
                          {options.map((opt) => (
                            <option key={opt} value={opt}>
                              {opt}
                            </option>
                          ))}
                        </select>
                      </label>
                    )
                  }
                  return (
                    <label key={f.id} className="block text-sm">
                      <span className="font-medium text-slate-700">
                        {f.label || f.fieldType}
                        {f.required ? ' *' : ''}
                      </span>
                      <input
                        className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 disabled:bg-slate-50"
                        value={fieldText[f.id] || ''}
                        disabled={f.readOnly}
                        onChange={(e) => setFieldText((prev) => ({ ...prev, [f.id]: e.target.value }))}
                      />
                    </label>
                  )
                })}
            </div>

            {session?.fields.some(
              (f) => f.recipientId === session.recipient.id && f.fieldType === 'signature',
            ) ? (
            <div className="mt-5">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-sm font-medium text-slate-700">Your signature</p>
                <div className="inline-flex rounded-lg bg-slate-100 p-0.5 text-xs font-semibold">
                  <button
                    type="button"
                    className={`rounded-md px-2.5 py-1 ${sigMode === 'draw' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'}`}
                    onClick={() => setSigMode('draw')}
                  >
                    Draw
                  </button>
                  <button
                    type="button"
                    className={`rounded-md px-2.5 py-1 ${sigMode === 'type' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'}`}
                    onClick={() => {
                      setSigMode('type')
                      if (!typedName.trim()) setTypedName(session?.recipient.name || '')
                    }}
                  >
                    Type
                  </button>
                </div>
              </div>
              {sigMode === 'draw' ? (
                <>
                  <canvas
                    ref={canvasRef}
                    width={640}
                    height={160}
                    className="mt-2 w-full touch-none rounded-lg border border-slate-300 bg-white"
                    onPointerDown={onPad}
                    onPointerMove={onPad}
                    onPointerUp={onPad}
                    onPointerCancel={onPad}
                  />
                  <button type="button" className="mt-2 text-sm text-slate-600 underline" onClick={() => clearPad('signature')}>
                    Clear signature
                  </button>
                </>
              ) : (
                <div className="mt-2 space-y-2">
                  <input
                    type="text"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                    placeholder="Type your full legal name"
                    value={typedName}
                    onChange={(e) => setTypedName(e.target.value)}
                    autoComplete="name"
                  />
                  <div
                    className="flex h-24 items-center rounded-lg border border-slate-300 bg-white px-4 text-3xl italic text-slate-900"
                    style={{ fontFamily: '"Segoe Script", "Brush Script MT", cursive' }}
                    aria-hidden
                  >
                    {typedName.trim() || 'Your signature'}
                  </div>
                </div>
              )}
            </div>
            ) : null}

            {session?.fields.some(
              (f) => f.recipientId === session.recipient.id && f.fieldType === 'initials',
            ) ? (
            <div className="mt-5">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-sm font-medium text-slate-700">Your initials</p>
                <div className="inline-flex rounded-lg bg-slate-100 p-0.5 text-xs font-semibold">
                  <button
                    type="button"
                    className={`rounded-md px-2.5 py-1 ${initialsMode === 'draw' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'}`}
                    onClick={() => setInitialsMode('draw')}
                  >
                    Draw
                  </button>
                  <button
                    type="button"
                    className={`rounded-md px-2.5 py-1 ${initialsMode === 'type' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'}`}
                    onClick={() => {
                      setInitialsMode('type')
                      if (!typedInitials.trim()) {
                        setTypedInitials(initialsFromName(session?.recipient.name || ''))
                      }
                    }}
                  >
                    Type
                  </button>
                </div>
              </div>
              {initialsMode === 'draw' ? (
                <>
                  <canvas
                    ref={initialsCanvasRef}
                    width={320}
                    height={120}
                    className="mt-2 w-48 touch-none rounded-lg border border-slate-300 bg-white"
                    onPointerDown={onInitialsPad}
                    onPointerMove={onInitialsPad}
                    onPointerUp={onInitialsPad}
                    onPointerCancel={onInitialsPad}
                  />
                  <button type="button" className="mt-2 text-sm text-slate-600 underline" onClick={() => clearPad('initials')}>
                    Clear initials
                  </button>
                </>
              ) : (
                <div className="mt-2 space-y-2">
                  <input
                    type="text"
                    className="w-full max-w-xs rounded-lg border border-slate-200 px-3 py-2 text-sm uppercase"
                    placeholder="Initials"
                    value={typedInitials}
                    maxLength={8}
                    onChange={(e) => setTypedInitials(e.target.value)}
                    autoComplete="off"
                  />
                  <div
                    className="flex h-16 w-48 items-center rounded-lg border border-slate-300 bg-white px-4 text-2xl italic text-slate-900"
                    style={{ fontFamily: '"Segoe Script", "Brush Script MT", cursive' }}
                    aria-hidden
                  >
                    {typedInitials.trim() || 'ABC'}
                  </div>
                </div>
              )}
            </div>
            ) : null}

            <div className="mt-6 flex flex-wrap gap-3">
              <button
                type="button"
                disabled={busy || declineOpen}
                onClick={() => void submit()}
                className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
              >
                {busy ? 'Submitting…' : 'Complete signing'}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setDeclineOpen(true)
                  setError(null)
                }}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700"
              >
                Decline
              </button>
            </div>
            {declineOpen ? (
              <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-4 text-left">
                <p className="text-sm font-semibold text-slate-800">Decline this document?</p>
                <p className="mt-1 text-xs text-slate-500">
                  Your attorney will be notified. You can optionally share a reason.
                </p>
                <textarea
                  className="mt-3 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800"
                  rows={3}
                  placeholder="Optional reason"
                  value={declineReason}
                  onChange={(e) => setDeclineReason(e.target.value)}
                />
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void decline()}
                    className="rounded-lg bg-slate-900 px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50"
                  >
                    {busy ? 'Declining…' : 'Confirm decline'}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setDeclineOpen(false)
                      setDeclineReason('')
                    }}
                    className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm font-medium text-slate-700"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      )}
    </div>
  )
}

function initialsFromName(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return ''
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return `${parts[0][0] || ''}${parts[parts.length - 1][0] || ''}`.toUpperCase()
}

function isCanvasBlank(canvas: HTMLCanvasElement): boolean {
  const ctx = canvas.getContext('2d')
  if (!ctx) return true
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] !== 0) return false
  }
  return true
}
