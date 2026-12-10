/**
 * Shared create/edit form for firm library templates (body + optional PDF/Word).
 * Used by Firm Dashboard and case Signatures.
 */
import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, MousePointerSquareDashed, Upload, X } from 'lucide-react'
import { TemplateFieldEditor } from './TemplateFieldEditor'
import {
  createFirmTemplate,
  removeFirmTemplateFile,
  updateFirmTemplate,
  uploadFirmTemplateFile,
  type FirmTemplate,
  type LetterUse,
} from '../../lib/api'

const PLACE_FIELDS_BANNER =
  'Place client and attorney signature/date on the lines before sending. Without this, the PDF cannot be sent for signature.'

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
  const [name, setName] = useState(value?.name ?? '')
  const [category, setCategory] = useState(value?.category ?? 'other')
  const [description, setDescription] = useState(value?.description ?? '')
  const [body, setBody] = useState(value?.body ?? '')
  const [isActive, setIsActive] = useState(value?.isActive ?? true)
  const [documentType, setDocumentType] = useState<string>(value?.documentType ?? '')
  const [letterUse, setLetterUse] = useState<LetterUse | ''>(value?.letterUse ?? '')
  const [letterDefault, setLetterDefault] = useState(value?.letterDefault ?? false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [file, setFile] = useState<{ fileName: string | null; fileSize: number | null; hasFile: boolean } | null>(
    value ? { fileName: value.fileName, fileSize: value.fileSize, hasFile: value.hasFile } : null,
  )
  const [fileBusy, setFileBusy] = useState(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  /** The template as the server last returned it (file and placed fields). */
  const [latest, setLatest] = useState<FirmTemplate | null>(value)
  const [editingFields, setEditingFields] = useState(false)
  const [placeFieldsBanner, setPlaceFieldsBanner] = useState<string | null>(null)
  const placedCount = latest?.signatureFields?.length ?? 0
  const canPlaceFields = Boolean(latest?.hasFile && latest?.isPdf)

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

  const save = async () => {
    if (!name.trim()) {
      setError('A template name is required')
      return
    }
    setSaving(true)
    setError(null)
    try {
      const payload = {
        name: name.trim(),
        category,
        description: description.trim() || null,
        body: body || null,
        isActive,
        documentType: documentType || null,
        letterUse: letterUse || null,
        letterDefault: Boolean(letterUse) && letterDefault,
      }
      const saved = value ? await updateFirmTemplate(value.id, payload) : await createFirmTemplate(payload)
      onSaved(saved)
    } catch (e: any) {
      setError(e?.response?.data?.error || 'Failed to save template')
      setSaving(false)
    }
  }

  const onPickFile = async (f: File | undefined) => {
    if (!f || !value) return
    setFileBusy(true)
    setError(null)
    try {
      const updated = await uploadFirmTemplateFile(value.id, f)
      setFile({ fileName: updated.fileName, fileSize: updated.fileSize, hasFile: updated.hasFile })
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
    if (!value) return
    setFileBusy(true)
    try {
      const updated = await removeFirmTemplateFile(value.id)
      setFile({ fileName: updated.fileName, fileSize: updated.fileSize, hasFile: updated.hasFile })
      setLatest(updated)
      onUpdated?.(updated)
    } finally {
      setFileBusy(false)
    }
  }

  return (
    <div className="space-y-4 rounded-xl border border-slate-200 bg-slate-50/60 p-4">
      {error && <div className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700 ring-1 ring-rose-200">{error}</div>}

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div className="md:col-span-2">
          <label className={labelCls}>Name</label>
          <input
            className={inputCls}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Contingency Fee Agreement"
          />
        </div>
        <div>
          <label className={labelCls}>Category</label>
          <select className={inputCls} value={category} onChange={(e) => setCategory(e.target.value)}>
            {categories.map((c) => (
              <option key={c.key} value={c.key}>
                {c.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className={labelCls}>Signs as</label>
          <select className={inputCls} value={documentType} onChange={(e) => setDocumentType(e.target.value)}>
            <option value="">General document</option>
            <option value="retainer">Retainer agreement</option>
            <option value="hipaa_authorization">HIPAA authorization</option>
            <option value="police_report_authorization">Police / incident report authorization</option>
          </select>
          {documentType && (
            <p className="mt-1 text-xs text-slate-400">
              On a case, the essential fields are prefilled from intake and can be edited before sending.
            </p>
          )}
        </div>
        <div>
          <label className={labelCls}>Use for</label>
          <select
            className={inputCls}
            value={letterUse}
            onChange={(e) => setLetterUse(e.target.value as LetterUse | '')}
          >
            <option value="">Not a case letter</option>
            <option value="provider_lor">Medical records and billing request (to a provider)</option>
            <option value="carrier_lor">Letter of representation (to an insurance carrier)</option>
            <option value="provider_lop">Letter of protection (to a provider)</option>
          </select>
          <p className="mt-1 text-xs text-slate-400">
            {letterUse
              ? 'Offered under "Start from" when an attorney writes this letter on a case. Needs body text.'
              : 'Pick a letter to offer this template as a starting point for it.'}
          </p>
        </div>
        <div className="flex items-end">
          {letterUse ? (
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" checked={letterDefault} onChange={(e) => setLetterDefault(e.target.checked)} />
              Open with this template by default
            </label>
          ) : null}
        </div>
        <div className="flex items-end md:col-span-2">
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} />
            Active
          </label>
        </div>
        <div className="md:col-span-2">
          <label className={labelCls}>Description</label>
          <input
            className={inputCls}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Short summary of when to use this template"
          />
        </div>
        <div className="md:col-span-2">
          <label className={labelCls}>Body (supports {'{{merge_tokens}}'})</label>
          <textarea
            className={`${inputCls} min-h-[220px] font-mono text-xs`}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder="Template text. Use tokens like {{client_name}}, {{firm_name}}, {{date}}…"
          />
          <p className="mt-1 text-xs text-slate-400">
            Available tokens:{' '}
            <code className="text-slate-500">
              {
                '{{client_name}} {{client_email}} {{client_phone}} {{firm_name}} {{attorney_name}} {{date}} {{case_ref}} {{claim_type}} {{matter_description}} {{venue}}'
              }
            </code>
            . On send (text-only templates), these are filled from the case and the body is rendered to a signable PDF.
          </p>
          {letterUse ? (
            <p className="mt-1 text-xs text-slate-400">
              Letter tokens:{' '}
              <code className="text-slate-500">
                {letterUse === 'provider_lor'
                  ? '{{provider_name}} {{provider_fax}} {{provider_address}} {{patient_dob}} {{date_of_loss}} {{case_type}} {{records_from}} {{records_to}} {{records_requested}} {{hipaa_signed_date}} {{attorney_email}} {{attorney_phone}} {{firm_phone}} {{firm_address}} {{records_upload_link}}'
                  : letterUse === 'provider_lop'
                    ? '{{provider_name}} {{provider_fax}} {{provider_address}} {{date_of_loss}} {{records_from}} {{records_to}} {{attorney_email}} {{firm_phone}} {{firm_address}}'
                    : '{{carrier_name}} {{adjuster_name}} {{claim_number}} {{policy_number}} {{date_of_loss}} {{case_type}} {{evidence_to_preserve}} {{attorney_email}} {{attorney_phone}} {{firm_phone}} {{firm_address}}'}
              </code>
              {letterUse === 'provider_lor'
                ? '. Keep {{records_upload_link}}: it becomes the secure link to the signed HIPAA authorization and the records upload page. Statements that the firm represents the client are blocked until representation is verified on the case.'
                : letterUse === 'provider_lop'
                  ? '. The attorney’s signature is added when the letter is signed. Only attorneys can issue it.'
                  : '.'}
            </p>
          ) : null}
        </div>
      </div>

      <div className="rounded-lg border border-dashed border-slate-300 bg-white p-3">
        <label className={labelCls}>Source file (PDF or Word)</label>
        {value ? (
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
              className="hidden"
              onChange={(e) => onPickFile(e.target.files?.[0])}
            />
            <button type="button" className={btnGhost} onClick={() => fileInputRef.current?.click()} disabled={fileBusy}>
              <Upload className="h-3.5 w-3.5" /> {file?.hasFile ? 'Replace file' : 'Attach file'}
            </button>
            {file?.hasFile && (
              <>
                <span className="text-xs text-slate-500">
                  {file.fileName} {file.fileSize ? `· ${formatBytes(file.fileSize)}` : ''}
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
              {documentType
                ? 'PDF or Word (.docx). Fillable PDF fields named like client_name or fee_percentage, and {{tokens}} in Word files, are filled from the case. A PDF without fillable fields gets a "Key terms" page in front, and your pages are kept unchanged.'
                : 'Only PDF files can be sent for e-signature.'}
            </span>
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
        ) : (
          <p className="text-xs text-slate-400">Save the template first, then re-open it to attach a PDF/Word file.</p>
        )}
      </div>

      <div className="flex items-center gap-2">
        <button type="button" className={btnPrimary} onClick={save} disabled={saving}>
          {saving ? 'Saving…' : value ? 'Save changes' : 'Create template'}
        </button>
        <button type="button" className={btnGhost} onClick={onCancel}>
          Cancel
        </button>
      </div>

      {editingFields && latest && (
        <TemplateFieldEditor
          template={latest}
          documentType={documentType || null}
          banner={placeFieldsBanner}
          onClose={() => {
            setEditingFields(false)
            setPlaceFieldsBanner(null)
          }}
          onSaved={(updated) => {
            setLatest(updated)
            setEditingFields(false)
            setPlaceFieldsBanner(null)
            onUpdated?.(updated)
          }}
        />
      )}
    </div>
  )
}
