/**
 * The attorney half of the Super Demand: readiness, valuation, weaknesses,
 * statement confidence, the quality check, and the approval gate that has to
 * be signed before the letter can be finalized. Nothing here goes to the
 * carrier.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { AlertTriangle, CheckCircle2, ChevronDown, ExternalLink, FileText, Gauge, Loader2, ShieldCheck, XCircle } from 'lucide-react'
import {
  getLeadDemandIntelligence,
  updateLeadDemandApprovalGate,
  type DemandConfidenceLevel,
  type DemandIntelligence,
  type DemandLetter,
  type DemandRelease,
  type DemandSource,
} from '../../lib/api'
import { openEvidenceFile } from '../../lib/evidenceFileUrl'

/** The sources a line of the letter cites: "(Ex. 3, p. 4)", "(Ex. 3)" or "See Exhibits 1, 2". */
export function sourcesCitedOn(line: string, sources: DemandSource[]): DemandSource[] {
  const hits: DemandSource[] = []
  const add = (s: DemandSource | undefined) => {
    if (s && !hits.includes(s)) hits.push(s)
  }
  for (const m of line.matchAll(/\bEx\. (\d+)(?:, p\. (\d+))?/g)) {
    const exhibit = Number(m[1])
    const page = m[2] ? Number(m[2]) : null
    const lines = sources.filter((s) => s.kind !== 'exhibit' && s.exhibit === exhibit && s.page === page)
    if (lines.length) lines.forEach(add)
    else add(sources.find((s) => s.kind === 'exhibit' && s.exhibit === exhibit))
  }
  for (const m of line.matchAll(/See Exhibits? ([\d,\s\u2013-]+)/g)) {
    for (const part of m[1].split(',')) {
      const [a, b] = part.trim().split(/[\u2013-]/).map((x) => Number(x))
      if (!Number.isFinite(a)) continue
      for (let n = a; n <= (Number.isFinite(b) ? b : a); n += 1) add(sources.find((s) => s.kind === 'exhibit' && s.exhibit === n))
    }
  }
  return hits
}

function SourceCard({ source, highlight }: { source: DemandSource; highlight?: boolean }) {
  return (
    <li className={`rounded-lg border p-2 text-xs ${highlight ? 'border-brand-200 bg-brand-50/60' : 'border-slate-100'}`}>
      <div className="flex items-start gap-2">
        <FileText className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-slate-800">{source.ref}</p>
          <p className="text-slate-600">{source.label}</p>
          {source.quote ? (
            <blockquote className="mt-1 border-l-2 border-brand-200 pl-2 italic text-slate-500">“{source.quote}”</blockquote>
          ) : null}
        </div>
        {source.fileUrl ? (
          <button
            type="button"
            onClick={() => void openEvidenceFile(source.fileUrl as string, { page: source.page })}
            className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 font-semibold text-brand-700 hover:bg-brand-100"
            title={source.page ? `Open page ${source.page}` : 'Open the document'}
          >
            <ExternalLink className="h-3 w-3" />
            {source.page ? `p. ${source.page}` : 'Open'}
          </button>
        ) : null}
      </div>
    </li>
  )
}

const money = (n: number | null | undefined) => (n == null ? '\u2014' : `$${Math.round(n).toLocaleString('en-US')}`)

/** How complete the case record is. Never a release signal: that is `release`. */
const BAND: Record<DemandIntelligence['readiness']['band'], { label: string; tone: string; bar: string }> = {
  ready: { label: 'Well prepared', tone: 'text-emerald-700', bar: 'bg-emerald-500' },
  nearly_ready: { label: 'Mostly prepared', tone: 'text-sky-700', bar: 'bg-sky-500' },
  needs_work: { label: 'Needs work', tone: 'text-amber-700', bar: 'bg-amber-500' },
  not_ready: { label: 'Thin record', tone: 'text-rose-700', bar: 'bg-rose-500' },
}

const RELEASE: Record<NonNullable<DemandRelease['state']>, { label: string; tone: string }> = {
  blocked: { label: 'Release blocked', tone: 'border-rose-200 bg-rose-50 text-rose-800' },
  ready_to_finalize: { label: 'Cleared to finalize', tone: 'border-emerald-200 bg-emerald-50 text-emerald-800' },
  ready_to_send: { label: 'Cleared to send', tone: 'border-emerald-200 bg-emerald-50 text-emerald-800' },
  sent: { label: 'Sent', tone: 'border-slate-200 bg-slate-50 text-slate-700' },
}

export function ReleaseStatus({ release }: { release: DemandRelease | null | undefined }) {
  if (!release) return null
  // Never a cleared label without the server's ok, whatever state it reports.
  const state = release.state === 'sent' ? 'sent' : !release.ok ? 'blocked' : release.state ?? 'ready_to_finalize'
  const view = RELEASE[state]
  const blockers = release.blockers?.map((b) => b.message) ?? release.reasons
  return (
    <div className={`rounded-lg border px-3 py-2 text-xs ${view.tone}`} data-testid="demand-release-status" data-state={state}>
      <p className="flex items-center gap-1.5 font-semibold">
        {state === 'blocked' ? <XCircle className="h-3.5 w-3.5" /> : <ShieldCheck className="h-3.5 w-3.5" />}
        {view.label}
      </p>
      {state === 'blocked' && blockers.length ? (
        <ul className="mt-1 list-disc space-y-0.5 pl-5">
          {blockers.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

const CONFIDENCE: Record<DemandConfidenceLevel, { label: string; dot: string; chip: string }> = {
  green: { label: 'Green', dot: 'bg-emerald-500', chip: 'bg-emerald-50 text-emerald-700' },
  yellow: { label: 'Yellow', dot: 'bg-yellow-400', chip: 'bg-yellow-50 text-yellow-800' },
  orange: { label: 'Orange', dot: 'bg-orange-500', chip: 'bg-orange-50 text-orange-700' },
  red: { label: 'Red', dot: 'bg-rose-600', chip: 'bg-rose-50 text-rose-700' },
}

const POSITION: Record<DemandIntelligence['valuation']['position'], string> = {
  below_range: 'Below the model range',
  in_range: 'Within a defensible range',
  above_range: 'Well above the model range',
  unknown: 'No model range to compare',
}

function Section({
  title,
  badge,
  defaultOpen = true,
  id,
  children,
}: {
  title: string
  badge?: ReactNode
  defaultOpen?: boolean
  id?: string
  children: ReactNode
}) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <div id={id} className="scroll-mt-24 border-t border-slate-100">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-2 px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 hover:bg-slate-50"
      >
        <span className="flex-1">{title}</span>
        {badge}
        <ChevronDown className={`h-3.5 w-3.5 transition ${open ? 'rotate-180' : ''}`} />
      </button>
      {open ? <div className="px-4 pb-3">{children}</div> : null}
    </div>
  )
}

function StatusIcon({ status }: { status: 'pass' | 'warn' | 'fail' }) {
  if (status === 'pass') return <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
  if (status === 'warn') return <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" />
  return <XCircle className="h-4 w-4 shrink-0 text-rose-600" />
}

export default function DemandIntelligencePanel({
  leadId,
  letter,
  readOnly,
  onLetterUpdated,
  cursorLine = '',
  refreshKey,
  onReadiness,
}: {
  leadId: string
  letter: DemandLetter
  readOnly: boolean
  onLetterUpdated: (letter: DemandLetter) => void
  /** How complete the case record is, for the workspace's status summary. */
  onReadiness?: (readiness: DemandIntelligence['readiness'] | null) => void
  /** The editor line the cursor is on, so its citations can be shown beside it. */
  cursorLine?: string
  /** Changes when something outside the letter (an audit, an approval) may have changed release. */
  refreshKey?: string | number | null
}) {
  const [intel, setIntel] = useState<DemandIntelligence | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [savingKey, setSavingKey] = useState<string | null>(null)
  const [gateError, setGateError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const next = await getLeadDemandIntelligence(leadId, letter.id)
      setIntel(next)
      onReadiness?.(next.readiness)
    } catch {
      onReadiness?.(null)
      setError('Could not analyze this demand.')
    } finally {
      setLoading(false)
    }
  }, [leadId, letter.id, onReadiness])

  useEffect(() => {
    load()
  }, [load, letter.currentVersion, letter.status, refreshKey])

  // The analysis's gate knows which signatures the case has since invalidated; the letter's does not.
  const gate = intel?.approvalGate ?? letter.approvalGate ?? null
  const sources = useMemo(() => intel?.sources ?? [], [intel])
  const onLine = useMemo(() => sourcesCitedOn(cursorLine, sources), [cursorLine, sources])
  const pageSources = sources.filter((s) => s.kind !== 'exhibit')

  const toggle = async (key: string, checked: boolean) => {
    setSavingKey(key)
    try {
      onLetterUpdated(await updateLeadDemandApprovalGate(leadId, letter.id, { [key]: checked }))
      setGateError(null)
    } catch (err: any) {
      setGateError(err?.response?.data?.error || 'Could not save the approval.')
    } finally {
      setSavingKey(null)
      void load()
    }
  }

  if (loading && !intel) {
    return (
      <div className="flex items-center gap-2 rounded-2xl border border-slate-200 bg-white px-4 py-6 text-sm text-slate-500">
        <Loader2 className="h-4 w-4 animate-spin" />
        Analyzing the demand…
      </div>
    )
  }
  if (!intel) {
    return (
      <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
        {error || 'Demand Intelligence is unavailable.'}{' '}
        <button type="button" onClick={load} className="font-semibold underline">
          Retry
        </button>
      </div>
    )
  }

  const band = BAND[intel.readiness.band]
  const v = intel.valuation
  const confidenceCounts = intel.statementConfidence.reduce<Record<string, number>>((acc, s) => {
    acc[s.level] = (acc[s.level] || 0) + 1
    return acc
  }, {})
  const qualityFails = intel.qualityCheck.filter((c) => c.status === 'fail').length
  const qualityWarns = intel.qualityCheck.filter((c) => c.status === 'warn').length

  return (
    <div className="rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className="flex items-start gap-3 px-4 py-3.5">
        <Gauge className="mt-0.5 h-5 w-5 shrink-0 text-brand-600" />
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold text-slate-900">Demand Intelligence</h3>
          <p className="text-xs text-slate-500">Attorney workbench. Never included in the carrier letter.</p>
        </div>
        {loading ? <Loader2 className="h-4 w-4 animate-spin text-slate-400" /> : null}
      </div>
      {intel.release ? (
        <div className="px-4 pb-3">
          <ReleaseStatus release={intel.release} />
        </div>
      ) : null}

      <Section
        title="Sources"
        badge={
          pageSources.length ? (
            <span className="rounded-full bg-brand-50 px-1.5 text-[11px] font-semibold text-brand-700">{pageSources.length} pages</span>
          ) : null
        }
      >
        {onLine.length ? (
          <>
            <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-brand-700">Cited on this line</p>
            <ul className="space-y-1.5">
              {onLine.map((s) => (
                <SourceCard key={`${s.kind}-${s.ref}-${s.label}`} source={s} highlight />
              ))}
            </ul>
          </>
        ) : (
          <p className="text-xs text-slate-500">
            Put the cursor on a line of the letter that cites a page, such as “(Ex. 3, p. 4)”, to check it against its source here.
          </p>
        )}
        {pageSources.length === 0 ? (
          <p className="mt-2 text-[11px] text-slate-400">
            No line cites a page yet. Accept the visits and charges found in the records on the Medical and Damages tabs, then
            redraft.
          </p>
        ) : (
          <details className="mt-2">
            <summary className="cursor-pointer text-[11px] font-medium text-slate-500 hover:text-slate-700">
              All page citations ({pageSources.length})
            </summary>
            <ul className="mt-1.5 space-y-1.5">
              {pageSources.map((s) => (
                <SourceCard key={`${s.kind}-${s.ref}-${s.label}`} source={s} />
              ))}
            </ul>
          </details>
        )}
      </Section>

      <Section
        title="Case preparation"
        defaultOpen={false}
        badge={
          <span className={`text-xs font-bold normal-case tracking-normal ${band.tone}`}>
            {intel.readiness.score}% · {band.label}
          </span>
        }
      >
        <div className="flex items-baseline gap-2">
          <span className={`text-2xl font-bold ${band.tone}`}>{intel.readiness.score}%</span>
          <span className={`text-sm font-semibold ${band.tone}`}>{band.label}</span>
        </div>
        <p className="mt-1 text-[11px] text-slate-400">
          How complete the case record is. It does not authorize release; the release status above does.
        </p>
        <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-100">
          <div className={`h-full ${band.bar}`} style={{ width: `${Math.max(2, intel.readiness.score)}%` }} />
        </div>
        <ul className="mt-3 space-y-1.5">
          {intel.readiness.factors.map((f) => (
            <li key={f.key} className="text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-slate-700">{f.label}</span>
                <span className="tabular-nums text-slate-500">
                  {f.score}/{f.max}
                </span>
              </div>
              <p className="text-slate-400">{f.note}</p>
            </li>
          ))}
        </ul>
      </Section>

      <Section
        title="Valuation"
        defaultOpen={false}
        badge={<span className="text-xs font-semibold normal-case tracking-normal text-slate-700">{money(v.expected)}</span>}
      >
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
          <dt className="text-slate-500">Low (25th pct)</dt>
          <dd className="text-right tabular-nums text-slate-800">{money(v.p25)}</dd>
          <dt className="text-slate-500">Expected</dt>
          <dd className="text-right font-semibold tabular-nums text-slate-900">{money(v.expected)}</dd>
          <dt className="text-slate-500">High (75th pct)</dt>
          <dd className="text-right tabular-nums text-slate-800">{money(v.p75)}</dd>
          <dt className="mt-1.5 text-slate-500">Economic damages</dt>
          <dd className="mt-1.5 text-right tabular-nums text-slate-800">{money(v.specials)}</dd>
          <dt className="text-slate-500" title="The demand less economic damages. Not a documented figure, and not printed in the letter.">
            Demand above economic
          </dt>
          <dd className="text-right tabular-nums text-slate-800">{money(v.general)}</dd>
          <dt className="text-slate-500">Demand</dt>
          <dd className="text-right font-semibold tabular-nums text-slate-900">{money(v.demand)}</dd>
          <dt className="text-slate-500">Current carrier offer</dt>
          <dd className="text-right tabular-nums text-slate-800">{money(v.currentOffer)}</dd>
        </dl>
        <div className="mt-2 space-y-0.5 text-xs text-slate-500">
          <p>{POSITION[v.position]}{v.source === 'analysis' ? ' (from the case analysis)' : ''}.</p>
          {v.demandToExpected != null ? <p>Demand is {v.demandToExpected}× the expected value.</p> : null}
          {v.demandMultipleOfSpecials != null ? <p>Demand is {v.demandMultipleOfSpecials}× economic damages.</p> : null}
          {v.offerToDemand != null ? <p>The current offer is {Math.round(v.offerToDemand * 100)}% of the demand.</p> : null}
        </div>
      </Section>

      <Section
        title="Weaknesses"
        defaultOpen={intel.weaknesses.some((w) => w.severity === 'high')}
        badge={
          intel.weaknesses.length ? (
            <span className="rounded-full bg-amber-50 px-1.5 text-[11px] font-semibold text-amber-700">{intel.weaknesses.length}</span>
          ) : null
        }
      >
        {intel.weaknesses.length === 0 ? (
          <p className="text-xs text-slate-500">No weaknesses detected in the record.</p>
        ) : (
          <ul className="space-y-2">
            {intel.weaknesses.map((w) => (
              <li key={w.key} className="rounded-lg border border-slate-100 p-2 text-xs">
                <div className="flex items-center gap-1.5">
                  <span
                    className={`rounded px-1 text-[10px] font-bold uppercase ${
                      w.severity === 'high' ? 'bg-rose-50 text-rose-700' : w.severity === 'medium' ? 'bg-amber-50 text-amber-700' : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    {w.severity}
                  </span>
                  <span className="font-semibold text-slate-800">{w.title}</span>
                </div>
                <p className="mt-1 text-slate-500">{w.detail}</p>
                <p className="mt-1 text-slate-700">
                  <span className="font-semibold">Fix: </span>
                  {w.mitigation}
                </p>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section
        title="Statement confidence"
        defaultOpen={false}
        badge={
          <span className="flex items-center gap-1">
            {(['green', 'yellow', 'orange', 'red'] as const).map((level) =>
              confidenceCounts[level] ? (
                <span key={level} className={`rounded-full px-1.5 text-[11px] font-semibold ${CONFIDENCE[level].chip}`}>
                  {confidenceCounts[level]}
                </span>
              ) : null,
            )}
          </span>
        }
      >
        <p className="mb-2 text-[11px] text-slate-400">
          Green: every line cites a record page, or the fact is backed by an enclosed document. Yellow: entered on the case.
          Orange: claimant-reported only. Red: unsupported.
        </p>
        <ul className="space-y-1.5">
          {intel.statementConfidence.map((s) => (
            <li key={s.key} className="flex items-start gap-2 text-xs">
              <span className={`mt-1 h-2.5 w-2.5 shrink-0 rounded-full ${CONFIDENCE[s.level].dot}`} title={CONFIDENCE[s.level].label} />
              <div className="min-w-0">
                <p className="font-medium text-slate-800">{s.statement}</p>
                <p className="text-slate-400">
                  {s.section} · {s.basis}
                </p>
              </div>
            </li>
          ))}
        </ul>
      </Section>

      <Section
        title="Demand quality check"
        defaultOpen={qualityFails > 0}
        badge={
          qualityFails || qualityWarns ? (
            <span className={`text-[11px] font-semibold ${qualityFails ? 'text-rose-600' : 'text-amber-600'}`}>
              {qualityFails ? `${qualityFails} fail` : ''}
              {qualityFails && qualityWarns ? ' · ' : ''}
              {qualityWarns ? `${qualityWarns} warn` : ''}
            </span>
          ) : (
            <span className="text-[11px] font-semibold text-emerald-600">All pass</span>
          )
        }
      >
        <ul className="space-y-2">
          {intel.qualityCheck.map((c) => (
            <li key={c.key} className="text-xs">
              <div className="flex items-start gap-2">
                <StatusIcon status={c.status} />
                <div className="min-w-0">
                  <p className="font-semibold text-slate-800">{c.label}</p>
                  <p className="text-slate-500">{c.detail}</p>
                  {c.items?.length ? (
                    <ul className="mt-1 list-disc space-y-0.5 pl-4 text-slate-500">
                      {c.items.slice(0, 8).map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              </div>
            </li>
          ))}
        </ul>
      </Section>

      {gate ? (
        <Section
          id="demand-approval-gate"
          title="Attorney approval gate"
          badge={
            gate.complete ? (
              <ShieldCheck className="h-4 w-4 text-emerald-600" />
            ) : (
              <span className="text-[11px] font-semibold text-slate-500">
                {gate.items.filter((i) => i.checked).length}/{gate.items.length}
              </span>
            )
          }
        >
          {gate.stale ? (
            <p className="mb-2 rounded-lg bg-amber-50 px-2 py-1.5 text-xs text-amber-800">
              The letter changed after it was approved (signed on version {gate.signedVersion}). Review and approve the current
              version again.
            </p>
          ) : null}
          {qualityFails > 0 && !readOnly ? (
            <p className="mb-2 rounded-lg bg-rose-50 px-2 py-1.5 text-xs text-rose-700">
              The quality check has {qualityFails} failing item{qualityFails === 1 ? '' : 's'}. Resolve them before you approve.
            </p>
          ) : null}
          <ul className="space-y-1.5">
            {gate.items.map((item) => {
              // Unchecking is always allowed; signing waits for the findings it vouches for.
              const blocked = !item.checked && item.signable === false
              return (
                <li key={item.key}>
                  <label className={`flex items-start gap-2 text-xs ${blocked ? 'text-slate-400' : 'text-slate-700'}`}>
                    <input
                      type="checkbox"
                      checked={item.checked}
                      disabled={readOnly || savingKey != null || blocked}
                      onChange={(e) => toggle(item.key, e.target.checked)}
                      className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
                    />
                    <span>
                      {item.label}
                      {item.checked && item.checkedByName ? (
                        <span className="block text-[11px] text-slate-400">Signed by {item.checkedByName}</span>
                      ) : null}
                      {item.invalidated ? (
                        <span className="block text-[11px] text-amber-700">The case changed after this was signed. Review and sign again.</span>
                      ) : null}
                      {blocked && item.blockedReason ? (
                        <span className="block text-[11px] text-rose-600">{item.blockedReason}</span>
                      ) : null}
                    </span>
                  </label>
                </li>
              )
            })}
          </ul>
          {gateError ? <p className="mt-2 text-xs text-rose-600">{gateError}</p> : null}
          <p className="mt-2 text-[11px] text-slate-400">
            {gate.complete
              ? 'Every attestation is signed for this version. Release still depends on the release status above.'
              : 'Every item must be signed before the letter can be finalized.'}
          </p>
        </Section>
      ) : null}

      {error ? <p className="border-t border-slate-100 px-4 py-2 text-xs text-rose-600">{error}</p> : null}
    </div>
  )
}
