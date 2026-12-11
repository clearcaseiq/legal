/**
 * An attached Word template, read the way it is when sent: its merge fields
 * checked against the ones this template can use, and a filled preview.
 * The file can't be edited here, so problems are fixed in Word and re-uploaded.
 */
import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, FileText, Loader2 } from 'lucide-react'
import { getFirmTemplateWordText } from '../../lib/api'
import { TemplatePreviewPane } from './TemplateBodyEditor'
import { suggestToken, unknownTokens, usedTokens, type TokenScope } from './templateBody'

export function isWordFile(fileName: string | null | undefined, fileMime: string | null | undefined): boolean {
  return fileMime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' || /\.docx$/i.test(fileName || '')
}

export function WordTemplatePanel({
  templateId,
  fileKey,
  scope,
  documentType,
  letterUse,
}: {
  templateId: string
  /** Changes whenever the attached file does, so the text is read again. */
  fileKey: string
  scope: TokenScope | null
  documentType: string | null
  letterUse: string | null
}) {
  const [text, setText] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    let cancelled = false
    setText(null)
    setError(null)
    getFirmTemplateWordText(templateId)
      .then((t) => {
        if (!cancelled) setText(t)
      })
      .catch((e: any) => {
        if (!cancelled) setError(e?.response?.data?.error || 'The Word file could not be read.')
      })
    return () => {
      cancelled = true
    }
  }, [templateId, fileKey])

  const unknown = useMemo(() => (text ? unknownTokens(text, scope) : []), [text, scope])
  const used = useMemo(() => (text ? usedTokens(text) : []), [text])

  if (error) {
    return (
      <p className="mt-2 flex w-full items-center gap-1.5 text-xs text-rose-700">
        <AlertTriangle className="h-3.5 w-3.5" /> {error}
      </p>
    )
  }
  if (text === null) {
    return (
      <p className="mt-2 flex w-full items-center gap-1.5 text-xs text-slate-500">
        <Loader2 className="h-3.5 w-3.5 animate-spin" /> Reading the Word file…
      </p>
    )
  }

  return (
    <div className="mt-2 w-full space-y-2 border-t border-slate-100 pt-2">
      {unknown.length > 0 ? (
        <div className="space-y-1.5 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900 ring-1 ring-amber-200">
          <p className="flex items-center gap-1.5 font-semibold">
            <AlertTriangle className="h-3.5 w-3.5" />
            The Word file has {unknown.length === 1 ? 'a merge field' : 'merge fields'} that would be sent as a blank
          </p>
          <ul className="space-y-0.5">
            {unknown.map((token) => {
              const suggestion = scope ? suggestToken(token, scope.tokens) : null
              return (
                <li key={token}>
                  <code className="rounded bg-white px-1 ring-1 ring-amber-200">{`{{${token}}}`}</code>
                  {suggestion && <> · did you mean <code>{`{{${suggestion}}}`}</code>?</>}
                </li>
              )
            })}
          </ul>
          <p>Correct {unknown.length === 1 ? 'it' : 'them'} in Word, then use Replace file to upload it again.</p>
        </div>
      ) : used.length > 0 ? (
        <p className="flex items-center gap-1.5 text-xs text-emerald-700">
          <CheckCircle2 className="h-3.5 w-3.5" /> All {used.length} merge field{used.length === 1 ? '' : 's'} in the Word file
          are recognized.
        </p>
      ) : (
        <p className="text-xs text-slate-500">
          No merge fields found in the Word file.
          {documentType ? ' A "Key terms" page with the case details goes in front of it when sent.' : ''}
        </p>
      )}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1 text-xs font-medium text-indigo-700 hover:text-indigo-800"
      >
        {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        <FileText className="h-3.5 w-3.5" /> {open ? 'Hide' : 'Preview'} the Word file as it will be sent
      </button>
      {open && (
        <TemplatePreviewPane
          body={text}
          scope={scope}
          documentType={documentType}
          letterUse={letterUse}
          emptyText="The Word file has no text."
          className="max-h-[480px]"
        />
      )}
    </div>
  )
}
