import { useCallback, useEffect, useState } from 'react'
import { RefreshControl, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { router } from 'expo-router'
import { Ionicons } from '@expo/vector-icons'
import {
  getPlaintiffCaseDashboard,
  getPlaintiffNegotiations,
  type PlaintiffNegotiationEntry,
} from '../../src/lib/api'
import { offerDecisionState, offerExpiryLabel } from '../../src/lib/plaintiffOffers'
import { InlineErrorBanner } from '../../src/components/InlineErrorBanner'
import { ScreenState } from '../../src/components/ScreenState'
import { colors, radii, shadows, space } from '../../src/theme/tokens'

type OfferRow = PlaintiffNegotiationEntry & { caseId: string }

export default function PlaintiffOffersScreen() {
  const [rows, setRows] = useState<OfferRow[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      setError(null)
      const dashboard = await getPlaintiffCaseDashboard()
      const cases = Array.isArray(dashboard?.cases) ? dashboard.cases : []
      const all = await Promise.all(
        cases.map(async (item: { id: string }) =>
          (await getPlaintiffNegotiations(item.id)).map((entry) => ({ ...entry, caseId: item.id }))
        )
      )
      setRows(all.flat().sort((a, b) => Date.parse(b.eventDate) - Date.parse(a.eventDate)))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load offers right now.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  if (loading && rows.length === 0) {
    return <ScreenState title="Loading offers" message="Checking for updates from your case team." loading />
  }

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => {
            setRefreshing(true)
            void load().finally(() => setRefreshing(false))
          }}
        />
      }
    >
      <Text style={styles.title}>Offers and decisions</Text>
      <Text style={styles.subtitle}>Review terms and supporting documents before responding.</Text>
      {error ? <InlineErrorBanner message={error} onAction={() => void load()} /> : null}
      {rows.length === 0 ? (
        <ScreenState
          icon="hand-left-outline"
          title="No offers yet"
          message="When your case team shares an offer or counteroffer, it will appear here."
        />
      ) : (
        rows.map((entry) => {
          const state = offerDecisionState(entry)
          const expiry = offerExpiryLabel(entry.expiresAt)
          return (
            <TouchableOpacity
              key={entry.id}
              style={styles.card}
              activeOpacity={0.85}
              onPress={() =>
                router.push({
                  pathname: '/(app)/offer/[eventId]',
                  params: { eventId: entry.id, caseId: entry.caseId },
                })
              }
            >
              <View style={styles.row}>
                <View style={styles.icon}>
                  <Ionicons name="cash-outline" size={22} color={colors.primary} />
                </View>
                <View style={styles.copy}>
                  <Text style={styles.kind}>{entry.eventType.replace(/_/g, ' ')}</Text>
                  <Text style={styles.amount}>
                    {typeof entry.amount === 'number'
                      ? entry.amount.toLocaleString(undefined, { style: 'currency', currency: 'USD' })
                      : 'Terms update'}
                  </Text>
                  <Text style={styles.meta}>
                    {new Date(entry.eventDate).toLocaleDateString()} · {state === 'pending' ? 'Decision needed' : state}
                    {expiry ? ` · ${expiry}` : ''}
                  </Text>
                </View>
                <Ionicons name="chevron-forward" size={20} color={colors.muted} />
              </View>
            </TouchableOpacity>
          )
        })
      )}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.surface },
  content: { padding: space.lg, paddingBottom: space.xxl },
  title: { fontSize: 26, fontWeight: '800', color: colors.text },
  subtitle: { fontSize: 14, lineHeight: 20, color: colors.textSecondary, marginTop: 4, marginBottom: space.lg },
  card: {
    backgroundColor: colors.card,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.lg,
    marginBottom: space.md,
    ...shadows.soft,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  icon: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: colors.primary + '14',
    alignItems: 'center',
    justifyContent: 'center',
  },
  copy: { flex: 1 },
  kind: { fontSize: 12, fontWeight: '800', color: colors.textSecondary, textTransform: 'uppercase' },
  amount: { fontSize: 20, fontWeight: '800', color: colors.text, marginTop: 3 },
  meta: { fontSize: 12, color: colors.textSecondary, marginTop: 5, textTransform: 'capitalize' },
})
