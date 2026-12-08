import { useEffect, useState } from 'react'
import { StyleSheet, Switch, Text, TouchableOpacity, View } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { getAttorneyDecisionProfile, getApiErrorMessage, saveAttorneyDecisionProfile } from '../../lib/api'
import {
  ATTORNEY_CASE_TYPES,
  NEGOTIATION_STYLES,
  RISK_TOLERANCES,
  acceptedCaseTypes,
  boundedNumber,
  defaultIntakeWindows,
  formatCurrency,
  formatHour,
  responseBadge,
  responseRoutingNote,
  toAttorneyCaseType,
  toggleAcceptedCaseType,
  toggleIntakeDay,
  type AttorneyProfileModel,
  type IntakeWindow,
} from '../../lib/attorneyProfile'
import { OptionPickerSheet, PickerField } from '../OptionPickerSheet'
import { Chip, FieldLabel, LabeledInput, Notice, Pill, PrimaryButton, SettingsCard, settingsStyles } from '../SettingsUi'
import { colors, space } from '../../theme/tokens'

const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const HOUR_OPTIONS = Array.from({ length: 24 }, (_, h) => ({ value: String(h), label: formatHour(h) }))

type Draft = Pick<
  AttorneyProfileModel,
  'minInjurySeverity' | 'minDamagesRange' | 'maxDamagesRange' | 'excludedCaseTypes' | 'specialties' | 'maxCasesPerWeek' | 'maxCasesPerMonth' | 'intakeHours' | 'responseTimeHours'
>

const toDraft = (p: AttorneyProfileModel): Draft => ({
  minInjurySeverity: p.minInjurySeverity,
  minDamagesRange: p.minDamagesRange,
  maxDamagesRange: p.maxDamagesRange,
  excludedCaseTypes: [...new Set(p.excludedCaseTypes.map(toAttorneyCaseType))],
  specialties: [...new Set(p.specialties.map(toAttorneyCaseType))],
  maxCasesPerWeek: p.maxCasesPerWeek,
  maxCasesPerMonth: p.maxCasesPerMonth,
  intakeHours: p.intakeHours === '24/7' ? '24/7' : p.intakeHours.map((w) => ({ ...w })),
  responseTimeHours: p.responseTimeHours,
})

const numText = (n: number | null) => (n === null || n === undefined ? '' : String(n))

/** What kinds of cases the attorney wants, how many, and when. */
export function CasePreferencesTab({
  profile,
  saving,
  onSave,
}: {
  profile: AttorneyProfileModel
  saving: boolean
  onSave: (patch: Partial<AttorneyProfileModel>) => Promise<boolean>
}) {
  const [draft, setDraft] = useState<Draft>(() => toDraft(profile))
  const [dirty, setDirty] = useState(false)
  const [hourPicker, setHourPicker] = useState<{ day: number; edge: 'startTime' | 'endTime' } | null>(null)
  const [negotiationStyle, setNegotiationStyle] = useState('')
  const [riskTolerance, setRiskTolerance] = useState('')
  const [decisionBusy, setDecisionBusy] = useState(false)
  const [decisionMsg, setDecisionMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [decisionPicker, setDecisionPicker] = useState<'style' | 'risk' | null>(null)
  // Response time is typed freely; commit on blur so clearing the box doesn't snap to 24 mid-edit.
  const [responseText, setResponseText] = useState(String(profile.responseTimeHours))

  useEffect(() => {
    if (dirty) return
    setDraft(toDraft(profile))
    setResponseText(String(profile.responseTimeHours))
  }, [dirty, profile])

  useEffect(() => {
    let cancelled = false
    setDecisionBusy(true)
    getAttorneyDecisionProfile()
      .then((p) => {
        if (cancelled) return
        setNegotiationStyle(p?.negotiationStyle || '')
        setRiskTolerance(p?.riskTolerance || '')
      })
      .catch(() => {})
      .finally(() => !cancelled && setDecisionBusy(false))
    return () => {
      cancelled = true
    }
  }, [])

  const patch = (next: Partial<Draft>) => {
    setDirty(true)
    setDraft((cur) => ({ ...cur, ...next }))
  }

  const alwaysOn = draft.intakeHours === '24/7'
  const windows: IntakeWindow[] = alwaysOn ? [] : (draft.intakeHours as IntakeWindow[])
  const accepted = acceptedCaseTypes(draft.specialties, draft.excludedCaseTypes)
  const routingNote = responseRoutingNote(draft.responseTimeHours)

  const save = async () => {
    if (await onSave(draft)) setDirty(false)
  }

  const saveDecision = async () => {
    setDecisionBusy(true)
    setDecisionMsg(null)
    try {
      await saveAttorneyDecisionProfile({ negotiationStyle: negotiationStyle || undefined, riskTolerance: riskTolerance || undefined })
      setDecisionMsg({ ok: true, text: 'Decision profile saved.' })
    } catch (err) {
      setDecisionMsg({ ok: false, text: getApiErrorMessage(err) })
    } finally {
      setDecisionBusy(false)
    }
  }

  const activeWindow = hourPicker ? windows.find((w) => w.dayOfWeek === hourPicker.day) : undefined

  return (
    <View>
      <SettingsCard icon="filter-outline" title="Case Filters" subtitle="Cases outside these bounds are not routed to you.">
        <LabeledInput
          label="Minimum Injury Severity (0-4)"
          keyboardType="number-pad"
          value={numText(draft.minInjurySeverity)}
          onChangeText={(t) => patch({ minInjurySeverity: boundedNumber(t, 0, 4) })}
          placeholder="No minimum"
        />
        <LabeledInput
          label="Minimum Damages"
          keyboardType="decimal-pad"
          value={numText(draft.minDamagesRange)}
          onChangeText={(t) => patch({ minDamagesRange: boundedNumber(t, 0, 100000000, false) })}
          placeholder="No minimum"
          hint={draft.minDamagesRange ? formatCurrency(draft.minDamagesRange) : undefined}
        />
        <LabeledInput
          label="Maximum Damages"
          keyboardType="decimal-pad"
          value={numText(draft.maxDamagesRange)}
          onChangeText={(t) => patch({ maxDamagesRange: boundedNumber(t, 0, 100000000, false) })}
          placeholder="No limit"
          hint={draft.maxDamagesRange ? formatCurrency(draft.maxDamagesRange) : undefined}
        />
        <FieldLabel>Accepted Case Types</FieldLabel>
        <Text style={[settingsStyles.muted, styles.help]}>The case types you took on at signup. Untick one to stop being routed that work.</Text>
        {ATTORNEY_CASE_TYPES.map((t) => {
          const on = accepted.includes(t.value)
          return (
            <TouchableOpacity key={t.value} style={styles.checkRow} onPress={() => patch(toggleAcceptedCaseType(accepted, t.value))}>
              <Ionicons name={on ? 'checkbox' : 'square-outline'} size={22} color={on ? colors.primary : colors.muted} />
              <Text style={styles.checkLabel}>{t.label}</Text>
            </TouchableOpacity>
          )
        })}
      </SettingsCard>

      <SettingsCard icon="speedometer-outline" title="Capacity" subtitle="How much new work you can take, and when.">
        <View style={settingsStyles.row}>
          <View style={settingsStyles.flex}>
            <LabeledInput
              label="Max Cases Per Week"
              keyboardType="number-pad"
              value={numText(draft.maxCasesPerWeek)}
              onChangeText={(t) => patch({ maxCasesPerWeek: boundedNumber(t, 0, 1000) })}
              placeholder="No limit"
            />
          </View>
          <View style={settingsStyles.flex}>
            <LabeledInput
              label="Max Cases Per Month"
              keyboardType="number-pad"
              value={numText(draft.maxCasesPerMonth)}
              onChangeText={(t) => patch({ maxCasesPerMonth: boundedNumber(t, 0, 5000) })}
              placeholder="No limit"
            />
          </View>
        </View>

        <FieldLabel>Intake Hours</FieldLabel>
        <Text style={[settingsStyles.muted, styles.help]}>
          When your office takes intake calls, shown to clients. New matches can still arrive outside these hours; the response window starts when they do.
        </Text>
        <View style={styles.switchRow}>
          <Text style={styles.checkLabel}>Accept intakes 24/7</Text>
          <Switch value={alwaysOn} onValueChange={(on) => patch({ intakeHours: on ? '24/7' : defaultIntakeWindows() })} />
        </View>
        {!alwaysOn ? (
          <View>
            {DAY_LABELS.map((label, day) => {
              const w = windows.find((x) => x.dayOfWeek === day)
              return (
                <View key={day} style={styles.dayRow}>
                  <TouchableOpacity style={styles.dayToggle} onPress={() => patch({ intakeHours: toggleIntakeDay(windows, day) })}>
                    <Ionicons name={w ? 'checkbox' : 'square-outline'} size={22} color={w ? colors.primary : colors.muted} />
                    <Text style={styles.checkLabel}>{label}</Text>
                  </TouchableOpacity>
                  {w ? (
                    <View style={styles.hours}>
                      <Chip label={formatHour(w.startTime)} onPress={() => setHourPicker({ day, edge: 'startTime' })} />
                      <Text style={settingsStyles.muted}>to</Text>
                      <Chip label={formatHour(w.endTime)} onPress={() => setHourPicker({ day, edge: 'endTime' })} />
                    </View>
                  ) : null}
                </View>
              )
            })}
            {windows.length === 0 ? <Notice tone="warning" text="Pick at least one day so clients know when to reach you." /> : null}
          </View>
        ) : null}
      </SettingsCard>

      <SettingsCard
        icon="time-outline"
        title="Response Commitment"
        subtitle="Shown as a badge on your profile, and used in routing: above 24 hours you stop receiving high-priority cases, and above 48 hours you stop receiving cases at all."
      >
        <LabeledInput
          label="Response Time Commitment (hours)"
          keyboardType="number-pad"
          value={responseText}
          onChangeText={(t) => {
            setResponseText(t)
            const n = Number(t)
            if (t.trim() && Number.isFinite(n)) patch({ responseTimeHours: Math.max(1, n) })
          }}
          onBlur={() => {
            const n = Math.max(1, Number(responseText) || 24)
            setResponseText(String(n))
            patch({ responseTimeHours: n })
          }}
        />
        {routingNote ? <Notice tone={routingNote.level} text={routingNote.text} /> : null}
        <FieldLabel>Public Badge Preview</FieldLabel>
        <Pill label={responseBadge(draft.responseTimeHours)} tone="brand" icon="time-outline" />
      </SettingsCard>

      <PrimaryButton label={saving ? 'Saving…' : 'Save Changes'} onPress={() => void save()} disabled={!dirty} busy={saving} />

      <View style={settingsStyles.sectionGap}>
        <SettingsCard title="Decision Profile" subtitle="Used when ClearCaseIQ drafts negotiation guidance on your cases.">
          <PickerField
            label="Negotiation Style"
            value={NEGOTIATION_STYLES.find((o) => o.value === negotiationStyle)?.label || ''}
            placeholder="Select style"
            onPress={() => setDecisionPicker('style')}
          />
          <PickerField
            label="Risk Tolerance"
            value={RISK_TOLERANCES.find((o) => o.value === riskTolerance)?.label || ''}
            placeholder="Select tolerance"
            onPress={() => setDecisionPicker('risk')}
          />
          {decisionMsg ? <Notice tone={decisionMsg.ok ? 'success' : 'danger'} text={decisionMsg.text} /> : null}
          <PrimaryButton label={decisionBusy ? 'Saving…' : 'Save Changes'} onPress={() => void saveDecision()} busy={decisionBusy} />
        </SettingsCard>
      </View>

      <OptionPickerSheet
        visible={hourPicker !== null}
        title={hourPicker ? `${DAY_LABELS[hourPicker.day]} ${hourPicker.edge === 'startTime' ? 'start' : 'end'} hour` : ''}
        options={HOUR_OPTIONS}
        selected={activeWindow && hourPicker ? [String(activeWindow[hourPicker.edge])] : []}
        onChange={([v]) => {
          if (!hourPicker || v === undefined) return
          patch({ intakeHours: windows.map((w) => (w.dayOfWeek === hourPicker.day ? { ...w, [hourPicker.edge]: parseInt(v, 10) } : w)) })
        }}
        onClose={() => setHourPicker(null)}
      />
      <OptionPickerSheet
        visible={decisionPicker !== null}
        title={decisionPicker === 'style' ? 'Negotiation Style' : 'Risk Tolerance'}
        options={decisionPicker === 'style' ? NEGOTIATION_STYLES : RISK_TOLERANCES}
        selected={[decisionPicker === 'style' ? negotiationStyle : riskTolerance]}
        emptyLabel={decisionPicker === 'style' ? 'Select style' : 'Select tolerance'}
        onChange={([v]) => (decisionPicker === 'style' ? setNegotiationStyle(v || '') : setRiskTolerance(v || ''))}
        onClose={() => setDecisionPicker(null)}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  help: { marginTop: -2, marginBottom: space.sm },
  checkRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: 7 },
  checkLabel: { fontSize: 15, color: colors.text },
  switchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: space.sm },
  dayRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 6, minHeight: 44 },
  dayToggle: { flexDirection: 'row', alignItems: 'center', gap: space.sm, width: 90 },
  hours: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
})
