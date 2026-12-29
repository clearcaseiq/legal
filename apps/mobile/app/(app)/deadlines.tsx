import { splitSharedReasons } from '../../src/lib/legalVerification'
import { LegalVerificationNotice } from '../../src/components/LegalVerificationNotice'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { FlatList, RefreshControl, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { router } from 'expo-router'
import { getApiErrorMessage, getAttorneyDeadlines, type AttorneyDeadlineItem } from '../../src/lib/api'
import { deadlineCountdown, deadlineCounts, deadlineKindLabel, filterDeadlines, type DeadlineBucket } from '../../src/lib/deadlines'
import { formatClaimType } from '../../src/lib/formatLead'
import { InlineErrorBanner } from '../../src/components/InlineErrorBanner'
import { ScreenState } from '../../src/components/ScreenState'
import { colors, radii, shadows, space } from '../../src/theme/tokens'

const SEVERITY_COLOR: Record<AttorneyDeadlineItem['severity'], string> = {
  expired: '#e11d48',
  critical: '#f43f5e',
  warning: '#f59e0b',
  safe: '#10b981',
}

const STATS: { key: Exclude<DeadlineBucket, 'all'>; label: string }[] = [
  { key: 'expired', label: 'Expired' },
  { key: 'critical', label: 'Critical ≤90d' },
  { key: 'warning', label: 'Warning ≤1yr' },
  { key: 'sol', label: 'Statute clocks' },
  { key: 'litigation', label: 'Litigation' },
  { key: 'task', label: 'Deadline tasks' },
]

function formatDate(value: string) {
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

export default function DeadlinesScreen() {
  const [items, setItems] = useState<AttorneyDeadlineItem[]>([])
  const [caseCount, setCaseCount] = useState(0)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [bucket, setBucket] = useState<DeadlineBucket>('all')

  const load = useCallback(async () => {
    setError(null)
    try {
      const data = await getAttorneyDeadlines()
      setItems(data.items)
      setCaseCount(data.caseCount)
    } catch (err) {
      setError(getApiErrorMessage(err))
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const counts = useMemo(() => deadlineCounts(items), [items])
  const rows = useMemo(() => filterDeadlines(items, bucket), [items, bucket])
  const reasons = useMemo(
    () => splitSharedReasons(items.filter((i) => i.kind === 'sol').map((i) => i.verification)),
    [items],
  )
  const atRisk = counts.expired + counts.critical

  if (loading) return <ScreenState title="Loading deadlines" message="Computing statute clocks across your cases." loading />

  return (
    <FlatList
      style={styles.screen}
      data={rows}
      keyExtractor={(item) => item.id}
      contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load() }} />}
      ListHeaderComponent={
        <View>
          <Text style={styles.title}>Deadlines</Text>
          <Text style={styles.subtitle}>
            Statute-of-limitations dates computed per case from the incident date, venue and claim type, alongside every open, dated deadline task.
          </Text>
          {error ? <InlineErrorBanner message={error} onAction={() => { setLoading(true); void load() }} /> : null}
          {!error && atRisk > 0 ? (
            <View style={styles.alert}>
              <Ionicons name="warning-outline" size={18} color={colors.danger} />
              <Text style={styles.alertText}>
                {atRisk} deadline{atRisk === 1 ? '' : 's'} need attention
                {counts.expired ? ` — ${counts.expired} expired` : ''}
                {counts.expired && counts.critical ? ' and' : counts.critical ? ' —' : ''}
                {counts.critical ? ` ${counts.critical} within 90 days` : ''}. Review these first.
              </Text>
            </View>
          ) : null}
          {!error && reasons.shared.length > 0 ? (
            <LegalVerificationNotice
              verification={{ required: true, plaintiffNotice: null, reasons: reasons.shared }}
              audience="attorney"
            />
          ) : null}
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.stats}>
            {STATS.map((s) => {
              const on = bucket === s.key
              return (
                <TouchableOpacity
                  key={s.key}
                  style={[styles.stat, on && styles.statOn]}
                  onPress={() => setBucket((prev) => (prev === s.key ? 'all' : s.key))}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on }}
                >
                  <Text style={[styles.statValue, on && styles.statValueOn]}>{counts[s.key]}</Text>
                  <Text style={styles.statLabel}>{s.label}</Text>
                </TouchableOpacity>
              )
            })}
          </ScrollView>
          <Text style={styles.sectionTitle}>
            Deadlines across {caseCount} case{caseCount === 1 ? '' : 's'}
          </Text>
        </View>
      }
      ListEmptyComponent={
        <Text style={styles.empty}>
          {bucket === 'all'
            ? 'No deadlines yet. Statute clocks appear once cases have an incident date, venue, and claim type.'
            : 'No deadlines match this filter.'}
        </Text>
      }
      renderItem={({ item }) => {
        const c = deadlineCountdown(item.daysRemaining)
        return (
          <TouchableOpacity
            style={styles.row}
            onPress={() => router.push({ pathname: '/(app)/lead/[id]', params: { id: item.leadId, tab: 'overview' } })}
            activeOpacity={0.85}
            accessibilityRole="button"
          >
            <View style={[styles.dot, { backgroundColor: SEVERITY_COLOR[item.severity] }]} />
            <View style={{ flex: 1 }}>
              <View style={styles.rowTop}>
                <Text style={styles.rowTitle} numberOfLines={2}>{item.title}</Text>
                <Text style={styles.kind}>{deadlineKindLabel(item.kind)}</Text>
              </View>
              <Text style={styles.rowMeta}>
                {[item.clientName, item.claimType ? formatClaimType(item.claimType) : 'Case', formatDate(item.dueDate)].join(' · ')}
              </Text>
              {item.note ? <Text style={styles.rowNote} numberOfLines={1}>{item.note}</Text> : null}
              {item.kind === 'sol'
                ? reasons.own(item.verification).map((reason) => (
                    <Text key={reason.code} style={styles.rowVerify}>Verify: {reason.text}</Text>
                  ))
                : null}
            </View>
            <Text style={[styles.countdown, c.tone === 'danger' ? styles.danger : c.tone === 'warning' ? styles.warning : null]}>{c.text}</Text>
          </TouchableOpacity>
        )
      }}
    />
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.surface },
  content: { padding: space.lg, paddingBottom: space.xxl },
  title: { fontSize: 26, fontWeight: '800', color: colors.text },
  subtitle: { marginTop: 6, marginBottom: space.md, fontSize: 14, lineHeight: 20, color: colors.textSecondary },
  alert: {
    marginBottom: space.md,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.danger + '55',
    backgroundColor: colors.dangerMuted,
    padding: space.md,
    flexDirection: 'row',
    gap: space.sm,
  },
  alertText: { flex: 1, fontSize: 14, lineHeight: 20, color: colors.text, fontWeight: '600' },
  stats: { gap: space.sm, paddingBottom: space.md },
  stat: {
    minWidth: 104,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
    padding: space.md,
    ...shadows.soft,
  },
  statOn: { borderColor: colors.primary, backgroundColor: colors.primary + '10' },
  statValue: { fontSize: 22, fontWeight: '800', color: colors.text },
  statValueOn: { color: colors.primaryDark },
  statLabel: { marginTop: 2, fontSize: 12, color: colors.textSecondary },
  sectionTitle: { marginTop: space.sm, marginBottom: space.sm, fontSize: 12, fontWeight: '800', color: colors.textSecondary, textTransform: 'uppercase', letterSpacing: 0.5 },
  empty: { padding: space.xl, textAlign: 'center', color: colors.textSecondary, lineHeight: 20 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    backgroundColor: colors.card,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.md,
    marginBottom: space.sm,
  },
  dot: { width: 10, height: 10, borderRadius: 5 },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  rowTitle: { flexShrink: 1, fontSize: 15, fontWeight: '800', color: colors.text },
  kind: { fontSize: 11, fontWeight: '800', color: colors.primaryDark, textTransform: 'uppercase' },
  rowMeta: { marginTop: 3, fontSize: 13, color: colors.textSecondary },
  rowNote: { marginTop: 2, fontSize: 12, color: colors.muted },
  rowVerify: { marginTop: 2, fontSize: 12, lineHeight: 16, color: colors.warning },
  countdown: { fontSize: 13, fontWeight: '700', color: colors.textSecondary },
  danger: { color: colors.danger },
  warning: { color: colors.warning },
})
