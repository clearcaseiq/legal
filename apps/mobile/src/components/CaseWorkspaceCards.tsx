/**
 * Case workspace cards for the mobile case tabs. Each mirrors a web workspace
 * section (app/src/features/casework) against the same endpoints, shows the
 * figures an attorney needs on the go, and links to the web section for the
 * heavier editing.
 */
import { Fragment, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { router } from 'expo-router'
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
  getCaseSettlementStatements,
  getCaseWorkflow,
  getCorrectionImpact,
  getClientContact,
  getClientInvite,
  getContactLog,
  getDemandLetters,
  getDeliveryJobs,
  getLeadNotes,
  getZoomStatus,
  markDemandLetterSent,
  retryDeliveryJob,
  confirmEnvelopeEngagement,
  correctSignerEmail,
  listEnvelopeSignEvents,
  remindEnvelope,
  reopenCase,
  resendCountersignEmail,
  retryEnvelopeFinalization,
  sendClientInvite,
  shareEnvelopePdf,
  startCaseVideoCall,
  textEnvelope,
  voidEnvelope,
  type DocumentEnvelopeSignEvent,
  updateCaseName,
  updateClientContact,
  updateWorkflowStep,
  createCaseDamage,
  createInsurancePolicy,
  createLiabilityItem,
  createMedicalEntry,
  deleteCaseDamage,
  deleteInsurancePolicy,
  deleteLiabilityItem,
  deleteMedicalEntry,
  requestDecPage,
  requestEvidenceUpload,
  setDamagesMeasure,
  updateCaseDamage,
  updateCaseLiability,
  updateInsurancePolicy,
  updateLiabilityItem,
  updateMedicalEntry,
  updateMedicalStatus,
  createCaseExpense,
  createCaseLien,
  deleteCaseExpense,
  deleteCaseLien,
  setCaseSettlementStatus,
  updateCaseLien,
  updateCaseSettlement,
  approveCaseSettlementStatement,
  type SettlementStatus,
  type CaseCollaboration,
  type CaseLiability,
  type CaseSettlement,
  type MobileSettlementStatement,
  type CaseWorkflow,
  type CorrectionImpact,
  type ClientContact,
  type ClientInviteState,
  type DamageItem,
  type DamagesSummary,
  type DemandLetterSummary,
  type MobileDeliveryJob,
  type DocumentEnvelope,
  type InsurancePolicy,
  type LiabilityDefendant,
  type LiabilityEvidenceItem,
  type MedicalTimeline,
  type NegotiationEvent,
  type LeadEvidenceFile,
  type WorkflowStep,
} from '../lib/api'
import {
  BILLING_STATUSES,
  CITATION_TARGETS,
  CLAIM_STATUSES,
  COVERAGE_TYPES,
  DAMAGE_CATEGORIES,
  DEFENDANT_ROLES,
  ENTRY_STATUSES,
  EVIDENCE_STATUSES,
  EVIDENCE_TYPES,
  EXPENSE_CATEGORIES,
  FAULT_POSTURES,
  FEE_BASES,
  INSURED_PARTIES,
  LIEN_STATUSES,
  LIEN_TYPES,
  MAX_DEMAND_EXCERPT,
  PAYERS,
  numOrNull,
  settlementScenarioInitial,
  settlementScenarioPayload,
  validateSettlementScenario,
  TREATMENT_STATUSES,
  VISIT_TYPES,
  damageInitial,
  damagePayload,
  defendantInitial,
  defendantPayload,
  evidenceInitial,
  evidencePayload,
  insuranceInitial,
  insurancePayload,
  isMedicalCategory,
  labelFor,
  liabilityInitial,
  liabilityPayload,
  medicalEntryInitial,
  medicalEntryPayload,
  medicalStatusInitial,
  medicalStatusPayload,
  validateDamage,
  validateDefendant,
  validateEvidence,
  validateInsurance,
  validateLiability,
  validateMedicalEntry,
  validateMedicalStatus,
} from '../lib/claimForms'
import { webLink } from '../lib/legalLinks'
import { openSignUrl } from '../lib/openSignUrl'
import { DemandLetterEditor } from './DemandLetterEditor'
import { FormSheet, type FormField, type FormValues } from './FormSheet'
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
  editable,
  loading,
  error,
  onRetry,
  children,
}: {
  title: string
  badge?: string | null
  leadId?: string
  webSection?: string
  /** The card edits in place, so the web link is only a shortcut. */
  editable?: boolean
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
          <Text style={styles.link}>{editable ? 'Open on web' : 'Open on web to edit'}</Text>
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

const SCENARIO_FIELDS: FormField[] = [
  { key: 'grossAmount', label: 'Gross settlement', kind: 'money', placeholder: 'Leave blank to use the estimate' },
  { key: 'contingencyPct', label: 'Contingency fee', kind: 'percent' },
  { key: 'feeBasis', label: 'Fee calculated on', kind: 'select', options: FEE_BASES },
  { key: 'includeStaffTime', label: 'Include staff time as a case cost', kind: 'toggle' },
]

const NEW_LIEN_FIELDS: FormField[] = [
  { key: 'name', label: 'Lienholder', kind: 'text' },
  { key: 'type', label: 'Type', kind: 'select', options: LIEN_TYPES },
  { key: 'amount', label: 'Asserted amount', kind: 'money' },
]

const LIEN_FIELDS: FormField[] = [
  { key: 'finalAmount', label: 'Negotiated amount', kind: 'money', placeholder: 'Leave blank if not reduced' },
  { key: 'status', label: 'Status', kind: 'select', options: LIEN_STATUSES },
]

const EXPENSE_FIELDS: FormField[] = [
  { key: 'category', label: 'Category', kind: 'select', options: EXPENSE_CATEGORIES },
  { key: 'description', label: 'Description', kind: 'text' },
  { key: 'amount', label: 'Amount', kind: 'money' },
]

export function CorrectionImpactCard({ leadId }: { leadId: string }) {
  const load = useCallback(() => getCorrectionImpact(leadId), [leadId])
  const { data, error, loading, reload } = useCaseData<CorrectionImpact | null>(load)
  if (!loading && !error && !data) return null
  return (
    <CardShell title="Correction learning impact" loading={loading} error={error} onRetry={reload}>
      {data ? (
        <View>
          <Text style={styles.paragraph}>{data.note}</Text>
          {data.currentCalibrationVersion ? (
            <Text style={styles.hint}>Current calibration: {data.currentCalibrationVersion}</Text>
          ) : null}
          <Text style={styles.hint}>Read-only governance status · no protected case data</Text>
        </View>
      ) : null}
    </CardShell>
  )
}

export function SettlementCard({ leadId }: { leadId: string }) {
  const load = useCallback(() => getCaseSettlement(leadId), [leadId])
  const { data, error, loading, reload } = useCaseData<CaseSettlement>(load)
  const { open, element } = useSheet(reload)
  const [statusBusy, setStatusBusy] = useState(false)
  const [statements, setStatements] = useState<MobileSettlementStatement[]>([])
  const locked = data ? data.status !== 'draft' : false

  useEffect(() => {
    if (!data?.assessmentId) return
    void getCaseSettlementStatements(data.assessmentId).then(setStatements).catch(() => setStatements([]))
  }, [data?.assessmentId, data?.status])

  const editScenario = () =>
    data &&
    open({
      title: 'Settlement inputs',
      fields: SCENARIO_FIELDS,
      initial: settlementScenarioInitial(data),
      validate: validateSettlementScenario,
      onSubmit: async (v) => {
        await updateCaseSettlement(leadId, settlementScenarioPayload(v))
      },
    })

  const addLien = () =>
    open({
      title: 'Add lien',
      fields: NEW_LIEN_FIELDS,
      initial: { name: '', type: 'medical_provider', amount: '' },
      submitLabel: 'Add lien',
      validate: (v) => (String(v.name || '').trim() ? null : 'Enter the lienholder name.'),
      onSubmit: (v) => createCaseLien(leadId, { name: String(v.name).trim(), type: String(v.type), amount: numOrNull(v.amount), status: 'open' }),
    })

  const editLien = (lien: CaseSettlement['liens'][number]) =>
    open({
      title: lien.name,
      fields: LIEN_FIELDS,
      initial: { finalAmount: lien.negotiated ? String(lien.final) : '', status: lien.status },
      validate: (v) => {
        const n = numOrNull(v.finalAmount)
        return n != null && (n < 0 || n > lien.asserted) ? 'The negotiated amount must be between $0 and the asserted amount.' : null
      },
      onSubmit: (v) => updateCaseLien(leadId, lien.id, { finalAmount: numOrNull(v.finalAmount), status: String(v.status) }),
      onDelete: () => deleteCaseLien(leadId, lien.id),
      deleteLabel: 'Remove lien',
    })

  const addExpense = () =>
    open({
      title: 'Add case cost',
      fields: EXPENSE_FIELDS,
      initial: { category: 'filing', description: '', amount: '' },
      submitLabel: 'Add cost',
      validate: (v) =>
        !String(v.description || '').trim() ? 'Enter a description.' : !(numOrNull(v.amount) && numOrNull(v.amount)! > 0) ? 'Enter an amount.' : null,
      onSubmit: (v) => createCaseExpense(leadId, { category: String(v.category), description: String(v.description).trim(), amount: numOrNull(v.amount)! }),
    })

  const removeExpense = (id: string, label: string) =>
    Alert.alert('Remove this cost?', label, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: async () => {
          try {
            await deleteCaseExpense(leadId, id)
            await reload()
          } catch (err) {
            Alert.alert('Could not remove the cost', getApiErrorMessage(err))
          }
        },
      },
    ])

  async function changeStatus(status: SettlementStatus, note?: string) {
    setStatusBusy(true)
    try {
      await setCaseSettlementStatus(leadId, status, note)
      await reload()
    } catch (err) {
      if (getApiErrorCode(err) === 'CLIENT_ACCEPTANCE_REQUIRED') {
        open({
          title: 'Record client approval',
          fields: [
            {
              key: 'note',
              label: 'How the client approved',
              kind: 'multiline',
              placeholder: 'e.g. Client approved the net by phone on 3/4 at 2pm',
              hint: getApiErrorMessage(err),
            },
          ],
          initial: { note: '' },
          submitLabel: 'Finalize',
          validate: (v) => (String(v.note || '').trim() ? null : 'Describe how the client approved the settlement.'),
          onSubmit: async (v) => {
            await setCaseSettlementStatus(leadId, 'finalized', String(v.note).trim())
          },
        })
      } else {
        Alert.alert('Could not update the settlement', getApiErrorMessage(err))
      }
    } finally {
      setStatusBusy(false)
    }
  }

  const confirmStatus = (status: SettlementStatus) => {
    const copy: Record<SettlementStatus, [string, string]> = {
      finalized: ['Finalize the statement?', 'This locks the numbers for the client to sign. You can reopen it while funds are pending.'],
      disbursed: ['Mark funds disbursed?', 'Record that the client, liens and costs have been paid from trust.'],
      draft: ['Reopen the statement?', 'The numbers become editable again.'],
    }
    Alert.alert(copy[status][0], copy[status][1], [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Continue', onPress: () => void changeStatus(status) },
    ])
  }

  return (
    <CardShell
      title="Settlement statement"
      badge={data ? titleCase(data.status) : null}
      leadId={leadId}
      webSection="settlement"
      editable
      loading={loading}
      error={error}
      onRetry={() => void reload()}
    >
      {data ? (
        <>
          <Row label={data.grossIsEstimate ? 'Gross (estimate)' : 'Gross recovery'} value={money(data.gross)} />
          <Row
            label={`Attorney fee (${Math.round(data.contingencyPct * 100) / 100}%${data.feeBasis === 'net_of_costs' ? ', net of costs' : ''})`}
            value={`− ${money(data.attorneyFee)}`}
          />
          <Row label={data.staffTime?.included ? 'Case costs (incl. staff time)' : 'Case costs'} value={`− ${money(data.costs)}`} />
          <Row
            label="Medical liens"
            value={`− ${money(data.liensFinal)}${data.lienSavings > 0 ? ` (saved ${money(data.lienSavings)})` : ''}`}
          />
          <Row label="Net to client" value={`${money(data.netToClient)} · ${Math.round(data.netPct * 100)}%`} strong />
          {!locked ? (
            <View style={styles.actionRow}>
              <ActionButton ghost label="Edit inputs" onPress={() => void editScenario()} />
            </View>
          ) : null}
          {data.warnings.map((w) => (
            <View key={w.message} style={[styles.notice, w.level === 'danger' ? styles.noticeDanger : styles.noticeWarning]}>
              <Text style={styles.noticeText}>{w.message}</Text>
            </View>
          ))}
          {data.grossIsEstimate ? <Text style={styles.hint}>Gross uses the modeled estimate until you enter the agreed amount.</Text> : null}

          <View style={styles.subBlock}>
            <Text style={styles.subLabel}>Liens</Text>
            {data.liens.length === 0 ? <Empty text="No liens recorded." /> : null}
            {data.liens.map((lien) =>
              locked ? (
                <Row
                  key={lien.id}
                  label={`${lien.name} · ${labelFor(LIEN_STATUSES, lien.status)}`}
                  value={lien.negotiated ? `${money(lien.final)} of ${money(lien.asserted)}` : money(lien.asserted)}
                />
              ) : (
                <EditRow
                  key={lien.id}
                  title={lien.name}
                  meta={[
                    labelFor(LIEN_TYPES, lien.type),
                    labelFor(LIEN_STATUSES, lien.status),
                    lien.negotiated ? `${money(lien.final)} of ${money(lien.asserted)}` : money(lien.asserted),
                  ].join(' · ')}
                  onPress={() => editLien(lien)}
                />
              ),
            )}
            {!locked ? <AddLink label="Add lien" onPress={addLien} /> : null}
          </View>

          <View style={styles.subBlock}>
            <Text style={styles.subLabel}>Case costs</Text>
            {(data.costItems || []).length === 0 ? <Empty text="No case costs recorded." /> : null}
            {(data.costItems || []).map((c) => (
              <View key={c.id} style={styles.listItem}>
                <View style={styles.listItemBody}>
                  <Text style={styles.listItemTitle}>{c.description}</Text>
                  <Text style={styles.listItemMeta}>
                    {[labelFor(EXPENSE_CATEGORIES, c.category), money(c.amount), c.incurredAt ? shortDate(c.incurredAt) : null].filter(Boolean).join(' · ')}
                  </Text>
                </View>
                {!locked ? (
                  <TouchableOpacity onPress={() => removeExpense(c.id, c.description)} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }} accessibilityLabel={`Remove ${c.description}`}>
                    <Ionicons name="trash-outline" size={18} color={colors.danger} />
                  </TouchableOpacity>
                ) : null}
              </View>
            ))}
            {!locked ? <AddLink label="Add case cost" onPress={addExpense} /> : null}
          </View>

          <View style={styles.actionRow}>
            {data.status === 'draft' ? <ActionButton label="Finalize statement" busy={statusBusy} onPress={() => confirmStatus('finalized')} /> : null}
            {data.status === 'finalized' ? (
              <>
                <ActionButton label="Mark disbursed" busy={statusBusy} onPress={() => confirmStatus('disbursed')} />
                <ActionButton ghost label="Reopen" onPress={() => confirmStatus('draft')} />
              </>
            ) : null}
          </View>
          <View style={styles.subBlock}>
            <Text style={styles.subLabel}>Trust record</Text>
            <Text style={styles.hint}>
              Records transactions reported by the firm. ClearCaseIQ does not move, hold, or verify bank funds.
            </Text>
            {statements.length ? (
              <>
                <Row label={`Statement v${statements[0].version}`} value={titleCase(statements[0].status)} strong />
                <Row label="Net to client" value={money(Number(statements[0].netToClient))} />
                {statements[0].status === 'submitted' ? (
                  <View style={styles.actionRow}>
                    <ActionButton
                      label="Attorney approve"
                      busy={statusBusy}
                      onPress={async () => {
                        setStatusBusy(true)
                        try {
                          await approveCaseSettlementStatement(data.assessmentId, statements[0].id)
                          setStatements(await getCaseSettlementStatements(data.assessmentId))
                        } catch (err) {
                          Alert.alert('Could not approve the statement', getApiErrorMessage(err))
                        } finally {
                          setStatusBusy(false)
                        }
                      }}
                    />
                  </View>
                ) : null}
              </>
            ) : <Empty text="No versioned settlement statement yet." />}
          </View>
          {data.status !== 'draft' ? (
            <Text style={styles.hint}>
              {data.status === 'disbursed'
                ? `Disbursed ${shortDate(data.disbursedAt)}${data.disbursedByName ? ` by ${data.disbursedByName}` : ''}.`
                : `Finalized ${shortDate(data.finalizedAt)}${data.finalizedByName ? ` by ${data.finalizedByName}` : ''}. Funds pending.`}
            </Text>
          ) : null}
        </>
      ) : null}
      {element}
    </CardShell>
  )
}

export function DemandLettersCard({ leadId }: { leadId: string }) {
  const load = useCallback(() => getDemandLetters(leadId), [leadId])
  const { data, error, loading, reload } = useCaseData<DemandLetterSummary[]>(load)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [editor, setEditor] = useState<{ demandId: string | null } | null>(null)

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
      editable
      loading={loading}
      error={error}
      onRetry={() => void reload()}
    >
      {data && data.length === 0 ? <Empty text="No demand letter yet." /> : null}
      {data?.map((letter) => (
        <View key={letter.id} style={styles.listItem}>
          <TouchableOpacity
            style={styles.listItemBody}
            onPress={() => setEditor({ demandId: letter.id })}
            activeOpacity={0.8}
            accessibilityRole="button"
            accessibilityHint="Opens the letter"
          >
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
            {letter.reviewStatus === 'pending' ? <Text style={styles.pendingTag}>AI draft · needs your review</Text> : null}
          </TouchableOpacity>
          {letter.status === 'FINAL' ? (
            <ActionButton label="Mark sent" onPress={() => confirmSent(letter)} busy={busyId === letter.id} />
          ) : (
            <Ionicons name="chevron-forward" size={18} color={colors.muted} />
          )}
        </View>
      ))}
      {data ? <AddLink label={data.length ? 'Draft another demand' : 'Draft a demand'} onPress={() => setEditor({ demandId: null })} /> : null}
      <DemandLetterEditor
        leadId={leadId}
        demandId={editor?.demandId ?? null}
        visible={editor !== null}
        onClose={() => setEditor(null)}
        onChanged={() => void reload()}
      />
    </CardShell>
  )
}

export function DeliveryJobsCard({ leadId }: { leadId: string }) {
  const load = useCallback(() => getDeliveryJobs(leadId), [leadId])
  const { data, error, loading, reload } = useCaseData<MobileDeliveryJob[]>(load)
  const [busy, setBusy] = useState<string | null>(null)

  return (
    <CardShell
      title="Delivery status"
      badge={data ? String(data.length) : null}
      leadId={leadId}
      webSection="demand"
      loading={loading}
      error={error}
      onRetry={() => void reload()}
    >
      {data && data.length === 0 ? <Empty text="No tracked deliveries or retrieval jobs." /> : null}
      {data?.map((job) => (
        <View key={job.id} style={styles.listItem}>
          <View style={styles.listItemBody}>
            <Text style={styles.listItemTitle}>{titleCase(job.capability)}</Text>
            <Text style={styles.listItemMeta}>
              {titleCase(job.status)} · {titleCase(job.providerId)} · attempt {job.attemptsCount}/{job.maxAttempts}
            </Text>
            {job.lastError ? <Text style={styles.errorText}>{job.lastError}</Text> : null}
          </View>
          {job.status === 'failed' ? (
            <ActionButton
              label="Retry"
              busy={busy === job.id}
              onPress={async () => {
                setBusy(job.id)
                try {
                  await retryDeliveryJob(leadId, job.id)
                  await reload()
                } catch (err) {
                  Alert.alert('Could not retry delivery', getApiErrorMessage(err))
                } finally {
                  setBusy(null)
                }
              }}
            />
          ) : null}
        </View>
      ))}
    </CardShell>
  )
}

// ---- Claim -----------------------------------------------------------------------

/** A tappable list row that opens an editor. */
function EditRow({ title, meta, onPress }: { title: string; meta?: string; onPress: () => void }) {
  return (
    <TouchableOpacity style={styles.listItem} onPress={onPress} activeOpacity={0.8} accessibilityRole="button" accessibilityHint="Opens the editor">
      <View style={styles.listItemBody}>
        <Text style={styles.listItemTitle}>{title}</Text>
        {meta ? <Text style={styles.listItemMeta}>{meta}</Text> : null}
      </View>
      <Ionicons name="create-outline" size={18} color={colors.primary} />
    </TouchableOpacity>
  )
}

function AddLink({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <TouchableOpacity style={styles.addLink} onPress={onPress} activeOpacity={0.8} accessibilityRole="button">
      <Ionicons name="add-circle-outline" size={18} color={colors.primary} />
      <Text style={styles.link}>{label}</Text>
    </TouchableOpacity>
  )
}

type SheetConfig = {
  title: string
  fields: FormField[]
  initial: FormValues
  submitLabel?: string
  validate?: (v: FormValues) => string | null
  onSubmit: (v: FormValues) => Promise<void>
  onDelete?: () => Promise<void>
  deleteLabel?: string
}

/** Holds the one editor sheet a card has open and reloads the card after a save or delete. */
function useSheet(reload: () => Promise<void>) {
  const [sheet, setSheet] = useState<SheetConfig | null>(null)
  const element = sheet ? (
    <FormSheet
      visible
      title={sheet.title}
      fields={sheet.fields}
      initial={sheet.initial}
      submitLabel={sheet.submitLabel}
      validate={sheet.validate}
      deleteLabel={sheet.deleteLabel}
      onSubmit={async (v) => {
        await sheet.onSubmit(v)
        await reload()
      }}
      onDelete={
        sheet.onDelete
          ? async () => {
              await sheet.onDelete!()
              await reload()
            }
          : undefined
      }
      onClose={() => setSheet(null)}
    />
  ) : null
  return { open: setSheet, element }
}

const LIABILITY_FIELDS: FormField[] = [
  { key: 'faultPosture', label: 'Fault posture', kind: 'select', options: FAULT_POSTURES },
  { key: 'defendantFaultPct', label: 'Defendant fault', kind: 'percent', placeholder: '0–100' },
  { key: 'comparativeNegPct', label: 'Comparative negligence (client)', kind: 'percent', placeholder: '0–100' },
  { key: 'citationIssuedTo', label: 'Citation issued to', kind: 'select', options: CITATION_TARGETS },
  { key: 'faultTheory', label: 'Theory of fault', kind: 'multiline', placeholder: 'How the defendant caused the crash or injury' },
  {
    key: 'strengthOverride',
    label: 'Strength override',
    kind: 'number',
    placeholder: 'Leave blank to use the computed score',
    hint: 'Replaces the computed liability strength (0–100).',
  },
  { key: 'notes', label: 'Notes', kind: 'multiline' },
]

/** A defendant linked to an insurance policy takes its insurer from that policy. */
const DEFENDANT_FIELDS = (linked: boolean): FormField[] => [
  { key: 'name', label: 'Name', kind: 'text' },
  { key: 'role', label: 'Role', kind: 'select', options: DEFENDANT_ROLES },
  { key: 'faultPct', label: 'Fault share', kind: 'percent', placeholder: '0–100' },
  { key: 'insurerName', label: 'Insurer', kind: 'text', visible: () => !linked },
  { key: 'address', label: 'Address', kind: 'text' },
  { key: 'phone', label: 'Phone', kind: 'phone' },
  { key: 'email', label: 'Email', kind: 'email' },
  { key: 'counselName', label: 'Defense counsel', kind: 'text' },
  { key: 'counselFirm', label: 'Counsel firm', kind: 'text' },
  { key: 'counselPhone', label: 'Counsel phone', kind: 'phone' },
  { key: 'counselEmail', label: 'Counsel email', kind: 'email' },
]

const isWitness = (v: FormValues) => v.type === 'witness_statement'

const EVIDENCE_FIELDS: FormField[] = [
  { key: 'type', label: 'Type', kind: 'select', options: EVIDENCE_TYPES },
  { key: 'status', label: 'Status', kind: 'select', options: EVIDENCE_STATUSES },
  { key: 'witnessName', label: 'Witness name', kind: 'text', visible: isWitness },
  { key: 'referenceNumber', label: 'Reference number', kind: 'text', placeholder: 'Report #, claim #…' },
  { key: 'date', label: 'Date', kind: 'date' },
  { key: 'description', label: 'Description', kind: 'multiline' },
  { key: 'summary', label: 'Statement summary', kind: 'multiline', visible: isWitness },
  {
    key: 'demandExcerpt',
    label: 'Demand excerpt',
    kind: 'multiline',
    visible: isWitness,
    hint: `Quoted in the demand letter once received (max ${MAX_DEMAND_EXCERPT} characters).`,
  },
]

const WITNESS_REQUEST_FIELDS: FormField[] = [
  { key: 'recipientName', label: 'Witness name', kind: 'text' },
  { key: 'email', label: 'Email', kind: 'email' },
  { key: 'phone', label: 'Mobile (for a text)', kind: 'phone' },
  { key: 'message', label: 'Message (optional)', kind: 'multiline' },
]

export function LiabilityCard({ leadId }: { leadId: string }) {
  const load = useCallback(() => getCaseLiability(leadId), [leadId])
  const { data, error, loading, reload } = useCaseData<CaseLiability>(load)
  const { open, element } = useSheet(reload)
  const l = data?.liability

  const editLiability = () =>
    open({
      title: 'Edit liability',
      fields: LIABILITY_FIELDS,
      initial: liabilityInitial(l ?? null),
      validate: validateLiability,
      onSubmit: (v) => updateCaseLiability(leadId, liabilityPayload(v)),
    })

  const editDefendant = (d?: LiabilityDefendant) =>
    open({
      title: d ? 'Edit defendant' : 'Add defendant',
      fields: DEFENDANT_FIELDS(Boolean(d?.insuranceDetailId)),
      initial: defendantInitial(d),
      submitLabel: d ? 'Save' : 'Add defendant',
      validate: validateDefendant,
      onSubmit: (v) =>
        d
          ? updateLiabilityItem(leadId, 'defendants', d.id, defendantPayload(v, d))
          : createLiabilityItem(leadId, 'defendants', defendantPayload(v)),
      onDelete: d ? () => deleteLiabilityItem(leadId, 'defendants', d.id) : undefined,
      deleteLabel: 'Remove defendant',
    })

  const editEvidence = (e?: LiabilityEvidenceItem) =>
    open({
      title: e ? 'Edit evidence' : 'Add evidence',
      fields: EVIDENCE_FIELDS,
      initial: evidenceInitial(e),
      submitLabel: e ? 'Save' : 'Add evidence',
      validate: validateEvidence,
      onSubmit: (v) =>
        e ? updateLiabilityItem(leadId, 'evidence', e.id, evidencePayload(v)) : createLiabilityItem(leadId, 'evidence', evidencePayload(v)),
      onDelete: e ? () => deleteLiabilityItem(leadId, 'evidence', e.id) : undefined,
      deleteLabel: 'Remove evidence',
    })

  const requestStatement = (e: LiabilityEvidenceItem) =>
    open({
      title: 'Request witness statement',
      fields: WITNESS_REQUEST_FIELDS,
      initial: { recipientName: e.witnessName ?? '', email: '', phone: '', message: '' },
      submitLabel: 'Send upload link',
      validate: (v) => (String(v.email || '').trim() || String(v.phone || '').trim() ? null : 'Add an email or a mobile number.'),
      onSubmit: (v) =>
        requestEvidenceUpload(leadId, e.id, {
          recipientName: String(v.recipientName || '').trim() || undefined,
          email: String(v.email || '').trim() || undefined,
          phone: String(v.phone || '').trim() || undefined,
          message: String(v.message || '').trim() || undefined,
        }),
    })

  return (
    <CardShell
      title="Liability"
      badge={l ? `${l.strength}/100` : null}
      leadId={leadId}
      webSection="liability"
      editable
      loading={loading}
      error={error}
      onRetry={() => void reload()}
    >
      {l ? (
        <>
          <Row label="Fault posture" value={labelFor(FAULT_POSTURES, l.faultPosture)} />
          <Row label="Defendant fault" value={`${l.defendantFaultPct}%`} />
          <Row label="Comparative negligence" value={`${l.comparativeNegPct}%`} />
          <Row label="Police report" value={[titleCase(l.policeReportStatus), l.policeReportNumber].filter(Boolean).join(' · ')} />
          {l.citationIssuedTo ? <Row label="Citation issued to" value={labelFor(CITATION_TARGETS, l.citationIssuedTo)} /> : null}
          <Row label="Witnesses" value={String(l.witnessCount)} />
          <Row label="Photos / video" value={[l.hasPhotos ? 'Photos' : null, l.hasVideo ? 'Video' : null].filter(Boolean).join(', ') || 'None'} />
          {l.faultTheory ? <Text style={styles.paragraph}>{l.faultTheory}</Text> : null}
        </>
      ) : !loading && !error ? (
        <Empty text="No liability record yet." />
      ) : null}
      {data ? (
        <>
          <View style={styles.actionRow}>
            <ActionButton label={l ? 'Edit liability' : 'Start liability'} onPress={editLiability} />
          </View>
          <View style={styles.subBlock}>
            <Text style={styles.subLabel}>Defendants</Text>
            {data.defendants.length === 0 ? <Empty text="No defendants recorded yet." /> : null}
            {data.defendants.map((d) => (
              <EditRow
                key={d.id}
                title={`${d.name} · ${labelFor(DEFENDANT_ROLES, d.role)}`}
                meta={[d.faultPct != null ? `${d.faultPct}% fault` : null, d.linkedCarrierName || d.insurerName, d.counselName].filter(Boolean).join(' · ')}
                onPress={() => editDefendant(d)}
              />
            ))}
            <AddLink label="Add defendant" onPress={() => editDefendant()} />
          </View>
          <View style={styles.subBlock}>
            <Text style={styles.subLabel}>Evidence</Text>
            {data.evidence.length === 0 ? <Empty text="No liability evidence logged yet." /> : null}
            {data.evidence.map((e) => (
              <View key={e.id}>
                <EditRow
                  title={e.type === 'witness_statement' && e.witnessName ? `Witness: ${e.witnessName}` : labelFor(EVIDENCE_TYPES, e.type)}
                  meta={[
                    labelFor(EVIDENCE_STATUSES, e.status),
                    e.date ? shortDate(e.date) : null,
                    e.referenceNumber ? `#${e.referenceNumber}` : null,
                    e.uploadRequest ? `Link sent ${shortDate(e.uploadRequest.sentAt)}` : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                  onPress={() => editEvidence(e)}
                />
                {e.type === 'witness_statement' && e.status !== 'received' ? (
                  <View style={styles.actionRow}>
                    <ActionButton ghost label={e.uploadRequest ? 'Resend upload link' : 'Request statement'} onPress={() => requestStatement(e)} />
                  </View>
                ) : null}
              </View>
            ))}
            <AddLink label="Add evidence" onPress={() => editEvidence()} />
          </View>
        </>
      ) : null}
      {element}
    </CardShell>
  )
}

const DAMAGE_FIELDS: FormField[] = [
  { key: 'category', label: 'Category', kind: 'select', options: DAMAGE_CATEGORIES },
  { key: 'description', label: 'Description', kind: 'text', placeholder: 'e.g. ER visit, rental car' },
  { key: 'provider', label: 'Provider / payee', kind: 'text' },
  { key: 'amount', label: 'Amount (billed)', kind: 'money' },
  { key: 'billingStatus', label: 'Billing status', kind: 'select', options: BILLING_STATUSES, visible: (v) => isMedicalCategory(v.category) },
  { key: 'paidAmount', label: 'Paid', kind: 'money', visible: (v) => isMedicalCategory(v.category) },
  { key: 'adjustedAmount', label: 'Adjusted / written off', kind: 'money', visible: (v) => isMedicalCategory(v.category) },
  { key: 'payer', label: 'Payer', kind: 'select', options: PAYERS, visible: (v) => isMedicalCategory(v.category) },
]

const DAMAGE_REASON: FormField = { key: 'reason', label: 'Reason for change (optional)', kind: 'text', hint: 'Shown in the item’s change history.' }

type DamagesData = { summary: DamagesSummary | null; items: DamageItem[]; itemCount: number }

export function DamagesCard({ leadId }: { leadId: string }) {
  const load = useCallback(() => getCaseDamages(leadId), [leadId])
  const { data, error, loading, reload } = useCaseData<DamagesData>(load)
  const { open, element } = useSheet(reload)
  const [measureBusy, setMeasureBusy] = useState(false)
  const s = data?.summary

  const editItem = (item?: DamageItem) =>
    open({
      title: item ? 'Edit damage' : 'Add damage',
      fields: item ? [...DAMAGE_FIELDS, DAMAGE_REASON] : DAMAGE_FIELDS,
      initial: damageInitial(item),
      submitLabel: item ? 'Save' : 'Add to ledger',
      validate: validateDamage,
      onSubmit: (v) => (item ? updateCaseDamage(leadId, item.id, damagePayload(v, true)) : createCaseDamage(leadId, damagePayload(v, false))),
      onDelete: item ? () => deleteCaseDamage(leadId, item.id) : undefined,
      deleteLabel: 'Remove from ledger',
    })

  async function switchMeasure(measure: DamagesSummary['measure']) {
    if (!s || s.measure === measure) return
    setMeasureBusy(true)
    try {
      await setDamagesMeasure(leadId, measure)
      await reload()
    } catch (err) {
      Alert.alert('Could not change the measure', getApiErrorMessage(err))
    } finally {
      setMeasureBusy(false)
    }
  }

  return (
    <CardShell
      title="Damages"
      badge={s ? money(s.totals.grand) : null}
      leadId={leadId}
      webSection="damages"
      editable
      loading={loading}
      error={error}
      onRetry={() => void reload()}
    >
      {s && data?.itemCount ? (
        <>
          <Text style={styles.subLabel}>Past medical counts</Text>
          <View style={styles.segment}>
            {(
              [
                ['billed', 'Full billed'],
                ['paid_or_owed', 'Paid or owed'],
              ] as const
            ).map(([value, label]) => (
              <TouchableOpacity
                key={value}
                style={[styles.segmentItem, s.measure === value && styles.segmentItemOn]}
                onPress={() => void switchMeasure(value)}
                disabled={measureBusy}
                accessibilityRole="button"
                accessibilityState={{ selected: s.measure === value }}
              >
                <Text style={[styles.segmentText, s.measure === value && styles.segmentTextOn]}>{label}</Text>
              </TouchableOpacity>
            ))}
          </View>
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
        <Empty text="No damages logged yet. Add bills and losses to build the ledger." />
      ) : null}
      {data ? (
        <View style={styles.subBlock}>
          {data.items.length > 0 ? <Text style={styles.subLabel}>Ledger</Text> : null}
          {data.items.map((item) => (
            <EditRow
              key={item.id}
              title={`${labelFor(DAMAGE_CATEGORIES, item.category)}${item.description ? ` · ${item.description}` : ''}`}
              meta={[
                money(item.amount),
                item.provider,
                item.billingStatus ? labelFor(BILLING_STATUSES, item.billingStatus) : null,
                item.paidAmount ? `paid ${money(item.paidAmount)}` : null,
              ]
                .filter(Boolean)
                .join(' · ')}
              onPress={() => editItem(item)}
            />
          ))}
          <AddLink label="Add damage" onPress={() => editItem()} />
        </View>
      ) : null}
      {element}
    </CardShell>
  )
}

const MEDICAL_ENTRY_FIELDS: FormField[] = [
  { key: 'provider', label: 'Provider', kind: 'text', placeholder: 'Clinic or doctor' },
  { key: 'specialty', label: 'Specialty', kind: 'text', placeholder: 'e.g. Orthopedics' },
  { key: 'visitType', label: 'Visit type', kind: 'select', options: VISIT_TYPES },
  { key: 'startDate', label: 'Start date', kind: 'date' },
  { key: 'endDate', label: 'End date', kind: 'date', hint: 'For a course of care such as PT. Leave blank for a single visit.' },
  { key: 'status', label: 'Status', kind: 'select', options: ENTRY_STATUSES },
  { key: 'diagnosis', label: 'Diagnosis', kind: 'multiline' },
  { key: 'billedAmount', label: 'Billed', kind: 'money' },
  { key: 'isFuture', label: 'Recommended future care', kind: 'toggle', hint: 'Not yet received. Kept out of the treatment window and gaps.' },
]

const MEDICAL_STATUS_FIELDS: FormField[] = [
  { key: 'treatmentStatus', label: 'Treatment status', kind: 'select', options: TREATMENT_STATUSES },
  { key: 'mmi', label: 'At MMI', kind: 'toggle', visible: (v) => v.treatmentStatus !== 'mmi' },
  { key: 'mmiDate', label: 'MMI / discharge date', kind: 'date', hint: 'Demand-readiness needs MMI or treatment complete.' },
  { key: 'futureTreatment', label: 'Future treatment plan', kind: 'multiline' },
  { key: 'futureCostEstimate', label: 'Future cost estimate', kind: 'money' },
]

export function MedicalTimelineCard({ leadId }: { leadId: string }) {
  const load = useCallback(() => getCaseMedicalTimeline(leadId), [leadId])
  const { data, error, loading, reload } = useCaseData<MedicalTimeline | null>(load)
  const { open, element } = useSheet(reload)
  const [showAll, setShowAll] = useState(false)
  const past = useMemo(() => (data?.entries || []).filter((e) => !e.isFuture), [data])
  const future = useMemo(() => (data?.entries || []).filter((e) => e.isFuture), [data])
  const shown = showAll ? past : past.slice(0, 8)

  const editEntry = (e?: MedicalTimeline['entries'][number]) =>
    open({
      title: e ? 'Edit visit' : 'Add visit',
      fields: MEDICAL_ENTRY_FIELDS,
      initial: medicalEntryInitial(e),
      submitLabel: e ? 'Save' : 'Add visit',
      validate: validateMedicalEntry,
      onSubmit: (v) => (e ? updateMedicalEntry(leadId, e.id, medicalEntryPayload(v)) : createMedicalEntry(leadId, medicalEntryPayload(v))),
      onDelete: e ? () => deleteMedicalEntry(leadId, e.id) : undefined,
      deleteLabel: 'Remove visit',
    })

  const editStatus = () =>
    open({
      title: 'Treatment status',
      fields: MEDICAL_STATUS_FIELDS,
      initial: medicalStatusInitial(data?.status),
      validate: validateMedicalStatus,
      onSubmit: (v) => updateMedicalStatus(leadId, medicalStatusPayload(v)),
    })

  const entryMeta = (e: MedicalTimeline['entries'][number]) =>
    [
      e.endDate && e.endDate !== e.startDate ? `${shortDate(e.startDate)} – ${shortDate(e.endDate)}` : shortDate(e.startDate),
      labelFor(VISIT_TYPES, e.visitType),
      e.diagnosis,
      e.billedAmount ? money(e.billedAmount) : null,
    ]
      .filter(Boolean)
      .join(' · ')

  return (
    <CardShell
      title="Medical timeline"
      badge={data ? `${data.visitCount} visits` : null}
      leadId={leadId}
      webSection="medical"
      editable
      loading={loading}
      error={error}
      onRetry={() => void reload()}
    >
      {data ? (
        <>
          <Row
            label="Treatment status"
            value={data.status.mmi ? `MMI${data.status.mmiDate ? ` · ${shortDate(data.status.mmiDate)}` : ''}` : labelFor(TREATMENT_STATUSES, data.status.treatmentStatus)}
          />
          {data.entries.length > 0 ? (
            <>
              <Row label="Providers" value={String(data.providerCount)} />
              <Row label="Treatment window" value={`${shortDate(data.firstTreatmentDate)} – ${shortDate(data.lastTreatmentDate)}`} />
              <Row label="Billed" value={money(data.billedTotal)} />
            </>
          ) : null}
          <View style={styles.actionRow}>
            <ActionButton ghost label="Update status" onPress={editStatus} />
            {data.entries.length > 0 ? (
              <ActionButton
                ghost
                label="Request records"
                onPress={() => router.push({ pathname: '/(app)/letter', params: { leadId, kind: 'provider' } })}
              />
            ) : null}
          </View>
          {data.gaps.length > 0 ? (
            <View style={[styles.notice, styles.noticeWarning]}>
              <Text style={styles.noticeText}>
                {data.gaps.length} treatment gap{data.gaps.length === 1 ? '' : 's'} over 45 days (longest{' '}
                {Math.max(...data.gaps.map((g) => g.gapDays))} days). Adjusters use gaps to argue the injury resolved.
              </Text>
            </View>
          ) : null}
          {data.entries.length === 0 ? <Empty text="No treatment entries yet. Add visits, or they fill in as medical records are reviewed." /> : null}
          <View style={styles.subBlock}>
            {shown.map((e) => (
              <EditRow key={e.id} title={e.provider} meta={entryMeta(e)} onPress={() => editEntry(e)} />
            ))}
            {past.length > 8 ? (
              <TouchableOpacity onPress={() => setShowAll((x) => !x)} accessibilityRole="button">
                <Text style={styles.link}>{showAll ? 'Show fewer' : `Show all ${past.length} visits`}</Text>
              </TouchableOpacity>
            ) : null}
            <AddLink label="Add visit" onPress={() => editEntry()} />
          </View>
          {future.length > 0 ? (
            <View style={styles.subBlock}>
              <Text style={styles.subLabel}>Recommended future care</Text>
              {future.map((e) => (
                <EditRow key={e.id} title={e.provider} meta={entryMeta(e)} onPress={() => editEntry(e)} />
              ))}
            </View>
          ) : null}
          {data.status.futureTreatment ? <Text style={styles.paragraph}>Future care: {data.status.futureTreatment}</Text> : null}
        </>
      ) : null}
      {element}
    </CardShell>
  )
}

const INSURANCE_FIELDS: FormField[] = [
  { key: 'carrierName', label: 'Carrier', kind: 'text', placeholder: 'e.g. State Farm' },
  { key: 'insuredParty', label: 'Whose policy', kind: 'select', options: INSURED_PARTIES },
  { key: 'coverageType', label: 'Coverage', kind: 'select', options: COVERAGE_TYPES },
  { key: 'policyNumber', label: 'Policy number', kind: 'text' },
  { key: 'policyLimit', label: 'Per-person limit', kind: 'money' },
  { key: 'coverageConfirmed', label: 'Limit confirmed (dec page or adjuster)', kind: 'toggle' },
  { key: 'claimNumber', label: 'Claim number', kind: 'text' },
  { key: 'claimStatus', label: 'Claim status', kind: 'select', options: CLAIM_STATUSES },
  { key: 'adjusterName', label: 'Adjuster', kind: 'text' },
  { key: 'adjusterEmail', label: 'Adjuster email', kind: 'email' },
  { key: 'adjusterPhone', label: 'Adjuster phone', kind: 'phone' },
  { key: 'notes', label: 'Notes', kind: 'multiline' },
]

export function InsurancePoliciesCard({ leadId }: { leadId: string }) {
  const load = useCallback(() => getCaseInsurancePolicies(leadId), [leadId])
  const { data, error, loading, reload } = useCaseData<InsurancePolicy[]>(load)
  const { open, element } = useSheet(reload)
  const [decBusy, setDecBusy] = useState<string | null>(null)

  const editPolicy = (p?: InsurancePolicy) =>
    open({
      title: p ? 'Edit policy' : 'Add policy',
      fields: INSURANCE_FIELDS,
      initial: insuranceInitial(p),
      submitLabel: p ? 'Save' : 'Add policy',
      validate: validateInsurance,
      onSubmit: (v) => (p ? updateInsurancePolicy(leadId, p.id, insurancePayload(v)) : createInsurancePolicy(leadId, insurancePayload(v))),
      onDelete: p ? () => deleteInsurancePolicy(leadId, p.id) : undefined,
      deleteLabel: 'Remove policy',
    })

  async function askForDecPage(p: InsurancePolicy) {
    setDecBusy(p.id)
    try {
      await requestDecPage(leadId, p.id)
      Alert.alert('Request sent', `We emailed ${p.adjusterName || 'the adjuster'} for the declarations page.`)
      await reload()
    } catch (err) {
      Alert.alert('Could not send the request', getApiErrorMessage(err))
    } finally {
      setDecBusy(null)
    }
  }

  return (
    <CardShell
      title="Insurance policies"
      badge={data ? String(data.length) : null}
      leadId={leadId}
      webSection="insurance"
      editable
      loading={loading}
      error={error}
      onRetry={() => void reload()}
    >
      {data && data.length === 0 ? <Empty text="No policies recorded yet." /> : null}
      {data?.map((p) => (
        <View key={p.id} style={styles.subBlock}>
          <EditRow
            title={p.carrierName}
            meta={
              [p.coverageType ? labelFor(COVERAGE_TYPES, p.coverageType) : null, p.insuredParty ? labelFor(INSURED_PARTIES, p.insuredParty) : null]
                .filter(Boolean)
                .join(' · ') || 'Policy'
            }
            onPress={() => editPolicy(p)}
          />
          <Row label="Limit" value={p.policyLimit ? `${money(p.policyLimit)}${p.coverageConfirmed ? ' · confirmed' : ''}` : 'Unknown'} />
          <Row label="Claim" value={[p.claimNumber, labelFor(CLAIM_STATUSES, p.claimStatus)].filter(Boolean).join(' · ')} />
          {p.liabilityDecision ? <Row label="Liability decision" value={titleCase(p.liabilityDecision)} /> : null}
          {p.adjusterName ? <Row label="Adjuster" value={p.adjusterName} /> : null}
          <View style={styles.actionRow}>
            {p.adjusterPhone ? <ActionButton ghost label="Call adjuster" onPress={() => void Linking.openURL(`tel:${p.adjusterPhone}`)} /> : null}
            {p.adjusterEmail ? <ActionButton ghost label="Email adjuster" onPress={() => void Linking.openURL(`mailto:${p.adjusterEmail}`)} /> : null}
            {p.adjusterEmail && !p.coverageConfirmed ? (
              <ActionButton ghost label="Request dec page" busy={decBusy === p.id} onPress={() => void askForDecPage(p)} />
            ) : null}
            <ActionButton
              ghost
              label="Letter of rep"
              onPress={() => router.push({ pathname: '/(app)/letter', params: { leadId, kind: 'carrier', insuranceId: p.id } })}
            />
          </View>
        </View>
      ))}
      {data ? <AddLink label="Add policy" onPress={() => editPolicy()} /> : null}
      {element}
    </CardShell>
  )
}

// ---- Documents: e-sign ------------------------------------------------------------

const OPEN_ENVELOPE = new Set(['draft', 'sent', 'viewed'])

function esignDocTypeLabel(documentType?: string | null) {
  if (documentType === 'hipaa_authorization') return 'HIPAA'
  if (documentType === 'police_report_authorization') return 'Police auth'
  if (documentType === 'retainer' || documentType === 'fee_agreement') return 'Retainer'
  return null
}

const FIX_EMAIL_FIELDS: FormField[] = [
  { key: 'signerEmail', label: 'Client email', kind: 'email', placeholder: 'corrected@example.com' },
]

export function ESignCard({ leadId, userEmail }: { leadId: string; userEmail?: string | null }) {
  const load = useCallback(() => getCaseEnvelopes(leadId), [leadId])
  const { data, error, loading, reload } = useCaseData<DocumentEnvelope[]>(load)
  const [busy, setBusy] = useState<string | null>(null)
  const [fixEmailEnv, setFixEmailEnv] = useState<DocumentEnvelope | null>(null)
  const [auditFor, setAuditFor] = useState<string | null>(null)
  const [auditEvents, setAuditEvents] = useState<DocumentEnvelopeSignEvent[]>([])
  const [auditLoading, setAuditLoading] = useState(false)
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

  async function toggleAudit(env: DocumentEnvelope) {
    if (auditFor === env.id) {
      setAuditFor(null)
      setAuditEvents([])
      return
    }
    setAuditFor(env.id)
    setAuditLoading(true)
    try {
      const result = await listEnvelopeSignEvents(leadId, env.id)
      setAuditEvents(result.events)
    } catch (err) {
      Alert.alert('Could not load audit', getApiErrorMessage(err))
      setAuditEvents([])
    } finally {
      setAuditLoading(false)
    }
  }

  return (
    <>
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
          const canVoid = open || env.status === 'failed' || env.status === 'sealing'
          const canFixEmail = open && !env.clientSignedAt
          const awaitingMe =
            open && Boolean(env.clientSignedAt) && Boolean(me) && (env.countersignerEmail || '').toLowerCase() === me
          const typeLabel = esignDocTypeLabel(env.documentType)
          return (
            <View key={env.id} style={styles.listItemColumn}>
              <Text style={styles.listItemTitle}>{env.title}</Text>
              <Text style={styles.listItemMeta}>
                {[
                  typeLabel,
                  awaitingMe
                    ? 'Waiting on your countersignature'
                    : env.status === 'sealing'
                      ? 'Sealing signed PDF'
                      : env.status === 'failed'
                      ? 'Seal failed'
                      : titleCase(env.status),
                  env.signerName,
                  env.signerEmail,
                  env.signedAt ? `Signed ${shortDate(env.signedAt)}` : env.sentAt ? `Sent ${shortDate(env.sentAt)}` : null,
                  open && env.expiresAt ? `Expires ${shortDate(env.expiresAt)}` : null,
                  env.templateVersion ? `Template v${env.templateVersion}` : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
              {env.status === 'declined' && env.declineReason ? (
                <Text style={styles.listItemMeta}>Reason: {env.declineReason}</Text>
              ) : null}
              <View style={styles.actionRow}>
                {awaitingMe && env.countersignUrl ? (
                  <ActionButton
                    label="Countersign"
                    onPress={() => openSignUrl(env.countersignUrl, { title: env.title })}
                  />
                ) : null}
                {awaitingMe && !env.countersignUrl ? (
                  <ActionButton
                    label="Resend my signing email"
                    busy={busy === `cs:${env.id}`}
                    onPress={() => void run(`cs:${env.id}`, () => resendCountersignEmail(env.id), 'Signing email sent')}
                  />
                ) : null}
                {open && !env.clientSignedAt && env.signingUrl ? (
                  <ActionButton
                    ghost
                    label="Open link"
                    onPress={() => openSignUrl(env.signingUrl, { title: env.title })}
                  />
                ) : null}
                {open && !env.clientSignedAt && env.signingUrl ? (
                  <ActionButton
                    ghost
                    label="Share link"
                    onPress={() =>
                      void Share.share({
                        message: env.signingUrl as string,
                        title: env.title || 'Signing link',
                      }).catch(() => undefined)
                    }
                  />
                ) : null}
                {awaitingMe && env.countersignUrl ? (
                  <ActionButton
                    ghost
                    label="Share countersign"
                    onPress={() =>
                      void Share.share({
                        message: env.countersignUrl as string,
                        title: env.title || 'Countersign link',
                      }).catch(() => undefined)
                    }
                  />
                ) : null}
                {canFixEmail ? (
                  <ActionButton ghost label="Fix email" onPress={() => setFixEmailEnv(env)} />
                ) : null}
                {open && !env.clientSignedAt ? (
                  <ActionButton
                    ghost
                    label="Remind signer"
                    busy={busy === `rm:${env.id}`}
                    onPress={() => void run(`rm:${env.id}`, () => remindEnvelope(leadId, env.id), 'Reminder sent')}
                  />
                ) : null}
                {open && !env.clientSignedAt ? (
                  <ActionButton
                    ghost
                    label="Text link"
                    busy={busy === `tx:${env.id}`}
                    onPress={() =>
                      void run(
                        `tx:${env.id}`,
                        async () => {
                          await textEnvelope(leadId, env.id, { reminder: Boolean(env.sentAt) })
                        },
                        'Signing link texted'
                      )
                    }
                  />
                ) : null}
                {env.status === 'failed' && env.provider === 'clearcaseiq_sign' ? (
                  <ActionButton
                    label="Retry seal"
                    busy={busy === `rz:${env.id}`}
                    onPress={() =>
                      void run(
                        `rz:${env.id}`,
                        async () => {
                          const result = await retryEnvelopeFinalization(leadId, env.id)
                          if (result.result !== 'succeeded') {
                            throw Object.assign(new Error('Finalization still failing — try again or void and re-send.'), {
                              response: { data: { error: 'Finalization still failing — try again or void and re-send.' } },
                            })
                          }
                        },
                        'Seal completed'
                      )
                    }
                  />
                ) : null}
                {env.status === 'signed' &&
                env.provider === 'clearcaseiq_sign' &&
                env.retainerAgreement &&
                !env.retainerAgreement.engagementConfirmedAt &&
                (env.documentType === 'retainer' || env.documentType === 'fee_agreement') ? (
                  <ActionButton
                    label="Confirm engagement"
                    busy={busy === `ce:${env.id}`}
                    onPress={() =>
                      void run(
                        `ce:${env.id}`,
                        async () => {
                          const result = await confirmEnvelopeEngagement(leadId, env.id)
                          if (!result.ok) throw new Error('Confirm engagement failed')
                        },
                        'Engagement confirmed'
                      )
                    }
                  />
                ) : null}
                {env.status === 'signed' && env.retainerAgreement?.engagementConfirmedAt ? (
                  <Text style={styles.listItemMeta}>Engagement confirmed</Text>
                ) : null}
                {env.status === 'signed' ? (
                  <ActionButton
                    ghost
                    label="PDF"
                    busy={busy === `pdf:${env.id}`}
                    onPress={() =>
                      void run(`pdf:${env.id}`, () => shareEnvelopePdf(env.id, 'signed', env.title), 'Ready to share')
                    }
                  />
                ) : null}
                {env.status === 'signed' && env.provider === 'clearcaseiq_sign' ? (
                  <ActionButton
                    ghost
                    label="CoC"
                    busy={busy === `coc:${env.id}`}
                    onPress={() =>
                      void run(
                        `coc:${env.id}`,
                        () => shareEnvelopePdf(env.id, 'certificate', env.title),
                        'Ready to share'
                      )
                    }
                  />
                ) : null}
                {env.status === 'declined' || env.status === 'expired' ? (
                  <ActionButton
                    label="Send again"
                    onPress={() =>
                      router.push({
                        pathname: '/(app)/send-signature',
                        params: { leadId, doc: env.documentType || 'retainer' },
                      })
                    }
                  />
                ) : null}
                {env.provider === 'clearcaseiq_sign' ? (
                  <ActionButton
                    ghost
                    label={auditFor === env.id ? 'Hide audit' : 'Audit'}
                    busy={auditLoading && auditFor === env.id}
                    onPress={() => void toggleAudit(env)}
                  />
                ) : null}
                {canVoid ? (
                  <ActionButton
                    ghost
                    label="Void"
                    busy={busy === `vd:${env.id}`}
                    onPress={() =>
                      Alert.alert('Void this request?', `${env.title} can no longer be signed.`, [
                        { text: 'Keep', style: 'cancel' },
                        {
                          text: 'Void',
                          style: 'destructive',
                          onPress: () => void run(`vd:${env.id}`, () => voidEnvelope(leadId, env.id), 'Request voided'),
                        },
                      ])
                    }
                  />
                ) : null}
              </View>
              {auditFor === env.id ? (
                <View style={{ marginTop: 8, paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: '#e2e8f0' }}>
                  {auditLoading ? (
                    <Text style={styles.listItemMeta}>Loading audit events…</Text>
                  ) : auditEvents.length === 0 ? (
                    <Text style={styles.listItemMeta}>No audit events recorded yet.</Text>
                  ) : (
                    auditEvents.map((ev) => (
                      <Text key={ev.id} style={styles.listItemMeta}>
                        {new Date(ev.createdAt).toLocaleString()} · {ev.eventType}
                      </Text>
                    ))
                  )}
                </View>
              ) : null}
            </View>
          )
        })}
        {data ? (
          <AddLink
            label="Send for signature"
            onPress={() => router.push({ pathname: '/(app)/send-signature', params: { leadId } })}
          />
        ) : null}
      </CardShell>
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
          await correctSignerEmail(leadId, fixEmailEnv.id, String(values.signerEmail).trim())
          setFixEmailEnv(null)
          Alert.alert('Re-sent', 'Signing request sent to the updated email.')
          await reload()
        }}
        onClose={() => setFixEmailEnv(null)}
      />
    </>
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
                <Fragment key={step.id}>
                  <TouchableOpacity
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
                  {step.reviewSuggestions?.map((suggestion) => (
                    <View key={suggestion.id} style={styles.stepRow}>
                      <View style={styles.listItemBody}>
                        <Text style={styles.stepTitle}>Optional review: {suggestion.title}</Text>
                        <Text style={styles.listItemMeta}>{suggestion.description}</Text>
                      </View>
                    </View>
                  ))}
                </Fragment>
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
  addLink: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44 },
  pendingTag: { marginTop: 2, fontSize: 12, fontWeight: '800', color: '#a16207' },
  segment: { flexDirection: 'row', borderRadius: radii.md, borderWidth: 1, borderColor: colors.border, overflow: 'hidden', marginBottom: space.sm },
  segmentItem: { flex: 1, minHeight: 40, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.card },
  segmentItemOn: { backgroundColor: colors.primary },
  segmentText: { fontSize: 13, fontWeight: '700', color: colors.text },
  segmentTextOn: { color: '#fff' },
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
