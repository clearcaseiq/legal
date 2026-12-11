/**
 * Body editor for firm templates: the text, a palette of the merge fields this
 * template can use, warnings for fields that would be sent as blanks, and a
 * preview of the filled document with sample values or a real case's.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, ChevronDown, Columns2, Eye, Loader2, PenLine, Search } from 'lucide-react'
import {
  previewBlocks,
  replaceToken,
  suggestToken,
  unknownTokens,
  type PreviewPart,
  type TokenScope,
} from './templateBody'
import { getTemplateCaseValues, getTemplatePreviewCases, type TemplatePreviewCase } from '../../lib/api'

type View = 'edit' | 'split' | 'preview'

const inputCls =
  'w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500'

function Parts({ parts }: { parts: PreviewPart[] }) {
  return (
    <>
      {parts.map((part, i) =>
        part.kind === 'text' ? (
          <span key={i}>{part.text}</span>
        ) : part.kind === 'token' ? (
          <span key={i} className="rounded bg-indigo-50 px-0.5 text-indigo-800">
            {part.text}
          </span>
        ) : part.kind === 'missing' ? (
          <span
            key={i}
            className="rounded border border-dashed border-amber-300 px-0.5 text-amber-800"
            title="This case has no value for this field yet"
          >
            [{part.text}]
          </span>
        ) : (
          <span key={i} className="rounded bg-amber-100 px-0.5 text-amber-900" title="Sent as a blank">
            __________
          </span>
        ),
      )}
    </>
  )
}

function Preview({
  body,
  scope,
  caseValues,
  emptyText,
}: {
  body: string
  scope: TokenScope | null
  caseValues: Record<string, string> | null
  emptyText: string
}) {
  const blocks = useMemo(() => previewBlocks(body, scope, caseValues), [body, scope, caseValues])
  if (!body.trim()) {
    return <p className="text-sm text-slate-400">{emptyText}</p>
  }
  return (
    <div className="space-y-1 font-[Helvetica,Arial,sans-serif] text-[13px] leading-relaxed text-slate-800">
      {blocks.map((block, i) => {
        if (block.kind === 'space') return <div key={i} className="h-2" />
        if (block.kind === 'h1')
          return (
            <h1 key={i} className="text-xl font-bold text-slate-950">
              <Parts parts={block.parts} />
            </h1>
          )
        if (block.kind === 'h2')
          return (
            <h2 key={i} className="pt-1 text-base font-bold text-slate-950">
              <Parts parts={block.parts} />
            </h2>
          )
        if (block.kind === 'h3')
          return (
            <h3 key={i} className="pt-1 text-sm font-bold text-slate-900">
              <Parts parts={block.parts} />
            </h3>
          )
        if (block.kind === 'bullet')
          return (
            <p key={i} className="pl-3">
              •&nbsp;&nbsp;
              <Parts parts={block.parts} />
            </p>
          )
        return (
          <p key={i}>
            <Parts parts={block.parts} />
          </p>
        )
      })}
    </div>
  )
}

/** Pick "Sample client" or one of the firm's cases, searching by client name or email. */
function CasePicker({
  value,
  onChange,
}: {
  value: TemplatePreviewCase | null
  onChange: (next: TemplatePreviewCase | null) => void
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<TemplatePreviewCase[] | null>(null)
  const [failed, setFailed] = useState(false)
  const ref = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [open])

  useEffect(() => {
    if (!open) return
    let cancelled = false
    const t = setTimeout(
      () => {
        getTemplatePreviewCases(query.trim() || undefined)
          .then((cases) => {
            if (!cancelled) {
              setResults(cases)
              setFailed(false)
            }
          })
          .catch(() => {
            if (!cancelled) setFailed(true)
          })
      },
      query ? 250 : 0,
    )
    return () => {
      cancelled = true
      clearTimeout(t)
    }
  }, [open, query])

  const pick = (next: TemplatePreviewCase | null) => {
    onChange(next)
    setOpen(false)
  }

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label="Preview with"
        className="inline-flex max-w-[16rem] items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700 hover:border-indigo-300"
      >
        <span className="truncate">{value ? value.name : 'Sample client'}</span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
      </button>
      {open && (
        <div className="absolute right-0 z-30 mt-1 w-72 rounded-lg border border-slate-200 bg-white p-2 shadow-lg">
          <label className="relative block">
            <Search className="pointer-events-none absolute left-2 top-2 h-3.5 w-3.5 text-slate-400" />
            <input
              autoFocus
              className="w-full rounded-md border border-slate-200 py-1.5 pl-7 pr-2 text-xs focus:border-indigo-500 focus:outline-none"
              placeholder="Search clients by name or email"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <ul className="mt-1 max-h-60 overflow-y-auto text-xs">
            <li>
              <button
                type="button"
                onClick={() => pick(null)}
                className={`w-full rounded px-2 py-1.5 text-left hover:bg-slate-50 ${!value ? 'font-semibold text-indigo-700' : 'text-slate-700'}`}
              >
                Sample client
              </button>
            </li>
            {failed && <li className="px-2 py-1.5 text-rose-600">Cases could not be loaded.</li>}
            {!failed && results === null && <li className="px-2 py-1.5 text-slate-400">Loading cases…</li>}
            {!failed && results?.length === 0 && (
              <li className="px-2 py-1.5 text-slate-400">{query.trim() ? `No client matches “${query.trim()}”.` : 'No cases to preview with.'}</li>
            )}
            {results?.map((c) => (
              <li key={c.leadId}>
                <button
                  type="button"
                  onClick={() => pick(c)}
                  className={`w-full rounded px-2 py-1.5 text-left hover:bg-slate-50 ${
                    value?.leadId === c.leadId ? 'font-semibold text-indigo-700' : 'text-slate-700'
                  }`}
                >
                  {c.name}
                  {c.claimType ? <span className="text-slate-400"> · {c.claimType.replace(/_/g, ' ')}</span> : null}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

/** The filled document, with sample client data or the values from a case the attorney picks. */
export function TemplatePreviewPane({
  body,
  scope,
  documentType,
  letterUse,
  emptyText = 'The filled document appears here as you type.',
  className = '',
}: {
  body: string
  scope: TokenScope | null
  documentType: string | null
  letterUse: string | null
  emptyText?: string
  className?: string
}) {
  const [picked, setPicked] = useState<TemplatePreviewCase | null>(null)
  const leadId = picked?.leadId || ''
  const [caseValues, setCaseValues] = useState<Record<string, string> | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!leadId) {
      setCaseValues(null)
      setError(null)
      return
    }
    let cancelled = false
    setLoading(true)
    setError(null)
    getTemplateCaseValues({ leadId, documentType, letterUse })
      .then((values) => {
        if (!cancelled) setCaseValues(values)
      })
      .catch(() => {
        if (!cancelled) {
          setCaseValues(null)
          setError('This case’s details could not be loaded.')
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [leadId, documentType, letterUse])

  return (
    <div className={`flex min-h-[320px] flex-col rounded-lg border border-slate-200 bg-white shadow-inner ${className}`}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-6 pb-2 pt-4">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
          {leadId ? 'Preview with this case' : 'Preview with sample client data'}
        </p>
        <div className="flex items-center gap-1.5 text-xs text-slate-500">
          {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          <CasePicker value={picked} onChange={setPicked} />
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-6 py-4">
        {error && <p className="mb-2 text-xs text-rose-600">{error}</p>}
        {leadId && caseValues && (
          <p className="mb-3 text-xs text-slate-400">
            Fields in a dashed box have no value on this case yet. Letter recipient fields are filled when the letter is written.
          </p>
        )}
        <Preview body={body} scope={scope} caseValues={leadId ? caseValues : null} emptyText={emptyText} />
      </div>
    </div>
  )
}

export function TemplateBodyEditor({
  value,
  onChange,
  scope,
  documentType,
  letterUse,
}: {
  value: string
  onChange: (next: string) => void
  /** Null while the catalog loads, or if it failed: no palette and no warnings then. */
  scope: TokenScope | null
  documentType: string | null
  letterUse: string | null
}) {
  const [view, setView] = useState<View>('split')
  const [filter, setFilter] = useState('')
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)

  const unknown = useMemo(() => unknownTokens(value, scope), [value, scope])
  const groups = useMemo(() => {
    const q = filter.trim().toLowerCase()
    const byGroup = new Map<string, NonNullable<TokenScope>['tokens']>()
    for (const token of scope?.tokens || []) {
      if (q && !token.key.includes(q) && !token.label.toLowerCase().includes(q)) continue
      byGroup.set(token.group, [...(byGroup.get(token.group) || []), token])
    }
    return Array.from(byGroup.entries())
  }, [scope, filter])

  const insert = (key: string) => {
    const el = textareaRef.current
    const text = `{{${key}}}`
    const start = el?.selectionStart ?? value.length
    const end = el?.selectionEnd ?? value.length
    onChange(value.slice(0, start) + text + value.slice(end))
    requestAnimationFrame(() => {
      if (!el) return
      el.focus()
      el.setSelectionRange(start + text.length, start + text.length)
    })
  }

  const viewButton = (v: View, label: string, Icon: typeof Eye) => (
    <button
      type="button"
      onClick={() => setView(v)}
      className={`inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium ${
        view === v ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700'
      }`}
    >
      <Icon className="h-3.5 w-3.5" /> {label}
    </button>
  )

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">Body</span>
        <div className="flex gap-1 rounded-lg bg-slate-100 p-1 text-xs">
          {viewButton('edit', 'Edit', PenLine)}
          {viewButton('split', 'Side by side', Columns2)}
          {viewButton('preview', 'Preview', Eye)}
        </div>
      </div>

      <div className={`grid gap-3 ${view === 'split' ? 'lg:grid-cols-2' : 'grid-cols-1'}`}>
        {view !== 'preview' && (
          <textarea
            ref={textareaRef}
            className={`${inputCls} min-h-[320px] font-mono text-xs leading-relaxed`}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder={'# Contingency Fee Agreement\n\nThis agreement is between {{client_name}} and {{firm_name}}…\n\n## Fees\n- The fee is …'}
            spellCheck
          />
        )}
        {view !== 'edit' && (
          <TemplatePreviewPane body={value} scope={scope} documentType={documentType} letterUse={letterUse} />
        )}
      </div>

      <p className="text-xs text-slate-400">
        Start a line with <code># </code>, <code>## </code> or <code>### </code> for headings and <code>- </code> for a
        bullet. Merge fields are filled from the case when the document is sent.
      </p>

      {unknown.length > 0 && (
        <div className="space-y-1.5 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900 ring-1 ring-amber-200">
          <p className="flex items-center gap-1.5 font-semibold">
            <AlertTriangle className="h-3.5 w-3.5" />
            {unknown.length === 1 ? 'This merge field is' : 'These merge fields are'} not recognized and would be sent as a blank
          </p>
          <ul className="space-y-1">
            {unknown.map((token) => {
              const suggestion = scope ? suggestToken(token, scope.tokens) : null
              return (
                <li key={token} className="flex flex-wrap items-center gap-2">
                  <code className="rounded bg-white px-1 ring-1 ring-amber-200">{`{{${token}}}`}</code>
                  {suggestion && (
                    <button
                      type="button"
                      className="font-medium text-indigo-700 underline-offset-2 hover:underline"
                      onClick={() => onChange(replaceToken(value, token, suggestion))}
                    >
                      Change to {`{{${suggestion}}}`}
                    </button>
                  )}
                </li>
              )
            })}
          </ul>
        </div>
      )}

      {scope && view !== 'preview' && (
        <div className="rounded-lg border border-slate-200 bg-white p-3">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Insert a merge field
            </span>
            <label className="relative">
              <Search className="pointer-events-none absolute left-2 top-1.5 h-3.5 w-3.5 text-slate-400" />
              <input
                className="w-48 rounded-md border border-slate-200 py-1 pl-7 pr-2 text-xs focus:border-indigo-500 focus:outline-none"
                placeholder="Find a field"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
            </label>
          </div>
          <div className="max-h-44 space-y-2 overflow-y-auto">
            {groups.map(([group, tokens]) => (
              <div key={group}>
                <p className="mb-1 text-[11px] font-medium text-slate-400">{group}</p>
                <div className="flex flex-wrap gap-1.5">
                  {tokens.map((token) => (
                    <button
                      key={token.key}
                      type="button"
                      onClick={() => insert(token.key)}
                      title={`{{${token.key}}} · e.g. ${token.sample}`}
                      className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-xs text-slate-700 hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-800"
                    >
                      {token.label}
                    </button>
                  ))}
                </div>
              </div>
            ))}
            {groups.length === 0 && <p className="text-xs text-slate-400">No field matches “{filter}”.</p>}
          </div>
        </div>
      )}
    </div>
  )
}
