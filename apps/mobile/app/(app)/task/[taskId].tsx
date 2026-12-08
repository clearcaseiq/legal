import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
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
import {
  acceptQuestionProposal,
  addTaskComment,
  approveCaseTask,
  checkEvidenceCollect,
  checkPoliceReportCollect,
  confirmRetainerSigned,
  declineQuestionProposal,
  deleteCaseTask,
  getApiErrorMessage,
  getFirmColleagues,
  getQuestionProposals,
  getTaskComments,
  getTaskDetail,
  getTaskHistory,
  runConflictCheck,
  saveQuestionAnswer,
  sendWelcomePacket,
  unapproveCaseTask,
  updateCaseTask,
  type FirmColleague,
  type QuestionTaskProposal,
  type TaskComment,
  type TaskDetail,
  type TaskHistoryEntry,
  type TaskSubtask,
} from '../../../src/lib/api'
import { InlineErrorBanner } from '../../../src/components/InlineErrorBanner'
import { ScreenState } from '../../../src/components/ScreenState'
import { CalendarDatePicker, formatDateKeyLong, toDateKey } from '../../../src/components/CalendarDatePicker'
import { describeStageUnlock, isAiTask, isTaskDone, subtaskProgress, toggleSubtaskDone } from '../../../src/lib/caseTasks'
import {
  caseTabForTaskAction,
  resolveTaskHelpTooltip,
  resolveTaskPrimaryAction,
  sectionForTaskAction,
  type TaskPrimaryActionKind,
} from '../../../src/lib/taskPrimaryActions'
import { mobileTargetForWebPath } from '../../../src/lib/webRoutes'
import { openMobileTarget } from '../../../src/lib/attorneyQueueNav'
import {
  activeMentionQuery,
  describeHistory,
  estimateFromInputs,
  fmtDateTime,
  fmtMinutes,
  insertMention,
  isRoseTask,
  reminderIso,
} from '../../../src/lib/taskDetail'
import { colors, radii, shadows, space } from '../../../src/theme/tokens'

const PRIORITIES = ['none', 'low', 'medium', 'high', 'urgent'] as const

const REMINDER_TIMES = [
  { label: '9:00 AM', value: '09:00' },
  { label: '12:00 PM', value: '12:00' },
  { label: '3:00 PM', value: '15:00' },
  { label: '5:00 PM', value: '17:00' },
]

const AUTO_INTAKE_RE = /confirm signed (retainer|representation)|conflict check|send retainer to client/i

type UpdatePayload = Parameters<typeof updateCaseTask>[2]

function formatDate(iso?: string | null) {
  if (!iso) return null
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return null
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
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

  const [task, setTask] = useState<TaskDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const [titleDraft, setTitleDraft] = useState('')
  const [notesDraft, setNotesDraft] = useState('')
  const [estHours, setEstHours] = useState('')
  const [estMins, setEstMins] = useState('')
  const [newSubtask, setNewSubtask] = useState('')
  const [datePickerOpen, setDatePickerOpen] = useState(false)
  const [reminderPickerOpen, setReminderPickerOpen] = useState(false)
  const [reminderDateKey, setReminderDateKey] = useState<string | null>(null)
  const [assigneeOpen, setAssigneeOpen] = useState(false)

  const [answerDrafts, setAnswerDrafts] = useState<Record<string, string>>({})
  const [answerEditing, setAnswerEditing] = useState<Record<string, boolean>>({})
  const [proposals, setProposals] = useState<QuestionTaskProposal[]>([])
  const [proposalBanner, setProposalBanner] = useState<string | null>(null)

  const [panel, setPanel] = useState<'comments' | 'history'>('comments')
  const [comments, setComments] = useState<TaskComment[]>([])
  const [history, setHistory] = useState<TaskHistoryEntry[]>([])
  const [commentText, setCommentText] = useState('')
  const [colleagues, setColleagues] = useState<FirmColleague[]>([])

  const applyTask = useCallback((d: TaskDetail) => {
    setTask(d)
    setTitleDraft(d.title || '')
    setNotesDraft(d.notes ?? '')
    const est = d.estimateMinutes || 0
    setEstHours(est ? String(Math.floor(est / 60)) : '')
    setEstMins(est ? String(est % 60) : '')
  }, [])

  const loadProposals = useCallback(
    async (refresh = false) => {
      if (!scopedLeadId) return
      try {
        setProposals(await getQuestionProposals(scopedLeadId, refresh))
      } catch {
        /* suggestions are optional */
      }
    },
    [scopedLeadId]
  )

  const loadComments = useCallback(async () => {
    if (!scopedLeadId || !taskId) return
    try {
      setComments(await getTaskComments(scopedLeadId, taskId))
    } catch {
      /* non-fatal */
    }
  }, [scopedLeadId, taskId])

  const loadHistory = useCallback(async () => {
    if (!scopedLeadId || !taskId) return
    try {
      setHistory(await getTaskHistory(scopedLeadId, taskId))
    } catch {
      /* non-fatal */
    }
  }, [scopedLeadId, taskId])

  const load = useCallback(async () => {
    if (!scopedLeadId || !taskId) {
      setError('This task could not be found.')
      setLoading(false)
      return
    }
    try {
      const d = await getTaskDetail(scopedLeadId, taskId)
      applyTask(d)
      setError(null)
      if (d.taskType === 'question') void loadProposals(false)
      else setProposals([])
    } catch (err: unknown) {
      setTask(null)
      setError(getApiErrorMessage(err))
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [scopedLeadId, taskId, applyTask, loadProposals])

  useFocusEffect(
    useCallback(() => {
      void load()
    }, [load])
  )

  useEffect(() => {
    getFirmColleagues({ includeSelf: true })
      .then((r) => setColleagues(r.colleagues))
      .catch(() => {})
  }, [])

  useEffect(() => {
    if (panel === 'comments') void loadComments()
    else void loadHistory()
  }, [panel, loadComments, loadHistory])

  /** Re-read the task in place after a change, keeping the screen steady. */
  const refreshTask = useCallback(async () => {
    if (!scopedLeadId || !taskId) return
    try {
      applyTask(await getTaskDetail(scopedLeadId, taskId))
    } catch {
      /* the next pull-to-refresh will retry */
    }
    if (panel === 'history') void loadHistory()
  }, [scopedLeadId, taskId, applyTask, panel, loadHistory])

  async function run(key: string, action: () => Promise<string | null | void>) {
    if (busy) return
    setBusy(key)
    setError(null)
    setNotice(null)
    try {
      const message = await action()
      if (message) setNotice(message)
    } catch (err: unknown) {
      setError(getApiErrorMessage(err))
    } finally {
      setBusy(null)
    }
  }

  function save(key: string, payload: UpdatePayload, successMessage?: string) {
    if (!task || !scopedLeadId) return
    return run(key, async () => {
      const updated = await updateCaseTask(scopedLeadId, task.id, payload)
      await refreshTask()
      return describeStageUnlock(updated?.stageUnlock) ?? successMessage ?? null
    })
  }

  const mentionQuery = activeMentionQuery(commentText)
  const mentionMatches = useMemo(() => {
    if (mentionQuery === null) return []
    const q = mentionQuery.toLowerCase()
    return colleagues
      .filter((c) => !q || c.name.toLowerCase().includes(q) || (c.email || '').toLowerCase().includes(q))
      .slice(0, 6)
  }, [colleagues, mentionQuery])

  if (loading) {
    return <ScreenState title="Loading task" message="Fetching the task details." loading />
  }

  if (!task || !scopedLeadId) {
    return (
      <ScreenState
        title="Task not found"
        message={error ?? 'This task no longer exists. It may have been deleted or merged into another task.'}
        actionLabel="Go back"
        onAction={() => router.back()}
      />
    )
  }

  const leadIdValue = scopedLeadId
  const done = isTaskDone(task.status)
  const isQuestion = task.taskType === 'question'
  const subtasks = task.subtasks
  const { done: subtaskDone, total } = subtaskProgress(subtasks)
  const todayKey = toDateKey(new Date())
  const dueKey = task.dueDate ? toDateKey(new Date(task.dueDate)) : null
  const overdue = !done && dueKey !== null && dueKey < todayKey
  const notesChanged = (task.notes ?? '') !== notesDraft
  const stage = [task.workflowPhase, task.workflowStage].filter(Boolean).join(' · ')
  const primaryAction = resolveTaskPrimaryAction(task)
  const helpText = resolveTaskHelpTooltip(task)
  const fromRose = isRoseTask(task)
  const autoIntake = AUTO_INTAKE_RE.test(task.title || '')
  const priority = String(task.priority || 'none').toLowerCase()
  const estimateChanged = estimateFromInputs(estHours, estMins) !== (task.estimateMinutes || null)

  const openCaseTab = (tab: string) =>
    router.push({ pathname: '/(app)/lead/[id]', params: { id: leadIdValue, tab } })

  function runPrimaryAction(kind: TaskPrimaryActionKind) {
    const openSection = () => {
      const section = sectionForTaskAction(kind, { done })
      const target = section ? mobileTargetForWebPath(`/attorney-dashboard/lead/${leadIdValue}/${section}`) : null
      if (target) return openMobileTarget(target)
      const tab = caseTabForTaskAction(kind, { done })
      if (tab) openCaseTab(tab)
    }
    if (kind === 'open_task_detail') return
    if (kind === 'run_conflict') {
      if (done) return
      void run('action', async () => {
        await runConflictCheck(leadIdValue, 'post_acquire')
        await refreshTask()
        return 'Conflict check complete.'
      })
      return
    }
    if (kind === 'check_retainer') {
      if (done) return openSection()
      void run('action', async () => {
        const res = await confirmRetainerSigned(leadIdValue)
        await refreshTask()
        if (!res.signed || res.alreadyDone) openSection()
        return res.signed ? 'Signed retainer found. Task completed.' : 'No signed retainer yet.'
      })
      return
    }
    if (kind === 'send_welcome') {
      if (done) return openSection()
      void run('action', async () => {
        const res = await sendWelcomePacket(leadIdValue)
        await refreshTask()
        return res?.signerEmail ? `Welcome packet sent to ${res.signerEmail}.` : 'Welcome packet sent.'
      })
      return
    }
    if (kind === 'collect_police' || kind === 'collect_medical_records' || kind === 'collect_bills') {
      if (done) return openSection()
      void run('action', async () => {
        try {
          if (kind === 'collect_police') await checkPoliceReportCollect(leadIdValue)
          else await checkEvidenceCollect(leadIdValue, kind === 'collect_medical_records' ? 'medical_records' : 'bills')
          await refreshTask()
        } catch {
          // Still open Documents.
        }
        openSection()
      })
      return
    }
    openSection()
  }

  function setApproval(approved: boolean) {
    void run('review', async () => {
      if (approved) await approveCaseTask(leadIdValue, task!.id)
      else await unapproveCaseTask(leadIdValue, task!.id)
      await refreshTask()
      return approved ? 'Task approved.' : 'Task sent back for review.'
    })
  }

  function pickAssignee(userId: string | null) {
    setAssigneeOpen(false)
    if (userId) {
      void save('assignee', { assignedUserId: userId }, 'Task reassigned.')
      return
    }
    const roleKey = String(task!.assignedRole || task!.assigneeRole || '').toLowerCase()
    if (autoIntake) {
      void save('assignee', { assignedUserId: null, assignedTo: null, assignedRole: 'attorney' }, 'Set to Auto.')
    } else if (fromRose) {
      void save('assignee', { assignedUserId: null, assignedTo: null }, 'Task unassigned.')
    } else {
      void save(
        'assignee',
        {
          assignedUserId: null,
          assignedTo: null,
          assignedRole: roleKey && roleKey !== 'client' && roleKey !== 'plaintiff' ? roleKey : null,
        },
        'Task unassigned.'
      )
    }
  }

  function saveTitle() {
    const next = titleDraft.trim()
    if (!next) {
      setTitleDraft(task!.title || '')
      return
    }
    if (next !== task!.title) void save('title', { title: next }, 'Task renamed.')
  }

  function saveSubtasks(next: TaskSubtask[], key: string) {
    void save(key, { subtasks: next })
  }

  function addSubtask() {
    const title = newSubtask.trim()
    if (!title || isQuestion) return
    setNewSubtask('')
    saveSubtasks([...subtasks, { id: '', title, done: false }], 'sub:add')
  }

  function saveAnswer(s: TaskSubtask, answerOverride?: string) {
    const draft = answerOverride !== undefined ? answerOverride : answerDrafts[s.id] ?? s.answer ?? ''
    setProposalBanner(null)
    void run(`answer:${s.id}`, async () => {
      const res = await saveQuestionAnswer(leadIdValue, {
        questionKey: s.id,
        questionText: s.title,
        section: s.section || null,
        source: s.source === 'ai' ? 'ai' : 'baseline',
        answer: draft,
      })
      setAnswerEditing((e) => ({ ...e, [s.id]: false }))
      await refreshTask()
      if (Array.isArray(res.proposals)) setProposals(res.proposals)
      else void loadProposals(true)
      if ((res.proposalsCreated || 0) > 0) {
        const n = res.proposalsCreated as number
        setProposalBanner(`${n} suggested task${n === 1 ? '' : 's'} from this answer. Accept or decline below.`)
      }
      return draft ? 'Response saved.' : 'Response cleared.'
    })
  }

  function decideProposal(id: string, accept: boolean) {
    void run(`proposal:${id}`, async () => {
      setProposals(accept ? await acceptQuestionProposal(leadIdValue, id) : await declineQuestionProposal(leadIdValue, id))
      return accept ? 'Task added to your work queue.' : null
    })
  }

  function setReminder(time: string) {
    const iso = reminderDateKey ? reminderIso(reminderDateKey, time) : null
    setReminderDateKey(null)
    if (iso) void save('reminder', { reminderAt: iso }, `Reminder set for ${fmtDateTime(iso)}.`)
  }

  function postComment() {
    const message = commentText.trim()
    if (!message) return
    void run('comment', async () => {
      await addTaskComment(leadIdValue, task!.id, message)
      setCommentText('')
      await loadComments()
    })
  }

  function confirmDelete() {
    Alert.alert('Delete task?', `This will permanently delete "${task!.title || 'this task'}". This can't be undone.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete task',
        style: 'destructive',
        onPress: () =>
          void run('delete', async () => {
            await deleteCaseTask(leadIdValue, task!.id)
            router.back()
          }),
      },
    ])
  }

  const assigneeName = task.assigneeName || task.assignedTo || (autoIntake ? 'Auto' : null)
  const assigneeHint = /confirm signed (retainer|representation)/i.test(task.title || '')
    ? 'Completes automatically when the client signs the retainer. Defaults to Auto — pick a teammate only if needed.'
    : autoIntake
      ? 'Defaults to Auto. You can still assign a teammate.'
      : !task.assignedUserId
        ? fromRose
          ? 'Raised by Rose. Pick the person in your firm who should do it.'
          : 'Pick the person in your firm who should do it.'
        : null

  return (
    <>
      <ScrollView
        style={styles.screen}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void load() }} />}
      >
        {typeof caseLabel === 'string' && caseLabel ? <Text style={styles.caseLabel}>{caseLabel}</Text> : null}
        <View style={styles.titleRow}>
          <TextInput
            style={[styles.title, done && styles.titleDone]}
            value={titleDraft}
            onChangeText={setTitleDraft}
            onEndEditing={saveTitle}
            placeholder="Task title"
            placeholderTextColor={colors.muted}
            multiline
            blurOnSubmit
            returnKeyType="done"
            accessibilityLabel="Task title"
          />
          <TouchableOpacity
            style={styles.iconButton}
            onPress={confirmDelete}
            disabled={busy !== null}
            accessibilityRole="button"
            accessibilityLabel="Delete task"
          >
            {busy === 'delete' ? <ActivityIndicator size="small" color={colors.danger} /> : <Ionicons name="trash-outline" size={20} color={colors.danger} />}
          </TouchableOpacity>
        </View>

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
        {helpText ? (
          <View style={styles.helpRow}>
            <Ionicons name="information-circle-outline" size={15} color={colors.muted} />
            <Text style={styles.helpText}>{helpText}</Text>
          </View>
        ) : null}

        {error ? <InlineErrorBanner message={error} onAction={() => setError(null)} actionLabel="Dismiss" /> : null}
        {notice ? (
          <View style={styles.notice}>
            <Ionicons name="checkmark-circle" size={18} color={colors.success} />
            <Text style={styles.noticeText}>{notice}</Text>
          </View>
        ) : null}

        {primaryAction && primaryAction.kind !== 'open_task_detail' ? (
          <View style={[styles.banner, styles.bannerNext]}>
            <View style={styles.bannerCopy}>
              <Text style={styles.bannerTitle}>Next step</Text>
              <Text style={styles.bannerText}>{done && primaryAction.doneHint ? primaryAction.doneHint : primaryAction.hint}</Text>
            </View>
            <TouchableOpacity
              style={[styles.bannerButton, (busy !== null || (primaryAction.kind === 'run_conflict' && done)) && styles.disabled]}
              onPress={() => runPrimaryAction(primaryAction.kind)}
              disabled={busy !== null || (primaryAction.kind === 'run_conflict' && done)}
              accessibilityRole="button"
            >
              {busy === 'action' ? (
                <ActivityIndicator size="small" color="#fff" />
              ) : (
                <Text style={styles.bannerButtonText}>{done && primaryAction.doneLabel ? primaryAction.doneLabel : primaryAction.label}</Text>
              )}
            </TouchableOpacity>
          </View>
        ) : null}

        {task.reviewStatus === 'pending' ? (
          <View style={[styles.banner, styles.bannerWarn]}>
            <View style={styles.bannerCopy}>
              <Text style={styles.bannerTitle}>Pending review</Text>
              <Text style={styles.bannerText}>This task was generated by AI and is held for review. Approve it to assign it and make it live.</Text>
            </View>
            <TouchableOpacity style={[styles.bannerButton, styles.bannerButtonApprove]} onPress={() => setApproval(true)} disabled={busy !== null} accessibilityRole="button">
              {busy === 'review' ? <ActivityIndicator size="small" color="#fff" /> : <Text style={styles.bannerButtonText}>Approve</Text>}
            </TouchableOpacity>
          </View>
        ) : task.reviewStatus === 'approved' ? (
          <View style={[styles.banner, styles.bannerOk]}>
            <View style={styles.bannerCopy}>
              <Text style={styles.bannerTitle}>
                Approved{task.reviewedByName ? ` by ${task.reviewedByName}` : ''}
                {task.reviewedAt ? ` on ${fmtDateTime(task.reviewedAt)}` : ''}
              </Text>
              <Text style={styles.bannerText}>
                {done
                  ? 'This task is complete, so it can no longer be sent back for review.'
                  : 'Unapprove to send it back for review. It will be un-assigned until someone approves it again.'}
              </Text>
            </View>
            {!done ? (
              <TouchableOpacity style={[styles.bannerButton, styles.bannerButtonOutline]} onPress={() => setApproval(false)} disabled={busy !== null} accessibilityRole="button">
                {busy === 'review' ? <ActivityIndicator size="small" color={colors.success} /> : <Text style={styles.bannerButtonOutlineText}>Unapprove</Text>}
              </TouchableOpacity>
            ) : null}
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
              <Text style={[styles.primaryButtonText, done && styles.secondaryButtonText]}>{done ? 'Reopen task' : 'Mark complete'}</Text>
            </>
          )}
        </TouchableOpacity>

        <View style={styles.card}>
          <Text style={styles.cardTitle}>Details</Text>
          <TouchableOpacity style={styles.detailRow} onPress={() => setDatePickerOpen(true)} disabled={busy !== null} activeOpacity={0.7} accessibilityRole="button" accessibilityLabel="Change due date">
            <Text style={styles.detailLabel}>Due</Text>
            <View style={styles.detailEdit}>
              <Text style={[styles.detailValue, overdue && styles.detailValueOverdue]}>{formatDate(task.dueDate) ?? 'No due date'}</Text>
              {busy === 'due' ? <ActivityIndicator size="small" color={colors.primary} /> : <Ionicons name="calendar-outline" size={16} color={colors.primary} />}
            </View>
          </TouchableOpacity>

          <TouchableOpacity style={styles.detailRow} onPress={() => setAssigneeOpen(true)} disabled={busy !== null} activeOpacity={0.7} accessibilityRole="button" accessibilityLabel="Change assignee">
            <Text style={styles.detailLabel}>Assignee</Text>
            <View style={styles.detailEdit}>
              <Text style={styles.detailValue}>{assigneeName ?? 'Pick a teammate'}</Text>
              {busy === 'assignee' ? <ActivityIndicator size="small" color={colors.primary} /> : <Ionicons name="chevron-down" size={16} color={colors.primary} />}
            </View>
          </TouchableOpacity>
          {assigneeHint ? <Text style={styles.fieldHint}>{assigneeHint}</Text> : null}

          <Detail label="Created by" value={task.createdByName ?? null} />
          {isAiTask(task.taskType) ? <Text style={styles.fieldHint}>Rose raised this task. It is assigned to your team to action.</Text> : null}
          <Detail label="Workflow stage" value={stage || null} />
          <Detail label="Created" value={formatDate(task.createdAt)} />
          <Detail label="Completed" value={done ? formatDate(task.completedAt) : null} />

          <Text style={[styles.detailLabel, styles.fieldGap]}>Priority</Text>
          <View style={styles.pillRow}>
            {PRIORITIES.map((p) => {
              const on = priority === p
              return (
                <TouchableOpacity
                  key={p}
                  style={[styles.pill, on && styles.pillOn]}
                  onPress={() => { if (!on) void save('priority', { priority: p }) }}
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

          <Text style={[styles.detailLabel, styles.fieldGap]}>Time estimate</Text>
          <View style={styles.estimateRow}>
            <TextInput style={styles.estimateInput} value={estHours} onChangeText={setEstHours} keyboardType="number-pad" placeholder="0" placeholderTextColor={colors.muted} accessibilityLabel="Estimate hours" />
            <Text style={styles.estimateUnit}>h</Text>
            <TextInput style={styles.estimateInput} value={estMins} onChangeText={setEstMins} keyboardType="number-pad" placeholder="0" placeholderTextColor={colors.muted} accessibilityLabel="Estimate minutes" />
            <Text style={styles.estimateUnit}>m</Text>
            {estimateChanged ? (
              <TouchableOpacity style={styles.smallButton} onPress={() => void save('estimate', { estimateMinutes: estimateFromInputs(estHours, estMins) }, 'Estimate saved.')} disabled={busy !== null}>
                {busy === 'estimate' ? <ActivityIndicator size="small" color="#fff" /> : <Text style={styles.smallButtonText}>Save</Text>}
              </TouchableOpacity>
            ) : null}
          </View>
          {task.loggedMinutes && task.loggedMinutes > 0 ? <Text style={styles.fieldHint}>{fmtMinutes(task.loggedMinutes)} logged</Text> : null}

          <Text style={[styles.detailLabel, styles.fieldGap]}>Reminder</Text>
          <View style={styles.reminderRow}>
            <TouchableOpacity style={styles.reminderValue} onPress={() => setReminderPickerOpen(true)} disabled={busy !== null} accessibilityRole="button" accessibilityLabel="Set reminder">
              <Ionicons name="notifications-outline" size={16} color={colors.primary} />
              <Text style={styles.detailValue}>{task.reminderAt ? fmtDateTime(task.reminderAt) : 'No reminder'}</Text>
            </TouchableOpacity>
            {busy === 'reminder' ? <ActivityIndicator size="small" color={colors.primary} /> : null}
            {task.reminderAt && busy !== 'reminder' ? (
              <TouchableOpacity onPress={() => void save('reminder', { reminderAt: null }, 'Reminder cleared.')} disabled={busy !== null} accessibilityRole="button">
                <Text style={styles.linkDanger}>Clear</Text>
              </TouchableOpacity>
            ) : null}
          </View>
          {reminderDateKey ? (
            <View style={styles.reminderTimes}>
              <Text style={styles.fieldHint}>{formatDateKeyLong(reminderDateKey)} — pick a time</Text>
              <View style={styles.pillRow}>
                {REMINDER_TIMES.map((t) => (
                  <TouchableOpacity key={t.value} style={styles.pill} onPress={() => setReminder(t.value)} accessibilityRole="button">
                    <Text style={styles.pillText}>{t.label}</Text>
                  </TouchableOpacity>
                ))}
                <TouchableOpacity style={styles.pill} onPress={() => setReminderDateKey(null)} accessibilityRole="button">
                  <Text style={styles.pillText}>Cancel</Text>
                </TouchableOpacity>
              </View>
            </View>
          ) : null}
        </View>

        <View style={styles.card}>
          <Text style={styles.cardTitle}>
            {isQuestion ? 'Questions & responses' : 'Subtasks'} · {subtaskDone} / {total} {isQuestion ? 'answered' : 'completed'}
          </Text>
          {isQuestion ? (
            <>
              <Text style={styles.fieldHint}>Record the plaintiff’s answer under each question. Saving a response marks that item answered.</Text>
              {subtasks.map((s, idx) => {
                const hasAnswer = Boolean(s.answer && s.answer.trim())
                const editing = Boolean(answerEditing[s.id])
                const savingAnswer = busy === `answer:${s.id}`
                return (
                  <View key={s.id} style={styles.question}>
                    <Text style={styles.questionIndex}>Question {idx + 1}</Text>
                    <Text style={styles.questionText}>{s.title}</Text>
                    {editing ? (
                      <>
                        <TextInput
                          style={styles.answerInput}
                          value={answerDrafts[s.id] ?? s.answer ?? ''}
                          onChangeText={(v) => setAnswerDrafts((d) => ({ ...d, [s.id]: v }))}
                          placeholder="Record the plaintiff’s response…"
                          placeholderTextColor={colors.muted}
                          multiline
                          autoFocus
                        />
                        <View style={styles.answerActions}>
                          <TouchableOpacity style={styles.smallButton} onPress={() => saveAnswer(s)} disabled={busy !== null}>
                            {savingAnswer ? <ActivityIndicator size="small" color="#fff" /> : <Text style={styles.smallButtonText}>Save response</Text>}
                          </TouchableOpacity>
                          <TouchableOpacity onPress={() => setAnswerEditing((e) => ({ ...e, [s.id]: false }))} disabled={savingAnswer}>
                            <Text style={styles.link}>Cancel</Text>
                          </TouchableOpacity>
                          {hasAnswer ? (
                            <TouchableOpacity onPress={() => saveAnswer(s, '')} disabled={busy !== null} style={styles.pushRight}>
                              <Text style={styles.linkDanger}>Clear</Text>
                            </TouchableOpacity>
                          ) : null}
                        </View>
                      </>
                    ) : hasAnswer ? (
                      <View style={styles.answerBox}>
                        <Text style={styles.answerText}>{s.answer}</Text>
                        <View style={styles.answerMeta}>
                          <Text style={styles.fieldHint}>
                            {s.answeredByName ? `Recorded by ${s.answeredByName}` : 'Recorded'}
                            {s.answeredAt ? ` · ${new Date(s.answeredAt).toLocaleDateString()}` : ''}
                          </Text>
                          <TouchableOpacity
                            onPress={() => {
                              setAnswerDrafts((d) => ({ ...d, [s.id]: s.answer || '' }))
                              setAnswerEditing((e) => ({ ...e, [s.id]: true }))
                            }}
                          >
                            <Text style={styles.link}>Edit</Text>
                          </TouchableOpacity>
                        </View>
                      </View>
                    ) : (
                      <TouchableOpacity
                        style={styles.addResponse}
                        onPress={() => {
                          setAnswerDrafts((d) => ({ ...d, [s.id]: '' }))
                          setAnswerEditing((e) => ({ ...e, [s.id]: true }))
                        }}
                      >
                        <Ionicons name="chatbox-ellipses-outline" size={15} color={colors.primaryDark} />
                        <Text style={styles.link}>Add response</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                )
              })}

              <View style={styles.suggestions}>
                <View style={styles.suggestionsHeader}>
                  <Ionicons name="sparkles" size={15} color={colors.warning} />
                  <Text style={styles.suggestionsTitle}>Suggested from answers{proposals.length ? ` (${proposals.length})` : ''}</Text>
                  <TouchableOpacity onPress={() => void loadProposals(true)} style={styles.pushRight}>
                    <Text style={styles.link}>Refresh</Text>
                  </TouchableOpacity>
                </View>
                {proposalBanner ? <Text style={styles.fieldHint}>{proposalBanner}</Text> : null}
                {proposals.length === 0 ? (
                  <Text style={styles.fieldHint}>
                    No pending suggestions yet. Saving answers that imply follow-up work (e.g. missing police report, missed work, MRI ordered) will propose tasks here for you to accept or decline.
                  </Text>
                ) : (
                  proposals.map((p) => {
                    const proposalBusy = busy === `proposal:${p.id}`
                    return (
                      <View key={p.id} style={styles.proposal}>
                        <Text style={styles.questionText}>{p.title}</Text>
                        {p.reason ? <Text style={styles.fieldHint}>{p.reason}</Text> : null}
                        <Text style={styles.proposalMeta}>
                          {p.priority} priority{p.assignedRole ? ` · ${p.assignedRole}` : ''}
                        </Text>
                        <View style={styles.answerActions}>
                          <TouchableOpacity style={styles.smallButton} onPress={() => decideProposal(p.id, true)} disabled={busy !== null}>
                            {proposalBusy ? <ActivityIndicator size="small" color="#fff" /> : <Text style={styles.smallButtonText}>Accept</Text>}
                          </TouchableOpacity>
                          <TouchableOpacity onPress={() => decideProposal(p.id, false)} disabled={busy !== null}>
                            <Text style={styles.link}>Decline</Text>
                          </TouchableOpacity>
                        </View>
                      </View>
                    )
                  })
                )}
              </View>
            </>
          ) : (
            <>
              {subtasks.map((s) => (
                <View key={s.id || s.title} style={styles.checkItem}>
                  <TouchableOpacity
                    style={styles.checkToggle}
                    onPress={() => saveSubtasks(toggleSubtaskDone(subtasks, s.id), `sub:${s.id}`)}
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
                  <TouchableOpacity
                    onPress={() => saveSubtasks(subtasks.filter((x) => x.id !== s.id), `sub:rm:${s.id}`)}
                    disabled={busy !== null}
                    hitSlop={8}
                    accessibilityRole="button"
                    accessibilityLabel={`Remove ${s.title}`}
                  >
                    <Ionicons name="close" size={18} color={colors.muted} />
                  </TouchableOpacity>
                </View>
              ))}
              <View style={styles.addRow}>
                <TextInput
                  style={styles.addInput}
                  value={newSubtask}
                  onChangeText={setNewSubtask}
                  onSubmitEditing={addSubtask}
                  placeholder="Add a subtask…"
                  placeholderTextColor={colors.muted}
                  returnKeyType="done"
                />
                <TouchableOpacity style={[styles.smallButton, !newSubtask.trim() && styles.disabled]} onPress={addSubtask} disabled={!newSubtask.trim() || busy !== null}>
                  {busy === 'sub:add' ? <ActivityIndicator size="small" color="#fff" /> : <Text style={styles.smallButtonText}>Add</Text>}
                </TouchableOpacity>
              </View>
            </>
          )}
        </View>

        <View style={styles.card}>
          <Text style={styles.cardTitle}>Description</Text>
          <TextInput
            style={styles.notesInput}
            value={notesDraft}
            onChangeText={setNotesDraft}
            placeholder="Add details, context, or instructions…"
            placeholderTextColor={colors.muted}
            multiline
          />
          {notesChanged ? (
            <TouchableOpacity style={styles.saveNotes} onPress={() => void save('notes', { notes: notesDraft.trim() ? notesDraft : null }, 'Description saved.')} disabled={busy !== null} activeOpacity={0.85}>
              {busy === 'notes' ? <ActivityIndicator color="#fff" /> : <Text style={styles.saveNotesText}>Save description</Text>}
            </TouchableOpacity>
          ) : null}
        </View>

        <View style={styles.card}>
          <View style={styles.segment}>
            {(['comments', 'history'] as const).map((p) => (
              <TouchableOpacity key={p} style={[styles.segmentItem, panel === p && styles.segmentItemOn]} onPress={() => setPanel(p)} accessibilityRole="tab" accessibilityState={{ selected: panel === p }}>
                <Ionicons name={p === 'comments' ? 'chatbubbles-outline' : 'time-outline'} size={15} color={panel === p ? colors.primaryDark : colors.textSecondary} />
                <Text style={[styles.segmentText, panel === p && styles.segmentTextOn]}>{p === 'comments' ? 'Comments' : 'History'}</Text>
              </TouchableOpacity>
            ))}
          </View>

          {panel === 'comments' ? (
            <>
              {comments.length === 0 ? (
                <Text style={styles.emptyText}>No comments yet.</Text>
              ) : (
                comments.map((c) => (
                  <View key={c.id} style={styles.comment}>
                    <View style={styles.commentHead}>
                      <Text style={styles.commentAuthor}>{c.authorName || 'Someone'}</Text>
                      <Text style={styles.commentTime}>{fmtDateTime(c.createdAt)}</Text>
                    </View>
                    <Text style={styles.commentBody}>{c.message}</Text>
                  </View>
                ))
              )}
              {mentionMatches.length > 0 ? (
                <View style={styles.mentions}>
                  {mentionMatches.map((c) => (
                    <TouchableOpacity key={c.userId} style={styles.mentionItem} onPress={() => setCommentText((t) => insertMention(t, c))} accessibilityRole="button">
                      <Text style={styles.mentionName}>{c.name}</Text>
                      {c.email ? <Text style={styles.mentionEmail}>{c.email}</Text> : null}
                    </TouchableOpacity>
                  ))}
                </View>
              ) : null}
              <TextInput
                style={styles.commentInput}
                value={commentText}
                onChangeText={setCommentText}
                placeholder="Write a comment… type @ to mention a colleague"
                placeholderTextColor={colors.muted}
                multiline
              />
              <TouchableOpacity style={[styles.saveNotes, !commentText.trim() && styles.disabled]} onPress={postComment} disabled={!commentText.trim() || busy !== null}>
                {busy === 'comment' ? <ActivityIndicator color="#fff" /> : <Text style={styles.saveNotesText}>Comment</Text>}
              </TouchableOpacity>
            </>
          ) : history.length === 0 ? (
            <Text style={styles.emptyText}>No activity yet.</Text>
          ) : (
            history.map((h) => (
              <View key={h.id} style={styles.historyItem}>
                <View style={styles.historyDot} />
                <View style={styles.historyCopy}>
                  <Text style={styles.historyText}>
                    <Text style={styles.commentAuthor}>{h.actor}</Text> {describeHistory(h)}
                  </Text>
                  <Text style={styles.commentTime}>{fmtDateTime(h.createdAt)}</Text>
                </View>
              </View>
            ))
          )}
        </View>

        <TouchableOpacity style={styles.openCase} onPress={() => openCaseTab('tasks')} activeOpacity={0.7}>
          <Text style={styles.openCaseText}>Open case</Text>
          <Ionicons name="chevron-forward" size={18} color={colors.primary} />
        </TouchableOpacity>
      </ScrollView>

      <CalendarDatePicker
        visible={datePickerOpen}
        value={dueKey && dueKey >= todayKey ? dueKey : todayKey}
        minDate={todayKey}
        onSelect={(key) => void save('due', { dueDate: key }, `Due date set to ${formatDateKeyLong(key) || key}.`)}
        onClose={() => setDatePickerOpen(false)}
        title="Due date"
      />
      <CalendarDatePicker
        visible={reminderPickerOpen}
        value={task.reminderAt ? toDateKey(new Date(task.reminderAt)) : todayKey}
        minDate={todayKey}
        onSelect={(key) => setReminderDateKey(key)}
        onClose={() => setReminderPickerOpen(false)}
        title="Reminder date"
      />

      <Modal visible={assigneeOpen} animationType="slide" onRequestClose={() => setAssigneeOpen(false)}>
        <View style={styles.modalScreen}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>Assign to</Text>
            <TouchableOpacity style={styles.iconButton} onPress={() => setAssigneeOpen(false)} accessibilityRole="button" accessibilityLabel="Close">
              <Ionicons name="close" size={24} color={colors.text} />
            </TouchableOpacity>
          </View>
          <FlatList
            data={task.members}
            keyExtractor={(m) => m.userId}
            contentContainerStyle={styles.modalList}
            ListHeaderComponent={
              autoIntake || !task.assignedUserId ? (
                <TouchableOpacity style={styles.memberRow} onPress={() => pickAssignee(null)}>
                  <Text style={styles.memberName}>{autoIntake ? 'Auto' : 'Unassigned'}</Text>
                  {!task.assignedUserId ? <Ionicons name="checkmark" size={20} color={colors.primary} /> : null}
                </TouchableOpacity>
              ) : (
                <TouchableOpacity style={styles.memberRow} onPress={() => pickAssignee(null)}>
                  <Text style={styles.memberName}>Unassign</Text>
                </TouchableOpacity>
              )
            }
            ListEmptyComponent={<Text style={styles.emptyText}>No teammates are on this case yet.</Text>}
            renderItem={({ item }) => (
              <TouchableOpacity style={styles.memberRow} onPress={() => pickAssignee(item.userId)}>
                <View style={styles.memberCopy}>
                  <Text style={styles.memberName}>{item.name}</Text>
                  {item.roleLabel ? <Text style={styles.mentionEmail}>{item.roleLabel}</Text> : null}
                </View>
                {task.assignedUserId === item.userId ? <Ionicons name="checkmark" size={20} color={colors.primary} /> : null}
              </TouchableOpacity>
            )}
          />
        </View>
      </Modal>
    </>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.surface },
  content: { padding: space.lg, paddingBottom: space.xxl, gap: space.md },
  caseLabel: { fontSize: 13, fontWeight: '700', color: colors.textSecondary, textTransform: 'uppercase', letterSpacing: 0.5 },
  titleRow: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm },
  title: { flex: 1, fontSize: 22, fontWeight: '800', color: colors.text, padding: 0 },
  titleDone: { color: colors.textSecondary, textDecorationLine: 'line-through' },
  iconButton: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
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
  helpRow: { flexDirection: 'row', gap: 6, alignItems: 'flex-start' },
  helpText: { flex: 1, fontSize: 13, lineHeight: 18, color: colors.textSecondary },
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
  banner: { borderRadius: radii.lg, borderWidth: 1, padding: space.md, flexDirection: 'row', alignItems: 'center', gap: space.md },
  bannerNext: { borderColor: '#ddd6fe', backgroundColor: '#f5f3ff' },
  bannerWarn: { borderColor: '#fde68a', backgroundColor: colors.warningMuted },
  bannerOk: { borderColor: '#a7f3d0', backgroundColor: colors.successMuted },
  bannerCopy: { flex: 1 },
  bannerTitle: { fontSize: 14, fontWeight: '800', color: '#0f172a' },
  bannerText: { marginTop: 2, fontSize: 12, lineHeight: 17, color: '#334155' },
  bannerButton: { minHeight: 40, minWidth: 76, borderRadius: radii.md, backgroundColor: '#7c3aed', paddingHorizontal: space.md, alignItems: 'center', justifyContent: 'center' },
  bannerButtonApprove: { backgroundColor: colors.success },
  bannerButtonOutline: { backgroundColor: '#fff', borderWidth: 1, borderColor: '#6ee7b7' },
  bannerButtonText: { color: '#fff', fontSize: 14, fontWeight: '800' },
  bannerButtonOutlineText: { color: '#065f46', fontSize: 14, fontWeight: '800' },
  disabled: { opacity: 0.5 },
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
    minHeight: 44,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  detailLabel: { fontSize: 13, fontWeight: '700', color: colors.textSecondary },
  detailValue: { flexShrink: 1, fontSize: 14, fontWeight: '700', color: colors.text, textAlign: 'right' },
  detailValueOverdue: { color: colors.danger },
  detailEdit: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 },
  fieldHint: { marginTop: 4, fontSize: 12, lineHeight: 17, color: colors.textSecondary },
  fieldGap: { marginTop: space.md },
  pillRow: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginTop: space.sm },
  pill: { paddingHorizontal: space.md, paddingVertical: 8, borderRadius: 999, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  pillOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  pillText: { fontSize: 13, fontWeight: '800', color: colors.text, textTransform: 'capitalize' },
  pillTextOn: { color: '#fff' },
  estimateRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: space.sm },
  estimateInput: {
    width: 56,
    minHeight: 40,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: space.sm,
    color: colors.text,
    fontSize: 15,
    backgroundColor: colors.surface,
    textAlign: 'center',
  },
  estimateUnit: { fontSize: 13, color: colors.textSecondary, marginRight: space.sm },
  reminderRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, marginTop: space.sm, minHeight: 40 },
  reminderValue: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6 },
  reminderTimes: { marginTop: space.sm },
  smallButton: { minHeight: 36, borderRadius: radii.md, backgroundColor: colors.primary, paddingHorizontal: space.md, alignItems: 'center', justifyContent: 'center' },
  smallButtonText: { color: '#fff', fontSize: 13, fontWeight: '800' },
  link: { fontSize: 13, fontWeight: '800', color: colors.primaryDark, paddingVertical: 6 },
  linkDanger: { fontSize: 13, fontWeight: '800', color: colors.danger, paddingVertical: 6 },
  pushRight: { marginLeft: 'auto' },
  question: { marginTop: space.md, paddingTop: space.md, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  questionIndex: { fontSize: 11, fontWeight: '800', color: colors.muted, textTransform: 'uppercase', letterSpacing: 0.5 },
  questionText: { marginTop: 2, fontSize: 14, fontWeight: '700', lineHeight: 20, color: colors.text },
  answerInput: {
    marginTop: space.sm,
    minHeight: 80,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.md,
    color: colors.text,
    fontSize: 15,
    textAlignVertical: 'top',
    backgroundColor: colors.surface,
  },
  answerActions: { flexDirection: 'row', alignItems: 'center', gap: space.md, marginTop: space.sm },
  answerBox: { marginTop: space.sm, borderRadius: radii.md, backgroundColor: colors.successMuted, padding: space.md },
  answerText: { fontSize: 14, lineHeight: 20, color: '#0f172a' },
  answerMeta: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
  addResponse: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: space.xs, minHeight: 36 },
  suggestions: { marginTop: space.lg, borderRadius: radii.md, borderWidth: 1, borderColor: '#fde68a', backgroundColor: colors.warningMuted, padding: space.md },
  suggestionsHeader: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  suggestionsTitle: { fontSize: 14, fontWeight: '800', color: '#0f172a' },
  proposal: { marginTop: space.md, paddingTop: space.sm, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: '#fde68a' },
  proposalMeta: { marginTop: 4, fontSize: 11, fontWeight: '700', color: colors.muted, textTransform: 'uppercase' },
  checkItem: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 40 },
  checkToggle: { flex: 1, flexDirection: 'row', alignItems: 'flex-start', gap: 8, paddingVertical: 6 },
  checkText: { flex: 1, fontSize: 14, lineHeight: 20, color: colors.text },
  checkTextDone: { color: colors.textSecondary, textDecorationLine: 'line-through' },
  addRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginTop: space.sm },
  addInput: {
    flex: 1,
    minHeight: 40,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: space.md,
    color: colors.text,
    fontSize: 15,
    backgroundColor: colors.surface,
  },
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
  saveNotes: { marginTop: space.sm, minHeight: 44, borderRadius: radii.md, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  saveNotesText: { color: '#fff', fontSize: 15, fontWeight: '800' },
  segment: { flexDirection: 'row', borderRadius: radii.md, backgroundColor: colors.surface, padding: 3, marginBottom: space.md },
  segmentItem: { flex: 1, minHeight: 36, borderRadius: radii.sm, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  segmentItemOn: { backgroundColor: colors.card, ...shadows.soft },
  segmentText: { fontSize: 13, fontWeight: '700', color: colors.textSecondary },
  segmentTextOn: { color: colors.primaryDark },
  emptyText: { paddingVertical: space.md, textAlign: 'center', fontSize: 14, color: colors.muted },
  comment: { borderRadius: radii.md, backgroundColor: colors.surface, padding: space.md, marginBottom: space.sm },
  commentHead: { flexDirection: 'row', justifyContent: 'space-between', gap: space.sm },
  commentAuthor: { fontSize: 13, fontWeight: '800', color: colors.text },
  commentTime: { fontSize: 11, color: colors.muted },
  commentBody: { marginTop: 4, fontSize: 14, lineHeight: 20, color: colors.textSecondary },
  commentInput: {
    marginTop: space.sm,
    minHeight: 64,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.md,
    color: colors.text,
    fontSize: 15,
    textAlignVertical: 'top',
    backgroundColor: colors.surface,
  },
  mentions: { marginTop: space.sm, borderRadius: radii.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  mentionItem: { paddingHorizontal: space.md, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  mentionName: { fontSize: 14, fontWeight: '700', color: colors.text },
  mentionEmail: { fontSize: 12, color: colors.textSecondary },
  historyItem: { flexDirection: 'row', gap: space.sm, marginBottom: space.md },
  historyDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: colors.muted, marginTop: 7 },
  historyCopy: { flex: 1 },
  historyText: { fontSize: 14, lineHeight: 20, color: colors.textSecondary },
  openCase: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, minHeight: 44 },
  openCaseText: { fontSize: 15, fontWeight: '700', color: colors.primary },
  modalScreen: { flex: 1, backgroundColor: colors.surface },
  modalHeader: {
    padding: space.lg,
    paddingTop: space.xxl,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.card,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  modalTitle: { fontSize: 20, fontWeight: '800', color: colors.text },
  modalList: { padding: space.lg },
  memberRow: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.md,
    backgroundColor: colors.card,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: space.lg,
    marginBottom: space.sm,
  },
  memberCopy: { flex: 1 },
  memberName: { fontSize: 16, fontWeight: '700', color: colors.text },
})
