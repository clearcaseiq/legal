import { useCallback, useState } from 'react'
import {
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router'
import { Ionicons } from '@expo/vector-icons'
import { getApiErrorMessage, getLeadTasks, updateCaseTask, type CaseTaskRow } from '../../../src/lib/api'
import { InlineErrorBanner } from '../../../src/components/InlineErrorBanner'
import { ScreenState } from '../../../src/components/ScreenState'
import { CalendarDatePicker, formatDateKeyLong, toDateKey } from '../../../src/components/CalendarDatePicker'
import { describeStageUnlock, isAiTask, isTaskDone, subtaskProgress, toggleSubtaskDone } from '../../../src/lib/caseTasks'
import { colors, radii, shadows, space } from '../../../src/theme/tokens'

const PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const
type Priority = (typeof PRIORITIES)[number]

function formatDate(iso?: string | null) {
  if (!iso) return null
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return null
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

function assigneeLabel(task: CaseTaskRow) {
  if (task.assignedTo) return task.assignedTo
  if (task.assignedRole === 'client') return 'Client'
  if (task.assignedRole) return task.assignedRole.charAt(0).toUpperCase() + task.assignedRole.slice(1)
  return 'Unassigned'
}

function Detail({ label, value }: { label: string; value: string | null | undefined }) {
  if (!value) return null
  return (
    <View style={styles.detailRow}>
      <Text style={styles.detailLabel}>{label}</Text>
      <Text style={styles.detailValue}>{value}</Text>
    </View>
  )
}

export default function TaskDetailScreen() {
  const { taskId, leadId, caseLabel } = useLocalSearchParams<{ taskId: string; leadId?: string; caseLabel?: string }>()
  const scopedLeadId = typeof leadId === 'string' && leadId ? leadId : null

  const [task, setTask] = useState<CaseTaskRow | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [notesDraft, setNotesDraft] = useState('')
  const [datePickerOpen, setDatePickerOpen] = useState(false)

  const load = useCallback(async () => {
    if (!scopedLeadId || !taskId) {
      setError('This task could not be found.')
      setLoading(false)
      return
    }
    try {
      const rows = await getLeadTasks(scopedLeadId)
      const found = rows.find((row) => row.id === taskId) ?? null
      setTask(found)
      setNotesDraft(found?.notes ?? '')
      setError(found ? null : 'This task no longer exists. It may have been deleted or merged into another task.')
    } catch (err: unknown) {
      setError(getApiErrorMessage(err))
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [scopedLeadId, taskId])

  useFocusEffect(
    useCallback(() => {
      void load()
    }, [load])
  )

  async function save(key: string, payload: Parameters<typeof updateCaseTask>[2], successMessage?: string) {
    if (!task || !scopedLeadId || busy) return
    setBusy(key)
    setError(null)
    setNotice(null)
    try {
      const updated = await updateCaseTask(scopedLeadId, task.id, payload)
      setTask((current) => (current ? { ...current, ...payload, ...(updated as Partial<CaseTaskRow>) } : current))
      const unlock = describeStageUnlock((updated as any)?.stageUnlock)
      if (unlock || successMessage) setNotice(unlock ?? successMessage ?? null)
    } catch (err: unknown) {
      setError(getApiErrorMessage(err))
      await load()
    } finally {
      setBusy(null)
    }
  }

  if (loading) {
    return <ScreenState title="Loading task" message="Fetching the task details." loading />
  }

  if (!task) {
    return (
      <ScreenState
        title="Task not found"
        message={error ?? 'This task could not be loaded.'}
        actionLabel="Go back"
        onAction={() => router.back()}
      />
    )
  }

  const done = isTaskDone(task.status)
  const subtasks = task.subtasks ?? []
  const { remaining, total } = subtaskProgress(subtasks)
  const todayKey = toDateKey(new Date())
  const dueKey = task.dueDate ? toDateKey(new Date(task.dueDate)) : null
  const overdue = !done && dueKey !== null && dueKey < todayKey
  const notesChanged = (task.notes ?? '') !== notesDraft
  const stage = [task.workflowPhase, task.workflowStage].filter(Boolean).join(' · ')

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load() }} />}
    >
      {typeof caseLabel === 'string' && caseLabel ? <Text style={styles.caseLabel}>{caseLabel}</Text> : null}
      <Text style={[styles.title, done && styles.titleDone]}>{task.title}</Text>

      <View style={styles.chips}>
        <View style={[styles.chip, done ? styles.chipDone : overdue ? styles.chipOverdue : null]}>
          <Text style={[styles.chipText, done ? styles.chipTextDone : overdue ? styles.chipTextOverdue : null]}>
            {done ? 'Completed' : overdue ? 'Overdue' : 'Open'}
          </Text>
        </View>
        {isAiTask(task.taskType) ? (
          <View style={styles.chip}>
            <Ionicons name="sparkles" size={11} color={colors.primaryDark} />
            <Text style={styles.chipText}>Rose</Text>
          </View>
        ) : null}
      </View>

      {error ? <InlineErrorBanner message={error} onAction={() => setError(null)} actionLabel="Dismiss" /> : null}
      {notice ? (
        <View style={styles.notice}>
          <Ionicons name="checkmark-circle" size={18} color={colors.success} />
          <Text style={styles.noticeText}>{notice}</Text>
        </View>
      ) : null}

      <TouchableOpacity
        style={[styles.primaryButton, done && styles.secondaryButton]}
        onPress={() => void save('status', { status: done ? 'open' : 'done' }, done ? 'Task reopened.' : 'Task completed.')}
        disabled={busy !== null}
        activeOpacity={0.85}
        accessibilityRole="button"
      >
        {busy === 'status' ? (
          <ActivityIndicator color={done ? colors.primary : '#fff'} />
        ) : (
          <>
            <Ionicons name={done ? 'refresh' : 'checkmark-circle-outline'} size={20} color={done ? colors.primary : '#fff'} />
            <Text style={[styles.primaryButtonText, done && styles.secondaryButtonText]}>
              {done ? 'Reopen task' : 'Mark complete'}
            </Text>
          </>
        )}
      </TouchableOpacity>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>Details</Text>
        <TouchableOpacity
          style={styles.detailRow}
          onPress={() => setDatePickerOpen(true)}
          disabled={busy !== null}
          activeOpacity={0.7}
          accessibilityRole="button"
          accessibilityLabel="Change due date"
        >
          <Text style={styles.detailLabel}>Due</Text>
          <View style={styles.detailEdit}>
            <Text style={[styles.detailValue, overdue && styles.detailValueOverdue]}>
              {formatDate(task.dueDate) ?? 'No due date'}
            </Text>
            {busy === 'due' ? <ActivityIndicator size="small" color={colors.primary} /> : <Ionicons name="calendar-outline" size={16} color={colors.primary} />}
          </View>
        </TouchableOpacity>
        <Detail label="Assigned to" value={assigneeLabel(task)} />
        <Detail label="Workflow stage" value={stage || null} />
        <Detail label="Created by" value={task.createdByName ?? null} />
        <Detail label="Created" value={formatDate(task.createdAt)} />
        <Detail label="Completed" value={done ? formatDate(task.completedAt) : null} />

        <Text style={[styles.detailLabel, styles.priorityLabel]}>Priority</Text>
        <View style={styles.pillRow}>
          {PRIORITIES.map((p) => {
            const on = String(task.priority || '').toLowerCase() === p
            return (
              <TouchableOpacity
                key={p}
                style={[styles.pill, on && styles.pillOn]}
                onPress={() => { if (!on) void save('priority', { priority: p as Priority }) }}
                disabled={busy !== null}
                activeOpacity={0.85}
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
              >
                <Text style={[styles.pillText, on && styles.pillTextOn]}>{p}</Text>
              </TouchableOpacity>
            )
          })}
        </View>
      </View>

      {total > 0 ? (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>
            Checklist · {remaining > 0 ? `${remaining} of ${total} open` : `all ${total} done`}
          </Text>
          {subtasks.map((s) => (
            <TouchableOpacity
              key={s.id}
              style={styles.checkItem}
              onPress={() => void save(`sub:${s.id}`, { subtasks: toggleSubtaskDone(subtasks, s.id) })}
              disabled={busy !== null}
              activeOpacity={0.7}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: s.done }}
            >
              {busy === `sub:${s.id}` ? (
                <ActivityIndicator size="small" color={colors.primary} />
              ) : (
                <Ionicons name={s.done ? 'checkmark-circle' : 'ellipse-outline'} size={20} color={s.done ? colors.success : colors.muted} />
              )}
              <Text style={[styles.checkText, s.done && styles.checkTextDone]}>{s.title}</Text>
            </TouchableOpacity>
          ))}
        </View>
      ) : null}

      <View style={styles.card}>
        <Text style={styles.cardTitle}>Notes</Text>
        <TextInput
          style={styles.notesInput}
          value={notesDraft}
          onChangeText={setNotesDraft}
          placeholder="Add details for whoever picks this up"
          placeholderTextColor={colors.muted}
          multiline
        />
        {notesChanged ? (
          <TouchableOpacity
            style={styles.saveNotes}
            onPress={() => void save('notes', { notes: notesDraft.trim() ? notesDraft : null }, 'Notes saved.')}
            disabled={busy !== null}
            activeOpacity={0.85}
          >
            {busy === 'notes' ? <ActivityIndicator color="#fff" /> : <Text style={styles.saveNotesText}>Save notes</Text>}
          </TouchableOpacity>
        ) : null}
      </View>

      <TouchableOpacity
        style={styles.openCase}
        onPress={() => router.push({ pathname: '/(app)/lead/[id]', params: { id: scopedLeadId!, tab: 'tasks' } })}
        activeOpacity={0.7}
      >
        <Text style={styles.openCaseText}>Open case</Text>
        <Ionicons name="chevron-forward" size={18} color={colors.primary} />
      </TouchableOpacity>

      <CalendarDatePicker
        visible={datePickerOpen}
        value={dueKey && dueKey >= todayKey ? dueKey : todayKey}
        minDate={todayKey}
        onSelect={(key) => void save('due', { dueDate: key }, `Due date set to ${formatDateKeyLong(key) || key}.`)}
        onClose={() => setDatePickerOpen(false)}
        title="Due date"
      />
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.surface },
  content: { padding: space.lg, paddingBottom: space.xxl, gap: space.md },
  caseLabel: { fontSize: 13, fontWeight: '700', color: colors.textSecondary, textTransform: 'uppercase', letterSpacing: 0.5 },
  title: { fontSize: 22, fontWeight: '800', color: colors.text },
  titleDone: { color: colors.textSecondary, textDecorationLine: 'line-through' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  chipDone: { backgroundColor: colors.successMuted },
  chipOverdue: { borderColor: colors.danger },
  chipText: { fontSize: 12, fontWeight: '800', color: colors.primaryDark },
  chipTextDone: { color: colors.success },
  chipTextOverdue: { color: colors.danger },
  notice: {
    minHeight: 44,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.successMuted,
    paddingHorizontal: space.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
  },
  noticeText: { flex: 1, fontSize: 14, fontWeight: '700', color: colors.text },
  primaryButton: {
    minHeight: 52,
    borderRadius: radii.lg,
    backgroundColor: colors.primary,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm,
    ...shadows.soft,
  },
  secondaryButton: { backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border },
  primaryButtonText: { color: '#fff', fontSize: 16, fontWeight: '800' },
  secondaryButtonText: { color: colors.primary },
  card: {
    backgroundColor: colors.card,
    borderRadius: radii.lg,
    padding: space.lg,
    borderWidth: 1,
    borderColor: colors.border,
    ...shadows.soft,
  },
  cardTitle: { fontSize: 15, fontWeight: '800', color: colors.text, marginBottom: space.sm },
  detailRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: space.md,
    minHeight: 40,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  detailLabel: { fontSize: 13, fontWeight: '700', color: colors.textSecondary },
  detailValue: { flexShrink: 1, fontSize: 14, fontWeight: '700', color: colors.text, textAlign: 'right' },
  detailValueOverdue: { color: colors.danger },
  detailEdit: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  priorityLabel: { marginTop: space.md },
  pillRow: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginTop: space.sm },
  pill: {
    paddingHorizontal: space.md,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
  },
  pillOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  pillText: { fontSize: 13, fontWeight: '800', color: colors.text, textTransform: 'capitalize' },
  pillTextOn: { color: '#fff' },
  checkItem: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, minHeight: 40, paddingVertical: 6 },
  checkText: { flex: 1, fontSize: 14, lineHeight: 20, color: colors.text },
  checkTextDone: { color: colors.textSecondary, textDecorationLine: 'line-through' },
  notesInput: {
    minHeight: 96,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.md,
    color: colors.text,
    fontSize: 15,
    textAlignVertical: 'top',
    backgroundColor: colors.surface,
  },
  saveNotes: {
    marginTop: space.sm,
    minHeight: 44,
    borderRadius: radii.md,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveNotesText: { color: '#fff', fontSize: 15, fontWeight: '800' },
  openCase: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, minHeight: 44 },
  openCaseText: { fontSize: 15, fontWeight: '700', color: colors.primary },
})
