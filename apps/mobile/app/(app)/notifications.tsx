import { useCallback, useMemo, useState } from 'react'
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { router, useFocusEffect } from 'expo-router'
import { Ionicons } from '@expo/vector-icons'
import {
  getAttorneyNotifications,
  markAllAttorneyNotificationsRead,
  markAttorneyNotificationRead,
  type AttorneyNotification,
} from '../../src/lib/api'
import { groupNotificationsByCase, mobileTargetForNotification, caseTarget } from '../../src/lib/webRoutes'
import { openMobileTarget } from '../../src/lib/attorneyQueueNav'
import { useAttorneyDashboardData } from '../../src/contexts/AttorneyDashboardContext'
import { ScreenState } from '../../src/components/ScreenState'
import { colors, radii, shadows, space } from '../../src/theme/tokens'

const INITIAL_LIMIT = 30
const MAX_LIMIT = 100

function iconFor(type: string): { icon: keyof typeof Ionicons.glyphMap; color: string } {
  switch (type) {
    case 'attorney.case_routed':
      return { icon: 'sparkles-outline', color: colors.primary }
    case 'attorney.case_expiring':
      return { icon: 'time-outline', color: colors.warning }
    case 'attorney.case_expired':
      return { icon: 'timer-outline', color: colors.danger }
    case 'attorney.doc_uploaded':
      return { icon: 'document-text-outline', color: '#2563eb' }
    case 'attorney.new_message':
    case 'attorney.plaintiff_replied':
      return { icon: 'chatbubble-outline', color: colors.primary }
    case 'attorney.consult_scheduled':
      return { icon: 'calendar-outline', color: colors.success }
    default:
      return { icon: 'notifications-outline', color: colors.textSecondary }
  }
}

function relativeTime(iso: string): string {
  const then = new Date(iso).getTime()
  if (Number.isNaN(then)) return ''
  const mins = Math.round((Date.now() - then) / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  const hours = Math.round(mins / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.round(hours / 24)
  if (days < 7) return `${days}d ago`
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

export default function NotificationsScreen() {
  const { refresh: refreshDashboard } = useAttorneyDashboardData()
  const [items, setItems] = useState<AttorneyNotification[]>([])
  const [unreadCount, setUnreadCount] = useState(0)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [failed, setFailed] = useState(false)
  const [limit, setLimit] = useState(INITIAL_LIMIT)
  const [filter, setFilter] = useState<'all' | 'unread'>('all')

  const load = useCallback(async (lim: number) => {
    try {
      const res = await getAttorneyNotifications(lim)
      setItems(res.notifications)
      setUnreadCount(res.unreadCount)
      setFailed(false)
    } catch {
      setFailed(true)
    } finally {
      setLoading(false)
    }
  }, [])

  useFocusEffect(
    useCallback(() => {
      void load(limit)
    }, [load, limit])
  )

  const openItem = (n: AttorneyNotification) => {
    if (!n.read) {
      setItems((prev) => prev.map((it) => (it.id === n.id ? { ...it, read: true } : it)))
      setUnreadCount((c) => Math.max(0, c - 1))
      markAttorneyNotificationRead(n.id).catch(() => undefined)
    }
    const target = mobileTargetForNotification(n)
    if (target) openMobileTarget(target)
  }

  const markAll = async () => {
    setItems((prev) => prev.map((it) => ({ ...it, read: true })))
    setUnreadCount(0)
    try {
      await markAllAttorneyNotificationsRead()
      void refreshDashboard({ silent: true })
    } catch {
      /* next load reconciles */
    }
  }

  const visible = useMemo(() => (filter === 'unread' ? items.filter((n) => !n.read) : items), [items, filter])
  const groups = useMemo(() => groupNotificationsByCase(visible), [visible])
  const canLoadMore = items.length >= limit && limit < MAX_LIMIT

  if (loading && items.length === 0) {
    return <ScreenState title="Loading notifications" message="New matches, deadlines, documents and messages." loading />
  }

  const chip = (key: 'all' | 'unread', label: string, count?: number) => (
    <TouchableOpacity
      onPress={() => setFilter(key)}
      style={[styles.chip, filter === key && styles.chipOn]}
      accessibilityRole="button"
      accessibilityState={{ selected: filter === key }}
    >
      <Text style={[styles.chipText, filter === key && styles.chipTextOn]}>{label}</Text>
      {count ? <Text style={[styles.chipCount, filter === key && styles.chipCountOn]}>{count}</Text> : null}
    </TouchableOpacity>
  )

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => {
            setRefreshing(true)
            void load(limit).finally(() => setRefreshing(false))
          }}
        />
      }
    >
      <Text style={styles.intro}>New matches, deadlines, documents, messages, and case activity — all in one place.</Text>
      <View style={styles.toolbar}>
        <View style={styles.chips}>
          {chip('all', 'All')}
          {chip('unread', 'Unread', unreadCount)}
        </View>
        {unreadCount > 0 ? (
          <TouchableOpacity onPress={() => void markAll()} style={styles.markAll} accessibilityRole="button">
            <Ionicons name="checkmark-done-outline" size={16} color={colors.textSecondary} />
            <Text style={styles.markAllText}>Mark all read</Text>
          </TouchableOpacity>
        ) : null}
      </View>

      {failed && items.length === 0 ? (
        <Text style={styles.empty}>Couldn't load notifications. Pull down to try again.</Text>
      ) : visible.length === 0 ? (
        <Text style={styles.empty}>
          {filter === 'unread'
            ? "You're all caught up. No unread notifications."
            : 'No notifications yet. New matches, deadlines, and case activity will show up here.'}
        </Text>
      ) : (
        groups.map((group) => (
          <View key={group.key} style={styles.group}>
            <View style={styles.groupHead}>
              {group.label ? (
                <TouchableOpacity
                  style={styles.groupTitleWrap}
                  onPress={() => openMobileTarget(caseTarget(group.key))}
                  accessibilityRole="link"
                >
                  <Text style={[styles.groupTitle, styles.groupLink]} numberOfLines={1}>
                    {group.label}
                  </Text>
                  {group.caseId ? <Text style={styles.caseId}>{group.caseId}</Text> : null}
                </TouchableOpacity>
              ) : (
                <Text style={styles.groupTitle}>General</Text>
              )}
              {group.unread > 0 ? <Text style={styles.newPill}>{group.unread} new</Text> : null}
            </View>
            <View style={styles.card}>
              {group.items.map((n, i) => {
                const meta = iconFor(n.type)
                return (
                  <TouchableOpacity
                    key={n.id}
                    onPress={() => openItem(n)}
                    style={[styles.row, i > 0 && styles.rowDivider, !n.read && styles.rowUnread]}
                    accessibilityRole="button"
                  >
                    <View style={[styles.iconWrap, { backgroundColor: `${meta.color}18` }]}>
                      <Ionicons name={meta.icon} size={18} color={meta.color} />
                    </View>
                    <View style={styles.rowBody}>
                      <View style={styles.rowTop}>
                        <Text style={styles.title} numberOfLines={2}>
                          {n.title}
                        </Text>
                        <Text style={styles.time}>{relativeTime(n.createdAt)}</Text>
                      </View>
                      {n.body ? <Text style={styles.body}>{n.body}</Text> : null}
                    </View>
                    {!n.read ? <View style={styles.dot} /> : null}
                  </TouchableOpacity>
                )
              })}
            </View>
          </View>
        ))
      )}

      {canLoadMore ? (
        <TouchableOpacity
          style={styles.loadMore}
          onPress={() => setLimit((l) => Math.min(MAX_LIMIT, l + INITIAL_LIMIT))}
          disabled={loading}
          accessibilityRole="button"
        >
          {loading ? <ActivityIndicator size="small" color={colors.primary} /> : <Text style={styles.loadMoreText}>Load more</Text>}
        </TouchableOpacity>
      ) : null}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.surface },
  content: { padding: space.lg, paddingBottom: space.xxl },
  intro: { fontSize: 13, color: colors.textSecondary, lineHeight: 18 },
  toolbar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: space.md },
  chips: { flexDirection: 'row', gap: space.sm },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: space.md,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
  },
  chipOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipText: { fontSize: 13, fontWeight: '700', color: colors.textSecondary },
  chipTextOn: { color: '#fff' },
  chipCount: { fontSize: 11, fontWeight: '700', color: colors.textSecondary },
  chipCountOn: { color: '#fff' },
  markAll: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  markAllText: { fontSize: 13, fontWeight: '600', color: colors.textSecondary },
  empty: { fontSize: 14, color: colors.textSecondary, textAlign: 'center', marginTop: space.xxl, lineHeight: 20 },
  group: { marginTop: space.lg },
  groupHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: space.sm },
  groupTitleWrap: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flexShrink: 1 },
  groupTitle: { fontSize: 14, fontWeight: '700', color: colors.text, flexShrink: 1 },
  groupLink: { color: colors.primaryDark },
  caseId: { fontSize: 11, color: colors.muted },
  newPill: {
    fontSize: 11,
    fontWeight: '700',
    color: colors.danger,
    backgroundColor: colors.dangerMuted,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    overflow: 'hidden',
  },
  card: {
    backgroundColor: colors.card,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
    ...shadows.soft,
  },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md, padding: space.md },
  rowDivider: { borderTopWidth: 1, borderTopColor: colors.border },
  rowUnread: { backgroundColor: '#f0f9ff' },
  iconWrap: { width: 36, height: 36, borderRadius: radii.md, alignItems: 'center', justifyContent: 'center' },
  rowBody: { flex: 1 },
  rowTop: { flexDirection: 'row', justifyContent: 'space-between', gap: space.sm },
  title: { flex: 1, fontSize: 14, fontWeight: '700', color: colors.text },
  time: { fontSize: 11, color: colors.muted },
  body: { fontSize: 13, color: colors.textSecondary, marginTop: 2, lineHeight: 18 },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.danger, marginTop: 6 },
  loadMore: {
    alignSelf: 'center',
    marginTop: space.lg,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
  },
  loadMoreText: { fontSize: 13, fontWeight: '700', color: colors.textSecondary },
})
