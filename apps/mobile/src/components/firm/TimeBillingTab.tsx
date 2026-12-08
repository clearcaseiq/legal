import { useCallback, useEffect, useMemo, useState } from 'react'
import { ActivityIndicator, Share, StyleSheet, Text, TextInput, View } from 'react-native'
import {
  exportFirmTimeCsv,
  getFirmBillingRates,
  getFirmTimeEntries,
  saveFirmBillingRates,
  updateFirmTimeEntry,
  type FirmBillingRatesResponse,
  type FirmTimeFilters,
  type FirmTimeResponse,
  type TimeEntryStatus,
} from '../../lib/firmApi'
import { getApiErrorMessage } from '../../lib/api'
import { CalendarDatePicker, formatDateKeyLong, toDateKey } from '../CalendarDatePicker'
import { OptionPickerSheet, PickerField } from '../OptionPickerSheet'
import { Notice, Pill, PrimaryButton, SettingsCard, StatTile } from '../SettingsUi'
import { GroupLabel, IconAction, TextAction, firmStyles } from './FirmUi'
import { colors, radii, space } from '../../theme/tokens'

const STATUS_OPTIONS: Array<{ value: TimeEntryStatus; label: string }> = [
  { value: 'submitted', label: 'Submitted' },
  { value: 'approved', label: 'Approved' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'draft', label: 'Draft' },
  { value: 'invoiced', label: 'Invoiced' },
]

const STATUS_TONE: Record<TimeEntryStatus, 'neutral' | 'brand' | 'success' | 'danger' | 'warning'> = {
  draft: 'neutral',
  submitted: 'warning',
  approved: 'success',
  rejected: 'danger',
  invoiced: 'brand',
}

function money(n: number | null | undefined) {
  if (n == null || !Number.isFinite(n)) return '—'
  return `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

const rateText = (v: string) => v.replace(/[^\d.]/g, '')
const rateValue = (v: string | undefined) => (!v ? null : Number(v))

export function TimeBillingTab() {
  const [rates, setRates] = useState<FirmBillingRatesResponse | null>(null)
  const [ratesOpen, setRatesOpen] = useState(false)
  const [roleDraft, setRoleDraft] = useState<Record<string, string>>({})
  const [memberDraft, setMemberDraft] = useState<Record<string, string>>({})
  const [savingRates, setSavingRates] = useState(false)
  const [ratesMsg, setRatesMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null)

  const [filters, setFilters] = useState<FirmTimeFilters>({})
  const [data, setData] = useState<FirmTimeResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState<string | null>(null)
  const [picker, setPicker] = useState<'status' | 'member' | null>(null)
  const [datePicker, setDatePicker] = useState<'from' | 'to' | null>(null)

  const loadRates = useCallback(async () => {
    try {
      const res = await getFirmBillingRates()
      setRates(res)
      setRoleDraft(Object.fromEntries(res.roles.map((r) => [r.value, res.roleRates[r.value] != null ? String(res.roleRates[r.value]) : ''])))
      setMemberDraft(Object.fromEntries(res.members.map((m) => [m.firmMemberId, res.memberRates[m.firmMemberId] != null ? String(res.memberRates[m.firmMemberId]) : ''])))
    } catch {
      setRates(null)
    }
  }, [])

  const loadEntries = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      setData(await getFirmTimeEntries(filters))
    } catch (err) {
      setError(getApiErrorMessage(err) || 'Could not load time entries.')
    } finally {
      setLoading(false)
    }
  }, [filters])

  useEffect(() => {
    void loadRates()
  }, [loadRates])

  useEffect(() => {
    void loadEntries()
  }, [loadEntries])

  const canManage = data?.canManage ?? rates?.canManage ?? false
  const roleLabel = useMemo(() => {
    const map = new Map((rates?.roles ?? []).map((r) => [r.value, r.label]))
    return (v: string | null) => (v ? map.get(v) || v : '—')
  }, [rates])

  const saveRates = async () => {
    if (!rates) return
    setSavingRates(true)
    setRatesMsg(null)
    try {
      await saveFirmBillingRates({
        roleRates: rates.roles.map((r) => ({ role: r.value, hourlyRate: rateValue(roleDraft[r.value]) })),
        memberRates: rates.members.map((m) => ({ firmMemberId: m.firmMemberId, hourlyRate: rateValue(memberDraft[m.firmMemberId]) })),
      })
      await loadRates()
      await loadEntries()
      setRatesMsg({ tone: 'success', text: 'Rates saved.' })
    } catch (err) {
      setRatesMsg({ tone: 'danger', text: getApiErrorMessage(err) || 'Could not save rates.' })
    } finally {
      setSavingRates(false)
    }
  }

  const setStatus = async (id: string, status: TimeEntryStatus) => {
    setBusyId(id)
    setError(null)
    try {
      await updateFirmTimeEntry(id, status)
      await loadEntries()
    } catch (err) {
      setError(getApiErrorMessage(err) || 'Could not update the entry.')
    } finally {
      setBusyId(null)
    }
  }

  const exportCsv = async () => {
    setExporting(true)
    setExportError(null)
    try {
      const csv = await exportFirmTimeCsv(filters)
      await Share.share({ title: 'time-entries.csv', message: csv })
    } catch (err) {
      setExportError(getApiErrorMessage(err) || 'Could not export time entries.')
    } finally {
      setExporting(false)
    }
  }

  const hasFilters = Boolean(filters.status || filters.firmMemberId || filters.from || filters.to)
  const members = data?.members ?? []
  const totals = data?.totals

  return (
    <View>
      <View style={styles.tiles}>
        <StatTile label="Total hours" value={totals ? String(totals.totalHours) : '—'} />
        <StatTile label="Billable hours" value={totals ? String(totals.billableHours) : '—'} />
        <StatTile label="Billable value" value={totals ? money(totals.billableAmount) : '—'} />
        <StatTile label="Unbilled WIP" value={totals ? money(totals.unbilledAmount) : '—'} />
        <StatTile label="Awaiting approval" value={totals ? String(totals.pendingApproval) : '—'} tone={totals?.pendingApproval ? colors.warning : colors.primary} />
      </View>

      {canManage && rates ? (
        <SettingsCard icon="cash-outline" title="Billing rates" right={<TextAction label={ratesOpen ? 'Hide' : 'Configure'} onPress={() => setRatesOpen((o) => !o)} />}>
          {!ratesOpen ? (
            <Text style={firmStyles.muted}>Set role default rates and optional per-person overrides. Rates are snapshotted onto each entry, so changing them here only affects new time.</Text>
          ) : (
            <>
              <GroupLabel>Role defaults ($/hr)</GroupLabel>
              {rates.roles.map((r) => (
                <View key={r.value} style={styles.rateRow}>
                  <Text style={[firmStyles.strong, firmStyles.flex]}>{r.label}</Text>
                  <TextInput
                    style={styles.rateInput}
                    keyboardType="decimal-pad"
                    placeholder="—"
                    placeholderTextColor={colors.muted}
                    value={roleDraft[r.value] ?? ''}
                    onChangeText={(v) => setRoleDraft((d) => ({ ...d, [r.value]: rateText(v) }))}
                    accessibilityLabel={`${r.label} hourly rate`}
                  />
                </View>
              ))}
              <GroupLabel>Per-person overrides ($/hr)</GroupLabel>
              <Text style={firmStyles.small}>Blank = use the role default</Text>
              {rates.members.map((m) => (
                <View key={m.firmMemberId} style={styles.rateRow}>
                  <View style={firmStyles.flex}>
                    <Text style={firmStyles.strong} numberOfLines={1}>
                      {m.name}
                    </Text>
                    <Text style={firmStyles.small}>{roleLabel(m.role)}</Text>
                  </View>
                  <TextInput
                    style={styles.rateInput}
                    keyboardType="decimal-pad"
                    placeholder="—"
                    placeholderTextColor={colors.muted}
                    value={memberDraft[m.firmMemberId] ?? ''}
                    onChangeText={(v) => setMemberDraft((d) => ({ ...d, [m.firmMemberId]: rateText(v) }))}
                    accessibilityLabel={`${m.name} hourly rate`}
                  />
                </View>
              ))}
              {ratesMsg ? <Notice tone={ratesMsg.tone} text={ratesMsg.text} /> : null}
              <PrimaryButton label={savingRates ? 'Saving…' : 'Save rates'} icon="save-outline" busy={savingRates} onPress={() => void saveRates()} />
            </>
          )}
        </SettingsCard>
      ) : null}

      <SettingsCard
        icon="time-outline"
        title="Time entries"
        right={<TextAction label={exporting ? 'Exporting…' : 'Export CSV'} disabled={exporting} onPress={() => void exportCsv()} />}
      >
        {exportError ? <Notice tone="danger" text={exportError} /> : null}
        <PickerField label="Status" value={STATUS_OPTIONS.find((s) => s.value === filters.status)?.label || 'All statuses'} onPress={() => setPicker('status')} />
        <PickerField label="Who" value={members.find((m) => m.firmMemberId === filters.firmMemberId)?.name || 'Everyone'} onPress={() => setPicker('member')} />
        <View style={styles.dates}>
          <View style={firmStyles.flex}>
            <PickerField label="From" value={filters.from ? formatDateKeyLong(filters.from) : ''} placeholder="Any date" onPress={() => setDatePicker('from')} />
          </View>
          <View style={firmStyles.flex}>
            <PickerField label="To" value={filters.to ? formatDateKeyLong(filters.to) : ''} placeholder="Any date" onPress={() => setDatePicker('to')} />
          </View>
        </View>
        {hasFilters ? <TextAction label="Clear filters" onPress={() => setFilters({})} /> : null}
        {error ? <Notice tone="danger" text={error} /> : null}

        {loading ? (
          <ActivityIndicator color={colors.primary} style={{ marginVertical: space.lg }} />
        ) : !data || data.entries.length === 0 ? (
          <Text style={firmStyles.muted}>No time entries match these filters.</Text>
        ) : (
          data.entries.map((e) => (
            <View key={e.id} style={styles.entry}>
              <View style={firmStyles.rowBetween}>
                <Text style={firmStyles.strong}>
                  {e.workerName || '—'} <Text style={firmStyles.small}>{roleLabel(e.role)}</Text>
                </Text>
                <Pill label={e.status.charAt(0).toUpperCase() + e.status.slice(1)} tone={STATUS_TONE[e.status] || 'neutral'} />
              </View>
              <Text style={firmStyles.small} numberOfLines={1}>
                {new Date(e.workDate).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} · {e.caseLabel || '—'}
              </Text>
              <View style={firmStyles.rowBetween}>
                <Text style={firmStyles.muted}>
                  {e.activityType.charAt(0).toUpperCase() + e.activityType.slice(1)}
                  {!e.billable ? ' (non-billable)' : ''}
                </Text>
                <Text style={firmStyles.strong}>
                  {e.hours}h · {money(e.amount)}
                </Text>
              </View>
              {canManage && e.status === 'submitted' ? (
                <View style={styles.entryActions}>
                  <IconAction icon="checkmark" label="Approve" tone="success" disabled={busyId === e.id} onPress={() => void setStatus(e.id, 'approved')} />
                  <IconAction icon="close" label="Reject" tone="danger" disabled={busyId === e.id} onPress={() => void setStatus(e.id, 'rejected')} />
                </View>
              ) : null}
              {canManage && (e.status === 'approved' || e.status === 'rejected') ? (
                <View style={styles.entryActions}>
                  <TextAction label="Reopen" disabled={busyId === e.id} onPress={() => void setStatus(e.id, 'submitted')} />
                </View>
              ) : null}
            </View>
          ))
        )}
      </SettingsCard>

      <OptionPickerSheet
        visible={picker !== null}
        title={picker === 'status' ? 'Status' : 'Who'}
        options={picker === 'status' ? STATUS_OPTIONS : members.map((m) => ({ value: m.firmMemberId, label: m.name }))}
        selected={[picker === 'status' ? filters.status ?? '' : filters.firmMemberId ?? '']}
        emptyLabel={picker === 'status' ? 'All statuses' : 'Everyone'}
        searchable={picker === 'member' && members.length > 10}
        onChange={(v) => {
          const next = v[0] || undefined
          setFilters((f) => (picker === 'status' ? { ...f, status: next as TimeEntryStatus | undefined } : { ...f, firmMemberId: next }))
        }}
        onClose={() => setPicker(null)}
      />
      <CalendarDatePicker
        visible={datePicker !== null}
        title={datePicker === 'from' ? 'From' : 'To'}
        value={(datePicker === 'from' ? filters.from : filters.to) || toDateKey(new Date())}
        minDate={datePicker === 'to' ? filters.from : undefined}
        onSelect={(key) => setFilters((f) => (datePicker === 'from' ? { ...f, from: key } : { ...f, to: key }))}
        onClose={() => setDatePicker(null)}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginBottom: space.md },
  rateRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: space.xs },
  rateInput: { width: 96, borderWidth: 1, borderColor: colors.border, borderRadius: radii.sm, paddingHorizontal: space.sm, paddingVertical: 8, fontSize: 14, color: colors.text, textAlign: 'right', backgroundColor: colors.card },
  dates: { flexDirection: 'row', gap: space.sm },
  entry: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border, paddingVertical: space.md, gap: 2 },
  entryActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: space.sm, marginTop: space.xs },
})
