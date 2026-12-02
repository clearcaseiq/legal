/**
 * Case workspace cards for the mobile case tabs. Each mirrors a web workspace
 * section (app/src/features/casework) against the same endpoints, shows the
 * figures an attorney needs on the go, and links to the web section for the
 * heavier editing.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import {
  CLOSE_REASONS,
  closeCase,
  connectZoom,
  getApiErrorCode,
  getApiErrorMessage,
  getCaseCollaboration,
  getCaseDamages,
  getCaseEnvelopes,
  getCaseInsurancePolicies,
  getCaseLiability,
  getCaseMedicalTimeline,
  getCaseSettlement,
  getCaseWorkflow,
  getClientContact,
  getClientInvite,
  getContactLog,
  getDemandLetters,
  getLeadNotes,
  getZoomStatus,
  markDemandLetterSent,
  remindEnvelope,
  reopenCase,
  resendCountersignEmail,
  sendClientInvite,
  startCaseVideoCall,
  updateCaseName,
  updateClientContact,
  updateWorkflowStep,
  type CaseCollaboration,
  type CaseLiability,
  type CaseSettlement,
  type CaseWorkflow,
  type ClientContact,
  type ClientInviteState,
  type DamagesSummary,
  type DemandLetterSummary,
  type DocumentEnvelope,
  type InsurancePolicy,
  type MedicalTimeline,
  type NegotiationEvent,
  type LeadEvidenceFile,
  type WorkflowStep,
} from '../lib/api'
import { webLink } from '../lib/legalLinks'
import { colors, radii, shadows, space } from '../theme/tokens'

// ---- shared bits ---------------------------------------------------------------

function money(value: unknown) {
  const n = Number(value)
  return Number.isFinite(n) ? `$${Math.round(n).toLocaleString('en-US')}` : '—'
}

function titleCase(value?: string | null) {
  if (!value) return '—'
  return value.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase())
}

function shortDate(iso?: string | null) {
  if (!iso) return '—'
  const d = new Date(iso)
  return Number.isFinite(d.getTime()) ? d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '—'
}

function openCaseOnWeb(leadId: string, section: string) {
  void Linking.openURL(webLink(`/attorney-dashboard/cases/${leadId}/${section}`))
}

/** Loads once on mount; `reload` refetches without blanking the card. */
function useCaseData<T>(load: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const reload = useCallback(async () => {
    try {
      setError(null)
      setData(await load())
    } catch (err) {
      setError(getApiErrorMessage(err))
    } finally {
      setLoading(false)
    }
  }, [load])
  useEffect(() => {
    void reload()
  }, [reload])
  return { data, error, loading, reload, setData }
}

function CardShell({
  title,
  badge,
  leadId,
  webSection,
  loading,
  error,
  onRetry,
  children,
}: {
  title: string
  badge?: string | null
  leadId?: string
  webSection?: string
  loading?: boolean
  error?: string | null
  onRetry?: () => void
  children?: ReactNode
}) {
  return (
    <View style={styles.card}>
      <View style={styles.headerRow}>
        <Text style={styles.cardTitle}>{title}</Text>
        {badge ? <Text style={styles.badge}>{badge}</Text> : null}
      </View>
      {loading ? (
        <ActivityIndicator color={colors.primary} style={styles.loader} />
      ) : error ? (
        <View>
          <Text style={styles.errorText}>{error}</Text>
          {onRetry ? (
            <TouchableOpacity onPress={onRetry} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
              <Text style={styles.link}>Try again</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      ) : (
        children
      )}
      {leadId && webSection ? (
        <TouchableOpacity style={styles.webLink} onPress={() => openCaseOnWeb(leadId, webSection)} activeOpacity={0.8}>
          <Ionicons name="open-outline" size={14} color={colors.primary} />
          <Text style={styles.link}>Open on web to edit</Text>
        </TouchableOpacity>
      ) : null}
    </View>
  )
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={[styles.rowValue, strong && styles.rowValueStrong]}>{value}</Text>
    </View>
  )
}

function Empty({ text }: { text: string }) {
  return <Text style={styles.emptyText}>{text}</Text>
}

function ActionButton({ label, onPress, busy, ghost }: { label: string; onPress: () => void; busy?: boolean; ghost?: boolean }) {
  return (
    <TouchableOpacity style={[styles.action, ghost && styles.actionGhost]} onPress={onPress} disabled={busy} activeOpacity={0.85}>
      {busy ? <ActivityIndicator color={colors.primary} /> : <Text style={styles.actionText}>{label}</Text>}
    </TouchableOpacity>
  )
}

// ---- Resolution ------------------------------------------------------------------

export function SettlementCard({ leadId }: { leadId: string }) {
  const load = useCallback(() => getCaseSettlement(leadId), [leadId])
  const { data, error, loading, reload } = useCaseData<CaseSettlement>(load)
  return (
    <CardShell
      title="Settlement statement"
      badge={data ? titleCase(data.status) : null}
      leadId={leadId}
      webSection="settlement"
      loading={loading}
      error={error}
      onRetry={() => void reload()}
    >
      {data ? (
        <>
          <Row label={data.grossIsEstimate ? 'Gross (estimate)' : 'Gross recovery'} value={money(data.gross)} />
          <Row label={`Attorney fee (${Math.round(data.contingencyPct * 100) / 100}%)`} value={`− ${money(data.attorneyFee)}`} />
          <Row label="Case costs" value={`− ${money(data.costs)}`} />
          <Row
            label="Medical liens"
            value={`− ${money(data.liensFinal)}${data.lienSavings > 0 ? ` (saved ${money(data.lienSavings)})` : ''}`}
          />
          <Row label="Net to client" value={`${money(data.netToClient)} · ${Math.round(data.netPct * 100)}%`} strong />
          {data.liens.length > 0 ? (
            <View style={styles.subBlock}>
              <Text style={styles.subLabel}>Liens</Text>
              {data.liens.slice(0, 6).map((lien) => (
                <Row
                  key={lien.id}
                  label={`${lien.name} · ${titleCase(lien.status)}`}
                  value={lien.negotiated ? `${money(lien.final)} of ${money(lien.asserted)}` : money(lien.asserted)}
                />
              ))}
            </View>
          ) : null}
          {data.warnings.map((w) => (
            <View key={w.message} style={[styles.notice, w.level === 'danger' ? styles.noticeDanger : styles.noticeWarning]}>
              <Text style={styles.noticeText}>{w.message}</Text>
            </View>
          ))}
          {data.grossIsEstimate ? (
            <Text style={styles.hint}>Gross uses the modeled estimate until you enter the agreed amount on the web.</Text>
          ) : null}
        </>
      ) : null}
    </CardShell>
  )
}

export function DemandLettersCard({ leadId }: { leadId: string }) {
  const load = useCallback(() => getDemandLetters(leadId), [leadId])
  const { data, error, loading, reload } = useCaseData<DemandLetterSummary[]>(load)
  const [busyId, setBusyId] = useState<string | null>(null)

  function confirmSent(letter: DemandLetterSummary) {
    Alert.alert('Mark demand as sent?', 'Use this once the final letter has gone to the adjuster.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Mark sent',
        onPress: async () => {
          setBusyId(letter.id)
          try {
            await markDemandLetterSent(leadId, letter.id)
            await reload()
          } catch (err) {
            Alert.alert('Could not mark sent', getApiErrorMessage(err))
          } finally {
            setBusyId(null)
          }
        },
      },
    ])
  }

  return (
    <CardShell
      title="Demand letters"
      badge={data ? String(data.length) : null}
      leadId={leadId}
      webSection="demand"
      loading={loading}
      error={error}
      onRetry={() => void reload()}
    >
      {data && data.length === 0 ? <Empty text="No demand letter yet. Draft one on the web from the Resolution tab." /> : null}
      {data?.map((letter) => (
        <View key={letter.id} style={styles.listItem}>
          <View style={styles.listItemBody}>
            <Text style={styles.listItemTitle}>{letter.title || 'Demand letter'}</Text>
            <Text style={styles.listItemMeta}>
              {[
                titleCase(letter.status),
                money(letter.targetAmount),
                letter.recipient?.name || null,
                letter.sentAt ? `Sent ${shortDate(letter.sentAt)}` : letter.finalizedAt ? `Finalized ${shortDate(letter.finalizedAt)}` : `Updated ${shortDate(letter.updatedAt)}`,
              ]
                .filter(Boolean)
                .join(' · ')}
            </Text>
          </View>
          {letter.status === 'FINAL' ? (
            <ActionButton label="Mark sent" onPress={() => confirmSent(letter)} busy={busyId === letter.id} />
          ) : null}
        </View>
      ))}
    </CardShell>
  )
}

// ---- Claim -----------------------------------------------------------------------

export function LiabilityCard({ leadId }: { leadId: string }) {
  const load = useCallback(() => getCaseLiability(leadId), [leadId])
  const { data, error, loading, reload } = useCaseData<CaseLiability>(load)
  const l = data?.liability
  return (
    <CardShell
      title="Liability"
      badge={l ? `${l.strength}/100` : null}
      leadId={leadId}
      webSection="liability"
      loading={loading}
      error={error}
      onRetry={() => void reload()}
    >
      {l ? (
        <>
          <Row label="Fault posture" value={titleCase(l.faultPosture)} />
          <Row label="Defendant fault" value={`${l.defendantFaultPct}%`} />
          <Row label="Comparative negligence" value={`${l.comparativeNegPct}%`} />
          <Row label="Police report" value={[titleCase(l.policeReportStatus), l.policeReportNumber].filter(Boolean).join(' · ')} />
          {l.citationIssuedTo ? <Row label="Citation issued to" value={titleCase(l.citationIssuedTo)} /> : null}
          <Row label="Witnesses" value={String(l.witnessCount)} />
          <Row label="Photos / video" value={[l.hasPhotos ? 'Photos' : null, l.hasVideo ? 'Video' : null].filter(Boolean).join(', ') || 'None'} />
          {l.faultTheory ? <Text style={styles.paragraph}>{l.faultTheory}</Text> : null}
        </>
      ) : !loading && !error ? (
        <Empty text="No liability record yet." />
      ) : null}
      {data && data.defendants.length > 0 ? (
        <View style={styles.subBlock}>
          <Text style={styles.subLabel}>Defendants</Text>
          {data.defendants.map((d) => (
            <Row
              key={d.id}
              label={`${d.name} · ${titleCase(d.role)}`}
              value={[d.faultPct != null ? `${d.faultPct}%` : null, d.insurerName].filter(Boolean).join(' · ') || '—'}
            />
          ))}
        </View>
      ) : null}
      {data && data.evidence.length > 0 ? (
        <Text style={styles.hint}>
          {data.evidence.length} liability evidence item{data.evidence.length === 1 ? '' : 's'} logged.
        </Text>
      ) : null}
    </CardShell>
  )
}

export function DamagesCard({ leadId }: { leadId: string }) {
  const load = useCallback(() => getCaseDamages(leadId), [leadId])
  const { data, error, loading, reload } = useCaseData<{ summary: DamagesSummary | null; itemCount: number }>(load)
  const s = data?.summary
  return (
    <CardShell
      title="Damages"
      badge={s ? money(s.totals.grand) : null}
      leadId={leadId}
      webSection="damages"
      loading={loading}
      error={error}
      onRetry={() => void reload()}
    >
      {s && data?.itemCount ? (
        <>
          <Row label={s.measure === 'paid_or_owed' ? 'Past medical (paid or owed)' : 'Past medical (billed)'} value={money(s.medical.claimed)} />
          <Row label="Future medical" value={money(s.futureMedical)} />
          <Row label="Lost wages" value={money(s.lostWages)} />
          {s.lostEarningCapacity ? <Row label="Lost earning capacity" value={money(s.lostEarningCapacity)} /> : null}
          <Row label="Property damage" value={money(s.propertyDamage)} />
          <Row label="Out of pocket" value={money(s.outOfPocket)} />
          {s.other ? <Row label="Other" value={money(s.other)} /> : null}
          <Row label="Specials" value={money(s.totals.specials)} strong />
          <Row label="Total damages" value={money(s.totals.grand)} strong />
        </>
      ) : !loading && !error ? (
        <Empty text="No damages logged yet. Add bills and losses to the ledger on the web." />
      ) : null}
    </CardShell>
  )
}

export function MedicalTimelineCard({ leadId }: { leadId: string }) {
  const load = useCallback(() => getCaseMedicalTimeline(leadId), [leadId])
  const { data, error, loading, reload } = useCaseData<MedicalTimeline | null>(load)
  const past = useMemo(() => (data?.entries || []).filter((e) => !e.isFuture), [data])
  return (
    <CardShell
      title="Medical timeline"
      badge={data ? `${data.visitCount} visits` : null}
      leadId={leadId}
      webSection="medical"
      loading={loading}
      error={error}
      onRetry={() => void reload()}
    >
      {data && data.entries.length > 0 ? (
        <>
          <Row label="Treatment status" value={data.status.mmi ? `MMI${data.status.mmiDate ? ` · ${shortDate(data.status.mmiDate)}` : ''}` : titleCase(data.status.treatmentStatus)} />
          <Row label="Providers" value={String(data.providerCount)} />
          <Row label="Treatment window" value={`${shortDate(data.firstTreatmentDate)} – ${shortDate(data.lastTreatmentDate)}`} />
          <Row label="Billed" value={money(data.billedTotal)} />
          {data.gaps.length > 0 ? (
            <View style={[styles.notice, styles.noticeWarning]}>
              <Text style={styles.noticeText}>
                {data.gaps.length} treatment gap{data.gaps.length === 1 ? '' : 's'} over 45 days (longest{' '}
                {Math.max(...data.gaps.map((g) => g.gapDays))} days). Adjusters use gaps to argue the injury resolved.
              </Text>
            </View>
          ) : null}
          <View style={styles.timeline}>
            {past.slice(0, 8).map((e) => (
              <View key={e.id} style={styles.timelineItem}>
                <View style={styles.timelineDot} />
                <View style={styles.listItemBody}>
                  <Text style={styles.listItemTitle}>{e.provider}</Text>
                  <Text style={styles.listItemMeta}>
                    {[shortDate(e.startDate), titleCase(e.visitType), e.diagnosis, e.billedAmount ? money(e.billedAmount) : null]
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                </View>
              </View>
            ))}
          </View>
          {past.length > 8 ? <Text style={styles.hint}>{past.length - 8} more visits on the web.</Text> : null}
          {data.status.futureTreatment ? <Text style={styles.paragraph}>Future care: {data.status.futureTreatment}</Text> : null}
        </>
      ) : !loading && !error ? (
        <Empty text="No treatment entries yet. They fill in as medical records are reviewed." />
      ) : null}
    </CardShell>
  )
}

export function InsurancePoliciesCard({ leadId }: { leadId: string }) {
  const load = useCallback(() => getCaseInsurancePolicies(leadId), [leadId])
  const { data, error, loading, reload } = useCaseData<InsurancePolicy[]>(load)
  return (
    <CardShell
      title="Insurance policies"
      badge={data ? String(data.length) : null}
      leadId={leadId}
      webSection="insurance"
      loading={loading}
      error={error}
      onRetry={() => void reload()}
    >
      {data && data.length === 0 ? <Empty text="No policies recorded yet." /> : null}
      {data?.map((p) => (
        <View key={p.id} style={styles.subBlock}>
          <Text style={styles.listItemTitle}>{p.carrierName}</Text>
          <Text style={styles.listItemMeta}>
            {[p.coverageType ? p.coverageType.toUpperCase() : null, p.insuredParty ? `${titleCase(p.insuredParty)}'s policy` : null]
              .filter(Boolean)
              .join(' · ') || 'Policy'}
          </Text>
          <Row label="Limit" value={p.policyLimit ? `${money(p.policyLimit)}${p.coverageConfirmed ? ' · confirmed' : ''}` : 'Unknown'} />
          <Row label="Claim" value={[p.claimNumber, titleCase(p.claimStatus)].filter(Boolean).join(' · ')} />
          {p.liabilityDecision ? <Row label="Liability decision" value={titleCase(p.liabilityDecision)} /> : null}
          {p.adjusterName ? <Row label="Adjuster" value={p.adjusterName} /> : null}
          {p.adjusterPhone || p.adjusterEmail ? (
            <View style={styles.actionRow}>
              {p.adjusterPhone ? <ActionButton ghost label="Call adjuster" onPress={() => void Linking.openURL(`tel:${p.adjusterPhone}`)} /> : null}
              {p.adjusterEmail ? <ActionButton ghost label="Email adjuster" onPress={() => void Linking.openURL(`mailto:${p.adjusterEmail}`)} /> : null}
            </View>
          ) : null}
        </View>
      ))}
    </CardShell>
  )
}

// ---- Documents: e-sign ------------------------------------------------------------

const OPEN_ENVELOPE = new Set(['draft', 'sent', 'viewed'])

export function ESignCard({ leadId, userEmail }: { leadId: string; userEmail?: string | null }) {
  const load = useCallback(() => getCaseEnvelopes(leadId), [leadId])
  const { data, error, loading, reload } = useCaseData<DocumentEnvelope[]>(load)
  const [busy, setBusy] = useState<string | null>(null)
  const me = (userEmail || '').toLowerCase()

  async function run(key: string, fn: () => Promise<void>, done: string) {
    setBusy(key)
    try {
      await fn()
      Alert.alert(done)
      await reload()
    } catch (err) {
      Alert.alert('Something went wrong', getApiErrorMessage(err))
    } finally {
      setBusy(null)
    }
  }

  return (
    <CardShell
      title="E-signatures"
      badge={data ? String(data.length) : null}
      leadId={leadId}
      webSection="documents"
      loading={loading}
      error={error}
      onRetry={() => void reload()}
    >
      {data && data.length === 0 ? <Empty text="No documents sent for signature on this case." /> : null}
      {data?.map((env) => {
        const open = OPEN_ENVELOPE.has(env.status)
        const awaitingMe =
          open && Boolean(env.clientSignedAt) && Boolean(me) && (env.countersignerEmail || '').toLowerCase() === me
        return (
          <View key={env.id} style={styles.listItemColumn}>
            <Text style={styles.listItemTitle}>{env.title}</Text>
            <Text style={styles.listItemMeta}>
              {[
                awaitingMe ? 'Waiting on your countersignature' : titleCase(env.status),
                env.signerName,
                env.signedAt ? `Signed ${shortDate(env.signedAt)}` : env.sentAt ? `Sent ${shortDate(env.sentAt)}` : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </Text>
            <View style={styles.actionRow}>
              {awaitingMe && env.countersignUrl ? (
                <ActionButton label="Countersign" onPress={() => void Linking.openURL(env.countersignUrl as string)} />
              ) : null}
              {awaitingMe && !env.countersignUrl ? (
                <ActionButton
                  label="Resend my signing email"
                  busy={busy === `cs:${env.id}`}
                  onPress={() => void run(`cs:${env.id}`, () => resendCountersignEmail(env.id), 'Signing email sent')}
                />
              ) : null}
              {open && !env.clientSignedAt ? (
                <ActionButton
                  ghost
                  label="Remind signer"
                  busy={busy === `rm:${env.id}`}
                  onPress={() => void run(`rm:${env.id}`, () => remindEnvelope(leadId, env.id), 'Reminder sent')}
                />
              ) : null}
            </View>
          </View>
        )
      })}
    </CardShell>
  )
}

// ---- Tasks: workflow ------------------------------------------------------------------

export function WorkflowCard({ leadId }: { leadId: string }) {
  const load = useCallback(() => getCaseWorkflow(leadId), [leadId])
  const { data, error, loading, reload } = useCaseData<CaseWorkflow | null>(load)
  const [busyId, setBusyId] = useState<string | null>(null)
  const phase = useMemo(() => {
    if (!data?.phases?.length) return null
    return data.phases.find((p) => p.order === data.currentPhaseOrder) || data.phases.find((p) => p.completedSteps < p.totalSteps) || data.phases[0]
  }, [data])

  async function toggle(step: WorkflowStep) {
    setBusyId(step.id)
    try {
      await updateWorkflowStep(leadId, step.id, step.status === 'done' ? 'pending' : 'done')
      await reload()
    } catch (err) {
      Alert.alert('Could not update step', getApiErrorMessage(err))
    } finally {
      setBusyId(null)
    }
  }

  return (
    <CardShell
      title={data ? `Workflow · ${data.name}` : 'Workflow'}
      badge={data ? `${data.completedSteps}/${data.totalSteps}` : null}
      leadId={leadId}
      webSection="workflow"
      loading={loading}
      error={error}
      onRetry={() => void reload()}
    >
      {!data ? <Empty text="No workflow on this case yet." /> : null}
      {data && phase ? (
        <>
          <View style={styles.progressTrack}>
            <View style={[styles.progressFill, { width: `${data.totalSteps ? Math.round((data.completedSteps / data.totalSteps) * 100) : 0}%` }]} />
          </View>
          <Text style={styles.subLabel}>Current phase: {phase.name}</Text>
          {phase.stages.flatMap((stage) =>
            stage.steps.map((step) => {
              const done = step.status === 'done'
              return (
                <TouchableOpacity
                  key={step.id}
                  style={styles.stepRow}
                  onPress={() => void toggle(step)}
                  disabled={busyId === step.id || step.readOnly || step.status === 'skipped'}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: done }}
                  activeOpacity={0.7}
                >
                  {busyId === step.id ? (
                    <ActivityIndicator size="small" color={colors.primary} />
                  ) : (
                    <Ionicons name={done ? 'checkmark-circle' : 'ellipse-outline'} size={20} color={done ? colors.success : colors.primary} />
                  )}
                  <View style={styles.listItemBody}>
                    <Text style={[styles.stepTitle, done && styles.stepDone]}>{step.title}</Text>
                    <Text style={styles.listItemMeta}>
                      {[stage.name, step.assignedName, step.dueDate ? `Due ${shortDate(step.dueDate)}` : null, step.status === 'skipped' ? 'Skipped' : null]
                        .filter(Boolean)
                        .join(' · ')}
                    </Text>
                  </View>
                </TouchableOpacity>
              )
            })
          )}
        </>
      ) : null}
    </CardShell>
  )
}

// ---- Billing: referrals -------------------------------------------------------------

export function ReferralsCard({ leadId }: { leadId: string }) {
  const load = useCallback(() => getCaseCollaboration(leadId), [leadId])
  const { data, error, loading, reload } = useCaseData<CaseCollaboration>(load)
  const total = data ? data.referrals.length + data.coCounsel.length + data.shares.length : 0
  return (
    <CardShell
      title="Referrals & co-counsel"
      badge={data ? String(total) : null}
      leadId={leadId}
      webSection="referrals"
      loading={loading}
      error={error}
      onRetry={() => void reload()}
    >
      {data && total === 0 ? <Empty text="No referrals, co-counsel or case shares on this case." /> : null}
      {data?.referrals.map((r) => (
        <Row
          key={`ref-${r.id}`}
          label={`Referral · ${r.receivingFirmName || r.receivingEmail || r.receivingAttorney?.name || 'Attorney'}`}
          value={[r.feeSplitPercent != null ? `${r.feeSplitPercent}% split` : null, titleCase(r.status)].filter(Boolean).join(' · ')}
        />
      ))}
      {data?.coCounsel.map((c) => (
        <Row
          key={`co-${c.id}`}
          label={`Co-counsel · ${c.coCounselFirmName || c.coCounselEmail || c.coCounselAttorney?.name || 'Attorney'}`}
          value={[c.feeSplitPercent != null ? `${c.feeSplitPercent}% split` : null, titleCase(c.workflowStatus || c.status)].filter(Boolean).join(' · ')}
        />
      ))}
      {data?.shares.map((s) => (
        <Row
          key={`sh-${s.id}`}
          label={`Shared with · ${s.sharedWithFirmName || s.sharedWithEmail || s.sharedWithAttorney?.name || 'Attorney'}`}
          value={[titleCase(s.accessLevel), titleCase(s.status)].filter(Boolean).join(' · ')}
        />
      ))}
    </CardShell>
  )
}

// ---- Overview: client info ----------------------------------------------------------------

const CONTACT_FIELDS: Array<{ key: keyof ClientContact; label: string; keyboard?: 'email-address' | 'phone-pad' }> = [
  { key: 'firstName', label: 'First name' },
  { key: 'lastName', label: 'Last name' },
  { key: 'email', label: 'Email', keyboard: 'email-address' },
  { key: 'phone', label: 'Phone', keyboard: 'phone-pad' },
  { key: 'addressLine1', label: 'Address' },
  { key: 'addressLine2', label: 'Address line 2' },
  { key: 'city', label: 'City' },
  { key: 'state', label: 'State' },
  { key: 'postalCode', label: 'ZIP' },
]

export function ClientInfoCard({ leadId }: { leadId: string }) {
  const load = useCallback(() => getClientContact(leadId), [leadId])
  const { data, error, loading, reload, setData } = useCaseData<ClientContact>(load)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState<Partial<ClientContact>>({})
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  const address = data
    ? [data.addressLine1, data.addressLine2, [data.city, data.state].filter(Boolean).join(', '), data.postalCode].filter(Boolean).join(' · ')
    : ''

  async function save() {
    setSaving(true)
    setSaveError(null)
    try {
      const updated = await updateClientContact(leadId, draft)
      setData({ ...(data as ClientContact), ...draft, ...(updated || {}) })
      setEditing(false)
    } catch (err) {
      setSaveError(getApiErrorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <CardShell title="Client info" loading={loading} error={error} onRetry={() => void reload()}>
      {data ? (
        <>
          <Row label="Name" value={[data.firstName, data.lastName].filter(Boolean).join(' ') || '—'} />
          <Row label="Email" value={data.email || '—'} />
          <Row label="Phone" value={data.phone || '—'} />
          <Row label="Address" value={address || '—'} />
          <View style={styles.actionRow}>
            <ActionButton
              label="Edit client info"
              onPress={() => {
                setDraft({ ...data })
                setSaveError(null)
                setEditing(true)
              }}
            />
          </View>
        </>
      ) : null}
      <Modal visible={editing} animationType="slide" transparent onRequestClose={() => setEditing(false)}>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.overlay}>
          <View style={styles.sheet}>
            <Text style={styles.sheetTitle}>Edit client info</Text>
            <ScrollView style={styles.sheetBody} keyboardShouldPersistTaps="handled">
              {CONTACT_FIELDS.map((f) => (
                <View key={f.key} style={styles.field}>
                  <Text style={styles.fieldLabel}>{f.label}</Text>
                  <TextInput
                    style={styles.input}
                    value={String(draft[f.key] ?? '')}
                    onChangeText={(v) => setDraft((d) => ({ ...d, [f.key]: v }))}
                    keyboardType={f.keyboard}
                    autoCapitalize={f.keyboard === 'email-address' ? 'none' : 'words'}
                    placeholderTextColor={colors.muted}
                  />
                </View>
              ))}
              {draft.email !== data?.email ? (
                <Text style={styles.hint}>Changing the email here does not change the client&apos;s portal sign-in.</Text>
              ) : null}
            </ScrollView>
            {saveError ? <Text style={styles.errorText}>{saveError}</Text> : null}
            <SheetButtons onCancel={() => setEditing(false)} onSave={() => void save()} saving={saving} saveLabel="Save" />
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </CardShell>
  )
}

function SheetButtons({ onCancel, onSave, saving, saveLabel, disabled }: { onCancel: () => void; onSave: () => void; saving: boolean; saveLabel: string; disabled?: boolean }) {
  return (
    <View style={styles.sheetButtons}>
      <TouchableOpacity style={styles.cancel} onPress={onCancel} disabled={saving}>
        <Text style={styles.cancelText}>Cancel</Text>
      </TouchableOpacity>
      <TouchableOpacity style={[styles.save, (saving || disabled) && styles.saveDisabled]} onPress={onSave} disabled={saving || disabled}>
        {saving ? <ActivityIndicator color="#fff" /> : <Text style={styles.saveText}>{saveLabel}</Text>}
      </TouchableOpacity>
    </View>
  )
}

// ---- Overview: activity timeline ------------------------------------------------------

type ActivityEvent = { key: string; at: string; icon: keyof typeof Ionicons.glyphMap; title: string; detail?: string | null }

export function CaseActivityCard({
  leadId,
  submittedAt,
  retainedAt,
  evidenceFiles,
  negotiations,
}: {
  leadId: string
  submittedAt?: string | null
  retainedAt?: string | null
  evidenceFiles: LeadEvidenceFile[]
  negotiations: NegotiationEvent[]
}) {
  const load = useCallback(async () => {
    const [notes, contacts] = await Promise.allSettled([getLeadNotes(leadId), getContactLog(leadId)])
    return {
      notes: notes.status === 'fulfilled' ? notes.value : [],
      contacts: contacts.status === 'fulfilled' ? contacts.value : [],
    }
  }, [leadId])
  const { data, error, loading, reload } = useCaseData(load)
  const [showAll, setShowAll] = useState(false)

  const events = useMemo(() => {
    const list: ActivityEvent[] = []
    if (submittedAt) list.push({ key: 'submitted', at: submittedAt, icon: 'flag-outline', title: 'Case submitted' })
    if (retainedAt) list.push({ key: 'retained', at: retainedAt, icon: 'ribbon-outline', title: 'Client retained' })
    for (const f of evidenceFiles) {
      const at = (f as any).createdAt || (f as any).uploadedAt
      if (at) list.push({ key: `file-${f.id}`, at, icon: 'document-attach-outline', title: 'File added', detail: f.originalName || f.filename })
    }
    for (const n of negotiations) {
      const at = n.eventDate || n.createdAt
      if (at) list.push({ key: `neg-${n.id}`, at, icon: 'cash-outline', title: titleCase(n.eventType), detail: n.amount ? money(n.amount) : n.notes })
    }
    for (const note of data?.notes || []) {
      list.push({ key: `note-${note.id}`, at: note.createdAt, icon: 'create-outline', title: note.noteType ? `${titleCase(note.noteType)} note` : 'Note', detail: note.message })
    }
    for (const c of data?.contacts || []) {
      list.push({
        key: `contact-${c.id}`,
        at: c.completedAt || c.scheduledAt || c.createdAt,
        icon: c.contactType === 'call' ? 'call-outline' : c.contactType === 'email' ? 'mail-outline' : 'chatbubble-outline',
        title: `${titleCase(c.contactType)}${c.status ? ` · ${titleCase(c.status)}` : ''}`,
        detail: c.notes,
      })
    }
    return list
      .filter((e) => Number.isFinite(new Date(e.at).getTime()))
      .sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime())
  }, [data, submittedAt, retainedAt, evidenceFiles, negotiations])

  const visible = showAll ? events : events.slice(0, 8)
  return (
    <CardShell title="Activity" badge={String(events.length)} loading={loading} error={error} onRetry={() => void reload()}>
      {events.length === 0 ? <Empty text="No activity on this case yet." /> : null}
      <View style={styles.timeline}>
        {visible.map((e) => (
          <View key={e.key} style={styles.timelineItem}>
            <Ionicons name={e.icon} size={16} color={colors.primary} style={styles.timelineIcon} />
            <View style={styles.listItemBody}>
              <Text style={styles.listItemTitle}>{e.title}</Text>
              <Text style={styles.listItemMeta} numberOfLines={2}>
                {[shortDate(e.at), e.detail].filter(Boolean).join(' · ')}
              </Text>
            </View>
          </View>
        ))}
      </View>
      {events.length > 8 ? (
        <TouchableOpacity onPress={() => setShowAll((v) => !v)} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
          <Text style={styles.link}>{showAll ? 'Show less' : `Show all ${events.length}`}</Text>
        </TouchableOpacity>
      ) : null}
    </CardShell>
  )
}

// ---- Overview: case controls (name, video call, portal invite, close) ------------------

const INVITE_ERRORS: Record<string, string> = {
  no_email: 'Add the client’s email in Client info first.',
  already_claimed: 'The client already has portal access.',
  account_exists: 'The client already has a ClearCaseIQ account.',
  recently_invited: 'An invite went out recently. Try again later.',
  invite_limit: 'The invite limit for this client has been reached.',
  delivery_failed: 'The invite email could not be delivered.',
}

export function CaseControlsCard({
  leadId,
  caseName,
  closed,
  onChanged,
}: {
  leadId: string
  caseName: string | null
  closed: boolean
  onChanged: () => void
}) {
  const [nameOpen, setNameOpen] = useState(false)
  const [nameDraft, setNameDraft] = useState(caseName || '')
  const [closeOpen, setCloseOpen] = useState(false)
  const [closeReason, setCloseReason] = useState<string>('')
  const [busy, setBusy] = useState<string | null>(null)
  const [sheetError, setSheetError] = useState<string | null>(null)
  const [invite, setInvite] = useState<ClientInviteState | null>(null)
  const [zoom, setZoom] = useState<{ configured: boolean; connected: boolean } | null>(null)

  useEffect(() => {
    void getClientInvite(leadId).then(setInvite).catch(() => setInvite(null))
    void getZoomStatus().then(setZoom).catch(() => setZoom(null))
  }, [leadId])

  async function saveName() {
    setBusy('name')
    setSheetError(null)
    try {
      await updateCaseName(leadId, nameDraft.trim() ? nameDraft.trim().slice(0, 160) : null)
      setNameOpen(false)
      onChanged()
    } catch (err) {
      setSheetError(getApiErrorMessage(err))
    } finally {
      setBusy(null)
    }
  }

  async function submitClose() {
    if (!closeReason) return
    setBusy('close')
    setSheetError(null)
    try {
      await closeCase(leadId, closeReason)
      setCloseOpen(false)
      onChanged()
    } catch (err) {
      setSheetError(getApiErrorMessage(err))
    } finally {
      setBusy(null)
    }
  }

  function confirmReopen() {
    Alert.alert('Reopen this case?', 'It moves back into your active caseload.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Reopen',
        onPress: async () => {
          setBusy('reopen')
          try {
            await reopenCase(leadId)
            onChanged()
          } catch (err) {
            Alert.alert('Could not reopen', getApiErrorMessage(err))
          } finally {
            setBusy(null)
          }
        },
      },
    ])
  }

  async function invitePortal() {
    setBusy('invite')
    try {
      const next = await sendClientInvite(leadId)
      setInvite(next)
      Alert.alert('Invite sent', next.email ? `Sent to ${next.email}.` : 'The client was invited to the portal.')
    } catch (err) {
      const code = getApiErrorCode(err)
      Alert.alert('Invite not sent', (code && INVITE_ERRORS[code]) || getApiErrorMessage(err))
    } finally {
      setBusy(null)
    }
  }

  async function startVideo() {
    setBusy('video')
    try {
      if (zoom && !zoom.connected) {
        const url = await connectZoom()
        if (url) await Linking.openURL(url)
        Alert.alert('Connect Zoom', 'Finish connecting Zoom in your browser, then tap Start video call again.')
        return
      }
      const call = await startCaseVideoCall(leadId)
      const url = call.startUrl || call.joinUrl
      if (url) await Linking.openURL(url)
    } catch (err) {
      if (getApiErrorCode(err) === 'zoom_not_connected') {
        setZoom((z) => (z ? { ...z, connected: false } : z))
        Alert.alert('Connect Zoom', 'Connect your Zoom account first, then start the call.')
      } else {
        Alert.alert('Could not start the call', getApiErrorMessage(err))
      }
    } finally {
      setBusy(null)
    }
  }

  const inviteLabel =
    invite?.state === 'active' ? 'Client portal active' : invite?.state === 'invited' ? 'Resend portal invite' : 'Invite client to portal'

  return (
    <CardShell title="Case controls" badge={closed ? 'Closed' : null}>
      <Row label="Case name" value={caseName || 'Not set'} />
      {invite ? (
        <Row
          label="Client portal"
          value={invite.state === 'active' ? 'Active' : invite.state === 'invited' ? `Invited ${shortDate(invite.lastInvitedAt)}` : 'Not invited'}
        />
      ) : null}
      <View style={styles.actionRow}>
        {zoom?.configured && !closed ? (
          <ActionButton label={zoom.connected ? 'Start video call' : 'Connect Zoom'} onPress={() => void startVideo()} busy={busy === 'video'} />
        ) : null}
        {invite && invite.state !== 'active' && !invite.limitReached ? (
          <ActionButton label={inviteLabel} onPress={() => void invitePortal()} busy={busy === 'invite'} />
        ) : null}
        <ActionButton
          ghost
          label="Rename"
          onPress={() => {
            setNameDraft(caseName || '')
            setSheetError(null)
            setNameOpen(true)
          }}
        />
        {closed ? (
          <ActionButton ghost label="Reopen case" onPress={confirmReopen} busy={busy === 'reopen'} />
        ) : (
          <ActionButton
            ghost
            label="Close case"
            onPress={() => {
              setCloseReason('')
              setSheetError(null)
              setCloseOpen(true)
            }}
          />
        )}
      </View>

      <Modal visible={nameOpen} animationType="slide" transparent onRequestClose={() => setNameOpen(false)}>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.overlay}>
          <View style={styles.sheet}>
            <Text style={styles.sheetTitle}>Rename case</Text>
            <TextInput
              style={styles.input}
              value={nameDraft}
              onChangeText={setNameDraft}
              placeholder="e.g. Curie v. Rivera"
              placeholderTextColor={colors.muted}
              maxLength={160}
              autoFocus
            />
            <Text style={styles.hint}>Leave blank to go back to the default name.</Text>
            {sheetError ? <Text style={styles.errorText}>{sheetError}</Text> : null}
            <SheetButtons onCancel={() => setNameOpen(false)} onSave={() => void saveName()} saving={busy === 'name'} saveLabel="Save" />
          </View>
        </KeyboardAvoidingView>
      </Modal>

      <Modal visible={closeOpen} animationType="slide" transparent onRequestClose={() => setCloseOpen(false)}>
        <View style={styles.overlay}>
          <View style={styles.sheet}>
            <Text style={styles.sheetTitle}>Close case</Text>
            <Text style={styles.hint}>Why is this case closing?</Text>
            <View style={styles.chips}>
              {CLOSE_REASONS.map((r) => (
                <TouchableOpacity
                  key={r.value}
                  style={[styles.chip, closeReason === r.value && styles.chipOn]}
                  onPress={() => setCloseReason(r.value)}
                >
                  <Text style={[styles.chipText, closeReason === r.value && styles.chipTextOn]}>{r.label}</Text>
                </TouchableOpacity>
              ))}
            </View>
            {sheetError ? <Text style={styles.errorText}>{sheetError}</Text> : null}
            <SheetButtons
              onCancel={() => setCloseOpen(false)}
              onSave={() => void submitClose()}
              saving={busy === 'close'}
              saveLabel="Close case"
              disabled={!closeReason}
            />
          </View>
        </View>
      </Modal>
    </CardShell>
  )
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.card,
    borderRadius: radii.lg,
    padding: space.lg,
    marginBottom: space.md,
    borderWidth: 1,
    borderColor: colors.border,
    ...shadows.soft,
  },
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  cardTitle: { flex: 1, fontSize: 14, fontWeight: '700', color: colors.textSecondary, marginBottom: space.sm },
  badge: { fontSize: 13, fontWeight: '700', color: colors.primary, marginBottom: space.sm },
  loader: { marginVertical: space.md },
  link: { fontSize: 13, fontWeight: '700', color: colors.primary },
  webLink: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: space.md },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: space.md,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  rowLabel: { flexShrink: 1, fontSize: 11, fontWeight: '700', color: colors.textSecondary, textTransform: 'uppercase', letterSpacing: 0.4 },
  rowValue: { flex: 1, textAlign: 'right', fontSize: 14, fontWeight: '600', color: colors.text },
  rowValueStrong: { fontWeight: '800', color: colors.primaryDark },
  subBlock: { marginTop: space.md, paddingTop: space.sm, borderTopWidth: 1, borderTopColor: colors.border },
  subLabel: { fontSize: 12, fontWeight: '800', color: colors.textSecondary, textTransform: 'uppercase', letterSpacing: 0.45, marginTop: space.sm },
  paragraph: { marginTop: space.sm, fontSize: 14, lineHeight: 20, color: colors.text },
  hint: { marginTop: space.sm, fontSize: 12, lineHeight: 17, color: colors.textSecondary },
  emptyText: { fontSize: 14, lineHeight: 20, color: colors.textSecondary },
  errorText: { fontSize: 13, color: colors.danger, marginVertical: space.sm },
  notice: { marginTop: space.sm, padding: space.md, borderRadius: radii.md, borderWidth: 1 },
  noticeWarning: { backgroundColor: colors.warningMuted, borderColor: colors.warning + '77' },
  noticeDanger: { backgroundColor: colors.danger + '12', borderColor: colors.danger + '55' },
  noticeText: { fontSize: 13, lineHeight: 18, color: colors.text },
  listItem: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: space.sm, borderBottomWidth: 1, borderBottomColor: colors.border },
  listItemColumn: { paddingVertical: space.sm, borderBottomWidth: 1, borderBottomColor: colors.border },
  listItemBody: { flex: 1 },
  listItemTitle: { fontSize: 14, fontWeight: '700', color: colors.text },
  listItemMeta: { marginTop: 2, fontSize: 12, lineHeight: 17, color: colors.textSecondary },
  actionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginTop: space.sm },
  action: {
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.primary + '44',
    backgroundColor: colors.primary + '10',
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    minHeight: 36,
    justifyContent: 'center',
  },
  actionGhost: { backgroundColor: 'transparent', borderColor: colors.border },
  actionText: { fontSize: 13, fontWeight: '800', color: colors.primaryDark },
  timeline: { marginTop: space.sm, gap: space.md },
  timelineItem: { flexDirection: 'row', gap: space.sm, alignItems: 'flex-start' },
  timelineDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.primary, marginTop: 4 },
  timelineIcon: { marginTop: 2 },
  progressTrack: { height: 8, borderRadius: 4, backgroundColor: colors.border, overflow: 'hidden', marginVertical: space.sm },
  progressFill: { height: '100%', backgroundColor: colors.primary },
  stepRow: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm, paddingVertical: space.sm },
  stepTitle: { fontSize: 14, fontWeight: '600', color: colors.text },
  stepDone: { color: colors.textSecondary, textDecorationLine: 'line-through' },
  overlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(15,23,42,0.45)' },
  sheet: {
    backgroundColor: colors.card,
    borderTopLeftRadius: radii.xl,
    borderTopRightRadius: radii.xl,
    padding: space.lg,
    paddingBottom: space.xl,
    maxHeight: '88%',
  },
  sheetTitle: { fontSize: 18, fontWeight: '800', color: colors.text, marginBottom: space.md },
  sheetBody: { flexGrow: 0 },
  field: { marginBottom: space.md },
  fieldLabel: { fontSize: 12, fontWeight: '700', color: colors.textSecondary, marginBottom: space.xs },
  input: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.md,
    paddingHorizontal: space.md,
    paddingVertical: 10,
    fontSize: 15,
    color: colors.text,
    backgroundColor: colors.surface,
  },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginVertical: space.md },
  chip: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: radii.md, borderWidth: 1, borderColor: colors.border },
  chipOn: { borderColor: colors.primary, backgroundColor: colors.primary + '14' },
  chipText: { fontSize: 13, color: colors.text },
  chipTextOn: { color: colors.primaryDark, fontWeight: '700' },
  sheetButtons: { flexDirection: 'row', gap: space.md, marginTop: space.md },
  cancel: { flex: 1, paddingVertical: 14, borderRadius: radii.lg, borderWidth: 1, borderColor: colors.border, alignItems: 'center' },
  cancelText: { fontSize: 15, fontWeight: '700', color: colors.text },
  save: { flex: 1, paddingVertical: 14, borderRadius: radii.lg, backgroundColor: colors.primary, alignItems: 'center' },
  saveDisabled: { opacity: 0.5 },
  saveText: { fontSize: 15, fontWeight: '700', color: '#fff' },
})
