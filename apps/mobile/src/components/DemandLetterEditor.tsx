/**
 * Full-screen demand letter workspace for the mobile Resolution tab. Mirrors
 * the web DemandLetterWorkspace: draft or redraft with guidance and a firm
 * template, edit the plain-text letter, approve an AI draft, approve the
 * demand figure, tick the Super Demand gate, run and resolve the quality
 * audit, finalize, and mark it sent.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import {
  approveDemandAmount,
  approveDemandLetter,
  draftDemandLetter,
  finalizeDemandLetter,
  getApiErrorCode,
  getApiErrorMessage,
  getDemandLetter,
  getDemandStyles,
  getLatestDemandAudit,
  markDemandLetterSent,
  regenerateDemandLetter,
  resolveDemandAuditFinding,
  saveDemandLetter,
  startDemandAudit,
  updateDemandApprovalGate,
  type DemandAuditDisposition,
  type DemandAuditFinding,
  type DemandAuditView,
  type DemandLetter,
} from '../lib/api'
import { numOrNull } from '../lib/claimForms'
import { colors, radii, space } from '../theme/tokens'

const DISPOSITION_LABEL: Record<DemandAuditDisposition, string> = {
  attorney_judgment: 'Reviewed: correct as written',
  verified_authority: 'Verified against the official reporter or code',
  manual_verification: 'Checked every claim against the records by hand',
  not_applicable: 'Does not apply to this letter',
  acknowledged: 'Acknowledged',
}

/** The same choices the web finding dialog offers. */
export function dispositionsFor(f: Pick<DemandAuditFinding, 'resolve' | 'ruleId'>): DemandAuditDisposition[] {
  if (f.resolve === 'acknowledge') return ['acknowledged']
  if (f.ruleId === 'DQA-405') return ['verified_authority']
  if (f.ruleId === 'DQA-900') return ['manual_verification']
  return ['attorney_judgment', 'not_applicable']
}

const SEVERITY_COLOR: Record<DemandAuditFinding['severity'], string> = {
  critical: '#b91c1c',
  high: '#c2410c',
  medium: '#a16207',
  low: '#475569',
}

const money = (n?: number | null) => (n == null || !Number.isFinite(n) ? '—' : `$${Math.round(n).toLocaleString('en-US')}`)

const STATUS_LABEL: Record<DemandLetter['status'], string> = { DRAFT: 'Draft', FINAL: 'Finalized', SENT: 'Sent' }

type Message = { tone: 'ok' | 'err'; text: string } | null

export function DemandLetterEditor({
  leadId,
  demandId,
  visible,
  onClose,
  onChanged,
}: {
  leadId: string
  /** null opens the "draft a new demand" step. */
  demandId: string | null
  visible: boolean
  onClose: () => void
  onChanged: () => void
}) {
  const [letter, setLetter] = useState<DemandLetter | null>(null)
  const [loading, setLoading] = useState(false)
  const [text, setText] = useState('')
  const [title, setTitle] = useState('')
  const [guidance, setGuidance] = useState('')
  const [styles_, setStyles] = useState<Array<{ id: string; name: string; isDefault: boolean }>>([])
  const [styleChoice, setStyleChoice] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<Message>(null)
  const [medicalWarnings, setMedicalWarnings] = useState<string[] | null>(null)
  const [overrideReason, setOverrideReason] = useState('')
  const [audit, setAudit] = useState<DemandAuditView | null>(null)
  const [amountInput, setAmountInput] = useState('')
  const [rationale, setRationale] = useState('')
  const [resolving, setResolving] = useState<{ finding: DemandAuditFinding; disposition: DemandAuditDisposition; reason: string } | null>(null)
  const pollRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const applyLetter = useCallback((l: DemandLetter) => {
    setLetter(l)
    setText(l.content || '')
    setTitle(l.title || '')
    setAmountInput(l.approvedDemandAmount ? String(Math.round(l.approvedDemandAmount)) : l.targetAmount ? String(Math.round(l.targetAmount)) : '')
  }, [])

  const loadAudit = useCallback(
    async (id: string) => {
      try {
        setAudit(await getLatestDemandAudit(leadId, id))
      } catch {
        setAudit(null)
      }
    },
    [leadId],
  )

  useEffect(() => {
    if (!visible) return
    setMessage(null)
    setMedicalWarnings(null)
    setOverrideReason('')
    setGuidance('')
    setResolving(null)
    setAudit(null)
    setLetter(null)
    void getDemandStyles(leadId)
      .then(setStyles)
      .catch(() => setStyles([]))
    if (!demandId) return
    setLoading(true)
    void getDemandLetter(leadId, demandId)
      .then((l) => {
        applyLetter(l)
        void loadAudit(l.id)
      })
      .catch((err) => setMessage({ tone: 'err', text: getApiErrorMessage(err) }))
      .finally(() => setLoading(false))
  }, [visible, demandId, leadId, applyLetter, loadAudit])

  useEffect(() => () => {
    if (pollRef.current) clearTimeout(pollRef.current)
  }, [])

  const dirty = Boolean(letter) && (text !== (letter?.content || '') || title !== (letter?.title || ''))
  const editable = letter?.status === 'DRAFT'

  async function run(key: string, fn: () => Promise<DemandLetter | void>, okText: string) {
    setBusy(key)
    setMessage(null)
    try {
      const next = await fn()
      if (next) applyLetter(next)
      setMessage({ tone: 'ok', text: okText })
      onChanged()
      return true
    } catch (err) {
      const code = getApiErrorCode(err)
      const reasons = (err as { response?: { data?: { reasons?: unknown } } })?.response?.data?.reasons
      const text =
        code === 'DEMAND_AUDIT_BLOCKED' && Array.isArray(reasons) ? reasons.map(String).join('\n') : getApiErrorMessage(err)
      setMessage({ tone: 'err', text })
      return false
    } finally {
      setBusy(null)
    }
  }

  function confirmIfDirty(action: () => void, prompt: string) {
    if (!dirty) return action()
    Alert.alert('Unsaved edits', prompt, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Continue', style: 'destructive', onPress: action },
    ])
  }

  const styleOptions = [
    { id: null as string | null, label: 'Firm default' },
    ...styles_.map((s) => ({ id: s.id as string | null, label: s.isDefault ? `${s.name} (default)` : s.name })),
    ...(styles_.length > 0 ? [{ id: 'default' as string | null, label: 'Platform letter' }] : []),
  ]

  const draft = () =>
    run(
      'draft',
      () => draftDemandLetter(leadId, { guidance: guidance.trim() || null, ...(styleChoice ? { demandStyleId: styleChoice } : {}) }),
      'Draft ready to review.',
    )

  const regenerate = (asSuper: boolean) => {
    if (!letter) return
    confirmIfDirty(
      () =>
        void run(
          'regen',
          () =>
            regenerateDemandLetter(leadId, letter.id, {
              guidance: guidance.trim() || null,
              ...(asSuper ? { template: 'super' as const } : {}),
              ...(styleChoice && styleChoice !== (letter.demandStyleId ?? null) ? { demandStyleId: styleChoice } : {}),
            }),
          asSuper ? 'Redrafted as a Super Demand. The previous wording is kept in history.' : 'Redrafted. The previous wording is kept in history.',
        ),
      'Redrafting replaces your unsaved edits. Continue?',
    )
  }

  const save = () => letter && run('save', () => saveDemandLetter(leadId, letter.id, { content: text, title: title.trim() }), 'Saved.')

  async function approve(reason?: string) {
    if (!letter) return
    setBusy('approve')
    setMessage(null)
    try {
      applyLetter(await approveDemandLetter(leadId, letter.id, reason))
      setMedicalWarnings(null)
      setOverrideReason('')
      setMessage({ tone: 'ok', text: reason ? 'Approved with your override recorded.' : 'Approved.' })
      onChanged()
    } catch (err) {
      const data = (err as { response?: { data?: { code?: string; warnings?: unknown } } })?.response?.data
      if (data?.code === 'medical_unconfirmed' && Array.isArray(data.warnings)) setMedicalWarnings(data.warnings.map(String))
      else setMessage({ tone: 'err', text: getApiErrorMessage(err) })
    } finally {
      setBusy(null)
    }
  }

  async function approveAmount() {
    if (!letter) return
    const amount = numOrNull(amountInput)
    if (amount == null || amount <= 0) return setMessage({ tone: 'err', text: 'Enter the demand amount.' })
    if (!rationale.trim()) return setMessage({ tone: 'err', text: 'Add a short rationale for the figure.' })
    const ok = await run('amount', () => approveDemandAmount(leadId, letter.id, { amount, rationale: rationale.trim() }), 'Demand amount approved.')
    if (ok) {
      setRationale('')
      applyLetter(await getDemandLetter(leadId, letter.id))
    }
  }

  const toggleGate = (key: string, checked: boolean) =>
    letter && run('gate', () => updateDemandApprovalGate(leadId, letter.id, { [key]: checked }), checked ? 'Checked.' : 'Unchecked.')

  function pollAudit(id: string, tries = 0) {
    if (pollRef.current) clearTimeout(pollRef.current)
    pollRef.current = setTimeout(async () => {
      try {
        const view = await getLatestDemandAudit(leadId, id)
        setAudit(view)
        if (view.audit?.status === 'running' && tries < 40) pollAudit(id, tries + 1)
      } catch {
        /* keep the last view */
      }
    }, 3000)
  }

  async function runAudit() {
    if (!letter) return
    if (dirty) return setMessage({ tone: 'err', text: 'Save your edits first. The audit checks the saved letter.' })
    setBusy('audit')
    setMessage(null)
    try {
      const view = await startDemandAudit(leadId, letter.id)
      setAudit(view)
      if (view.audit?.status === 'running') pollAudit(letter.id)
    } catch (err) {
      setMessage({ tone: 'err', text: getApiErrorMessage(err) })
    } finally {
      setBusy(null)
    }
  }

  async function recordResolution() {
    if (!resolving || !audit?.audit) return
    if (resolving.disposition !== 'acknowledged' && !resolving.reason.trim()) {
      return setMessage({ tone: 'err', text: 'Explain why this finding is resolved.' })
    }
    setBusy('resolve')
    setMessage(null)
    try {
      setAudit(
        await resolveDemandAuditFinding(leadId, audit.audit.id, resolving.finding.id, {
          disposition: resolving.disposition,
          reason: resolving.reason.trim(),
        }),
      )
      setResolving(null)
    } catch (err) {
      setMessage({ tone: 'err', text: getApiErrorMessage(err) })
    } finally {
      setBusy(null)
    }
  }

  const finalize = () => {
    if (!letter) return
    confirmIfDirty(
      () => void run('finalize', () => finalizeDemandLetter(leadId, letter.id), 'Letter finalized.'),
      'You have unsaved edits. Finalize the last saved version?',
    )
  }

  const markSent = () => {
    if (!letter) return
    Alert.alert(
      'Mark demand as sent?',
      'Confirm the demand package has gone to the carrier. This advances the case to “Demand sent” and logs it on the negotiation timeline.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Mark sent',
          onPress: () =>
            void run('send', () => markDemandLetterSent(leadId, letter.id), 'Demand marked as sent.').then(async (ok) => {
              if (ok) applyLetter(await getDemandLetter(leadId, letter.id))
            }),
        },
      ],
    )
  }

  const openFindings = (audit?.findings || []).filter((f) => f.status === 'open')
  const gate = letter?.approvalGate

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView style={s.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={s.header}>
          <Text style={s.headerTitle} numberOfLines={1}>
            {letter ? letter.title || 'Demand letter' : demandId ? 'Demand letter' : 'Draft a demand'}
          </Text>
          <TouchableOpacity style={s.close} onPress={onClose} accessibilityRole="button" accessibilityLabel="Close">
            <Ionicons name="close" size={24} color={colors.text} />
          </TouchableOpacity>
        </View>
        <ScrollView contentContainerStyle={s.body} keyboardShouldPersistTaps="handled">
          {message ? (
            <View style={[s.banner, message.tone === 'ok' ? s.bannerOk : s.bannerErr]}>
              <Text style={[s.bannerText, message.tone === 'err' && s.bannerTextErr]}>{message.text}</Text>
            </View>
          ) : null}

          {loading ? <ActivityIndicator color={colors.primary} style={s.loader} /> : null}

          {letter ? (
            <View style={s.chips}>
              <Text style={s.chip}>{STATUS_LABEL[letter.status]}</Text>
              {letter.template === 'super' ? <Text style={s.chip}>Super Demand</Text> : null}
              {letter.reviewStatus === 'pending' ? <Text style={[s.chip, s.chipWarn]}>AI draft · needs review</Text> : null}
              {letter.reviewStatus === 'approved' ? <Text style={[s.chip, s.chipOk]}>Reviewed{letter.reviewedByName ? ` by ${letter.reviewedByName}` : ''}</Text> : null}
              <Text style={s.chip}>Target {money(letter.targetAmount)}</Text>
            </View>
          ) : null}

          {/* Draft / redraft */}
          {!loading && (!letter || editable) ? (
            <View style={s.section}>
              <Text style={s.sectionTitle}>{letter ? 'Redraft with Rose' : 'Draft with Rose'}</Text>
              <Text style={s.hint}>Rose writes the demand from the case file. Add anything she should stress or leave out.</Text>
              <TextInput
                style={[s.input, s.multiline]}
                value={guidance}
                onChangeText={setGuidance}
                placeholder="e.g. Emphasize the surgery recommendation; don't mention the prior claim."
                placeholderTextColor={colors.muted}
                multiline
                accessibilityLabel="Guidance for Rose"
              />
              {styleOptions.length > 1 ? (
                <>
                  <Text style={s.label}>Template</Text>
                  <View style={s.pills}>
                    {styleOptions.map((o) => {
                      const on = styleChoice === o.id
                      return (
                        <TouchableOpacity key={o.id ?? 'firm'} style={[s.pill, on && s.pillOn]} onPress={() => setStyleChoice(o.id)} accessibilityRole="button">
                          <Text style={[s.pillText, on && s.pillTextOn]}>{o.label}</Text>
                        </TouchableOpacity>
                      )
                    })}
                  </View>
                </>
              ) : null}
              {letter ? (
                <View style={s.row}>
                  <Button label="Redraft" busy={busy === 'regen'} disabled={busy !== null} ghost onPress={() => regenerate(false)} />
                  {letter.template !== 'super' ? (
                    <Button label="Redraft as Super Demand" disabled={busy !== null} ghost onPress={() => regenerate(true)} />
                  ) : null}
                </View>
              ) : (
                <Button label="Draft demand" busy={busy === 'draft'} disabled={busy !== null} onPress={() => void draft()} />
              )}
            </View>
          ) : null}

          {letter ? (
            <>
              {/* Letter text */}
              <View style={s.section}>
                <Text style={s.label}>Title</Text>
                <TextInput style={s.input} value={title} onChangeText={setTitle} editable={editable} placeholder="Demand letter" placeholderTextColor={colors.muted} />
                <Text style={s.label}>Letter</Text>
                <TextInput
                  style={[s.input, s.letter]}
                  value={text}
                  onChangeText={setText}
                  editable={editable}
                  multiline
                  scrollEnabled={false}
                  accessibilityLabel="Demand letter text"
                />
                {!editable ? <Text style={s.hint}>A finalized letter is locked. Edit a new draft on the web if it needs to change.</Text> : null}
                {editable ? <Button label={dirty ? 'Save changes' : 'Saved'} busy={busy === 'save'} disabled={!dirty || busy !== null} onPress={() => void save()} /> : null}
              </View>

              {/* AI draft review */}
              {letter.reviewStatus === 'pending' ? (
                <View style={s.section}>
                  <Text style={s.sectionTitle}>Review the AI draft</Text>
                  <Text style={s.hint}>Rose wrote this letter. Read it, then approve it before it can be finalized.</Text>
                  {medicalWarnings ? (
                    <>
                      <View style={[s.banner, s.bannerErr]}>
                        {medicalWarnings.map((w) => (
                          <Text key={w} style={[s.bannerText, s.bannerTextErr]}>
                            • {w}
                          </Text>
                        ))}
                      </View>
                      <TextInput
                        style={[s.input, s.multiline]}
                        value={overrideReason}
                        onChangeText={setOverrideReason}
                        placeholder="Why it's safe to approve anyway"
                        placeholderTextColor={colors.muted}
                        multiline
                      />
                      <Button
                        label="Approve with override"
                        busy={busy === 'approve'}
                        disabled={!overrideReason.trim() || busy !== null}
                        onPress={() => void approve(overrideReason.trim())}
                      />
                    </>
                  ) : (
                    <Button label="Approve draft" busy={busy === 'approve'} disabled={busy !== null} onPress={() => void approve()} />
                  )}
                </View>
              ) : null}

              {/* Demand amount */}
              <View style={s.section}>
                <Text style={s.sectionTitle}>Demand amount</Text>
                {letter.approvedDemandAmount ? (
                  <Text style={s.hint}>
                    Approved {money(letter.approvedDemandAmount)}
                    {letter.demandAmountApprovedByName ? ` by ${letter.demandAmountApprovedByName}` : ''}
                    {letter.demandAmountRationale ? ` — ${letter.demandAmountRationale}` : ''}
                  </Text>
                ) : (
                  <Text style={s.hint}>An attorney approves the figure before the demand goes out.</Text>
                )}
                {letter.status === 'DRAFT' ? (
                  <>
                    <View style={s.moneyRow}>
                      <Text style={s.affix}>$</Text>
                      <TextInput style={[s.input, s.flex]} value={amountInput} onChangeText={setAmountInput} keyboardType="decimal-pad" accessibilityLabel="Demand amount" />
                    </View>
                    <TextInput
                      style={[s.input, s.multiline]}
                      value={rationale}
                      onChangeText={setRationale}
                      placeholder="Rationale (specials, multiplier, limits…)"
                      placeholderTextColor={colors.muted}
                      multiline
                    />
                    <Button label={letter.approvedDemandAmount ? 'Re-approve amount' : 'Approve amount'} ghost busy={busy === 'amount'} disabled={busy !== null} onPress={() => void approveAmount()} />
                  </>
                ) : null}
              </View>

              {/* Super Demand approval gate */}
              {gate && gate.items.length > 0 ? (
                <View style={s.section}>
                  <Text style={s.sectionTitle}>Attorney approval gate</Text>
                  {gate.stale ? <Text style={[s.hint, s.warn]}>The letter changed after the gate was signed. Check each item again.</Text> : null}
                  {gate.items.map((item) => (
                    <View key={item.key} style={s.toggleRow}>
                      <View style={s.flex}>
                        <Text style={s.toggleLabel}>{item.label}</Text>
                        {item.checked && item.checkedByName ? <Text style={s.hint}>{item.checkedByName}</Text> : null}
                      </View>
                      <Switch value={item.checked} disabled={!editable || busy !== null} onValueChange={(v) => void toggleGate(item.key, v)} />
                    </View>
                  ))}
                </View>
              ) : null}

              {/* Quality audit */}
              <View style={s.section}>
                <Text style={s.sectionTitle}>Quality audit</Text>
                {audit?.audit ? (
                  audit.audit.status === 'running' ? (
                    <View style={s.row}>
                      <ActivityIndicator color={colors.primary} />
                      <Text style={s.hint}>Checking every claim against the records…</Text>
                    </View>
                  ) : audit.audit.summary ? (
                    <Text style={s.hint}>
                      Version {audit.audit.letterVersion} · {audit.audit.summary.open} open · {audit.audit.summary.resolved} resolved
                      {audit.audit.summary.critical ? ` · ${audit.audit.summary.critical} critical` : ''}
                    </Text>
                  ) : (
                    <Text style={s.hint}>The last audit {audit.audit.status === 'failed' ? 'failed. Run it again.' : 'has no summary.'}</Text>
                  )
                ) : (
                  <Text style={s.hint}>No audit yet. Finalizing needs a passing audit of the current version.</Text>
                )}
                {audit && !audit.release.ok && audit.release.reasons.length > 0 ? (
                  <View style={[s.banner, s.bannerWarn]}>
                    {audit.release.reasons.map((r) => (
                      <Text key={r} style={s.bannerText}>
                        • {r}
                      </Text>
                    ))}
                  </View>
                ) : null}
                {openFindings.map((f) => (
                  <View key={f.id} style={s.finding}>
                    <Text style={[s.severity, { color: SEVERITY_COLOR[f.severity] }]}>{f.severity.toUpperCase()}</Text>
                    <Text style={s.findingTitle}>{f.title}</Text>
                    <Text style={s.hint}>{f.detail}</Text>
                    {f.recommendation ? <Text style={s.hint}>Fix: {f.recommendation}</Text> : null}
                    {f.resolve === 'fix' ? (
                      <Text style={[s.hint, s.warn]}>Correct the letter, save, and rerun the audit.</Text>
                    ) : resolving?.finding.id === f.id ? (
                      <View style={s.resolveBox}>
                        <View style={s.pills}>
                          {dispositionsFor(f).map((d) => {
                            const on = resolving.disposition === d
                            return (
                              <TouchableOpacity key={d} style={[s.pill, on && s.pillOn]} onPress={() => setResolving({ ...resolving, disposition: d })}>
                                <Text style={[s.pillText, on && s.pillTextOn]}>{DISPOSITION_LABEL[d]}</Text>
                              </TouchableOpacity>
                            )
                          })}
                        </View>
                        {f.resolve !== 'acknowledge' ? (
                          <TextInput
                            style={[s.input, s.multiline]}
                            value={resolving.reason}
                            onChangeText={(reason) => setResolving({ ...resolving, reason })}
                            placeholder="Your reasoning (kept in the audit record)"
                            placeholderTextColor={colors.muted}
                            multiline
                          />
                        ) : null}
                        <View style={s.row}>
                          <Button label={f.resolve === 'acknowledge' ? 'Acknowledge' : 'Record resolution'} busy={busy === 'resolve'} disabled={busy !== null} onPress={() => void recordResolution()} />
                          <Button label="Cancel" ghost onPress={() => setResolving(null)} />
                        </View>
                      </View>
                    ) : (
                      <TouchableOpacity onPress={() => setResolving({ finding: f, disposition: dispositionsFor(f)[0], reason: '' })} accessibilityRole="button">
                        <Text style={s.link}>{f.resolve === 'acknowledge' ? 'Acknowledge' : 'Resolve…'}</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                ))}
                {letter.status === 'DRAFT' ? (
                  <Button label={audit?.audit ? 'Rerun audit' : 'Run audit'} ghost busy={busy === 'audit'} disabled={busy !== null || audit?.audit?.status === 'running'} onPress={() => void runAudit()} />
                ) : null}
              </View>

              {/* Finalize / send */}
              <View style={s.section}>
                {letter.status === 'DRAFT' ? (
                  <Button label="Finalize letter" busy={busy === 'finalize'} disabled={busy !== null} onPress={finalize} />
                ) : null}
                {letter.status === 'FINAL' ? <Button label="Mark sent" busy={busy === 'send'} disabled={busy !== null} onPress={markSent} /> : null}
                {letter.status === 'SENT' ? <Text style={s.hint}>Sent {letter.sentAt ? new Date(letter.sentAt).toLocaleDateString() : ''}. Track the response in the negotiation log.</Text> : null}
              </View>
            </>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  )
}

function Button({ label, onPress, busy, disabled, ghost }: { label: string; onPress: () => void; busy?: boolean; disabled?: boolean; ghost?: boolean }) {
  return (
    <TouchableOpacity
      style={[s.button, ghost && s.buttonGhost, disabled && s.disabled]}
      onPress={onPress}
      disabled={disabled}
      activeOpacity={0.85}
      accessibilityRole="button"
    >
      {busy ? <ActivityIndicator color={ghost ? colors.primary : '#fff'} /> : <Text style={[s.buttonText, ghost && s.buttonTextGhost]}>{label}</Text>}
    </TouchableOpacity>
  )
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.surface },
  header: {
    padding: space.lg,
    paddingTop: space.xxl,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.card,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  headerTitle: { flex: 1, fontSize: 20, fontWeight: '800', color: colors.text },
  close: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  body: { padding: space.lg, paddingBottom: space.xxl * 2, gap: space.md },
  loader: { marginVertical: space.xl },
  banner: { borderRadius: radii.md, padding: space.md, gap: 4 },
  bannerOk: { backgroundColor: 'rgba(16,185,129,0.12)' },
  bannerErr: { backgroundColor: colors.dangerMuted },
  bannerWarn: { backgroundColor: 'rgba(245,158,11,0.14)' },
  bannerText: { fontSize: 14, fontWeight: '600', color: colors.text },
  bannerTextErr: { color: colors.danger },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip: { fontSize: 12, fontWeight: '800', color: colors.textSecondary, backgroundColor: colors.card, borderRadius: 999, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 10, paddingVertical: 4, overflow: 'hidden' },
  chipWarn: { color: '#a16207', borderColor: '#fcd34d' },
  chipOk: { color: '#047857', borderColor: '#6ee7b7' },
  section: { backgroundColor: colors.card, borderRadius: radii.lg, borderWidth: 1, borderColor: colors.border, padding: space.lg, gap: space.sm },
  sectionTitle: { fontSize: 16, fontWeight: '800', color: colors.text },
  label: { fontSize: 12, fontWeight: '800', color: colors.textSecondary, textTransform: 'uppercase', letterSpacing: 0.5, marginTop: space.xs },
  hint: { fontSize: 13, color: colors.textSecondary, lineHeight: 18 },
  warn: { color: '#a16207' },
  input: {
    minHeight: 46,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: space.md,
    color: colors.text,
    fontSize: 15,
    backgroundColor: colors.surface,
  },
  multiline: { minHeight: 80, paddingTop: space.sm, textAlignVertical: 'top' },
  letter: { minHeight: 320, paddingTop: space.md, paddingBottom: space.md, textAlignVertical: 'top', fontSize: 14, lineHeight: 21 },
  moneyRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  affix: { fontSize: 16, fontWeight: '700', color: colors.textSecondary },
  flex: { flex: 1 },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.sm },
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  pill: { paddingHorizontal: space.md, paddingVertical: 8, borderRadius: 999, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  pillOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  pillText: { fontSize: 13, fontWeight: '700', color: colors.text },
  pillTextOn: { color: '#fff' },
  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 44 },
  toggleLabel: { fontSize: 14, fontWeight: '600', color: colors.text },
  finding: { borderTopWidth: 1, borderTopColor: colors.border, paddingTop: space.sm, gap: 4 },
  severity: { fontSize: 11, fontWeight: '900', letterSpacing: 0.6 },
  findingTitle: { fontSize: 15, fontWeight: '700', color: colors.text },
  resolveBox: { gap: space.sm, marginTop: space.xs },
  link: { fontSize: 14, fontWeight: '800', color: colors.primary, paddingVertical: 6 },
  button: { minHeight: 48, borderRadius: radii.md, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space.lg },
  buttonGhost: { backgroundColor: 'transparent', borderWidth: 1, borderColor: colors.primary },
  buttonText: { color: '#fff', fontSize: 15, fontWeight: '800' },
  buttonTextGhost: { color: colors.primary },
  disabled: { opacity: 0.5 },
})
