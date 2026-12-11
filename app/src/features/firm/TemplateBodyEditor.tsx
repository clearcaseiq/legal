/**
 * Body editor for firm templates: the text, a palette of the merge fields this
 * template can use, warnings for fields that would be sent as blanks, and a
 * preview of the filled document with sample values.
 */
import { useMemo, useRef, useState } from 'react'
import { AlertTriangle, Columns2, Eye, PenLine, Search } from 'lucide-react'
import {
  previewBlocks,
  replaceToken,
  suggestToken,
  unknownTokens,
  type PreviewPart,
  type TokenScope,
} from './templateBody'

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
        ) : (
          <span key={i} className="rounded bg-amber-100 px-0.5 text-amber-900" title="Sent as a blank">
            __________
          </span>
        ),
      )}
    </>
  )
}

function Preview({ body, scope }: { body: string; scope: TokenScope | null }) {
  const blocks = useMemo(() => previewBlocks(body, scope), [body, scope])
  if (!body.trim()) {
    return <p className="text-sm text-slate-400">The filled document appears here as you type.</p>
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

export function TemplateBodyEditor({
  value,
  onChange,
  scope,
}: {
  value: string
  onChange: (next: string) => void
  /** Null while the catalog loads, or if it failed: no palette and no warnings then. */
  scope: TokenScope | null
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
          <div className="min-h-[320px] overflow-auto rounded-lg border border-slate-200 bg-white px-6 py-5 shadow-inner">
            <p className="mb-3 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
              Preview with sample client data
            </p>
            <Preview body={value} scope={scope} />
          </div>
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
