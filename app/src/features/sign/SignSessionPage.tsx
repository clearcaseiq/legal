/**
 * Guest / recipient signing experience for ClearCaseIQ Sign (A8–A10).
 * Route: /sign/session/:token — token is the only credential.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import {
  ArrowRight,
  Ban,
  CalendarCheck,
  Check,
  ChevronLeft,
  ChevronRight,
  Circle,
  Loader2,
  Mail,
  Maximize2,
  Minimize2,
  PenLine,
  Phone,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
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
  type SignSessionFirm,
  type SignSessionPayload,
} from '../../lib/api-sign'

type PageImage = { url: string; aspect: number }
type PageTextItem = { raw: string; text: string; y: number }
type SessionField = SignSessionPayload['fields'][number]

const PAGE_BASE_WIDTH = 720
const ZOOM_LEVELS = [0.5, 0.75, 1, 1.25, 1.5, 2]
const SIGNATURE_FONT = '"Segoe Script", "Brush Script MT", cursive'
const SECTION_HEADING = /^(\d{1,2})\.\s+([A-Z][A-Za-z'’&,/\- ]{2,60})$/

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

function isAutoDate(fieldType: string): boolean {
  return fieldType === 'date_signed' || fieldType === 'date'
}

function normalizeText(s: string): string {
  return s.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ')
}

function byPosition(a: SessionField, b: SessionField): number {
  return a.page - b.page || a.y - b.y || a.x - b.x
}

function fieldPrompt(f: SessionField): string {
  if (f.fieldType === 'signature') return 'Sign'
  if (f.fieldType === 'initials') return 'Initial'
  if (f.fieldType === 'checkbox') return f.label || 'Check'
  return f.label || 'Fill in'
}

function todayLabel(): string {
  return new Intl.DateTimeFormat('en-US', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
}

export default function SignSessionPage() {
  const { token = '' } = useParams<{ token: string }>()
  const location = useLocation()
  const navigate = useNavigate()
  const [session, setSession] = useState<SignSessionPayload | null>(null)
  const [pages, setPages] = useState<PageImage[]>([])
  const [pageTexts, setPageTexts] = useState<PageTextItem[][]>([])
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
  const [signatureDataUrl, setSignatureDataUrl] = useState<string | null>(null)
  const [initialsDataUrl, setInitialsDataUrl] = useState<string | null>(null)
  const [editorFieldId, setEditorFieldId] = useState<string | null>(null)
  const [editorError, setEditorError] = useState<string | null>(null)
  const [draftValue, setDraftValue] = useState('')
  const [activeFieldId, setActiveFieldId] = useState<string | null>(null)
  const [reviewOpen, setReviewOpen] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [fullscreen, setFullscreen] = useState(false)
  const [currentPage, setCurrentPage] = useState(0)
  const [flash, setFlash] = useState<{ page: number; y: number; key: number } | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const initialsCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const drawing = useRef(false)
  const drawingInitials = useRef(false)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const pageRefs = useRef<(HTMLDivElement | null)[]>([])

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
        const texts: PageTextItem[][] = []
        for (let i = 1; i <= doc.numPages; i++) {
          const page = await doc.getPage(i)
          const base = page.getViewport({ scale: 1 })
          const viewport = page.getViewport({ scale: (PAGE_BASE_WIDTH * 2) / base.width })
          const canvas = document.createElement('canvas')
          canvas.width = viewport.width
          canvas.height = viewport.height
          await page.render({ canvasContext: canvas.getContext('2d')!, viewport }).promise
          rendered.push({ url: canvas.toDataURL('image/png'), aspect: base.height / base.width })
          try {
            const content = await page.getTextContent()
            const items: PageTextItem[] = []
            for (const item of content.items as Array<{ str?: string; transform?: number[] }>) {
              const raw = (item.str || '').trim()
              if (!raw || !item.transform) continue
              items.push({ raw, text: normalizeText(raw), y: 1 - item.transform[5] / base.height })
            }
            texts.push(items)
          } catch {
            texts.push([])
          }
        }
        setPages(rendered)
        setPageTexts(texts)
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

  const myFields = useMemo(
    () =>
      session
        ? session.fields
            .filter((f) => f.recipientId === session.recipient.id && !f.completed)
            .slice()
            .sort(byPosition)
        : [],
    [session],
  )

  const isFieldDone = useCallback(
    (f: SessionField): boolean => {
      if (isAutoDate(f.fieldType) || f.frozenValue) return true
      if (f.fieldType === 'signature') return Boolean(signatureDataUrl)
      if (f.fieldType === 'initials') return Boolean(initialsDataUrl)
      if (f.fieldType === 'checkbox') return fieldText[f.id] === 'true'
      return Boolean((fieldText[f.id] || '').trim())
    },
    [signatureDataUrl, initialsDataUrl, fieldText],
  )

  const editableFields = useMemo(
    () => myFields.filter((f) => !isAutoDate(f.fieldType) && !f.frozenValue && !f.readOnly),
    [myFields],
  )
  const requiredFields = useMemo(() => editableFields.filter((f) => f.required), [editableFields])
  const requiredDone = requiredFields.filter(isFieldDone).length
  const remaining = requiredFields.length - requiredDone
  const nextField = requiredFields.find((f) => !isFieldDone(f)) || null
  const activeIndex = activeFieldId ? requiredFields.findIndex((f) => f.id === activeFieldId) : -1
  const autoDateFields = myFields.filter((f) => isAutoDate(f.fieldType))

  const sections = useMemo(() => {
    const seen = new Set<string>()
    const out: Array<{ label: string; page: number; y: number }> = []
    pageTexts.forEach((items, page) => {
      for (const item of items) {
        const m = SECTION_HEADING.exec(item.raw)
        if (!m || seen.has(m[1])) continue
        seen.add(m[1])
        out.push({ label: `${m[1]}. ${m[2].trim()}`, page, y: item.y })
      }
    })
    return out.slice(0, 15)
  }, [pageTexts])

  const findInDocument = useCallback(
    (phrases: string[]): { page: number; y: number } | null => {
      for (const phrase of phrases) {
        const needle = normalizeText(phrase)
        for (let page = 0; page < pageTexts.length; page++) {
          const hit = pageTexts[page].find((item) => item.text.includes(needle))
          if (hit) return { page, y: hit.y }
        }
      }
      return null
    },
    [pageTexts],
  )

  useEffect(() => {
    if (!pages.length || !consentDone || done) return
    const root = fullscreen ? scrollRef.current : null
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) setCurrentPage(Number((entry.target as HTMLElement).dataset.page || 0))
        }
      },
      { root, rootMargin: '-45% 0px -50% 0px' },
    )
    pageRefs.current.forEach((el) => el && observer.observe(el))
    return () => observer.disconnect()
  }, [pages.length, fullscreen, consentDone, done, zoom])

  useEffect(() => {
    if (!fullscreen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !editorFieldId && !reviewOpen) setFullscreen(false)
    }
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    window.addEventListener('keydown', onKey)
    return () => {
      document.body.style.overflow = prevOverflow
      window.removeEventListener('keydown', onKey)
    }
  }, [fullscreen, editorFieldId, reviewOpen])

  useEffect(() => {
    if (!flash) return
    const raf = window.requestAnimationFrame(() => {
      document.getElementById('sign-clause-flash')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    })
    const t = window.setTimeout(() => setFlash(null), 2600)
    return () => {
      window.cancelAnimationFrame(raf)
      window.clearTimeout(t)
    }
  }, [flash])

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
    ctx.font = `italic ${opts?.fontSize ?? 48}px ${SIGNATURE_FONT}`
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

  const scrollToField = (f: SessionField) => {
    document.getElementById(`sign-field-${f.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }

  const openEditor = (f: SessionField) => {
    if (isAutoDate(f.fieldType) || f.frozenValue || f.readOnly) return
    setEditorError(null)
    setDraftValue(fieldText[f.id] || '')
    if (f.fieldType === 'signature' && sigMode === 'type' && !typedName.trim()) {
      setTypedName(session?.recipient.name || '')
    }
    if (f.fieldType === 'initials' && !typedInitials.trim()) {
      setTypedInitials(initialsFromName(session?.recipient.name || ''))
    }
    setEditorFieldId(f.id)
  }

  const goToField = (f: SessionField) => {
    setActiveFieldId(f.id)
    scrollToField(f)
    openEditor(f)
  }

  const goToPage = (idx: number) => {
    const clamped = Math.max(0, Math.min(pages.length - 1, idx))
    pageRefs.current[clamped]?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  const jumpToClause = (hit: { page: number; y: number }) => {
    setFlash({ ...hit, key: Date.now() })
  }

  const changeZoom = (dir: 1 | -1) => {
    setZoom((z) => {
      const idx = ZOOM_LEVELS.findIndex((l) => l >= z - 0.001)
      const next = Math.max(0, Math.min(ZOOM_LEVELS.length - 1, (idx < 0 ? 2 : idx) + dir))
      return ZOOM_LEVELS[next]
    })
  }

  const toggleCheckbox = (f: SessionField) => {
    setActiveFieldId(f.id)
    setFieldText((prev) => ({ ...prev, [f.id]: prev[f.id] === 'true' ? '' : 'true' }))
  }

  const editorField = editorFieldId ? myFields.find((f) => f.id === editorFieldId) || null : null

  const saveEditor = (advance: boolean) => {
    const f = editorField
    if (!f) return
    if (f.fieldType === 'signature') {
      const canvas = canvasRef.current
      const url =
        sigMode === 'type'
          ? typedSignatureDataUrl(typedName || session?.recipient.name || '')
          : canvas && !isCanvasBlank(canvas)
            ? canvas.toDataURL('image/png')
            : null
      if (!url) {
        setEditorError(sigMode === 'type' ? 'Type your full name to sign.' : 'Draw your signature in the box.')
        return
      }
      setSignatureDataUrl(url)
    } else if (f.fieldType === 'initials') {
      const canvas = initialsCanvasRef.current
      const url =
        initialsMode === 'type'
          ? typedSignatureDataUrl(typedInitials || initialsFromName(session?.recipient.name || ''), {
              height: 120,
              fontSize: 40,
            })
          : canvas && !isCanvasBlank(canvas)
            ? canvas.toDataURL('image/png')
            : null
      if (!url) {
        setEditorError(initialsMode === 'type' ? 'Type your initials.' : 'Draw your initials in the box.')
        return
      }
      setInitialsDataUrl(url)
    } else if (f.fieldType === 'checkbox') {
      setFieldText((prev) => ({ ...prev, [f.id]: draftValue === 'true' ? 'true' : '' }))
    } else {
      if (f.required && !draftValue.trim()) {
        setEditorError('This field is required.')
        return
      }
      setFieldText((prev) => ({ ...prev, [f.id]: draftValue }))
    }
    setEditorFieldId(null)
    setEditorError(null)
    if (!advance) return
    const sameKind = (x: SessionField) =>
      (f.fieldType === 'signature' || f.fieldType === 'initials') && x.fieldType === f.fieldType
    const next = requiredFields.find((x) => x.id !== f.id && !sameKind(x) && !isFieldDone(x))
    if (next) {
      window.setTimeout(() => goToField(next), 60)
    } else {
      setActiveFieldId(null)
      window.setTimeout(() => setReviewOpen(true), 60)
    }
  }

  const submit = async () => {
    if (!token || !session) return
    setBusy(true)
    setError(null)
    try {
      const needsSignature = myFields.some((f) => f.fieldType === 'signature' && f.required && !f.frozenValue)
      const needsInitials = myFields.some((f) => f.fieldType === 'initials' && f.required && !f.frozenValue)
      if (needsSignature && !signatureDataUrl) {
        setError('Add your signature before submitting.')
        return
      }
      if (needsInitials && !initialsDataUrl) {
        setError('Add your initials before submitting.')
        return
      }
      const fieldValues = myFields
        .filter(
          (f) =>
            !f.readOnly &&
            f.fieldType !== 'signature' &&
            f.fieldType !== 'initials' &&
            !isAutoDate(f.fieldType),
        )
        .map((f) => ({ fieldId: f.id, valueText: fieldText[f.id] || '' }))
      let timeZone: string | null = null
      try {
        timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || null
      } catch {
        timeZone = null
      }
      const result = await completeSignSession(token, {
        fieldValues,
        signatureDataUrl,
        initialsDataUrl,
        timeZone,
      })
      setReviewOpen(false)
      setFullscreen(false)
      setAllSigned(Boolean(result.allSigned))
      setDone(true)
    } catch (e: any) {
      setError(e?.response?.data?.error || 'Could not complete signing')
      setReviewOpen(false)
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
    const showTimeline = !declined && !closedOut
    const firm = session?.firm || null
    const steps: Array<{ label: string; state: 'done' | 'active' | 'pending' | 'failed' }> = [
      { label: 'You signed', state: 'done' },
      {
        label: allSigned ? 'All parties signed' : 'Waiting for the other signers (such as your attorney’s countersignature)',
        state: allSigned ? 'done' : 'active',
      },
      {
        label: artifactsFailed ? 'Sealing the final copy failed' : 'Final signed copy sealed',
        state: artifactsFailed ? 'failed' : artifactsReady ? 'done' : allSigned ? 'active' : 'pending',
      },
    ]
    return (
      <div className="mx-auto max-w-lg px-4 py-16 text-center">
        {firm ? <FirmBadge firm={firm} centered /> : null}
        <div
          className={`mx-auto mb-4 mt-6 flex h-12 w-12 items-center justify-center rounded-full ${
            declined || closedOut ? 'bg-slate-100 text-slate-600' : 'bg-emerald-100 text-emerald-700'
          }`}
        >
          {declined || closedOut ? <Ban className="h-6 w-6" /> : <Check className="h-6 w-6" />}
        </div>
        <h1 className="text-xl font-semibold text-slate-900">{title}</h1>
        {session?.title ? <p className="mt-1 text-sm font-medium text-slate-700">{session.title}</p> : null}
        <p className="mt-2 text-sm text-slate-600">{body}</p>
        {showTimeline ? (
          <ol className="mx-auto mt-5 max-w-sm space-y-2 text-left text-sm">
            {steps.map((s) => (
              <li key={s.label} className="flex items-start gap-2">
                {s.state === 'done' ? (
                  <Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                ) : s.state === 'active' ? (
                  <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-indigo-600" />
                ) : s.state === 'failed' ? (
                  <Ban className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                ) : (
                  <Circle className="mt-0.5 h-4 w-4 shrink-0 text-slate-300" />
                )}
                <span className={s.state === 'pending' ? 'text-slate-400' : 'text-slate-700'}>{s.label}</span>
              </li>
            ))}
          </ol>
        ) : null}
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
              {artifactBusy === 'completed' ? 'Downloading…' : 'Download signed PDF'}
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
              {artifactBusy === 'certificate' ? 'Downloading…' : 'Signing certificate'}
            </button>
          </div>
        ) : null}
        {firm && (firm.phone || firm.email || firm.attorneyEmail) ? (
          <p className="mt-6 text-xs text-slate-500">
            Questions? Contact {firm.attorneyName || firm.name}
            {firm.phone ? ` at ${firm.phone}` : ''}
            {firm.attorneyEmail || firm.email ? ` · ${firm.attorneyEmail || firm.email}` : ''}
          </p>
        ) : null}
        {error ? <p className="mt-3 text-sm text-rose-700">{error}</p> : null}
      </div>
    )
  }

  const firm = session?.firm || null
  const keyTerms = session?.keyTerms || []
  const progressPct = requiredFields.length ? Math.round((requiredDone / requiredFields.length) * 100) : 100

  const expiryNotice = (() => {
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
  })()

  const primaryAction = () => {
    if (nextField) goToField(nextField)
    else setReviewOpen(true)
  }
  const primaryLabel = nextField ? (requiredDone === 0 ? 'Start signing' : 'Next field') : 'Review & sign'

  const header = (
    <div className="mb-6 rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        {firm ? (
          <FirmBadge firm={firm} />
        ) : (
          <div className="flex items-center gap-3">
            <div className="rounded-lg bg-slate-900 p-2 text-white">
              <PenLine className="h-5 w-5" />
            </div>
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">ClearCaseIQ Sign</p>
          </div>
        )}
        {firm && (firm.phone || firm.attorneyEmail || firm.email) ? (
          <div className="flex flex-col gap-1 text-sm text-slate-600">
            {firm.phone ? (
              <a href={`tel:${firm.phone}`} className="inline-flex items-center gap-1.5 hover:text-slate-900">
                <Phone className="h-3.5 w-3.5" /> {firm.phone}
              </a>
            ) : null}
            {firm.attorneyEmail || firm.email ? (
              <a
                href={`mailto:${firm.attorneyEmail || firm.email}`}
                className="inline-flex items-center gap-1.5 hover:text-slate-900"
              >
                <Mail className="h-3.5 w-3.5" /> {firm.attorneyEmail || firm.email}
              </a>
            ) : null}
          </div>
        ) : null}
      </div>
      <div className="mt-4 border-t border-slate-100 pt-4">
        <h1 className="text-xl font-semibold text-slate-900 sm:text-2xl">{session?.title}</h1>
        <p className="text-sm text-slate-600">
          Signing as {session?.recipient.name} ({session?.recipient.role})
        </p>
        {expiryNotice}
      </div>
    </div>
  )

  if (!consentDone) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-8">
        {header}
        {error && (
          <div className="mb-4 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700 ring-1 ring-rose-200">{error}</div>
        )}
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
            <span>I agree to sign this document electronically.</span>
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
      </div>
    )
  }

  const renderFieldOverlay = (f: SessionField) => {
    const box = {
      left: `${f.x * 100}%`,
      top: `${f.y * 100}%`,
      width: `${f.width * 100}%`,
      height: `${f.height * 100}%`,
    }
    const mine = f.recipientId === session?.recipient.id
    if (f.completed) {
      const imageSrc = signSessionFieldImageSrc(f.imageUrl)
      const displayText = f.submittedValueText || f.frozenValue || ''
      return (
        <div
          key={f.id}
          className="absolute overflow-hidden border border-emerald-500/50 bg-white/80 px-0.5 text-[10px] text-slate-800"
          style={box}
          title={`${f.label || f.fieldType}${f.completedByRole ? ` (${f.completedByRole})` : ''} — signed`}
        >
          {imageSrc ? (
            <img src={imageSrc} alt={f.label || f.fieldType} className="h-full w-full object-contain object-left" draggable={false} />
          ) : (
            <span className="block truncate px-0.5 leading-tight">{displayText || f.label || f.fieldType}</span>
          )}
        </div>
      )
    }
    if (!mine) {
      return (
        <div
          key={f.id}
          className="absolute flex items-center border border-dashed border-slate-300 bg-slate-50/60 px-1 text-[10px] text-slate-400"
          style={box}
          title={`${f.label || f.fieldType} — completed by another signer`}
        >
          <span className="truncate">{f.label || f.fieldType}</span>
        </div>
      )
    }
    if (isAutoDate(f.fieldType)) {
      return (
        <div
          key={f.id}
          id={`sign-field-${f.id}`}
          className="absolute flex items-center gap-1 border border-dashed border-emerald-400 bg-emerald-50/70 px-1 text-[10px] text-emerald-800"
          style={box}
          title="Filled in automatically with the date you sign"
        >
          <CalendarCheck className="h-3 w-3 shrink-0" />
          <span className="truncate">{todayLabel()}</span>
        </div>
      )
    }
    if (f.frozenValue || f.readOnly) {
      return (
        <div
          key={f.id}
          id={`sign-field-${f.id}`}
          className="absolute overflow-hidden border border-slate-300 bg-white/70 px-1 text-[10px] text-slate-700"
          style={box}
          title={f.label || f.fieldType}
        >
          <span className="block truncate">{f.frozenValue || f.label || f.fieldType}</span>
        </div>
      )
    }
    const complete = isFieldDone(f)
    const active = activeFieldId === f.id
    const isNext = nextField?.id === f.id
    let content: React.ReactNode
    if (f.fieldType === 'signature' && signatureDataUrl) {
      content = <img src={signatureDataUrl} alt="Your signature" className="h-full w-full object-contain object-left" draggable={false} />
    } else if (f.fieldType === 'initials' && initialsDataUrl) {
      content = <img src={initialsDataUrl} alt="Your initials" className="h-full w-full object-contain object-left" draggable={false} />
    } else if (f.fieldType === 'checkbox') {
      content = complete ? <Check className="h-full max-h-4 w-full max-w-4 text-slate-900" /> : null
    } else if (complete) {
      content = <span className="block truncate text-[11px] text-slate-900">{fieldText[f.id]}</span>
    } else {
      content = (
        <span className="flex items-center gap-1 truncate font-semibold">
          {f.fieldType === 'signature' || f.fieldType === 'initials' ? <PenLine className="h-3 w-3 shrink-0" /> : null}
          {fieldPrompt(f)}
          {f.required ? '' : ' (optional)'}
        </span>
      )
    }
    return (
      <button
        key={f.id}
        id={`sign-field-${f.id}`}
        type="button"
        onClick={() => {
          if (f.fieldType === 'checkbox') toggleCheckbox(f)
          else {
            setActiveFieldId(f.id)
            openEditor(f)
          }
        }}
        className={`absolute flex items-center overflow-visible px-1 text-left text-[10px] transition focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
          complete
            ? 'border border-emerald-500/70 bg-emerald-50/60 text-emerald-900 hover:bg-emerald-50'
            : f.required
              ? 'border-2 border-amber-400 bg-amber-50/85 text-amber-900 hover:bg-amber-100'
              : 'border border-dashed border-sky-400 bg-sky-50/70 text-sky-900 hover:bg-sky-100'
        } ${active ? 'ring-2 ring-indigo-500 ring-offset-1' : ''}`}
        style={box}
        aria-label={`${fieldPrompt(f)}${f.required ? ' (required)' : ''}`}
      >
        {isNext && !complete ? (
          <span className="pointer-events-none absolute -top-5 left-0 whitespace-nowrap rounded bg-amber-500 px-1.5 py-0.5 text-[10px] font-semibold text-white shadow">
            {f.fieldType === 'initials' ? 'Initial here' : f.fieldType === 'signature' ? 'Sign here' : 'Fill here'}
          </span>
        ) : null}
        <span className="block h-full w-full overflow-hidden">{content}</span>
      </button>
    )
  }

  const pageCount = pages.length

  return (
    <div className="mx-auto max-w-6xl px-4 pb-28 pt-8 lg:pb-8">
      {header}

      {error && (
        <div className="mb-4 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700 ring-1 ring-rose-200">{error}</div>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <section
          className={
            fullscreen
              ? 'fixed inset-0 z-50 flex flex-col bg-slate-100'
              : 'min-w-0 rounded-xl border border-slate-200 bg-slate-100'
          }
        >
          <div
            className={`flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 py-2 ${
              fullscreen ? '' : 'sticky top-0 z-20 rounded-t-xl'
            }`}
          >
            <div className="flex items-center gap-1 text-sm text-slate-700">
              <button
                type="button"
                className="rounded p-1.5 hover:bg-slate-100 disabled:opacity-40"
                onClick={() => goToPage(currentPage - 1)}
                disabled={currentPage <= 0}
                aria-label="Previous page"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              {pageCount > 0 ? (
                <label className="flex items-center gap-1">
                  <span className="sr-only">Go to page</span>
                  <select
                    className="rounded border border-slate-200 bg-white px-1.5 py-1 text-sm"
                    value={currentPage}
                    onChange={(e) => goToPage(Number(e.target.value))}
                  >
                    {pages.map((_, i) => (
                      <option key={i} value={i}>
                        Page {i + 1}
                      </option>
                    ))}
                  </select>
                  <span className="text-slate-500">of {pageCount}</span>
                </label>
              ) : (
                <span className="text-slate-500">No preview</span>
              )}
              <button
                type="button"
                className="rounded p-1.5 hover:bg-slate-100 disabled:opacity-40"
                onClick={() => goToPage(currentPage + 1)}
                disabled={currentPage >= pageCount - 1}
                aria-label="Next page"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
            <div className="flex items-center gap-1 text-sm text-slate-700">
              <button
                type="button"
                className="rounded p-1.5 hover:bg-slate-100 disabled:opacity-40"
                onClick={() => changeZoom(-1)}
                disabled={zoom <= ZOOM_LEVELS[0]}
                aria-label="Zoom out"
              >
                <ZoomOut className="h-4 w-4" />
              </button>
              <span className="w-12 text-center tabular-nums">{Math.round(zoom * 100)}%</span>
              <button
                type="button"
                className="rounded p-1.5 hover:bg-slate-100 disabled:opacity-40"
                onClick={() => changeZoom(1)}
                disabled={zoom >= ZOOM_LEVELS[ZOOM_LEVELS.length - 1]}
                aria-label="Zoom in"
              >
                <ZoomIn className="h-4 w-4" />
              </button>
              <button
                type="button"
                className="rounded px-2 py-1 text-xs font-medium hover:bg-slate-100"
                onClick={() => setZoom(1)}
              >
                Fit width
              </button>
              <button
                type="button"
                className="rounded p-1.5 hover:bg-slate-100"
                onClick={() => setFullscreen((v) => !v)}
                aria-label={fullscreen ? 'Exit full screen' : 'Full screen'}
                title={fullscreen ? 'Exit full screen (Esc)' : 'Full screen'}
              >
                {fullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
              </button>
              {fullscreen ? (
                <button
                  type="button"
                  onClick={primaryAction}
                  className="ml-2 inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white"
                >
                  {primaryLabel} <ArrowRight className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </div>
          </div>

          <div ref={scrollRef} className={fullscreen ? 'flex-1 overflow-auto p-4' : 'overflow-x-auto p-3 sm:p-4'}>
            <div className="mx-auto space-y-4" style={{ width: `${zoom * 100}%`, maxWidth: fullscreen ? undefined : zoom <= 1 ? PAGE_BASE_WIDTH * 1.25 : undefined }}>
              {pages.map((page, idx) => (
                <div
                  key={idx}
                  ref={(el) => {
                    pageRefs.current[idx] = el
                  }}
                  data-page={idx}
                  className="relative scroll-mt-16 rounded-md bg-white shadow-sm ring-1 ring-slate-200"
                >
                  <img src={page.url} alt={`Page ${idx + 1}`} className="block w-full rounded-md" draggable={false} />
                  {session?.fields.filter((f) => f.page === idx).map(renderFieldOverlay)}
                  {flash && flash.page === idx ? (
                    <div
                      key={flash.key}
                      id="sign-clause-flash"
                      className="pointer-events-none absolute inset-x-2 animate-pulse rounded bg-yellow-300/40 ring-2 ring-yellow-400"
                      style={{ top: `calc(${Math.max(0, flash.y * 100)}% - 14px)`, height: '22px' }}
                    />
                  ) : null}
                </div>
              ))}
              {pages.length === 0 && (
                <p className="rounded-lg border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500">
                  Document preview unavailable. You can still complete your fields from the panel.
                </p>
              )}
            </div>
          </div>
        </section>

        <aside className="space-y-4 lg:sticky lg:top-4 lg:self-start">
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex items-baseline justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-900">Your progress</h2>
              {activeIndex >= 0 ? (
                <span className="text-xs text-slate-500">
                  Step {activeIndex + 1} of {requiredFields.length}
                </span>
              ) : null}
            </div>
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-100">
              <div className="h-full rounded-full bg-indigo-600 transition-all" style={{ width: `${progressPct}%` }} />
            </div>
            <p className="mt-2 text-sm text-slate-600">
              {remaining > 0
                ? `${remaining} required field${remaining === 1 ? '' : 's'} remaining`
                : 'All required fields are complete.'}
            </p>
            <button
              type="button"
              disabled={busy || declineOpen}
              onClick={primaryAction}
              className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
            >
              {primaryLabel} <ArrowRight className="h-4 w-4" />
            </button>

            {editableFields.length > 0 || autoDateFields.length > 0 ? (
              <ul className="mt-4 space-y-1 border-t border-slate-100 pt-3">
                {editableFields.map((f) => {
                  const complete = isFieldDone(f)
                  return (
                    <li key={f.id}>
                      <button
                        type="button"
                        onClick={() => goToField(f)}
                        className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-slate-50 ${
                          activeFieldId === f.id ? 'bg-indigo-50' : ''
                        }`}
                      >
                        {complete ? (
                          <Check className="h-4 w-4 shrink-0 text-emerald-600" />
                        ) : (
                          <Circle className={`h-4 w-4 shrink-0 ${f.required ? 'text-amber-500' : 'text-slate-300'}`} />
                        )}
                        <span className="min-w-0 flex-1 truncate text-slate-700">
                          {f.label || fieldPrompt(f)}
                          {f.required ? '' : ' (optional)'}
                        </span>
                        {pageCount > 1 ? <span className="text-xs text-slate-400">p. {f.page + 1}</span> : null}
                      </button>
                    </li>
                  )
                })}
                {autoDateFields.map((f) => (
                  <li key={f.id} className="flex items-center gap-2 px-2 py-1.5 text-sm text-slate-500">
                    <CalendarCheck className="h-4 w-4 shrink-0 text-emerald-600" />
                    <span className="min-w-0 flex-1 truncate">{f.label || 'Date signed'} — added when you sign</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>

          {keyTerms.length > 0 || sections.length > 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              {keyTerms.length > 0 ? (
                <>
                  <h2 className="text-sm font-semibold text-slate-900">Key terms</h2>
                  <p className="mt-0.5 text-xs text-slate-500">A summary only — the agreement itself controls.</p>
                  <dl className="mt-3 space-y-3">
                    {keyTerms.map((term) => {
                      const hit = findInDocument(term.findText)
                      return (
                        <div key={term.key}>
                          <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">{term.label}</dt>
                          <dd className="mt-0.5 text-sm text-slate-800">{term.value}</dd>
                          {hit ? (
                            <button
                              type="button"
                              className="mt-0.5 text-xs font-medium text-indigo-600 hover:underline"
                              onClick={() => jumpToClause(hit)}
                            >
                              View in agreement (page {hit.page + 1})
                            </button>
                          ) : null}
                        </div>
                      )
                    })}
                  </dl>
                </>
              ) : null}
              {sections.length > 0 ? (
                <details className={keyTerms.length > 0 ? 'mt-4 border-t border-slate-100 pt-3' : ''} open={keyTerms.length === 0}>
                  <summary className="cursor-pointer text-sm font-semibold text-slate-900">Sections in this agreement</summary>
                  <ul className="mt-2 space-y-0.5">
                    {sections.map((s) => (
                      <li key={s.label}>
                        <button
                          type="button"
                          className="w-full truncate rounded px-1.5 py-1 text-left text-sm text-slate-700 hover:bg-slate-50"
                          onClick={() => jumpToClause({ page: s.page, y: s.y })}
                        >
                          {s.label}
                        </button>
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
            </div>
          ) : null}

          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            {!declineOpen ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setDeclineOpen(true)
                  setError(null)
                }}
                className="text-sm font-medium text-slate-600 hover:text-slate-900"
              >
                Decline to sign
              </button>
            ) : (
              <div className="text-left">
                <p className="text-sm font-semibold text-slate-800">Decline this document?</p>
                <p className="mt-1 text-xs text-slate-500">Your attorney will be notified. You can optionally share a reason.</p>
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
            )}
          </div>
        </aside>
      </div>

      {!fullscreen ? (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white/95 px-4 py-3 shadow-[0_-4px_12px_rgba(15,23,42,0.06)] backdrop-blur lg:hidden">
          <div className="mx-auto flex max-w-3xl items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium text-slate-700">
                {remaining > 0 ? `${remaining} required field${remaining === 1 ? '' : 's'} left` : 'Ready to sign'}
              </p>
              <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-100">
                <div className="h-full rounded-full bg-indigo-600" style={{ width: `${progressPct}%` }} />
              </div>
            </div>
            <button
              type="button"
              disabled={busy || declineOpen}
              onClick={primaryAction}
              className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
            >
              {primaryLabel} <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      ) : null}

      {editorField ? (
        <Modal
          title={
            editorField.fieldType === 'signature'
              ? 'Add your signature'
              : editorField.fieldType === 'initials'
                ? 'Add your initials'
                : editorField.label || 'Fill in field'
          }
          subtitle={
            activeIndex >= 0 ? `Step ${activeIndex + 1} of ${requiredFields.length}` : editorField.required ? 'Required' : 'Optional'
          }
          onClose={() => setEditorFieldId(null)}
        >
          {editorField.fieldType === 'signature' ? (
            <div>
              <ModeToggle
                mode={sigMode}
                onChange={(m) => {
                  setSigMode(m)
                  if (m === 'type' && !typedName.trim()) setTypedName(session?.recipient.name || '')
                }}
              />
              {sigMode === 'draw' ? (
                <>
                  <canvas
                    ref={canvasRef}
                    width={640}
                    height={160}
                    className="mt-3 w-full touch-none rounded-lg border border-slate-300 bg-white"
                    onPointerDown={onPad}
                    onPointerMove={onPad}
                    onPointerUp={onPad}
                    onPointerCancel={onPad}
                  />
                  <button type="button" className="mt-2 text-sm text-slate-600 underline" onClick={() => clearPad('signature')}>
                    Clear
                  </button>
                </>
              ) : (
                <div className="mt-3 space-y-2">
                  <input
                    type="text"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                    placeholder="Type your full legal name"
                    value={typedName}
                    onChange={(e) => setTypedName(e.target.value)}
                    autoComplete="name"
                    autoFocus
                  />
                  <div
                    className="flex h-24 items-center rounded-lg border border-slate-300 bg-white px-4 text-3xl italic text-slate-900"
                    style={{ fontFamily: SIGNATURE_FONT }}
                    aria-hidden
                  >
                    {typedName.trim() || 'Your signature'}
                  </div>
                </div>
              )}
              <p className="mt-2 text-xs text-slate-500">This signature is applied to every signature line assigned to you.</p>
            </div>
          ) : editorField.fieldType === 'initials' ? (
            <div>
              <ModeToggle
                mode={initialsMode}
                onChange={(m) => {
                  setInitialsMode(m)
                  if (m === 'type' && !typedInitials.trim()) setTypedInitials(initialsFromName(session?.recipient.name || ''))
                }}
              />
              {initialsMode === 'draw' ? (
                <>
                  <canvas
                    ref={initialsCanvasRef}
                    width={320}
                    height={120}
                    className="mt-3 w-56 touch-none rounded-lg border border-slate-300 bg-white"
                    onPointerDown={onInitialsPad}
                    onPointerMove={onInitialsPad}
                    onPointerUp={onInitialsPad}
                    onPointerCancel={onInitialsPad}
                  />
                  <button type="button" className="mt-2 block text-sm text-slate-600 underline" onClick={() => clearPad('initials')}>
                    Clear
                  </button>
                </>
              ) : (
                <div className="mt-3 space-y-2">
                  <input
                    type="text"
                    className="w-full max-w-xs rounded-lg border border-slate-200 px-3 py-2 text-sm uppercase"
                    placeholder="Initials"
                    value={typedInitials}
                    maxLength={8}
                    onChange={(e) => setTypedInitials(e.target.value)}
                    autoComplete="off"
                    autoFocus
                  />
                  <div
                    className="flex h-16 w-56 items-center rounded-lg border border-slate-300 bg-white px-4 text-2xl italic text-slate-900"
                    style={{ fontFamily: SIGNATURE_FONT }}
                    aria-hidden
                  >
                    {typedInitials.trim() || 'ABC'}
                  </div>
                </div>
              )}
              <p className="mt-2 text-xs text-slate-500">Your initials are applied to every initials box assigned to you.</p>
            </div>
          ) : editorField.fieldType === 'checkbox' ? (
            <label className="flex items-start gap-2 text-sm text-slate-800">
              <input
                type="checkbox"
                className="mt-1"
                checked={draftValue === 'true'}
                onChange={(e) => setDraftValue(e.target.checked ? 'true' : '')}
                autoFocus
              />
              <span>{editorField.label || 'Check to confirm'}</span>
            </label>
          ) : editorField.fieldType === 'radio' && fieldOptions(editorField.configJson).length > 0 ? (
            <div className="space-y-1.5 text-sm">
              {fieldOptions(editorField.configJson).map((opt) => (
                <label key={opt} className="flex items-center gap-2">
                  <input
                    type="radio"
                    name={`field-${editorField.id}`}
                    checked={draftValue === opt}
                    onChange={() => setDraftValue(opt)}
                  />
                  <span>{opt}</span>
                </label>
              ))}
            </div>
          ) : editorField.fieldType === 'dropdown' && fieldOptions(editorField.configJson).length > 0 ? (
            <select
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
              value={draftValue}
              onChange={(e) => setDraftValue(e.target.value)}
              autoFocus
            >
              <option value="">Choose…</option>
              {fieldOptions(editorField.configJson).map((opt) => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </select>
          ) : (
            <input
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
              value={draftValue}
              onChange={(e) => setDraftValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') saveEditor(true)
              }}
              placeholder={editorField.label || ''}
              autoFocus
            />
          )}
          {editorError ? <p className="mt-3 text-sm text-rose-700">{editorError}</p> : null}
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <button
              type="button"
              className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700"
              onClick={() => setEditorFieldId(null)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-800"
              onClick={() => saveEditor(false)}
            >
              Apply
            </button>
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white"
              onClick={() => saveEditor(true)}
            >
              Apply &amp; continue <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        </Modal>
      ) : null}

      {reviewOpen ? (
        <Modal title="Review and sign" subtitle={session?.title || undefined} onClose={() => (busy ? undefined : setReviewOpen(false))}>
          <div className="space-y-4 text-sm">
            {firm ? (
              <p className="text-slate-600">
                You are signing with <span className="font-medium text-slate-900">{firm.name}</span>
                {firm.attorneyName ? ` (attorney ${firm.attorneyName})` : ''}.
              </p>
            ) : null}
            {signatureDataUrl || initialsDataUrl ? (
              <div className="flex flex-wrap gap-4">
                {signatureDataUrl ? (
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Signature</p>
                    <img src={signatureDataUrl} alt="Your signature" className="mt-1 h-14 rounded border border-slate-200 bg-white" />
                  </div>
                ) : null}
                {initialsDataUrl ? (
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Initials</p>
                    <img src={initialsDataUrl} alt="Your initials" className="mt-1 h-14 rounded border border-slate-200 bg-white" />
                  </div>
                ) : null}
              </div>
            ) : null}
            {editableFields.some((f) => f.fieldType !== 'signature' && f.fieldType !== 'initials' && fieldText[f.id]) ? (
              <dl className="space-y-1">
                {editableFields
                  .filter((f) => f.fieldType !== 'signature' && f.fieldType !== 'initials' && fieldText[f.id])
                  .map((f) => (
                    <div key={f.id} className="flex gap-2">
                      <dt className="text-slate-500">{f.label || f.fieldType}:</dt>
                      <dd className="font-medium text-slate-800">{f.fieldType === 'checkbox' ? 'Checked' : fieldText[f.id]}</dd>
                    </div>
                  ))}
              </dl>
            ) : null}
            {keyTerms.length > 0 ? (
              <div className="rounded-lg bg-slate-50 p-3">
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Key terms</p>
                <ul className="mt-1 space-y-1">
                  {keyTerms.map((t) => (
                    <li key={t.key} className="text-slate-700">
                      <span className="font-medium">{t.label}:</span> {t.value}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <p className="text-slate-600">
              Today’s date ({todayLabel()}) and the exact time you sign are recorded automatically
              {autoDateFields.length ? ' and filled into the date lines' : ''}. By selecting “Sign agreement” you adopt the
              signature above as your legally binding electronic signature.
            </p>
          </div>
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <button
              type="button"
              disabled={busy}
              className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 disabled:opacity-50"
              onClick={() => setReviewOpen(false)}
            >
              Go back
            </button>
            <button
              type="button"
              disabled={busy || remaining > 0}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
              onClick={() => void submit()}
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <PenLine className="h-4 w-4" />}
              {busy ? 'Signing…' : 'Sign agreement'}
            </button>
          </div>
        </Modal>
      ) : null}
    </div>
  )
}

function FirmBadge({ firm, centered }: { firm: SignSessionFirm; centered?: boolean }) {
  const [logoFailed, setLogoFailed] = useState(false)
  const logo = firm.logoUrl && /^(https?:\/\/|\/)/i.test(firm.logoUrl) && !logoFailed ? firm.logoUrl : null
  const initials = firm.name
    .split(/\s+/)
    .filter((w) => /^[A-Za-z]/.test(w))
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('')
  return (
    <div className={`flex items-center gap-3 ${centered ? 'justify-center' : ''}`}>
      {logo ? (
        <img
          src={logo}
          alt={`${firm.name} logo`}
          className="h-12 w-12 rounded-lg border border-slate-200 bg-white object-contain p-1"
          onError={() => setLogoFailed(true)}
        />
      ) : (
        <div className="flex h-12 w-12 items-center justify-center rounded-lg bg-slate-900 text-base font-semibold text-white">
          {initials || 'LF'}
        </div>
      )}
      <div className={centered ? 'text-left' : ''}>
        <p className="text-base font-semibold text-slate-900">{firm.name}</p>
        {firm.attorneyName ? <p className="text-sm text-slate-600">Attorney: {firm.attorneyName}</p> : null}
        <p className="text-[11px] uppercase tracking-wide text-slate-400">Secured by ClearCaseIQ Sign</p>
      </div>
    </div>
  )
}

function ModeToggle({ mode, onChange }: { mode: 'draw' | 'type'; onChange: (m: 'draw' | 'type') => void }) {
  return (
    <div className="inline-flex rounded-lg bg-slate-100 p-0.5 text-xs font-semibold">
      {(['draw', 'type'] as const).map((m) => (
        <button
          key={m}
          type="button"
          className={`rounded-md px-3 py-1 ${mode === m ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'}`}
          onClick={() => onChange(m)}
        >
          {m === 'draw' ? 'Draw' : 'Type'}
        </button>
      ))}
    </div>
  )
}

function Modal({
  title,
  subtitle,
  onClose,
  children,
}: {
  title: string
  subtitle?: string
  onClose: () => void
  children: React.ReactNode
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-slate-900/40 p-0 sm:items-center sm:p-4" role="dialog" aria-modal="true">
      <div className="max-h-[90vh] w-full overflow-y-auto rounded-t-2xl bg-white p-5 shadow-xl sm:max-w-lg sm:rounded-2xl">
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">{title}</h2>
            {subtitle ? <p className="text-xs text-slate-500">{subtitle}</p> : null}
          </div>
          <button type="button" onClick={onClose} className="rounded p-1 text-slate-500 hover:bg-slate-100" aria-label="Close">
            <X className="h-5 w-5" />
          </button>
        </div>
        {children}
      </div>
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
