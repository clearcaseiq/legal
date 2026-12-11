/**
 * Shared create/edit form for firm library templates (body + optional PDF/Word).
 * Used by Firm Dashboard and case Signatures.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, History, MousePointerSquareDashed, Upload, X } from 'lucide-react'
import { TemplateFieldEditor } from './TemplateFieldEditor'
import { TemplateBodyEditor } from './TemplateBodyEditor'
import { TemplateHistoryDialog } from './TemplateHistoryDialog'
import { WordTemplatePanel, isWordFile } from './WordTemplatePanel'
import { tokenScope, unknownTokens } from './templateBody'
import ConfirmDialog from '../../components/ConfirmDialog'
import {
  createFirmTemplate,
  getTemplateTokenCatalog,
  removeFirmTemplateFile,
  updateFirmTemplate,
  uploadFirmTemplateFile,
  type FirmTemplate,
  type LetterUse,
  type TemplateTokenCatalog,
} from '../../lib/api'

const PLACE_FIELDS_BANNER =
  'Place client and attorney signature/date on the lines before sending. Without this, the PDF cannot be sent for signature.'

const FILE_ACCEPT =
  '.pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document'

const btnPrimary =
  'inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-60'
const btnGhost =
  'inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60'
const inputCls =
  'w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500'
const labelCls = 'mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500'

function formatBytes(n: number | null): string {
  if (!n) return ''
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

type Draft = {
  name: string
  category: string
  description: string
  body: string
  isActive: boolean
  documentType: string
  letterUse: LetterUse | ''
  letterDefault: boolean
}

function draftOf(t: FirmTemplate | null): Draft {
  return {
    name: t?.name ?? '',
    category: t?.category ?? 'other',
    description: t?.description ?? '',
    body: t?.body ?? '',
    isActive: t?.isActive ?? true,
    documentType: t?.documentType ?? '',
    letterUse: t?.letterUse ?? '',
    letterDefault: t?.letterDefault ?? false,
  }
}

function sameDraft(a: Draft, b: Draft): boolean {
  return (Object.keys(a) as Array<keyof Draft>).every((k) => a[k] === b[k])
}

export function FirmTemplateForm({
  value,
  categories,
  onCancel,
  onSaved,
  onUpdated,
  autoOpenPlaceFields = false,
}: {
  value: FirmTemplate | null
  categories: Array<{ key: string; label: string }>
  onCancel: () => void
  onSaved: (template: FirmTemplate) => void
  /** Fired after attachment replace/remove so callers can refresh sendability hints. */
  onUpdated?: (template: FirmTemplate) => void
  /** After PDF import, open Place fields immediately with a setup banner. */
  autoOpenPlaceFields?: boolean
}) {
  /** Set once a new template has been created but the form stays open (a failed upload). */
  const [created, setCreated] = useState<FirmTemplate | null>(null)
  const current = value ?? created
  const [baseline, setBaseline] = useState<Draft>(() => draftOf(value))
  const [draft, setDraft] = useState<Draft>(() => draftOf(value))
  const set = <K extends keyof Draft>(key: K, v: Draft[K]) => setDraft((d) => ({ ...d, [key]: v }))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [allowUnknown, setAllowUnknown] = useState(false)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)

  const [catalog, setCatalog] = useState<TemplateTokenCatalog | null>(null)
  useEffect(() => {
    getTemplateTokenCatalog()
      .then(setCatalog)
      .catch(() => setCatalog(null))
  }, [])
  const scope = useMemo(() => tokenScope(catalog, draft.documentType, draft.letterUse), [catalog, draft.documentType, draft.letterUse])
  const unknown = useMemo(() => unknownTokens(draft.body, scope), [draft.body, scope])
  useEffect(() => {
    if (unknown.length === 0) setAllowUnknown(false)
  }, [unknown.length])

  /** A file chosen before a new template exists; uploaded right after it is created. */
  const [pendingFile, setPendingFile] = useState<File | null>(null)
  const [fileBusy, setFileBusy] = useState(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  /** The template as the server last returned it (file and placed fields). */
  const [latest, setLatest] = useState<FirmTemplate | null>(value)
  const [editingFields, setEditingFields] = useState(false)
  const [placeFieldsBanner, setPlaceFieldsBanner] = useState<string | null>(null)
  /** Set when a new template's PDF needs fields placed before the form closes. */
  const [finishAfterFields, setFinishAfterFields] = useState(false)
  const placedCount = latest?.signatureFields?.length ?? 0
  const canPlaceFields = Boolean(latest?.hasFile && latest?.isPdf)

  const dirty = !sameDraft(draft, baseline) || pendingFile !== null
  useEffect(() => {
    if (!dirty) return
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  useEffect(() => {
    if (!autoOpenPlaceFields) return
    if (!latest?.isPdf || !latest.hasFile) return
    setPlaceFieldsBanner(PLACE_FIELDS_BANNER)
    setEditingFields(true)
  }, [autoOpenPlaceFields, latest?.id, latest?.isPdf, latest?.hasFile])

  const openPlaceFields = (banner?: string | null) => {
    setPlaceFieldsBanner(banner ?? null)
    setEditingFields(true)
  }

  const cancel = () => {
    if (dirty) setConfirmDiscard(true)
    else if (created) onSaved(latest ?? created)
    else onCancel()
  }

  const save = async () => {
    if (!draft.name.trim()) {
      setError('A template name is required')
      return
    }
    if (unknown.length && !allowUnknown) {
      setError('Fix the unrecognized merge fields below, or confirm that they should be sent as blanks.')
      return
    }
    setSaving(true)
    setError(null)
    try {
      const payload = {
        name: draft.name.trim(),
        category: draft.category,
        description: draft.description.trim() || null,
        body: draft.body || null,
        isActive: draft.isActive,
        documentType: draft.documentType || null,
        letterUse: draft.letterUse || null,
        letterDefault: Boolean(draft.letterUse) && draft.letterDefault,
        allowUnknownTokens: allowUnknown,
      }
      let saved = current ? await updateFirmTemplate(current.id, payload) : await createFirmTemplate(payload)
      if (!current && pendingFile) {
        try {
          saved = await uploadFirmTemplateFile(saved.id, pendingFile)
        } catch (e: any) {
          setCreated(saved)
          setLatest(saved)
          setBaseline(draftOf(saved))
          setDraft(draftOf(saved))
          setPendingFile(null)
          setSaving(false)
          onUpdated?.(saved)
          setError(
            `The template was created, but the file could not be attached (${e?.response?.data?.error || 'upload failed'}). Attach it again below.`,
          )
          return
        }
        setPendingFile(null)
        if (saved.isPdf) {
          setBaseline(draftOf(saved))
          setDraft(draftOf(saved))
          setLatest(saved)
          setFinishAfterFields(true)
          setSaving(false)
          openPlaceFields(PLACE_FIELDS_BANNER)
          return
        }
        if (isWordFile(saved.fileName, saved.fileMime)) {
          // Stay open so the Word file's merge-field check is seen before it is sent.
          setCreated(saved)
          setLatest(saved)
          setBaseline(draftOf(saved))
          setDraft(draftOf(saved))
          setSaving(false)
          setNotice('Template created. Check the Word file below, then close.')
          onUpdated?.(saved)
          return
        }
      }
      onSaved(saved)
    } catch (e: any) {
      setError(e?.response?.data?.error || 'Failed to save template')
      setSaving(false)
    }
  }

  const onPickFile = async (f: File | undefined) => {
    if (!f) return
    if (!current) {
      setPendingFile(f)
      if (fileInputRef.current) fileInputRef.current.value = ''
      return
    }
    setFileBusy(true)
    setError(null)
    try {
      const updated = await uploadFirmTemplateFile(current.id, f)
      setLatest(updated)
      onUpdated?.(updated)
      if (updated.isPdf) openPlaceFields(PLACE_FIELDS_BANNER)
    } catch (e: any) {
      setError(e?.response?.data?.error || 'Failed to upload file')
    } finally {
      setFileBusy(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  const clearFile = async () => {
    if (!current) {
      setPendingFile(null)
      return
    }
    setFileBusy(true)
    try {
      const updated = await removeFirmTemplateFile(current.id)
      setLatest(updated)
      onUpdated?.(updated)
    } finally {
      setFileBusy(false)
    }
  }

  const file = current
    ? latest?.hasFile
      ? { name: latest.fileName, size: latest.fileSize }
      : null
    : pendingFile
      ? { name: pendingFile.name, size: pendingFile.size }
      : null

  const letterNote =
    draft.letterUse === 'provider_lor'
      ? 'Keep {{records_upload_link}}: it becomes the secure link to the signed HIPAA authorization and the records upload page. Statements that the firm represents the client are blocked until representation is verified on the case.'
      : draft.letterUse === 'provider_lop'
        ? 'The attorney’s signature is added when the letter is signed. Only attorneys can issue it.'
        : null

  return (
    <div className="space-y-4 rounded-xl border border-slate-200 bg-slate-50/60 p-4">
      {error && <div className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700 ring-1 ring-rose-200">{error}</div>}
      {notice && !error && (
        <div className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800 ring-1 ring-emerald-200">{notice}</div>
      )}

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div className="md:col-span-2">
          <div className="mb-1 flex items-center justify-between">
            <label className={labelCls}>Name</label>
            {current && (
              <button
                type="button"
                onClick={() => setHistoryOpen(true)}
                className="inline-flex items-center gap-1 text-xs font-medium text-indigo-700 hover:text-indigo-800"
              >
                <History className="h-3.5 w-3.5" /> History
              </button>
            )}
          </div>
          <input
            className={inputCls}
            value={draft.name}
            onChange={(e) => set('name', e.target.value)}
            placeholder="e.g. Contingency Fee Agreement"
          />
        </div>
        <div>
          <label className={labelCls}>Category</label>
          <select className={inputCls} value={draft.category} onChange={(e) => set('category', e.target.value)}>
            {categories.map((c) => (
              <option key={c.key} value={c.key}>
                {c.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className={labelCls}>Signs as</label>
          <select className={inputCls} value={draft.documentType} onChange={(e) => set('documentType', e.target.value)}>
            <option value="">General document</option>
            <option value="retainer">Retainer agreement</option>
            <option value="hipaa_authorization">HIPAA authorization</option>
            <option value="police_report_authorization">Police / incident report authorization</option>
          </select>
          {draft.documentType && (
            <p className="mt-1 text-xs text-slate-400">
              On a case, the essential fields are prefilled from intake and can be edited before sending.
            </p>
          )}
        </div>
        <div>
          <label className={labelCls}>Use for</label>
          <select
            className={inputCls}
            value={draft.letterUse}
            onChange={(e) => set('letterUse', e.target.value as LetterUse | '')}
          >
            <option value="">Not a case letter</option>
            <option value="provider_lor">Medical records and billing request (to a provider)</option>
            <option value="carrier_lor">Letter of representation (to an insurance carrier)</option>
            <option value="provider_lop">Letter of protection (to a provider)</option>
          </select>
          <p className="mt-1 text-xs text-slate-400">
            {draft.letterUse
              ? 'Offered under "Start from" when an attorney writes this letter on a case. Needs body text.'
              : 'Pick a letter to offer this template as a starting point for it.'}
          </p>
        </div>
        <div className="flex items-end">
          {draft.letterUse ? (
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" checked={draft.letterDefault} onChange={(e) => set('letterDefault', e.target.checked)} />
              Open with this template by default
            </label>
          ) : null}
        </div>
        <div className="flex items-end md:col-span-2">
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={draft.isActive} onChange={(e) => set('isActive', e.target.checked)} />
            Active
          </label>
        </div>
        <div className="md:col-span-2">
          <label className={labelCls}>Description</label>
          <input
            className={inputCls}
            value={draft.description}
            onChange={(e) => set('description', e.target.value)}
            placeholder="Short summary of when to use this template"
          />
        </div>
        <div className="md:col-span-2">
          <TemplateBodyEditor
            value={draft.body}
            onChange={(next) => set('body', next)}
            scope={scope}
            documentType={draft.documentType || null}
            letterUse={draft.letterUse || null}
          />
          {letterNote && <p className="mt-1 text-xs text-slate-400">{letterNote}</p>}
          {unknown.length > 0 && (
            <label className="mt-2 flex items-center gap-2 text-xs text-slate-600">
              <input type="checkbox" checked={allowUnknown} onChange={(e) => setAllowUnknown(e.target.checked)} />
              Save anyway: send {unknown.length === 1 ? 'this field' : 'these fields'} as a blank for the signer to fill in
            </label>
          )}
        </div>
      </div>

      <div className="rounded-lg border border-dashed border-slate-300 bg-white p-3">
        <label className={labelCls}>Source file (PDF or Word)</label>
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept={FILE_ACCEPT}
            className="hidden"
            onChange={(e) => onPickFile(e.target.files?.[0])}
          />
          <button type="button" className={btnGhost} onClick={() => fileInputRef.current?.click()} disabled={fileBusy}>
            <Upload className="h-3.5 w-3.5" /> {file ? 'Replace file' : 'Attach file'}
          </button>
          {file && (
            <>
              <span className="text-xs text-slate-500">
                {file.name} {file.size ? `· ${formatBytes(file.size)}` : ''}
                {!current && ' · attached when you create the template'}
              </span>
              <button
                type="button"
                className={`${btnGhost} text-rose-600 hover:bg-rose-50`}
                onClick={clearFile}
                disabled={fileBusy}
              >
                <X className="h-3.5 w-3.5" /> Remove
              </button>
            </>
          )}
          <span className="w-full text-xs text-slate-400">
            {draft.documentType
              ? 'PDF or Word (.docx). Fillable PDF fields named like client_name or fee_percentage, and {{tokens}} in Word files, are filled from the case. A PDF without fillable fields gets a "Key terms" page in front, and your pages are kept unchanged.'
              : 'Only PDF files can be sent for e-signature.'}
          </span>
          {current && latest?.hasFile && isWordFile(latest.fileName, latest.fileMime) && (
            <WordTemplatePanel
              templateId={current.id}
              fileKey={`${latest.fileName}|${latest.fileSize}|${latest.updatedAt}`}
              scope={scope}
              documentType={draft.documentType || null}
              letterUse={draft.letterUse || null}
            />
          )}
          {canPlaceFields && (
            <div className="mt-1 flex w-full flex-wrap items-center gap-2 border-t border-slate-100 pt-2">
              <button type="button" className={btnGhost} onClick={() => openPlaceFields(null)}>
                <MousePointerSquareDashed className="h-3.5 w-3.5" />
                {placedCount ? `Edit signature fields (${placedCount})` : 'Place signature fields'}
              </button>
              {placedCount === 0 && (
                <span className="inline-flex items-center gap-1 text-xs text-amber-800">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  Place signature fields on the lines before this PDF can be sent for signature.
                </span>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2">
        <button type="button" className={btnPrimary} onClick={save} disabled={saving || (unknown.length > 0 && !allowUnknown)}>
          {saving ? 'Saving…' : current ? 'Save changes' : 'Create template'}
        </button>
        <button type="button" className={btnGhost} onClick={cancel}>
          {created && !dirty ? 'Close' : 'Cancel'}
        </button>
        {dirty && <span className="text-xs text-slate-400">Unsaved changes</span>}
      </div>

      {editingFields && latest && (
        <TemplateFieldEditor
          template={latest}
          documentType={draft.documentType || null}
          banner={placeFieldsBanner}
          onClose={() => {
            setEditingFields(false)
            setPlaceFieldsBanner(null)
            if (finishAfterFields) onSaved(latest)
          }}
          onSaved={(updated) => {
            setLatest(updated)
            setEditingFields(false)
            setPlaceFieldsBanner(null)
            onUpdated?.(updated)
            if (finishAfterFields) onSaved(updated)
          }}
        />
      )}

      {historyOpen && latest && (
        <TemplateHistoryDialog
          template={{ ...latest, body: baseline.body || null }}
          canRestore
          onClose={() => setHistoryOpen(false)}
          onRestored={(restored) => {
            setHistoryOpen(false)
            setLatest(restored)
            setBaseline(draftOf(restored))
            setDraft(draftOf(restored))
            onUpdated?.(restored)
          }}
        />
      )}

      <ConfirmDialog
        open={confirmDiscard}
        title="Discard your changes?"
        message="Your edits to this template have not been saved."
        confirmLabel="Discard changes"
        onConfirm={() => {
          setConfirmDiscard(false)
          if (created) onSaved(created)
          else onCancel()
        }}
        onCancel={() => setConfirmDiscard(false)}
      />
    </div>
  )
}
