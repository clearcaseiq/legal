import { useState } from 'react'
import { Text, TouchableOpacity, View, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { setCaseOffice } from '../../lib/firmApi'
import { formatClaimType } from '../../lib/formatLead'
import { formatCurrency } from '../../lib/attorneyProfile'
import { caseTitle, leaderboard, UNASSIGNED_MEMBER, utilizationTone } from '../../lib/firmDashboard'
import { OptionPickerSheet, PickerField } from '../OptionPickerSheet'
import { Notice, Pill, SettingsCard } from '../SettingsUi'
import { ListRow, Meter, firmStyles } from './FirmUi'
import type { FirmTabProps } from './firmContext'
import { colors, radii, space } from '../../theme/tokens'

const TONE_COLOR = { neutral: colors.muted, danger: colors.danger, warning: colors.warning, success: colors.success } as const

function Tile({ value, label, tone, onPress }: { value: string; label: string; tone?: string; onPress?: () => void }) {
  const body = (
    <View style={[styles.tile, tone ? { backgroundColor: tone } : null]}>
      <Text style={[styles.tileValue, tone ? styles.onTone : null]}>{value}</Text>
      <Text style={[styles.tileLabel, tone ? styles.onTone : null]}>{label}</Text>
      {onPress ? <Ionicons name="chevron-forward" size={14} color={tone ? '#fff' : colors.muted} style={styles.tileChevron} /> : null}
    </View>
  )
  return onPress ? (
    <TouchableOpacity style={styles.tileWrap} onPress={onPress} accessibilityRole="button" activeOpacity={0.8}>
      {body}
    </TouchableOpacity>
  ) : (
    <View style={styles.tileWrap}>{body}</View>
  )
}

export function OverviewTab({
  data,
  caseload,
  abilities,
  canSeeTab,
  goToTab,
  refresh,
  onOpenAttorney,
}: FirmTabProps & { onOpenAttorney: (attorneyId: string) => void }) {
  const [officeCase, setOfficeCase] = useState<string | null>(null)
  const [savingCase, setSavingCase] = useState<string | null>(null)
  const [officeError, setOfficeError] = useState<string | null>(null)
  const metrics = data.metrics
  const cases = data.cases || []
  const offices = caseload?.offices || []
  const teams = caseload?.teams || []
  const unassignedCount = cases.filter((c) => c.unassigned).length
  const maxTeam = Math.max(1, ...teams.map((t) => t.activeCaseCount))
  const board = leaderboard(data.attorneys || [])
  const cases_ = canSeeTab('caseload')
  const team_ = canSeeTab('team')

  const moveCase = async (assessmentId: string, officeId: string) => {
    setSavingCase(assessmentId)
    setOfficeError(null)
    try {
      await setCaseOffice(assessmentId, officeId || null)
      await refresh()
    } catch {
      setOfficeError('Could not move the case. Try again.')
    } finally {
      setSavingCase(null)
    }
  }

  const officeName = (id: string | null | undefined) => offices.find((o) => o.officeId === id)?.name || 'Unassigned'

  return (
    <View>
      <View style={styles.grid}>
        <Tile tone={colors.primary} value={String(metrics.attorneyCount ?? 0)} label="Attorneys" onPress={team_ ? () => goToTab('team', { people: 'attorneys' }) : undefined} />
        <Tile tone="#2563eb" value={String(metrics.activeCases || 0)} label="Active cases" onPress={cases_ ? () => goToTab('caseload', { status: 'all' }) : undefined} />
        {metrics.feesCollectedFromPayments !== undefined ? (
          <Tile
            tone={colors.success}
            value={formatCurrency(metrics.feesCollectedFromPayments || 0)}
            label="Fees collected"
            onPress={canSeeTab('time') ? () => goToTab('time') : undefined}
          />
        ) : null}
        {metrics.firmROI !== undefined ? (
          <Tile tone={colors.warning} value={metrics.firmROI != null ? `${metrics.firmROI.toFixed(1)}x` : '—'} label="Marketing ROI" />
        ) : null}
        <Tile value={String(metrics.totalLeadsReceived || 0)} label="Leads received" onPress={cases_ ? () => goToTab('caseload', { status: 'all' }) : undefined} />
        <Tile value={String(metrics.acceptedCases || 0)} label="Accepted" onPress={cases_ ? () => goToTab('caseload', { status: 'accepted' }) : undefined} />
        <Tile value={String(metrics.retainedCases || 0)} label="Retained" onPress={cases_ ? () => goToTab('caseload', { status: 'retained' }) : undefined} />
        <Tile
          value={metrics.avgAttorneyRating ? metrics.avgAttorneyRating.toFixed(1) : 'N/A'}
          label="Avg. rating"
          onPress={team_ ? () => goToTab('team', { people: 'attorneys' }) : undefined}
        />
      </View>

      {unassignedCount > 0 ? (
        <View style={styles.banner}>
          <Ionicons name="warning-outline" size={18} color={colors.warning} />
          <Text style={styles.bannerText}>
            <Text style={styles.bold}>{unassignedCount}</Text> {unassignedCount === 1 ? 'case has' : 'cases have'} no owner assigned yet.
          </Text>
          {abilities.canAssignCases && cases_ ? (
            <TouchableOpacity onPress={() => goToTab('caseload', { status: 'all', member: UNASSIGNED_MEMBER })}>
              <Text style={styles.bannerAction}>Assign now</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      ) : null}

      <SettingsCard icon="speedometer-outline" title="Team workload">
        {teams.length === 0 ? (
          <Text style={firmStyles.muted}>No teams yet. Add teams to track workload distribution.</Text>
        ) : (
          teams.map((t) => (
            <TouchableOpacity key={t.teamId} disabled={!cases_} onPress={() => goToTab('caseload')} style={styles.bar}>
              <View style={firmStyles.rowBetween}>
                <Text style={styles.barLabel} numberOfLines={1}>
                  {t.name} <Text style={firmStyles.small}>· {t.memberCount} {t.memberCount === 1 ? 'member' : 'members'}</Text>
                </Text>
                <Text style={firmStyles.strong}>{t.activeCaseCount} cases</Text>
              </View>
              <Meter percent={Math.round((t.activeCaseCount / maxTeam) * 100)} />
            </TouchableOpacity>
          ))
        )}
      </SettingsCard>

      <SettingsCard icon="business-outline" title="Office capacity">
        {offices.length === 0 ? (
          <Text style={firmStyles.muted}>No offices yet. Add offices with a capacity to track utilization.</Text>
        ) : (
          offices.map((o) => {
            const util = o.utilization ?? null
            return (
              <TouchableOpacity key={o.officeId} disabled={!cases_} onPress={() => goToTab('caseload')} style={styles.bar}>
                <View style={firmStyles.rowBetween}>
                  <Text style={styles.barLabel} numberOfLines={1}>
                    {o.name}
                  </Text>
                  <Text style={firmStyles.strong}>
                    {o.assignedCases}
                    {o.capacity ? ` / ${o.capacity}` : ''}
                    {util != null ? <Text style={firmStyles.small}> ({util}%)</Text> : null}
                  </Text>
                </View>
                <Meter percent={util ?? Math.min(100, o.assignedCases * 10)} tone={TONE_COLOR[utilizationTone(util)]} />
              </TouchableOpacity>
            )
          })
        )}
      </SettingsCard>

      {offices.length >= 2 && cases.length > 0 ? (
        <SettingsCard
          icon="swap-horizontal-outline"
          title="Case assignment by office"
          subtitle="Move active cases between offices to balance capacity. Changes update the capacity meters above."
          right={<Pill label={`${cases.length} active`} />}
        >
          {officeError ? <Notice tone="danger" text={officeError} /> : null}
          {cases.map((c) => (
            <View key={c.assessmentId} style={styles.officeRow}>
              <View style={firmStyles.flex}>
                <Text style={firmStyles.strong} numberOfLines={1}>
                  {caseTitle(c, formatClaimType)}
                </Text>
                <Text style={firmStyles.small} numberOfLines={1}>
                  {[c.claimType ? formatClaimType(c.claimType) : '', c.venueCounty].filter(Boolean).join(' · ')}
                </Text>
              </View>
              <View style={styles.officePicker}>
                <PickerField value={officeName(c.officeId)} onPress={() => setOfficeCase(c.assessmentId)} disabled={savingCase === c.assessmentId} />
              </View>
            </View>
          ))}
        </SettingsCard>
      ) : null}

      <SettingsCard
        icon="trending-up-outline"
        title="Attorney performance"
        subtitle={abilities.canManageUsers && board.length ? 'Tap an attorney to view or edit their role, permissions, and profile.' : undefined}
      >
        {board.length === 0 ? (
          <Text style={firmStyles.muted}>No attorneys yet.</Text>
        ) : (
          board.map((r) => (
            <ListRow
              key={r.id}
              title={r.name}
              detail={`${r.accepted} accepted · ${formatCurrency(r.fees)} fees · ~${r.responseTimeHours}h response`}
              right={
                <View style={styles.rating}>
                  {r.responseTimeHours > 24 ? <Pill label="Slow" tone="danger" /> : null}
                  <Ionicons name="star" size={14} color="#facc15" />
                  <Text style={firmStyles.strong}>{Number(r.rating || 0).toFixed(1)}</Text>
                </View>
              }
              onPress={abilities.canManageUsers ? () => onOpenAttorney(r.id) : undefined}
            />
          ))
        )}
      </SettingsCard>

      <OptionPickerSheet
        visible={officeCase !== null}
        title="Move case to office"
        options={offices.map((o) => ({ value: o.officeId, label: o.name }))}
        selected={officeCase ? [cases.find((c) => c.assessmentId === officeCase)?.officeId || ''] : []}
        emptyLabel="Unassigned"
        onChange={(vals) => officeCase && void moveCase(officeCase, vals[0] || '')}
        onClose={() => setOfficeCase(null)}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginBottom: space.md },
  tileWrap: { flexBasis: '47%', flexGrow: 1 },
  tile: { backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, borderRadius: radii.md, padding: space.md, minHeight: 76 },
  tileValue: { fontSize: 22, fontWeight: '800', color: colors.text },
  tileLabel: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
  tileChevron: { position: 'absolute', top: space.md, right: space.sm },
  onTone: { color: '#fff' },
  banner: { flexDirection: 'row', alignItems: 'center', gap: space.sm, backgroundColor: colors.warningMuted, borderRadius: radii.md, padding: space.md, marginBottom: space.md },
  bannerText: { flex: 1, fontSize: 13, color: colors.warning },
  bannerAction: { fontSize: 13, fontWeight: '800', color: colors.warning, textDecorationLine: 'underline' },
  bold: { fontWeight: '800' },
  bar: { paddingVertical: space.sm },
  barLabel: { flex: 1, fontSize: 14, fontWeight: '600', color: colors.text },
  officeRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: space.xs },
  officePicker: { width: 150 },
  rating: { flexDirection: 'row', alignItems: 'center', gap: 4 },
})
