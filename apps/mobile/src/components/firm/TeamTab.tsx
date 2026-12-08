import { useEffect, useMemo, useState } from 'react'
import { Alert, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import {
  addFirmAttorney,
  addFirmMember,
  addFirmOffice,
  addFirmTeam,
  addFirmTeamMember,
  removeFirmMember,
  removeFirmOffice,
  removeFirmTeam,
  removeFirmTeamMember,
  resendFirmMemberInvite,
  updateFirmMember,
  updateFirmRolePermissions,
  type FirmAttorneyRow,
  type FirmMemberRow,
  type FirmOffice,
  type FirmTeam,
} from '../../lib/firmApi'
import { getApiErrorMessage } from '../../lib/api'
import { formatClaimType } from '../../lib/formatLead'
import { US_STATES } from '../../lib/usLocations'
import {
  buildAttorneyJurisdictions,
  buildRoleMatrix,
  canManageMembershipOf,
  EMAIL_MAX,
  FIRM_ROLES,
  filterPeople,
  formatRole,
  humanizePermission,
  isLockedCell,
  isValidEmail,
  memberDisplayName,
  NAME_MAX,
  overrideBadge,
  parseCapacity,
  PERMISSION_DESCRIPTIONS,
  TEAM_TYPES,
  teamsByMember,
  type CountiesByState,
} from '../../lib/firmDashboard'
import { OptionPickerSheet, PickerField } from '../OptionPickerSheet'
import { LabeledInput, Notice, Pill, PrimaryButton, SegmentedTabs, SettingsCard } from '../SettingsUi'
import { CoverageEditor, EditAttorneySheet, EditOfficeSheet, EditStaffSheet, EditTeamSheet, MemberSheet, RoleSheet, SpecialtyPicker, attorneyFormError } from './TeamSheets'
import { Divider, GroupLabel, IconAction, ListRow, TextAction, firmStyles } from './FirmUi'
import type { FirmTabProps, PeopleFilter } from './firmContext'
import { colors, radii, space } from '../../theme/tokens'

const STATE_OPTIONS = US_STATES.map((s) => ({ value: s.code, label: `${s.code} · ${s.name}` }))
const EMPTY_ATTORNEY = { firstName: '', middleName: '', lastName: '', email: '', specialties: [] as string[], jurisdictions: [] as string[], counties: {} as CountiesByState, officeId: '' }
const EMPTY_STAFF = { firstName: '', lastName: '', email: '', role: 'case_manager', title: '', officeId: '' }

type Picker =
  | { kind: 'memberOffice'; memberId: string; current: string }
  | { kind: 'newStaffRole' }
  | { kind: 'newStaffOffice' }
  | { kind: 'newAttorneyOffice' }
  | { kind: 'newOfficeState' }
  | { kind: 'newTeamType' }
  | { kind: 'newTeamOffice' }
  | { kind: 'teamMember'; teamId: string }
  | null

export function TeamTab({
  data,
  abilities,
  refresh,
  peopleFilter,
  setPeopleFilter,
  pendingOpen,
  onPendingConsumed,
}: FirmTabProps & {
  peopleFilter: PeopleFilter
  setPeopleFilter: (f: PeopleFilter) => void
  pendingOpen: { attorneyId: string } | null
  onPendingConsumed: () => void
}) {
  const members = data.members || []
  const attorneys = data.attorneys || []
  const offices = data.offices || []
  const teams = data.teams || []
  const workspace = data.workspace
  const { canManageUsers } = abilities
  const attorneyById = useMemo(() => new Map(attorneys.map((a) => [a.id, a])), [attorneys])
  const teamNames = useMemo(() => teamsByMember(teams), [teams])
  const people = useMemo(() => filterPeople(members, peopleFilter), [members, peopleFilter])
  const matrix = useMemo(() => buildRoleMatrix(workspace?.roleCapabilities), [workspace?.roleCapabilities])

  const [picker, setPicker] = useState<Picker>(null)
  const [rowBusy, setRowBusy] = useState<string | null>(null)
  const [rowError, setRowError] = useState<string | null>(null)
  const [memberMsg, setMemberMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null)

  const [editingMember, setEditingMember] = useState<FirmMemberRow | null>(null)
  const [editingStaff, setEditingStaff] = useState<FirmMemberRow | null>(null)
  const [editingAttorney, setEditingAttorney] = useState<FirmAttorneyRow | null>(null)
  const [editingOffice, setEditingOffice] = useState<FirmOffice | null>(null)
  const [editingTeam, setEditingTeam] = useState<FirmTeam | null>(null)
  const [editingRole, setEditingRole] = useState<string | null>(null)

  const [addType, setAddType] = useState<'attorney' | 'staff'>('attorney')
  const [newAttorney, setNewAttorney] = useState(EMPTY_ATTORNEY)
  const [newStaff, setNewStaff] = useState(EMPTY_STAFF)
  const [adding, setAdding] = useState(false)
  const [addMsg, setAddMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null)

  const [newOffice, setNewOffice] = useState({ name: '', city: '', state: '', capacity: '' })
  const [officeBusy, setOfficeBusy] = useState(false)
  const [officeMsg, setOfficeMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null)
  const [newTeam, setNewTeam] = useState({ name: '', teamType: 'case_team', officeId: '' })
  const [teamBusy, setTeamBusy] = useState(false)
  const [teamMsg, setTeamMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null)
  const [teamOfficeError, setTeamOfficeError] = useState<string | null>(null)
  const [manageTeamId, setManageTeamId] = useState<string | null>(null)
  const [teamPick, setTeamPick] = useState<{ firmMemberId: string; role: 'lead' | 'member' }>({ firmMemberId: '', role: 'member' })
  const [teamMemberBusy, setTeamMemberBusy] = useState(false)
  const [teamMemberError, setTeamMemberError] = useState<string | null>(null)

  const [showMatrix, setShowMatrix] = useState(true)
  const [expandedRole, setExpandedRole] = useState<string | null>(null)
  const [savingCell, setSavingCell] = useState<string | null>(null)
  const [matrixError, setMatrixError] = useState<string | null>(null)

  // Overview's attorney performance row opens that attorney's member panel here.
  useEffect(() => {
    if (!pendingOpen) return
    const mem = members.find((m) => m.attorney?.id === pendingOpen.attorneyId)
    if (mem) setEditingMember(mem)
    else {
      const att = attorneyById.get(pendingOpen.attorneyId)
      if (att) setEditingAttorney(att)
    }
    onPendingConsumed()
  }, [pendingOpen, members, attorneyById, onPendingConsumed])

  const officeName = (id: string) => offices.find((o) => o.id === id)?.name

  const rowAction = async (id: string, fn: () => Promise<unknown>, fail: string) => {
    setRowBusy(id)
    setRowError(null)
    try {
      await fn()
      await refresh()
    } catch (err) {
      setRowError(getApiErrorMessage(err) || fail)
    } finally {
      setRowBusy(null)
    }
  }

  const confirmDelete = (m: FirmMemberRow) =>
    Alert.alert('Delete from firm?', `${memberDisplayName(m)} will lose access to the firm workspace.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => void rowAction(m.id, () => removeFirmMember(m.id), 'Failed to delete member.') },
    ])

  const resend = async (m: FirmMemberRow) => {
    setRowBusy(m.id)
    setMemberMsg(null)
    try {
      const res = await resendFirmMemberInvite(m.id)
      setMemberMsg({ tone: 'success', text: res.emailSent ? 'Invitation email resent.' : 'Invitation refreshed (email delivery pending).' })
    } catch (err) {
      setMemberMsg({ tone: 'danger', text: getApiErrorMessage(err) || 'Failed to resend invitation.' })
    } finally {
      setRowBusy(null)
    }
  }

  const addAttorney = async () => {
    setAddMsg(null)
    if (!newAttorney.email.trim()) return setAddMsg({ tone: 'danger', text: 'Attorney email is required.' })
    if (!isValidEmail(newAttorney.email)) return setAddMsg({ tone: 'danger', text: 'Please enter a valid email address.' })
    const problem = attorneyFormError(newAttorney)
    if (problem) return setAddMsg({ tone: 'danger', text: problem })
    setAdding(true)
    try {
      const added = await addFirmAttorney({
        email: newAttorney.email.trim(),
        firstName: newAttorney.firstName.trim() || undefined,
        middleName: newAttorney.middleName.trim() || undefined,
        lastName: newAttorney.lastName.trim() || undefined,
        specialties: newAttorney.specialties,
        venues: newAttorney.jurisdictions,
        jurisdictions: buildAttorneyJurisdictions(newAttorney.jurisdictions, newAttorney.counties),
        officeId: newAttorney.officeId || undefined,
      })
      setAddMsg({
        tone: 'success',
        text:
          added?.emailSent === false
            ? 'Attorney added, but the invitation email could not be delivered. Ask them to use “Forgot password” to set their password.'
            : 'Attorney added to firm. An invitation email is on its way.',
      })
      setNewAttorney(EMPTY_ATTORNEY)
      await refresh()
    } catch (err) {
      setAddMsg({ tone: 'danger', text: getApiErrorMessage(err) || 'Failed to add attorney.' })
    } finally {
      setAdding(false)
    }
  }

  const addStaff = async () => {
    setAddMsg(null)
    if (!newStaff.email.trim()) return setAddMsg({ tone: 'danger', text: 'Team member email is required.' })
    if (!isValidEmail(newStaff.email)) return setAddMsg({ tone: 'danger', text: 'Please enter a valid email address.' })
    setAdding(true)
    try {
      const created = await addFirmMember({
        email: newStaff.email.trim(),
        firstName: newStaff.firstName.trim() || undefined,
        lastName: newStaff.lastName.trim() || undefined,
        role: newStaff.role,
        title: newStaff.title.trim() || undefined,
        officeId: newStaff.officeId || undefined,
      })
      setAddMsg({
        tone: 'success',
        text:
          created?.emailSent === false
            ? 'Team member added, but the invitation email could not be delivered. Use “Resend invite”, or ask them to use “Forgot password” to set their password.'
            : 'Invitation sent. They’ll get an email to verify and set their password.',
      })
      setNewStaff(EMPTY_STAFF)
      await refresh()
    } catch (err) {
      setAddMsg({ tone: 'danger', text: getApiErrorMessage(err) || 'Failed to add firm team member.' })
    } finally {
      setAdding(false)
    }
  }

  const addOffice = async () => {
    setOfficeMsg(null)
    if (!newOffice.name.trim()) return setOfficeMsg({ tone: 'danger', text: 'Office name is required.' })
    setOfficeBusy(true)
    try {
      await addFirmOffice({ name: newOffice.name.trim(), city: newOffice.city.trim() || undefined, state: newOffice.state || undefined, capacity: parseCapacity(newOffice.capacity) })
      setOfficeMsg({ tone: 'success', text: 'Office added.' })
      setNewOffice({ name: '', city: '', state: '', capacity: '' })
      await refresh()
    } catch (err) {
      setOfficeMsg({ tone: 'danger', text: getApiErrorMessage(err) || 'Failed to add office.' })
    } finally {
      setOfficeBusy(false)
    }
  }

  const addTeam = async () => {
    setTeamMsg(null)
    if (!newTeam.name.trim()) return setTeamMsg({ tone: 'danger', text: 'Team name is required.' })
    setTeamBusy(true)
    try {
      await addFirmTeam({ name: newTeam.name.trim(), teamType: newTeam.teamType, officeId: newTeam.officeId || undefined })
      setTeamMsg({ tone: 'success', text: 'Team added.' })
      setNewTeam({ name: '', teamType: 'case_team', officeId: '' })
      await refresh()
    } catch (err) {
      setTeamMsg({ tone: 'danger', text: getApiErrorMessage(err) || 'Failed to add team.' })
    } finally {
      setTeamBusy(false)
    }
  }

  const confirmDeleteOffice = (o: FirmOffice) =>
    Alert.alert('Delete office?', `Delete office "${o.name}"? Members, teams, and cases here will be unassigned from it.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          setTeamOfficeError(null)
          removeFirmOffice(o.id)
            .then(refresh)
            .catch((err) => setTeamOfficeError(getApiErrorMessage(err) || 'Failed to delete office.'))
        },
      },
    ])

  const confirmDeleteTeam = (t: FirmTeam) =>
    Alert.alert('Delete team?', `Delete team "${t.name}"? Members stay in the firm; only the team grouping is removed.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          setTeamOfficeError(null)
          removeFirmTeam(t.id)
            .then(refresh)
            .catch((err) => setTeamOfficeError(getApiErrorMessage(err) || 'Failed to delete team.'))
        },
      },
    ])

  const teamMemberAction = async (fn: () => Promise<void>, fail: string) => {
    setTeamMemberBusy(true)
    setTeamMemberError(null)
    try {
      await fn()
      await refresh()
    } catch (err) {
      setTeamMemberError(getApiErrorMessage(err) || fail)
    } finally {
      setTeamMemberBusy(false)
    }
  }

  const toggleCell = async (role: string, perm: string, has: boolean) => {
    if (!canManageUsers || isLockedCell(role, perm)) return
    const current = matrix.caps[role] || []
    setSavingCell(`${role}:${perm}`)
    setMatrixError(null)
    try {
      await updateFirmRolePermissions(role, has ? current.filter((p) => p !== perm) : [...current, perm])
      await refresh()
    } catch (err) {
      setMatrixError(getApiErrorMessage(err) || 'Failed to update permission.')
    } finally {
      setSavingCell(null)
    }
  }

  const memberPickerOptions = (teamId: string) => {
    const team = teams.find((t) => t.id === teamId)
    const inTeam = new Set((team?.members || []).map((m) => m.firmMemberId || m.id))
    return members
      .filter((m) => !inTeam.has(m.id))
      .map((m) => ({ value: m.id, label: `${memberDisplayName(m)}${m.role ? ` · ${formatRole(m.role)}` : ''}` }))
  }

  return (
    <View>
      <SettingsCard icon="people-outline" title="People" right={<Pill label={String(people.length)} tone="brand" />}>
        <SegmentedTabs
          tabs={[
            { id: 'all', label: 'All' },
            { id: 'attorneys', label: 'Attorneys' },
            { id: 'staff', label: 'Staff' },
          ]}
          value={peopleFilter}
          onChange={setPeopleFilter}
        />
        {people.length === 0 ? (
          <Text style={firmStyles.muted}>
            {peopleFilter === 'attorneys' ? 'No attorneys yet. Add one below.' : peopleFilter === 'staff' ? 'No staff yet. Add someone below.' : 'No team members yet. Add attorneys or support staff below.'}
          </Text>
        ) : (
          people.map((m) => {
            const att = m.attorney?.id ? attorneyById.get(m.attorney.id) : undefined
            const status = m.status || 'active'
            const specs = att && Array.isArray(att.specialties) ? [...new Set(att.specialties.map(formatClaimType))] : []
            const names = teamNames.get(m.id) || []
            const custom = overrideBadge(m)
            const busy = rowBusy === m.id
            const manageable = canManageMembershipOf(m, abilities)
            return (
              <View key={m.id} style={styles.person}>
                <TouchableOpacity onPress={() => setEditingMember(m)} accessibilityRole="button">
                  <View style={firmStyles.wrap}>
                    <Text style={styles.personName}>{memberDisplayName(m)}</Text>
                    <Pill label={formatRole(m.role)} tone={m.role === 'attorney' || m.attorney ? 'brand' : 'neutral'} />
                    <Pill label={status === 'active' ? 'Active' : status === 'invited' ? 'Pending' : 'Suspended'} tone={status === 'active' ? 'success' : status === 'invited' ? 'warning' : 'neutral'} />
                    {custom ? <Pill label={custom} tone="brand" /> : null}
                  </View>
                  <Text style={firmStyles.small}>
                    {att ? `★ ${Number(att.averageRating || 0).toFixed(1)} · ${att.isVerified ? 'Credentials verified' : 'Credentials pending'}` : m.title || ''}
                  </Text>
                  <Text style={firmStyles.small}>{m.user?.email || m.attorney?.email || '—'}</Text>
                  {specs.length ? <Text style={firmStyles.small}>Specialties: {specs.join(', ')}</Text> : null}
                  {names.length ? <Text style={firmStyles.small}>Teams: {names.join(', ')}</Text> : null}
                </TouchableOpacity>
                <PickerField
                  value={m.office?.id ? officeName(m.office.id) || m.office.name : offices.length === 0 ? 'No offices' : 'Unassigned'}
                  onPress={() => setPicker({ kind: 'memberOffice', memberId: m.id, current: m.office?.id || '' })}
                  disabled={busy || offices.length === 0}
                />
                <View style={styles.rowActions}>
                  {status === 'invited' ? <TextAction label={busy ? 'Sending…' : 'Resend invite'} onPress={() => void resend(m)} disabled={busy} /> : null}
                  <View style={firmStyles.flex} />
                  {att ? (
                    <IconAction icon="create-outline" label="Edit profile" onPress={() => setEditingAttorney(att)} />
                  ) : m.user?.id ? (
                    <IconAction icon="create-outline" label="Edit profile" onPress={() => setEditingStaff(m)} />
                  ) : null}
                  <IconAction icon="shield-outline" label="Assign permissions" onPress={() => setEditingMember(m)} />
                  {manageable && status === 'suspended' ? (
                    <IconAction icon="checkmark-circle-outline" label="Reactivate" tone="success" disabled={busy} onPress={() => void rowAction(m.id, () => updateFirmMember(m.id, { status: 'active' }), 'Failed to reactivate member.')} />
                  ) : null}
                  {manageable && status === 'active' ? (
                    <IconAction icon="ban-outline" label="Deactivate" tone="warning" disabled={busy} onPress={() => void rowAction(m.id, () => updateFirmMember(m.id, { status: 'suspended' }), 'Failed to deactivate member.')} />
                  ) : null}
                  {manageable ? <IconAction icon="trash-outline" label="Delete from firm" tone="danger" disabled={busy} onPress={() => confirmDelete(m)} /> : null}
                </View>
              </View>
            )
          })
        )}
        {rowError ? <Notice tone="danger" text={rowError} /> : null}
        {memberMsg ? <Notice tone={memberMsg.tone} text={memberMsg.text} /> : null}
      </SettingsCard>

      <SettingsCard icon="person-add-outline" title="Add a person">
        <SegmentedTabs
          tabs={[
            { id: 'attorney', label: 'Attorney' },
            { id: 'staff', label: 'Staff' },
          ]}
          value={addType}
          onChange={(t) => {
            setAddType(t)
            setAddMsg(null)
          }}
        />
        {addType === 'staff' ? (
          <>
            <LabeledInput label="First name" value={newStaff.firstName} maxLength={NAME_MAX} onChangeText={(v) => setNewStaff({ ...newStaff, firstName: v })} />
            <LabeledInput label="Last name" value={newStaff.lastName} maxLength={NAME_MAX} onChangeText={(v) => setNewStaff({ ...newStaff, lastName: v })} />
            <LabeledInput label="Email" keyboardType="email-address" autoCapitalize="none" value={newStaff.email} maxLength={EMAIL_MAX} onChangeText={(v) => setNewStaff({ ...newStaff, email: v })} />
            <PickerField label="Role" value={formatRole(newStaff.role)} onPress={() => setPicker({ kind: 'newStaffRole' })} />
            <PickerField label="Office" value={officeName(newStaff.officeId) || 'No Office (unassigned)'} onPress={() => setPicker({ kind: 'newStaffOffice' })} />
            <LabeledInput label="Title" placeholder="e.g. Senior Case Manager" value={newStaff.title} maxLength={NAME_MAX} onChangeText={(v) => setNewStaff({ ...newStaff, title: v })} />
            {addMsg ? <Notice tone={addMsg.tone} text={addMsg.text} /> : null}
            <PrimaryButton label={adding ? 'Adding…' : 'Add staff member'} icon="add" onPress={() => void addStaff()} busy={adding} />
          </>
        ) : (
          <>
            <LabeledInput label="First name" value={newAttorney.firstName} maxLength={NAME_MAX} onChangeText={(v) => setNewAttorney({ ...newAttorney, firstName: v })} />
            <LabeledInput label="Middle name" value={newAttorney.middleName} maxLength={NAME_MAX} onChangeText={(v) => setNewAttorney({ ...newAttorney, middleName: v })} />
            <LabeledInput label="Last name" value={newAttorney.lastName} maxLength={NAME_MAX} onChangeText={(v) => setNewAttorney({ ...newAttorney, lastName: v })} />
            <LabeledInput label="Attorney email" keyboardType="email-address" autoCapitalize="none" value={newAttorney.email} maxLength={EMAIL_MAX} onChangeText={(v) => setNewAttorney({ ...newAttorney, email: v })} />
            <SpecialtyPicker value={newAttorney.specialties} onChange={(specialties) => setNewAttorney({ ...newAttorney, specialties })} />
            <CoverageEditor
              states={newAttorney.jurisdictions}
              counties={newAttorney.counties}
              onChange={({ states, counties }) => setNewAttorney({ ...newAttorney, jurisdictions: states, counties })}
            />
            <PickerField label="Office" value={officeName(newAttorney.officeId) || 'No Office (unassigned)'} onPress={() => setPicker({ kind: 'newAttorneyOffice' })} />
            {addMsg ? <Notice tone={addMsg.tone} text={addMsg.text} /> : null}
            <PrimaryButton label={adding ? 'Adding…' : 'Add attorney'} icon="add" onPress={() => void addAttorney()} busy={adding} />
          </>
        )}
      </SettingsCard>

      {teamOfficeError ? <Notice tone="danger" text={teamOfficeError} /> : null}

      <SettingsCard icon="business-outline" title="Offices" right={<Pill label={String(offices.length)} />}>
        {offices.map((o) => (
          <ListRow
            key={o.id}
            title={o.name}
            detail={`${[o.city, o.state].filter(Boolean).join(', ') || '—'}${o.capacity ? ` · cap ${o.capacity}` : ''}`}
            right={
              canManageUsers ? (
                <View style={firmStyles.wrap}>
                  <IconAction icon="create-outline" label="Edit office" onPress={() => setEditingOffice(o)} />
                  <IconAction icon="trash-outline" label="Delete office" tone="danger" onPress={() => confirmDeleteOffice(o)} />
                </View>
              ) : undefined
            }
          />
        ))}
        <LabeledInput label="Office name" placeholder="e.g. Los Angeles" value={newOffice.name} maxLength={NAME_MAX} onChangeText={(v) => setNewOffice({ ...newOffice, name: v })} />
        <LabeledInput label="City" value={newOffice.city} maxLength={NAME_MAX} onChangeText={(v) => setNewOffice({ ...newOffice, city: v })} />
        <PickerField label="State" value={newOffice.state} placeholder="State" onPress={() => setPicker({ kind: 'newOfficeState' })} />
        <LabeledInput label="Capacity (optional)" keyboardType="number-pad" value={newOffice.capacity} onChangeText={(v) => setNewOffice({ ...newOffice, capacity: v.replace(/[^\d]/g, '') })} />
        {officeMsg ? <Notice tone={officeMsg.tone} text={officeMsg.text} /> : null}
        <PrimaryButton label={officeBusy ? 'Adding…' : 'Add office'} icon="add" onPress={() => void addOffice()} busy={officeBusy} />
      </SettingsCard>

      <SettingsCard icon="git-network-outline" title="Teams" right={<Pill label={String(teams.length)} />}>
        {teams.map((t) => {
          const open = manageTeamId === t.id
          const available = memberPickerOptions(t.id)
          return (
            <View key={t.id} style={styles.team}>
              <View style={firmStyles.rowBetween}>
                <View style={firmStyles.flex}>
                  <Text style={firmStyles.strong}>{t.name}</Text>
                  <Text style={firmStyles.small}>
                    {formatRole(t.teamType)}
                    {t.office ? ` · ${t.office.name}` : ''} · {t.members.length} {t.members.length === 1 ? 'member' : 'members'}
                  </Text>
                </View>
                {canManageUsers ? (
                  <>
                    <IconAction icon="create-outline" label="Edit team" onPress={() => setEditingTeam(t)} />
                    <IconAction icon="trash-outline" label="Delete team" tone="danger" onPress={() => confirmDeleteTeam(t)} />
                  </>
                ) : null}
              </View>
              <TextAction
                label={open ? 'Done' : 'Manage members'}
                onPress={() => {
                  setManageTeamId(open ? null : t.id)
                  setTeamPick({ firmMemberId: '', role: 'member' })
                  setTeamMemberError(null)
                }}
              />
              {open ? (
                <View style={styles.teamBody}>
                  {t.members.length ? (
                    t.members.map((m) => (
                      <ListRow
                        key={m.firmMemberId || m.id}
                        title={m.name || m.email || '—'}
                        right={
                          <View style={firmStyles.wrap}>
                            <Pill label={m.teamRole === 'lead' ? 'Lead' : 'Member'} tone={m.teamRole === 'lead' ? 'brand' : 'neutral'} />
                            <TextAction
                              label="Remove"
                              tone="danger"
                              disabled={teamMemberBusy}
                              onPress={() => void teamMemberAction(() => removeFirmTeamMember(t.id, m.firmMemberId || m.id), 'Failed to remove member.')}
                            />
                          </View>
                        }
                      />
                    ))
                  ) : (
                    <Text style={firmStyles.small}>No members yet. Add staff or attorneys below.</Text>
                  )}
                  <PickerField
                    value={available.find((o) => o.value === teamPick.firmMemberId)?.label || ''}
                    placeholder={available.length === 0 ? 'Everyone is already on this team' : 'Add a team member…'}
                    disabled={available.length === 0}
                    onPress={() => setPicker({ kind: 'teamMember', teamId: t.id })}
                  />
                  <SegmentedTabs
                    tabs={[
                      { id: 'member', label: 'Member' },
                      { id: 'lead', label: 'Lead' },
                    ]}
                    value={teamPick.role}
                    onChange={(role) => setTeamPick({ ...teamPick, role })}
                  />
                  <PrimaryButton
                    label="Add"
                    icon="add"
                    disabled={!teamPick.firmMemberId}
                    busy={teamMemberBusy}
                    onPress={() =>
                      void teamMemberAction(async () => {
                        await addFirmTeamMember(t.id, teamPick)
                        setTeamPick({ firmMemberId: '', role: 'member' })
                      }, 'Failed to add member to team.')
                    }
                  />
                  {teamMemberError ? <Text style={firmStyles.error}>{teamMemberError}</Text> : null}
                </View>
              ) : null}
            </View>
          )
        })}
        <Divider />
        <LabeledInput label="Team name" placeholder="e.g. Intake Team" value={newTeam.name} maxLength={NAME_MAX} onChangeText={(v) => setNewTeam({ ...newTeam, name: v })} />
        <PickerField label="Type" value={TEAM_TYPES.find((x) => x.value === newTeam.teamType)?.label || ''} onPress={() => setPicker({ kind: 'newTeamType' })} />
        <PickerField label="Office" value={officeName(newTeam.officeId) || 'No Office (firm-wide)'} onPress={() => setPicker({ kind: 'newTeamOffice' })} />
        {teamMsg ? <Notice tone={teamMsg.tone} text={teamMsg.text} /> : null}
        <PrimaryButton label={teamBusy ? 'Adding…' : 'Add team'} icon="add" onPress={() => void addTeam()} busy={teamBusy} />
      </SettingsCard>

      <SettingsCard
        icon="shield-checkmark-outline"
        title="Roles & permissions"
        right={<TextAction label={showMatrix ? 'Hide matrix' : 'Show matrix'} onPress={() => setShowMatrix((v) => !v)} />}
      >
        {showMatrix ? (
          <>
            <Text style={firmStyles.muted}>
              What each firm role can do. Tap a role to see its full permission list.
              {canManageUsers ? ' Tap Edit to change what a role can do, or tap a permission to toggle it.' : ''}
            </Text>
            {matrixError ? <Notice tone="danger" text={matrixError} /> : null}
            {matrix.roles.map((role) => {
              const perms = matrix.caps[role] || []
              const open = expandedRole === role
              return (
                <View key={role} style={[styles.roleCard, open && styles.roleCardOn]}>
                  <View style={firmStyles.rowBetween}>
                    <TouchableOpacity style={[firmStyles.wrap, firmStyles.flex]} onPress={() => setExpandedRole(open ? null : role)}>
                      <Ionicons name={open ? 'chevron-down' : 'chevron-forward'} size={14} color={colors.muted} />
                      <Text style={firmStyles.strong}>{formatRole(role)}</Text>
                      <Pill label={String(perms.length)} />
                    </TouchableOpacity>
                    {canManageUsers ? <TextAction label="Edit" onPress={() => setEditingRole(role)} /> : null}
                  </View>
                  <View style={[firmStyles.wrap, { marginTop: space.sm }]}>
                    {matrix.columns.map((perm) => {
                      const has = perms.includes(perm)
                      const locked = isLockedCell(role, perm)
                      const editable = canManageUsers && !locked
                      return (
                        <TouchableOpacity
                          key={perm}
                          disabled={!editable || savingCell === `${role}:${perm}`}
                          onPress={() => void toggleCell(role, perm, has)}
                          style={[styles.cell, has && styles.cellOn, savingCell === `${role}:${perm}` && { opacity: 0.4 }]}
                          accessibilityLabel={`${has ? 'Revoke' : 'Grant'} ${humanizePermission(perm)} for ${formatRole(role)}`}
                        >
                          <Ionicons name={has ? 'checkmark-circle' : 'close-circle'} size={14} color={has ? colors.success : colors.muted} />
                          <Text style={[styles.cellText, has && { color: colors.text }]}>{humanizePermission(perm)}</Text>
                          {locked ? <Ionicons name="lock-closed" size={11} color={colors.muted} /> : null}
                        </TouchableOpacity>
                      )
                    })}
                  </View>
                  {open ? (
                    <View style={{ marginTop: space.sm }}>
                      {perms.length === 0 ? <Text style={firmStyles.small}>This role has no permissions yet.</Text> : null}
                      {perms.map((perm) => (
                        <View key={perm} style={styles.permLine}>
                          <Ionicons name="checkmark-circle" size={16} color={colors.success} />
                          <View style={firmStyles.flex}>
                            <Text style={firmStyles.strong}>{humanizePermission(perm)}</Text>
                            <Text style={firmStyles.small}>{PERMISSION_DESCRIPTIONS[perm] || ''}</Text>
                          </View>
                        </View>
                      ))}
                      <Text style={firmStyles.small}>
                        These are the defaults for the role. To grant or remove a specific permission for one person, open that member and use Manage member → Permissions.
                      </Text>
                    </View>
                  ) : null}
                </View>
              )
            })}
          </>
        ) : (
          <Text style={firmStyles.muted}>The permission matrix is hidden. Tap "Show matrix" to review what each role can do.</Text>
        )}
      </SettingsCard>

      <OptionPickerSheet
        visible={picker !== null}
        title={
          picker?.kind === 'newStaffRole'
            ? 'Role'
            : picker?.kind === 'newOfficeState'
              ? 'State'
              : picker?.kind === 'newTeamType'
                ? 'Team type'
                : picker?.kind === 'teamMember'
                  ? 'Add a team member'
                  : 'Office'
        }
        options={
          picker?.kind === 'newStaffRole'
            ? FIRM_ROLES.filter((r) => r.value !== 'attorney').map((r) => ({ value: r.value, label: r.label }))
            : picker?.kind === 'newOfficeState'
              ? STATE_OPTIONS
              : picker?.kind === 'newTeamType'
                ? TEAM_TYPES
                : picker?.kind === 'teamMember'
                  ? memberPickerOptions(picker.teamId)
                  : offices.map((o) => ({ value: o.id, label: o.name }))
        }
        selected={
          picker?.kind === 'memberOffice'
            ? [picker.current]
            : picker?.kind === 'newStaffRole'
              ? [newStaff.role]
              : picker?.kind === 'newStaffOffice'
                ? [newStaff.officeId]
                : picker?.kind === 'newAttorneyOffice'
                  ? [newAttorney.officeId]
                  : picker?.kind === 'newOfficeState'
                    ? [newOffice.state]
                    : picker?.kind === 'newTeamType'
                      ? [newTeam.teamType]
                      : picker?.kind === 'newTeamOffice'
                        ? [newTeam.officeId]
                        : [teamPick.firmMemberId]
        }
        emptyLabel={
          picker?.kind === 'memberOffice' || picker?.kind === 'newStaffOffice' || picker?.kind === 'newAttorneyOffice'
            ? 'No Office (unassigned)'
            : picker?.kind === 'newTeamOffice'
              ? 'No Office (firm-wide)'
              : picker?.kind === 'newOfficeState'
                ? 'No state'
                : undefined
        }
        onChange={(v) => {
          const value = v[0] || ''
          if (!picker) return
          if (picker.kind === 'memberOffice') {
            void rowAction(picker.memberId, () => updateFirmMember(picker.memberId, { officeId: value || null }), 'Failed to move member to office.')
          } else if (picker.kind === 'newStaffRole') value && setNewStaff({ ...newStaff, role: value })
          else if (picker.kind === 'newStaffOffice') setNewStaff({ ...newStaff, officeId: value })
          else if (picker.kind === 'newAttorneyOffice') setNewAttorney({ ...newAttorney, officeId: value })
          else if (picker.kind === 'newOfficeState') setNewOffice({ ...newOffice, state: value })
          else if (picker.kind === 'newTeamType') value && setNewTeam({ ...newTeam, teamType: value })
          else if (picker.kind === 'newTeamOffice') setNewTeam({ ...newTeam, officeId: value })
          else if (picker.kind === 'teamMember') setTeamPick({ ...teamPick, firmMemberId: value })
        }}
        onClose={() => setPicker(null)}
      />

      <MemberSheet
        member={editingMember}
        roleCapabilities={workspace?.roleCapabilities || {}}
        permissionGroups={matrix.columnGroups}
        canManageMembership={editingMember ? canManageMembershipOf(editingMember, abilities) : false}
        onClose={() => setEditingMember(null)}
        onSaved={refresh}
      />
      <EditStaffSheet member={editingStaff} onClose={() => setEditingStaff(null)} onSaved={refresh} />
      <EditAttorneySheet attorney={editingAttorney} onClose={() => setEditingAttorney(null)} onSaved={refresh} />
      <EditOfficeSheet office={editingOffice} onClose={() => setEditingOffice(null)} onSaved={refresh} />
      <EditTeamSheet team={editingTeam} offices={offices} onClose={() => setEditingTeam(null)} onSaved={refresh} />
      <RoleSheet
        role={editingRole}
        current={editingRole ? matrix.caps[editingRole] || [] : []}
        permissionGroups={matrix.columnGroups}
        onClose={() => setEditingRole(null)}
        onSaved={refresh}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  person: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border, paddingVertical: space.md, gap: space.xs },
  personName: { fontSize: 15, fontWeight: '700', color: colors.text },
  rowActions: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  team: { borderWidth: 1, borderColor: colors.border, borderRadius: radii.md, padding: space.md, marginBottom: space.sm, gap: space.sm },
  teamBody: { gap: space.sm, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: space.sm },
  roleCard: { borderWidth: 1, borderColor: colors.border, borderRadius: radii.md, padding: space.md, marginTop: space.sm },
  roleCardOn: { borderColor: colors.primary, backgroundColor: '#f0f9ff' },
  cell: { flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 999, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 8, paddingVertical: 4, backgroundColor: colors.card },
  cellOn: { borderColor: colors.success, backgroundColor: colors.successMuted },
  cellText: { fontSize: 11, fontWeight: '600', color: colors.muted },
  permLine: { flexDirection: 'row', gap: space.sm, marginBottom: space.sm },
})
