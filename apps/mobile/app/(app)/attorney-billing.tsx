import { useCallback, useEffect, useRef, useState } from 'react'
import { AppState, Linking, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useFocusEffect, useLocalSearchParams } from 'expo-router'
import {
  createAttorneyPaymentMethodSetupSession,
  createLeadCreditCheckoutSession,
  createPlatformSubscriptionCheckoutSession,
  createStripePortalSession,
  getApiErrorMessage,
  getMyAttorneyProfile,
  getPlatformPaymentHistory,
  type PlatformPaymentHistory,
} from '../../src/lib/api'
import { webLink } from '../../src/lib/legalLinks'
import { billingStatusMessage, formatMoney, formatPaymentDate, paymentStatusLabel, paymentStatusTone } from '../../src/lib/platformBilling'
import { KeyValue, Notice, Pill, PrimaryButton, SettingsCard, StatTile, settingsStyles } from '../../src/components/SettingsUi'
import { colors, radii, space } from '../../src/theme/tokens'

const BILLING_CARDS = [
  { title: 'Payment Method', description: 'Add or update the credit card used for routing fees, subscriptions, and lead credits.' },
  { title: 'Subscription', description: 'Choose a CaseIQ plan with included accepted cases each month.' },
  { title: 'Invoices & Receipts', description: 'Stripe receipts are emailed automatically after successful payments.' },
]

type BillingProfile = {
  stripeCustomerId?: string | null
  subscriptionActive?: boolean
  subscriptionTier?: string | null
  subscriptionRemainingCases?: number | null
}

const returnUrl = (status: string) => webLink(`/attorney-billing?status=${status}&session_id={CHECKOUT_SESSION_ID}`)

export default function AttorneyBillingScreen() {
  const params = useLocalSearchParams<{ status?: string }>()
  const [profile, setProfile] = useState<BillingProfile | null>(null)
  const [history, setHistory] = useState<PlatformPaymentHistory | null>(null)
  const [loading, setLoading] = useState(true)
  const [historyLoading, setHistoryLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [actionLoading, setActionLoading] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const awaitingReturn = useRef(false)

  const load = useCallback(async (initial: boolean) => {
    if (!initial) setRefreshing(true)
    await Promise.all([
      getMyAttorneyProfile()
        .then((data) => setProfile(data?.profile || data))
        .catch((err) => setError(getApiErrorMessage(err) || 'Unable to load billing profile.'))
        .finally(() => setLoading(false)),
      getPlatformPaymentHistory()
        .then(setHistory)
        .catch(() => setHistory(null))
        .finally(() => setHistoryLoading(false)),
    ])
    setRefreshing(false)
  }, [])

  useFocusEffect(
    useCallback(() => {
      void load(profile === null)
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [load])
  )

  // Stripe runs in the browser; reload when the attorney comes back so a finished checkout shows.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active' && awaitingReturn.current) {
        awaitingReturn.current = false
        setActionLoading(null)
        void load(false)
      }
    })
    return () => sub.remove()
  }, [load])

  const openStripe = async (action: string, fn: () => Promise<{ checkoutUrl?: string; url?: string }>) => {
    try {
      setActionLoading(action)
      setError(null)
      const result = await fn()
      const url = result.checkoutUrl || result.url
      if (!url) throw new Error(action === 'portal' ? 'Stripe did not return a portal URL.' : 'Stripe did not return a checkout URL.')
      awaitingReturn.current = true
      await Linking.openURL(url)
    } catch (err) {
      setError(getApiErrorMessage(err) || (action === 'portal' ? 'Unable to open the billing portal.' : 'Unable to start Stripe billing flow.'))
      setActionLoading(null)
    }
  }

  const banner = billingStatusMessage(params.status)
  const busy = actionLoading !== null

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void load(false)} />}
    >
      <Text style={styles.eyebrow}>ATTORNEY BILLING</Text>
      <Text style={styles.title}>Set up Stripe billing</Text>
      <Text style={styles.subtitle}>Manage the credit card used for subscriptions, routing fees, and lead credits.</Text>

      {banner ? <Notice tone={banner.tone} text={banner.text} /> : null}
      {error ? <Notice tone="danger" text={error} /> : null}

      <SettingsCard
        icon="card-outline"
        title="Credit Card Setup"
        subtitle="Securely add or update your card in Stripe. CaseIQ does not store card numbers."
        right={<Pill label={loading ? 'Loading...' : profile?.stripeCustomerId ? 'Stripe customer ready' : 'No card setup yet'} />}
      >
        {BILLING_CARDS.map((c) => (
          <View key={c.title} style={styles.infoCard}>
            <Text style={styles.infoTitle}>{c.title}</Text>
            <Text style={settingsStyles.muted}>{c.description}</Text>
          </View>
        ))}
        <View style={styles.actions}>
          <PrimaryButton
            icon="card-outline"
            label={actionLoading === 'payment-method' ? 'Opening Stripe...' : 'Add or Update Card'}
            disabled={busy}
            onPress={() =>
              void openStripe('payment-method', () =>
                createAttorneyPaymentMethodSetupSession({ successUrl: returnUrl('payment_method_saved'), cancelUrl: webLink('/attorney-billing?status=payment_method_cancelled') })
              )
            }
          />
          <PrimaryButton
            tone="secondary"
            label={actionLoading === 'subscription' ? 'Opening Stripe...' : 'Start Subscription'}
            disabled={busy}
            onPress={() =>
              void openStripe('subscription', () =>
                createPlatformSubscriptionCheckoutSession({
                  tierId: profile?.subscriptionTier || 'starter',
                  successUrl: returnUrl('subscription_started'),
                  cancelUrl: webLink('/attorney-billing?status=subscription_cancelled'),
                })
              )
            }
          />
          <PrimaryButton
            tone="secondary"
            label={actionLoading === 'lead-credits' ? 'Opening Stripe...' : 'Buy $500 Lead Credits'}
            disabled={busy}
            onPress={() =>
              void openStripe('lead-credits', () =>
                createLeadCreditCheckoutSession({ amount: 500, successUrl: returnUrl('lead_credits_added'), cancelUrl: webLink('/attorney-billing?status=lead_credits_cancelled') })
              )
            }
          />
          {profile?.stripeCustomerId ? (
            <PrimaryButton
              tone="secondary"
              label={actionLoading === 'portal' ? 'Opening Stripe...' : 'Manage Subscription & Cards'}
              disabled={busy}
              onPress={() => void openStripe('portal', () => createStripePortalSession({ returnUrl: webLink('/attorney-billing') }))}
            />
          ) : null}
        </View>
      </SettingsCard>

      <SettingsCard title="Billing Status">
        <KeyValue label="Current plan" value={profile?.subscriptionActive ? profile?.subscriptionTier || 'Active' : 'No active subscription'} />
        <KeyValue label="Included cases remaining" value={profile?.subscriptionRemainingCases == null ? 'None' : String(profile.subscriptionRemainingCases)} />
        <KeyValue label="Stripe customer" value={profile?.stripeCustomerId || 'Created when you add a card'} />
        <View style={styles.hint}>
          <Text style={settingsStyles.muted}>After a card is saved, future routing fees can use Stripe off-session payment instead of asking for a new checkout each time.</Text>
        </View>
      </SettingsCard>

      <SettingsCard
        icon="receipt-outline"
        title="Fees & Payments"
        subtitle="Everything you’ve paid ClearCaseIQ — routing fees, subscriptions, lead credits, and featured placement. Stripe also emails a receipt after each charge."
      >
        <View style={settingsStyles.wrap}>
          <StatTile label="Total paid" value={historyLoading ? '—' : formatMoney(history?.summary.totalPaid ?? 0)} tone={colors.text} />
          <StatTile label="Paid this month" value={historyLoading ? '—' : formatMoney(history?.summary.paidThisMonth ?? 0)} tone={colors.text} />
          <StatTile label="Payments" value={historyLoading ? '—' : String(history?.summary.paidCount ?? 0)} tone={colors.text} />
        </View>
        {history && Object.keys(history.summary.byType).length ? (
          <View style={[settingsStyles.wrap, styles.byType]}>
            {Object.entries(history.summary.byType).map(([type, info]) => (
              <Pill key={type} label={`${info.label}: ${formatMoney(info.amount)}`} />
            ))}
          </View>
        ) : null}
        <View style={styles.history}>
          {historyLoading ? (
            <Text style={styles.empty}>Loading payment history…</Text>
          ) : !history || history.payments.length === 0 ? (
            <Text style={styles.empty}>No payments yet. Charges appear here after you accept a case or purchase an add-on.</Text>
          ) : (
            history.payments.map((p) => (
              <View key={p.id} style={styles.payment}>
                <View style={settingsStyles.flex}>
                  <Text style={styles.paymentType}>{p.typeLabel}</Text>
                  <Text style={settingsStyles.muted} numberOfLines={2}>
                    {formatPaymentDate(p.createdAt)} · {p.description || '—'}
                  </Text>
                </View>
                <View style={styles.paymentRight}>
                  <Text style={styles.paymentAmount}>{formatMoney(p.amount)}</Text>
                  <Pill label={paymentStatusLabel(p)} tone={paymentStatusTone(p)} />
                </View>
              </View>
            ))
          )}
        </View>
      </SettingsCard>
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.surface },
  content: { padding: space.lg, paddingBottom: space.xxl * 2 },
  eyebrow: { fontSize: 12, fontWeight: '700', letterSpacing: 1, color: colors.primary },
  title: { fontSize: 24, fontWeight: '800', color: colors.text, marginTop: 4 },
  subtitle: { fontSize: 14, color: colors.textSecondary, marginTop: 6, marginBottom: space.md },
  infoCard: { backgroundColor: colors.surface, borderRadius: radii.md, padding: space.md, marginBottom: space.sm },
  infoTitle: { fontSize: 14, fontWeight: '700', color: colors.text, marginBottom: 2 },
  actions: { gap: space.sm, marginTop: space.sm },
  hint: { backgroundColor: colors.surface, borderRadius: radii.md, padding: space.md, marginTop: space.md },
  byType: { marginTop: space.md },
  history: { marginTop: space.md },
  empty: { textAlign: 'center', color: colors.textSecondary, paddingVertical: space.lg, fontSize: 14 },
  payment: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.md, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  paymentType: { fontSize: 15, fontWeight: '600', color: colors.text },
  paymentRight: { alignItems: 'flex-end', gap: 4 },
  paymentAmount: { fontSize: 15, fontWeight: '700', color: colors.text },
})
