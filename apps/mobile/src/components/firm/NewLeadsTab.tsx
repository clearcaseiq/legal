import { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Alert, AppState, Linking, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import {
  createRoutingFeeSessionOnBehalf,
  decideLeadOnBehalf,
  getFirmNewLeadDetail,
  getFirmNewLeads,
  getFirmRoutingLearning,
  resetFirmRoutingLearning,
  type FirmNewLead,
  type FirmNewLeadDetail,
  type FirmNewLeadPermissions,
  type FirmRoutingLearningAttorney,
} from '../../lib/firmApi'
import { getApiErrorMessage } from '../../lib/api'
import { formatClaimType } from '../../lib/formatLead'
import { formatCurrency } from '../../lib/attorneyProfile'
import { webLink } from '../../lib/legalLinks'
import { DECLINE_REASONS, type DeclineReasonCode } from '../../constants/declineReasons'
import { Notice, Pill, PrimaryButton, SettingsCard } from '../SettingsUi'
import { FirmSheet, GroupLabel, ListRow, firmStyles } from './FirmUi'
import type { FirmTabProps } from './firmContext'
import { colors, radii, space } from '../../theme/tokens'

const OFFER_TONE: Record<string, 'brand' | 'warning' | 'neutral' | 'danger' | 'success'> = {
  PENDING: 'brand',
  REQUESTED_INFO: 'warning',
  EXPIRED: 'neutral',
  DECLINED: 'danger',
  ACCEPTED: 'success',
}
const OFFER_LABEL: Record<string, string> = {
  PENDING: 'Awaiting response',
  REQUESTED_INFO: 'Info requested',
  EXPIRED: 'Expired',
  DECLINED: 'Declined',
  ACCEPTED: 'Accepted',
}

const formatDate = (value: string | null | undefined) => {
  if (!value) return '—'
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString()
}
const humanize = (v: string) => v.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())

export function NewLeadsTab({ refresh }: Pick<FirmTabProps, 'refresh'>) {
  const [leads, setLeads] = useState<FirmNewLead[]>([])
  const [perms, setPerms] = useState<FirmNewLeadPermissions>({ canReview: false, canAccept: false, canDecline: false })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [decidingId, setDecidingId] = useState<string | null>(null)
  const [decideError, setDecideError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [reviewId, setReviewId] = useState<string | null>(null)
  const [declining, setDeclining] = useState<FirmNewLead | null>(null)
  const awaitingPayment = useRef(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await getFirmNewLeads()
      setLeads(res.active)
      setPerms(res.permissions ?? { canReview: true, canAccept: false, canDecline: false })
    } catch (err) {
      setError(getApiErrorMessage(err) || 'Failed to load new leads.')
      setLeads([])
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  // The accept is recorded when Stripe returns to the website; reload when the user comes back.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active' && awaitingPayment.current) {
        awaitingPayment.current = false
        void load()
        void refresh()
      }
    })
    return () => sub.remove()
  }, [load, refresh])

  const accept = async (r: FirmNewLead) => {
    if (!r.leadId) return
    const who = r.attorneys[0]
    setDecidingId(r.assessmentId)
    setDecideError(null)
    setNotice(null)
    try {
      const leadParam = encodeURIComponent(r.leadId)
      const staffParams = `${who ? `&onBehalfOf=${encodeURIComponent(who.id)}` : ''}&returnTo=firm`
      const payment = await createRoutingFeeSessionOnBehalf({
        leadId: r.leadId,
        onBehalfOfAttorneyId: who?.id,
        successUrl: webLink(`/payment/success?type=routing_fee&source=app&leadId=${leadParam}${staffParams}&session_id={CHECKOUT_SESSION_ID}`),
        cancelUrl: webLink(`/payment/cancel?type=routing_fee&leadId=${leadParam}${staffParams}`),
      })
      if (payment.checkoutUrl) {
        awaitingPayment.current = true
        setNotice('Finish paying the case fee in your browser. The case is accepted once payment completes.')
        await Linking.openURL(payment.checkoutUrl)
        return
      }
      await decideLeadOnBehalf(r.leadId, 'accept', { onBehalfOfAttorneyId: who?.id })
      if (payment.status?.startsWith('skipped')) {
        const fee = typeof payment.amount === 'number' ? ` of $${payment.amount.toFixed(2)}` : ''
        setNotice(
          `Accepted without payment: the case fee${fee} was not charged because payments are not currently configured. The firm may be invoiced for it later.`
        )
      }
      await Promise.all([load(), refresh()])
    } catch (err) {
      setDecideError(getApiErrorMessage(err) || 'Failed to accept the case.')
    } finally {
      setDecidingId(null)
    }
  }

  const decline = async (reason: DeclineReasonCode, other: string) => {
    const r = declining
    if (!r?.leadId) return
    setDecidingId(r.assessmentId)
    setDecideError(null)
    try {
      await decideLeadOnBehalf(r.leadId, 'reject', {
        onBehalfOfAttorneyId: r.attorneys[0]?.id,
        declineReason: reason,
        notes: reason === 'other' ? other : undefined,
      })
      setDeclining(null)
      setNotice('Case declined.')
      await Promise.all([load(), refresh()])
    } catch (err) {
      setDecideError(getApiErrorMessage(err) || 'Failed to decline the case.')
      setDeclining(null)
    } finally {
      setDecidingId(null)
    }
  }

  return (
    <View>
      <SettingsCard
        icon="mail-unread-outline"
        title="New leads"
        subtitle="Leads routed to your firm and awaiting a response. Client identity is revealed once an attorney accepts."
        right={
          <View style={firmStyles.wrap}>
            <Pill label={String(leads.length)} tone="brand" />
            <TouchableOpacity onPress={() => void load()} accessibilityLabel="Refresh new leads">
              <Ionicons name="refresh" size={18} color={colors.primary} />
            </TouchableOpacity>
          </View>
        }
      >
        {error ? (
          <Text style={firmStyles.muted}>{error}</Text>
        ) : loading ? (
          <ActivityIndicator color={colors.primary} />
        ) : leads.length === 0 ? (
          <Text style={firmStyles.muted}>No new leads waiting. New matches routed to your firm will appear here.</Text>
        ) : (
          leads.map((r) => {
            const busy = decidingId === r.assessmentId
            const canDecide = r.status === 'new' && Boolean(r.leadId)
            return (
              <View key={r.assessmentId} style={styles.lead}>
                <ListRow
                  title={r.caseName || formatClaimType(r.claimType)}
                  detail={[
                    [formatClaimType(r.claimType), r.venueCounty, r.venueState].filter(Boolean).join(' · '),
                    r.referenceCode,
                    `Routed ${formatDate(r.routedAt)} · Wave ${r.waveNumber}`,
                    r.attorneys.length ? `To ${r.attorneys.slice(0, 4).map((a) => a.name).join(', ')}${r.attorneys.length > 4 ? ` +${r.attorneys.length - 4}` : ''}` : '',
                  ]
                    .filter(Boolean)
                    .join('\n')}
                  right={<Pill label={r.status === 'expired' ? 'Expired' : 'New'} tone={r.status === 'expired' ? 'warning' : 'brand'} />}
                  onPress={perms.canReview ? () => setReviewId(r.assessmentId) : undefined}
                />
                {canDecide && (perms.canAccept || perms.canDecline) ? (
                  <View style={styles.actions}>
                    {perms.canAccept ? (
                      <View style={firmStyles.flex}>
                        <PrimaryButton label="Accept" onPress={() => void accept(r)} busy={busy} />
                      </View>
                    ) : null}
                    {perms.canDecline ? (
                      <View style={firmStyles.flex}>
                        <PrimaryButton label="Decline" tone="secondary" onPress={() => setDeclining(r)} disabled={busy} />
                      </View>
                    ) : null}
                  </View>
                ) : null}
              </View>
            )
          })
        )}
        {decideError ? <Text style={firmStyles.error}>{decideError}</Text> : null}
        {notice ? <Text style={[firmStyles.muted, { color: colors.warning, marginTop: space.sm }]}>{notice}</Text> : null}
      </SettingsCard>

      {perms.canReview || perms.canDecline ? <RoutingLearningCard /> : null}

      <LeadReviewSheet assessmentId={reviewId} onClose={() => setReviewId(null)} />
      <DeclineSheet
        lead={declining}
        busy={Boolean(declining && decidingId === declining.assessmentId)}
        onSubmit={(reason, other) => void decline(reason, other)}
        onClose={() => setDeclining(null)}
      />
    </View>
  )
}

function DeclineSheet({
  lead,
  busy,
  onSubmit,
  onClose,
}: {
  lead: FirmNewLead | null
  busy: boolean
  onSubmit: (reason: DeclineReasonCode, other: string) => void
  onClose: () => void
}) {
  const [reason, setReason] = useState<DeclineReasonCode | ''>('')
  const [other, setOther] = useState('')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (lead) {
      setReason('')
      setOther('')
      setError(null)
    }
  }, [lead])

  const submit = () => {
    if (!reason) return setError('Pick a reason.')
    if (reason === 'other' && !other.trim()) return setError('Tell us why you are declining.')
    onSubmit(reason, other.trim())
  }

  return (
    <FirmSheet
      visible={lead !== null}
      title="Decline case"
      subtitle="Your reason shapes which cases this attorney is offered next."
      onClose={onClose}
      footer={<PrimaryButton label="Decline case" tone="danger" onPress={submit} busy={busy} />}
    >
      {DECLINE_REASONS.map((r) => (
        <TouchableOpacity key={r.value} style={[styles.reason, reason === r.value && styles.reasonOn]} onPress={() => setReason(r.value)}>
          <Ionicons name={reason === r.value ? 'radio-button-on' : 'radio-button-off'} size={18} color={reason === r.value ? colors.primary : colors.muted} />
          <Text style={firmStyles.strong}>{r.label}</Text>
        </TouchableOpacity>
      ))}
      {reason === 'other' ? (
        <TextInput
          style={styles.input}
          value={other}
          onChangeText={setOther}
          placeholder="Reason"
          placeholderTextColor={colors.muted}
          multiline
        />
      ) : null}
      {error ? <Notice tone="danger" text={error} /> : null}
    </FirmSheet>
  )
}

function SummaryStats({ summary }: { summary: FirmNewLeadDetail['summary'] }) {
  if (!summary) return null
  const value = summary.estimatedValue
  const sol = summary.sol.daysRemaining
  return (
    <View style={styles.stats}>
      <Stat label="Est. value" value={value ? `${formatCurrency(value.low)}–${formatCurrency(value.high)}` : '—'} />
      <Stat label="Liability" value={summary.liability.grade} />
      <Stat label="Severity" value={summary.severity.label} />
      <Stat label="SOL" value={sol != null ? `${sol} days` : 'Confirm'} danger={sol != null && sol < 90} />
    </View>
  )
}

function Stat({ label, value, danger }: { label: string; value: string; danger?: boolean }) {
  return (
    <View style={styles.stat}>
      <Text style={styles.statLabel}>{label}</Text>
      <Text style={[firmStyles.strong, danger && { color: colors.danger }]} numberOfLines={1}>
        {value}
      </Text>
    </View>
  )
}

export function EvidenceAndGaps({ evidenceCounts, gaps }: { evidenceCounts: Record<string, number>; gaps: Array<{ key: string; label: string; severity: number }> }) {
  const evidence = Object.entries(evidenceCounts || {}).sort((a, b) => b[1] - a[1])
  return (
    <>
      <GroupLabel>Evidence on file</GroupLabel>
      {evidence.length ? (
        <View style={firmStyles.wrap}>
          {evidence.map(([cat, count]) => (
            <Pill key={cat} label={`${humanize(cat)} · ${count}`} />
          ))}
        </View>
      ) : (
        <Text style={firmStyles.muted}>No documents uploaded yet.</Text>
      )}
      {gaps.length > 0 ? (
        <>
          <GroupLabel>Open gaps</GroupLabel>
          {gaps.slice(0, 8).map((g) => (
            <View key={g.key} style={firmStyles.rowBetween}>
              <Text style={firmStyles.muted}>{g.label}</Text>
              <Text style={{ color: colors.warning, fontSize: 11 }}>{'★'.repeat(Math.max(1, Math.min(5, g.severity)))}</Text>
            </View>
          ))}
        </>
      ) : null}
    </>
  )
}

export { SummaryStats, formatDate, humanize }

function LeadReviewSheet({ assessmentId, onClose }: { assessmentId: string | null; onClose: () => void }) {
  const [detail, setDetail] = useState<FirmNewLeadDetail | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!assessmentId) return
    let cancelled = false
    setDetail(null)
    setError(null)
    getFirmNewLeadDetail(assessmentId)
      .then((d) => !cancelled && setDetail(d))
      .catch((err) => !cancelled && setError(getApiErrorMessage(err) || 'Failed to load lead.'))
    return () => {
      cancelled = true
    }
  }, [assessmentId])

  const venue = detail ? [detail.venueCounty, detail.venueState].filter(Boolean).join(', ') : ''

  return (
    <FirmSheet
      visible={assessmentId !== null}
      title={detail ? detail.caseName || formatClaimType(detail.claimType) : 'Lead review'}
      subtitle={detail ? [formatClaimType(detail.claimType), venue, detail.referenceCode].filter(Boolean).join(' · ') : undefined}
      onClose={onClose}
    >
      {error ? (
        <Notice tone="danger" text={error} />
      ) : !detail ? (
        <ActivityIndicator color={colors.primary} />
      ) : (
        <>
          <Notice tone="info" text="Client identity and contact details are hidden until an attorney accepts this lead." />
          <SummaryStats summary={detail.summary} />
          <GroupLabel>Incident</GroupLabel>
          <Text style={firmStyles.small}>Date: {formatDate(detail.incident.date)}</Text>
          <Text style={styles.narrative}>{detail.incident.narrative || 'No narrative provided.'}</Text>
          {detail.known.length > 0 ? (
            <>
              <GroupLabel>Case facts</GroupLabel>
              {detail.known.map((k) => (
                <View key={k.key} style={styles.fact}>
                  <Text style={[firmStyles.muted, styles.factLabel]}>{k.label}</Text>
                  <Text style={[firmStyles.strong, firmStyles.flex]}>{k.value}</Text>
                </View>
              ))}
            </>
          ) : null}
          <EvidenceAndGaps evidenceCounts={detail.evidenceCounts} gaps={detail.gaps} />
          <GroupLabel>Routing</GroupLabel>
          {detail.offers.map((o) => (
            <ListRow
              key={o.id}
              title={o.attorney?.name || 'Attorney'}
              detail={[`Wave ${o.waveNumber} · ${formatDate(o.routedAt)}`, o.requestedInfoNotes ? `Info requested: ${o.requestedInfoNotes}` : ''].filter(Boolean).join('\n')}
              right={<Pill label={OFFER_LABEL[o.status] || o.status} tone={OFFER_TONE[o.status] || 'neutral'} />}
            />
          ))}
        </>
      )}
    </FirmSheet>
  )
}

function hasLearning(a: FirmRoutingLearningAttorney) {
  return a.claimTypes.length > 0 || a.counties.length > 0 || a.minValue != null || a.pausedUntil != null || a.weakLiability > 0
}

function RoutingLearningCard() {
  const [data, setData] = useState<{ windowDays: number; attorneys: FirmRoutingLearningAttorney[] } | null>(null)
  const [hidden, setHidden] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(() => {
    setError(null)
    getFirmRoutingLearning()
      .then(setData)
      .catch((err: any) => {
        const status = err?.response?.status
        if (status === 403 || status === 404) setHidden(true)
        else setError('Could not load what routing has learned.')
      })
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const confirmReset = (a: FirmRoutingLearningAttorney) =>
    Alert.alert('Reset routing learning?', `Routing will forget ${a.name}’s past decline reasons. Declines from now on will start shaping their offers again.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Reset',
        style: 'destructive',
        onPress: () => {
          resetFirmRoutingLearning(a.attorneyId)
            .then(load)
            .catch(() => setError('Could not reset. Try again.'))
        },
      },
    ])

  if (hidden) return null
  const learned = (data?.attorneys ?? []).filter(hasLearning)

  return (
    <SettingsCard
      icon="bulb-outline"
      title="What routing has learned"
      subtitle={`When your firm declines a case, the reason shapes which cases each attorney is offered next. Each decline fades out over ${data?.windowDays ?? 90} days. Reset an attorney to start fresh.`}
    >
      {error ? <Text style={firmStyles.error}>{error}</Text> : null}
      {!data && !error ? (
        <ActivityIndicator color={colors.primary} />
      ) : learned.length === 0 ? (
        <Text style={firmStyles.muted}>Nothing learned yet. Decline reasons from the last 90 days will show up here.</Text>
      ) : (
        learned.map((a) => (
          <View key={a.attorneyId} style={styles.learned}>
            <View style={firmStyles.rowBetween}>
              <Text style={firmStyles.strong}>{a.name}</Text>
              <TouchableOpacity onPress={() => confirmReset(a)} style={firmStyles.wrap}>
                <Ionicons name="refresh" size={14} color={colors.primary} />
                <Text style={styles.link}>Reset</Text>
              </TouchableOpacity>
            </View>
            {a.pausedUntil ? (
              <LearnedLine tone="warning" badge="Paused" text={`No new offers until ${new Date(a.pausedUntil).toLocaleString()} (declined as too busy)`} />
            ) : null}
            {a.claimTypes.map((c) => (
              <LearnedLine
                key={c.claimType}
                tone={c.blocked ? 'danger' : 'neutral'}
                badge={c.blocked ? 'Not offered' : 'Offered less'}
                text={`${formatClaimType(c.claimType)} cases (declined as outside practice area)`}
              />
            ))}
            {a.counties.map((c) => (
              <LearnedLine
                key={`${c.state}|${c.county}`}
                tone={c.blocked ? 'danger' : 'neutral'}
                badge={c.blocked ? 'Not offered' : 'Offered less'}
                text={`${humanize(c.county)}, ${c.state} (declined as wrong jurisdiction)`}
              />
            ))}
            {a.minValue != null ? (
              <LearnedLine tone="neutral" badge="Offered less" text={`Cases valued at $${Math.round(a.minValue).toLocaleString()} or below (declined as too low)`} />
            ) : null}
            {a.weakLiability > 0 ? (
              <LearnedLine tone="neutral" badge="Offered less" text="Cases with weak liability (declined for unclear liability or thin evidence)" />
            ) : null}
          </View>
        ))
      )}
    </SettingsCard>
  )
}

function LearnedLine({ tone, badge, text }: { tone: 'warning' | 'danger' | 'neutral'; badge: string; text: string }) {
  return (
    <View style={styles.learnedLine}>
      <Pill label={badge} tone={tone} />
      <Text style={[firmStyles.muted, firmStyles.flex]}>{text}</Text>
    </View>
  )
}

const styles = StyleSheet.create({
  lead: { marginBottom: space.sm },
  actions: { flexDirection: 'row', gap: space.sm, marginTop: space.sm },
  reason: { flexDirection: 'row', alignItems: 'center', gap: space.sm, borderWidth: 1, borderColor: colors.border, borderRadius: radii.md, padding: space.md, backgroundColor: colors.card },
  reasonOn: { borderColor: colors.primary },
  input: { borderWidth: 1, borderColor: colors.border, borderRadius: radii.md, padding: space.md, minHeight: 90, textAlignVertical: 'top', color: colors.text, backgroundColor: colors.card },
  stats: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  stat: { flexBasis: '47%', flexGrow: 1, borderWidth: 1, borderColor: colors.border, borderRadius: radii.md, padding: space.sm, backgroundColor: colors.card },
  statLabel: { fontSize: 10, fontWeight: '800', color: colors.muted, textTransform: 'uppercase' },
  narrative: { fontSize: 14, color: colors.text, lineHeight: 20 },
  fact: { flexDirection: 'row', gap: space.sm, paddingVertical: 4 },
  factLabel: { width: 120 },
  learned: { borderWidth: 1, borderColor: colors.border, borderRadius: radii.md, padding: space.md, marginBottom: space.sm, gap: space.sm },
  learnedLine: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm },
  link: { fontSize: 13, fontWeight: '700', color: colors.primary },
})
