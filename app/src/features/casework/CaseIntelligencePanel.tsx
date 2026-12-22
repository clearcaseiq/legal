/**
 * Case Intelligence panel — renders at the top of the case Overview tab.
 * Driven by the deterministic Case Intelligence engine:
 *   1. AI Case Summary + Already Known ✓
 *   2. AI Case Readiness (impact counts, top three gaps, links to where each is worked)
 */
import LegalVerificationNotice from '../../components/LegalVerificationNotice'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Sparkles,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  FileText,
  UserPlus,
  Send,
  CalendarClock,
  RefreshCw,
  ChevronDown,
} from 'lucide-react'
import {
  getCaseIntelligence,
  runCaseIntelligenceGapAction,
  setCaseIntelligenceGapState,
  type CaseGapOverrideState,
  type CaseGapStatus,
  type CaseIntelligence,
  type CaseIntelligenceGap,
  type CaseIntelligenceGapAction,
  type CaseReadiness,
} from '../../lib/api'

const ACTION_META: Record<CaseIntelligenceGapAction, { label: string; Icon: React.ComponentType<{ className?: string }> }> = {
  request_from_client: { label: 'Request from client', Icon: Send },
  assign_paralegal: { label: 'Assign to paralegal', Icon: UserPlus },
  generate_doc_request: { label: 'Document request', Icon: FileText },
  schedule_followup: { label: 'Schedule follow-up', Icon: CalendarClock },
}

const IMPACT_CHIP: Record<string, string> = {
  high: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  medium: 'bg-amber-50 text-amber-700 ring-amber-200',
  low: 'bg-slate-100 text-slate-600 ring-slate-200',
}

function money(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '$0'
  if (value >= 1000) return `$${Math.round(value / 1000)}k`
  return `$${Math.round(value)}`
}

function SummaryStat({ label, value, tone = 'text-slate-900' }: { label: string; value: string; tone?: string }) {
  return (
    <div className="rounded-lg bg-white/70 px-3 py-2 ring-1 ring-inset ring-slate-200">
      <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">{label}</p>
      <p className={`mt-0.5 text-sm font-bold ${tone}`}>{value}</p>
    </div>
  )
}

function CollapsibleSection({
  title,
  subtitle,
  icon,
  badge,
  defaultOpen = true,
  headerActions,
  className,
  children,
}: {
  title: string
  subtitle?: string
  icon: ReactNode
  badge?: ReactNode
  defaultOpen?: boolean
  headerActions?: ReactNode
  className: string
  children: ReactNode
}) {
  const [open, setOpen] = useState(defaultOpen)

  return (
    <div className={className}>
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-lg text-left hover:bg-black/[0.02] focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-300"
        >
          {icon}
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-bold text-slate-900">{title}</h3>
              {badge}
            </div>
            {subtitle ? <p className="text-xs text-slate-500">{subtitle}</p> : null}
          </div>
          <ChevronDown className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`} />
        </button>
        {headerActions}
      </div>
      {open ? <div className="mt-3">{children}</div> : null}
    </div>
  )
}

const STATUS_META: Record<CaseGapStatus, { label: string; cls: string }> = {
  open: { label: 'Not started', cls: 'bg-amber-50 text-amber-800 ring-amber-200' },
  tasked: { label: 'Task assigned', cls: 'bg-indigo-50 text-indigo-700 ring-indigo-200' },
  requested: { label: 'Requested from client', cls: 'bg-sky-50 text-sky-700 ring-sky-200' },
  received: { label: 'Received · verify', cls: 'bg-violet-50 text-violet-700 ring-violet-200' },
  verified: { label: 'Verified', cls: 'bg-emerald-50 text-emerald-700 ring-emerald-200' },
  resolved: { label: 'Resolved', cls: 'bg-emerald-50 text-emerald-700 ring-emerald-200' },
  dismissed: { label: 'Dismissed', cls: 'bg-slate-100 text-slate-600 ring-slate-200' },
  deferred: { label: 'Deferred', cls: 'bg-slate-100 text-slate-600 ring-slate-200' },
  not_applicable: { label: 'Not applicable', cls: 'bg-slate-100 text-slate-600 ring-slate-200' },
}

const HOME_LABEL: Record<string, string> = {
  tasks: 'Tasks',
  insurance: 'Insurance',
  documents: 'Documents',
  damages: 'Damages',
  medical: 'Medical',
  liability: 'Liability',
}

const READINESS_HEADLINE: Record<CaseReadiness['status'], { label: string; cls: string }> = {
  action_required: { label: 'Action required', cls: 'bg-rose-100 text-rose-800' },
  in_progress: { label: 'In progress', cls: 'bg-amber-100 text-amber-800' },
  ready: { label: 'Ready', cls: 'bg-emerald-100 text-emerald-700' },
}

const OUTSTANDING: CaseGapStatus[] = ['open', 'tasked', 'requested']
const SET_ASIDE: CaseGapStatus[] = ['dismissed', 'deferred', 'not_applicable']

function gapStatus(gap: CaseIntelligenceGap): CaseGapStatus {
  return gap.tracking?.status ?? (gap.resolved ? 'resolved' : 'open')
}

/** Used only if the API predates readiness; mirrors the server's counts. */
function fallbackReadiness(gaps: CaseIntelligenceGap[]): CaseReadiness {
  const open = gaps.filter((g) => !g.resolved)
  const counts = { high: 0, medium: 0, low: 0 }
  for (const g of open) counts[g.valueImpact] += 1
  return {
    status: open.length === 0 ? 'ready' : counts.high > 0 ? 'action_required' : 'in_progress',
    counts,
    outstanding: open.length,
    awaitingVerification: 0,
    setAside: 0,
    completeness: gaps.length ? Math.round(((gaps.length - open.length) / gaps.length) * 100) : 100,
    topPriorities: open.slice(0, 3).map((g) => ({
      key: g.key,
      label: g.label,
      valueImpact: g.valueImpact,
      severity: g.severity,
      status: 'open' as const,
    })),
  }
}

function StatusChip({ status }: { status: CaseGapStatus }) {
  const meta = STATUS_META[status]
  return (
    <span className={`inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ring-inset ${meta.cls}`}>
      {meta.label}
    </span>
  )
}

function CaseReadinessSection({
  gaps,
  readiness,
  actioned,
  onAction,
  onSetState,
  onGoSection,
}: {
  gaps: CaseIntelligenceGap[]
  readiness: CaseReadiness
  actioned: Record<string, 'loading' | 'done'>
  onAction: (gap: CaseIntelligenceGap, action: CaseIntelligenceGapAction) => void
  onSetState: (gap: CaseIntelligenceGap, state: CaseGapOverrideState | 'open', reason?: string) => Promise<void>
  onGoSection?: (section: string) => void
}) {
  const [showAll, setShowAll] = useState(false)
  const [asideFor, setAsideFor] = useState<string | null>(null)
  const [asideReason, setAsideReason] = useState('')
  const [asideBusy, setAsideBusy] = useState(false)
  const [asideError, setAsideError] = useState<string | null>(null)

  const byKey = new Map(gaps.map((g) => [g.key, g]))
  const top = readiness.topPriorities.map((p) => byKey.get(p.key)).filter((g): g is CaseIntelligenceGap => Boolean(g))
  const outstanding = gaps.filter((g) => OUTSTANDING.includes(gapStatus(g)))
  const closed = gaps.filter((g) => !OUTSTANDING.includes(gapStatus(g)) && !SET_ASIDE.includes(gapStatus(g)))
  const setAside = gaps.filter((g) => SET_ASIDE.includes(gapStatus(g)))
  const headline = READINESS_HEADLINE[readiness.status]

  const applyAside = async (gap: CaseIntelligenceGap, state: CaseGapOverrideState | 'open') => {
    setAsideBusy(true)
    setAsideError(null)
    try {
      await onSetState(gap, state, asideReason)
      setAsideFor(null)
      setAsideReason('')
    } catch (e: any) {
      setAsideError(e?.response?.data?.error || 'Could not update this item')
    } finally {
      setAsideBusy(false)
    }
  }

  const renderRow = (gap: CaseIntelligenceGap, compact: boolean) => {
    const status = gapStatus(gap)
    const tracking = gap.tracking
    const primary = status === 'open' ? gap.actions[0] : undefined
    const actionState = primary ? actioned[`${gap.key}:${primary}`] : undefined
    const isAside = SET_ASIDE.includes(status)
    const detail =
      status === 'tasked' && tracking?.task
        ? `${tracking.task.title}${tracking.task.assignedTo ? ` · ${tracking.task.assignedTo}` : tracking.task.assignedRole ? ` · ${tracking.task.assignedRole}` : ''}`
        : status === 'received' && tracking?.evidence
          ? `${tracking.evidence.received} file${tracking.evidence.received === 1 ? '' : 's'} received — needs review`
          : isAside && tracking?.override
            ? [
                tracking.override.byName ? `By ${tracking.override.byName}` : null,
                tracking.override.until ? `until ${new Date(tracking.override.until).toLocaleDateString()}` : null,
                tracking.override.reason,
              ]
                .filter(Boolean)
                .join(' · ')
            : null
    return (
      <li key={gap.key} className="py-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`min-w-0 flex-1 truncate text-sm font-medium ${isAside ? 'text-slate-500' : 'text-slate-900'}`}>{gap.label}</span>
          {!compact ? (
            <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ring-1 ring-inset ${IMPACT_CHIP[gap.valueImpact]}`}>
              {gap.valueImpact}
            </span>
          ) : null}
          <StatusChip status={status} />
          {tracking?.home && onGoSection ? (
            <button
              type="button"
              onClick={() => onGoSection(status === 'received' ? 'documents' : status === 'tasked' ? 'tasks' : tracking.home)}
              className="text-xs font-semibold text-brand-700 hover:underline"
            >
              {status === 'received' ? 'Documents' : status === 'tasked' ? 'Tasks' : HOME_LABEL[tracking.home]} →
            </button>
          ) : null}
          {primary ? (
            <button
              type="button"
              disabled={!!actionState}
              onClick={() => onAction(gap, primary)}
              className="inline-flex items-center gap-1 rounded-lg bg-white px-2 py-1 text-xs font-semibold text-slate-700 ring-1 ring-inset ring-slate-200 hover:bg-brand-50 hover:text-brand-700 disabled:opacity-60"
            >
              {actionState === 'loading' ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
              {ACTION_META[primary].label}
            </button>
          ) : null}
          {isAside ? (
            <button
              type="button"
              disabled={asideBusy}
              onClick={() => void applyAside(gap, 'open')}
              className="text-xs font-semibold text-slate-600 hover:text-slate-900 hover:underline"
            >
              Restore
            </button>
          ) : OUTSTANDING.includes(status) ? (
            <button
              type="button"
              onClick={() => {
                setAsideFor(asideFor === gap.key ? null : gap.key)
                setAsideReason('')
                setAsideError(null)
              }}
              className="text-xs font-medium text-slate-500 hover:text-slate-800"
            >
              Set aside
            </button>
          ) : null}
        </div>
        {detail ? <p className="mt-0.5 truncate text-xs text-slate-500">{detail}</p> : null}
        {asideFor === gap.key ? (
          <div className="mt-2 rounded-lg bg-slate-50 p-2 ring-1 ring-inset ring-slate-200">
            <input
              value={asideReason}
              onChange={(e) => setAsideReason(e.target.value)}
              placeholder="Reason (recorded in the audit trail)"
              maxLength={500}
              className="w-full rounded-md border border-slate-200 bg-white px-2 py-1 text-xs"
            />
            <div className="mt-2 flex flex-wrap gap-1.5">
              {([
                ['dismissed', 'Dismiss'],
                ['deferred', 'Defer 2 weeks'],
                ['not_applicable', 'Not applicable'],
              ] as const).map(([state, label]) => (
                <button
                  key={state}
                  type="button"
                  disabled={asideBusy}
                  onClick={() => void applyAside(gap, state)}
                  className="rounded-md bg-white px-2 py-1 text-xs font-semibold text-slate-700 ring-1 ring-inset ring-slate-200 hover:bg-slate-100 disabled:opacity-60"
                >
                  {label}
                </button>
              ))}
              <button type="button" onClick={() => setAsideFor(null)} className="px-2 py-1 text-xs text-slate-500">
                Cancel
              </button>
            </div>
            {asideError ? <p className="mt-1 text-xs text-rose-700">{asideError}</p> : null}
          </div>
        ) : null}
      </li>
    )
  }

  return (
    <CollapsibleSection
      title="AI Case Readiness"
      subtitle="What is still missing, and where it is being worked."
      className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"
      icon={<span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-amber-500 text-white"><AlertTriangle className="h-4 w-4" /></span>}
      badge={
        <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${headline.cls}`}>
          {headline.label}
        </span>
      }
    >
      <div className="grid grid-cols-3 gap-2">
        {([
          ['high', 'High impact', 'text-rose-700'],
          ['medium', 'Medium impact', 'text-amber-700'],
          ['low', 'Low impact', 'text-slate-700'],
        ] as const).map(([k, label, tone]) => (
          <div key={k} className="rounded-lg bg-slate-50 px-3 py-2 ring-1 ring-inset ring-slate-200">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">{label}</p>
            <p className={`mt-0.5 text-lg font-bold ${tone}`}>{readiness.counts[k]}</p>
          </div>
        ))}
      </div>

      <div className="mt-3">
        <div className="flex items-center justify-between text-xs text-slate-600">
          <span>Evidence completeness</span>
          <span className="font-semibold text-slate-800">{readiness.completeness}%</span>
        </div>
        <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-100">
          <div className="h-full rounded-full bg-emerald-500" style={{ width: `${readiness.completeness}%` }} />
        </div>
      </div>

      {top.length > 0 ? (
        <div className="mt-3">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Top priorities</p>
          <ul className="divide-y divide-slate-100">{top.map((g) => renderRow(g, true))}</ul>
        </div>
      ) : null}

      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-slate-100 pt-3 text-xs">
        <span className="text-slate-600">
          {readiness.outstanding} outstanding information gap{readiness.outstanding === 1 ? '' : 's'}
        </span>
        {onGoSection ? (
          <button type="button" onClick={() => onGoSection('tasks')} className="font-semibold text-brand-700 hover:underline">
            View AI Tasks →
          </button>
        ) : null}
        {readiness.awaitingVerification > 0 && onGoSection ? (
          <button type="button" onClick={() => onGoSection('documents')} className="font-semibold text-violet-700 hover:underline">
            {readiness.awaitingVerification} received, awaiting verification →
          </button>
        ) : null}
        {readiness.setAside > 0 ? <span className="text-slate-500">{readiness.setAside} set aside</span> : null}
        <button
          type="button"
          onClick={() => setShowAll((v) => !v)}
          className="ml-auto inline-flex items-center gap-1 font-medium text-slate-600 hover:text-slate-900"
          aria-expanded={showAll}
        >
          {showAll ? 'Hide all gaps' : `Show all ${gaps.length}`}
          <ChevronDown className={`h-3.5 w-3.5 transition-transform ${showAll ? 'rotate-180' : ''}`} />
        </button>
      </div>

      {showAll ? (
        <div className="mt-2 space-y-3">
          {outstanding.length > 0 ? (
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Outstanding</p>
              <ul className="divide-y divide-slate-100">{outstanding.map((g) => renderRow(g, false))}</ul>
            </div>
          ) : null}
          {closed.length > 0 ? (
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Collected</p>
              <ul className="divide-y divide-slate-100">{closed.map((g) => renderRow(g, false))}</ul>
            </div>
          ) : null}
          {setAside.length > 0 ? (
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Set aside</p>
              <ul className="divide-y divide-slate-100">{setAside.map((g) => renderRow(g, false))}</ul>
            </div>
          ) : null}
        </div>
      ) : null}
    </CollapsibleSection>
  )
}

export default function CaseIntelligencePanel({
  leadId,
  onUpdated,
  onGoSection,
}: {
  leadId: string
  /** Fired after intelligence refreshes so sibling Overview widgets (Case Metrics) can stay in sync. */
  onUpdated?: () => void
  /** Opens a case workspace section (tasks, documents, insurance, …). */
  onGoSection?: (section: string) => void
}) {
  const [intel, setIntel] = useState<CaseIntelligence | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [actioned, setActioned] = useState<Record<string, 'loading' | 'done'>>({})
  const [refreshing, setRefreshing] = useState(false)
  const onUpdatedRef = useRef(onUpdated)
  onUpdatedRef.current = onUpdated

  const loadIntel = useCallback((opts?: { soft?: boolean }) => {
    if (!opts?.soft) {
      setLoading(true)
      setError(null)
    }
    return getCaseIntelligence(leadId)
      .then((data) => {
        setIntel(data)
        onUpdatedRef.current?.()
      })
      .catch((err: any) => {
        if (!opts?.soft) setError(err?.response?.data?.error || 'Case intelligence not available yet')
      })
      .finally(() => {
        if (!opts?.soft) setLoading(false)
      })
  }, [leadId])

  const refreshSummary = useCallback(async () => {
    if (refreshing) return
    setRefreshing(true)
    try {
      await loadIntel({ soft: true })
    } finally {
      setRefreshing(false)
    }
  }, [refreshing, loadIntel])

  useEffect(() => {
    let alive = true
    setLoading(true)
    setError(null)
    // The first read changes nothing, so siblings already loading the case need no refresh.
    getCaseIntelligence(leadId)
      .then((data) => {
        if (alive) setIntel(data)
      })
      .catch((err: any) => { if (alive) setError(err?.response?.data?.error || 'Case intelligence not available yet') })
      .finally(() => { if (alive) setLoading(false) })
    const onVisible = () => {
      if (document.visibilityState === 'visible') void loadIntel({ soft: true })
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      alive = false
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [leadId, loadIntel])

  const runAction = async (gap: CaseIntelligenceGap, action: CaseIntelligenceGapAction) => {
    const key = `${gap.key}:${action}`
    setActioned((prev) => ({ ...prev, [key]: 'loading' }))
    try {
      await runCaseIntelligenceGapAction(leadId, {
        label: gap.label,
        action,
        severity: gap.severity,
        requestedDoc: gap.requestedDoc,
        gapKey: gap.key,
      })
      setActioned((prev) => ({ ...prev, [key]: 'done' }))
      void loadIntel({ soft: true })
    } catch {
      setActioned((prev) => { const next = { ...prev }; delete next[key]; return next })
    }
  }

  const setGapState = async (gap: CaseIntelligenceGap, state: CaseGapOverrideState | 'open', reason?: string) => {
    await setCaseIntelligenceGapState(leadId, gap.key, { state, reason: reason?.trim() || undefined })
    await loadIntel({ soft: true })
  }

  if (loading) {
    return (
      <div className="flex items-center gap-2 rounded-2xl border border-slate-200 bg-white px-4 py-6 text-sm text-slate-500 shadow-sm">
        <Loader2 className="h-4 w-4 animate-spin text-brand-500" /> Building case intelligence…
      </div>
    )
  }
  if (error || !intel) {
    return null // fail quietly — Overview still renders the rest
  }

  const s = intel.summary

  return (
    <div className="space-y-4">
      <CollapsibleSection
        title="AI Case Summary"
        subtitle="Everything already collected during intake. Don’t re-ask."
        className="rounded-2xl border border-brand-200 bg-gradient-to-br from-brand-50/80 to-white p-4 shadow-sm"
        icon={<span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-brand-600 text-white"><Sparkles className="h-4 w-4" /></span>}
        headerActions={(
          <button
            type="button"
            onClick={() => void refreshSummary()}
            disabled={refreshing}
            title="Refresh case summary"
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-brand-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-brand-700 shadow-sm transition hover:bg-brand-50 disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            {refreshing ? 'Refreshing…' : 'Refresh'}
          </button>
        )}
      >
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
          <SummaryStat label="Severity" value={s.severity.label} />
          <SummaryStat label="Underwriting range" value={`${money(s.estimatedValue.low)}–${money(s.estimatedValue.high)}`} tone="text-emerald-700" />
          <SummaryStat label="Liability" value={`${s.liability.grade} (${s.liability.score})`} />
          <SummaryStat label="Case strength" value={`${s.caseStrength}`} />
          <SummaryStat label="SOL" value={s.sol.daysRemaining != null ? `${s.sol.daysRemaining}d` : 'Confirm'} tone={s.sol.daysRemaining != null && s.sol.daysRemaining < 180 ? 'text-rose-600' : 'text-slate-900'} />
        </div>
        <LegalVerificationNotice verification={s.sol.verification} audience="attorney" compact className="mt-3" />

        <details className="mt-3">
          <summary className="cursor-pointer text-xs font-semibold text-brand-700">View collected intake details</summary>
          <div className="mt-2 flex flex-wrap gap-1.5">
          {intel.known
            .filter((k) => k.key !== 'attorney_interest' && !/attorney interest/i.test(k.label))
            .map((k) => (
            <span key={k.key} className="inline-flex items-center gap-1.5 rounded-full bg-white px-2.5 py-1 text-xs text-slate-700 ring-1 ring-inset ring-slate-200">
              <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-500" />
              <span className="font-medium text-slate-500">{k.label}:</span>
              <span className="font-semibold capitalize text-slate-800">{k.value}</span>
            </span>
          ))}
          </div>
        </details>
      </CollapsibleSection>

      {intel.gaps.length > 0 && (
        <CaseReadinessSection
          gaps={intel.gaps}
          readiness={intel.readiness ?? fallbackReadiness(intel.gaps)}
          actioned={actioned}
          onAction={runAction}
          onSetState={setGapState}
          onGoSection={onGoSection}
        />
      )}
    </div>
  )
}
