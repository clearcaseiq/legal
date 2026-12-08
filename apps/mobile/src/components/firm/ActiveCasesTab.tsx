import { useEffect, useMemo, useState } from 'react'
import { ActivityIndicator, Linking, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { router } from 'expo-router'
import { assignFirmCase, getFirmCaseDetail, removeFirmCaseAssignment, type FirmCaseDetail, type FirmCaseRow } from '../../lib/firmApi'
import { getApiErrorMessage } from '../../lib/api'
import { formatClaimType } from '../../lib/formatLead'
import {
  assignPickError,
  CASELOAD_STATUS_LABELS,
  caseloadByOwner,
  caseloadPeople,
  caseTeamOptions,
  caseTitle,
  DEFAULT_ASSIGNMENT_ROLES,
  DEFAULT_MULTI_ASSIGNEE_ROLES,
  filterCaseload,
  formatRole,
  parsePickKey,
  rolesOnCase,
  titleCase,
  toggleAssignPick,
  UNASSIGNED_MEMBER,
  type CaseloadStatus,
} from '../../lib/firmDashboard'
import { OptionPickerSheet, PickerField } from '../OptionPickerSheet'
import { Notice, Pill, PrimaryButton, SettingsCard } from '../SettingsUi'
import { EvidenceAndGaps, SummaryStats, formatDate, humanize } from './NewLeadsTab'
import { CheckRow, FirmSheet, GroupLabel, ListRow, TextAction, firmStyles } from './FirmUi'
import type { FirmTabProps } from './firmContext'
import { colors, radii, space } from '../../theme/tokens'

const STATUS_TONE: Record<string, 'success' | 'brand' | 'warning' | 'danger' | 'neutral'> = {
  retained: 'success',
  consulted: 'brand',
  contacted: 'brand',
  new: 'warning',
  declined: 'danger',
}
const STAGE_LABEL: Record<string, string> = { contacted: 'Accepted', consulted: 'Consulted', retained: 'Retained' }

export function ActiveCasesTab({
  data,
  abilities,
  refresh,
  status,
  setStatus,
  member,
  setMember,
}: FirmTabProps & { status: CaseloadStatus; setStatus: (s: CaseloadStatus) => void; member: string; setMember: (m: string) => void }) {
  const [query, setQuery] = useState('')
  const [memberPicker, setMemberPicker] = useState(false)
  const [openCaseId, setOpenCaseId] = useState<string | null>(null)
  const [assignId, setAssignId] = useState<string | null>(null)
  const cases = data.cases || []
  const offices = data.offices || []
  const unassignedCount = cases.filter((c) => c.unassigned).length
  const people = useMemo(() => caseloadPeople(cases), [cases])
  const owners = useMemo(() => caseloadByOwner(cases), [cases])
  const filtered = useMemo(() => filterCaseload(cases, { status, member, query }), [cases, status, member, query])
  const officeName = (id?: string | null) => (id && offices.find((o) => o.id === id)?.name) || '—'

  const memberOptions = [
    { value: 'all', label: 'All members' },
    ...(unassignedCount > 0 ? [{ value: UNASSIGNED_MEMBER, label: `Unassigned (${unassignedCount})` }] : []),
    ...people.map((p) => ({ value: p.name, label: `${p.name} (${p.count})` })),
  ]
  const memberLabel = memberOptions.find((o) => o.value === member)?.label || 'All members'

  const openCase = (c: FirmCaseRow) => {
    if (c.leadId && c.canOpen !== false) router.push({ pathname: '/(app)/lead/[id]', params: { id: c.leadId, tab: 'overview' } })
    else setOpenCaseId(c.assessmentId)
  }

  return (
    <View>
      {status !== 'all' ? (
        <View style={styles.filterBanner}>
          <Text style={styles.filterText}>
            Showing <Text style={styles.bold}>{CASELOAD_STATUS_LABELS[status]}</Text> cases
          </Text>
          <TextAction label="Show all" onPress={() => setStatus('all')} />
        </View>
      ) : null}

      {owners.length > 0 ? (
        <SettingsCard icon="people-outline" title="Active cases by attorney" right={<Pill label={`${cases.length} active`} />}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.owners}>
            {owners.map((o) => {
              const active = member === o.name
              return (
                <TouchableOpacity key={o.name} style={[styles.owner, active && styles.ownerOn]} onPress={() => setMember(active ? 'all' : o.name)}>
                  <Text style={[firmStyles.strong, active && { color: colors.primary }]} numberOfLines={1}>
                    {o.name}
                  </Text>
                  <Text style={firmStyles.small}>
                    {o.total} {o.total === 1 ? 'case' : 'cases'}
                    {o.withTasks > 0 ? ` · ${o.withTasks} with open tasks` : ''}
                  </Text>
                </TouchableOpacity>
              )
            })}
          </ScrollView>
        </SettingsCard>
      ) : null}

      <SettingsCard icon="briefcase-outline" title="Active cases" right={<Pill label={String(filtered.length)} tone="brand" />}>
        <PickerField value={memberLabel} onPress={() => setMemberPicker(true)} />
        <View style={styles.search}>
          <Ionicons name="search" size={16} color={colors.muted} />
          <TextInput
            style={styles.searchInput}
            value={query}
            onChangeText={setQuery}
            placeholder="Search cases, clients, venues…"
            placeholderTextColor={colors.muted}
            autoCorrect={false}
          />
        </View>
        {member !== 'all' ? <TextAction label="Clear filter" onPress={() => setMember('all')} /> : null}

        {filtered.length === 0 ? (
          <Text style={[firmStyles.muted, { marginTop: space.md }]}>
            {member === 'all' ? 'No active cases yet.' : member === UNASSIGNED_MEMBER ? 'Every case has an owner.' : `No cases for ${member}.`}
          </Text>
        ) : (
          filtered.map((c) => {
            const collaborators = (c.assignments || []).filter((a) => a.name && a.name !== c.primaryAttorney?.name)
            return (
              <View key={c.assessmentId} style={styles.caseRow}>
                <ListRow
                  title={caseTitle(c, formatClaimType)}
                  detail={[
                    [c.claimType ? formatClaimType(c.claimType) : '', c.venueCounty, c.venueState].filter(Boolean).join(' · '),
                    `Owner: ${c.primaryAttorney?.name || 'Unassigned'}`,
                    collaborators.length
                      ? `Working on it: ${collaborators
                          .slice(0, 4)
                          .map((a) => `${a.name} (${formatRole(a.role)})`)
                          .join(', ')}${collaborators.length > 4 ? ` +${collaborators.length - 4}` : ''}`
                      : '',
                    `Office: ${officeName(c.officeId)} · Updated ${c.updatedAt ? new Date(c.updatedAt).toLocaleDateString() : '—'}`,
                  ]
                    .filter(Boolean)
                    .join('\n')}
                  right={
                    <View style={styles.badges}>
                      <Pill label={titleCase(c.leadStatus)} tone={STATUS_TONE[(c.leadStatus || '').toLowerCase()] || 'neutral'} />
                      {c.unassigned ? <Pill label="Unassigned" tone="warning" /> : null}
                      {c.openTaskCount > 0 ? <Pill label={`${c.openTaskCount} tasks`} tone="brand" /> : null}
                    </View>
                  }
                  onPress={() => openCase(c)}
                />
                {abilities.canAssignCases ? (
                  <View style={styles.assignBtn}>
                    <PrimaryButton label="Assign" icon="people-outline" tone="secondary" onPress={() => setAssignId(c.assessmentId)} />
                  </View>
                ) : null}
              </View>
            )
          })
        )}
      </SettingsCard>

      <OptionPickerSheet
        visible={memberPicker}
        title="Filter by member"
        options={memberOptions}
        selected={[member]}
        onChange={(v) => setMember(v[0] || 'all')}
        onClose={() => setMemberPicker(false)}
      />

      <CaseDetailSheet
        assessmentId={openCaseId}
        onClose={() => setOpenCaseId(null)}
        onAssign={
          abilities.canAssignCases
            ? () => {
                const id = openCaseId
                setOpenCaseId(null)
                setAssignId(id)
              }
            : undefined
        }
      />
      <CaseTeamSheet data={data} assessmentId={assignId} refresh={refresh} onClose={() => setAssignId(null)} />
    </View>
  )
}

function CaseDetailSheet({ assessmentId, onClose, onAssign }: { assessmentId: string | null; onClose: () => void; onAssign?: () => void }) {
  const [detail, setDetail] = useState<FirmCaseDetail | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!assessmentId) return
    let cancelled = false
    setDetail(null)
    setError(null)
    getFirmCaseDetail(assessmentId)
      .then((d) => !cancelled && setDetail(d))
      .catch((err) => !cancelled && setError(getApiErrorMessage(err) || 'Failed to load case.'))
    return () => {
      cancelled = true
    }
  }, [assessmentId])

  const team = detail
    ? [
        ...(detail.primaryAttorney ? [{ role: 'Lead attorney', name: detail.primaryAttorney.name }] : []),
        ...detail.assignments.filter((a) => a.name && a.name !== detail.primaryAttorney?.name).map((a) => ({ role: humanize(a.role), name: a.name as string })),
      ]
    : []

  return (
    <FirmSheet
      visible={assessmentId !== null}
      title={detail ? detail.client.name || formatClaimType(detail.claimType) : 'Active case'}
      subtitle={
        detail
          ? [formatClaimType(detail.claimType), [detail.venueCounty, detail.venueState].filter(Boolean).join(', '), detail.referenceCode, STAGE_LABEL[detail.leadStatus] || humanize(detail.leadStatus)]
              .filter(Boolean)
              .join(' · ')
          : undefined
      }
      onClose={onClose}
    >
      {error ? (
        <Notice tone="danger" text={error} />
      ) : !detail ? (
        <ActivityIndicator color={colors.primary} />
      ) : (
        <>
          {detail.client.phone || detail.client.email ? (
            <View style={firmStyles.wrap}>
              {detail.client.phone ? <TextAction label={detail.client.phone} onPress={() => void Linking.openURL(`tel:${detail.client.phone}`)} /> : null}
              {detail.client.email ? <TextAction label={detail.client.email} onPress={() => void Linking.openURL(`mailto:${detail.client.email}`)} /> : null}
            </View>
          ) : null}
          <SummaryStats summary={detail.summary} />
          <View style={firmStyles.rowBetween}>
            <GroupLabel>Case team</GroupLabel>
            {onAssign ? <TextAction label="Assign" onPress={onAssign} /> : null}
          </View>
          {team.length ? team.map((m, i) => <ListRow key={`${m.name}-${i}`} title={m.name} right={<Text style={firmStyles.small}>{m.role}</Text>} />) : <Text style={firmStyles.muted}>No one assigned yet.</Text>}
          <GroupLabel>Open tasks</GroupLabel>
          {detail.openTasks.length ? (
            detail.openTasks.map((t) => (
              <ListRow
                key={t.id}
                title={t.title}
                detail={`${t.assignedRole ? `${humanize(t.assignedRole)} · ` : ''}${t.dueDate ? `Due ${formatDate(t.dueDate)}` : 'No due date'}`}
              />
            ))
          ) : (
            <Text style={firmStyles.muted}>No open tasks.</Text>
          )}
          <GroupLabel>Incident</GroupLabel>
          <Text style={firmStyles.small}>Date: {formatDate(detail.incident.date)}</Text>
          <Text style={styles.narrative}>{detail.incident.narrative || 'No narrative provided.'}</Text>
          <EvidenceAndGaps evidenceCounts={detail.evidenceCounts} gaps={detail.gaps} />
        </>
      )}
    </FirmSheet>
  )
}

export function CaseTeamSheet({
  data,
  assessmentId,
  refresh,
  onClose,
}: {
  data: FirmTabProps['data']
  assessmentId: string | null
  refresh: () => Promise<void>
  onClose: () => void
}) {
  const [picks, setPicks] = useState<Record<string, string>>({})
  const [rolePickerFor, setRolePickerFor] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [removingId, setRemovingId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (assessmentId) {
      setPicks({})
      setError(null)
    }
  }, [assessmentId])

  const row = (data.cases || []).find((c) => c.assessmentId === assessmentId)
  const assignmentRoles = data.workspace?.assignmentRoles || DEFAULT_ASSIGNMENT_ROLES
  const multiRoles = data.workspace?.multiAssigneeRoles || DEFAULT_MULTI_ASSIGNEE_ROLES
  const team = (row?.assignments || []).filter((a) => a.id)
  const onCase = row ? rolesOnCase(row.assignments || []) : new Map<string, string[]>()
  const hasLead = team.some((a) => a.role === 'lead_attorney')
  const options = caseTeamOptions(data.attorneys || [], data.members || [], assignmentRoles)
  const count = Object.keys(picks).length

  const submit = async () => {
    if (!row) return
    const problem = assignPickError(picks, multiRoles)
    if (problem) return setError(problem)
    setSaving(true)
    setError(null)
    try {
      for (const [key, role] of Object.entries(picks)) {
        await assignFirmCase(row.assessmentId, { role, ...parsePickKey(key) })
      }
      setPicks({})
    } catch (err) {
      setError(getApiErrorMessage(err) || 'Failed to assign case.')
    } finally {
      await refresh()
      setSaving(false)
    }
  }

  const remove = async (assignmentId: string) => {
    if (!row) return
    setRemovingId(assignmentId)
    setError(null)
    try {
      await removeFirmCaseAssignment(row.assessmentId, assignmentId)
      await refresh()
    } catch (err) {
      setError(getApiErrorMessage(err) || 'Failed to remove from case team.')
    } finally {
      setRemovingId(null)
    }
  }

  return (
    <FirmSheet
      visible={assessmentId !== null && Boolean(row)}
      title="Case team"
      subtitle={row ? [caseTitle(row, formatClaimType), row.claimType ? formatClaimType(row.claimType) : '', row.venueCounty].filter(Boolean).join(' · ') : undefined}
      onClose={onClose}
      footer={
        <PrimaryButton
          label={saving ? 'Adding…' : count > 1 ? `Add ${count} people` : 'Add'}
          onPress={() => void submit()}
          busy={saving}
          disabled={count === 0}
        />
      }
    >
      <GroupLabel>On this case</GroupLabel>
      {row?.primaryAttorney ? <ListRow title={row.primaryAttorney.name} right={<Pill label="Accepting attorney" tone="brand" />} /> : null}
      {team.length === 0 ? (
        <Text style={firmStyles.muted}>No one else is on this case yet.</Text>
      ) : (
        team.map((a) => (
          <ListRow
            key={a.id}
            title={a.name || 'Team member'}
            detail={formatRole(a.role)}
            right={<TextAction label={removingId === a.id ? 'Removing…' : 'Remove'} tone="danger" disabled={removingId === a.id} onPress={() => void remove(a.id!)} />}
          />
        ))
      )}

      <GroupLabel>Add to case team</GroupLabel>
      <Text style={firmStyles.muted}>Check everyone to add, then pick each person's role. Lead attorney and other single roles replace whoever holds them now.</Text>
      {options.attorneys.length + options.staff.length === 0 ? (
        <Text style={firmStyles.muted}>No one in this firm to add yet.</Text>
      ) : (
        [
          { label: 'Attorneys', items: options.attorneys },
          { label: 'Staff', items: options.staff },
        ]
          .filter((g) => g.items.length > 0)
          .map((g) => (
            <View key={g.label} style={firmStyles.gap}>
              <GroupLabel>{g.label}</GroupLabel>
              {g.items.map((o) => {
                const picked = picks[o.key]
                const current = onCase.get(o.key)
                return (
                  <View key={o.key} style={firmStyles.gap}>
                    <CheckRow
                      label={o.label}
                      detail={current ? `On case as ${current.map(formatRole).join(', ')}` : o.sub}
                      checked={Boolean(picked)}
                      onToggle={() => setPicks((prev) => toggleAssignPick(prev, o.key, o.defaultRole, hasLead))}
                    />
                    {picked ? <PickerField label={`Role for ${o.label}`} value={formatRole(picked)} onPress={() => setRolePickerFor(o.key)} /> : null}
                  </View>
                )
              })}
            </View>
          ))
      )}
      {error ? <Notice tone="danger" text={error} /> : null}

      <OptionPickerSheet
        visible={rolePickerFor !== null}
        title="Case role"
        options={assignmentRoles.map((r) => ({ value: r, label: formatRole(r) }))}
        selected={rolePickerFor ? [picks[rolePickerFor]] : []}
        onChange={(v) => rolePickerFor && v[0] && setPicks((prev) => ({ ...prev, [rolePickerFor]: v[0] }))}
        onClose={() => setRolePickerFor(null)}
      />
    </FirmSheet>
  )
}

const styles = StyleSheet.create({
  filterBanner: { flexDirection: 'row', alignItems: 'center', gap: space.md, backgroundColor: '#f0f9ff', borderRadius: radii.md, padding: space.md, marginBottom: space.md },
  filterText: { fontSize: 13, color: colors.primaryDark },
  bold: { fontWeight: '800' },
  owners: { gap: space.sm },
  owner: { borderWidth: 1, borderColor: colors.border, borderRadius: radii.md, padding: space.sm, minWidth: 130, backgroundColor: colors.card },
  ownerOn: { borderColor: colors.primary, backgroundColor: '#f0f9ff' },
  search: { flexDirection: 'row', alignItems: 'center', gap: space.sm, borderWidth: 1, borderColor: colors.border, borderRadius: radii.md, paddingHorizontal: space.md, marginBottom: space.sm },
  searchInput: { flex: 1, paddingVertical: 10, fontSize: 15, color: colors.text },
  caseRow: { marginTop: space.xs },
  badges: { alignItems: 'flex-end', gap: 4 },
  assignBtn: { marginTop: space.xs, marginBottom: space.sm },
  narrative: { fontSize: 14, color: colors.text, lineHeight: 20 },
})
