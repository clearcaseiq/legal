/**
 * Firm overview and analytics, mirroring the web Workspace > Overview and
 * Analytics pages. Both read the dashboard payload the home screen already
 * loads, plus the analytics intelligence endpoint for profitability and forecast.
 */
import { useCallback, useEffect, useState } from 'react'
import { RefreshControl, ScrollView, StyleSheet, Text, TouchableOpacity, View, Linking } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { useAttorneyDashboardData } from '../../src/contexts/AttorneyDashboardContext'
import { getApiErrorMessage, getFirmIntelligence, type FirmIntelligence } from '../../src/lib/api'
import { formatClaimType } from '../../src/lib/formatLead'
import { webLink } from '../../src/lib/legalLinks'
import { DomainBreadcrumb } from '../../src/components/DomainBreadcrumb'
import { InlineErrorBanner } from '../../src/components/InlineErrorBanner'
import { colors, radii, shadows, space } from '../../src/theme/tokens'

function money(value: unknown) {
  const n = Number(value)
  return Number.isFinite(n) ? `$${Math.round(n).toLocaleString('en-US')}` : '—'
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

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={styles.rowValue}>{value}</Text>
    </View>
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
  const [intelError, setIntelError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)

  const loadIntel = useCallback(async () => {
    try {
      setIntelError(null)
      setIntel(await getFirmIntelligence())
    } catch (err) {
      setIntelError(getApiErrorMessage(err))
    }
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
  const byType = (intel?.firmLevel?.profitabilityByCaseType || []).slice(0, 6)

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

      <View style={styles.card}>
        <Text style={styles.cardTitle}>Caseload by stage</Text>
        {FUNNEL.map((f) => (
          <Row key={f.key} label={f.label} value={num(active[f.key] ?? 0)} />
        ))}
      </View>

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

      {forecast ? (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Next quarter forecast</Text>
          <Row label="Projected fees" value={money(forecast.nextQuarterFees)} />
          <Row label="Projected spend" value={money(forecast.nextQuarterSpend)} />
          <Row label="Projected ROI" value={`${Math.round(Number(forecast.projectedRoi) * 10) / 10}x`} />
        </View>
      ) : null}

      {byType.length > 0 ? (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Profitability by case type</Text>
          {byType.map((row, i) => (
            <Row
              key={String(row.claimType ?? row.caseType ?? i)}
              label={formatClaimType(String(row.claimType ?? row.caseType ?? 'Other'))}
              value={[row.cases != null ? `${row.cases} cases` : null, row.netProfit != null ? money(row.netProfit) : row.fees != null ? money(row.fees) : null]
                .filter(Boolean)
                .join(' · ') || '—'}
            />
          ))}
        </View>
      ) : null}

      <TouchableOpacity
        style={styles.webLink}
        onPress={() => void Linking.openURL(webLink('/attorney-dashboard/leadgen/analytics'))}
        activeOpacity={0.8}
      >
        <Ionicons name="open-outline" size={14} color={colors.primary} />
        <Text style={styles.webLinkText}>Full analytics on the web</Text>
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
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: space.md, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.border },
  rowLabel: { flexShrink: 1, fontSize: 13, fontWeight: '600', color: colors.textSecondary },
  rowValue: { fontSize: 14, fontWeight: '700', color: colors.text },
  webLink: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: space.sm },
  webLinkText: { fontSize: 13, fontWeight: '700', color: colors.primary },
})
