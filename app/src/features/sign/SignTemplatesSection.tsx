/**
 * ClearCaseIQ Sign template library panel for Firm Dashboard → Templates.
 * Appears when CLEARCASEIQ_SIGN_ENABLED is on; Dropbox firm templates stay above.
 */
import { useCallback, useEffect, useState } from 'react'
import { Loader2, PenLine, Plus, Upload } from 'lucide-react'
import {
  archiveSignTemplate,
  createSignTemplate,
  createSignTemplateDraftVersion,
  getSignTemplate,
  listSignTemplates,
  pickValidatedPdfDocument,
  publishSignTemplate,
  uploadSignTemplatePdf,
  type SignTemplate,
} from '../../lib/api-sign'
import { SectionCard, EmptyState, Badge } from '../shared/ui'
import ModalPortal from '../../components/ModalPortal'
import { SignTemplateFieldEditor } from './SignTemplateFieldEditor'

const btnPrimary =
  'inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-60'
const btnGhost =
  'inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60'

type CreateKind = 'retainer' | 'hipaa_authorization' | 'police_report_authorization'

const CREATE_OPTIONS: Array<{ kind: CreateKind; label: string; name: string; description: string }> = [
  {
    kind: 'retainer',
    label: 'Retainer',
    name: 'Contingency Fee Retainer',
    description: 'ClearCaseIQ Sign retainer template',
  },
  {
    kind: 'hipaa_authorization',
    label: 'HIPAA',
    name: 'HIPAA Medical Authorization',
    description: 'ClearCaseIQ Sign HIPAA authorization (Workstream B)',
  },
  {
    kind: 'police_report_authorization',
    label: 'Police report',
    name: 'Police Report Authorization',
    description: 'ClearCaseIQ Sign police/incident report authorization (Workstream B)',
  },
]

export function SignTemplatesSection() {
  const [enabled, setEnabled] = useState<boolean | null>(null)
  const [canManage, setCanManage] = useState(false)
  const [templates, setTemplates] = useState<SignTemplate[]>([])
  const [categories, setCategories] = useState<Array<{ key: string; label: string }>>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [editingFields, setEditingFields] = useState<SignTemplate | null>(null)
  const [creating, setCreating] = useState(false)
  const [showCreateMenu, setShowCreateMenu] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const data = await listSignTemplates()
      setEnabled(true)
      setCanManage(data.canManage)
      setTemplates(data.templates)
      setCategories(data.categories)
    } catch (e: any) {
      const code = e?.response?.data?.code
      if (code === 'clearcaseiq_sign_disabled' || e?.response?.status === 403) {
        setEnabled(false)
        setTemplates([])
      } else if (e?.response?.status === 404) {
        setEnabled(false)
      } else {
        setEnabled(false)
        setError(e?.response?.data?.error || null)
      }
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  if (enabled === false && !loading) return null

  const createTemplate = async (kind: CreateKind) => {
    const opt = CREATE_OPTIONS.find((o) => o.kind === kind)!
    setCreating(true)
    setShowCreateMenu(false)
    setError(null)
    try {
      await createSignTemplate({
        name: opt.name,
        category: 'general_personal_injury',
        documentType: kind,
        description: opt.description,
      })
      await load()
    } catch (e: any) {
      setError(e?.response?.data?.error || 'Could not create template')
    } finally {
      setCreating(false)
    }
  }

  const onUpload = async (template: SignTemplate, file: File) => {
    setBusyId(template.id)
    setError(null)
    try {
      if (template.latestVersion?.status === 'published') {
        await createSignTemplateDraftVersion(template.id)
      }
      await uploadSignTemplatePdf(template.id, file)
      await load()
    } catch (e: any) {
      setError(e?.response?.data?.error || 'Upload failed')
    } finally {
      setBusyId(null)
    }
  }

  const onPublish = async (template: SignTemplate) => {
    setBusyId(template.id)
    try {
      await publishSignTemplate(template.id)
      await load()
    } catch (e: any) {
      setError(e?.response?.data?.error || 'Publish failed')
    } finally {
      setBusyId(null)
    }
  }

  const onArchive = async (template: SignTemplate) => {
    setBusyId(template.id)
    try {
      await archiveSignTemplate(template.id)
      await load()
    } catch (e: any) {
      setError(e?.response?.data?.error || 'Archive failed')
    } finally {
      setBusyId(null)
    }
  }

  return (
    <>
      <SectionCard
        title="ClearCaseIQ Sign"
        trailing={
          canManage ? (
            <div className="relative">
              <button
                type="button"
                className={btnPrimary}
                disabled={creating || loading}
                onClick={() => setShowCreateMenu((v) => !v)}
              >
                {creating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
                New Sign template
              </button>
              {showCreateMenu && (
                <div className="absolute right-0 z-20 mt-1 w-56 rounded-lg border border-slate-200 bg-white py-1 shadow-lg">
                  {CREATE_OPTIONS.map((opt) => (
                    <button
                      key={opt.kind}
                      type="button"
                      className="block w-full px-3 py-2 text-left text-sm text-slate-700 hover:bg-slate-50"
                      onClick={() => void createTemplate(opt.kind)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : undefined
        }
      >
        <p className="mb-4 text-sm text-slate-500">
          Proprietary e-signature templates. Retainers require countersignature; HIPAA / police authorizations are
          plaintiff-only (Workstream B flags required).
        </p>
        {loading && (
          <div className="flex items-center gap-2 py-6 text-sm text-slate-600">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading Sign templates…
          </div>
        )}
        {error && <div className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">{error}</div>}
        {!loading && templates.length === 0 && (
          <EmptyState message="No ClearCaseIQ Sign templates yet. Create a retainer or HIPAA template, upload a PDF, place fields, and publish." />
        )}
        <div className="space-y-3">
          {templates.map((t) => {
            const pdf = pickValidatedPdfDocument(t)
            const fieldCount = t.latestVersion?.fields?.length ?? 0
            return (
              <div key={t.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="truncate font-semibold text-slate-900">{t.name}</p>
                    <Badge tone={t.status === 'published' ? 'success' : t.status === 'archived' ? 'neutral' : 'warning'}>{t.status}</Badge>
                    {t.documentType && <Badge tone="blue">{t.documentType}</Badge>}
                    {t.isDefault && <Badge tone="blue">Default</Badge>}
                  </div>
                  <p className="mt-0.5 text-xs text-slate-500">
                    {categories.find((c) => c.key === t.category)?.label || t.category}
                    {pdf ? ` · ${pdf.pageCount || '?'} pages` : ' · no PDF yet'}
                    {fieldCount ? ` · ${fieldCount} fields` : ''}
                    {t.latestVersion ? ` · v${t.latestVersion.version}` : ''}
                  </p>
                </div>
                {canManage && t.status !== 'archived' && (
                  <div className="flex flex-wrap items-center gap-2">
                    <label className={`${btnGhost} cursor-pointer`}>
                      <Upload className="h-4 w-4" />
                      {busyId === t.id ? 'Working…' : 'Upload PDF'}
                      <input
                        type="file"
                        accept="application/pdf,.pdf"
                        className="hidden"
                        disabled={busyId === t.id}
                        onChange={(e) => {
                          const file = e.target.files?.[0]
                          if (file) void onUpload(t, file)
                          e.target.value = ''
                        }}
                      />
                    </label>
                    <button
                      type="button"
                      className={btnGhost}
                      disabled={!pdf || busyId === t.id}
                      onClick={async () => {
                        setBusyId(t.id)
                        try {
                          const fresh = await getSignTemplate(t.id)
                          setEditingFields(fresh)
                        } catch (e: any) {
                          setError(e?.response?.data?.error || 'Could not open field editor')
                        } finally {
                          setBusyId(null)
                        }
                      }}
                    >
                      <PenLine className="h-4 w-4" />
                      Place fields
                    </button>
                    <button type="button" className={btnPrimary} disabled={busyId === t.id || !pdf} onClick={() => onPublish(t)}>
                      Publish
                    </button>
                    <button type="button" className={btnGhost} disabled={busyId === t.id} onClick={() => onArchive(t)}>
                      Archive
                    </button>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </SectionCard>

      {editingFields && (
        <ModalPortal>
          <SignTemplateFieldEditor
            template={editingFields}
            onClose={() => setEditingFields(null)}
            onSaved={async () => {
              setEditingFields(null)
              await load()
            }}
          />
        </ModalPortal>
      )}
    </>
  )
}
