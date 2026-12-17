/**
 * Case Tasks tab — same four subtabs as the web workspace:
 * Queue, Workflow, Ask Copilot, Rose.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ActivityIndicator, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { router } from 'expo-router'
import {
  createCaseTasksFromReadiness,
  getApiErrorMessage,
  getLeadTasks,
  updateCaseTask,
  type CaseTaskRow,
} from '../../lib/api'
import { groupTasksByWorkflow, isAiTask, isOpenCaseTask, isTaskDone, layoutTaskSection, taskDueChip } from '../../lib/caseTasks'
import { caseTabForTaskAction, resolveTaskPrimaryAction } from '../../lib/taskPrimaryActions'
import { WorkflowCard } from '../CaseWorkspaceCards'
import { Pill } from '../SettingsUi'
import { CopilotPane, RosePane } from './CaseAiPanes'
import { colors, radii, space } from '../../theme/tokens'

export const TASK_SUBS = [
  { id: 'queue', label: 'Queue' },
  { id: 'workflow', label: 'Workflow' },
  { id: 'copilot', label: 'Ask Copilot' },
  { id: 'rose', label: 'Rose' },
] as const

export type TaskSub = (typeof TASK_SUBS)[number]['id']

export function toTaskSub(value?: string | null): TaskSub {
  const key = String(value || '').toLowerCase()
  if (key === 'workflow') return 'workflow'
  if (key === 'copilot' || key === 'ai' || key === 'companion' || key === 'ai-copilot') return 'copilot'
  if (key === 'rose' || key === 'ai-manager' || key === 'ai-case-manager') return 'rose'
  return 'queue'
}

const BLURB: Record<TaskSub, string> = {
  queue: 'Primary work queue for this case — recommended next steps, assignments, and open items.',
  workflow: "Your firm's standard pipeline for this case — check off steps and track progress stage by stage.",
  copilot: 'Ask about facts, blockers, and next moves. Answers are grounded in this case file.',
  rose: 'Rose reviews this case, raises next tasks, and surfaces the AI Case Coach feed.',
}

const TITLE: Record<TaskSub, string> = {
  queue: 'Tasks · Queue',
  workflow: 'Tasks · Workflow',
  copilot: 'Tasks · Ask Copilot',
  rose: 'Tasks · Rose',
}

const PRIORITY_LABEL: Record<string, string> = {
  urgent: 'Urgent',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
}

type GroupBy = 'workflow' | 'due'

type Props = {
  leadId: string
  caseLabel: string
  sub?: string | null
  onSubChange?: (sub: TaskSub) => void
  /** Keep the case overview's task list in sync after completes / generate. */
  onTasksChanged?: (tasks: CaseTaskRow[]) => void
}

export function CaseTasksPanel({ leadId, caseLabel, sub, onSubChange, onTasksChanged }: Props) {
  const [active, setActive] = useState<TaskSub>(() => toTaskSub(sub))
  const [tasks, setTasks] = useState<CaseTaskRow[]>([])
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [generating, setGenerating] = useState(false)
  const [groupBy, setGroupBy] = useState<GroupBy>('workflow')
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [notice, setNotice] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null)
  const onTasksChangedRef = useRef(onTasksChanged)
  onTasksChangedRef.current = onTasksChanged

  useEffect(() => {
    if (sub) setActive(toTaskSub(sub))
  }, [sub])

  const select = (next: TaskSub) => {
    setActive(next)
    onSubChange?.(next)
  }

  const load = useCallback(async () => {
    try {
      const rows = await getLeadTasks(leadId)
      setTasks(rows)
      onTasksChangedRef.current?.(rows)
    } catch (err) {
      setNotice({ tone: 'err', text: getApiErrorMessage(err) })
    } finally {
      setLoading(false)
    }
  }, [leadId])

  useEffect(() => {
    setLoading(true)
    void load()
  }, [load])

  const workTasks = useMemo(() => tasks.filter((t) => String(t.taskType || '') !== 'time_entry'), [tasks])
  const open = useMemo(() => workTasks.filter(isOpenCaseTask), [workTasks])
  const done = useMemo(() => workTasks.filter((t) => isTaskDone(t.status)), [workTasks])
  const today = useMemo(() => new Date(new Date().setHours(0, 0, 0, 0)).getTime(), [])
  const overdue = open.filter((t) => t.dueDate && new Date(t.dueDate).getTime() < today).length
  const dueSoon = open.filter((t) => {
    if (!t.dueDate) return false
    const ts = new Date(t.dueDate).getTime()
    return ts >= today && ts <= today + 7 * 86400000
  }).length

  const byWorkflow = useMemo(() => groupTasksByWorkflow(workTasks), [workTasks])

  const byDue = useMemo(() => {
    const rank: Record<string, number> = { urgent: 0, high: 1, medium: 2, low: 3 }
    const sort = (a: CaseTaskRow, b: CaseTaskRow) => {
      const ad = a.dueDate ? new Date(a.dueDate).getTime() : Number.POSITIVE_INFINITY
      const bd = b.dueDate ? new Date(b.dueDate).getTime() : Number.POSITIVE_INFINITY
      return (
        Number(isTaskDone(a.status)) - Number(isTaskDone(b.status)) ||
        ad - bd ||
        (rank[String(a.priority || '').toLowerCase()] ?? 9) - (rank[String(b.priority || '').toLowerCase()] ?? 9)
      )
    }
    const buckets: Array<{ key: string; label: string; items: CaseTaskRow[] }> = [
      { key: 'overdue', label: 'Overdue', items: [] },
      { key: 'today', label: 'Due today', items: [] },
      { key: 'week', label: 'Due within 7 days', items: [] },
      { key: 'later', label: 'Later', items: [] },
      { key: 'none', label: 'No due date', items: [] },
      { key: 'done', label: 'Done', items: [] },
    ]
    for (const t of workTasks) {
      if (isTaskDone(t.status)) {
        buckets[5].items.push(t)
        continue
      }
      if (!t.dueDate) {
        buckets[4].items.push(t)
        continue
      }
      const ts = new Date(t.dueDate).getTime()
      if (ts < today) buckets[0].items.push(t)
      else if (ts < today + 86400000) buckets[1].items.push(t)
      else if (ts <= today + 7 * 86400000) buckets[2].items.push(t)
      else buckets[3].items.push(t)
    }
    return buckets
      .map((b) => ({ ...b, items: b.items.sort(sort) }))
      .filter((b) => b.items.length > 0)
  }, [workTasks, today])

  const complete = async (task: CaseTaskRow) => {
    if (busyId || isTaskDone(task.status)) return
    setBusyId(task.id)
    setNotice(null)
    setTasks((cur) => cur.map((t) => (t.id === task.id ? { ...t, status: 'done' } : t)))
    try {
      await updateCaseTask(leadId, task.id, { status: 'done' })
      await load()
    } catch (err) {
      setNotice({ tone: 'err', text: getApiErrorMessage(err) })
      await load()
    } finally {
      setBusyId(null)
    }
  }

  const generate = async () => {
    setGenerating(true)
    setNotice(null)
    try {
      const res = await createCaseTasksFromReadiness(leadId)
      setNotice({
        tone: 'ok',
        text: res.createdCount
          ? `Added ${res.createdCount} task${res.createdCount === 1 ? '' : 's'} from case readiness.`
          : 'No new tasks needed. The case is on track.',
      })
      await load()
    } catch (err) {
      setNotice({ tone: 'err', text: getApiErrorMessage(err) })
    } finally {
      setGenerating(false)
    }
  }

  const openTask = (task: CaseTaskRow) =>
    router.push({ pathname: '/(app)/task/[taskId]', params: { taskId: task.id, leadId, caseLabel } })

  const runPrimary = (task: CaseTaskRow) => {
    const action = resolveTaskPrimaryAction(task)
    const done = isTaskDone(task.status)
    if (!action) return openTask(task)
    if (action.kind === 'open_workflow') {
      select('workflow')
      return
    }
    const tab = caseTabForTaskAction(action.kind, { done })
    if (tab) {
      router.push({ pathname: '/(app)/lead/[id]', params: { id: leadId, tab } })
      return
    }
    openTask(task)
  }

  const renderTask = (task: CaseTaskRow) => (
    <QueueTaskRow
      key={task.id}
      task={task}
      busy={busyId === task.id}
      onComplete={() => void complete(task)}
      onOpen={() => openTask(task)}
      onPrimary={() => runPrimary(task)}
    />
  )

  const isPhaseOpen = (key: string, items: CaseTaskRow[]) => {
    if (key in collapsed) return !collapsed[key]
    // Match web: collapse a phase only when every task in it is done.
    return !(items.length > 0 && items.every((t) => isTaskDone(t.status)))
  }
  const togglePhase = (key: string, items: CaseTaskRow[]) =>
    setCollapsed((prev) => ({ ...prev, [key]: isPhaseOpen(key, items) }))

  return (
    <View style={styles.wrap}>
      <View style={styles.subtabs} accessibilityRole="tablist">
        {TASK_SUBS.map((s) => {
          const on = active === s.id
          return (
            <TouchableOpacity
              key={s.id}
              style={[styles.subtab, on && styles.subtabOn]}
              onPress={() => select(s.id)}
              accessibilityRole="tab"
              accessibilityState={{ selected: on }}
            >
              <Text style={[styles.subtabText, on && styles.subtabTextOn]} numberOfLines={1}>
                {s.label}
              </Text>
            </TouchableOpacity>
          )
        })}
      </View>

      <View style={styles.header}>
        <View style={styles.headerIcon}>
          <Ionicons
            name={active === 'queue' ? 'checkbox-outline' : active === 'workflow' ? 'git-branch-outline' : active === 'copilot' ? 'sparkles-outline' : 'hardware-chip-outline'}
            size={18}
            color={colors.primary}
          />
        </View>
        <View style={styles.flex}>
          <Text style={styles.headerTitle}>{TITLE[active]}</Text>
          <Text style={styles.headerBlurb}>{BLURB[active]}</Text>
        </View>
      </View>

      {active === 'queue' ? (
        <View style={styles.queue}>
          <View style={styles.stats}>
            <Stat label="Open" value={open.length} />
            <Stat label="Done" value={done.length} tone={done.length ? colors.success : colors.text} />
            <Stat label="Overdue" value={overdue} tone={overdue ? colors.danger : colors.text} />
            <Stat label="Due ≤ 7d" value={dueSoon} />
          </View>

          <View style={styles.actions}>
            <TouchableOpacity style={styles.secondaryBtn} onPress={() => void generate()} disabled={generating}>
              {generating ? <ActivityIndicator size="small" color={colors.primary} /> : <Ionicons name="sparkles" size={16} color={colors.primary} />}
              <Text style={styles.secondaryBtnText}>Auto-generate</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.primaryBtn}
              onPress={() => router.push({ pathname: '/(app)/tasks', params: { leadId, caseLabel } })}
            >
              <Ionicons name="add" size={18} color="#fff" />
              <Text style={styles.primaryBtnText}>Add task</Text>
            </TouchableOpacity>
          </View>

          <Text style={styles.hint}>Completing a task updates Workflow automatically. Use the Workflow tab for pipeline progress.</Text>

          {notice ? <Text style={notice.tone === 'ok' ? styles.ok : styles.err}>{notice.text}</Text> : null}

          <View style={styles.groupToggle}>
            {(['workflow', 'due'] as GroupBy[]).map((g) => (
              <TouchableOpacity key={g} style={[styles.groupChip, groupBy === g && styles.groupChipOn]} onPress={() => setGroupBy(g)}>
                <Text style={[styles.groupChipText, groupBy === g && styles.groupChipTextOn]}>
                  {g === 'workflow' ? 'By workflow' : 'By due date'}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          {loading ? (
            <ActivityIndicator color={colors.primary} style={{ marginVertical: space.lg }} />
          ) : workTasks.length === 0 ? (
            <Text style={styles.empty}>No tasks for this case. Auto-generate from readiness or add one.</Text>
          ) : groupBy === 'workflow' && byWorkflow.length > 0 ? (
            byWorkflow.map((phase) => {
              const key = `wf:${phase.phaseOrder}:${phase.phase}`
              const items = phase.stages.flatMap((s) => s.items)
              const openPhase = isPhaseOpen(key, items)
              return (
                <View key={key} style={styles.phaseCard}>
                  <TouchableOpacity style={styles.phaseHead} onPress={() => togglePhase(key, items)} accessibilityRole="button">
                    <Ionicons name={openPhase ? 'chevron-down' : 'chevron-forward'} size={16} color={colors.muted} />
                    <Text style={styles.phaseTitle} numberOfLines={1}>
                      {phase.phase}
                    </Text>
                    <Text style={styles.phaseCounts}>
                      <Text style={styles.countOpen}>{phase.openCount} open</Text>
                      {' · '}
                      <Text style={styles.countDone}>{phase.doneCount} done</Text>
                      {' · '}
                      {phase.total} total
                    </Text>
                  </TouchableOpacity>
                  {openPhase
                    ? phase.stages.map((stage) => (
                        <View key={`${stage.stageOrder}:${stage.stage}`}>
                          {phase.stages.length > 1 || stage.stage !== phase.phase ? (
                            <Text style={styles.stageTitle}>{stage.stage}</Text>
                          ) : null}
                          <TaskSection items={stage.items} renderTask={renderTask} />
                        </View>
                      ))
                    : null}
                </View>
              )
            })
          ) : (
            byDue.map((bucket) => (
              <View key={bucket.key} style={styles.phaseCard}>
                <Text style={styles.stageTitle}>{bucket.label}</Text>
                <TaskSection items={bucket.items} renderTask={renderTask} alwaysShowDone={bucket.key === 'done'} />
              </View>
            ))
          )}
        </View>
      ) : null}

      {active === 'workflow' ? <WorkflowCard leadId={leadId} /> : null}
      {active === 'copilot' ? <CopilotPane leadId={leadId} embedded /> : null}
      {active === 'rose' ? <RosePane leadId={leadId} embedded onOpenQueue={() => select('queue')} /> : null}
    </View>
  )
}

function TaskSection({
  items,
  renderTask,
  alwaysShowDone = false,
}: {
  items: CaseTaskRow[]
  renderTask: (task: CaseTaskRow) => ReactNode
  alwaysShowDone?: boolean
}) {
  const [showDone, setShowDone] = useState(false)
  const [closedGroups, setClosedGroups] = useState<Record<string, boolean>>({})
  const { entries, doneCount } = layoutTaskSection(items, alwaysShowDone || showDone)
  return (
    <>
      {entries.map((e) => {
        if (e.kind === 'task') return renderTask(e.task)
        const open = !closedGroups[e.key]
        return (
          <View key={e.key} style={styles.groupBlock}>
            <TouchableOpacity
              style={styles.groupHead}
              onPress={() => setClosedGroups((prev) => ({ ...prev, [e.key]: open }))}
              accessibilityRole="button"
              accessibilityState={{ expanded: open }}
            >
              <Ionicons name={open ? 'chevron-down' : 'chevron-forward'} size={14} color={colors.muted} />
              <Text style={styles.groupTitle} numberOfLines={1}>
                {e.label}
              </Text>
              <Text style={styles.phaseCounts}>
                {e.doneCount}/{e.total} done
              </Text>
            </TouchableOpacity>
            {open ? <View style={styles.groupMembers}>{e.members.map(renderTask)}</View> : null}
          </View>
        )
      })}
      {!alwaysShowDone && doneCount > 0 ? (
        <TouchableOpacity style={styles.showDone} onPress={() => setShowDone((v) => !v)} accessibilityRole="button">
          <Text style={styles.showDoneText}>{showDone ? 'Hide completed' : `Show ${doneCount} completed`}</Text>
        </TouchableOpacity>
      ) : null}
    </>
  )
}

function QueueTaskRow({
  task,
  busy,
  onComplete,
  onOpen,
  onPrimary,
}: {
  task: CaseTaskRow
  busy: boolean
  onComplete: () => void
  onOpen: () => void
  onPrimary: () => void
}) {
  const done = isTaskDone(task.status)
  const chip = done ? null : taskDueChip(task.dueDate)
  const action = resolveTaskPrimaryAction(task)
  const actionLabel = done ? action?.doneLabel || 'View' : action?.label || 'Open'
  const priority = PRIORITY_LABEL[String(task.priority || '').toLowerCase()] || 'Medium'
  const assignee = task.assignedTo || (done ? 'Auto' : 'Unassigned')
  const notes = task.notes && !task.notes.startsWith('From workflow:') ? task.notes : null

  return (
    <View style={[styles.taskRow, done && styles.taskRowDone]}>
      <TouchableOpacity
        style={styles.checkbox}
        onPress={onComplete}
        disabled={busy || done}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: done, disabled: busy || done }}
        accessibilityLabel={done ? `${task.title} completed` : `Mark "${task.title}" complete`}
      >
        {busy ? (
          <ActivityIndicator size="small" color={colors.primary} />
        ) : (
          <Ionicons
            name={done ? 'checkmark-circle' : chip?.tone === 'danger' ? 'alert-circle' : 'ellipse-outline'}
            size={22}
            color={done ? colors.success : chip?.tone === 'danger' ? colors.danger : colors.muted}
          />
        )}
      </TouchableOpacity>

      <TouchableOpacity style={styles.taskBody} onPress={onOpen} activeOpacity={0.85}>
        <Text style={[styles.taskTitle, done && styles.taskTitleDone]} numberOfLines={2}>
          {task.title}
        </Text>
        <View style={styles.chipRow}>
          {!done ? <Pill label={priority} tone={priority === 'High' || priority === 'Urgent' ? 'danger' : 'neutral'} /> : null}
          {chip ? <Pill label={chip.label} tone={chip.tone === 'danger' ? 'danger' : chip.tone === 'warning' ? 'warning' : 'neutral'} /> : null}
          {isAiTask(task.taskType) ? <Pill label={task.taskType === 'question' ? 'Rose-Q' : 'Rose'} tone="brand" /> : null}
          {task.reviewStatus === 'pending' ? <Pill label="Pending review" tone="warning" /> : null}
          {done && task.completedAt ? (
            <Text style={styles.doneMeta}>Done {new Date(task.completedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</Text>
          ) : null}
        </View>
        {notes ? (
          <Text style={styles.notes} numberOfLines={2}>
            {notes}
          </Text>
        ) : null}
        <Text style={styles.assignee} numberOfLines={1}>
          <Ionicons name="person-outline" size={12} color={colors.muted} /> {assignee}
        </Text>
      </TouchableOpacity>

      <TouchableOpacity
        style={[styles.actionBtn, done ? styles.actionBtnDone : styles.actionBtnLive]}
        onPress={onPrimary}
        accessibilityRole="button"
        accessibilityLabel={actionLabel}
      >
        <Text style={[styles.actionBtnText, done ? styles.actionBtnTextDone : styles.actionBtnTextLive]}>{actionLabel}</Text>
      </TouchableOpacity>
    </View>
  )
}

function Stat({ label, value, tone = colors.text }: { label: string; value: number; tone?: string }) {
  return (
    <View style={styles.stat}>
      <Text style={[styles.statValue, { color: tone }]}>{value}</Text>
      <Text style={styles.statLabel}>{label}</Text>
    </View>
  )
}

const styles = StyleSheet.create({
  wrap: { gap: space.md },
  flex: { flex: 1 },
  subtabs: {
    flexDirection: 'row',
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    marginHorizontal: -space.lg,
    paddingHorizontal: space.lg,
  },
  subtab: { paddingVertical: 10, paddingHorizontal: space.sm, marginRight: space.sm, borderBottomWidth: 2, borderBottomColor: 'transparent' },
  subtabOn: { borderBottomColor: colors.primary },
  subtabText: { fontSize: 13, fontWeight: '600', color: colors.textSecondary },
  subtabTextOn: { color: colors.primaryDark, fontWeight: '800' },
  header: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md },
  headerIcon: {
    width: 36,
    height: 36,
    borderRadius: radii.md,
    backgroundColor: colors.primary + '14',
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: { fontSize: 15, fontWeight: '800', color: colors.text },
  headerBlurb: { fontSize: 12, lineHeight: 17, color: colors.textSecondary, marginTop: 2 },
  queue: { gap: space.md },
  stats: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  stat: {
    flexGrow: 1,
    flexBasis: '22%',
    minWidth: 70,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.md,
    paddingVertical: space.sm,
    paddingHorizontal: space.sm,
    alignItems: 'center',
  },
  statValue: { fontSize: 18, fontWeight: '800' },
  statLabel: { fontSize: 10, fontWeight: '700', color: colors.textSecondary, textTransform: 'uppercase', marginTop: 2 },
  actions: { flexDirection: 'row', gap: space.sm },
  secondaryBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.md,
    paddingVertical: 11,
    backgroundColor: colors.card,
  },
  secondaryBtnText: { fontSize: 13, fontWeight: '700', color: colors.text },
  primaryBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    borderRadius: radii.md,
    paddingVertical: 11,
    backgroundColor: colors.primary,
  },
  primaryBtnText: { fontSize: 13, fontWeight: '800', color: '#fff' },
  hint: { fontSize: 12, lineHeight: 17, color: colors.textSecondary },
  ok: { fontSize: 13, color: colors.success },
  err: { fontSize: 13, color: colors.danger },
  groupToggle: {
    flexDirection: 'row',
    alignSelf: 'flex-start',
    backgroundColor: colors.surface,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 2,
  },
  groupChip: { paddingHorizontal: space.md, paddingVertical: 6, borderRadius: radii.sm },
  groupChipOn: { backgroundColor: colors.card },
  groupChipText: { fontSize: 12, fontWeight: '600', color: colors.textSecondary },
  groupChipTextOn: { color: colors.text, fontWeight: '800' },
  phaseCard: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.lg,
    backgroundColor: colors.card,
    overflow: 'hidden',
  },
  phaseHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: space.md,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  phaseTitle: { flex: 1, fontSize: 14, fontWeight: '800', color: colors.text },
  phaseCounts: { fontSize: 11, color: colors.textSecondary },
  countOpen: { fontWeight: '800', color: colors.text },
  countDone: { fontWeight: '700', color: colors.success },
  stageTitle: {
    fontSize: 11,
    fontWeight: '800',
    color: colors.muted,
    textTransform: 'uppercase',
    letterSpacing: 0.4,
    paddingHorizontal: space.md,
    paddingTop: space.md,
    paddingBottom: 4,
  },
  groupBlock: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  groupHead: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: space.md, paddingVertical: space.sm },
  groupTitle: { flex: 1, fontSize: 13, fontWeight: '700', color: colors.text },
  groupMembers: { marginLeft: space.md, borderLeftWidth: 2, borderLeftColor: colors.primary + '33' },
  showDone: { paddingHorizontal: space.md, paddingVertical: space.sm },
  showDoneText: { fontSize: 12, fontWeight: '700', color: colors.primary },
  taskRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: space.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  taskRowDone: { opacity: 0.85 },
  checkbox: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  taskBody: { flex: 1, gap: 4 },
  taskTitle: { fontSize: 15, fontWeight: '700', color: colors.text },
  taskTitleDone: { textDecorationLine: 'line-through', color: colors.muted, fontWeight: '600' },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, alignItems: 'center' },
  notes: { fontSize: 12, lineHeight: 17, color: colors.textSecondary },
  assignee: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
  doneMeta: { fontSize: 11, fontWeight: '600', color: colors.success },
  actionBtn: {
    minWidth: 64,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: radii.sm,
    alignItems: 'center',
    alignSelf: 'center',
  },
  actionBtnLive: { backgroundColor: colors.primary },
  actionBtnDone: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
  actionBtnText: { fontSize: 12, fontWeight: '800' },
  actionBtnTextLive: { color: '#fff' },
  actionBtnTextDone: { color: colors.textSecondary },
  empty: { fontSize: 14, color: colors.textSecondary, textAlign: 'center', paddingVertical: space.xl },
})
