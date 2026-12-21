/**
 * Everything behind the Overview's headline numbers: case strength, the
 * confidence and readiness breakdowns, how the value was modeled, every
 * readiness gap, case health with its saved trend, and the attorney's review
 * of the AI assessment. Closed by default; its children mount only when it is
 * opened, so the review panel's request stays off the first paint.
 */
import { useState, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import type { CaseCommandCenter } from '../../lib/api'
import CaseHealthCard, { type CaseHealth } from './CaseHealthCard'
import { CaseReadinessDetail, KnownFactChips, type CaseIntelligenceState } from './CaseIntelligencePanel'

function usd(n?: number | null) {
  return n ? `$${Math.round(n).toLocaleString()}` : '—'
}

function Score({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-lg bg-slate-50 px-3 py-2 ring-1 ring-inset ring-slate-200">
      <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">{label}</p>
      <p className="mt-0.5 text-sm font-bold text-slate-900">{value}</p>
      {sub ? <p className="text-[11px] text-slate-500">{sub}</p> : null}
    </div>
  )
}

export default function DetailedAssessment({
  leadId,
  cc,
  intel,
  health,
  onHealthSaved,
  canSaveHealth,
  onGoSection,
  children,
}: {
  leadId: string
  cc: CaseCommandCenter | null
  intel: CaseIntelligenceState
  health: CaseHealth | null
  onHealthSaved: (health: CaseHealth) => void
  canSaveHealth: boolean
  onGoSection: (section: string) => void
  /** The attorney's review of the AI assessment. */
  children?: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const summary = intel.intel?.summary

  return (
    <section className="rounded-xl border border-slate-200 bg-white">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left"
      >
        <span className="text-sm font-semibold text-slate-900">Detailed assessment</span>
        <ChevronDown className={`h-4 w-4 text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open ? (
        <div className="space-y-4 border-t border-slate-100 px-4 py-4">
          {summary ? (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Score label="Case strength" value={String(summary.caseStrength)} />
              <Score label="Liability" value={`${summary.liability.grade} (${summary.liability.score})`} />
              <Score label="Severity" value={`${summary.severity.label} (${summary.severity.score})`} />
              {summary.documentation ? (
                <Score label="Documentation" value={`${summary.documentation.grade} (${summary.documentation.score})`} />
              ) : null}
            </div>
          ) : null}

          {cc ? (
            <div>
              <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">How the value was modeled</h4>
              <p className="mt-1 text-sm text-slate-700">
                {usd(cc.valueStory.low)} – {usd(cc.valueStory.high)}, centered on {usd(cc.valueStory.median)}. {cc.valueStory.detail}
              </p>
              {summary?.economic ? (
                <p className="mt-1 text-xs text-slate-500">
                  Modeled economic damages: medical {usd(summary.economic.medicalBills)}, future medical {usd(summary.economic.futureMedical)}, lost wages{' '}
                  {usd(summary.economic.lostWages)}.
                </p>
              ) : null}
              <ul className="mt-2 space-y-1 text-xs text-slate-600">
                {cc.sources.map((s) => (
                  <li key={s.label}>
                    <span className="font-semibold text-slate-700">{s.label}:</span> {s.detail}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {cc?.readiness.factors.length ? (
            <div>
              <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Readiness {cc.readiness.score}/100 · {cc.readiness.label}
              </h4>
              <ul className="mt-1 grid gap-1 text-xs text-slate-600 sm:grid-cols-2">
                {cc.readiness.factors.map((f) => (
                  <li key={f.key}>
                    {f.label}: {f.points}/{f.max}
                    {f.basis !== 'documented' ? <span className="text-slate-400"> · {f.basis.replace('_', ' ')}</span> : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <CaseReadinessDetail state={intel} onGoSection={onGoSection} />

          {health ? <CaseHealthCard leadId={leadId} health={health} canSave={canSaveHealth} onSaved={onHealthSaved} /> : null}

          {intel.intel ? (
            <div>
              <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Collected at intake</h4>
              <div className="mt-1.5">
                <KnownFactChips intel={intel.intel} />
              </div>
            </div>
          ) : null}

          {children}
        </div>
      ) : null}
    </section>
  )
}
