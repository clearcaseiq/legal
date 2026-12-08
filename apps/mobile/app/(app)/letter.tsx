import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Alert, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { router, useLocalSearchParams } from 'expo-router'
import * as Haptics from 'expo-haptics'
import {
  attestRepresentation,
  checkRecordsRequest,
  getApiErrorMessage,
  getCarrierLetterPreview,
  getCaseInsurancePolicies,
  getLeadLetters,
  getLeadProviders,
  getLetterTemplates,
  getRecordsRequestPreview,
  sendCarrierLetter,
  sendRecordsRequest,
  type CaseLetter,
  type CaseProviderRow,
  type InsurancePolicy,
  type LetterCheck,
  type LetterTemplateOption,
  type RecordsRequestPreview,
  type RecordsRequestScope,
  type RecordsRequestType,
  type RepresentationStatus,
} from '../../src/lib/api'
import {
  EMAIL_RE,
  UPLOAD_LINK_TOKEN,
  carrierLetterBlocked,
  checkCounts,
  countBlanks,
  firstPolicyNeedingLetter,
  firstProviderNeedingLetter,
  recordsRequestBlocked,
} from '../../src/lib/letters'
import { InlineErrorBanner } from '../../src/components/InlineErrorBanner'
import { ScreenState } from '../../src/components/ScreenState'
import { colors, radii, shadows, space } from '../../src/theme/tokens'

type Kind = 'carrier' | 'provider'

const REQUEST_TYPES: { id: RecordsRequestType; label: string }[] = [
  { id: 'records_and_billing', label: 'Records and itemized billing' },
  { id: 'records', label: 'Medical records only' },
  { id: 'billing', label: 'Billing only' },
]

const HIPAA_TEXT: Record<string, string> = {
  missing: 'The client has not signed a HIPAA authorization.',
  expired: 'The signed authorization has expired.',
  other_provider: 'The signed authorization names a different provider.',
}

const CHECK_ICON = { ok: 'checkmark-circle', warn: 'alert-circle', block: 'close-circle' } as const

function shortDay(iso?: string | null) {
  if (!iso) return ''
  const d = new Date(iso)
  return Number.isFinite(d.getTime()) ? d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : ''
}

function Checklist({ checks }: { checks: LetterCheck[] }) {
  if (!checks.length) return null
  const tone = { ok: colors.success, warn: colors.warning, block: colors.danger }
  return (
    <View style={styles.checks}>
      {checks.map((c) => (
        <View key={c.key} style={styles.checkRow}>
          <Ionicons name={CHECK_ICON[c.status]} size={18} color={tone[c.status]} />
          <View style={{ flex: 1 }}>
            <Text style={styles.checkLabel}>{c.label}</Text>
            {c.detail ? <Text style={styles.checkDetail}>{c.detail}</Text> : null}
          </View>
        </View>
      ))}
    </View>
  )
}

function RepresentationBox({
  leadId,
  status,
  canAttest,
  onChange,
}: {
  leadId: string
  status: RepresentationStatus
  canAttest: boolean
  onChange: (next: RepresentationStatus) => void
}) {
  const [open, setOpen] = useState(false)
  const [date, setDate] = useState('')
  const [busy, setBusy] = useState(false)

  if (status.verified) {
    return (
      <View style={[styles.notice, styles.noticeOk]}>
        <Ionicons name="shield-checkmark-outline" size={18} color={colors.success} />
        <Text style={styles.noticeText}>
          Representation verified.{' '}
          {status.basis === 'signed_retainer'
            ? `Retainer signed in ClearCaseIQ${status.signedAt ? ` on ${shortDay(status.signedAt)}` : ''}.`
            : `Engagement attested by ${status.attestation?.attorneyName} (engaged ${shortDay(status.attestation?.engagementDate)}).`}
        </Text>
      </View>
    )
  }

  async function attest() {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date.trim())) return Alert.alert('Enter the engagement date as YYYY-MM-DD.')
    setBusy(true)
    try {
      onChange(await attestRepresentation(leadId, { engagementDate: date.trim() }))
      setOpen(false)
    } catch (err) {
      Alert.alert('Could not record the attestation', getApiErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <View style={[styles.notice, styles.noticeWarn, { flexDirection: 'column', alignItems: 'stretch' }]}>
      <View style={{ flexDirection: 'row', gap: space.sm }}>
        <Ionicons name="shield-outline" size={18} color={colors.warning} />
        <Text style={styles.noticeText}>
          Representation not verified. No retainer signed in ClearCaseIQ and no attorney attestation, so letters of representation cannot be sent.
        </Text>
      </View>
      {canAttest && !open ? (
        <TouchableOpacity style={styles.inlineButton} onPress={() => setOpen(true)}>
          <Text style={styles.inlineButtonText}>Attest engagement</Text>
        </TouchableOpacity>
      ) : null}
      {open ? (
        <View>
          <Text style={[styles.label, styles.fieldGap]}>Engagement date</Text>
          <TextInput style={styles.input} value={date} onChangeText={setDate} placeholder="YYYY-MM-DD" placeholderTextColor={colors.muted} />
          <Text style={styles.helper}>I confirm the firm was engaged by the client on this date.</Text>
          <TouchableOpacity style={styles.inlineButton} onPress={() => void attest()} disabled={busy}>
            {busy ? <ActivityIndicator color={colors.primary} /> : <Text style={styles.inlineButtonText}>Confirm attestation</Text>}
          </TouchableOpacity>
        </View>
      ) : null}
    </View>
  )
}

export default function LetterScreen() {
  const params = useLocalSearchParams<{ leadId?: string; kind?: string; insuranceId?: string; provider?: string }>()
  const leadId = params.leadId || ''
  const kind: Kind = params.kind === 'provider' ? 'provider' : 'carrier'

  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [policies, setPolicies] = useState<InsurancePolicy[]>([])
  const [letters, setLetters] = useState<CaseLetter[]>([])
  const [providers, setProviders] = useState<CaseProviderRow[]>([])
  const [canAttest, setCanAttest] = useState(false)
  const [templates, setTemplates] = useState<LetterTemplateOption[]>([])
  const [templateId, setTemplateId] = useState<string | null>(null)
  const [targetId, setTargetId] = useState<string | null>(null)

  const [building, setBuilding] = useState(false)
  const [body, setBody] = useState('')
  const [loadedBody, setLoadedBody] = useState('')
  const [checks, setChecks] = useState<LetterCheck[]>([])
  const [isTest, setIsTest] = useState(false)
  const [email, setEmail] = useState('')
  const [ack, setAck] = useState(false)
  const [records, setRecords] = useState<RecordsRequestPreview | null>(null)
  const [scope, setScope] = useState<RecordsRequestScope | null>(null)
  const [builtScope, setBuiltScope] = useState('')
  const [representation, setRepresentation] = useState<RepresentationStatus | null>(null)
  const [sending, setSending] = useState(false)
  const [sent, setSent] = useState<string | null>(null)
  const checksSeq = useRef(0)

  const load = useCallback(async () => {
    if (!leadId) return
    setError(null)
    try {
      if (kind === 'carrier') {
        const [pols, lets, tpls] = await Promise.all([
          getCaseInsurancePolicies(leadId),
          getLeadLetters(leadId).catch(() => [] as CaseLetter[]),
          getLetterTemplates(leadId, 'carrier_lor').catch(() => [] as LetterTemplateOption[]),
        ])
        setPolicies(pols)
        setLetters(lets)
        setTemplates(tpls)
        setTemplateId(tpls.find((t) => t.isDefault)?.id ?? null)
        setTargetId((cur) => cur || params.insuranceId || firstPolicyNeedingLetter(pols, lets)?.id || null)
      } else {
        const [prov, tpls] = await Promise.all([
          getLeadProviders(leadId),
          getLetterTemplates(leadId, 'provider_lor').catch(() => [] as LetterTemplateOption[]),
        ])
        setProviders(prov.providers)
        setCanAttest(prov.canSignLop)
        setTemplates(tpls)
        setTemplateId(tpls.find((t) => t.isDefault)?.id ?? null)
        setTargetId((cur) => cur || params.provider || firstProviderNeedingLetter(prov.providers)?.name || null)
      }
    } catch (err) {
      setError(getApiErrorMessage(err))
    } finally {
      setLoading(false)
    }
  }, [leadId, kind, params.insuranceId, params.provider])

  useEffect(() => {
    void load()
  }, [load])

  const policy = kind === 'carrier' ? policies.find((p) => p.id === targetId) || null : null
  const provider = kind === 'provider' ? providers.find((p) => p.name === targetId) || null : null
  const recipientLabel = policy
    ? policy.adjusterName
      ? `${policy.adjusterName}, ${policy.carrierName}`
      : policy.carrierName
    : provider?.name || ''

  const build = useCallback(
    async (nextScope: RecordsRequestScope | null) => {
      if (!targetId) return
      setBuilding(true)
      setError(null)
      setSent(null)
      setAck(false)
      try {
        if (kind === 'carrier') {
          const p = await getCarrierLetterPreview(leadId, targetId, templateId)
          setBody(p.body)
          setLoadedBody(p.body)
          setChecks(p.checks || [])
          setIsTest(Boolean(p.isTest))
          setRepresentation(p.representation ?? null)
          const pol = policies.find((x) => x.id === targetId)
          setEmail(pol?.adjusterEmail || p.recipientEmail || '')
        } else {
          const p = await getRecordsRequestPreview(leadId, { name: targetId, templateId, ...(nextScope || {}) })
          setRecords(p)
          setScope(p.scope)
          setBuiltScope(JSON.stringify(p.scope))
          setBody(p.body)
          setLoadedBody(p.body)
          setChecks(p.checks)
          setIsTest(p.isTest)
          setRepresentation(p.representation)
          setEmail(p.recipientEmail || '')
        }
      } catch (err) {
        setError(getApiErrorMessage(err))
      } finally {
        setBuilding(false)
      }
    },
    [kind, leadId, targetId, templateId, policies]
  )

  useEffect(() => {
    if (targetId && !loading) void build(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetId, templateId, loading])

  // The server re-checks a records request as the letter and address change.
  useEffect(() => {
    if (kind !== 'provider' || !scope || !targetId || !body) return
    const seq = ++checksSeq.current
    const t = setTimeout(() => {
      checkRecordsRequest(leadId, { name: targetId, ...scope, body, delivery: 'email', recipientEmail: email.trim() })
        .then((next) => {
          if (seq === checksSeq.current) setChecks(next)
        })
        .catch(() => {})
    }, 600)
    return () => clearTimeout(t)
  }, [kind, leadId, targetId, scope, body, email])

  const blanks = countBlanks(body)
  const emailValid = EMAIL_RE.test(email.trim())
  const warnings = checks.filter((c) => c.status === 'warn').length
  const blocked =
    kind === 'carrier'
      ? carrierLetterBlocked({ isTest, checks, body, acknowledged: ack })
      : recordsRequestBlocked({ isTest, checks, acknowledged: ack })
  const scopeStale = kind === 'provider' && scope !== null && JSON.stringify(scope) !== builtScope
  const recordOptions = useMemo(() => Object.entries(records?.recordTypeOptions || {}), [records])
  const missingUploadLink = kind === 'provider' && body.trim() !== '' && !body.includes(UPLOAD_LINK_TOKEN)

  function pickTarget(id: string) {
    if (id === targetId) return
    const change = () => setTargetId(id)
    if (body !== loadedBody) {
      Alert.alert('Discard your edits?', 'Switching recipients rebuilds the letter.', [
        { text: 'Keep editing', style: 'cancel' },
        { text: 'Switch', style: 'destructive', onPress: change },
      ])
    } else change()
  }

  async function send() {
    if (!targetId) return
    setSending(true)
    setError(null)
    try {
      const payload = {
        body,
        delivery: 'email' as const,
        recipientEmail: email.trim(),
        ...(warnings ? { acknowledgeWarnings: ack } : {}),
      }
      const result =
        kind === 'carrier'
          ? await sendCarrierLetter(leadId, targetId, payload)
          : await sendRecordsRequest(leadId, { ...payload, name: targetId, ...(scope || {}) })
      const closed = result.tasksCompleted ? ' The task is marked done.' : ''
      setSent(`${kind === 'carrier' ? 'Letter of representation' : 'Records request'} emailed to ${email.trim()}.${closed}`)
      try {
        await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      } catch {}
      await load()
    } catch (err: any) {
      const data = err?.response?.data
      if (Array.isArray(data?.checks)) setChecks(data.checks)
      setError(data?.error || getApiErrorMessage(err))
    } finally {
      setSending(false)
    }
  }

  if (!leadId) {
    return <ScreenState icon="mail-outline" title="No case selected" message="Open a case to send a letter." actionLabel="Back" onAction={() => router.back()} />
  }
  if (loading) return <ScreenState title="Preparing the letter" message="Loading the case details." loading />

  const targets =
    kind === 'carrier'
      ? policies.map((p) => ({
          id: p.id,
          label: p.carrierName,
          meta: [p.insuredParty === 'client' ? 'Client policy' : 'Adverse carrier', p.adjusterName].filter(Boolean).join(' · '),
          done: letters.some((l) => l.kind === 'carrier_lor' && l.insuranceDetailId === p.id),
        }))
      : providers.map((p) => ({ id: p.name, label: p.name, meta: p.specialty || 'Provider', done: p.letters.length > 0 }))

  if (!targets.length) {
    return (
      <ScreenState
        icon={kind === 'carrier' ? 'shield-outline' : 'medkit-outline'}
        title={kind === 'carrier' ? 'No carrier on this case yet' : 'No providers on this case yet'}
        message={
          kind === 'carrier'
            ? 'Add the carrier first, then send the letter of representation from its policy.'
            : 'Add the treating providers in the medical timeline, then request their records.'
        }
        actionLabel="Open Claim tab"
        onAction={() => router.replace({ pathname: '/(app)/lead/[id]', params: { id: leadId, tab: 'claim' } })}
      />
    )
  }

  return (
    <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={styles.title}>{kind === 'carrier' ? 'Letter of representation' : 'Medical records request'}</Text>
        <Text style={styles.subtitle}>
          {recipientLabel ? `To ${recipientLabel}. ` : ''}Prefilled from the case. Review and edit before sending.
        </Text>

        {error ? <InlineErrorBanner message={error} actionLabel="Dismiss" onAction={() => setError(null)} /> : null}
        {sent ? (
          <View style={[styles.notice, styles.noticeOk]}>
            <Ionicons name="checkmark-circle-outline" size={20} color={colors.success} />
            <Text style={styles.noticeText}>{sent}</Text>
          </View>
        ) : null}

        <View style={styles.card}>
          <Text style={styles.label}>{kind === 'carrier' ? 'Carrier' : 'Provider'}</Text>
          <View style={styles.choiceList}>
            {targets.map((t) => {
              const on = t.id === targetId
              return (
                <TouchableOpacity key={t.id} style={[styles.choice, on && styles.choiceOn]} onPress={() => pickTarget(t.id)} accessibilityRole="radio" accessibilityState={{ selected: on }}>
                  <Ionicons name={on ? 'radio-button-on' : 'radio-button-off'} size={18} color={on ? colors.primary : colors.textSecondary} />
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.choiceText, on && styles.choiceTextOn]}>{t.label}</Text>
                    <Text style={styles.choiceMeta}>{t.meta}</Text>
                  </View>
                  {t.done ? <Text style={styles.sentChip}>Sent</Text> : null}
                </TouchableOpacity>
              )
            })}
          </View>

          {templates.length ? (
            <>
              <Text style={[styles.label, styles.fieldGap]}>Start from</Text>
              <View style={styles.choiceList}>
                {[{ id: '', name: kind === 'carrier' ? 'ClearCaseIQ standard letter' : 'ClearCaseIQ standard request', isDefault: false }, ...templates].map((t) => {
                  const on = (templateId ?? '') === t.id
                  return (
                    <TouchableOpacity key={t.id || 'standard'} style={[styles.choice, on && styles.choiceOn]} onPress={() => setTemplateId(t.id || null)}>
                      <Ionicons name={on ? 'radio-button-on' : 'radio-button-off'} size={18} color={on ? colors.primary : colors.textSecondary} />
                      <Text style={[styles.choiceText, on && styles.choiceTextOn]}>
                        {t.name}
                        {t.isDefault ? ' (firm default)' : ''}
                      </Text>
                    </TouchableOpacity>
                  )
                })}
              </View>
            </>
          ) : null}
        </View>

        {kind === 'provider' && scope && records ? (
          <View style={styles.card}>
            <Text style={styles.label}>Request type</Text>
            <View style={styles.choiceList}>
              {REQUEST_TYPES.map((t) => {
                const on = scope.requestType === t.id
                return (
                  <TouchableOpacity key={t.id} style={[styles.choice, on && styles.choiceOn]} onPress={() => setScope({ ...scope, requestType: t.id })}>
                    <Ionicons name={on ? 'radio-button-on' : 'radio-button-off'} size={18} color={on ? colors.primary : colors.textSecondary} />
                    <Text style={[styles.choiceText, on && styles.choiceTextOn]}>{t.label}</Text>
                  </TouchableOpacity>
                )
              })}
            </View>
            {scope.requestType !== 'billing' && recordOptions.length ? (
              <>
                <Text style={[styles.label, styles.fieldGap]}>Records to request</Text>
                <View style={styles.chipWrap}>
                  {recordOptions.map(([key, label]) => {
                    const on = scope.recordTypes.includes(key)
                    return (
                      <TouchableOpacity
                        key={key}
                        style={[styles.chip, on && styles.chipOn]}
                        onPress={() =>
                          setScope({ ...scope, recordTypes: on ? scope.recordTypes.filter((k) => k !== key) : [...scope.recordTypes, key] })
                        }
                      >
                        <Text style={[styles.chipText, on && styles.chipTextOn]}>{label}</Text>
                      </TouchableOpacity>
                    )
                  })}
                </View>
              </>
            ) : null}
            <Text style={[styles.label, styles.fieldGap]}>Dates of service</Text>
            <View style={{ flexDirection: 'row', gap: space.sm }}>
              <TextInput
                style={[styles.input, { flex: 1 }]}
                value={scope.from || ''}
                onChangeText={(v) => setScope({ ...scope, from: v || null })}
                placeholder="From YYYY-MM-DD"
                placeholderTextColor={colors.muted}
              />
              <TextInput
                style={[styles.input, { flex: 1 }]}
                value={scope.to || ''}
                onChangeText={(v) => setScope({ ...scope, to: v || null })}
                placeholder="Through (present)"
                placeholderTextColor={colors.muted}
              />
            </View>
            {scopeStale ? (
              <TouchableOpacity style={styles.inlineButton} onPress={() => void build(scope)} disabled={building}>
                <Text style={styles.inlineButtonText}>Rebuild letter with these details</Text>
              </TouchableOpacity>
            ) : null}

            <Text style={[styles.label, styles.fieldGap]}>Patient</Text>
            <Text style={styles.helper}>
              {records.patient.name || '—'} · Injury {records.patient.dateOfInjury || '—'}
              {records.patient.dob ? ` · DOB ${records.patient.dob}` : ' · No date of birth on file'}
            </Text>
            {records.hipaa.status === 'ok' ? (
              <View style={[styles.notice, styles.noticeOk]}>
                <Ionicons name="shield-checkmark-outline" size={18} color={colors.success} />
                <Text style={styles.noticeText}>
                  Signed HIPAA authorization covers this provider (signed {shortDay(records.hipaa.signedAt)}
                  {records.hipaa.expiresAt ? `, valid until ${shortDay(records.hipaa.expiresAt)}` : ''}).
                </Text>
              </View>
            ) : (
              <View style={[styles.notice, styles.noticeBad, { flexDirection: 'column', alignItems: 'stretch' }]}>
                <Text style={styles.noticeText}>
                  {HIPAA_TEXT[records.hipaa.status] || HIPAA_TEXT.missing} The request cannot be sent until a covering authorization is signed.
                </Text>
                <TouchableOpacity
                  style={styles.inlineButton}
                  onPress={() => router.push({ pathname: '/(app)/send-signature', params: { leadId, doc: 'hipaa_authorization' } })}
                >
                  <Text style={styles.inlineButtonText}>Send authorization</Text>
                </TouchableOpacity>
              </View>
            )}
          </View>
        ) : null}

        {kind === 'provider' && representation ? (
          <RepresentationBox
            leadId={leadId}
            status={representation}
            canAttest={canAttest}
            onChange={(next) => {
              setRepresentation(next)
              void build(scope)
            }}
          />
        ) : null}

        <View style={styles.card}>
          <View style={styles.rowBetween}>
            <Text style={styles.label}>Letter</Text>
            {body !== loadedBody ? (
              <TouchableOpacity onPress={() => setBody(loadedBody)}>
                <Text style={styles.link}>Reset to generated</Text>
              </TouchableOpacity>
            ) : null}
          </View>
          {building ? (
            <ActivityIndicator style={{ marginVertical: space.xl }} color={colors.primary} />
          ) : (
            <TextInput style={styles.bodyInput} value={body} onChangeText={setBody} multiline accessibilityLabel="Letter text" />
          )}
          {!building && blanks > 0 ? (
            <Text style={styles.warn}>
              {blanks} blank{blanks === 1 ? '' : 's'} (__________) still to fill in. The letter cannot be sent with blanks.
            </Text>
          ) : null}
          {!building && missingUploadLink ? (
            <Text style={styles.warn}>
              This letter has no {UPLOAD_LINK_TOKEN}, so the provider will not get the secure link to the signed authorization and upload page.
            </Text>
          ) : null}
          {kind === 'carrier' && policy && !policy.claimNumber ? (
            <Text style={styles.helper}>Tip: add the claim number to this policy first and it fills in automatically.</Text>
          ) : null}
        </View>

        {isTest ? (
          <View style={[styles.notice, styles.noticeBad]}>
            <Ionicons name="flask-outline" size={18} color={colors.danger} />
            <Text style={styles.noticeText}>This case contains synthetic or test documents, so nothing can be sent to a third party.</Text>
          </View>
        ) : null}

        {checks.length ? (
          <View style={styles.card}>
            <Text style={styles.label}>
              Pre-send checklist
              {kind === 'provider' ? ` · ${checkCounts(checks).block ? `${checkCounts(checks).block} blocking` : warnings ? `${warnings} to review` : 'all clear'}` : ''}
            </Text>
            <Checklist checks={checks} />
            {warnings > 0 && !isTest ? (
              <TouchableOpacity style={styles.ackRow} onPress={() => setAck((v) => !v)} accessibilityRole="checkbox" accessibilityState={{ checked: ack }}>
                <Ionicons name={ack ? 'checkbox' : 'square-outline'} size={20} color={colors.warning} />
                <Text style={styles.ackText}>I reviewed the warnings above and want to send anyway.</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        ) : null}

        <View style={styles.card}>
          <Text style={styles.label}>Email to</Text>
          <TextInput
            style={styles.input}
            value={email}
            onChangeText={setEmail}
            placeholder={kind === 'carrier' ? 'adjuster@carrier.com' : 'records@provider.com'}
            placeholderTextColor={colors.muted}
            autoCapitalize="none"
            keyboardType="email-address"
          />
          <Text style={styles.helper}>To fax or mail it instead, download the PDF from this case on the web.</Text>
        </View>

        <TouchableOpacity
          style={[styles.primaryButton, (sending || building || blocked || !emailValid || !body.trim() || scopeStale) && styles.primaryButtonDisabled]}
          onPress={() => void send()}
          disabled={sending || building || blocked || !emailValid || !body.trim() || scopeStale}
          accessibilityRole="button"
        >
          {sending ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryButtonText}>{kind === 'carrier' ? 'Email letter' : 'Approve and email'}</Text>}
        </TouchableOpacity>
      </ScrollView>
    </KeyboardAvoidingView>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.surface },
  content: { padding: space.lg, paddingBottom: space.xxl },
  title: { fontSize: 26, fontWeight: '800', color: colors.text },
  subtitle: { marginTop: 6, marginBottom: space.lg, fontSize: 15, lineHeight: 22, color: colors.textSecondary },
  card: {
    backgroundColor: colors.card,
    borderRadius: radii.xl,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.lg,
    marginBottom: space.lg,
    ...shadows.card,
  },
  label: { fontSize: 12, fontWeight: '800', color: colors.textSecondary, textTransform: 'uppercase', letterSpacing: 0.5 },
  fieldGap: { marginTop: space.lg },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  link: { fontSize: 13, fontWeight: '700', color: colors.primary },
  input: {
    marginTop: space.sm,
    minHeight: 48,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: space.md,
    color: colors.text,
    fontSize: 15,
    backgroundColor: colors.surface,
  },
  bodyInput: {
    marginTop: space.sm,
    minHeight: 320,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.md,
    color: colors.text,
    fontSize: 14,
    lineHeight: 20,
    textAlignVertical: 'top',
    backgroundColor: colors.surface,
  },
  helper: { marginTop: space.sm, fontSize: 12, lineHeight: 17, color: colors.textSecondary },
  warn: { marginTop: space.sm, fontSize: 13, lineHeight: 19, color: colors.warning, fontWeight: '600' },
  choiceList: { marginTop: space.sm, gap: space.sm },
  choice: {
    minHeight: 46,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
  },
  choiceOn: { borderColor: colors.primary + '55', backgroundColor: colors.primary + '10' },
  choiceText: { flexShrink: 1, fontSize: 15, fontWeight: '600', color: colors.text },
  choiceTextOn: { color: colors.primaryDark, fontWeight: '800' },
  choiceMeta: { marginTop: 2, fontSize: 12, color: colors.textSecondary },
  sentChip: { fontSize: 11, fontWeight: '800', color: colors.success, textTransform: 'uppercase' },
  chipWrap: { marginTop: space.sm, flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip: { borderRadius: 999, borderWidth: 1, borderColor: colors.border, paddingHorizontal: space.md, paddingVertical: 8, backgroundColor: colors.surface },
  chipOn: { borderColor: colors.primary, backgroundColor: colors.primary + '14' },
  chipText: { fontSize: 13, fontWeight: '600', color: colors.text },
  chipTextOn: { color: colors.primaryDark, fontWeight: '800' },
  notice: {
    marginBottom: space.md,
    marginTop: space.sm,
    borderRadius: radii.lg,
    borderWidth: 1,
    padding: space.md,
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: space.sm,
  },
  noticeOk: { borderColor: colors.success + '55', backgroundColor: colors.successMuted },
  noticeWarn: { borderColor: colors.warning + '55', backgroundColor: colors.warningMuted },
  noticeBad: { borderColor: colors.danger + '55', backgroundColor: colors.danger + '12' },
  noticeText: { flex: 1, fontSize: 14, lineHeight: 20, color: colors.text, fontWeight: '600' },
  inlineButton: {
    marginTop: space.sm,
    alignSelf: 'flex-start',
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.primary + '55',
    paddingHorizontal: space.md,
    paddingVertical: 8,
    backgroundColor: colors.card,
  },
  inlineButtonText: { fontSize: 13, fontWeight: '800', color: colors.primaryDark },
  checks: { marginTop: space.sm, gap: space.sm },
  checkRow: { flexDirection: 'row', gap: space.sm, alignItems: 'flex-start' },
  checkLabel: { fontSize: 14, fontWeight: '700', color: colors.text },
  checkDetail: { marginTop: 2, fontSize: 12, lineHeight: 17, color: colors.textSecondary },
  ackRow: { marginTop: space.md, flexDirection: 'row', gap: space.sm, alignItems: 'flex-start' },
  ackText: { flex: 1, fontSize: 14, lineHeight: 20, color: colors.text },
  primaryButton: { minHeight: 54, borderRadius: radii.lg, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  primaryButtonDisabled: { opacity: 0.55 },
  primaryButtonText: { color: '#fff', fontSize: 16, fontWeight: '800' },
})
