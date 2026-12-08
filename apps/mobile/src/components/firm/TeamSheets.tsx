import { useEffect, useMemo, useState } from 'react'
import { Alert, Text, View } from 'react-native'
import {
  removeFirmMember,
  updateFirmAttorney,
  updateFirmMember,
  updateFirmOffice,
  updateFirmRolePermissions,
  updateFirmTeam,
  type FirmAttorneyRow,
  type FirmMemberRow,
  type FirmOffice,
  type FirmTeam,
} from '../../lib/firmApi'
import { getApiErrorMessage } from '../../lib/api'
import { ATTORNEY_CASE_TYPES, phoneError, toAttorneyCaseType } from '../../lib/attorneyProfile'
import { getCountiesForState, stateName, US_STATES } from '../../lib/usLocations'
import {
  buildAttorneyJurisdictions,
  FIRM_ROLES,
  formatRole,
  humanizePermission,
  isLockedCell,
  isPermActive,
  NAME_MAX,
  overridesPayload,
  parseMemberOverrides,
  PERMISSION_DESCRIPTIONS,
  readAttorneyCounties,
  splitAttorneyName,
  TEAM_TYPES,
  togglePermOverride,
  type CountiesByState,
  type OverrideDraft,
} from '../../lib/firmDashboard'
import { OptionPickerSheet, PickerField } from '../OptionPickerSheet'
import { LabeledInput, Notice, Pill, PrimaryButton } from '../SettingsUi'
import { CheckRow, FirmSheet, GroupLabel, TextAction, firmStyles } from './FirmUi'

const STATE_OPTIONS = US_STATES.map((s) => ({ value: s.code, label: `${s.code} · ${s.name}` }))

type PermissionGroup = { label: string; permissions: string[] }

// ---- Specialties + coverage (shared by add and edit attorney) ------------------------

export type AttorneyForm = {
  firstName: string
  middleName: string
  lastName: string
  specialties: string[]
  jurisdictions: string[]
  counties: CountiesByState
}

export function SpecialtyPicker({ value, onChange }: { value: string[]; onChange: (next: string[]) => void }) {
  const all = value.length === ATTORNEY_CASE_TYPES.length
  return (
    <View style={firmStyles.gap}>
      <View style={firmStyles.rowBetween}>
        <GroupLabel>Specialties *</GroupLabel>
        <TextAction label={all ? 'Clear all' : 'Select all'} onPress={() => onChange(all ? [] : ATTORNEY_CASE_TYPES.map((t) => t.value))} />
      </View>
      {ATTORNEY_CASE_TYPES.map((t) => (
        <CheckRow
          key={t.value}
          label={t.label}
          checked={value.includes(t.value)}
          onToggle={() => onChange(value.includes(t.value) ? value.filter((v) => v !== t.value) : [...value, t.value])}
        />
      ))}
    </View>
  )
}

export function CoverageEditor({
  states,
  counties,
  onChange,
}: {
  states: string[]
  counties: CountiesByState
  onChange: (next: { states: string[]; counties: CountiesByState }) => void
}) {
  const [statePicker, setStatePicker] = useState(false)
  const [countyFor, setCountyFor] = useState<string | null>(null)

  return (
    <View>
      <PickerField
        label={`Jurisdictions (States) * (${states.length} selected)`}
        value={states.map((s) => stateName(s) || s).join(', ')}
        placeholder="Select states"
        onPress={() => setStatePicker(true)}
      />
      {states.length ? <GroupLabel>Counties (optional — leave a state open to cover all of it)</GroupLabel> : null}
      {states.map((s) => (
        <PickerField
          key={s}
          label={stateName(s) || s}
          value={(counties[s] || []).join(', ')}
          placeholder="Whole state"
          onPress={() => setCountyFor(s)}
          disabled={getCountiesForState(s).length === 0}
        />
      ))}
      <OptionPickerSheet
        visible={statePicker}
        title="States"
        options={STATE_OPTIONS}
        selected={states}
        multiple
        onChange={(next) => {
          const kept = Object.fromEntries(Object.entries(counties).filter(([k]) => next.includes(k)))
          onChange({ states: next, counties: kept })
        }}
        onClose={() => setStatePicker(false)}
      />
      <OptionPickerSheet
        visible={countyFor !== null}
        title={countyFor ? `${stateName(countyFor)} counties` : 'Counties'}
        options={countyFor ? getCountiesForState(countyFor).map((c) => ({ value: c, label: c })) : []}
        selected={countyFor ? counties[countyFor] || [] : []}
        multiple
        onChange={(next) => countyFor && onChange({ states, counties: { ...counties, [countyFor]: next } })}
        onClose={() => setCountyFor(null)}
      />
    </View>
  )
}

export function attorneyFormError(form: Pick<AttorneyForm, 'specialties' | 'jurisdictions'>): string | null {
  if (form.specialties.length === 0) return 'Please select at least one specialty.'
  if (form.jurisdictions.length === 0) return 'Please select at least one jurisdiction.'
  return null
}

export function EditAttorneySheet({ attorney, onClose, onSaved }: { attorney: FirmAttorneyRow | null; onClose: () => void; onSaved: () => Promise<void> }) {
  const [form, setForm] = useState<AttorneyForm>({ firstName: '', middleName: '', lastName: '', specialties: [], jurisdictions: [], counties: {} })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!attorney) return
    setError(null)
    setForm({
      ...splitAttorneyName(attorney.name),
      specialties: Array.isArray(attorney.specialties) ? [...new Set(attorney.specialties.map(toAttorneyCaseType))] : [],
      jurisdictions: Array.isArray(attorney.jurisdictions) ? attorney.jurisdictions.map((j) => j.state) : [],
      counties: readAttorneyCounties(attorney.jurisdictions),
    })
  }, [attorney])

  const save = async () => {
    if (!attorney) return
    const problem = attorneyFormError(form)
    if (problem) return setError(problem)
    setSaving(true)
    setError(null)
    try {
      await updateFirmAttorney(attorney.id, {
        firstName: form.firstName.trim() || undefined,
        middleName: form.middleName.trim() || undefined,
        lastName: form.lastName.trim() || undefined,
        specialties: form.specialties,
        venues: form.jurisdictions,
        jurisdictions: buildAttorneyJurisdictions(form.jurisdictions, form.counties),
      })
      await onSaved()
      onClose()
    } catch (err) {
      setError(getApiErrorMessage(err) || 'Failed to update attorney.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <FirmSheet visible={attorney !== null} title="Edit attorney" onClose={onClose} footer={<PrimaryButton label="Save changes" onPress={() => void save()} busy={saving} />}>
      <LabeledInput label="First name" value={form.firstName} maxLength={NAME_MAX} onChangeText={(v) => setForm({ ...form, firstName: v })} />
      <LabeledInput label="Middle name" value={form.middleName} maxLength={NAME_MAX} onChangeText={(v) => setForm({ ...form, middleName: v })} />
      <LabeledInput label="Last name" value={form.lastName} maxLength={NAME_MAX} onChangeText={(v) => setForm({ ...form, lastName: v })} />
      <SpecialtyPicker value={form.specialties} onChange={(specialties) => setForm({ ...form, specialties })} />
      <CoverageEditor states={form.jurisdictions} counties={form.counties} onChange={({ states, counties }) => setForm({ ...form, jurisdictions: states, counties })} />
      {error ? <Notice tone="danger" text={error} /> : null}
    </FirmSheet>
  )
}

export function EditStaffSheet({ member, onClose, onSaved }: { member: FirmMemberRow | null; onClose: () => void; onSaved: () => Promise<void> }) {
  const [form, setForm] = useState({ firstName: '', lastName: '', title: '', phone: '' })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!member) return
    setError(null)
    setForm({ firstName: member.user?.firstName || '', lastName: member.user?.lastName || '', title: member.title || '', phone: member.user?.phone || '' })
  }, [member])

  const save = async () => {
    if (!member) return
    if (!form.firstName.trim() || !form.lastName.trim()) return setError('First and last name are required.')
    const bad = phoneError(form.phone)
    if (bad) return setError(bad)
    setSaving(true)
    setError(null)
    try {
      await updateFirmMember(member.id, {
        firstName: form.firstName.trim(),
        lastName: form.lastName.trim(),
        title: form.title.trim() || null,
        phone: form.phone.trim() || null,
      })
      await onSaved()
      onClose()
    } catch (err) {
      setError(getApiErrorMessage(err) || 'Failed to update profile.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <FirmSheet visible={member !== null} title="Edit profile" subtitle={`Email: ${member?.user?.email || '—'}`} onClose={onClose} footer={<PrimaryButton label="Save changes" onPress={() => void save()} busy={saving} />}>
      <LabeledInput label="First name" value={form.firstName} maxLength={NAME_MAX} onChangeText={(v) => setForm({ ...form, firstName: v })} />
      <LabeledInput label="Last name" value={form.lastName} maxLength={NAME_MAX} onChangeText={(v) => setForm({ ...form, lastName: v })} />
      <LabeledInput label="Title" placeholder="e.g. Senior Paralegal" value={form.title} maxLength={NAME_MAX} onChangeText={(v) => setForm({ ...form, title: v })} />
      <LabeledInput label="Phone (optional)" keyboardType="phone-pad" value={form.phone} onChangeText={(v) => setForm({ ...form, phone: v })} />
      {error ? <Notice tone="danger" text={error} /> : null}
    </FirmSheet>
  )
}

export function MemberSheet({
  member,
  roleCapabilities,
  permissionGroups,
  canManageMembership,
  onClose,
  onSaved,
}: {
  member: FirmMemberRow | null
  roleCapabilities: Record<string, string[]>
  permissionGroups: PermissionGroup[]
  canManageMembership: boolean
  onClose: () => void
  onSaved: () => Promise<void>
}) {
  const [role, setRole] = useState('')
  const [title, setTitle] = useState('')
  const [draft, setDraft] = useState<OverrideDraft>({ grant: [], revoke: [] })
  const [rolePicker, setRolePicker] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!member) return
    setRole(member.role || 'intake_specialist')
    setTitle(member.title || '')
    setDraft(parseMemberOverrides(member.permissions))
    setError(null)
  }, [member])

  const defaults = useMemo(() => roleCapabilities[role] || [], [roleCapabilities, role])
  const isAdmin = role === 'firm_admin'

  const run = async (fn: () => Promise<void>, fail: string) => {
    setSaving(true)
    setError(null)
    try {
      await fn()
      await onSaved()
      onClose()
    } catch (err) {
      setError(getApiErrorMessage(err) || fail)
    } finally {
      setSaving(false)
    }
  }

  const save = () =>
    member &&
    void run(
      () => updateFirmMember(member.id, { role, title: title.trim() || null, permissions: overridesPayload(role, defaults, draft) }),
      'Failed to update member.'
    )

  const setStatus = (status: 'active' | 'suspended') =>
    member && void run(() => updateFirmMember(member.id, { status }), `Failed to ${status === 'suspended' ? 'suspend' : 'reactivate'} member.`)

  const confirmRemove = () =>
    member &&
    Alert.alert('Remove from firm?', 'They lose access to the firm workspace.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Yes, remove', style: 'destructive', onPress: () => void run(() => removeFirmMember(member.id), 'Failed to remove member.') },
    ])

  const status = member?.status || 'active'

  return (
    <FirmSheet
      visible={member !== null}
      title="Manage member"
      subtitle={member?.user?.email || member?.attorney?.email || '—'}
      onClose={onClose}
      footer={<PrimaryButton label="Save changes" onPress={save} busy={saving} />}
    >
      <PickerField label="Role" value={formatRole(role)} onPress={() => setRolePicker(true)} />
      <Text style={firmStyles.small}>This role determines the base set of permissions for this user.</Text>
      <LabeledInput label="Title (optional)" placeholder="e.g. Senior Paralegal" value={title} maxLength={120} onChangeText={setTitle} />

      <View style={firmStyles.rowBetween}>
        <GroupLabel>Assign permissions</GroupLabel>
        {!isAdmin && (draft.grant.length > 0 || draft.revoke.length > 0) ? <TextAction label="Reset to role defaults" onPress={() => setDraft({ grant: [], revoke: [] })} /> : null}
      </View>
      {isAdmin ? (
        <Notice tone="info" text="Firm admins always have every permission. Choose another role to customize this person's access." />
      ) : (
        <>
          <Text style={firmStyles.small}>The role's permissions start checked. Uncheck one to take it away from this person only, or check any other to add it.</Text>
          {permissionGroups.map((group) => (
            <View key={group.label} style={firmStyles.gap}>
              <GroupLabel>{group.label}</GroupLabel>
              {group.permissions.map((perm) => {
                const roleDefault = defaults.includes(perm)
                const active = isPermActive(perm, defaults, draft)
                const badge = roleDefault && active ? <Pill label="Role" tone="brand" /> : roleDefault ? <Pill label="Removed" tone="danger" /> : active ? <Pill label="Added" tone="warning" /> : null
                return (
                  <CheckRow
                    key={perm}
                    label={humanizePermission(perm)}
                    detail={PERMISSION_DESCRIPTIONS[perm]}
                    checked={active}
                    badge={badge}
                    onToggle={() => setDraft((d) => togglePermOverride(perm, defaults, d))}
                  />
                )
              })}
            </View>
          ))}
        </>
      )}

      {canManageMembership ? (
        <View style={firmStyles.gap}>
          <GroupLabel>Account controls</GroupLabel>
          {status === 'active' ? <PrimaryButton label="Suspend access" icon="ban-outline" tone="secondary" onPress={() => setStatus('suspended')} disabled={saving} /> : null}
          {status === 'suspended' ? <PrimaryButton label="Reactivate" icon="checkmark-circle-outline" tone="secondary" onPress={() => setStatus('active')} disabled={saving} /> : null}
          <PrimaryButton label="Remove from firm" icon="trash-outline" tone="danger" onPress={confirmRemove} disabled={saving} />
        </View>
      ) : null}
      {error ? <Notice tone="danger" text={error} /> : null}

      <OptionPickerSheet
        visible={rolePicker}
        title="Role"
        options={FIRM_ROLES.map((r) => ({ value: r.value, label: r.label }))}
        selected={[role]}
        onChange={(v) => v[0] && setRole(v[0])}
        onClose={() => setRolePicker(false)}
      />
    </FirmSheet>
  )
}

export function RoleSheet({
  role,
  current,
  permissionGroups,
  onClose,
  onSaved,
}: {
  role: string | null
  current: string[]
  permissionGroups: PermissionGroup[]
  onClose: () => void
  onSaved: () => Promise<void>
}) {
  const [perms, setPerms] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (role) {
      setPerms([...current])
      setError(null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [role])

  const save = async () => {
    if (!role) return
    setSaving(true)
    setError(null)
    try {
      await updateFirmRolePermissions(role, perms)
      await onSaved()
      onClose()
    } catch (err) {
      setError(getApiErrorMessage(err) || 'Failed to update permissions.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <FirmSheet
      visible={role !== null}
      title={`${formatRole(role)} permissions`}
      subtitle={`Check what this role can do across the firm. ${perms.length} permission${perms.length === 1 ? '' : 's'} selected.`}
      onClose={onClose}
      footer={<PrimaryButton label="Save changes" onPress={() => void save()} busy={saving} />}
    >
      {permissionGroups.map((group) => (
        <View key={group.label} style={firmStyles.gap}>
          <GroupLabel>{group.label}</GroupLabel>
          {group.permissions.map((perm) => {
            const locked = role ? isLockedCell(role, perm) : false
            return (
              <CheckRow
                key={perm}
                label={humanizePermission(perm)}
                detail={PERMISSION_DESCRIPTIONS[perm]}
                checked={perms.includes(perm)}
                disabled={locked}
                badge={locked ? <Pill label="Required" /> : null}
                onToggle={() => setPerms((prev) => (prev.includes(perm) ? prev.filter((p) => p !== perm) : [...prev, perm]))}
              />
            )
          })}
        </View>
      ))}
      {error ? <Notice tone="danger" text={error} /> : null}
    </FirmSheet>
  )
}

export function EditOfficeSheet({ office, onClose, onSaved }: { office: FirmOffice | null; onClose: () => void; onSaved: () => Promise<void> }) {
  const [form, setForm] = useState({ name: '', city: '', state: '', address: '', phone: '', capacity: '' })
  const [statePicker, setStatePicker] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!office) return
    setError(null)
    setForm({
      name: office.name || '',
      city: office.city || '',
      state: office.state || '',
      address: office.address || '',
      phone: office.phone || '',
      capacity: office.capacity != null ? String(office.capacity) : '',
    })
  }, [office])

  const save = async () => {
    if (!office) return
    if (!form.name.trim()) return setError('Office name is required.')
    const bad = phoneError(form.phone)
    if (bad) return setError(bad)
    setSaving(true)
    setError(null)
    try {
      await updateFirmOffice(office.id, {
        name: form.name.trim(),
        city: form.city.trim() || undefined,
        state: form.state.trim() || undefined,
        address: form.address.trim() || undefined,
        phone: form.phone.trim() || undefined,
        capacity: form.capacity !== '' ? Number(form.capacity) : undefined,
      })
      await onSaved()
      onClose()
    } catch (err) {
      setError(getApiErrorMessage(err) || 'Failed to update office.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <FirmSheet visible={office !== null} title="Edit office" onClose={onClose} footer={<PrimaryButton label="Save changes" onPress={() => void save()} busy={saving} />}>
      <LabeledInput label="Office name" value={form.name} maxLength={NAME_MAX} onChangeText={(v) => setForm({ ...form, name: v })} />
      <LabeledInput label="City" value={form.city} maxLength={NAME_MAX} onChangeText={(v) => setForm({ ...form, city: v })} />
      <PickerField label="State" value={form.state} placeholder="State" onPress={() => setStatePicker(true)} />
      <LabeledInput label="Address (optional)" value={form.address} onChangeText={(v) => setForm({ ...form, address: v })} />
      <LabeledInput label="Phone (optional)" keyboardType="phone-pad" value={form.phone} onChangeText={(v) => setForm({ ...form, phone: v })} />
      <LabeledInput label="Capacity" keyboardType="number-pad" value={form.capacity} onChangeText={(v) => setForm({ ...form, capacity: v.replace(/[^\d]/g, '') })} />
      {error ? <Notice tone="danger" text={error} /> : null}
      <OptionPickerSheet
        visible={statePicker}
        title="State"
        options={STATE_OPTIONS}
        selected={form.state ? [form.state] : []}
        emptyLabel="No state"
        onChange={(v) => setForm({ ...form, state: v[0] || '' })}
        onClose={() => setStatePicker(false)}
      />
    </FirmSheet>
  )
}

export function EditTeamSheet({ team, offices, onClose, onSaved }: { team: FirmTeam | null; offices: FirmOffice[]; onClose: () => void; onSaved: () => Promise<void> }) {
  const [form, setForm] = useState({ name: '', teamType: 'case_team', officeId: '' })
  const [picker, setPicker] = useState<'type' | 'office' | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!team) return
    setError(null)
    setForm({ name: team.name || '', teamType: team.teamType || 'case_team', officeId: team.office?.id || '' })
  }, [team])

  const save = async () => {
    if (!team) return
    if (!form.name.trim()) return setError('Team name is required.')
    setSaving(true)
    setError(null)
    try {
      await updateFirmTeam(team.id, { name: form.name.trim(), teamType: form.teamType, officeId: form.officeId || null })
      await onSaved()
      onClose()
    } catch (err) {
      setError(getApiErrorMessage(err) || 'Failed to update team.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <FirmSheet visible={team !== null} title="Edit team" onClose={onClose} footer={<PrimaryButton label="Save changes" onPress={() => void save()} busy={saving} />}>
      <LabeledInput label="Team name" value={form.name} maxLength={NAME_MAX} onChangeText={(v) => setForm({ ...form, name: v })} />
      <PickerField label="Type" value={TEAM_TYPES.find((t) => t.value === form.teamType)?.label || formatRole(form.teamType)} onPress={() => setPicker('type')} />
      <PickerField label="Office" value={offices.find((o) => o.id === form.officeId)?.name || 'No office (firm-wide)'} onPress={() => setPicker('office')} />
      {error ? <Notice tone="danger" text={error} /> : null}
      <OptionPickerSheet
        visible={picker === 'type'}
        title="Team type"
        options={TEAM_TYPES}
        selected={[form.teamType]}
        onChange={(v) => v[0] && setForm({ ...form, teamType: v[0] })}
        onClose={() => setPicker(null)}
      />
      <OptionPickerSheet
        visible={picker === 'office'}
        title="Office"
        options={offices.map((o) => ({ value: o.id, label: o.name }))}
        selected={form.officeId ? [form.officeId] : []}
        emptyLabel="No office (firm-wide)"
        onChange={(v) => setForm({ ...form, officeId: v[0] || '' })}
        onClose={() => setPicker(null)}
      />
    </FirmSheet>
  )
}
