/**
 * Firm Dashboard, mirroring the web /firm-dashboard page: Overview, New Leads,
 * Active Cases, Team & Roles, Firm Templates, Workflow and Time & Billing, each
 * shown only when the member's firm role allows it.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Image, RefreshControl, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router'
import { getApiErrorMessage, toAbsoluteApiUrl } from '../../src/lib/api'
import { getFirmDashboard, getFirmTeamCaseload, type FirmCaseloadData, type FirmDashboardData } from '../../src/lib/firmApi'
import { canSeeFirmTab, FIRM_TABS, firmAbilities, formatRole, isFirmTab, landingTab, type CaseloadStatus, type FirmTabKey } from '../../src/lib/firmDashboard'
import { ScreenState } from '../../src/components/ScreenState'
import { ActiveCasesTab } from '../../src/components/firm/ActiveCasesTab'
import { NewLeadsTab } from '../../src/components/firm/NewLeadsTab'
import { OverviewTab } from '../../src/components/firm/OverviewTab'
import { TeamTab } from '../../src/components/firm/TeamTab'
import { TemplatesTab } from '../../src/components/firm/TemplatesTab'
import { TimeBillingTab } from '../../src/components/firm/TimeBillingTab'
import { WorkflowTab } from '../../src/components/firm/WorkflowTab'
import type { PeopleFilter } from '../../src/components/firm/firmContext'
import { colors, radii, space } from '../../src/theme/tokens'

const NO_FIRM = 'No law firm associated with this attorney'

export default function FirmDashboardScreen() {
  const params = useLocalSearchParams<{ tab?: string }>()
  const requestedTab = isFirmTab(params.tab) ? params.tab : null
  const [data, setData] = useState<FirmDashboardData | null>(null)
  const [caseload, setCaseload] = useState<FirmCaseloadData | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<FirmTabKey>(requestedTab ?? 'overview')
  const [peopleFilter, setPeopleFilter] = useState<PeopleFilter>('all')
  const [caseloadStatus, setCaseloadStatus] = useState<CaseloadStatus>('all')
  const [caseloadMember, setCaseloadMember] = useState('all')
  const [pendingAttorney, setPendingAttorney] = useState<{ attorneyId: string } | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const landingApplied = useRef(false)
  const scrollRef = useRef<ScrollView>(null)

  const load = useCallback(async () => {
    try {
      const [summary, teams] = await Promise.all([getFirmDashboard(), getFirmTeamCaseload().catch(() => null)])
      setData(summary)
      setCaseload(teams)
      setError(null)
    } catch (err) {
      setError(getApiErrorMessage(err) || 'Failed to load firm dashboard.')
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [])

  useFocusEffect(
    useCallback(() => {
      void load()
    }, [load])
  )

  useEffect(() => {
    if (requestedTab) setTab(requestedTab)
  }, [requestedTab])

  const workspace = data?.workspace
  const visibleTabs = useMemo(
    () => FIRM_TABS.filter((t) => canSeeFirmTab(t.id, workspace?.currentRole, workspace?.permissions || [])),
    [workspace?.currentRole, workspace?.permissions]
  )
  const canSeeTab = useCallback((k: FirmTabKey) => visibleTabs.some((t) => t.id === k), [visibleTabs])
  const abilities = useMemo(() => firmAbilities(workspace), [workspace])

  useEffect(() => {
    if (landingApplied.current || !workspace) return
    landingApplied.current = true
    setTab(landingTab(requestedTab, workspace.currentRole, workspace.permissions || []))
  }, [workspace, requestedTab])

  useEffect(() => {
    if (visibleTabs.length > 0 && !visibleTabs.some((t) => t.id === tab)) setTab(visibleTabs[0].id)
  }, [visibleTabs, tab])

  const goToTab = useCallback(
    (k: FirmTabKey, opts?: { people?: PeopleFilter; status?: CaseloadStatus; member?: string }) => {
      if (!canSeeTab(k)) return
      if (opts?.people) setPeopleFilter(opts.people)
      if (opts?.status) setCaseloadStatus(opts.status)
      if (opts?.member) setCaseloadMember(opts.member)
      setTab(k)
      scrollRef.current?.scrollTo({ y: 0, animated: true })
    },
    [canSeeTab]
  )

  const refresh = useCallback(async () => {
    await load()
  }, [load])

  const onPullRefresh = () => {
    setRefreshing(true)
    setReloadKey((k) => k + 1)
    void load()
  }

  const clearPendingAttorney = useCallback(() => setPendingAttorney(null), [])

  if (loading && !data) return <ScreenState title="Loading firm dashboard…" loading />

  if (error === NO_FIRM) {
    return (
      <ScreenState
        icon="business-outline"
        title="Firm dashboard is not set up yet"
        message="This attorney account is not linked to a law firm, so firm-level team management is unavailable."
        actionLabel="Back to dashboard"
        onAction={() => router.back()}
      />
    )
  }

  if (!data) {
    return <ScreenState icon="alert-circle-outline" title="Couldn't load the firm dashboard" message={error ?? undefined} actionLabel="Try again" onAction={() => void load()} />
  }

  const firm = data.firm
  const metrics = data.metrics
  const shownTab = canSeeTab(tab) ? tab : null
  const tabProps = { data, caseload, abilities, canSeeTab, goToTab, refresh }

  return (
    <ScrollView
      ref={scrollRef}
      style={styles.screen}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onPullRefresh} tintColor={colors.primary} />}
    >
      <View style={styles.header}>
        {firm.logoUrl ? (
          <Image source={{ uri: toAbsoluteApiUrl(firm.logoUrl) }} style={styles.logo} resizeMode="contain" accessibilityLabel={`${firm.name} logo`} />
        ) : (
          <View style={[styles.logo, styles.logoFallback]}>
            <Ionicons name="business" size={28} color={colors.primary} />
          </View>
        )}
        <View style={styles.flex}>
          <Text style={styles.firmName}>{firm.name}</Text>
          <Text style={styles.firmMeta}>
            {firm.city && firm.state ? `${firm.city}, ${firm.state}` : 'Firm workspace'}
            {workspace?.currentRole ? ` · ${formatRole(workspace.currentRole)}` : ''}
          </Text>
        </View>
      </View>
      <View style={styles.badges}>
        <TouchableOpacity style={[styles.badge, styles.badgeBrand]} disabled={!canSeeTab('team')} onPress={() => goToTab('team', { people: 'attorneys' })} accessibilityRole="button">
          <Text style={[styles.badgeText, { color: colors.primary }]}>{metrics.attorneyCount} attorneys</Text>
        </TouchableOpacity>
        <TouchableOpacity style={[styles.badge, styles.badgeBlue]} disabled={!canSeeTab('caseload')} onPress={() => goToTab('caseload')} accessibilityRole="button">
          <Text style={[styles.badgeText, { color: '#0369a1' }]}>{metrics.activeCases || 0} active cases</Text>
        </TouchableOpacity>
      </View>

      {error ? <Text style={styles.inlineError}>{error}</Text> : null}

      {visibleTabs.length > 0 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tabs}>
          {visibleTabs.map((t) => {
            const active = tab === t.id
            return (
              <TouchableOpacity key={t.id} style={[styles.tab, active && styles.tabOn]} onPress={() => setTab(t.id)} accessibilityRole="tab" accessibilityState={{ selected: active }}>
                <Text style={[styles.tabText, active && styles.tabTextOn]}>{t.label}</Text>
              </TouchableOpacity>
            )
          })}
        </ScrollView>
      ) : (
        <View style={styles.emptyCard}>
          <Text style={styles.emptyTitle}>Nothing to show yet</Text>
          <Text style={styles.emptyText}>Your firm role doesn't include access to cases or firm data. Ask your firm admin to update your permissions.</Text>
        </View>
      )}

      {shownTab === 'overview' ? (
        <OverviewTab
          {...tabProps}
          onOpenAttorney={(attorneyId) => {
            setPendingAttorney({ attorneyId })
            goToTab('team')
          }}
        />
      ) : null}
      {shownTab === 'newleads' ? <NewLeadsTab key={reloadKey} refresh={refresh} /> : null}
      {shownTab === 'caseload' ? (
        <ActiveCasesTab {...tabProps} status={caseloadStatus} setStatus={setCaseloadStatus} member={caseloadMember} setMember={setCaseloadMember} />
      ) : null}
      {shownTab === 'team' ? (
        <TeamTab {...tabProps} peopleFilter={peopleFilter} setPeopleFilter={setPeopleFilter} pendingOpen={pendingAttorney} onPendingConsumed={clearPendingAttorney} />
      ) : null}
      {shownTab === 'templates' ? <TemplatesTab key={reloadKey} /> : null}
      {shownTab === 'workflow' ? <WorkflowTab key={reloadKey} /> : null}
      {shownTab === 'time' ? <TimeBillingTab key={reloadKey} /> : null}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.surface },
  content: { padding: space.lg, paddingBottom: space.xxl, gap: space.md },
  flex: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  logo: { width: 56, height: 56, borderRadius: radii.lg, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  logoFallback: { alignItems: 'center', justifyContent: 'center', backgroundColor: '#eef2ff', borderColor: '#eef2ff' },
  firmName: { fontSize: 22, fontWeight: '800', color: colors.text },
  firmMeta: { fontSize: 13, color: colors.textSecondary, marginTop: 2 },
  badges: { flexDirection: 'row', gap: space.sm },
  badge: { borderRadius: 999, paddingHorizontal: space.md, paddingVertical: 6 },
  badgeBrand: { backgroundColor: '#eef2ff' },
  badgeBlue: { backgroundColor: '#e0f2fe' },
  badgeText: { fontSize: 13, fontWeight: '700' },
  inlineError: { fontSize: 13, color: colors.danger },
  tabs: { gap: space.xs, padding: space.xs, backgroundColor: colors.card, borderRadius: radii.md, borderWidth: 1, borderColor: colors.border },
  tab: { paddingHorizontal: space.md, paddingVertical: space.sm, borderRadius: radii.sm },
  tabOn: { backgroundColor: colors.primary },
  tabText: { fontSize: 14, fontWeight: '700', color: colors.textSecondary },
  tabTextOn: { color: '#fff' },
  emptyCard: { backgroundColor: colors.card, borderRadius: radii.md, borderWidth: 1, borderColor: colors.border, padding: space.xl, alignItems: 'center', gap: space.xs },
  emptyTitle: { fontSize: 16, fontWeight: '700', color: colors.text },
  emptyText: { fontSize: 13, color: colors.textSecondary, textAlign: 'center' },
})
