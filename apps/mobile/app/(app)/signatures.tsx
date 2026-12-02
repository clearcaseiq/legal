/**
 * Cross-case e-signatures, mirroring the web Documents & E-sign hub: what is
 * waiting on your countersignature first, then every envelope across your cases.
 */
import { useCallback, useState } from 'react'
import { Alert, Linking, RefreshControl, ScrollView, StyleSheet, Text, TouchableOpacity, View, ActivityIndicator } from 'react-native'
import { router, useFocusEffect } from 'expo-router'
import { Ionicons } from '@expo/vector-icons'
import {
  getAllEnvelopes,
  getApiErrorMessage,
  getCountersignQueue,
  resendCountersignEmail,
  type CountersignItem,
  type FirmEnvelope,
} from '../../src/lib/api'
import { formatClaimType } from '../../src/lib/formatLead'
import { DomainBreadcrumb } from '../../src/components/DomainBreadcrumb'
import { InlineErrorBanner } from '../../src/components/InlineErrorBanner'
import { ScreenState } from '../../src/components/ScreenState'
import { colors, radii, shadows, space } from '../../src/theme/tokens'

const FILTERS = [
  { id: 'open', label: 'Awaiting', statuses: ['draft', 'sent', 'viewed'] },
  { id: 'signed', label: 'Signed', statuses: ['signed'] },
  { id: 'other', label: 'Declined / expired', statuses: ['declined', 'voided', 'expired'] },
] as const

function titleCase(value?: string | null) {
  return value ? value.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()) : ''
}

function shortDate(iso?: string | null) {
  if (!iso) return null
  const d = new Date(iso)
  return Number.isFinite(d.getTime()) ? d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : null
}

export default function SignaturesScreen() {
  const [queue, setQueue] = useState<CountersignItem[]>([])
  const [envelopes, setEnvelopes] = useState<FirmEnvelope[]>([])
  const [filter, setFilter] = useState<(typeof FILTERS)[number]['id']>('open')
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  const load = useCallback(async () => {
    const [q, e] = await Promise.allSettled([getCountersignQueue(), getAllEnvelopes()])
    if (q.status === 'fulfilled') setQueue(q.value)
    if (e.status === 'fulfilled') setEnvelopes(e.value)
    setError(q.status === 'rejected' && e.status === 'rejected' ? getApiErrorMessage(e.reason) : null)
    setLoading(false)
    setRefreshing(false)
  }, [])

  useFocusEffect(
    useCallback(() => {
      void load()
    }, [load])
  )

  async function resend(item: CountersignItem) {
    setBusyId(item.id)
    try {
      await resendCountersignEmail(item.id)
      Alert.alert('Signing email sent', 'Check your inbox for the countersign link.')
    } catch (err) {
      Alert.alert('Could not resend', getApiErrorMessage(err))
    } finally {
      setBusyId(null)
    }
  }

  if (loading) return <ScreenState title="Loading signatures" message="Fetching e-sign requests across your cases." loading />

  const statuses = FILTERS.find((f) => f.id === filter)?.statuses as readonly string[]
  const shown = envelopes.filter((e) => statuses.includes(e.status))

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.pad}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load() }} />}
    >
      <DomainBreadcrumb domain="casework" title="Signatures" subtitle="E-sign requests across your cases" />
      {error ? <InlineErrorBanner message={error} onAction={() => void load()} /> : null}

      <Text style={styles.section}>Waiting on your countersignature</Text>
      {queue.length === 0 ? (
        <Text style={styles.empty}>Nothing to countersign right now.</Text>
      ) : (
        queue.map((item) => (
          <View key={item.id} style={[styles.card, styles.cardUrgent]}>
            <Text style={styles.title}>{item.title}</Text>
            <Text style={styles.meta}>
              {[item.clientName, shortDate(item.clientSignedAt) ? `Client signed ${shortDate(item.clientSignedAt)}` : null].filter(Boolean).join(' · ')}
            </Text>
            <View style={styles.actions}>
              {item.countersignUrl ? (
                <TouchableOpacity style={styles.primary} onPress={() => void Linking.openURL(item.countersignUrl as string)}>
                  <Text style={styles.primaryText}>Countersign</Text>
                </TouchableOpacity>
              ) : (
                <TouchableOpacity style={styles.primary} onPress={() => void resend(item)} disabled={busyId === item.id}>
                  {busyId === item.id ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryText}>Resend my signing email</Text>}
                </TouchableOpacity>
              )}
              <TouchableOpacity style={styles.ghost} onPress={() => router.push({ pathname: '/(app)/lead/[id]', params: { id: item.leadId, tab: 'documents' } })}>
                <Text style={styles.ghostText}>Open case</Text>
              </TouchableOpacity>
            </View>
          </View>
        ))
      )}

      <Text style={styles.section}>All envelopes</Text>
      <View style={styles.filters}>
        {FILTERS.map((f) => {
          const on = f.id === filter
          const count = envelopes.filter((e) => (f.statuses as readonly string[]).includes(e.status)).length
          return (
            <TouchableOpacity key={f.id} style={[styles.chip, on && styles.chipOn]} onPress={() => setFilter(f.id)}>
              <Text style={[styles.chipText, on && styles.chipTextOn]}>{`${f.label} (${count})`}</Text>
            </TouchableOpacity>
          )
        })}
      </View>
      {shown.length === 0 ? <Text style={styles.empty}>No envelopes here.</Text> : null}
      {shown.map((env) => (
        <TouchableOpacity
          key={env.id}
          style={styles.card}
          activeOpacity={0.88}
          onPress={() => router.push({ pathname: '/(app)/lead/[id]', params: { id: env.leadId, tab: 'documents' } })}
        >
          <View style={styles.cardTop}>
            <View style={styles.cardBody}>
              <Text style={styles.title}>{env.title}</Text>
              <Text style={styles.meta}>
                {[env.clientName || env.signerName, env.claimType ? formatClaimType(env.claimType) : null].filter(Boolean).join(' · ')}
              </Text>
              <Text style={styles.meta}>
                {[titleCase(env.status), shortDate(env.signedAt || env.sentAt || env.createdAt)].filter(Boolean).join(' · ')}
              </Text>
            </View>
            <Ionicons name="chevron-forward" size={18} color={colors.muted} />
          </View>
        </TouchableOpacity>
      ))}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.surface },
  pad: { padding: space.lg, paddingBottom: space.xl * 2 },
  section: { fontSize: 12, fontWeight: '800', color: colors.textSecondary, textTransform: 'uppercase', letterSpacing: 0.5, marginTop: space.lg, marginBottom: space.sm },
  empty: { fontSize: 14, color: colors.textSecondary, marginBottom: space.md },
  card: {
    backgroundColor: colors.card,
    borderRadius: radii.lg,
    padding: space.lg,
    marginBottom: space.md,
    borderWidth: 1,
    borderColor: colors.border,
    ...shadows.soft,
  },
  cardUrgent: { borderColor: colors.warning + '99', backgroundColor: colors.warningMuted },
  cardTop: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  cardBody: { flex: 1 },
  title: { fontSize: 15, fontWeight: '700', color: colors.text },
  meta: { marginTop: 2, fontSize: 13, color: colors.textSecondary },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginTop: space.md },
  primary: { borderRadius: radii.md, backgroundColor: colors.primary, paddingHorizontal: space.md, paddingVertical: space.sm, minHeight: 38, justifyContent: 'center' },
  primaryText: { color: '#fff', fontWeight: '800', fontSize: 14 },
  ghost: { borderRadius: radii.md, borderWidth: 1, borderColor: colors.border, paddingHorizontal: space.md, paddingVertical: space.sm, minHeight: 38, justifyContent: 'center' },
  ghostText: { color: colors.primaryDark, fontWeight: '700', fontSize: 14 },
  filters: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginBottom: space.md },
  chip: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 999, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  chipOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipText: { fontSize: 13, fontWeight: '700', color: colors.textSecondary },
  chipTextOn: { color: '#fff' },
})
