import { AlertTriangle, BookOpen, ExternalLink } from 'lucide-react'

export type SolAuthorityCite = {
  citation: string
  title?: string | null
  url?: string | null
  excerpt?: string | null
  source?: string | null
  effectiveDateNote?: string | null
  exceptions?: string[] | null
  lastVerified?: string | null
  attorneyReviewStatus?: 'pending' | 'approved' | 'rejected' | null
}

export type SolAuthorityStatus = {
  status: 'source_checked' | 'not_verified'
  attorneyReviewStatus: 'pending' | 'approved' | 'rejected' | null
  requiresAttorneyDeadlineVerification: boolean
  message: string | null
  deadlineNotice: string
}

/** Used when the authority lookup itself fails, so the UI never implies there is no deadline. */
export const SOL_AUTHORITY_UNAVAILABLE: SolAuthorityStatus = {
  status: 'not_verified',
  attorneyReviewStatus: null,
  requiresAttorneyDeadlineVerification: true,
  message: 'Legal authority not yet verified for this jurisdiction and claim type.',
  deadlineNotice: 'A filing deadline may still apply. An attorney must verify the deadline for this case.',
}

function sourceLabel(source?: string | null): string | null {
  if (!source) return null
  const s = source.toLowerCase()
  if (s.includes('leginfo') || s.includes('local') || s.includes('sol-authority')) return 'Statute'
  if (s.includes('docketx') || s.includes('statute') || s.includes('nysenate')) return 'Statute'
  if (s.includes('courtlistener') || s.includes('opinion') || s.includes('wcab')) return 'Case law'
  if (s.includes('ccr') || s.includes('regulation')) return 'Regulation'
  return source.replace(/_/g, ' ')
}

function AttorneyVerificationNotice({ authority, compact }: { authority: SolAuthorityStatus; compact: boolean }) {
  return (
    <div
      role="status"
      className={`flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 text-amber-950 ${
        compact ? 'px-2.5 py-2 text-[11px] leading-4' : 'px-3 py-2.5 text-sm'
      }`}
    >
      <AlertTriangle className={`mt-0.5 shrink-0 ${compact ? 'h-3 w-3' : 'h-4 w-4'}`} aria-hidden />
      <div>
        {authority.message ? <p className="font-semibold">{authority.message}</p> : null}
        <p>{authority.deadlineNotice}</p>
      </div>
    </div>
  )
}

/** Shared primary-authority list for public SOL tools and case coach. */
export default function SolAuthorityCitations({
  citations,
  authority,
  limit = 4,
  heading = 'Primary authority',
  variant = 'card',
}: {
  citations: SolAuthorityCite[]
  authority?: SolAuthorityStatus | null
  limit?: number
  heading?: string
  variant?: 'card' | 'compact'
}) {
  const items = citations.filter((c) => c?.citation).slice(0, limit)
  const compact = variant === 'compact'
  const flagged = Boolean(authority?.requiresAttorneyDeadlineVerification || authority?.status === 'not_verified')
  if (!items.length && !flagged) return null

  const reviewPending = items.some((c) => c.attorneyReviewStatus && c.attorneyReviewStatus !== 'approved')
  const lastVerified = items
    .map((c) => c.lastVerified)
    .filter((d): d is string => Boolean(d))
    .sort()[0]

  const list = items.length ? (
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
            {!compact && cite.effectiveDateNote ? (
              <p className="mt-0.5 pl-5 text-xs text-slate-400">{cite.effectiveDateNote}</p>
            ) : null}
            {!compact && cite.exceptions?.length ? (
              <ul className="mt-1 list-disc space-y-0.5 pl-9 text-xs text-slate-500">
                {cite.exceptions.slice(0, 3).map((exception) => (
                  <li key={exception}>{exception}</li>
                ))}
              </ul>
            ) : null}
          </li>
        )
      })}
    </ul>
  ) : null

  const reviewLine = items.length && (reviewPending || lastVerified) ? (
    <p className={compact ? 'mt-1 text-[10px] text-slate-500' : 'mt-1 text-xs text-slate-500'}>
      {reviewPending ? 'Checked against official text · Attorney review pending' : 'Attorney reviewed'}
      {lastVerified ? ` · Last verified ${lastVerified}` : ''}
    </p>
  ) : null

  const notice = flagged && authority ? <AttorneyVerificationNotice authority={authority} compact={compact} /> : null

  if (compact) {
    return (
      <div className="space-y-2">
        {list ? (
          <div className="rounded-lg bg-slate-50 px-3 py-2 ring-1 ring-inset ring-slate-100">
            {list}
            {reviewLine}
          </div>
        ) : null}
        {notice}
      </div>
    )
  }

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900/60">
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{heading}</p>
      {reviewLine}
      {list}
      {notice ? <div className="mt-3">{notice}</div> : null}
    </div>
  )
}
