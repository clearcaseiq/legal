/**
 * The case at a glance: recorded facts in plain sentences, then injury
 * severity, liability, medical expenses and economic damages. Every figure is
 * one the server already computed; nothing is re-derived here.
 */
import type { CaseCommandCenter, CaseIntelligence } from '../../lib/api'

type Overview = NonNullable<CaseCommandCenter['caseOverview']>

const SOURCE_LABEL: Record<string, string> = {
  documented: 'from bills',
  partially_documented: 'partly from bills',
  self_reported: 'client-reported',
}

function usd(n?: number | null) {
  return n != null ? `$${Math.round(n).toLocaleString()}` : '—'
}

function Fact({ label, value, sub }: { label: string; value: string; sub?: string | null }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{label}</dt>
      <dd className="mt-0.5 truncate text-sm font-semibold text-slate-900">{value}</dd>
      {sub ? <dd className="truncate text-xs text-slate-500">{sub}</dd> : null}
    </div>
  )
}

export default function CaseSnapshot({
  overview,
  liabilityLabel,
  intel,
}: {
  overview: Overview | null | undefined
  /** Command-center liability label, used until intelligence arrives. */
  liabilityLabel: string | null
  intel: CaseIntelligence | null
}) {
  const damages = overview?.damages
  const summary = intel?.summary
  const lines = overview?.factSummary ?? []
  return (
    <section aria-labelledby="case-snapshot" className="rounded-xl border border-slate-200 bg-white p-4">
      <h3 id="case-snapshot" className="text-sm font-semibold text-slate-900">
        Case snapshot
      </h3>
      {lines.length ? (
        <div className="mt-1.5 space-y-0.5 text-sm text-slate-700">
          {lines.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
      ) : null}
      <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3">
        <Fact label="Injury severity" value={summary ? summary.severity.label : '—'} sub={intel?.known.find((k) => k.key === 'injuries')?.value} />
        <Fact
          label="Liability"
          value={summary ? `${summary.liability.grade} (${summary.liability.score})` : liabilityLabel ?? '—'}
        />
        <Fact
          label="Medical expenses"
          value={usd(damages?.medicalCharges)}
          sub={
            damages?.medicalCharges != null
              ? [SOURCE_LABEL[damages.medicalChargesSource ?? ''] ?? null, damages.medicalPaid != null ? `${usd(damages.medicalPaid)} paid` : null]
                  .filter(Boolean)
                  .join(' · ')
              : null
          }
        />
        <Fact
          label="Economic damages"
          value={usd(damages?.economicTotal)}
          sub={damages?.wageLoss != null ? `incl. ${usd(damages.wageLoss)} wage loss` : null}
        />
      </dl>
    </section>
  )
}
