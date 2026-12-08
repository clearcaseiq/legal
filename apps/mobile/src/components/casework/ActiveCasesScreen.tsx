import { useCallback, useEffect, useMemo, useState } from 'react'
import { FlatList, RefreshControl, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router'
import { useAttorneyDashboardData } from '../../contexts/AttorneyDashboardContext'
import { getCountersignQueue, type CountersignItem } from '../../lib/api'
import { getFirmDashboard, type FirmDashboardData } from '../../lib/firmApi'
import { firmAbilities } from '../../lib/firmDashboard'
import { CLAIM_TYPE_FILTER_OPTIONS } from '../../lib/formatLead'
import { openWebLinkInApp } from '../../lib/attorneyQueueNav'
import {
  ACTION_LEGEND,
  buildCaseRows,
  compactMoney,
  consultTodayLeadIds,
  EMPTY_FILTERS,
  EVIDENCE_FILTER_OPTIONS,
  listTitle,
  passesFilters,
  passesView,
  scopeRows,
  STAGE_FILTER_OPTIONS,
  teamNameLookup,
  VALUE_FILTER_OPTIONS,
  viewCounts,
  type ActionTone,
  type CaseFilters,
  type CaseRow,
  type CaseScope,
  type CaseView,
  type DueKey,
  type StageTone,
} from '../../lib/activeCases'
import { InlineErrorBanner } from '../InlineErrorBanner'
import { ScreenState } from '../ScreenState'
import { DomainBreadcrumb } from '../DomainBreadcrumb'
import { OptionPickerSheet } from '../OptionPickerSheet'
import { Pill, SegmentedTabs } from '../SettingsUi'
import { CaseTeamSheet } from '../firm/ActiveCasesTab'
import { colors, domains, radii, shadows, space } from '../../theme/tokens'

const ACTION_DOT: Record<ActionTone, string> = {
  rose: '#f43f5e',
  amber: '#f59e0b',
  brand: colors.primary,
  slate: '#cbd5e1',
}

const STAGE_PILL: Record<StageTone, 'brand' | 'warning' | 'success'> = { info: 'brand', warning: 'warning', success: 'success' }
const DUE_PILL: Record<DueKey, 'danger' | 'warning' | 'neutral'> = {
  overdue: 'danger',
  today: 'warning',
  tomorrow: 'neutral',
  upcoming: 'neutral',
  closed: 'neutral',
}

type FilterKey = keyof CaseFilters
const FILTERS: Array<{ key: FilterKey; label: string; all: string; options: ReadonlyArray<{ value: string; label: string }> }> = [
  { key: 'type', label: 'Type', all: 'All types', options: CLAIM_TYPE_FILTER_OPTIONS },
  { key: 'stage', label: 'Stage', all: 'All stages', options: STAGE_FILTER_OPTIONS },
  { key: 'value', label: 'Value', all: 'Any value', options: VALUE_FILTER_OPTIONS },
  { key: 'evidence', label: 'Evidence', all: 'All evidence', options: EVIDENCE_FILTER_OPTIONS },
]

/** Attorney caseload — the phone's version of the web Active Cases page. */
export function ActiveCasesScreen() {
  const params = useLocalSearchParams<{ stage?: string; caseType?: string }>()
  const { data, loading, error: loadError, refresh } = useAttorneyDashboardData()
  const [firm, setFirm] = useState<FirmDashboardData | null>(null)
  const [countersign, setCountersign] = useState<CountersignItem[]>([])
  const [refreshing, setRefreshing] = useState(false)
  const [view, setView] = useState<CaseView>('all')
  const [scope, setScope] = useState<CaseScope>('active')
  const [filters, setFilters] = useState<CaseFilters>(EMPTY_FILTERS)
  const [picker, setPicker] = useState<FilterKey | null>(null)
  const [assignId, setAssignId] = useState<string | null>(null)

  useEffect(() => {
    setFilters((prev) => ({ ...prev, type: params.caseType || '', stage: params.stage === 'retained' ? 'retained' : '' }))
  }, [params.stage, params.caseType])

  const loadExtras = useCallback(async () => {
    const [f, q] = await Promise.allSettled([getFirmDashboard(), getCountersignQueue()])
    setFirm(f.status === 'fulfilled' ? f.value : null)
    if (q.status === 'fulfilled') setCountersign(q.value)
  }, [])

  useFocusEffect(
    useCallback(() => {
      void refresh({ force: true, silent: true })
      void loadExtras()
    }, [refresh, loadExtras]),
  )

  const reload = useCallback(async () => {
    await Promise.all([refresh({ force: true }), loadExtras()])
  }, [refresh, loadExtras])

  const retainedValue = Number(data?.retainedValue ?? 0) || 0
  const newMatches = (data?.recentLeads || []).filter((l: any) => (l?.status || '').toLowerCase() === 'submitted').length

  const rows = useMemo(
    () =>
      buildCaseRows(Array.isArray(data?.recentLeads) ? data.recentLeads : [], {
        consultToday: consultTodayLeadIds(Array.isArray(data?.upcomingConsults) ? data.upcomingConsults : []),
        teamNameFor: teamNameLookup(firm),
      }),
    [data?.recentLeads, data?.upcomingConsults, firm],
  )

  const inFirm = Boolean(firm?.workspace)
  const canAssign = firmAbilities(firm?.workspace).canAssignCases
  const firmCaseIds = useMemo(() => new Set((firm?.cases || []).map((c) => c.assessmentId)), [firm])
  const closedCount = rows.filter((r) => r.closed).length
  const scoped = useMemo(() => scopeRows(rows, scope), [rows, scope])
  const counts = viewCounts(scoped)
  const visible = scoped.filter((r) => passesView(r, view) && passesFilters(r, filters))
  const filtersOn = Object.values(filters).some(Boolean)
  const toggleView = (next: CaseView) => setView((prev) => (prev === next ? 'all' : next))

  if (loading && !data) {
    return <ScreenState title="Loading cases" message="Fetching your caseload." loading />
  }

  const tiles: Array<{ key: CaseView | 'fees'; value: string; label: string; tone: string }> = [
    { key: 'all', value: String(counts.all), label: scope === 'closed' ? 'Closed cases' : scope === 'all' ? 'All cases' : 'Active cases', tone: colors.text },
    { key: 'consults', value: String(counts.consults), label: 'Consults today', tone: colors.primary },
    { key: 'tasks', value: String(counts.tasks), label: 'Tasks due', tone: colors.warning },
    { key: 'demands', value: String(counts.demands), label: 'Demands to send', tone: colors.danger },
    { key: 'fees', value: compactMoney(retainedValue), label: 'Est. fees on signed cases', tone: colors.success },
  ]

  const header = (
    <View style={styles.headerWrap}>
      {loadError ? <InlineErrorBanner message={loadError} onAction={() => void reload()} /> : null}
      <DomainBreadcrumb domain="casework" title="Active Cases" />
      <SegmentedTabs
        tabs={[
          { id: 'cases', label: 'Cases' },
          { id: 'contacts', label: 'Contacts' },
        ]}
        value="cases"
        onChange={(id) => id === 'contacts' && router.push('/(app)/contacts')}
      />

      {newMatches > 0 ? (
        <TouchableOpacity style={styles.banner} onPress={() => router.push('/(app)/new-matches')} accessibilityRole="button">
          <Ionicons name="mail-unread-outline" size={18} color={domains.leadgen.accent} />
          <Text style={styles.bannerText}>
            {newMatches === 1 ? '1 new match awaits your decision' : `${newMatches} new matches await your decision`}
          </Text>
          <Ionicons name="chevron-forward" size={16} color={colors.muted} />
        </TouchableOpacity>
      ) : null}

      {countersign.length > 0 ? (
        <TouchableOpacity style={[styles.banner, styles.bannerAmber]} onPress={() => router.push('/(app)/signatures')} accessibilityRole="button">
          <Ionicons name="create-outline" size={18} color={colors.warning} />
          <View style={styles.flex}>
            <Text style={styles.bannerText}>Waiting for your countersignature ({countersign.length})</Text>
            <Text style={styles.bannerSub}>The client signed these. Each one is only complete once you countersign.</Text>
          </View>
          <Ionicons name="chevron-forward" size={16} color={colors.muted} />
        </TouchableOpacity>
      ) : null}

      <View style={styles.tiles}>
        {tiles.map((t) => {
          const active = t.key !== 'fees' && view === t.key
          const tappable = t.key !== 'fees'
          return (
            <TouchableOpacity
              key={t.key}
              style={[styles.tile, t.key === 'fees' && styles.tileWide, active && { borderColor: t.tone, backgroundColor: t.tone + '12' }]}
              disabled={!tappable}
              onPress={() => (t.key === 'all' ? setView('all') : toggleView(t.key as CaseView))}
              accessibilityRole={tappable ? 'button' : undefined}
              accessibilityState={tappable ? { selected: active } : undefined}
            >
              <Text style={[styles.tileValue, { color: t.tone }]}>{t.value}</Text>
              <Text style={styles.tileLabel}>{t.label}</Text>
            </TouchableOpacity>
          )
        })}
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
        {FILTERS.map((f) => {
          const value = filters[f.key]
          const label = value ? f.options.find((o) => o.value === value)?.label || value : f.all
          return (
            <TouchableOpacity key={f.key} style={[styles.filterChip, value ? styles.filterChipOn : null]} onPress={() => setPicker(f.key)}>
              <Text style={[styles.filterText, value ? styles.filterTextOn : null]} numberOfLines={1}>
                {f.label}: {label}
              </Text>
              <Ionicons name="chevron-down" size={14} color={value ? '#fff' : colors.textSecondary} />
            </TouchableOpacity>
          )
        })}
        {filtersOn ? (
          <TouchableOpacity style={styles.resetChip} onPress={() => setFilters(EMPTY_FILTERS)}>
            <Text style={styles.resetText}>Reset</Text>
          </TouchableOpacity>
        ) : null}
      </ScrollView>

      <View style={styles.listHead}>
        <Text style={styles.listTitle}>{listTitle(view, scope)}</Text>
        <Pill label={`${visible.length} shown`} tone="brand" />
      </View>
      <SegmentedTabs
        tabs={[
          { id: 'active' as CaseScope, label: 'Active' },
          { id: 'closed' as CaseScope, label: closedCount > 0 ? `Closed (${closedCount})` : 'Closed' },
          { id: 'all' as CaseScope, label: 'All' },
        ]}
        value={scope}
        onChange={setScope}
      />
      <View style={styles.legend} accessibilityLabel="Next action color key">
        {ACTION_LEGEND.map((l) => (
          <View key={l.tone} style={styles.legendItem}>
            <View style={[styles.dot, { backgroundColor: ACTION_DOT[l.tone] }]} />
            <Text style={styles.legendText}>{l.label}</Text>
          </View>
        ))}
      </View>
    </View>
  )

  const activeFilter = FILTERS.find((f) => f.key === picker)

  return (
    <View style={styles.container}>
      <FlatList
        data={visible}
        keyExtractor={(r) => r.id}
        ListHeaderComponent={header}
        renderItem={({ item }) => (
          <CaseCard
            row={item}
            showTeam={inFirm}
            onAssign={canAssign && firmCaseIds.has(item.assessmentId) ? () => setAssignId(item.assessmentId) : undefined}
          />
        )}
        contentContainerStyle={styles.list}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true)
              void reload().finally(() => setRefreshing(false))
            }}
          />
        }
        ListEmptyComponent={
          <View style={styles.empty}>
            <Ionicons name="folder-open-outline" size={48} color={colors.muted} />
            <Text style={styles.emptyTitle}>{loadError ? 'Could not load cases' : rows.length === 0 ? 'No accepted cases yet' : 'No cases match these filters'}</Text>
            <Text style={styles.emptySub}>
              {loadError
                ? 'Use Retry above or pull down when your connection is stable.'
                : rows.length === 0
                  ? 'Cases you accept from New Matches appear here.'
                  : 'Change the tile, scope or filters above.'}
            </Text>
          </View>
        }
      />

      <OptionPickerSheet
        visible={picker !== null}
        title={activeFilter?.label || ''}
        options={[...(activeFilter?.options || [])]}
        emptyLabel={activeFilter?.all}
        selected={picker ? [filters[picker]] : []}
        onChange={(v) => picker && setFilters((prev) => ({ ...prev, [picker]: v[0] ?? '' }))}
        onClose={() => setPicker(null)}
      />

      {firm ? <CaseTeamSheet data={firm} assessmentId={assignId} refresh={reload} onClose={() => setAssignId(null)} /> : null}
    </View>
  )
}

function CaseCard({ row, showTeam, onAssign }: { row: CaseRow; showTeam: boolean; onAssign?: () => void }) {
  const stage = row.closed ? (
    <Pill label="Closed" />
  ) : row.stageKey === 'retained' && row.lifecycleLabel ? (
    <Pill label={row.lifecycleLabel} tone="success" />
  ) : (
    <Pill label={row.stageLabel} tone={STAGE_PILL[row.stageTone]} />
  )
  return (
    <TouchableOpacity style={styles.card} onPress={() => router.push(`/(app)/lead/${row.id}`)} activeOpacity={0.88}>
      <View style={styles.cardTop}>
        <Text style={styles.cardTitle} numberOfLines={1}>
          {row.client}
        </Text>
        <Pill label={row.dueLabel} tone={DUE_PILL[row.dueKey]} />
      </View>
      <Text style={styles.cardSub} numberOfLines={1}>
        {[row.typeLabel, row.venue].filter(Boolean).join(' · ')}
      </Text>
      <View style={styles.badges}>
        {stage}
        {row.litigationLabel ? <Pill label={row.litigationLabel} tone="warning" /> : null}
        <View style={styles.flex} />
        <Text style={styles.value}>{row.valueLabel}</Text>
      </View>
      <TouchableOpacity
        style={styles.action}
        onPress={() => openWebLinkInApp(row.actionHref)}
        accessibilityRole="link"
        accessibilityHint={row.actionHint}
      >
        <View style={[styles.dot, { backgroundColor: ACTION_DOT[row.actionTone] }]} />
        <Text style={styles.actionText}>{row.nextAction}</Text>
        <Ionicons name="arrow-forward" size={14} color={colors.primary} />
      </TouchableOpacity>
      {showTeam || row.unreadCount > 0 ? (
        <View style={styles.cardFoot}>
          {showTeam ? (
            <Text style={[styles.team, row.team.length === 0 && styles.unassigned]} numberOfLines={1}>
              <Ionicons name="people-outline" size={13} />{' '}
              {row.team.length ? `${row.team.slice(0, 2).join(', ')}${row.team.length > 2 ? ` +${row.team.length - 2}` : ''}` : 'Unassigned'}
            </Text>
          ) : (
            <View style={styles.flex} />
          )}
          {row.unreadCount > 0 ? (
            <View style={styles.unread}>
              <Ionicons name="chatbubble-ellipses-outline" size={14} color={colors.primary} />
              <Text style={styles.unreadText}>{row.unreadCount} unread</Text>
            </View>
          ) : null}
          {onAssign ? (
            <TouchableOpacity style={styles.assignBtn} onPress={onAssign} accessibilityRole="button" accessibilityLabel={`Assign ${row.client}`}>
              <Ionicons name="people" size={14} color={colors.text} />
              <Text style={styles.assignText}>Assign</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      ) : null}
    </TouchableOpacity>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.surface },
  flex: { flex: 1 },
  headerWrap: { gap: space.md, paddingTop: space.lg, paddingBottom: space.md },
  list: { paddingHorizontal: space.lg, paddingBottom: space.xxl },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.md,
    padding: space.md,
  },
  bannerAmber: { backgroundColor: colors.warningMuted, borderColor: colors.warning + '55' },
  bannerText: { flex: 1, fontSize: 14, fontWeight: '700', color: colors.text },
  bannerSub: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  tile: {
    flexGrow: 1,
    flexBasis: '45%',
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.md,
    padding: space.md,
  },
  tileWide: { flexBasis: '100%' },
  tileValue: { fontSize: 22, fontWeight: '800' },
  tileLabel: { fontSize: 12, fontWeight: '600', color: colors.textSecondary, marginTop: 2 },
  filterRow: { gap: space.sm, paddingRight: space.lg },
  filterChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radii.lg,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    maxWidth: 240,
  },
  filterChipOn: { backgroundColor: domains.casework.accent, borderColor: domains.casework.accent },
  filterText: { fontSize: 13, fontWeight: '600', color: colors.textSecondary, flexShrink: 1 },
  filterTextOn: { color: '#fff' },
  resetChip: { justifyContent: 'center', paddingHorizontal: space.sm },
  resetText: { fontSize: 13, fontWeight: '700', color: colors.primary },
  listHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: space.xs },
  listTitle: { fontSize: 18, fontWeight: '800', color: colors.text },
  legend: { flexDirection: 'row', flexWrap: 'wrap', columnGap: space.md, rowGap: 4 },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  legendText: { fontSize: 12, color: colors.textSecondary },
  dot: { width: 7, height: 7, borderRadius: 4 },
  card: {
    backgroundColor: colors.card,
    borderRadius: radii.lg,
    padding: space.lg,
    marginBottom: space.md,
    borderWidth: 1,
    borderColor: colors.border,
    gap: space.sm,
    ...shadows.card,
  },
  cardTop: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  cardTitle: { flex: 1, fontSize: 17, fontWeight: '700', color: colors.text },
  cardSub: { fontSize: 14, color: colors.textSecondary },
  badges: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 },
  value: { fontSize: 14, fontWeight: '800', color: colors.text },
  action: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', paddingVertical: 2 },
  // Solid underline — dashed textDecoration on iOS stretches the glyphs and looks
  // like a double space between words ("Schedule  consult", "Clear  tasks").
  actionText: { fontSize: 14, fontWeight: '700', color: colors.primary, textDecorationLine: 'underline' },
  cardFoot: { flexDirection: 'row', alignItems: 'center', gap: space.sm, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: space.sm },
  team: { flex: 1, fontSize: 13, color: colors.textSecondary },
  unassigned: { color: colors.muted },
  unread: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  unreadText: { fontSize: 13, fontWeight: '600', color: colors.primary },
  assignBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.sm,
    paddingHorizontal: space.sm,
    paddingVertical: 4,
  },
  assignText: { fontSize: 12, fontWeight: '700', color: colors.text },
  empty: { padding: 48, alignItems: 'center' },
  emptyTitle: { fontSize: 18, fontWeight: '700', color: colors.text, marginTop: space.md, textAlign: 'center' },
  emptySub: { fontSize: 14, color: colors.textSecondary, marginTop: 8, textAlign: 'center' },
})
