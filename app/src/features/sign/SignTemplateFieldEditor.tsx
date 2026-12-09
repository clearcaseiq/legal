/**
 * ClearCaseIQ Sign PDF field editor (Milestone A5).
 * Positions are page fractions so layout is zoom/resolution independent.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import {
  CalendarCheck,
  CheckSquare,
  Copy,
  Hash,
  List,
  Loader2,
  Mail,
  MapPin,
  Minus,
  PenLine,
  Phone,
  Plus,
  Signature,
  Type,
  User,
  Building2,
  Percent,
  CircleDot,
} from 'lucide-react'
import {
  getSignTemplateFields,
  getSignTemplatePdfObjectUrl,
  pickValidatedPdfDocument,
  saveSignTemplateFields,
  type SignRecipientRole,
  type SignTemplate,
  type SignTemplateField,
  type SignTemplateFieldType,
} from '../../lib/api-sign'

const PAGE_BASE_WIDTH = 760

const FIELD_TOOLS: Array<{ type: SignTemplateFieldType; label: string; icon: typeof Signature }> = [
  { type: 'signature', label: 'Signature', icon: Signature },
  { type: 'initials', label: 'Initials', icon: PenLine },
  { type: 'date_signed', label: 'Date signed', icon: CalendarCheck },
  { type: 'date', label: 'Date', icon: CalendarCheck },
  { type: 'full_name', label: 'Full name', icon: User },
  { type: 'first_name', label: 'First name', icon: User },
  { type: 'last_name', label: 'Last name', icon: User },
  { type: 'email', label: 'Email', icon: Mail },
  { type: 'phone', label: 'Phone', icon: Phone },
  { type: 'address', label: 'Address', icon: MapPin },
  { type: 'text', label: 'Text', icon: Type },
  { type: 'number', label: 'Number', icon: Hash },
  { type: 'checkbox', label: 'Checkbox', icon: CheckSquare },
  { type: 'radio', label: 'Radio', icon: CircleDot },
  { type: 'dropdown', label: 'Dropdown', icon: List },
  { type: 'case_number', label: 'Case number', icon: Hash },
  { type: 'attorney_name', label: 'Attorney name', icon: User },
  { type: 'firm_name', label: 'Firm name', icon: Building2 },
  { type: 'fee_percentage', label: 'Fee %', icon: Percent },
]

const DEFAULT_SIZE: Record<SignTemplateFieldType, { width: number; height: number }> = {
  signature: { width: 0.3, height: 0.045 },
  initials: { width: 0.09, height: 0.04 },
  date_signed: { width: 0.18, height: 0.025 },
  date: { width: 0.18, height: 0.025 },
  full_name: { width: 0.28, height: 0.025 },
  first_name: { width: 0.18, height: 0.025 },
  last_name: { width: 0.18, height: 0.025 },
  email: { width: 0.28, height: 0.025 },
  phone: { width: 0.2, height: 0.025 },
  address: { width: 0.35, height: 0.04 },
  text: { width: 0.25, height: 0.025 },
  number: { width: 0.14, height: 0.025 },
  checkbox: { width: 0.028, height: 0.021 },
  radio: { width: 0.028, height: 0.021 },
  dropdown: { width: 0.25, height: 0.028 },
  case_number: { width: 0.2, height: 0.025 },
  attorney_name: { width: 0.28, height: 0.025 },
  firm_name: { width: 0.3, height: 0.025 },
  fee_percentage: { width: 0.12, height: 0.025 },
}

/** Send pipeline only supports plaintiff + attorney countersign today. */
const ROLE_OPTIONS: Array<{ role: SignRecipientRole; label: string }> = [
  { role: 'plaintiff', label: 'Plaintiff' },
  { role: 'attorney', label: 'Attorney' },
]

const ROLE_STYLE: Record<string, { box: string; chip: string }> = {
  plaintiff: { box: 'border-indigo-500 bg-indigo-500/15 text-indigo-800', chip: 'bg-indigo-100 text-indigo-700' },
  attorney: { box: 'border-amber-500 bg-amber-400/20 text-amber-900', chip: 'bg-amber-100 text-amber-800' },
  additional_client: { box: 'border-sky-500 bg-sky-500/15 text-sky-900', chip: 'bg-sky-100 text-sky-700' },
  representative: { box: 'border-violet-500 bg-violet-500/15 text-violet-900', chip: 'bg-violet-100 text-violet-700' },
  guardian: { box: 'border-fuchsia-500 bg-fuchsia-500/15 text-fuchsia-900', chip: 'bg-fuchsia-100 text-fuchsia-700' },
  additional_attorney: { box: 'border-orange-500 bg-orange-400/20 text-orange-900', chip: 'bg-orange-100 text-orange-800' },
}

type PageImage = { url: string; aspect: number }
type Drag = {
  id: string
  mode: 'move' | 'resize'
  startX: number
  startY: number
  origin: SignTemplateField
  pageRect: DOMRect
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))
function newId(): string {
  return `f_${Math.random().toString(36).slice(2, 10)}`
}

export function countersignedDoc(documentType: string | null | undefined): boolean {
  return documentType === 'retainer' || documentType === 'fee_agreement'
}

const SUPPORTED_SEND_ROLES = new Set(['plaintiff', 'attorney'])

export function signLayoutProblems(fields: SignTemplateField[], documentType: string | null | undefined): string[] {
  if (fields.length === 0) return []
  const problems: string[] = []
  if (fields.some((f) => !SUPPORTED_SEND_ROLES.has(f.recipientRole))) {
    problems.push(
      'Only plaintiff and attorney fields are supported. Reassign additional client, representative, guardian, or additional attorney fields.',
    )
  }
  if (!fields.some((f) => f.recipientRole === 'plaintiff' && f.fieldType === 'signature')) {
    problems.push('Place at least one plaintiff signature field.')
  }
  if (countersignedDoc(documentType)) {
    if (!fields.some((f) => f.recipientRole === 'attorney' && f.fieldType === 'signature')) {
      problems.push('Retainers and fee agreements need an attorney signature field.')
    }
  } else if (fields.some((f) => f.recipientRole === 'attorney' || f.recipientRole === 'additional_attorney')) {
    problems.push('Only retainers and fee agreements are countersigned. Reassign attorney fields.')
  }
  const isAuth =
    documentType === 'hipaa_authorization' || documentType === 'police_report_authorization'
  if (isAuth) {
    const hasDate = fields.some(
      (f) =>
        f.recipientRole === 'plaintiff' &&
        (f.fieldType === 'date_signed' || f.fieldType === 'date' || /date|expir/i.test(f.label || '')),
    )
    if (!hasDate) {
      problems.push('HIPAA / police authorizations should include a plaintiff date (or date signed) field.')
    }
  }
  return problems
}

export function SignTemplateFieldEditor({
  template,
  onClose,
  onSaved,
}: {
  template: SignTemplate
  onClose: () => void
  onSaved: (templateId: string) => void
}) {
  const pdfDoc = pickValidatedPdfDocument(template)
  const [pages, setPages] = useState<PageImage[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [fields, setFields] = useState<SignTemplateField[]>([])
  const [versionId, setVersionId] = useState<string | null>(template.latestVersion?.id || null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [tool, setTool] = useState<SignTemplateFieldType>('signature')
  const [role, setRole] = useState<SignRecipientRole>('plaintiff')
  const [zoom, setZoom] = useState(1)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const dragRef = useRef<Drag | null>(null)
  const attorneyAllowed = countersignedDoc(template.documentType)
  const pageWidth = Math.round(PAGE_BASE_WIDTH * zoom)

  useEffect(() => {
    if (!attorneyAllowed && (role === 'attorney' || role === 'additional_attorney')) setRole('plaintiff')
  }, [attorneyAllowed, role])

  useEffect(() => {
    let cancelled = false
    let objectUrl: string | null = null
    ;(async () => {
      try {
        if (!pdfDoc) {
          setLoadError('Upload a validated PDF before placing fields.')
          return
        }
        const loaded = await getSignTemplateFields(template.id, template.latestVersion?.id || undefined)
        if (!cancelled) {
          setFields(loaded.fields)
          setVersionId(loaded.versionId)
        }
        const pdfjs = await import('pdfjs-dist')
        pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs'
        objectUrl = await getSignTemplatePdfObjectUrl(template.id, pdfDoc.id)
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
          if (cancelled) return
        }
        if (!cancelled) setPages(rendered)
        await doc.destroy()
      } catch {
        if (!cancelled) setLoadError('This PDF could not be opened. Re-upload a standard PDF and try again.')
      } finally {
        if (objectUrl) URL.revokeObjectURL(objectUrl)
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [template.id, pdfDoc?.id, template.latestVersion?.id])

  const selected = fields.find((f) => f.id === selectedId) || null
  const update = useCallback((id: string, patch: Partial<SignTemplateField>) => {
    setFields((prev) => prev.map((f) => (f.id === id ? { ...f, ...patch } : f)))
  }, [])
  const remove = useCallback((id: string) => {
    setFields((prev) => prev.filter((f) => f.id !== id))
    setSelectedId((cur) => (cur === id ? null : cur))
  }, [])
  const duplicate = useCallback((id: string) => {
    setFields((prev) => {
      const src = prev.find((f) => f.id === id)
      if (!src) return prev
      const copy: SignTemplateField = {
        ...src,
        id: newId(),
        x: clamp(src.x + 0.02, 0, 1 - src.width),
        y: clamp(src.y + 0.02, 0, 1 - src.height),
      }
      setSelectedId(copy.id)
      return [...prev, copy]
    })
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId) {
        e.preventDefault()
        remove(selectedId)
        return
      }
      if (e.key === 'Escape') {
        setSelectedId(null)
        return
      }
      if (!selectedId || !selected) return
      const step = e.shiftKey ? 0.02 : 0.005
      if (e.key === 'ArrowLeft') {
        e.preventDefault()
        update(selectedId, { x: clamp(selected.x - step, 0, 1 - selected.width) })
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        update(selectedId, { x: clamp(selected.x + step, 0, 1 - selected.width) })
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        update(selectedId, { y: clamp(selected.y - step, 0, 1 - selected.height) })
      } else if (e.key === 'ArrowDown') {
        e.preventDefault()
        update(selectedId, { y: clamp(selected.y + step, 0, 1 - selected.height) })
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'd') {
        e.preventDefault()
        duplicate(selectedId)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [duplicate, remove, selected, selectedId, update])

  const placeAt = (pageIndex: number, e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return
    const rect = e.currentTarget.getBoundingClientRect()
    const size = DEFAULT_SIZE[tool]
    const width = size.width
    const height = tool === 'checkbox' || tool === 'radio' ? (size.width * rect.width) / rect.height : size.height
    const field: SignTemplateField = {
      id: newId(),
      fieldKey: newId(),
      fieldType: tool,
      page: pageIndex,
      x: clamp((e.clientX - rect.left) / rect.width - width / 2, 0, 1 - width),
      y: clamp((e.clientY - rect.top) / rect.height - height / 2, 0, 1 - height),
      width,
      height,
      recipientRole: role,
      required: tool !== 'checkbox',
      readOnly: ['case_number', 'attorney_name', 'firm_name', 'date_signed'].includes(tool),
      label: FIELD_TOOLS.find((t) => t.type === tool)?.label || tool,
      ...(tool === 'dropdown' || tool === 'radio'
        ? { configJson: JSON.stringify({ options: ['Option A', 'Option B'] }) }
        : {}),
    }
    setFields((prev) => [...prev, field])
    setSelectedId(field.id)
  }

  const startDrag = (field: SignTemplateField, mode: Drag['mode'], e: ReactPointerEvent<HTMLElement>) => {
    e.stopPropagation()
    e.preventDefault()
    const pageEl = (e.currentTarget as HTMLElement).closest('[data-page]') as HTMLElement | null
    if (!pageEl) return
    setSelectedId(field.id)
    dragRef.current = {
      id: field.id,
      mode,
      startX: e.clientX,
      startY: e.clientY,
      origin: field,
      pageRect: pageEl.getBoundingClientRect(),
    }
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }

  const onDragMove = (e: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current
    if (!drag) return
    const dx = (e.clientX - drag.startX) / drag.pageRect.width
    const dy = (e.clientY - drag.startY) / drag.pageRect.height
    const o = drag.origin
    if (drag.mode === 'move') {
      update(drag.id, { x: clamp(o.x + dx, 0, 1 - o.width), y: clamp(o.y + dy, 0, 1 - o.height) })
    } else {
      update(drag.id, {
        width: clamp(o.width + dx, 0.015, 1 - o.x),
        height: clamp(o.height + dy, 0.012, 1 - o.y),
      })
    }
  }

  const endDrag = () => {
    dragRef.current = null
  }

  const problems = useMemo(() => signLayoutProblems(fields, template.documentType), [fields, template.documentType])

  const save = async () => {
    if (problems.length) return
    setSaving(true)
    setSaveError(null)
    try {
      await saveSignTemplateFields(template.id, fields, versionId)
      onSaved(template.id)
    } catch (e: any) {
      setSaveError(e?.response?.data?.error || 'Could not save the fields.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-slate-900/60" role="dialog" aria-modal="true" aria-label="Place ClearCaseIQ Sign fields">
      <div className="flex items-center justify-between gap-3 border-b border-slate-200 bg-white px-5 py-3">
        <div className="min-w-0">
          <h2 className="truncate text-base font-semibold text-slate-900">ClearCaseIQ Sign fields · {template.name}</h2>
          <p className="text-xs text-slate-500">
            Click to place, drag to move, corner to resize. Arrow keys nudge; Delete removes; Ctrl/Cmd+D duplicates.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="mr-2 flex items-center gap-1 rounded-lg border border-slate-200 p-1">
            <button type="button" aria-label="Zoom out" className="rounded p-1.5 hover:bg-slate-50" onClick={() => setZoom((z) => clamp(z - 0.1, 0.7, 1.4))}>
              <Minus className="h-4 w-4" />
            </button>
            <span className="w-12 text-center text-xs tabular-nums text-slate-600">{Math.round(zoom * 100)}%</span>
            <button type="button" aria-label="Zoom in" className="rounded p-1.5 hover:bg-slate-50" onClick={() => setZoom((z) => clamp(z + 0.1, 0.7, 1.4))}>
              <Plus className="h-4 w-4" />
            </button>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
            Cancel
          </button>
          <button
            type="button"
            onClick={save}
            disabled={saving || loading || problems.length > 0}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            Save fields
          </button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1">
        <aside className="w-80 shrink-0 space-y-4 overflow-y-auto border-r border-slate-200 bg-white p-4">
          <section>
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Signer</h3>
            <div className="grid grid-cols-2 gap-2">
              {ROLE_OPTIONS.map((opt) => (
                <button
                  key={opt.role}
                  type="button"
                  disabled={(opt.role === 'attorney' || opt.role === 'additional_attorney') && !attorneyAllowed}
                  onClick={() => setRole(opt.role)}
                  className={`rounded-lg border px-2 py-1.5 text-left text-xs font-medium disabled:cursor-not-allowed disabled:opacity-40 ${
                    role === opt.role ? 'border-indigo-500 bg-indigo-50 text-indigo-800' : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </section>

          <section>
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Field type</h3>
            <div className="grid grid-cols-2 gap-1.5">
              {FIELD_TOOLS.map((t) => {
                const Icon = t.icon
                return (
                  <button
                    key={t.type}
                    type="button"
                    onClick={() => setTool(t.type)}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1.5 text-left text-xs font-medium ${
                      tool === t.type ? 'border-indigo-500 bg-indigo-50 text-indigo-800' : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0" />
                    {t.label}
                  </button>
                )
              })}
            </div>
          </section>

          {selected && (
            <section className="space-y-2 rounded-lg border border-slate-200 p-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Selected</h3>
                <div className="flex gap-1">
                  <button type="button" aria-label="Duplicate field" className="rounded p-1 hover:bg-slate-100" onClick={() => duplicate(selected.id)}>
                    <Copy className="h-4 w-4 text-slate-600" />
                  </button>
                  <button type="button" className="text-xs font-medium text-rose-600" onClick={() => remove(selected.id)}>
                    Delete
                  </button>
                </div>
              </div>
              <label className="block text-xs text-slate-600">
                Label
                <input
                  className="mt-1 w-full rounded border border-slate-300 px-2 py-1.5 text-sm"
                  value={selected.label || ''}
                  onChange={(e) => update(selected.id, { label: e.target.value })}
                />
              </label>
              <label className="flex items-center gap-2 text-xs text-slate-700">
                <input type="checkbox" checked={selected.required} onChange={(e) => update(selected.id, { required: e.target.checked })} />
                Required
              </label>
              <label className="flex items-center gap-2 text-xs text-slate-700">
                <input type="checkbox" checked={selected.readOnly} onChange={(e) => update(selected.id, { readOnly: e.target.checked })} />
                Read-only
              </label>
            </section>
          )}

          {problems.length > 0 && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              {problems.map((p) => (
                <p key={p}>{p}</p>
              ))}
            </div>
          )}
          {saveError && <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">{saveError}</div>}
        </aside>

        <div className="min-w-0 flex-1 overflow-auto bg-slate-100 p-6">
          {loading && (
            <div className="flex items-center justify-center gap-2 py-20 text-sm text-slate-600">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading PDF…
            </div>
          )}
          {loadError && <div className="rounded-lg border border-rose-200 bg-white px-4 py-3 text-sm text-rose-700">{loadError}</div>}
          {!loading &&
            !loadError &&
            pages.map((page, pageIndex) => (
              <div key={pageIndex} className="mx-auto mb-6" style={{ width: pageWidth }}>
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Page {pageIndex + 1}</p>
                <div
                  data-page={pageIndex}
                  className="relative overflow-hidden rounded-lg border border-slate-300 bg-white shadow-sm"
                  style={{ width: pageWidth, height: pageWidth * page.aspect }}
                  onPointerDown={(e) => placeAt(pageIndex, e)}
                >
                  <img src={page.url} alt={`Page ${pageIndex + 1}`} className="pointer-events-none absolute inset-0 h-full w-full select-none" draggable={false} />
                  {fields
                    .filter((f) => f.page === pageIndex)
                    .map((field) => {
                      const style = ROLE_STYLE[field.recipientRole] || ROLE_STYLE.plaintiff
                      const active = field.id === selectedId
                      return (
                        <div
                          key={field.id}
                          role="button"
                          tabIndex={0}
                          aria-label={`${field.label || field.fieldType} for ${field.recipientRole}`}
                          className={`absolute cursor-move border-2 ${style.box} ${active ? 'ring-2 ring-offset-1 ring-indigo-400' : ''}`}
                          style={{
                            left: `${field.x * 100}%`,
                            top: `${field.y * 100}%`,
                            width: `${field.width * 100}%`,
                            height: `${field.height * 100}%`,
                          }}
                          onPointerDown={(e) => startDrag(field, 'move', e)}
                          onPointerMove={onDragMove}
                          onPointerUp={endDrag}
                          onPointerCancel={endDrag}
                        >
                          <span className={`absolute -top-5 left-0 truncate rounded px-1 text-[10px] font-semibold ${style.chip}`}>
                            {field.label || field.fieldType}
                          </span>
                          <span
                            className="absolute bottom-0 right-0 h-3 w-3 cursor-se-resize bg-slate-700/70"
                            onPointerDown={(e) => startDrag(field, 'resize', e)}
                            onPointerMove={onDragMove}
                            onPointerUp={endDrag}
                          />
                        </div>
                      )
                    })}
                </div>
              </div>
            ))}
        </div>
      </div>
    </div>
  )
}
