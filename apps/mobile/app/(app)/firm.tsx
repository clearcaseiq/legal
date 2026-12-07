/**
 * Firm overview and analytics, mirroring the web Workspace > Overview and
 * Analytics pages. Reads the dashboard payload the home screen already loads,
 * the analytics intelligence endpoint (profitability, returns, forecast) and
 * the decision summary, and derives the web Analytics tab's figures.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { RefreshControl, ScrollView, StyleSheet, Text, TouchableOpacity, View, Linking } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { useAttorneyDashboardData } from '../../src/contexts/AttorneyDashboardContext'
import {
  getApiErrorMessage,
  getDecisionSummary,
  getFirmIntelligence,
  type DecisionSummary,
  type FirmIntelligence,
} from '../../src/lib/api'
import { computeFirmAnalytics, type RoiRow } from '../../src/lib/firmAnalytics'
import { formatClaimType } from '../../src/lib/formatLead'
import { webLink } from '../../src/lib/legalLinks'
import { DomainBreadcrumb } from '../../src/components/DomainBreadcrumb'
import { InlineErrorBanner } from '../../src/components/InlineErrorBanner'
import { colors, radii, shadows, space } from '../../src/theme/tokens'

function money(value: unknown) {
  const n = Number(value)
  return Number.isFinite(n) ? `${n < 0 ? '-' : ''}$${Math.abs(Math.round(n)).toLocaleString('en-US')}` : '—'
}

function pct(value: unknown) {
  const n = Number(value)
  if (!Number.isFinite(n)) return '—'
  return `${Math.round(n <= 1 ? n * 100 : n)}%`
}

function num(value: unknown) {
  const n = Number(value)
  return Number.isFinite(n) ? n.toLocaleString('en-US') : '—'
}

function Metric({ label, value, helper }: { label: string; value: string; helper?: string }) {
  return (
    <View style={styles.metric}>
      <Text style={styles.metricLabel}>{label}</Text>
      <Text style={styles.metricValue}>{value}</Text>
      {helper ? <Text style={styles.metricHelper}>{helper}</Text> : null}
    </View>
  )
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={[styles.rowValue, strong && styles.rowValueStrong]}>{value}</Text>
    </View>
  )
}

function Card({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <View style={styles.card}>
      <Text style={styles.cardTitle}>{title}</Text>
      {children}
      {note ? <Text style={styles.note}>{note}</Text> : null}
    </View>
  )
}

function RoiCard({ title, rows }: { title: string; rows: RoiRow[] }) {
  return (
    <Card title={title}>
      {rows.length === 0 ? <Text style={styles.empty}>No data.</Text> : null}
      {rows.slice(0, 10).map((r) => (
        <Row key={r.key} label={r.key} value={`${Math.round(r.value * 100)}%`} />
      ))}
    </Card>
  )
}

const FUNNEL = [
  { key: 'matched', label: 'Matched' },
  { key: 'accepted', label: 'Accepted' },
  { key: 'contacted', label: 'Contacted' },
  { key: 'consultScheduled', label: 'Consult scheduled' },
  { key: 'retained', label: 'Retained' },
  { key: 'closed', label: 'Closed' },
] as const

export default function FirmScreen() {
  const { data, refresh } = useAttorneyDashboardData()
  const [intel, setIntel] = useState<FirmIntelligence | null>(null)
  const [decisions, setDecisions] = useState<DecisionSummary | null>(null)
  const [intelError, setIntelError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [showDecisions, setShowDecisions] = useState(false)

  const loadIntel = useCallback(async () => {
    const [intelResult, decisionResult] = await Promise.allSettled([getFirmIntelligence(), getDecisionSummary()])
    if (intelResult.status === 'fulfilled') {
      setIntel(intelResult.value)
      setIntelError(null)
    } else {
      setIntelError(getApiErrorMessage(intelResult.reason))
    }
    if (decisionResult.status === 'fulfilled') setDecisions(decisionResult.value)
  }, [])

  useEffect(() => {
    void loadIntel()
  }, [loadIntel])

  const d = (data || {}) as Record<string, any>
  const dashboard = d.dashboard || {}
  const analytics = d.analytics || {}
  const perf = d.performanceMetrics || {}
  const active = d.activeCases || d.funnel || {}
  const quality = d.qualityMetrics || {}
  const forecast = intel?.firmLevel?.forecast
  const a = useMemo(() => computeFirmAnalytics(data as Record<string, any> | null, intel, decisions), [data, intel, decisions])

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.pad}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={async () => {
            setRefreshing(true)
            await Promise.allSettled([refresh({ force: true, silent: true }), loadIntel()])
            setRefreshing(false)
          }}
        />
      }
    >
      <DomainBreadcrumb domain="leadgen" title="Overview & analytics" subtitle="Firm activity, conversion and return" />

      <Text style={styles.section}>Overview</Text>
      <View style={styles.grid}>
        <Metric label="Leads received" value={num(dashboard.totalLeadsReceived)} />
        <Metric label="Leads accepted" value={num(dashboard.totalLeadsAccepted)} helper={pct(perf.acceptanceRate)} />
        <Metric label="Pipeline value" value={money(d.pipelineValue)} />
        <Metric label="Retained value" value={money(d.retainedValue)} />
        <Metric label="Avg response" value={perf.avgResponseMinutes != null ? `${Math.round(perf.avgResponseMinutes)} min` : '—'} />
        <Metric label="Avg viability" value={pct(quality.averageViability)} />
      </View>

      <Card title="Caseload by stage">
        {FUNNEL.map((f) => (
          <Row key={f.key} label={f.label} value={num(active[f.key] ?? 0)} />
        ))}
      </Card>

      <Text style={styles.section}>Analytics</Text>
      <View style={styles.grid}>
        <Metric label="Fees collected" value={money(dashboard.feesCollectedFromPayments)} />
        <Metric label="Platform spend" value={money(dashboard.totalPlatformSpend)} />
        <Metric label="ROI" value={analytics.roi != null ? `${Math.round(Number(analytics.roi) * 10) / 10}x` : '—'} />
        <Metric label="Conversion" value={pct(analytics.conversionRate)} />
        <Metric label="Average fee" value={money(analytics.averageFee)} />
        <Metric label="Exclusive leads" value={num(quality.exclusiveLeads)} />
      </View>

      {intelError ? <InlineErrorBanner message={intelError} onAction={() => void loadIntel()} /> : null}

      <Card
        title="Consult conversion"
        note="Your profile score combines client rating, response speed, acceptance rate and conversion. It is a guide to your own performance, not your position against other attorneys or in case routing."
      >
        <View style={styles.grid}>
          <Metric label="Acceptance rate" value={`${a.acceptanceRate}%`} />
          <Metric label="Accepted → consult" value={`${a.consultRate}%`} />
          <Metric label="Consult → retained" value={`${a.retainRate}%`} />
          <Metric label="Profile score" value={`${a.profileScore} / 100`} />
        </View>
        <Row label="Response speed" value={a.labels.responseSpeed} />
        <Row label="Acceptance rate" value={a.labels.acceptance} />
        <Row label="Client satisfaction" value={a.labels.satisfaction} />
        <Row label="Overall" value={a.labels.overall} strong />
      </Card>

      <Card title="Operations pulse" note="Readiness and blocker signals from the daily queue: portfolio pressure, not just financial output.">
        <Row label="Avg readiness" value={`${a.pulse.avgReadiness}%`} />
        <Row label="Demand-ready files" value={num(a.pulse.demandReady)} />
        <Row label="Doc-blocked files" value={num(a.pulse.docBlocked)} />
        <Row label="Overdue tasks" value={num(a.pulse.overdueTasks)} />
        <Row label="Stale contact files" value={num(a.pulse.staleContact)} />
      </Card>

      <View style={styles.card}>
        <TouchableOpacity style={styles.disclosure} onPress={() => setShowDecisions((x) => !x)} accessibilityRole="button" accessibilityState={{ expanded: showDecisions }}>
          <Text style={[styles.cardTitle, styles.flex]}>Decision intelligence & memory</Text>
          <Ionicons name={showDecisions ? 'chevron-down' : 'chevron-forward'} size={18} color={colors.muted} />
        </TouchableOpacity>
        {showDecisions ? (
          <>
            <Text style={styles.note}>Portfolio evaluation across all cases</Text>
            <Row label="Decisions captured" value={num(a.decisions?.total ?? 0)} />
            <Row label="Override rate" value={`${a.decisions?.overrideRate ?? 0}%`} />
            <Row label="Avg confidence" value={`${a.decisions?.avgConfidence ?? 0}%`} />
            <Row label="Outcomes logged" value={num(a.decisions?.outcomes ?? 0)} />
            {a.decisions?.topRationales.length ? <Text style={styles.note}>Recent rationales: {a.decisions.topRationales.join(' • ')}</Text> : null}
          </>
        ) : null}
      </View>

      <Card title="Case-level intelligence" note="Derived from invoices, payments and negotiation outcomes.">
        <Row label="Net outcome (settlements minus costs)" value={money(a.caseLevel.netOutcome)} />
        <Row label="Avg case duration" value={a.caseLevel.avgDurationDays != null ? `${a.caseLevel.avgDurationDays} days` : 'N/A'} />
        <Row label="Settlement efficiency" value={a.caseLevel.settlementEfficiency != null ? `${a.caseLevel.settlementEfficiency}%` : 'N/A'} />
      </Card>

      <Card title="Conversion funnel" note="Received → Accepted → Consulted → Retained">
        <Row label="Leads received" value={num(a.funnel.received)} />
        <Row label="Accepted" value={num(a.funnel.accepted)} />
        <Row label="Consulted" value={num(a.funnel.consulted)} />
        <Row label="Retained" value={num(a.funnel.retained)} />
      </Card>

      <Card title="Revenue pipeline">
        <Row label="Potential fees (open cases)" value={money(a.pipeline.openCaseFees)} />
        <Row label="Cases in negotiation" value={num(a.pipeline.inNegotiation)} />
        <Row label="Demand-ready files" value={num(a.pipeline.demandReady)} />
        <Row label="Projected retained (current rate)" value={num(a.pipeline.projectedRetained)} strong />
      </Card>

      <Card title="Firm-level profitability">
        {a.profitByCaseType.length === 0 ? <Text style={styles.empty}>No firm data available.</Text> : null}
        {a.profitByCaseType.map((r) => (
          <Row key={r.key} label={formatClaimType(r.key)} value={money(r.value)} />
        ))}
      </Card>

      <Card title="Attorney performance">
        {a.attorneyPerformance.length === 0 ? <Text style={styles.empty}>No firm data available.</Text> : null}
        {a.attorneyPerformance.map((r) => (
          <Row key={r.key} label={r.name} value={r.retainedPct != null ? `${r.retainedPct}% retained` : 'N/A'} />
        ))}
      </Card>

      <RoiCard title="Return by insurer" rows={a.roiByInsurer} />
      <RoiCard title="Return by venue" rows={a.roiByVenue} />
      <RoiCard title="Return by adjuster" rows={a.roiByAdjuster} />

      <Card title="30-day projection" note="Assumes the next 30 days match the last 30, at your current conversion rate and average fee.">
        <Row label="New matches (last 30 days' pace)" value={num(a.projection.newMatches)} />
        <Row label="Expected retained cases" value={num(a.projection.retainedCases)} />
        <Row label="Expected fee pipeline" value={money(a.projection.feePipeline)} />
        <Row label="Confidence" value={a.projection.confidence} />
      </Card>

      {forecast ? (
        <Card title="Next quarter forecast">
          <Row label="Projected fees" value={money(forecast.nextQuarterFees)} />
          <Row label="Projected spend" value={money(forecast.nextQuarterSpend)} />
          <Row label="Projected ROI" value={`${Math.round(Number(forecast.projectedRoi) * 10) / 10}x`} />
        </Card>
      ) : null}

      <TouchableOpacity
        style={styles.webLink}
        onPress={() => void Linking.openURL(webLink('/attorney-dashboard/leadgen/analytics'))}
        activeOpacity={0.8}
      >
        <Ionicons name="open-outline" size={14} color={colors.primary} />
        <Text style={styles.webLinkText}>Open analytics on the web</Text>
      </TouchableOpacity>
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.surface },
  pad: { padding: space.lg, paddingBottom: space.xl * 2 },
  section: { fontSize: 12, fontWeight: '800', color: colors.textSecondary, textTransform: 'uppercase', letterSpacing: 0.5, marginTop: space.lg, marginBottom: space.sm },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginBottom: space.md },
  metric: {
    width: '48%',
    padding: space.md,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
    ...shadows.soft,
  },
  metricLabel: { fontSize: 11, fontWeight: '700', color: colors.textSecondary, textTransform: 'uppercase', letterSpacing: 0.4 },
  metricValue: { marginTop: 4, fontSize: 20, fontWeight: '800', color: colors.text },
  metricHelper: { marginTop: 2, fontSize: 12, color: colors.textSecondary },
  card: {
    backgroundColor: colors.card,
    borderRadius: radii.lg,
    padding: space.lg,
    marginBottom: space.md,
    borderWidth: 1,
    borderColor: colors.border,
    ...shadows.soft,
  },
  cardTitle: { fontSize: 14, fontWeight: '700', color: colors.textSecondary, marginBottom: space.sm },
  disclosure: { flexDirection: 'row', alignItems: 'center', minHeight: 32 },
  flex: { flex: 1, marginBottom: 0 },
  note: { marginTop: space.sm, fontSize: 12, lineHeight: 17, color: colors.textSecondary },
  empty: { fontSize: 13, color: colors.textSecondary },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: space.md, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.border },
  rowLabel: { flexShrink: 1, fontSize: 13, fontWeight: '600', color: colors.textSecondary },
  rowValue: { fontSize: 14, fontWeight: '700', color: colors.text },
  rowValueStrong: { color: colors.primary },
  webLink: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: space.sm },
  webLinkText: { fontSize: 13, fontWeight: '700', color: colors.primary },
})
