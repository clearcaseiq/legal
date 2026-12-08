import { useEffect, useMemo, useState } from 'react'
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { phoneError, type AttorneyProfileModel, type FirmLocation, type Jurisdiction } from '../../lib/attorneyProfile'
import { US_STATES, getCountiesForState, stateName } from '../../lib/usLocations'
import { OptionPickerSheet, PickerField } from '../OptionPickerSheet'
import { AddChip, Chip, FieldLabel, LabeledInput, Notice, Pill, PrimaryButton, ReadOnlyField, SettingsCard, settingsStyles } from '../SettingsUi'
import { LicenseCard } from './LicenseCard'
import { colors, radii, space } from '../../theme/tokens'

type CountiesByState = Record<string, string[]>

const STATE_OPTIONS = US_STATES.map((s) => ({ value: s.code, label: s.name }))
const STATE_CODE_OPTIONS = US_STATES.map((s) => ({ value: s.code, label: `${s.code} · ${s.name}` }))

/**
 * Service areas, firm details and bar credentials. Coverage is edited as a state
 * list plus a per-state county map so unticking and re-adding a state brings its
 * counties back instead of silently widening to the whole state.
 */
export function PracticeTab({
  profile,
  saving,
  onSave,
  onProfileChanged,
}: {
  profile: AttorneyProfileModel
  saving: boolean
  onSave: (patch: Partial<AttorneyProfileModel>) => Promise<boolean>
  onProfileChanged: () => void | Promise<void>
}) {
  const [states, setStates] = useState<string[]>(() => profile.jurisdictions.map((j) => j.state))
  const [counties, setCounties] = useState<CountiesByState>(() => Object.fromEntries(profile.jurisdictions.map((j) => [j.state, j.counties])))
  const [firmName, setFirmName] = useState(profile.firmName || '')
  const [firmLocations, setFirmLocations] = useState<FirmLocation[]>(profile.firmLocations)
  const [dirty, setDirty] = useState(false)
  const [statesOpen, setStatesOpen] = useState(false)
  const [countiesFor, setCountiesFor] = useState<string | null>(null)
  const [officeStateFor, setOfficeStateFor] = useState<number | null>(null)

  useEffect(() => {
    if (dirty) return
    setStates(profile.jurisdictions.map((j) => j.state))
    setCounties(Object.fromEntries(profile.jurisdictions.map((j) => [j.state, j.counties])))
    setFirmName(profile.firmName || '')
    setFirmLocations(profile.firmLocations)
  }, [dirty, profile])

  // Members of a firm see firm details but manage them from the Firm Dashboard.
  const belongsToFirm = Boolean(profile.lawFirmId)
  const citiesByState = useMemo(
    () => Object.fromEntries(profile.jurisdictions.map((j) => [j.state, j.cities])) as Record<string, string[]>,
    [profile.jurisdictions]
  )

  const editFirmLocation = (index: number, patch: Partial<FirmLocation>) => {
    setDirty(true)
    setFirmLocations((cur) => cur.map((l, i) => (i === index ? { ...l, ...patch } : l)))
  }

  const save = async () => {
    const jurisdictions: Jurisdiction[] = states.map((state) => ({ state, counties: counties[state] ?? [], cities: citiesByState[state] ?? [] }))
    const ok = await onSave({ jurisdictions, firmName: firmName.trim() || null, firmLocations })
    if (ok) setDirty(false)
  }

  const licenseStateName = stateName(profile.licenseState)
  const phoneInvalid = firmLocations.some((l) => phoneError(l.phone))

  return (
    <View>
      <SettingsCard icon="location-outline" title="Service Areas" subtitle="Cases are routed to you from these places. A state with no counties chosen means the whole state.">
        <PickerField
          label="States"
          value={states.map((s) => stateName(s)).join(', ')}
          placeholder="No states selected"
          onPress={() => setStatesOpen(true)}
        />
        {states.length === 0 ? (
          <Notice tone="danger" text="With no states selected, no cases will be routed to you." />
        ) : profile.licenseState && states.some((s) => s !== profile.licenseState) ? (
          <Notice tone="warning" text={`The license on file is for ${licenseStateName}. Only serve states where you are admitted to practice.`} />
        ) : null}

        {states.length ? <FieldLabel>Counties</FieldLabel> : null}
        {states.map((state) => {
          const chosen = counties[state] ?? []
          return (
            <TouchableOpacity key={state} style={styles.countyRow} onPress={() => setCountiesFor(state)}>
              <View style={settingsStyles.flex}>
                <Text style={styles.countyState}>{stateName(state)}</Text>
                <Text style={settingsStyles.muted} numberOfLines={2}>
                  {chosen.length ? chosen.join(', ') : 'Whole state'}
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={18} color={colors.muted} />
            </TouchableOpacity>
          )
        })}
      </SettingsCard>

      <SettingsCard
        icon="business-outline"
        title="Firm Information"
        subtitle={belongsToFirm ? 'Managed by your firm. Update these from the Firm Dashboard.' : 'Your firm name and the offices clients can visit.'}
      >
        {belongsToFirm ? (
          <>
            <ReadOnlyField label="Firm Name" value={firmName || 'Not provided'} />
            <FieldLabel>Office Locations</FieldLabel>
            {firmLocations.length ? (
              firmLocations.map((l, i) => (
                <View key={i} style={styles.officeReadOnly}>
                  <Text style={styles.officeLine}>{l.address}</Text>
                  <Text style={settingsStyles.muted}>
                    {l.city}, {l.state} {l.zip}
                  </Text>
                  {l.phone ? <Text style={settingsStyles.muted}>Phone: {l.phone}</Text> : null}
                </View>
              ))
            ) : (
              <Text style={settingsStyles.muted}>No offices added</Text>
            )}
          </>
        ) : (
          <>
            <LabeledInput
              label="Firm Name"
              value={firmName}
              onChangeText={(t) => {
                setDirty(true)
                setFirmName(t)
              }}
              placeholder="Enter firm name"
              maxLength={160}
            />
            <FieldLabel>Office Locations</FieldLabel>
            {firmLocations.map((l, i) => (
              <View key={i} style={styles.office}>
                <View style={styles.officeHead}>
                  <Text style={styles.officeTitle}>Office {i + 1}</Text>
                  <TouchableOpacity
                    onPress={() => {
                      setDirty(true)
                      setFirmLocations((cur) => cur.filter((_, idx) => idx !== i))
                    }}
                    accessibilityLabel={`Remove office ${i + 1}`}
                    hitSlop={8}
                  >
                    <Ionicons name="trash-outline" size={18} color={colors.danger} />
                  </TouchableOpacity>
                </View>
                <LabeledInput label="Street address" value={l.address || ''} onChangeText={(address) => editFirmLocation(i, { address })} maxLength={200} />
                <View style={settingsStyles.row}>
                  <View style={settingsStyles.flex}>
                    <LabeledInput label="City" value={l.city || ''} onChangeText={(city) => editFirmLocation(i, { city })} maxLength={100} />
                  </View>
                  <View style={styles.narrow}>
                    <PickerField label="State" value={l.state || ''} placeholder="State" onPress={() => setOfficeStateFor(i)} />
                  </View>
                </View>
                <View style={settingsStyles.row}>
                  <View style={styles.narrow}>
                    <LabeledInput label="ZIP" value={l.zip || ''} onChangeText={(zip) => editFirmLocation(i, { zip })} maxLength={10} keyboardType="number-pad" />
                  </View>
                  <View style={settingsStyles.flex}>
                    <LabeledInput
                      label="Phone"
                      value={l.phone || ''}
                      onChangeText={(phone) => editFirmLocation(i, { phone })}
                      keyboardType="phone-pad"
                      error={phoneError(l.phone)}
                    />
                  </View>
                </View>
              </View>
            ))}
            <AddChip
              label="Add office"
              onPress={() => {
                setDirty(true)
                setFirmLocations((cur) => [...cur, { address: '', city: '', state: '', zip: '', phone: '' }])
              }}
            />
          </>
        )}

        <View style={settingsStyles.sectionGap}>
          <ReadOnlyField
            label="Bar Admissions"
            value={licenseStateName || 'Not on file'}
            badge={profile.licenseVerified ? <Pill label="Verified" tone="success" icon="shield-checkmark" /> : null}
          />
          <Text style={[settingsStyles.muted, styles.below]}>Set by license verification below.</Text>
        </View>
      </SettingsCard>

      <PrimaryButton label={saving ? 'Saving…' : 'Save Changes'} onPress={() => void save()} disabled={!dirty || phoneInvalid} busy={saving} />

      <View style={settingsStyles.sectionGap}>
        <LicenseCard onVerified={onProfileChanged} />
      </View>

      <OptionPickerSheet
        visible={statesOpen}
        title="States"
        options={STATE_OPTIONS}
        selected={states}
        multiple
        onChange={(next) => {
          setDirty(true)
          setStates(next)
        }}
        onClose={() => setStatesOpen(false)}
      />
      <OptionPickerSheet
        visible={countiesFor !== null}
        title={countiesFor ? `${stateName(countiesFor)} counties` : ''}
        options={(countiesFor ? getCountiesForState(countiesFor) : []).map((c) => ({ value: c, label: c }))}
        selected={countiesFor ? counties[countiesFor] ?? [] : []}
        multiple
        searchable
        onChange={(next) => {
          if (!countiesFor) return
          setDirty(true)
          setCounties((cur) => ({ ...cur, [countiesFor]: next }))
        }}
        onClose={() => setCountiesFor(null)}
      />
      <OptionPickerSheet
        visible={officeStateFor !== null}
        title="Office state"
        options={STATE_CODE_OPTIONS}
        selected={officeStateFor !== null ? [firmLocations[officeStateFor]?.state || ''] : []}
        onChange={([state]) => officeStateFor !== null && editFirmLocation(officeStateFor, { state: state || '' })}
        onClose={() => setOfficeStateFor(null)}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  countyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingVertical: space.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  countyState: { fontSize: 15, fontWeight: '600', color: colors.text },
  office: { borderWidth: 1, borderColor: colors.border, borderRadius: radii.md, padding: space.md, marginBottom: space.md },
  officeHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: space.sm },
  officeTitle: { fontSize: 14, fontWeight: '700', color: colors.text },
  officeReadOnly: { backgroundColor: colors.surface, borderRadius: radii.md, padding: space.md, marginBottom: space.sm },
  officeLine: { fontSize: 14, color: colors.text },
  narrow: { width: 110 },
  below: { marginTop: -space.sm },
})
