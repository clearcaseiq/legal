/**
 * Per-case Ask Copilot and Rose panes — shared by the Tasks subtabs and the
 * standalone case-ai screen.
 */
import { LegalVerificationNotice } from '../LegalVerificationNotice'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'
import { router } from 'expo-router'
import { Ionicons } from '@expo/vector-icons'
import {
  approveAllLeadTasks,
  askCaseCopilot,
  getApiErrorMessage,
  getCaseCoach,
  getLeadCommandCenter,
  getLeadTasks,
  type CaseCoach,
  type CaseTaskRow,
  type CopilotTurn,
} from '../../lib/api'
import { isAiTask } from '../../lib/caseTasks'
import { colors, radii, shadows, space } from '../../theme/tokens'

const FALLBACK_PROMPTS = [
  'What are the strongest facts in this case?',
  'What is blocking demand readiness?',
  'What will the insurer attack?',
]

const PRIORITY_COLOR: Record<string, string> = {
  critical: colors.danger,
  high: colors.warning,
  medium: colors.primary,
  low: colors.textSecondary,
}

type Answer = CopilotTurn & { sources: Array<{ label: string; detail: string }> }

type PaneProps = {
  leadId: string
  /** When true, skip an inner ScrollView so the case page can scroll the pane. */
  embedded?: boolean
  /** Rose "Open tasks" — switch to Queue on the case when provided. */
  onOpenQueue?: () => void
}

export function CopilotPane({ leadId, embedded }: PaneProps) {
  const [commandCenter, setCommandCenter] = useState<any>(null)
  const [question, setQuestion] = useState('')
  const [asking, setAsking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [answers, setAnswers] = useState<Answer[]>([])
  const historyRef = useRef<CopilotTurn[]>([])
  const scrollRef = useRef<ScrollView>(null)

  useEffect(() => {
    historyRef.current = []
    setAnswers([])
    getLeadCommandCenter(leadId).then(setCommandCenter).catch(() => setCommandCenter(null))
  }, [leadId])

  const suggested: string[] = commandCenter?.copilot?.suggestedPrompts?.length
    ? commandCenter.copilot.suggestedPrompts
    : FALLBACK_PROMPTS
  const readiness = Math.round(Number(commandCenter?.readiness?.score ?? 0))

  async function ask(raw: string) {
    const q = raw.trim()
    if (!q || asking) return
    setQuestion('')
    setAsking(true)
    setError(null)
    try {
      const res = await askCaseCopilot(leadId, q, historyRef.current)
      const turn = { question: q, answer: res.answer, sources: Array.isArray(res.sources) ? res.sources : [] }
      historyRef.current = [...historyRef.current, { question: q, answer: res.answer }].slice(-6)
      setAnswers((current) => [...current, turn])
      if (!embedded) setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 50)
    } catch (err: unknown) {
      setError(getApiErrorMessage(err))
    } finally {
      setAsking(false)
    }
  }

  const body = (
    <>
      <View style={[styles.card, embedded && styles.cardEmbedded]}>
        <Text style={styles.cardTitle}>Ask about this case</Text>
        <Text style={styles.muted}>
          Answers are grounded in intake, documents, chronology and case activity, with the sources they used.
        </Text>
        <Text style={styles.readiness}>
          Demand readiness <Text style={styles.bold}>{readiness}%</Text>
          {commandCenter?.readiness?.label ? ` · ${commandCenter.readiness.label}` : ''}
        </Text>
        {commandCenter?.nextBestAction?.title ? <Text style={styles.muted}>Next: {commandCenter.nextBestAction.title}</Text> : null}
      </View>

      {answers.length === 0 ? (
        <View style={styles.chips}>
          {suggested.slice(0, 5).map((prompt) => (
            <TouchableOpacity key={prompt} style={styles.chip} onPress={() => void ask(prompt)} disabled={asking}>
              <Text style={styles.chipText}>{prompt}</Text>
            </TouchableOpacity>
          ))}
        </View>
      ) : null}

      {answers.map((turn, i) => (
        <View key={i} style={styles.turn}>
          <Text style={styles.questionText}>{turn.question}</Text>
          <View style={[styles.card, embedded && styles.cardEmbedded]}>
            <Text style={styles.answerText}>{turn.answer}</Text>
            {turn.sources.map((source) => (
              <View key={`${source.label}:${source.detail.slice(0, 40)}`} style={styles.source}>
                <Text style={styles.sourceText}>
                  <Text style={styles.bold}>{source.label}: </Text>
                  {source.detail}
                </Text>
              </View>
            ))}
          </View>
        </View>
      ))}
      {asking ? <ActivityIndicator style={{ marginVertical: space.md }} color={colors.primary} /> : null}
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </>
  )

  const composer = (
    <View style={[styles.composer, embedded && styles.composerEmbedded]}>
      <TextInput
        style={styles.input}
        value={question}
        onChangeText={setQuestion}
        placeholder="Ask about this case…"
        placeholderTextColor={colors.muted}
        editable={!asking}
        onSubmitEditing={() => void ask(question)}
        returnKeyType="send"
      />
      <TouchableOpacity
        style={[styles.send, (!question.trim() || asking) && { opacity: 0.4 }]}
        onPress={() => void ask(question)}
        disabled={!question.trim() || asking}
        accessibilityLabel="Ask"
      >
        <Ionicons name="send" size={18} color="#fff" />
      </TouchableOpacity>
    </View>
  )

  if (embedded) {
    return (
      <View style={styles.embedded}>
        {body}
        {composer}
      </View>
    )
  }

  return (
    <>
      <ScrollView ref={scrollRef} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {body}
      </ScrollView>
      {composer}
    </>
  )
}

export function RosePane({ leadId, embedded, onOpenQueue }: PaneProps) {
  const [coach, setCoach] = useState<CaseCoach | null>(null)
  const [tasks, setTasks] = useState<CaseTaskRow[]>([])
  const [running, setRunning] = useState(true)
  const [approving, setApproving] = useState(false)
  const [msg, setMsg] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null)

  const run = useCallback(
    async (announce: boolean) => {
      setRunning(true)
      try {
        const [nextCoach, nextTasks] = await Promise.all([getCaseCoach(leadId), getLeadTasks(leadId)])
        setCoach(nextCoach)
        setTasks(nextTasks)
        if (announce) setMsg({ tone: 'ok', text: 'Rose reviewed this case and updated next actions.' })
      } catch (err: unknown) {
        setMsg({ tone: 'err', text: getApiErrorMessage(err) })
      } finally {
        setRunning(false)
      }
    },
    [leadId],
  )

  useEffect(() => {
    void run(false)
  }, [run])

  const roseTasks = useMemo(
    () => tasks.filter((t) => isAiTask(t.taskType) && !['done', 'completed', 'cancelled'].includes(String(t.status).toLowerCase())),
    [tasks],
  )
  const pending = roseTasks.filter((t) => String(t.reviewStatus || '').toLowerCase() === 'pending')

  async function approve() {
    setApproving(true)
    try {
      const res = await approveAllLeadTasks(leadId)
      setMsg({ tone: 'ok', text: `Approved ${res.approved} task${res.approved === 1 ? '' : 's'} for this case.` })
      setTasks(await getLeadTasks(leadId))
    } catch (err: unknown) {
      setMsg({ tone: 'err', text: getApiErrorMessage(err) })
    } finally {
      setApproving(false)
    }
  }

  const openQueue = () => {
    if (onOpenQueue) onOpenQueue()
    else router.push({ pathname: '/(app)/tasks', params: { leadId } })
  }

  const body = (
    <>
      <View style={[styles.card, embedded && styles.cardEmbedded]}>
        <Text style={styles.cardTitle}>Rose — AI Case Manager</Text>
        <Text style={styles.muted}>
          Rose reviews this case and raises the next tasks. She spots the work; your team still does it.
        </Text>
        <View style={styles.roseActions}>
          <TouchableOpacity style={[styles.primaryButton, running && { opacity: 0.6 }]} onPress={() => void run(true)} disabled={running}>
            {running ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryButtonText}>Run Rose on this case</Text>}
          </TouchableOpacity>
          {pending.length > 0 ? (
            <TouchableOpacity style={styles.secondaryButton} onPress={() => void approve()} disabled={approving}>
              {approving ? <ActivityIndicator color={colors.success} /> : <Text style={styles.secondaryButtonText}>Approve pending ({pending.length})</Text>}
            </TouchableOpacity>
          ) : null}
        </View>
      </View>

      {msg ? <Text style={msg.tone === 'ok' ? styles.ok : styles.error}>{msg.text}</Text> : null}

      <View style={styles.statRow}>
        <View style={styles.stat}>
          <Text style={styles.statValue}>{roseTasks.length}</Text>
          <Text style={styles.statLabel}>Raised by Rose (open)</Text>
        </View>
        <View style={styles.stat}>
          <Text style={styles.statValue}>{pending.length}</Text>
          <Text style={styles.statLabel}>Pending review</Text>
        </View>
        <TouchableOpacity style={styles.stat} onPress={openQueue}>
          <Ionicons name="list-outline" size={20} color={colors.primary} />
          <Text style={[styles.statLabel, { color: colors.primary }]}>Open tasks</Text>
        </TouchableOpacity>
      </View>

      {coach ? (
        <View style={[styles.card, embedded && styles.cardEmbedded]}>
          <Text style={styles.cardTitle}>Case coach</Text>
          {coach.headline ? <Text style={styles.answerText}>{coach.headline}</Text> : null}
          {(coach.insights || []).map((insight) => (
            <View key={insight.key} style={styles.insight}>
              <View style={[styles.priorityDot, { backgroundColor: PRIORITY_COLOR[insight.priority] || colors.muted }]} />
              <View style={{ flex: 1 }}>
                <Text style={styles.insightTitle}>{insight.title}</Text>
                {insight.why ? <Text style={styles.muted}>{insight.why}</Text> : null}
                {insight.authority ? (
                  <LegalVerificationNotice verification={insight.authority.verification} audience="attorney" />
                ) : null}
                {insight.impact ? <Text style={styles.insightImpact}>{insight.impact}</Text> : null}
              </View>
            </View>
          ))}
          {(coach.insights || []).length === 0 ? <Text style={styles.muted}>Nothing needs attention right now.</Text> : null}
        </View>
      ) : null}
    </>
  )

  if (embedded) return <View style={styles.embedded}>{body}</View>
  return <ScrollView contentContainerStyle={styles.content}>{body}</ScrollView>
}

const styles = StyleSheet.create({
  content: { padding: space.lg, paddingBottom: space.xxl },
  embedded: { gap: space.sm },
  card: {
    backgroundColor: colors.card,
    borderRadius: radii.lg,
    padding: space.lg,
    marginBottom: space.md,
    borderWidth: 1,
    borderColor: colors.border,
    ...shadows.soft,
  },
  cardEmbedded: { marginBottom: 0 },
  cardTitle: { fontSize: 15, fontWeight: '800', color: colors.text, marginBottom: space.xs },
  muted: { fontSize: 13, lineHeight: 19, color: colors.textSecondary },
  bold: { fontWeight: '700', color: colors.text },
  readiness: { marginTop: space.md, fontSize: 13, color: colors.textSecondary },
  chips: { gap: space.sm, marginBottom: space.md },
  chip: { borderWidth: 1, borderColor: colors.border, borderRadius: radii.md, padding: space.md, backgroundColor: colors.card },
  chipText: { fontSize: 14, color: colors.text },
  turn: { marginBottom: space.sm },
  questionText: {
    alignSelf: 'flex-end',
    maxWidth: '85%',
    backgroundColor: colors.primary + '18',
    color: colors.text,
    padding: space.md,
    borderRadius: radii.md,
    marginBottom: space.sm,
    fontSize: 14,
  },
  answerText: { fontSize: 15, lineHeight: 22, color: colors.text },
  source: { marginTop: space.sm, padding: space.sm, borderRadius: radii.sm, backgroundColor: colors.surface },
  sourceText: { fontSize: 12, lineHeight: 17, color: colors.textSecondary },
  composer: {
    flexDirection: 'row',
    gap: space.sm,
    padding: space.md,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    backgroundColor: colors.card,
  },
  composerEmbedded: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.md,
    marginTop: space.sm,
  },
  input: {
    flex: 1,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.md,
    paddingHorizontal: space.md,
    paddingVertical: 10,
    fontSize: 15,
    color: colors.text,
    backgroundColor: colors.surface,
  },
  send: { width: 44, borderRadius: radii.md, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  error: { color: colors.danger, fontSize: 13, marginBottom: space.md },
  ok: { color: colors.success, fontSize: 13, marginBottom: space.md },
  roseActions: { gap: space.sm, marginTop: space.md },
  primaryButton: { backgroundColor: colors.primary, borderRadius: radii.md, paddingVertical: 12, alignItems: 'center' },
  primaryButtonText: { color: '#fff', fontSize: 14, fontWeight: '800' },
  secondaryButton: {
    borderWidth: 1,
    borderColor: colors.success,
    borderRadius: radii.md,
    paddingVertical: 12,
    alignItems: 'center',
    backgroundColor: colors.successMuted,
  },
  secondaryButtonText: { color: colors.success, fontSize: 14, fontWeight: '800' },
  statRow: { flexDirection: 'row', gap: space.sm, marginBottom: space.md },
  stat: {
    flex: 1,
    backgroundColor: colors.card,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.md,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  statValue: { fontSize: 22, fontWeight: '800', color: colors.text },
  statLabel: { fontSize: 11, fontWeight: '700', color: colors.textSecondary, textAlign: 'center' },
  insight: { flexDirection: 'row', gap: space.sm, marginTop: space.md },
  priorityDot: { width: 10, height: 10, borderRadius: 5, marginTop: 5 },
  insightTitle: { fontSize: 14, fontWeight: '700', color: colors.text },
  insightImpact: { fontSize: 12, color: colors.textSecondary, marginTop: 2, fontStyle: 'italic' },
})
