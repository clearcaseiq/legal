import type { CaseIndicator } from '../lib/api'

const SOURCE_STYLES: Record<CaseIndicator['source'], string> = {
  verified: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  uploaded_unverified: 'bg-sky-50 text-sky-700 ring-sky-200',
  self_reported: 'bg-amber-50 text-amber-800 ring-amber-200',
  missing: 'bg-slate-100 text-slate-600 ring-slate-200',
  withheld: 'bg-slate-50 text-slate-500 ring-slate-200',
}

/** Case facts with their source, in place of model percentages. */
export default function CaseIndicatorList({ indicators, loading }: { indicators: CaseIndicator[]; loading?: boolean }) {
  if (loading) return <p className="text-sm text-slate-500">Loading case facts…</p>
  if (indicators.length === 0) return <p className="text-sm text-slate-500">Case facts are not available for this case yet.</p>
  return (
    <dl className="divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white">
      {indicators.map((item) => (
        <div key={item.key} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
          <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">{item.label}</dt>
          <dd className="flex items-center gap-2 text-sm text-slate-900">
            <span className={item.attention ? 'font-semibold text-amber-800' : undefined}>{item.value}</span>
            {item.sourceLabel && (
              <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ${SOURCE_STYLES[item.source]}`}>{item.sourceLabel}</span>
            )}
          </dd>
        </div>
      ))}
    </dl>
  )
}
