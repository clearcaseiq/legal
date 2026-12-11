/**
 * A firm template's change history: who changed what and when, how each
 * version's wording differs from the current one, and restoring a version.
 */
import { useEffect, useMemo, useState } from 'react'
import { History, Loader2, RotateCcw, X } from 'lucide-react'
import {
  getFirmTemplateVersions,
  restoreFirmTemplateVersion,
  type FirmTemplate,
  type FirmTemplateVersion,
} from '../../lib/api'
import ModalPortal from '../../components/ModalPortal'
import ConfirmDialog from '../../components/ConfirmDialog'
import { lineDiff } from './templateBody'

function when(iso: string): string {
  return new Date(iso).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

export function TemplateHistoryDialog({
  template,
  canRestore,
  onClose,
  onRestored,
}: {
  template: FirmTemplate
  canRestore: boolean
  onClose: () => void
  onRestored: (template: FirmTemplate) => void
}) {
  const [versions, setVersions] = useState<FirmTemplateVersion[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [restoring, setRestoring] = useState(false)

  useEffect(() => {
    getFirmTemplateVersions(template.id)
      .then((list) => {
        setVersions(list)
        setSelectedId(list[1]?.id ?? list[0]?.id ?? null)
      })
      .catch(() => setError('The history could not be loaded.'))
  }, [template.id])

  const selected = versions?.find((v) => v.id === selectedId) || null
  const isCurrent = Boolean(selected && versions && selected.id === versions[0].id)
  const diff = useMemo(
    () => (selected ? lineDiff(selected.body || '', template.body || '') : []),
    [selected, template.body],
  )
  const changed = diff.some((line) => line.kind !== 'same')

  const restore = async () => {
    if (!selected) return
    setRestoring(true)
    setError(null)
    try {
      onRestored(await restoreFirmTemplateVersion(template.id, selected.id))
    } catch (e: any) {
      setError(e?.response?.data?.error || 'The version could not be restored.')
      setRestoring(false)
      setConfirming(false)
    }
  }

  return (
    <ModalPortal>
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" onClick={onClose}>
        <div
          className="flex h-[min(720px,calc(100vh-2rem))] w-full max-w-5xl flex-col rounded-2xl bg-white shadow-xl"
          role="dialog"
          aria-modal="true"
          aria-label="Template history"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
            <h3 className="flex items-center gap-2 text-base font-semibold text-slate-900">
              <History className="h-4 w-4 text-indigo-600" /> History · {template.name}
            </h3>
            <button type="button" onClick={onClose} className="rounded-md p-1 text-slate-400 hover:bg-slate-100" aria-label="Close">
              <X className="h-4 w-4" />
            </button>
          </div>

          {error && <div className="mx-5 mt-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700 ring-1 ring-rose-200">{error}</div>}

          <div className="flex min-h-0 flex-1">
            <ol className="w-72 shrink-0 overflow-y-auto border-r border-slate-100 p-2">
              {!versions && !error && (
                <li className="flex items-center gap-2 p-3 text-sm text-slate-500">
                  <Loader2 className="h-4 w-4 animate-spin" /> Loading…
                </li>
              )}
              {versions?.length === 0 && (
                <li className="p-3 text-sm text-slate-500">No changes recorded yet. History starts with the next save.</li>
              )}
              {versions?.map((v, i) => (
                <li key={v.id}>
                  <button
                    type="button"
                    onClick={() => setSelectedId(v.id)}
                    className={`w-full rounded-lg px-3 py-2 text-left ${
                      v.id === selectedId ? 'bg-indigo-50 ring-1 ring-indigo-200' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
                      <span className="font-semibold text-slate-700">Version {v.version}</span>
                      {i === 0 && <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">Current</span>}
                    </div>
                    <p className="mt-0.5 text-sm text-slate-800">{v.summary}</p>
                    <p className="mt-0.5 text-xs text-slate-400">
                      {v.createdByName ? `${v.createdByName} · ` : ''}
                      {when(v.createdAt)}
                    </p>
                    {v.sentCount > 0 && (
                      <p className="mt-0.5 text-xs font-medium text-violet-700">
                        Sent for signature {v.sentCount} time{v.sentCount === 1 ? '' : 's'}
                      </p>
                    )}
                  </button>
                </li>
              ))}
            </ol>

            <div className="flex min-w-0 flex-1 flex-col">
              {selected ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-5 py-3">
                    <p className="text-sm text-slate-600">
                      {isCurrent
                        ? 'This is the current version.'
                        : changed
                          ? `Wording changes from version ${selected.version} to now`
                          : `Version ${selected.version} has the same wording as now.`}
                      {selected.name !== template.name && !isCurrent ? ` · was named “${selected.name}”` : ''}
                    </p>
                    {canRestore && !isCurrent && (
                      <button
                        type="button"
                        onClick={() => setConfirming(true)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
                      >
                        <RotateCcw className="h-3.5 w-3.5" /> Restore version {selected.version}
                      </button>
                    )}
                  </div>
                  <div className="min-h-0 flex-1 overflow-auto px-5 py-3 font-mono text-xs leading-relaxed">
                    {(isCurrent || !changed ? (selected.body || '').split('\n').map((text) => ({ kind: 'same' as const, text })) : diff).map(
                      (line, i) => (
                        <div
                          key={i}
                          className={`whitespace-pre-wrap px-2 ${
                            line.kind === 'added'
                              ? 'bg-emerald-50 text-emerald-900'
                              : line.kind === 'removed'
                                ? 'bg-rose-50 text-rose-900 line-through decoration-rose-300'
                                : 'text-slate-700'
                          }`}
                        >
                          <span className="mr-2 select-none text-slate-400">
                            {line.kind === 'added' ? '+' : line.kind === 'removed' ? '−' : ' '}
                          </span>
                          {line.text || ' '}
                        </div>
                      ),
                    )}
                  </div>
                </>
              ) : (
                versions && versions.length > 0 && <p className="p-5 text-sm text-slate-500">Pick a version to see it.</p>
              )}
            </div>
          </div>
        </div>
      </div>
      <ConfirmDialog
        open={confirming}
        busy={restoring}
        title={`Restore version ${selected?.version ?? ''}?`}
        message={
          <>
            The template’s wording and settings go back to version {selected?.version}. The current version stays in the
            history, so this can be undone. The attached file is not changed.
          </>
        }
        confirmLabel="Restore"
        tone="default"
        onConfirm={restore}
        onCancel={() => setConfirming(false)}
      />
    </ModalPortal>
  )
}
