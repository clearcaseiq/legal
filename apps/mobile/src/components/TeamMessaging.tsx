/**
 * Team chat and mentions, the two firm-side tabs of the web Messages hub
 * (TeamMessagesPage / ActivityPage). Team chat is one-to-one direct messages
 * between firm members; mentions are case-discussion comments that @-mention you.
 */
import { useCallback, useState } from 'react'
import { FlatList, RefreshControl, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { router, useFocusEffect } from 'expo-router'
import { Ionicons } from '@expo/vector-icons'
import { getApiErrorMessage, getFirmActivity, getFirmColleagues, type ActivityItem, type FirmColleague } from '../lib/api'
import { formatClaimType } from '../lib/formatLead'
import { InlineErrorBanner } from './InlineErrorBanner'
import { ScreenState } from './ScreenState'
import { colors, radii, shadows, space } from '../theme/tokens'

function relativeTime(iso?: string | null) {
  if (!iso) return ''
  const ms = Date.now() - new Date(iso).getTime()
  if (!Number.isFinite(ms)) return ''
  const mins = Math.round(ms / 60000)
  if (mins < 1) return 'now'
  if (mins < 60) return `${mins}m`
  const hours = Math.round(mins / 60)
  if (hours < 24) return `${hours}h`
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

export function TeamChatList() {
  const [colleagues, setColleagues] = useState<FirmColleague[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [noFirm, setNoFirm] = useState(false)

  const load = useCallback(async () => {
    try {
      setError(null)
      setNoFirm(false)
      const data = await getFirmColleagues()
      setColleagues(
        [...data.colleagues].sort(
          (a, b) => new Date(b.lastMessageAt || 0).getTime() - new Date(a.lastMessageAt || 0).getTime() || a.name.localeCompare(b.name)
        )
      )
    } catch (err) {
      if ((err as { response?: { status?: number } })?.response?.status === 404) setNoFirm(true)
      else setError(getApiErrorMessage(err))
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

  if (loading) return <ScreenState title="Loading team" message="Fetching your firm colleagues." loading />
  if (noFirm) {
    return (
      <ScreenState
        icon="people-outline"
        title="Team chat is for firms"
        message="Once your account is part of a law firm on ClearCaseIQ, you can message your colleagues here."
      />
    )
  }

  return (
    <FlatList
      data={colleagues}
      keyExtractor={(c) => c.userId}
      contentContainerStyle={[styles.list, colleagues.length === 0 && styles.listEmpty]}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load() }} />}
      ListHeaderComponent={error ? <InlineErrorBanner message={error} onAction={() => void load()} /> : null}
      ListEmptyComponent={
        <View style={styles.empty}>
          <Ionicons name="people-outline" size={48} color={colors.muted} />
          <Text style={styles.emptyTitle}>No teammates yet</Text>
          <Text style={styles.emptySub}>Colleagues in your firm appear here so you can message them directly.</Text>
        </View>
      }
      renderItem={({ item }) => (
        <TouchableOpacity
          style={styles.card}
          activeOpacity={0.88}
          onPress={() => router.push({ pathname: '/(app)/team/[userId]', params: { userId: item.userId, name: item.name } })}
        >
          <View style={styles.cardTop}>
            <View style={styles.avatar}>
              <Text style={styles.avatarText}>{(item.name || item.email || '?').slice(0, 1).toUpperCase()}</Text>
            </View>
            <View style={styles.cardBody}>
              <Text style={styles.name}>{item.name || item.email}</Text>
              <Text style={styles.meta}>{[item.title || (item.isAttorney ? 'Attorney' : null), item.role].filter(Boolean).join(' · ')}</Text>
            </View>
            <View style={styles.right}>
              {item.lastMessageAt ? <Text style={styles.time}>{relativeTime(item.lastMessageAt)}</Text> : null}
              {item.unreadCount > 0 ? (
                <View style={styles.badge}>
                  <Text style={styles.badgeText}>{item.unreadCount > 99 ? '99+' : item.unreadCount}</Text>
                </View>
              ) : null}
            </View>
          </View>
          {item.lastMessage ? (
            <Text style={styles.preview} numberOfLines={2}>
              {item.lastMessage.fromMe ? 'You: ' : ''}
              {item.lastMessage.body}
            </Text>
          ) : null}
        </TouchableOpacity>
      )}
    />
  )
}

export function MentionsList() {
  const [items, setItems] = useState<ActivityItem[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      setError(null)
      const data = await getFirmActivity()
      setItems(data.mentions)
    } catch (err) {
      setError(getApiErrorMessage(err))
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

  if (loading) return <ScreenState title="Loading mentions" message="Fetching case comments that mention you." loading />

  return (
    <FlatList
      data={items}
      keyExtractor={(i) => i.id}
      contentContainerStyle={[styles.list, items.length === 0 && styles.listEmpty]}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load() }} />}
      ListHeaderComponent={error ? <InlineErrorBanner message={error} onAction={() => void load()} /> : null}
      ListEmptyComponent={
        <View style={styles.empty}>
          <Ionicons name="at-outline" size={48} color={colors.muted} />
          <Text style={styles.emptyTitle}>No mentions</Text>
          <Text style={styles.emptySub}>When a teammate @-mentions you in a case discussion, it shows up here.</Text>
        </View>
      }
      renderItem={({ item }) => (
        <TouchableOpacity
          style={styles.card}
          activeOpacity={0.88}
          onPress={() => router.push({ pathname: '/(app)/lead/[id]', params: { id: item.leadId } })}
        >
          <View style={styles.cardTop}>
            <View style={styles.cardBody}>
              <Text style={styles.name}>{item.author}</Text>
              <Text style={styles.meta}>
                {[item.caseName || (item.claimType ? formatClaimType(item.claimType) : 'Case'), item.threadTitle].filter(Boolean).join(' · ')}
              </Text>
            </View>
            <Text style={styles.time}>{relativeTime(item.at)}</Text>
          </View>
          <Text style={styles.preview} numberOfLines={3}>
            {item.snippet}
          </Text>
        </TouchableOpacity>
      )}
    />
  )
}

const styles = StyleSheet.create({
  list: { padding: space.lg, paddingBottom: space.xl * 2 },
  listEmpty: { flexGrow: 1, justifyContent: 'center' },
  card: {
    backgroundColor: colors.card,
    borderRadius: radii.lg,
    padding: space.lg,
    marginBottom: space.md,
    borderWidth: 1,
    borderColor: colors.border,
    ...shadows.soft,
  },
  cardTop: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  cardBody: { flex: 1 },
  avatar: { width: 36, height: 36, borderRadius: 18, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  avatarText: { color: '#fff', fontWeight: '800', fontSize: 15 },
  name: { fontSize: 16, fontWeight: '700', color: colors.text },
  meta: { marginTop: 2, fontSize: 12, color: colors.textSecondary },
  right: { alignItems: 'flex-end', gap: 4 },
  time: { fontSize: 12, color: colors.textSecondary },
  badge: { minWidth: 22, paddingHorizontal: 6, height: 22, borderRadius: 11, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  badgeText: { color: '#fff', fontSize: 12, fontWeight: '800' },
  preview: { marginTop: space.sm, fontSize: 14, lineHeight: 20, color: colors.textSecondary },
  empty: { alignItems: 'center', paddingHorizontal: space.xl, gap: space.sm },
  emptyTitle: { fontSize: 17, fontWeight: '700', color: colors.text },
  emptySub: { fontSize: 14, lineHeight: 20, color: colors.textSecondary, textAlign: 'center' },
})
