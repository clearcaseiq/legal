/**
 * Case Tasks tab — same four subtabs as the web workspace:
 * Queue, Workflow, Ask Copilot, Rose.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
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
import { isAiTask, isOpenCaseTask, isTaskDone } from '../../lib/caseTasks'
import { WorkflowCard } from '../CaseWorkspaceCards'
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

  const open = useMemo(() => tasks.filter(isOpenCaseTask), [tasks])
  const done = useMemo(() => tasks.filter((t) => String(t.taskType || '') !== 'time_entry' && isTaskDone(t.status)), [tasks])
  const today = useMemo(() => new Date(new Date().setHours(0, 0, 0, 0)).getTime(), [])
  const overdue = open.filter((t) => t.dueDate && new Date(t.dueDate).getTime() < today).length
  const dueSoon = open.filter((t) => {
    if (!t.dueDate) return false
    const ts = new Date(t.dueDate).getTime()
    return ts >= today && ts <= today + 7 * 86400000
  }).length

  const complete = async (task: CaseTaskRow) => {
    if (busyId) return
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

  const listed = useMemo(() => {
    const rank: Record<string, number> = { urgent: 0, high: 1, medium: 2, low: 3 }
    const sort = (a: CaseTaskRow, b: CaseTaskRow) => {
      const ad = a.dueDate ? new Date(a.dueDate).getTime() : Number.POSITIVE_INFINITY
      const bd = b.dueDate ? new Date(b.dueDate).getTime() : Number.POSITIVE_INFINITY
      if (ad !== bd) return ad - bd
      return (rank[String(a.priority || '').toLowerCase()] ?? 9) - (rank[String(b.priority || '').toLowerCase()] ?? 9)
    }
    if (groupBy === 'due') {
      return [{ key: 'due', title: null as string | null, items: [...open].sort(sort) }]
    }
    const map = new Map<string, CaseTaskRow[]>()
    for (const t of open) {
      const phase = (t.workflowPhase || '').trim() || 'Other Tasks'
      const stage = (t.workflowStage || '').trim() || (phase === 'Other Tasks' ? 'Other Tasks' : 'Tasks')
      const key = `${phase} · ${stage}`
      const list = map.get(key) || []
      list.push(t)
      map.set(key, list)
    }
    return [...map.entries()].map(([key, items]) => ({ key, title: key, items: items.sort(sort) }))
  }, [open, groupBy])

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
          ) : open.length === 0 ? (
            <Text style={styles.empty}>No open tasks. Auto-generate from readiness or add one.</Text>
          ) : (
            listed.map((group) => (
              <View key={group.key} style={styles.group}>
                {group.title ? <Text style={styles.groupTitle}>{group.title}</Text> : null}
                {group.items.map((task) => {
                  const overdueTask = Boolean(task.dueDate && new Date(task.dueDate).getTime() < today)
                  const completing = busyId === task.id
                  return (
                    <View key={task.id} style={styles.taskRow}>
                      <TouchableOpacity
                        style={styles.checkbox}
                        onPress={() => void complete(task)}
                        disabled={completing}
                        accessibilityRole="checkbox"
                        accessibilityState={{ checked: false, disabled: completing }}
                        accessibilityLabel={`Mark "${task.title}" complete`}
                      >
                        {completing ? (
                          <ActivityIndicator size="small" color={colors.primary} />
                        ) : (
                          <Ionicons
                            name={overdueTask ? 'alert-circle' : 'ellipse-outline'}
                            size={22}
                            color={overdueTask ? colors.danger : colors.muted}
                          />
                        )}
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={styles.taskBody}
                        onPress={() => router.push({ pathname: '/(app)/task/[taskId]', params: { taskId: task.id, leadId, caseLabel } })}
                        activeOpacity={0.85}
                      >
                        <Text style={styles.taskTitle} numberOfLines={2}>
                          {task.title}
                        </Text>
                        <Text style={[styles.taskMeta, overdueTask && styles.taskMetaOverdue]}>
                          {[
                            isAiTask(task.taskType) ? 'Rose' : null,
                            task.dueDate
                              ? `${overdueTask ? 'Overdue · ' : 'Due '}${new Date(task.dueDate).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`
                              : 'No due date',
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </Text>
                      </TouchableOpacity>
                      <Ionicons name="chevron-forward" size={16} color={colors.muted} />
                    </View>
                  )
                })}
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
  groupChipOn: { backgroundColor: colors.card, ...{ shadowColor: '#0f172a', shadowOpacity: 0.06, shadowRadius: 4, elevation: 1 } },
  groupChipText: { fontSize: 12, fontWeight: '600', color: colors.textSecondary },
  groupChipTextOn: { color: colors.text, fontWeight: '800' },
  group: { gap: 0 },
  groupTitle: {
    fontSize: 12,
    fontWeight: '800',
    color: colors.textSecondary,
    textTransform: 'uppercase',
    letterSpacing: 0.3,
    marginTop: space.sm,
    marginBottom: 4,
  },
  taskRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingVertical: 10,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  checkbox: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
  taskBody: { flex: 1 },
  taskTitle: { fontSize: 15, fontWeight: '700', color: colors.text },
  taskMeta: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
  taskMetaOverdue: { color: colors.danger, fontWeight: '700' },
  empty: { fontSize: 14, color: colors.textSecondary, textAlign: 'center', paddingVertical: space.xl },
})
