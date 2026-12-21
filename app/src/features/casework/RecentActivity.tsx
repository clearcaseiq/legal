/**
 * The last few things that happened on the case. Renders straight away from
 * what the workspace already loaded, then swaps in the case change feed once
 * the page has painted, so the feed never delays the first render.
 */
import { useEffect, useState } from 'react'
import { getCaseChanges, type CaseChangeEvent } from '../../lib/api'

export type ActivityEntry = { date: string; title: string; by?: string | null }

const SHOWN = 6

function whenLabel(value: string) {
  const t = Date.parse(value)
  if (Number.isNaN(t)) return ''
  const days = Math.floor((Date.now() - t) / 86_400_000)
  if (days <= 0) return 'Today'
  if (days === 1) return 'Yesterday'
  if (days < 7) return `${days}d ago`
  return new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function fromChange(e: CaseChangeEvent): ActivityEntry {
  const title = e.summary?.trim() || e.action.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase())
  return { date: e.createdAt, title, by: e.actorLabel }
}

export default function RecentActivity({
  caseRef,
  loaded,
  onOpenAll,
}: {
  /** Assessment id; the change feed is keyed by it. */
  caseRef: string | null
  /** Events built from the case data already on the page. */
  loaded: ActivityEntry[]
  onOpenAll: () => void
}) {
  const [feed, setFeed] = useState<ActivityEntry[] | null>(null)

  useEffect(() => {
    if (!caseRef) return
    setFeed(null)
    const controller = new AbortController()
    const start = () =>
      getCaseChanges(caseRef, { signal: controller.signal })
        .then((events) => setFeed(events.map(fromChange)))
        .catch(() => undefined)
    const idle = (window as any).requestIdleCallback as ((cb: () => void, o?: { timeout: number }) => number) | undefined
    const handle = idle ? idle(start, { timeout: 1500 }) : window.setTimeout(start, 300)
    return () => {
      controller.abort()
      const cancelIdle = (window as any).cancelIdleCallback as ((h: number) => void) | undefined
      if (idle && cancelIdle) cancelIdle(handle)
      else window.clearTimeout(handle)
    }
  }, [caseRef])

  const entries = (feed && feed.length ? feed : loaded)
    .filter((e) => !Number.isNaN(Date.parse(e.date)))
    .sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
    .slice(0, SHOWN)

  return (
    <section aria-labelledby="recent-activity" className="rounded-xl border border-slate-200 bg-white p-4">
      <div className="flex items-center justify-between gap-2">
        <h3 id="recent-activity" className="text-sm font-semibold text-slate-900">
          Recent activity
        </h3>
        <button type="button" onClick={onOpenAll} className="text-xs font-semibold text-brand-700 hover:underline">
          All activity →
        </button>
      </div>
      {entries.length ? (
        <ol className="mt-2 space-y-2">
          {entries.map((e, i) => (
            <li key={`${e.date}-${i}`} className="flex gap-2.5 text-sm">
              <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-slate-300" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="truncate text-slate-800" title={e.title}>
                  {e.title}
                </p>
                <p className="text-xs text-slate-400">
                  {whenLabel(e.date)}
                  {e.by ? ` · ${e.by}` : ''}
                </p>
              </div>
            </li>
          ))}
        </ol>
      ) : (
        <p className="mt-2 text-sm text-slate-500">No activity yet.</p>
      )}
    </section>
  )
}
