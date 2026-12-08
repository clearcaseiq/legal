import { useEffect, useMemo, useState } from 'react'
import { StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { getApiErrorMessage, requestEmailVerification } from '../../lib/api'
import {
  ATTORNEY_CASE_TYPES,
  PROFICIENCY_OPTIONS,
  computeProfileStrength,
  toAttorneyCaseType,
  type AttorneyProfileModel,
} from '../../lib/attorneyProfile'
import { formatClaimType } from '../../lib/formatLead'
import { stateName } from '../../lib/usLocations'
import { OptionPickerSheet } from '../OptionPickerSheet'
import { AddChip, Chip, LabeledInput, Notice, Pill, PrimaryButton, ReadOnlyField, SettingsCard, settingsStyles } from '../SettingsUi'
import { colors, radii, space } from '../../theme/tokens'

type Draft = {
  name: string
  bio: string
  specialties: string[]
  languages: string[]
  languageProficiency: Record<string, string>
  yearsExperience: number
  yearsPiExperience: number
}

const toDraft = (p: AttorneyProfileModel): Draft => ({
  name: p.attorney?.name || '',
  bio: p.bio,
  specialties: [...new Set(p.specialties.map(toAttorneyCaseType))],
  languages: [...p.languages],
  languageProficiency: { ...p.languageProficiency },
  yearsExperience: p.yearsExperience,
  yearsPiExperience: p.yearsPiExperience,
})

const clampYears = (text: string, max: number) => Math.min(max, Math.max(0, Math.round(Number(text) || 0)))

export function ProfileOverviewTab({
  profile,
  onSave,
}: {
  profile: AttorneyProfileModel
  onSave: (patch: Partial<AttorneyProfileModel>) => Promise<boolean>
}) {
  const [draft, setDraft] = useState<Draft>(() => toDraft(profile))
  const [saving, setSaving] = useState(false)
  const [justSaved, setJustSaved] = useState(false)
  const [newLanguage, setNewLanguage] = useState<string | null>(null)
  const [newProficiency, setNewProficiency] = useState('professional')
  const [levelFor, setLevelFor] = useState<string | null>(null)
  const [addingFocus, setAddingFocus] = useState(false)
  const [emailNotice, setEmailNotice] = useState<{ ok: boolean; text: string } | null>(null)
  const [sendingEmail, setSendingEmail] = useState(false)

  const serverSnapshot = JSON.stringify(toDraft(profile))
  useEffect(() => {
    setDraft(JSON.parse(serverSnapshot))
  }, [serverSnapshot])
  const dirty = JSON.stringify(draft) !== serverSnapshot

  const strength = useMemo(
    () => computeProfileStrength({ photoUrl: profile.photoUrl, bio: draft.bio, languages: draft.languages, totalSettlements: profile.totalSettlements }),
    [profile.photoUrl, profile.totalSettlements, draft.bio, draft.languages]
  )

  const patch = (fields: Partial<Draft>) => {
    setJustSaved(false)
    setDraft((prev) => ({ ...prev, ...fields }))
  }

  const languages = draft.languages.filter((l) => l.trim())
  const unusedCaseTypes = ATTORNEY_CASE_TYPES.filter((t) => !draft.specialties.includes(t.value))

  const addLanguage = () => {
    const name = (newLanguage || '').trim()
    setNewLanguage(null)
    if (!name || languages.some((l) => l.toLowerCase() === name.toLowerCase())) return
    patch({ languages: [...languages, name], languageProficiency: { ...draft.languageProficiency, [name]: newProficiency } })
    setNewProficiency('professional')
  }

  const removeLanguage = (name: string) => {
    const { [name]: _removed, ...rest } = draft.languageProficiency
    patch({ languages: languages.filter((l) => l !== name), languageProficiency: rest })
  }

  const save = async () => {
    setSaving(true)
    const { name, ...rest } = draft
    const ok = await onSave({ ...rest, attorney: { ...profile.attorney, name } })
    setSaving(false)
    if (ok) setJustSaved(true)
  }

  const resendVerification = async () => {
    setSendingEmail(true)
    setEmailNotice(null)
    try {
      const message = await requestEmailVerification()
      setEmailNotice({ ok: true, text: message || 'Verification email sent. Please check your inbox, including spam.' })
    } catch (err) {
      setEmailNotice({ ok: false, text: getApiErrorMessage(err) || 'We could not send the verification email right now. Please try again shortly.' })
    } finally {
      setSendingEmail(false)
    }
  }

  const levelLabel = (lang: string) => PROFICIENCY_OPTIONS.find((o) => o.value === draft.languageProficiency[lang])?.label

  return (
    <View>
      <SettingsCard
        title="Your Attorney Profile"
        subtitle="Keep your information current so ClearCaseIQ can match you with the right cases."
      >
        <View style={styles.strengthHead}>
          <Text style={styles.strengthLabel}>Profile strength</Text>
          <Text style={styles.strengthValue}>{strength.percent}%</Text>
        </View>
        <View style={styles.meter} accessibilityLabel={`Profile strength ${strength.percent} percent`}>
          {strength.items.map((item, i) => (
            <View key={item.label} style={[styles.segment, i < Math.round((strength.percent / 100) * strength.items.length) && styles.segmentOn]} />
          ))}
        </View>
        {strength.missing.length ? (
          <Text style={[settingsStyles.muted, styles.missing]}>Missing: {strength.missing.map((m) => m.label).join(', ')}</Text>
        ) : null}
      </SettingsCard>

      <SettingsCard icon="briefcase-outline" title="Professional Information" subtitle="Tell us about your experience and the clients you serve.">
        <LabeledInput
          label="Display name"
          value={draft.name}
          onChangeText={(name) => patch({ name })}
          placeholder="Your name as clients should see it"
          maxLength={120}
        />

        <ReadOnlyField
          label="Email address"
          value={profile.attorney?.email || 'Not on file'}
          badge={profile.emailVerified ? <Pill label="Verified" tone="success" icon="checkmark-circle" /> : <Pill label="Pending" tone="warning" icon="time-outline" />}
        />
        {!profile.emailVerified ? (
          <View style={styles.emailBlock}>
            <TouchableOpacity onPress={() => void resendVerification()} disabled={sendingEmail}>
              <Text style={settingsStyles.link}>{sendingEmail ? 'Sending…' : 'Resend verification email'}</Text>
            </TouchableOpacity>
            {emailNotice ? (
              <Text style={[styles.emailNotice, { color: emailNotice.ok ? colors.success : colors.danger }]}>{emailNotice.text}</Text>
            ) : (
              <Text style={settingsStyles.muted}>We emailed you a verification button. Your email shows as verified once you use it.</Text>
            )}
          </View>
        ) : null}

        <View style={settingsStyles.row}>
          <View style={settingsStyles.flex}>
            <LabeledInput
              label="Years practicing law"
              keyboardType="number-pad"
              value={String(draft.yearsExperience)}
              onChangeText={(t) => {
                const next = clampYears(t, 80)
                // The API clamps PI years to years of practice; mirror it so the screen matches what's stored.
                patch({ yearsExperience: next, yearsPiExperience: Math.min(draft.yearsPiExperience, next) })
              }}
            />
          </View>
          <View style={settingsStyles.flex}>
            <LabeledInput
              label="Years handling PI"
              keyboardType="number-pad"
              value={String(draft.yearsPiExperience)}
              onChangeText={(t) => patch({ yearsPiExperience: clampYears(t, draft.yearsExperience) })}
            />
          </View>
        </View>

        <ReadOnlyField
          label="Bar admissions"
          value={stateName(profile.licenseState) || 'Not on file'}
          badge={profile.licenseVerified ? <Pill label="Verified" tone="success" icon="shield-checkmark" /> : null}
        />
        <Text style={[settingsStyles.muted, styles.below]}>Set by license verification.</Text>

        <Text style={styles.sectionLabel}>Languages you speak</Text>
        <View style={settingsStyles.wrap}>
          {languages.map((lang) => (
            <Chip
              key={lang}
              icon="globe-outline"
              label={`${lang} · ${levelLabel(lang) || 'Add level'}`}
              onPress={() => setLevelFor(lang)}
              onRemove={() => removeLanguage(lang)}
            />
          ))}
          {newLanguage === null ? <AddChip label="Add language" onPress={() => setNewLanguage('')} /> : null}
        </View>
        {newLanguage !== null ? (
          <View style={styles.addLanguage}>
            <TextInput
              autoFocus
              value={newLanguage}
              onChangeText={setNewLanguage}
              placeholder="Language"
              placeholderTextColor={colors.muted}
              maxLength={40}
              style={styles.addLanguageInput}
              onSubmitEditing={addLanguage}
            />
            <View style={settingsStyles.wrap}>
              {PROFICIENCY_OPTIONS.map((o) => (
                <Chip key={o.value} label={o.label} selected={newProficiency === o.value} onPress={() => setNewProficiency(o.value)} />
              ))}
            </View>
            <View style={[settingsStyles.row, styles.addLanguageActions]}>
              <TouchableOpacity onPress={() => setNewLanguage(null)}>
                <Text style={settingsStyles.muted}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={addLanguage}>
                <Text style={settingsStyles.link}>Add</Text>
              </TouchableOpacity>
            </View>
          </View>
        ) : null}

        <Text style={styles.sectionLabel}>Practice focus</Text>
        <View style={settingsStyles.wrap}>
          {draft.specialties.map((value) => (
            <Chip
              key={value}
              icon="briefcase-outline"
              label={formatClaimType(value)}
              onRemove={() => patch({ specialties: draft.specialties.filter((s) => s !== value) })}
            />
          ))}
          {unusedCaseTypes.length ? <AddChip label="Add" onPress={() => setAddingFocus(true)} /> : null}
        </View>
      </SettingsCard>

      <SettingsCard icon="person-outline" title="About You" subtitle="Share a short description about your practice.">
        <LabeledInput
          label="Practice description"
          multiline
          value={draft.bio}
          maxLength={2000}
          onChangeText={(bio) => patch({ bio })}
          placeholder="No description yet. A practice description is one of the four things that lift your profile strength."
        />
      </SettingsCard>

      <View style={styles.footer}>
        <Ionicons name="shield-outline" size={16} color={colors.muted} />
        <Text style={[settingsStyles.muted, settingsStyles.flex]}>Your information is secure and only shared with verified case seekers.</Text>
      </View>
      {justSaved && !dirty ? <Notice tone="success" text="Saved" /> : null}
      <PrimaryButton label={saving ? 'Saving…' : 'Save Changes'} onPress={() => void save()} disabled={!dirty} busy={saving} />

      <OptionPickerSheet
        visible={levelFor !== null}
        title={levelFor ? `${levelFor} proficiency` : ''}
        options={PROFICIENCY_OPTIONS}
        selected={levelFor ? [draft.languageProficiency[levelFor] || ''] : []}
        emptyLabel="No level"
        onChange={([value]) => levelFor && patch({ languageProficiency: { ...draft.languageProficiency, [levelFor]: value || '' } })}
        onClose={() => setLevelFor(null)}
      />
      <OptionPickerSheet
        visible={addingFocus}
        title="Add practice focus"
        options={unusedCaseTypes}
        selected={[]}
        onChange={([value]) => value && patch({ specialties: [...draft.specialties, value] })}
        onClose={() => setAddingFocus(false)}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  strengthHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  strengthLabel: { fontSize: 14, fontWeight: '600', color: colors.textSecondary },
  strengthValue: { fontSize: 20, fontWeight: '800', color: colors.success },
  meter: { flexDirection: 'row', gap: 4, marginTop: space.sm },
  segment: { flex: 1, height: 8, borderRadius: 999, backgroundColor: colors.border },
  segmentOn: { backgroundColor: colors.success },
  missing: { marginTop: space.sm },
  emailBlock: { marginTop: -space.sm, marginBottom: space.md, gap: 4 },
  emailNotice: { fontSize: 12 },
  below: { marginTop: -space.sm, marginBottom: space.md },
  sectionLabel: { fontSize: 13, fontWeight: '600', color: colors.textSecondary, marginTop: space.sm, marginBottom: 8 },
  addLanguage: { marginTop: space.md, padding: space.md, borderWidth: 1, borderColor: colors.primary, borderRadius: radii.md, gap: space.sm },
  addLanguageInput: { borderWidth: 1, borderColor: colors.border, borderRadius: radii.sm, paddingHorizontal: space.md, paddingVertical: 8, fontSize: 15, color: colors.text },
  addLanguageActions: { justifyContent: 'flex-end', gap: space.lg },
  footer: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginBottom: space.md },
})
