/**
 * Cross-case e-signatures, mirroring the web Documents & E-sign hub: what is
 * waiting on your countersignature first, then every envelope across your cases.
 */
import { useCallback, useState } from 'react'
import { Alert, RefreshControl, ScrollView, Share, StyleSheet, Text, TouchableOpacity, View, ActivityIndicator } from 'react-native'
import { router, useFocusEffect } from 'expo-router'
import { Ionicons } from '@expo/vector-icons'
import {
  confirmEnvelopeEngagement,
  correctSignerEmail,
  getAllEnvelopes,
  getApiErrorMessage,
  getCountersignQueue,
  listEnvelopeSignEvents,
  remindEnvelope,
  resendCountersignEmail,
  retryEnvelopeFinalization,
  shareEnvelopePdf,
  textEnvelope,
  voidEnvelope,
  type CountersignItem,
  type DocumentEnvelopeSignEvent,
  type FirmEnvelope,
} from '../../src/lib/api'
import { openSignUrl } from '../../src/lib/openSignUrl'
import { formatClaimType } from '../../src/lib/formatLead'
import { DomainBreadcrumb } from '../../src/components/DomainBreadcrumb'
import { FormSheet, type FormField } from '../../src/components/FormSheet'
import { InlineErrorBanner } from '../../src/components/InlineErrorBanner'
import { ScreenState } from '../../src/components/ScreenState'
import { colors, radii, shadows, space } from '../../src/theme/tokens'

const FIX_EMAIL_FIELDS: FormField[] = [
  { key: 'signerEmail', label: 'Client email', kind: 'email', placeholder: 'corrected@example.com' },
]

const FILTERS = [
  { id: 'open', label: 'Awaiting', statuses: ['draft', 'sent', 'viewed'] },
  { id: 'signed', label: 'Signed', statuses: ['signed'] },
  { id: 'other', label: 'Other', statuses: ['declined', 'voided', 'expired', 'failed'] },
] as const

function titleCase(value?: string | null) {
  return value ? value.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()) : ''
}

function docTypeLabel(documentType?: string | null) {
  if (documentType === 'hipaa_authorization') return 'HIPAA'
  if (documentType === 'police_report_authorization') return 'Police auth'
  if (documentType === 'retainer' || documentType === 'fee_agreement') return 'Retainer'
  return null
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
  const [fixEmailEnv, setFixEmailEnv] = useState<FirmEnvelope | null>(null)
  const [auditFor, setAuditFor] = useState<string | null>(null)
  const [auditEvents, setAuditEvents] = useState<DocumentEnvelopeSignEvent[]>([])
  const [auditLoading, setAuditLoading] = useState(false)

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

  async function sharePdf(env: FirmEnvelope, kind: 'signed' | 'certificate') {
    setBusyId(`${env.id}:${kind}`)
    try {
      await shareEnvelopePdf(env.id, kind, env.title)
    } catch (err) {
      Alert.alert('Download failed', getApiErrorMessage(err))
    } finally {
      setBusyId(null)
    }
  }

  async function retrySeal(env: FirmEnvelope) {
    setBusyId(`${env.id}:retry`)
    try {
      const result = await retryEnvelopeFinalization(env.leadId, env.id)
      await load()
      if (result.result !== 'succeeded') {
        Alert.alert('Still failing', 'Finalization still failing — open the case or try again.')
      } else {
        Alert.alert('Seal completed', 'The signed PDF was sealed successfully.')
      }
    } catch (err) {
      Alert.alert('Retry failed', getApiErrorMessage(err))
    } finally {
      setBusyId(null)
    }
  }

  async function confirmEngagement(env: FirmEnvelope) {
    setBusyId(`${env.id}:confirm`)
    try {
      const result = await confirmEnvelopeEngagement(env.leadId, env.id)
      await load()
      Alert.alert(
        'Engagement confirmed',
        result.retained ? 'Lead retained.' : 'Engagement recorded for this retainer.',
      )
    } catch (err) {
      Alert.alert('Confirm failed', getApiErrorMessage(err))
    } finally {
      setBusyId(null)
    }
  }

  async function remind(env: FirmEnvelope) {
    setBusyId(`${env.id}:remind`)
    try {
      await remindEnvelope(env.leadId, env.id)
      Alert.alert('Reminder sent', `Emailed ${env.signerEmail || 'the signer'}.`)
    } catch (err) {
      Alert.alert('Remind failed', getApiErrorMessage(err))
    } finally {
      setBusyId(null)
    }
  }

  async function textLink(env: FirmEnvelope) {
    setBusyId(`${env.id}:text`)
    try {
      const result = await textEnvelope(env.leadId, env.id, { reminder: Boolean(env.sentAt) })
      Alert.alert('Link texted', result.deliveredTo ? `Sent to ${result.deliveredTo}.` : 'Signing link texted.')
    } catch (err) {
      Alert.alert('Text failed', getApiErrorMessage(err))
    } finally {
      setBusyId(null)
    }
  }

  function confirmVoid(env: FirmEnvelope) {
    Alert.alert('Void this request?', `${env.title} can no longer be signed.`, [
      { text: 'Keep', style: 'cancel' },
      {
        text: 'Void',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            setBusyId(`${env.id}:void`)
            try {
              await voidEnvelope(env.leadId, env.id)
              await load()
              Alert.alert('Request voided')
            } catch (err) {
              Alert.alert('Void failed', getApiErrorMessage(err))
            } finally {
              setBusyId(null)
            }
          })()
        },
      },
    ])
  }

  async function toggleAudit(env: FirmEnvelope) {
    if (auditFor === env.id) {
      setAuditFor(null)
      setAuditEvents([])
      return
    }
    setAuditFor(env.id)
    setAuditLoading(true)
    try {
      const result = await listEnvelopeSignEvents(env.leadId, env.id)
      setAuditEvents(result.events)
    } catch (err) {
      Alert.alert('Could not load audit', getApiErrorMessage(err))
      setAuditEvents([])
    } finally {
      setAuditLoading(false)
    }
  }

  function needsConfirm(env: FirmEnvelope) {
    return (
      env.status === 'signed' &&
      env.provider === 'clearcaseiq_sign' &&
      Boolean(env.retainerAgreement) &&
      !env.retainerAgreement?.engagementConfirmedAt &&
      (env.documentType === 'retainer' || env.documentType === 'fee_agreement')
    )
  }

  if (loading) return <ScreenState title="Loading signatures" message="Fetching e-sign requests across your cases." loading />

  const statuses = FILTERS.find((f) => f.id === filter)?.statuses as readonly string[]
  const shown = envelopes.filter((e) => statuses.includes(e.status))

  return (
    <>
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
                <TouchableOpacity
                  style={styles.primary}
                  onPress={() => openSignUrl(item.countersignUrl, { title: item.title })}
                >
                  <Text style={styles.primaryText}>Countersign</Text>
                </TouchableOpacity>
              ) : (
                <TouchableOpacity style={styles.primary} onPress={() => void resend(item)} disabled={busyId === item.id}>
                  {busyId === item.id ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryText}>Resend my signing email</Text>}
                </TouchableOpacity>
              )}
              {item.countersignUrl ? (
                <TouchableOpacity
                  style={styles.ghost}
                  onPress={() =>
                    void Share.share({
                      message: item.countersignUrl as string,
                      title: item.title || 'Countersign link',
                    }).catch(() => undefined)
                  }
                >
                  <Text style={styles.ghostText}>Share link</Text>
                </TouchableOpacity>
              ) : null}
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
      {shown.map((env) => {
        const typeLabel = docTypeLabel(env.documentType)
        const canDownload = env.status === 'signed'
        const canRetrySeal = env.status === 'failed' && env.provider === 'clearcaseiq_sign'
        const canConfirm = needsConfirm(env)
        const openStatuses = new Set(['draft', 'sent', 'viewed'])
        const isOpen = openStatuses.has(env.status)
        const canRemind = isOpen && !env.clientSignedAt
        const canVoid = isOpen || env.status === 'failed' || env.status === 'sealing'
        const canOpenLink = isOpen && Boolean(env.signingUrl)
        const canSendAgain = env.status === 'declined' || env.status === 'expired'
        const canFixEmail = isOpen && !env.clientSignedAt
        const canAudit = env.provider === 'clearcaseiq_sign'
        const showActions =
          canOpenLink ||
          canRemind ||
          canVoid ||
          canRetrySeal ||
          canConfirm ||
          canDownload ||
          canSendAgain ||
          canFixEmail ||
          canAudit
        return (
          <View key={env.id} style={[styles.card, canConfirm ? styles.cardUrgent : null]}>
            <TouchableOpacity
              activeOpacity={0.88}
              onPress={() => router.push({ pathname: '/(app)/lead/[id]', params: { id: env.leadId, tab: 'documents' } })}
            >
              <View style={styles.cardTop}>
                <View style={styles.cardBody}>
                  <Text style={styles.title}>{env.title}</Text>
                  <Text style={styles.meta}>
                    {[
                      typeLabel,
                      env.clientName || env.signerName,
                      env.claimType ? formatClaimType(env.claimType) : null,
                      env.templateVersion ? `Template v${env.templateVersion}` : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                  <Text style={styles.meta}>
                    {[
                      canConfirm
                        ? 'Needs confirm engagement'
                        : env.retainerAgreement?.engagementConfirmedAt
                          ? 'Engagement confirmed'
                          : titleCase(env.status),
                      shortDate(env.signedAt || env.sentAt || env.createdAt),
                      isOpen && env.expiresAt ? `Expires ${shortDate(env.expiresAt)}` : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                  {env.status === 'sealing' ? (
                    <Text style={styles.meta}>Sealing signed PDF — downloads appear when ready.</Text>
                  ) : null}
                  {env.status === 'failed' ? (
                    <Text style={styles.meta}>Seal failed — retry seal or void this request.</Text>
                  ) : null}
                  {env.status === 'declined' && env.declineReason ? (
                    <Text style={styles.meta}>Reason: {env.declineReason}</Text>
                  ) : null}
                </View>
                <Ionicons name="chevron-forward" size={18} color={colors.muted} />
              </View>
            </TouchableOpacity>
            {showActions ? (
              <View style={styles.actions}>
                {canOpenLink ? (
                  <TouchableOpacity
                    style={styles.ghost}
                    onPress={() => openSignUrl(env.signingUrl, { title: env.title })}
                  >
                    <Text style={styles.ghostText}>Open link</Text>
                  </TouchableOpacity>
                ) : null}
                {canOpenLink ? (
                  <TouchableOpacity
                    style={styles.ghost}
                    onPress={() =>
                      void Share.share({
                        message: env.signingUrl as string,
                        title: env.title || 'Signing link',
                      }).catch(() => undefined)
                    }
                  >
                    <Text style={styles.ghostText}>Share link</Text>
                  </TouchableOpacity>
                ) : null}
                {canFixEmail ? (
                  <TouchableOpacity style={styles.ghost} onPress={() => setFixEmailEnv(env)}>
                    <Text style={styles.ghostText}>Fix email</Text>
                  </TouchableOpacity>
                ) : null}
                {canRemind ? (
                  <TouchableOpacity
                    style={styles.ghost}
                    disabled={busyId === `${env.id}:remind`}
                    onPress={() => void remind(env)}
                  >
                    {busyId === `${env.id}:remind` ? (
                      <ActivityIndicator color={colors.primaryDark} />
                    ) : (
                      <Text style={styles.ghostText}>Remind</Text>
                    )}
                  </TouchableOpacity>
                ) : null}
                {canRemind ? (
                  <TouchableOpacity
                    style={styles.ghost}
                    disabled={busyId === `${env.id}:text`}
                    onPress={() => void textLink(env)}
                  >
                    {busyId === `${env.id}:text` ? (
                      <ActivityIndicator color={colors.primaryDark} />
                    ) : (
                      <Text style={styles.ghostText}>Text link</Text>
                    )}
                  </TouchableOpacity>
                ) : null}
                {canConfirm ? (
                  <TouchableOpacity
                    style={styles.primary}
                    disabled={busyId === `${env.id}:confirm`}
                    onPress={() => void confirmEngagement(env)}
                  >
                    {busyId === `${env.id}:confirm` ? (
                      <ActivityIndicator color="#fff" />
                    ) : (
                      <Text style={styles.primaryText}>Confirm engagement</Text>
                    )}
                  </TouchableOpacity>
                ) : null}
                {canRetrySeal ? (
                  <TouchableOpacity
                    style={styles.primary}
                    disabled={busyId === `${env.id}:retry`}
                    onPress={() => void retrySeal(env)}
                  >
                    {busyId === `${env.id}:retry` ? (
                      <ActivityIndicator color="#fff" />
                    ) : (
                      <Text style={styles.primaryText}>Retry seal</Text>
                    )}
                  </TouchableOpacity>
                ) : null}
                {canDownload ? (
                  <>
                    <TouchableOpacity
                      style={styles.ghost}
                      disabled={busyId === `${env.id}:signed`}
                      onPress={() => void sharePdf(env, 'signed')}
                    >
                      {busyId === `${env.id}:signed` ? (
                        <ActivityIndicator color={colors.primaryDark} />
                      ) : (
                        <Text style={styles.ghostText}>PDF</Text>
                      )}
                    </TouchableOpacity>
                    {env.provider === 'clearcaseiq_sign' ? (
                      <TouchableOpacity
                        style={styles.ghost}
                        disabled={busyId === `${env.id}:certificate`}
                        onPress={() => void sharePdf(env, 'certificate')}
                      >
                        {busyId === `${env.id}:certificate` ? (
                          <ActivityIndicator color={colors.primaryDark} />
                        ) : (
                          <Text style={styles.ghostText}>CoC</Text>
                        )}
                      </TouchableOpacity>
                    ) : null}
                  </>
                ) : null}
                {canSendAgain ? (
                  <TouchableOpacity
                    style={styles.primary}
                    onPress={() =>
                      router.push({
                        pathname: '/(app)/send-signature',
                        params: { leadId: env.leadId, doc: env.documentType || 'retainer' },
                      })
                    }
                  >
                    <Text style={styles.primaryText}>Send again</Text>
                  </TouchableOpacity>
                ) : null}
                {canAudit ? (
                  <TouchableOpacity
                    style={styles.ghost}
                    disabled={auditLoading && auditFor === env.id}
                    onPress={() => void toggleAudit(env)}
                  >
                    {auditLoading && auditFor === env.id ? (
                      <ActivityIndicator color={colors.primaryDark} />
                    ) : (
                      <Text style={styles.ghostText}>{auditFor === env.id ? 'Hide audit' : 'Audit'}</Text>
                    )}
                  </TouchableOpacity>
                ) : null}
                {canVoid ? (
                  <TouchableOpacity
                    style={styles.ghost}
                    disabled={busyId === `${env.id}:void`}
                    onPress={() => confirmVoid(env)}
                  >
                    {busyId === `${env.id}:void` ? (
                      <ActivityIndicator color={colors.primaryDark} />
                    ) : (
                      <Text style={styles.ghostText}>Void</Text>
                    )}
                  </TouchableOpacity>
                ) : null}
              </View>
            ) : null}
            {auditFor === env.id ? (
              <View style={{ marginTop: space.sm, paddingTop: space.sm, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border }}>
                {auditLoading ? (
                  <Text style={styles.meta}>Loading audit events…</Text>
                ) : auditEvents.length === 0 ? (
                  <Text style={styles.meta}>No audit events recorded yet.</Text>
                ) : (
                  auditEvents.map((ev) => (
                    <Text key={ev.id} style={styles.meta}>
                      {new Date(ev.createdAt).toLocaleString()} · {ev.eventType}
                    </Text>
                  ))
                )}
              </View>
            ) : null}
          </View>
        )
      })}
    </ScrollView>
    <FormSheet
      visible={Boolean(fixEmailEnv)}
      title="Fix client email"
      fields={FIX_EMAIL_FIELDS}
      initial={{ signerEmail: fixEmailEnv?.signerEmail || '' }}
      submitLabel="Re-send"
      validate={(values) => {
        const email = String(values.signerEmail || '').trim()
        if (!email || !/^\S+@\S+\.\S+$/.test(email)) return 'Enter a valid client email.'
        return null
      }}
      onSubmit={async (values) => {
        if (!fixEmailEnv) return
        await correctSignerEmail(fixEmailEnv.leadId, fixEmailEnv.id, String(values.signerEmail).trim())
        setFixEmailEnv(null)
        Alert.alert('Re-sent', 'Signing request sent to the updated email.')
        await load()
      }}
      onClose={() => setFixEmailEnv(null)}
    />
    </>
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
