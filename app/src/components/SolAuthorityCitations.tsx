import { BookOpen, ExternalLink } from 'lucide-react'

export type SolAuthorityCite = {
  citation: string
  title?: string | null
  url?: string | null
  excerpt?: string | null
  source?: string | null
}

function sourceLabel(source?: string | null): string | null {
  if (!source) return null
  const s = source.toLowerCase()
  if (s.includes('leginfo') || s.includes('local') || s.includes('sol-authority')) return 'Statute'
  if (s.includes('docketx') || s.includes('statute')) return 'Statute'
  if (s.includes('courtlistener') || s.includes('opinion') || s.includes('wcab')) return 'Case law'
  if (s.includes('ccr') || s.includes('regulation')) return 'Regulation'
  return source.replace(/_/g, ' ')
}

/** Shared primary-authority list for public SOL tools and case coach. */
export default function SolAuthorityCitations({
  citations,
  limit = 4,
  heading = 'Primary authority',
  variant = 'card',
}: {
  citations: SolAuthorityCite[]
  limit?: number
  heading?: string
  variant?: 'card' | 'compact'
}) {
  const items = citations.filter((c) => c?.citation).slice(0, limit)
  if (!items.length) return null

  const compact = variant === 'compact'
  const list = (
    <ul className={compact ? 'mt-2 space-y-1.5' : 'mt-2 space-y-3'}>
      {items.map((cite) => {
        const label = sourceLabel(cite.source)
        return (
          <li
            key={`${cite.citation}:${cite.url || ''}`}
            className={compact ? 'text-[11px] leading-4 text-slate-600' : 'text-sm text-slate-700 dark:text-slate-300'}
          >
            <span
              className={`inline-flex items-start gap-1.5 font-semibold ${
                compact ? 'text-slate-800' : 'text-slate-900 dark:text-slate-100'
              }`}
            >
              <BookOpen className={`mt-0.5 shrink-0 text-brand-600 ${compact ? 'h-3 w-3' : 'h-3.5 w-3.5'}`} aria-hidden />
              {cite.url ? (
                <a
                  href={cite.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-brand-700 underline-offset-2 hover:underline"
                >
                  {cite.citation}
                  <ExternalLink className="h-3 w-3" aria-hidden />
                </a>
              ) : (
                <span>{cite.citation}</span>
              )}
              {label ? (
                <span className="font-medium text-slate-500">· {label}</span>
              ) : null}
            </span>
            {!compact && cite.title && cite.title !== cite.citation ? (
              <p className="mt-0.5 pl-5 text-xs text-slate-500">{cite.title}</p>
            ) : null}
            {cite.excerpt ? (
              <p
                className={`mt-0.5 text-slate-500 ${compact ? 'pl-4 line-clamp-2' : 'pl-5 text-xs leading-5 line-clamp-3'}`}
              >
                {cite.excerpt}
              </p>
            ) : null}
          </li>
        )
      })}
    </ul>
  )

  if (compact) {
    return (
      <div className="rounded-lg bg-slate-50 px-3 py-2 ring-1 ring-inset ring-slate-100">
        {list}
      </div>
    )
  }

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900/60">
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{heading}</p>
      {list}
    </div>
  )
}
