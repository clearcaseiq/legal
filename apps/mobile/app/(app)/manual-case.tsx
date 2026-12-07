import { useEffect, useMemo, useState } from 'react'
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Linking,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { router } from 'expo-router'
import * as Haptics from 'expo-haptics'
import { cloneCaseTemplate, createManualIntake, getApiErrorMessage, getAttorneyProfilePreferences } from '../../src/lib/api'
import { CalendarDatePicker, formatDateKeyLong, toDateKey } from '../../src/components/CalendarDatePicker'
import { InlineErrorBanner } from '../../src/components/InlineErrorBanner'
import { CLAIM_TYPE_OPTIONS, INTAKE_TEMPLATES } from '../../src/lib/intake'
import { webLink } from '../../src/lib/legalLinks'
import { colors, radii, shadows, space } from '../../src/theme/tokens'

const FALLBACK_STATES = ['CA', 'TX', 'FL', 'NY', 'GA', 'IL', 'AZ', 'NV']

export default function ManualCaseScreen() {
  const [claimType, setClaimType] = useState<string>('auto')
  const [venueState, setVenueState] = useState('CA')
  const [venueCounty, setVenueCounty] = useState('')
  const [incidentDate, setIncidentDate] = useState('')
  const [datePickerOpen, setDatePickerOpen] = useState(false)
  const [template, setTemplate] = useState<string | null>(null)
  const [attorneyVenueStates, setAttorneyVenueStates] = useState<string[]>(['CA'])
  const [narrative, setNarrative] = useState('')
  const [notes, setNotes] = useState('')
  const [plaintiffFirstName, setPlaintiffFirstName] = useState('')
  const [plaintiffLastName, setPlaintiffLastName] = useState('')
  const [plaintiffEmail, setPlaintiffEmail] = useState('')
  const [plaintiffPhone, setPlaintiffPhone] = useState('')
  const [sendInvite, setSendInvite] = useState(true)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [createdAssessmentId, setCreatedAssessmentId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const venueStates = useMemo(
    () => Array.from(new Set([...attorneyVenueStates, ...FALLBACK_STATES])),
    [attorneyVenueStates]
  )

  useEffect(() => {
    getAttorneyProfilePreferences()
      .then((preferences) => {
        const states = preferences.venueStates || []
        setAttorneyVenueStates(states)
        setVenueState(preferences.defaultVenueState || states[0] || 'CA')
      })
      .catch(() => {
        setAttorneyVenueStates(['CA'])
        setVenueState('CA')
      })
  }, [])

  async function submit() {
    if (saving) return
    if (!incidentDate) {
      setError('Enter the incident date. The filing deadline runs from it.')
      return
    }
    if (venueState.trim().length !== 2) {
      setError('Choose a venue state.')
      return
    }
    setSaving(true)
    setError(null)
    setMessage(null)
    setCreatedAssessmentId(null)
    try {
      if (template) {
        const cloned = await cloneCaseTemplate({ template, venueState, venueCounty: venueCounty.trim() || undefined, incidentDate })
        setCreatedAssessmentId(cloned.assessmentId)
        setMessage(`${template} template case created. Finish the intake on the web.`)
      } else {
        const created = await createManualIntake({
          claimType,
          venueState,
          venueCounty: venueCounty.trim() || undefined,
          incidentDate,
          narrative: narrative.trim() || undefined,
          notes: notes.trim() || undefined,
          plaintiffFirstName: plaintiffFirstName.trim() || undefined,
          plaintiffLastName: plaintiffLastName.trim() || undefined,
          plaintiffEmail: plaintiffEmail.trim() || undefined,
          plaintiffPhone: plaintiffPhone.trim() || undefined,
          sendInvite: sendInvite && !!plaintiffEmail.trim(),
        })
        const typeLabel = CLAIM_TYPE_OPTIONS.find((o) => o.value === created.claimType)?.label || created.claimType
        setCreatedAssessmentId(created.assessmentId)
        setMessage(
          created.inviteSent
            ? `Case created and invite sent to ${created.plaintiffEmail}.`
            : `Case created: ${typeLabel} in ${created.venueState || venueState}.`,
        )
      }
      try {
        await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      } catch {
        // Haptics are best-effort.
      }
      setNarrative('')
      setNotes('')
      setPlaintiffFirstName('')
      setPlaintiffLastName('')
      setPlaintiffEmail('')
      setPlaintiffPhone('')
    } catch (err: unknown) {
      setError(getApiErrorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.title}>Add manual case</Text>
        <Text style={styles.subtitle}>Create a draft intake from mobile, then finish details and documents as the case develops.</Text>

        {error ? <InlineErrorBanner message={error} onAction={() => setError(null)} actionLabel="Dismiss" /> : null}
        {message ? (
          <View style={styles.successBanner}>
            <Ionicons name="checkmark-circle-outline" size={18} color={colors.success} />
            <View style={styles.successBody}>
              <Text style={styles.successText}>{message}</Text>
              {createdAssessmentId ? (
                <TouchableOpacity onPress={() => void Linking.openURL(webLink(`/edit-assessment/${createdAssessmentId}`))} accessibilityRole="link">
                  <Text style={styles.linkText}>Continue the intake on the web</Text>
                </TouchableOpacity>
              ) : null}
            </View>
          </View>
        ) : null}

        <View style={styles.card}>
          <Text style={styles.label}>Start from</Text>
          <View style={styles.optionWrap}>
            {[null, ...INTAKE_TEMPLATES].map((t) => (
              <TouchableOpacity
                key={t ?? 'blank'}
                style={[styles.optionPill, template === t && styles.optionPillActive]}
                onPress={() => setTemplate(t)}
                activeOpacity={0.85}
              >
                <Text style={[styles.optionText, template === t && styles.optionTextActive]}>{t ? `${t} template` : 'Blank case'}</Text>
              </TouchableOpacity>
            ))}
          </View>
          {template ? <Text style={styles.helperText}>The template sets the case type and pre-fills the intake. Finish it on the web.</Text> : null}

          {!template ? (
            <>
              <Text style={[styles.label, styles.fieldGap]}>Case type</Text>
              <View style={styles.optionWrap}>
                {CLAIM_TYPE_OPTIONS.map((item) => (
                  <TouchableOpacity
                    key={item.value}
                    style={[styles.optionPill, claimType === item.value && styles.optionPillActive]}
                    onPress={() => setClaimType(item.value)}
                    activeOpacity={0.85}
                  >
                    <Text style={[styles.optionText, claimType === item.value && styles.optionTextActive]}>{item.label}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            </>
          ) : null}

          <Text style={[styles.label, styles.fieldGap]}>Incident date</Text>
          <Text style={styles.helperText}>Required. The statute-of-limitations deadline is measured from this date.</Text>
          <TouchableOpacity style={[styles.textInput, styles.dateInput]} onPress={() => setDatePickerOpen(true)} accessibilityRole="button" accessibilityLabel="Incident date">
            <Text style={incidentDate ? styles.dateText : styles.datePlaceholder}>{incidentDate ? formatDateKeyLong(incidentDate) : 'Pick the date of the incident'}</Text>
            <Ionicons name="calendar-outline" size={18} color={colors.primary} />
          </TouchableOpacity>

          <Text style={[styles.label, styles.fieldGap]}>Venue state</Text>
          <Text style={styles.helperText}>Defaulted from the attorney profile. Choose another state only if this case belongs in a different venue.</Text>
          <View style={styles.optionWrap}>
            {venueStates.map((state) => (
              <TouchableOpacity
                key={state}
                style={[
                  styles.statePill,
                  attorneyVenueStates.includes(state) && styles.attorneyStatePill,
                  venueState === state && styles.optionPillActive,
                ]}
                onPress={() => setVenueState(state)}
                activeOpacity={0.85}
              >
                <Text style={[styles.optionText, venueState === state && styles.optionTextActive]}>{state}</Text>
              </TouchableOpacity>
            ))}
          </View>

          <Text style={[styles.label, styles.fieldGap]}>County (optional)</Text>
          <TextInput
            style={styles.textInput}
            value={venueCounty}
            onChangeText={setVenueCounty}
            placeholder="e.g. Los Angeles"
            placeholderTextColor={colors.muted}
          />

          {!template ? (
            <>
              <Text style={[styles.label, styles.fieldGap]}>What happened (optional)</Text>
              <TextInput
                style={styles.notesInput}
                value={narrative}
                onChangeText={setNarrative}
                placeholder="A short incident summary"
                placeholderTextColor={colors.muted}
                multiline
              />
              <Text style={[styles.label, styles.fieldGap]}>Notes</Text>
              <TextInput
                style={styles.notesInput}
                value={notes}
                onChangeText={setNotes}
                placeholder="Referral source or next steps"
                placeholderTextColor={colors.muted}
                multiline
              />
            </>
          ) : null}
        </View>

        {!template ? <View style={styles.card}>
          <Text style={styles.label}>Plaintiff invite</Text>
          <Text style={styles.helperText}>Add contact info and send a secure upload/intake link right after creating the draft case.</Text>
          <View style={styles.nameRow}>
            <TextInput
              style={[styles.textInput, styles.nameInput]}
              value={plaintiffFirstName}
              onChangeText={setPlaintiffFirstName}
              placeholder="First name"
              placeholderTextColor={colors.muted}
            />
            <TextInput
              style={[styles.textInput, styles.nameInput]}
              value={plaintiffLastName}
              onChangeText={setPlaintiffLastName}
              placeholder="Last name"
              placeholderTextColor={colors.muted}
            />
          </View>
          <TextInput
            style={styles.textInput}
            value={plaintiffEmail}
            onChangeText={setPlaintiffEmail}
            placeholder="Plaintiff email"
            placeholderTextColor={colors.muted}
            autoCapitalize="none"
            keyboardType="email-address"
          />
          <TextInput
            style={styles.textInput}
            value={plaintiffPhone}
            onChangeText={setPlaintiffPhone}
            placeholder="Plaintiff phone"
            placeholderTextColor={colors.muted}
            keyboardType="phone-pad"
          />
          <TouchableOpacity
            style={[styles.inviteToggle, sendInvite && styles.inviteToggleOn]}
            onPress={() => setSendInvite((value) => !value)}
            activeOpacity={0.85}
          >
            <Ionicons
              name={sendInvite ? 'checkmark-circle' : 'ellipse-outline'}
              size={20}
              color={sendInvite ? colors.primary : colors.textSecondary}
            />
            <Text style={[styles.inviteToggleText, sendInvite && styles.inviteToggleTextOn]}>
              Send invite email when case is created
            </Text>
          </TouchableOpacity>
        </View> : null}

        <TouchableOpacity style={[styles.primaryButton, saving && styles.primaryButtonDisabled]} onPress={submit} disabled={saving}>
          {saving ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryButtonText}>{template ? `Create from ${template} template` : 'Create case'}</Text>}
        </TouchableOpacity>
        <TouchableOpacity style={styles.secondaryButton} onPress={() => router.push('/(app)/import-cases')}>
          <Text style={styles.secondaryButtonText}>Import cases from a file</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.secondaryButton} onPress={() => router.push('/(app)/(tabs)/inbox')}>
          <Text style={styles.secondaryButtonText}>View cases</Text>
        </TouchableOpacity>
      </ScrollView>
      <CalendarDatePicker
        visible={datePickerOpen}
        value={incidentDate || toDateKey(new Date())}
        onSelect={setIncidentDate}
        onClose={() => setDatePickerOpen(false)}
        title="Incident date"
      />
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
  helperText: { marginTop: 6, fontSize: 14, color: colors.textSecondary, lineHeight: 20 },
  nameRow: { flexDirection: 'row', gap: space.sm, marginTop: space.md },
  nameInput: { flex: 1 },
  textInput: {
    minHeight: 48,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: space.md,
    color: colors.text,
    fontSize: 15,
    backgroundColor: colors.surface,
    marginTop: space.sm,
  },
  inviteToggle: {
    marginTop: space.md,
    minHeight: 46,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    paddingHorizontal: space.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
  },
  inviteToggleOn: { borderColor: colors.primary + '55', backgroundColor: colors.primary + '10' },
  inviteToggleText: { flex: 1, fontSize: 14, fontWeight: '700', color: colors.textSecondary },
  inviteToggleTextOn: { color: colors.primaryDark },
  optionWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginTop: space.sm },
  optionPill: {
    paddingHorizontal: space.md,
    paddingVertical: 10,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  statePill: {
    minWidth: 54,
    alignItems: 'center',
    paddingHorizontal: space.md,
    paddingVertical: 10,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  attorneyStatePill: { borderColor: colors.primary + '55', backgroundColor: colors.primary + '08' },
  optionPillActive: { backgroundColor: colors.primary, borderColor: colors.primary },
  optionText: { fontSize: 14, fontWeight: '700', color: colors.text },
  optionTextActive: { color: '#fff' },
  notesInput: {
    marginTop: space.sm,
    minHeight: 130,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.md,
    color: colors.text,
    fontSize: 15,
    lineHeight: 21,
    textAlignVertical: 'top',
    backgroundColor: colors.surface,
  },
  primaryButton: {
    minHeight: 54,
    borderRadius: radii.lg,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryButtonDisabled: { opacity: 0.55 },
  primaryButtonText: { color: '#fff', fontSize: 16, fontWeight: '800' },
  secondaryButton: {
    marginTop: space.md,
    minHeight: 50,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.card,
  },
  secondaryButtonText: { color: colors.text, fontSize: 15, fontWeight: '800' },
  successBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    padding: space.md,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.success + '55',
    backgroundColor: colors.successMuted,
    marginBottom: space.md,
  },
  successBody: { flex: 1, gap: 4 },
  successText: { fontSize: 14, lineHeight: 20, color: colors.text },
  linkText: { fontSize: 14, fontWeight: '800', color: colors.primary },
  dateInput: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  dateText: { fontSize: 15, color: colors.text },
  datePlaceholder: { fontSize: 15, color: colors.muted },
})
