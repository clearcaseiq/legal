import { LegalVerificationNotice } from '../../../src/components/LegalVerificationNotice'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  Modal,
  TextInput,
  KeyboardAvoidingView,
  Platform,
  Linking,
  Alert,
  AppState,
} from 'react-native'
import * as Haptics from 'expo-haptics'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useFocusEffect, useLocalSearchParams, router } from 'expo-router'
import { Ionicons } from '@expo/vector-icons'
import {
  getLeadDetails,
  getApiErrorMessage,
  getApiErrorCode,
  fetchAttorneyAgreement,
  fetchAttorneyAgreementStatus,
  acceptAttorneyAgreement,
  createRoutingFeePaymentSession,
  type AttorneyAgreement,
  getResponseSlaHours,
  getLeadEvidenceFiles,
  getLeadQuality,
  getOrCreateAttorneyChatRoom,
  createLeadContact,
  createNegotiationEvent,
  createSolTask,
  getLeadCommandCenter,
  getLeadNegotiations,
  getTasksSummary,
  reviewLeadEvidenceFile,
  runConflictCheck,
  toAbsoluteApiUrl,
  updateCaseTask,
  updateLeadStatus,
  updatePlaintiffCaseStatus,
  getCaseTime,
  getLeadExpenses,
  type CaseTimeResponse,
  type LeadEvidenceFile,
  type LeadQualityDetails,
  type NegotiationEvent,
  type TaskSummaryItem,
} from '../../../src/lib/api'
import { InlineErrorBanner } from '../../../src/components/InlineErrorBanner'
import { ScreenState } from '../../../src/components/ScreenState'
import { SlaCountdown } from '../../../src/components/SlaCountdown'
import { useAttorneyDashboardData } from '../../../src/contexts/AttorneyDashboardContext'
import { navigateAttorneyQueueItem, type QueueActionType } from '../../../src/lib/attorneyQueueNav'
import { runOrQueue } from '../../../src/lib/offlineQueue'
import { DEFAULT_INTRO_TEMPLATE } from '../../../src/lib/quickReplies'
import { addEventToCalendar } from '../../../src/lib/addToCalendar'
import { describeStageUnlock, isAiTask } from '../../../src/lib/caseTasks'
import { DECLINE_REASONS, type DeclineReasonCode } from '../../../src/constants/declineReasons'
import { colors, radii, space, shadows } from '../../../src/theme/tokens'
import { formatClaimType, formatLifecycleState, formatStatus, leadLabel, parseFacts } from '../../../src/lib/formatLead'
import { webLink } from '../../../src/lib/legalLinks'
import { InsuranceReviewCard, MedicalReviewCard, SceneDiagramCard } from '../../../src/components/CaseReviewCards'
import { BillingEntrySheet, type BillingEntryKind } from '../../../src/components/BillingEntrySheet'
import {
  CaseActivityCard,
  CaseControlsCard,
  ClientInfoCard,
  CorrectionImpactCard,
  DamagesCard,
  DemandLettersCard,
  DeliveryJobsCard,
  ESignCard,
  InsurancePoliciesCard,
  LiabilityCard,
  MedicalTimelineCard,
  ReferralsCard,
  SettlementCard,
} from '../../../src/components/CaseWorkspaceCards'
import { CaseTasksPanel, toTaskSub, type TaskSub } from '../../../src/components/casework/CaseTasksPanel'
import { useAuth } from '../../../src/contexts/AuthContext'

/** Mirrors the web case workspace tabs (app/src/features/casework/caseSections.ts). */
const CASE_TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'tasks', label: 'Tasks' },
  { id: 'documents', label: 'Documents' },
  { id: 'claim', label: 'Claim' },
  { id: 'resolution', label: 'Resolution' },
  { id: 'billing', label: 'Billing' },
] as const
type CaseTab = (typeof CASE_TABS)[number]['id']

function toCaseTab(value?: string): CaseTab {
  return CASE_TABS.some((t) => t.id === value) ? (value as CaseTab) : 'overview'
}

type AcceptOptions = {
  conflictAcknowledged?: boolean
  /** Retrying after the attorney returned from the case-fee checkout. */
  resumed?: boolean
  /** The fee session came back settled without a checkout, so a second fee refusal is real. */
  feeSettled?: boolean
}

const PIPELINE_STATUSES = [
  { value: 'contacted', label: 'Contacted' },
  { value: 'consulted', label: 'Consulted' },
  { value: 'retained', label: 'Retained' },
] as const

const PLAINTIFF_STATUSES = [
  { value: 'UNDER_REVIEW', label: 'Under review' },
  { value: 'NEGOTIATION', label: 'Negotiation' },
  { value: 'SETTLED', label: 'Settled' },
  { value: 'CLOSED', label: 'Closed' },
] as const

const NEGOTIATION_TYPES = [
  { value: 'demand', label: 'Demand' },
  { value: 'offer', label: 'Offer' },
  { value: 'counter', label: 'Counter' },
  { value: 'note', label: 'Note' },
] as const

export default function LeadDetailScreen() {
  const insets = useSafeAreaInsets()
  const { id, action, paid, tab: tabParam, sub: subParam } = useLocalSearchParams<{
    id: string
    action?: string
    paid?: string
    tab?: string
    sub?: string
  }>()
  const { user } = useAuth()
  const [tab, setTab] = useState<CaseTab>(() => toCaseTab(tabParam))
  const [tasksSub, setTasksSub] = useState<TaskSub>(() => toTaskSub(subParam))
  const [billingTime, setBillingTime] = useState<CaseTimeResponse | null>(null)
  const [billingCosts, setBillingCosts] = useState<number | null>(null)
  const [billingError, setBillingError] = useState<string | null>(null)
  const [entryKind, setEntryKind] = useState<BillingEntryKind | null>(null)
  const { data: dashboardData, refresh: refreshDashboard } = useAttorneyDashboardData()
  const hasFocusedOnceRef = useRef(false)
  const [lead, setLead] = useState<any>(null)
  const [evidenceFiles, setEvidenceFiles] = useState<LeadEvidenceFile[]>([])
  const [leadQuality, setLeadQuality] = useState<LeadQualityDetails | null>(null)
  const [loading, setLoading] = useState(true)
  const [deciding, setDeciding] = useState(false)
  const [declineOpen, setDeclineOpen] = useState(false)
  const [acceptOpen, setAcceptOpen] = useState(false)
  const [declineReason, setDeclineReason] = useState<DeclineReasonCode | ''>('')
  const [declineOther, setDeclineOther] = useState('')
  const [loadError, setLoadError] = useState<string | null>(null)
  const [decisionError, setDecisionError] = useState<string | null>(null)
  const [evidenceError, setEvidenceError] = useState<string | null>(null)
  const [declineValidation, setDeclineValidation] = useState<string | null>(null)
  const [decisionNotice, setDecisionNotice] = useState<{
    tone: 'success' | 'error'
    text: string
    canMessage?: boolean
  } | null>(null)
  const [commandCenter, setCommandCenter] = useState<any>(null)
  const [negotiations, setNegotiations] = useState<NegotiationEvent[]>([])
  const [caseTasks, setCaseTasks] = useState<TaskSummaryItem[]>([])
  const [actionBusy, setActionBusy] = useState<string | null>(null)
  const [plaintiffStatusOpen, setPlaintiffStatusOpen] = useState(false)
  const [plaintiffStatus, setPlaintiffStatus] = useState<(typeof PLAINTIFF_STATUSES)[number]['value']>('UNDER_REVIEW')
  const [plaintiffMessage, setPlaintiffMessage] = useState('')
  const [negotiationOpen, setNegotiationOpen] = useState(false)
  const [negotiationType, setNegotiationType] = useState<(typeof NEGOTIATION_TYPES)[number]['value']>('offer')
  const [negotiationAmount, setNegotiationAmount] = useState('')
  const [negotiationNotes, setNegotiationNotes] = useState('')
  const [agreementDoc, setAgreementDoc] = useState<AttorneyAgreement | null>(null)
  const [agreementBusy, setAgreementBusy] = useState(false)
  const [feeCheckoutUrl, setFeeCheckoutUrl] = useState<string | null>(null)
  const acceptOptsRef = useRef<AcceptOptions>({})
  const acceptInFlightRef = useRef(false)
  const awaitingFeeRef = useRef(false)
  const handleAcceptRef = useRef<(opts?: AcceptOptions) => Promise<void>>(async () => {})

  const loadLead = useCallback(async () => {
    if (!id) return
    setLoadError(null)
    setEvidenceError(null)
    try {
      const [leadData, evidenceData] = await Promise.all([
        getLeadDetails(id),
        getLeadEvidenceFiles(id).catch((err: unknown) => {
          setEvidenceError(getApiErrorMessage(err))
          return []
        }),
      ])
      setLead(leadData)
      setEvidenceFiles(evidenceData)
      getLeadQuality(id)
        .then(setLeadQuality)
        .catch(() => setLeadQuality(null))
      getLeadCommandCenter(id)
        .then(setCommandCenter)
        .catch(() => setCommandCenter(null))
      getLeadNegotiations(id)
        .then(setNegotiations)
        .catch(() => setNegotiations([]))
      getTasksSummary()
        .then((summary) => {
          const all = [
            ...(summary.overdue || []),
            ...(summary.today || []),
            ...(summary.upcoming || []),
            ...(summary.noDueDate || []),
          ]
          setCaseTasks(all.filter((task) => task.leadId === id))
        })
        .catch(() => setCaseTasks([]))
    } catch (err: unknown) {
      setLead(null)
      setEvidenceFiles([])
      setLeadQuality(null)
      setCommandCenter(null)
      setNegotiations([])
      setCaseTasks([])
      setLoadError(getApiErrorMessage(err))
    } finally {
      setLoading(false)
    }
  }, [id])

  useEffect(() => {
    hasFocusedOnceRef.current = false
    if (id) void loadLead()
  }, [id, loadLead])

  const [slaHours, setSlaHours] = useState<number | null>(null)
  useEffect(() => {
    void getResponseSlaHours().then(setSlaHours)
  }, [])

  // Coming back from the case-fee checkout in the browser: finish the accept.
  // The server confirms the payment with Stripe, so an unpaid return just
  // leaves the "finish payment" prompt in place.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active' && awaitingFeeRef.current) void handleAcceptRef.current({ resumed: true })
    })
    return () => sub.remove()
  }, [])

  const paidDeepLinkHandledRef = useRef(false)
  useEffect(() => {
    if (paid === '1' && lead && !paidDeepLinkHandledRef.current) {
      paidDeepLinkHandledRef.current = true
      void handleAcceptRef.current({ resumed: true })
    }
  }, [paid, lead])

  // Deep-linked from a "Decline" push action button: open the reason picker once.
  const declineDeepLinkHandledRef = useRef(false)
  useEffect(() => {
    if (action === 'decline' && lead && !declineDeepLinkHandledRef.current) {
      declineDeepLinkHandledRef.current = true
      setDeclineOpen(true)
    }
  }, [action, lead])

  useFocusEffect(
    useCallback(() => {
      if (!id) return
      void refreshDashboard({ silent: true })
      if (!hasFocusedOnceRef.current) {
        hasFocusedOnceRef.current = true
        return
      }
      void loadLead()
    }, [id, loadLead, refreshDashboard])
  )

  const cachedLeadForCase = useMemo(() => {
    const leads = dashboardData?.recentLeads
    if (!Array.isArray(leads) || !id) return null
    return leads.find((l: { id?: string }) => l.id === id) ?? null
  }, [dashboardData, id])

  const missingAction = leadQuality?.missingItems?.find((item) => item?.actionType)
  const suggestedNext = (
    cachedLeadForCase?.demandReadiness?.nextAction ||
    lead?.demandReadiness?.nextAction ||
    leadQuality?.demandReadiness?.nextAction ||
    (missingAction
      ? {
          title: missingAction.label,
          detail: missingAction.detail,
          actionType: missingAction.actionType,
        }
      : undefined)
  ) as
    | { title?: string; detail?: string; actionType?: QueueActionType }
    | undefined

  const assessment = lead?.assessment || {}
  const facts = parseFacts(assessment.facts)
  const narrative =
    facts?.incident?.narrative && typeof facts.incident.narrative === 'string'
      ? facts.incident.narrative.slice(0, 420) + (facts.incident.narrative.length > 420 ? '…' : '')
      : null
  const plaintiff =
    assessment.user &&
    `${assessment.user.firstName || ''} ${assessment.user.lastName || ''}`.trim()
  const plaintiffPhone = assessment.user?.phone || null
  const plaintiffEmail = assessment.user?.email || null
  const checklistItems = Array.isArray(leadQuality?.evidenceChecklist?.required) ? leadQuality.evidenceChecklist.required : []
  const checklistUploaded = checklistItems.filter((item) => item?.uploaded).length
  const latestConflict = leadQuality?.conflicts?.find((item) => !item?.isResolved) || leadQuality?.conflicts?.[0]
  const solDays = Number(leadQuality?.sol?.daysUntilExpiration ?? leadQuality?.sol?.daysRemaining ?? NaN)
  const isSolUrgent = Boolean(leadQuality?.sol?.isUrgent) || (Number.isFinite(solDays) && solDays <= 90)
  const solDeadlineRaw = leadQuality?.sol?.deadline || leadQuality?.sol?.expiresAt || null
  const solDeadlineDate = useMemo(() => {
    if (!solDeadlineRaw) return null
    const d = new Date(solDeadlineRaw)
    return Number.isFinite(d.getTime()) ? d : null
  }, [solDeadlineRaw])
  const negotiationSummary = commandCenter?.negotiationSummary || {}
  const latestNegotiation = negotiations[0]
  const prediction = assessment.latestPrediction || {}
  const bands = prediction.bands || {}
  const settlementBands = bands.settlement || bands
  const trialBands = bands.trial || {}
  const settlementLow = Number(settlementBands.p25 ?? settlementBands.low ?? settlementBands.downside ?? 0)
  const settlementHigh = Number(settlementBands.p75 ?? settlementBands.high ?? settlementBands.upside ?? 0)
  const trialLow = Number(trialBands.p25 ?? (settlementHigh ? Math.round(settlementHigh * 1.35) : 0))
  const trialHigh = Number(trialBands.p75 ?? (settlementHigh ? Math.round(settlementHigh * 3.25) : 0))
  const viabilityBreakdown = leadQuality?.viabilityBreakdown || {}
  const viabilityPercent = normalizePercent(lead?.viabilityScore ?? viabilityBreakdown.overall ?? prediction.viability?.overall)
  const liabilityPercent = normalizePercent(lead?.liabilityScore ?? viabilityBreakdown.liability ?? prediction.viability?.liability)
  const severityPercent = normalizePercent(
    prediction.severity?.score ??
      (typeof prediction.severity?.level === 'number' ? prediction.severity.level / 4 : undefined) ??
      lead?.damagesScore ??
      viabilityBreakdown.damages
  )
  const caseCompletenessPercent = checklistItems.length
    ? Math.round((checklistUploaded / checklistItems.length) * 100)
    : Math.max(0, Math.min(100, Math.round(Number(leadQuality?.readinessScore || viabilityPercent || 0))))
  const attorneyAcceptancePercent = buildAcceptanceProbability({
    settlementLow,
    settlementHigh,
    liabilityPercent,
    severityPercent,
    completenessPercent: caseCompletenessPercent,
    evidenceCount: evidenceFiles.length || assessment.evidenceCount || 0,
  })
  const caseStrengthLabel = scoreLabel(viabilityPercent, 'Strong', 'Moderate', 'Needs work')
  const liabilityLabel = scoreLabel(liabilityPercent, 'Moderate-Strong', 'Mixed', 'Needs proof')
  const severityLabel = scoreLabel(severityPercent, 'Moderate-Severe', 'Moderate', 'Developing')
  const acceptanceLabel = scoreLabel(attorneyAcceptancePercent, 'Very Likely', 'Possible', 'Uncertain')
  const hasMriSignal = hasTextSignal(facts, leadQuality, ['mri', 'imaging'])
  const hasInjectionSignal = hasTextSignal(facts, leadQuality, ['injection', 'epidural'])
  const hasSurgerySignal = hasTextSignal(facts, leadQuality, ['surgery', 'fusion'])
  const hasTreatmentDurationSignal = Array.isArray(facts?.treatment) && facts.treatment.length >= 2

  const status = (lead?.status || '').toLowerCase()
  const lifecycleState = (lead?.lifecycleState || '').toLowerCase()
  const canDecide = status === 'submitted'
  const isDeclined = status === 'declined' || status === 'rejected'
  // Case-working tools (messaging, scheduling, tasks, document requests, billing)
  // only apply once the attorney has taken the case. Until then this screen is a
  // review-only offer, mirroring the web pre-acceptance view.
  const canWorkCase = !canDecide && !isDeclined
  const lifecycleLabel = formatLifecycleState(lead?.lifecycleState)

  // Case overview (mirrors the web workspace Overview/Info: timeline, status, tasks, case info).
  const openedAtRaw = lead?.submittedAt || assessment?.createdAt || lead?.createdAt || null
  const retainedAtRaw = lead?.status === 'retained' ? lead?.convertedAt || lead?.retainedAt || null : null
  const stageLabelText = lifecycleLabel || formatStatus(lead?.status) || 'No stage'
  // Passed to the tasks screen so it can title itself without refetching the case.
  const caseTasksLabel = lead ? leadLabel(lead) : ''
  const daysOpen = useMemo(() => {
    if (!openedAtRaw) return null
    const opened = new Date(openedAtRaw).getTime()
    if (!Number.isFinite(opened)) return null
    return Math.max(0, Math.floor((Date.now() - opened) / 86400000))
  }, [openedAtRaw])
  const todayStartMs = useMemo(() => new Date(new Date().setHours(0, 0, 0, 0)).getTime(), [])
  const caseTasksNext30 = useMemo(() => {
    const horizon = Date.now() + 30 * 86400000
    return caseTasks
      .filter((task) => task.dueDate && String(task.status || '').toLowerCase() !== 'done')
      .map((task) => ({ ...task, ts: new Date(task.dueDate as string).getTime() }))
      .filter((task) => Number.isFinite(task.ts) && task.ts <= horizon)
      .sort((a, b) => a.ts - b.ts)
  }, [caseTasks])

  useEffect(() => {
    if (tabParam) setTab(toCaseTab(tabParam))
  }, [tabParam])

  useEffect(() => {
    if (subParam) setTasksSub(toTaskSub(subParam))
  }, [subParam])

  // Pre-acceptance review has no tabs, so every section renders in one scroll.
  const showTab = (t: CaseTab) => !canWorkCase || tab === t

  const loadBilling = useCallback(async () => {
    if (!id) return
    setBillingError(null)
    const [time, costs] = await Promise.allSettled([getCaseTime(id), getLeadExpenses(id)])
    if (time.status === 'fulfilled') setBillingTime(time.value)
    if (costs.status === 'fulfilled') setBillingCosts(costs.value.reduce((sum, c) => sum + (Number(c.amount) || 0), 0))
    if (time.status === 'rejected' && costs.status === 'rejected') {
      setBillingError(getApiErrorMessage(time.reason))
    }
  }, [id])

  useEffect(() => {
    if (canWorkCase && tab === 'billing') void loadBilling()
  }, [canWorkCase, tab, loadBilling])

  const venueText = [assessment.venueCounty, assessment.venueState].filter(Boolean).join(', ') || '—'
  const lifecycleHelp =
    lifecycleState === 'manual_review_needed'
      ? 'Routing moved to manual review. A coordinator may intervene before this case is sent back out.'
      : lifecycleState === 'plaintiff_info_requested'
        ? 'The plaintiff owes more information before this case can continue moving.'
        : lifecycleState === 'needs_more_info'
          ? 'More case information is needed before routing can proceed cleanly.'
          : lifecycleState === 'not_routable_yet'
            ? 'The case is not routable yet and may need stronger facts or documentation.'
            : null

  function formatEvidenceCategory(category?: string | null) {
    if (!category) return 'Evidence'
    return category
      .split('_')
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' ')
  }

  function formatEvidenceMeta(file: LeadEvidenceFile) {
    const parts = [formatEvidenceCategory(file.category)]
    if (file.createdAt) {
      parts.push(new Date(file.createdAt).toLocaleDateString())
    }
    return parts.join(' · ')
  }

  async function openEvidenceFile(file: LeadEvidenceFile) {
    try {
      await Linking.openURL(toAbsoluteApiUrl(file.fileUrl))
    } catch (err: unknown) {
      setDecisionError(getApiErrorMessage(err))
    }
  }

  async function openExternal(url: string) {
    try {
      await Linking.openURL(url)
    } catch (err: unknown) {
      setDecisionError(getApiErrorMessage(err))
    }
  }

  async function openAndLogContact(type: 'call' | 'sms' | 'email', value: string) {
    if (!id) return
    const url = type === 'call' ? `tel:${value}` : type === 'sms' ? `sms:${value}` : `mailto:${value}`
    await openExternal(url)
    createLeadContact(id, {
      contactType: type,
      contactMethod: value,
      notes: `Quick ${type === 'sms' ? 'text' : type} action from mobile.`,
    }).catch(() => {})
  }

  async function openInAppChat(options?: { prefill?: string }) {
    const userId = assessment.userId || assessment.user?.id
    if (!userId) {
      setDecisionError('This case does not have a linked plaintiff account for in-app messaging yet.')
      return
    }
    try {
      const room = await getOrCreateAttorneyChatRoom({
        userId,
        assessmentId: assessment.id || lead?.assessmentId,
      })
      if (room.chatRoomId) {
        const query = options?.prefill ? `?draft=${encodeURIComponent(options.prefill)}` : ''
        router.push(`/(app)/chat/${room.chatRoomId}${query}`)
      }
    } catch (err: unknown) {
      setDecisionError(getApiErrorMessage(err))
    }
  }

  // Web conversation links (/attorney-dashboard/draft-message/:leadId) open the case's client chat.
  const messageDeepLinkHandledRef = useRef(false)
  useEffect(() => {
    if (action === 'message' && lead && !messageDeepLinkHandledRef.current) {
      messageDeepLinkHandledRef.current = true
      void openInAppChat()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [action, lead])

  function showSuccess(text: string) {
    setDecisionNotice({ tone: 'success', text })
  }

  async function handleConflictCheck() {
    if (!id) return
    setActionBusy('conflict')
    setDecisionError(null)
    try {
      const result = await runConflictCheck(id)
      await getLeadQuality(id).then(setLeadQuality).catch(() => {})
      const risk = result?.details?.riskLevel || result?.conflictCheck?.riskLevel || 'clear'
      showSuccess(risk === 'high' ? 'Conflict check completed. Review required before accepting this case.' : 'Conflict check completed.')
    } catch (err: unknown) {
      setDecisionError(getApiErrorMessage(err))
    } finally {
      setActionBusy(null)
    }
  }

  async function handlePipelineStatus(value: 'contacted' | 'consulted' | 'retained') {
    if (!id) return
    setActionBusy(`pipeline:${value}`)
    setDecisionError(null)
    try {
      const updated = await updateLeadStatus(id, value)
      setLead((current: any) => (current ? { ...current, ...updated } : updated))
      await refreshDashboard({ force: true, silent: true })
      showSuccess(`Pipeline updated to ${formatStatus(value)}.`)
    } catch (err: unknown) {
      setDecisionError(getApiErrorMessage(err))
    } finally {
      setActionBusy(null)
    }
  }

  async function submitPlaintiffStatus() {
    if (!id) return
    setActionBusy('plaintiff-status')
    setDecisionError(null)
    try {
      const result = await updatePlaintiffCaseStatus(id, {
        status: plaintiffStatus,
        message: plaintiffMessage.trim() || undefined,
      })
      setLead((current: any) => current ? { ...current, assessment: { ...current.assessment, status: plaintiffStatus } } : current)
      setPlaintiffStatusOpen(false)
      setPlaintiffMessage('')
      showSuccess(
        result?.clientNotified
          ? 'Case status updated. Your client was emailed and notified.'
          : 'Case status updated. Your client was not notified — they may not have a portal account yet.'
      )
    } catch (err: unknown) {
      setDecisionError(getApiErrorMessage(err))
    } finally {
      setActionBusy(null)
    }
  }

  async function submitNegotiation() {
    if (!id) return
    const amount = Number(negotiationAmount.replace(/[$,]/g, ''))
    setActionBusy('negotiation')
    setDecisionError(null)
    try {
      await createNegotiationEvent(id, {
        eventType: negotiationType,
        amount: Number.isFinite(amount) && amount > 0 ? amount : undefined,
        notes: negotiationNotes.trim() || undefined,
      })
      const [events, center] = await Promise.all([
        getLeadNegotiations(id).catch(() => []),
        getLeadCommandCenter(id).catch(() => null),
      ])
      setNegotiations(events)
      setCommandCenter(center)
      setNegotiationOpen(false)
      setNegotiationAmount('')
      setNegotiationNotes('')
      showSuccess('Settlement tracker updated.')
    } catch (err: unknown) {
      setDecisionError(getApiErrorMessage(err))
    } finally {
      setActionBusy(null)
    }
  }

  async function handleSolTask() {
    if (!id) return
    setActionBusy('sol')
    setDecisionError(null)
    try {
      await createSolTask(id)
      await refreshDashboard({ force: true, silent: true })
      showSuccess('SOL alert task created.')
    } catch (err: unknown) {
      setDecisionError(getApiErrorMessage(err))
    } finally {
      setActionBusy(null)
    }
  }

  /**
   * Tick a task off from the case overview, so the common case — glancing at
   * what is due and clearing one — does not require opening the tasks screen.
   * The row is dropped immediately since this list only shows what is still
   * open; a failed write puts it back.
   */
  async function handleCompleteTask(task: TaskSummaryItem) {
    if (!id) return
    setActionBusy(`task:${task.id}`)
    setDecisionError(null)
    setCaseTasks((current) => current.filter((row) => row.id !== task.id))
    try {
      const updated = await updateCaseTask(id, task.id, { status: 'done' })
      await refreshDashboard({ force: true, silent: true })
      showSuccess(describeStageUnlock(updated.stageUnlock) ?? 'Task completed.')
    } catch (err: unknown) {
      setCaseTasks((current) => (current.some((row) => row.id === task.id) ? current : [...current, task]))
      setDecisionError(getApiErrorMessage(err))
    } finally {
      setActionBusy(null)
    }
  }

  async function handleAddSolToCalendar() {
    if (!solDeadlineDate) return
    const label = plaintiff || formatClaimType(assessment.claimType) || 'case'
    const ok = await addEventToCalendar({
      title: `SOL deadline — ${label}`,
      start: solDeadlineDate,
      allDay: true,
      details: `Statute of limitations deadline for ${label}. File before this date. (ClearCaseIQ)`,
    })
    if (!ok) setDecisionError('Could not open the calendar. Please try again.')
  }

  async function handleReviewEvidence(file: LeadEvidenceFile, status: 'reviewed' | 'needs_follow_up') {
    if (!id) return
    setActionBusy(`review:${file.id}`)
    setDecisionError(null)
    try {
      const updated = await reviewLeadEvidenceFile(id, file.id, {
        status,
        content: status === 'reviewed' ? 'Reviewed from mobile.' : 'Needs attorney follow-up from mobile review.',
      })
      setEvidenceFiles((current) => current.map((item) => item.id === file.id ? { ...item, ...updated } : item))
      showSuccess(status === 'reviewed' ? 'Document marked reviewed.' : 'Document flagged for follow-up.')
    } catch (err: unknown) {
      setDecisionError(getApiErrorMessage(err))
    } finally {
      setActionBusy(null)
    }
  }

  /**
   * Resolve a refused accept the way the web does. The server checks, in order,
   * the participation agreement, the conflict flag, and the case fee, and names
   * each refusal with a code. 'retry' means the obstacle is cleared and the
   * accept can go again straight away; 'handled' means the attorney has to act
   * first (sign, acknowledge, or pay).
   */
  async function resolveAcceptRefusal(err: unknown, opts: AcceptOptions): Promise<'retry' | 'handled' | 'unhandled'> {
    if (!id) return 'unhandled'
    const code = getApiErrorCode(err)
    if (code === 'CONFLICT_ACK_REQUIRED') {
      setAcceptOpen(false)
      Alert.alert(
        'Possible conflict flagged',
        'The preliminary conflict check flagged this case. Review it before accepting — accepting confirms you have reviewed the flag.',
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Acknowledge and accept', onPress: () => void handleAccept({ ...opts, conflictAcknowledged: true }) },
        ]
      )
      return 'handled'
    }
    if (code === 'AGREEMENT_REQUIRED') {
      // Staff accepting for another attorney can't sign on their behalf; the
      // server's message names who has to.
      const status = await fetchAttorneyAgreementStatus().catch(() => null)
      if (!status || status.accepted) return 'unhandled'
      const doc = await fetchAttorneyAgreement().catch(() => null)
      if (!doc) return 'unhandled'
      setAcceptOpen(false)
      setAgreementDoc(doc)
      return 'handled'
    }
    if (code === 'ROUTING_FEE_REQUIRED') {
      if (opts.resumed && feeCheckoutUrl) {
        setDecisionError('The case fee payment hasn’t gone through yet. Finish paying, then tap “I’ve paid”.')
        return 'handled'
      }
      const session = await createRoutingFeePaymentSession({
        leadId: id,
        successUrl: webLink(
          `/payment/success?type=routing_fee&source=app&leadId=${encodeURIComponent(id)}&session_id={CHECKOUT_SESSION_ID}`
        ),
        cancelUrl: webLink(`/payment/cancel?type=routing_fee&leadId=${encodeURIComponent(id)}`),
      })
      // No checkout means a subscription credit covered it or the fee is waived.
      if (!session.checkoutUrl) return opts.feeSettled ? 'unhandled' : 'retry'
      setAcceptOpen(false)
      awaitingFeeRef.current = true
      setFeeCheckoutUrl(session.checkoutUrl)
      await Linking.openURL(session.checkoutUrl).catch(() => {})
      return 'handled'
    }
    return 'unhandled'
  }

  async function handleAccept(requested?: AcceptOptions) {
    if (!id || acceptInFlightRef.current) return
    let opts = { ...acceptOptsRef.current, ...requested }
    acceptOptsRef.current = opts
    acceptInFlightRef.current = true
    setDeciding(true)
    setDecisionError(null)
    setDecisionNotice(null)
    try {
      let queued = false
      for (let attempt = 0; ; attempt += 1) {
        try {
          ;({ queued } = await runOrQueue({
            type: 'lead_decision',
            payload: { leadId: id, decision: 'accept', conflictAcknowledged: opts.conflictAcknowledged },
          }))
          break
        } catch (err: unknown) {
          const outcome = attempt < 2 ? await resolveAcceptRefusal(err, opts) : 'unhandled'
          if (outcome === 'retry') {
            opts = { ...opts, feeSettled: true }
            continue
          }
          if (outcome === 'unhandled') setDecisionError(getApiErrorMessage(err))
          return
        }
      }
      awaitingFeeRef.current = false
      acceptOptsRef.current = {}
      setFeeCheckoutUrl(null)
      if (!queued) await refreshDashboard({ force: true, silent: true })
      setLead((current: any) => (current ? { ...current, status: 'ACCEPTED', lifecycleState: 'attorney_matched' } : current))
      setAcceptOpen(false)
      try {
        await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      } catch { /* no-op */ }
      setDecisionNotice({
        tone: 'success',
        canMessage: !queued,
        text: queued
          ? 'You are offline. This acceptance is saved and will sync automatically when you reconnect.'
          : 'Case accepted. Send a quick intro to start strong, or the plaintiff will be notified shortly.',
      })
    } catch (err: unknown) {
      setDecisionError(getApiErrorMessage(err))
    } finally {
      acceptInFlightRef.current = false
      setDeciding(false)
    }
  }

  handleAcceptRef.current = handleAccept

  async function signAgreementAndAccept() {
    if (!agreementDoc) return
    setAgreementBusy(true)
    try {
      await acceptAttorneyAgreement(agreementDoc.version)
      setAgreementDoc(null)
      void handleAccept()
    } catch (err: unknown) {
      setDecisionError(getApiErrorMessage(err))
      setAgreementDoc(null)
    } finally {
      setAgreementBusy(false)
    }
  }

  async function submitDecline() {
    if (!id || !declineReason) return
    if (declineReason === 'other' && !declineOther.trim()) {
      setDeclineValidation('Please briefly describe why you are declining.')
      return
    }
    setDeciding(true)
    setDecisionError(null)
    setDecisionNotice(null)
    setDeclineValidation(null)
    try {
      const { queued } = await runOrQueue({
        type: 'lead_decision',
        payload: { leadId: id, decision: 'reject', notes: declineOther || undefined, declineReason },
      })
      if (!queued) await refreshDashboard({ force: true, silent: true })
      setLead((current: any) => (current ? { ...current, status: 'DECLINED', lifecycleState: 'routing_active' } : current))
      try {
        await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning)
      } catch { /* no-op */ }
      setDeclineOpen(false)
      setDeclineReason('')
      setDeclineOther('')
      setDecisionNotice({
        tone: 'success',
        text: queued
          ? 'You are offline. This decline is saved and will sync automatically when you reconnect.'
          : 'Case declined. Thanks for leaving feedback to improve future routing.',
      })
    } catch (err: unknown) {
      setDecisionError(getApiErrorMessage(err))
    } finally {
      setDeciding(false)
    }
  }

  const openTask = (taskId: string) =>
    id && router.push({ pathname: '/(app)/task/[taskId]', params: { taskId, leadId: id, caseLabel: caseTasksLabel } })
  const openRoute = (pathname: '/(app)/request-docs' | '/(app)/files' | '/(app)/contacts' | '/(app)/notes' | '/(app)/schedule-consult' | '/(app)/billing') =>
    id && router.push({ pathname, params: { leadId: id } })
  const openTaskCount = caseTasks.filter((t) => String(t.status || '').toLowerCase() !== 'done').length

  const tabActions: Record<CaseTab, Array<{ icon: keyof typeof Ionicons.glyphMap; label: string; onPress: () => void }>> = {
    overview: [
      { icon: 'chatbubbles-outline', label: 'Message', onPress: () => { void openInAppChat() } },
      { icon: 'calendar-outline', label: 'Schedule', onPress: () => openRoute('/(app)/schedule-consult') },
      { icon: 'people-outline', label: 'Contacts', onPress: () => openRoute('/(app)/contacts') },
      { icon: 'create-outline', label: 'Notes', onPress: () => openRoute('/(app)/notes') },
    ],
    // Queue / Workflow / Ask Copilot / Rose live as subtabs on the Tasks body.
    tasks: [],
    documents: [
      { icon: 'document-attach-outline', label: 'Doc requests', onPress: () => openRoute('/(app)/request-docs') },
      { icon: 'folder-outline', label: 'Files', onPress: () => openRoute('/(app)/files') },
    ],
    claim: [],
    resolution: [],
    billing: [],
  }

  const renderTaskRows = (limit: number) =>
    caseTasksNext30.length > 0 ? (
      caseTasksNext30.slice(0, limit).map((task) => {
        const overdue = task.ts < todayStartMs
        const completing = actionBusy === `task:${task.id}`
        return (
          <View key={task.id} style={styles.taskRow}>
            <TouchableOpacity
              style={styles.taskCheckbox}
              onPress={() => { void handleCompleteTask(task) }}
              disabled={completing}
              activeOpacity={0.7}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: false, disabled: completing }}
              accessibilityLabel={`Mark "${task.title}" complete`}
            >
              {completing ? (
                <ActivityIndicator size="small" color={colors.primary} />
              ) : (
                <Ionicons
                  name={overdue ? 'alert-circle' : 'ellipse-outline'}
                  size={20}
                  color={overdue ? colors.danger : colors.primary}
                />
              )}
            </TouchableOpacity>
            <TouchableOpacity style={styles.taskRowBody} onPress={() => openTask(task.id)} activeOpacity={0.85}>
              <Text style={styles.taskRowTitle} numberOfLines={1}>{task.title}</Text>
              <Text style={[styles.taskRowMeta, overdue && styles.taskRowMetaOverdue]}>
                {[
                  // Rose raises these; a person still actions them.
                  isAiTask(task.taskType) ? 'Rose' : null,
                  `${overdue ? 'Overdue · ' : 'Due '}${fmtFull(task.dueDate)}`,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
            </TouchableOpacity>
            <Ionicons name="chevron-forward" size={16} color={colors.muted} />
          </View>
        )
      })
    ) : (
      <Text style={styles.emptyOverviewText}>No tasks due in the next 30 days.</Text>
    )

  if (loading) {
    return <ScreenState title="Loading case" message="Fetching the latest case details." loading />
  }

  if (!lead) {
    return (
      <ScreenState
        icon="alert-circle-outline"
        title="Unable to open this case"
        message={loadError || 'Case not found or access denied.'}
        actionLabel="Try again"
        onAction={() => {
          setLoading(true)
          loadLead()
        }}
      />
    )
  }

  return (
    <>
      <ScrollView
        style={styles.container}
        contentContainerStyle={[styles.scrollPad, { paddingBottom: 120 + insets.bottom }]}
        stickyHeaderIndices={canWorkCase ? [1] : undefined}
      >
        <View style={styles.hero}>
          {plaintiff ? <Text style={styles.heroPlaintiff}>{plaintiff}</Text> : null}
          <Text style={styles.heroType}>{formatClaimType(assessment.claimType)}</Text>
          <Text style={styles.heroStatus}>{formatStatus(lead.status)}</Text>
          {lifecycleLabel ? <Text style={styles.heroLifecycle}>{lifecycleLabel}</Text> : null}
        </View>

        {/* Always the second child so stickyHeaderIndices can pin the tab bar. */}
        <View style={canWorkCase ? styles.tabBarWrap : undefined}>
          {canWorkCase ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tabBar}>
              {CASE_TABS.map((t) => {
                const on = tab === t.id
                const badge = t.id === 'tasks' && openTaskCount > 0 ? (openTaskCount > 99 ? '99+' : String(openTaskCount)) : null
                return (
                  <TouchableOpacity
                    key={t.id}
                    style={[styles.tabItem, on && styles.tabItemOn]}
                    onPress={() => setTab(t.id)}
                    activeOpacity={0.85}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: on }}
                    accessibilityLabel={badge ? `Tasks, ${openTaskCount} open` : t.label}
                  >
                    <Text style={[styles.tabItemText, on && styles.tabItemTextOn]}>{t.label}</Text>
                    {badge ? (
                      <View style={[styles.tabBadge, on && styles.tabBadgeOn]}>
                        <Text style={[styles.tabBadgeText, on && styles.tabBadgeTextOn]}>{badge}</Text>
                      </View>
                    ) : null}
                  </TouchableOpacity>
                )
              })}
            </ScrollView>
          ) : null}
        </View>

        {canWorkCase && tab === 'overview' && suggestedNext?.title ? (
          <TouchableOpacity
            style={styles.nextStepCard}
            onPress={() =>
              id &&
              (suggestedNext.actionType === 'request_documents'
                ? router.push({ pathname: '/(app)/request-docs', params: { leadId: id } })
                : navigateAttorneyQueueItem({
                    actionType: (suggestedNext.actionType || 'open_lead') as QueueActionType,
                    leadId: id,
                  }))
            }
            activeOpacity={0.88}
          >
            <View style={styles.nextStepHeader}>
              <Ionicons name="navigate-circle-outline" size={22} color={colors.brandAccent} />
              <Text style={styles.nextStepLabel}>Suggested next step</Text>
            </View>
            <Text style={styles.nextStepTitle}>{suggestedNext.title}</Text>
            {suggestedNext.detail ? <Text style={styles.nextStepDetail}>{suggestedNext.detail}</Text> : null}
            <Text style={styles.nextStepCta}>Go →</Text>
          </TouchableOpacity>
        ) : null}

        {canWorkCase ? (
          tabActions[tab].length > 0 ? (
            <View style={styles.quickLinks}>
              {tabActions[tab].map((a) => (
                <TouchableOpacity key={a.label} style={styles.quickLink} onPress={a.onPress} activeOpacity={0.85}>
                  <Ionicons name={a.icon} size={18} color={colors.primary} />
                  <Text style={styles.quickLinkText}>{a.label}</Text>
                </TouchableOpacity>
              ))}
            </View>
          ) : null
        ) : canDecide ? (
          <View style={styles.lockedToolsCard}>
            <Ionicons name="lock-closed-outline" size={18} color={colors.textSecondary} />
            <Text style={styles.lockedToolsText}>
              Accept this case to unlock messaging, scheduling, tasks, and document requests.
            </Text>
          </View>
        ) : null}

        {decisionNotice ? (
          <View
            style={[
              styles.noticeBanner,
              decisionNotice.tone === 'success' ? styles.noticeSuccess : styles.noticeError,
            ]}
          >
            <View style={styles.noticeCopy}>
              <Ionicons
                name={decisionNotice.tone === 'success' ? 'checkmark-circle-outline' : 'warning-outline'}
                size={18}
                color={decisionNotice.tone === 'success' ? colors.success : colors.danger}
              />
              <Text style={styles.noticeText}>{decisionNotice.text}</Text>
            </View>
            <View style={styles.noticeActions}>
              <TouchableOpacity onPress={() => setDecisionNotice(null)} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
                <Text style={styles.noticeAction}>Dismiss</Text>
              </TouchableOpacity>
              {decisionNotice.canMessage ? (
                <TouchableOpacity
                  onPress={() => { setDecisionNotice(null); void openInAppChat({ prefill: DEFAULT_INTRO_TEMPLATE }) }}
                  hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                >
                  <Text style={[styles.noticeAction, styles.noticeActionStrong]}>Message plaintiff</Text>
                </TouchableOpacity>
              ) : decisionNotice.tone === 'success' ? (
                <TouchableOpacity onPress={() => router.back()} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
                  <Text style={styles.noticeAction}>Back</Text>
                </TouchableOpacity>
              ) : null}
            </View>
          </View>
        ) : null}
        {decisionError ? <InlineErrorBanner message={decisionError} onAction={() => setDecisionError(null)} actionLabel="Dismiss" /> : null}

        {canDecide && slaHours ? (
          <View style={styles.slaWrap}>
            <SlaCountdown receivedAt={lead?.createdAt || lead?.receivedAt || assessment?.createdAt} slaHours={slaHours} />
          </View>
        ) : null}

        {showTab('overview') ? (
        <View style={styles.card}>
          <Row icon="location-outline" label="Venue" value={[assessment.venueCounty, assessment.venueState].filter(Boolean).join(', ') || '—'} />
          {plaintiff ? <Row icon="person-outline" label="Plaintiff" value={plaintiff} /> : null}
          {canWorkCase && (plaintiffPhone || plaintiffEmail) ? (
            <View style={styles.contactActionRow}>
              {plaintiffPhone ? (
                <>
                  <TouchableOpacity style={styles.contactActionBtn} onPress={() => { void openAndLogContact('call', plaintiffPhone) }}>
                    <Ionicons name="call-outline" size={16} color={colors.primary} />
                    <Text style={styles.contactActionText}>Call</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.contactActionBtn} onPress={() => { void openAndLogContact('sms', plaintiffPhone) }}>
                    <Ionicons name="chatbubble-ellipses-outline" size={16} color={colors.primary} />
                    <Text style={styles.contactActionText}>Text</Text>
                  </TouchableOpacity>
                </>
              ) : null}
              {plaintiffEmail ? (
                <TouchableOpacity style={styles.contactActionBtn} onPress={() => { void openAndLogContact('email', plaintiffEmail) }}>
                  <Ionicons name="mail-outline" size={16} color={colors.primary} />
                  <Text style={styles.contactActionText}>Email</Text>
                </TouchableOpacity>
              ) : null}
            </View>
          ) : null}
          {lifecycleLabel ? <Row icon="git-branch-outline" label="Routing stage" value={lifecycleLabel} /> : null}
          {assessment.evidenceCount != null ? (
            <Row icon="document-text-outline" label="Evidence files" value={String(assessment.evidenceCount)} />
          ) : null}
          {lead.viabilityScore != null && (
            <Row
              icon="analytics-outline"
              label="Viability score"
              value={
                lead.viabilityScore <= 1
                  ? `${Math.round(lead.viabilityScore * 100)}%`
                  : `${Math.round(lead.viabilityScore)}%`
              }
            />
          )}
        </View>
        ) : null}

        {showTab('overview') ? (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Case overview</Text>

          <View style={styles.overviewHeaderRow}>
            <Text style={styles.overviewLabel}>Case timeline</Text>
            <Text style={styles.overviewMuted}>{daysOpen != null ? `${daysOpen} days open` : '—'}</Text>
          </View>
          <View style={styles.timelineMetaRow}>
            <Text style={styles.timelineMeta}>Opened {fmtFull(openedAtRaw)}</Text>
            <Text style={styles.timelineMeta}>Today</Text>
          </View>
          <View style={styles.timelineBarTrack}>
            <View style={styles.timelineBarFill}>
              <Text style={styles.timelineBarText} numberOfLines={1}>
                {stageLabelText}{daysOpen != null ? ` · ${daysOpen} days` : ''}
              </Text>
            </View>
          </View>

          <View style={styles.overviewBlock}>
            <Text style={styles.overviewLabel}>Status</Text>
            <View style={styles.stageChip}>
              <Text style={styles.stageChipText}>{stageLabelText}</Text>
            </View>
            {retainedAtRaw ? <Text style={styles.timelineMeta}>Retained {fmtFull(retainedAtRaw)}</Text> : null}
          </View>

          {canWorkCase ? (
          <View style={styles.overviewBlock}>
            <View style={styles.sectionHeader}>
              <Text style={styles.overviewLabel}>Tasks (next 30 days)</Text>
              <TouchableOpacity
                onPress={() => setTab('tasks')}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                activeOpacity={0.7}
              >
                <Text style={styles.viewAllLink}>View all</Text>
              </TouchableOpacity>
            </View>
            {renderTaskRows(4)}
          </View>
          ) : null}

          <View style={styles.overviewBlock}>
            <Text style={styles.overviewLabel}>Case information</Text>
            <InfoLine label="Name" value={plaintiff || '—'} />
            <InfoLine label="Case type" value={formatClaimType(assessment.claimType) || '—'} />
            <InfoLine label="Venue" value={venueText} />
            <InfoLine label="Stage" value={stageLabelText} />
            <InfoLine label="Date opened" value={fmtFull(openedAtRaw)} />
            {retainedAtRaw ? <InfoLine label="Date retained" value={fmtFull(retainedAtRaw)} /> : null}
            {daysOpen != null ? <InfoLine label="Days open" value={String(daysOpen)} /> : null}
            <InfoLine
              label="Case number"
              value={String(
                (assessment as any)?.referenceCode ||
                  (assessment as any)?.reference_code ||
                  '—'
              )}
              mono
            />
          </View>
        </View>
        ) : null}

        {canWorkCase && tab === 'overview' && id ? (
          <>
            <CaseControlsCard
              leadId={id}
              caseName={assessment?.caseName || null}
              closed={String(assessment?.caseStage || lead?.caseStage || '').toUpperCase() === 'CLOSED' || Boolean(assessment?.closedAt)}
              onChanged={() => { void loadLead() }}
            />
            <ClientInfoCard leadId={id} />
            <CaseActivityCard
              leadId={id}
              submittedAt={openedAtRaw}
              retainedAt={retainedAtRaw}
              evidenceFiles={evidenceFiles}
              negotiations={negotiations}
            />
          </>
        ) : null}

        {canWorkCase && tab === 'tasks' && id ? (
          <View style={styles.card}>
            <CaseTasksPanel
              leadId={id}
              caseLabel={caseTasksLabel}
              sub={tasksSub}
              onSubChange={setTasksSub}
              onTasksChanged={(rows) =>
                setCaseTasks(
                  rows.map((t) => ({
                    id: t.id,
                    leadId: id,
                    assessmentId: t.assessmentId,
                    title: t.title,
                    dueDate: t.dueDate,
                    status: t.status,
                    priority: t.priority,
                    taskType: t.taskType,
                    claimType: null,
                    subtasks: t.subtasks,
                  })),
                )
              }
            />
          </View>
        ) : null}

        {showTab('claim') ? (
        <View style={styles.card}>
          <View style={styles.sectionHeader}>
            <Text style={styles.cardTitle}>Case Snapshot</Text>
            <Text style={styles.sectionCount}>{acceptanceLabel}</Text>
          </View>
          <Text style={styles.qualitySummary}>
            Mobile attorney review now weighs case strength, liability, severity, economics, likely case cost, documents, and insurance recovery.
          </Text>
          <View style={styles.snapshotGrid}>
            <SnapshotMetric label="Case Strength" value={`${viabilityPercent}/100`} helper={caseStrengthLabel} />
            <SnapshotMetric label="Liability" value={`${liabilityPercent}%`} helper={liabilityLabel} />
            <SnapshotMetric label="Injury Severity" value={`${severityPercent}%`} helper={severityLabel} />
            <SnapshotMetric label="Settlement Value" value={formatRange(settlementLow, settlementHigh)} helper="Modeled range" />
            <SnapshotMetric label="Trial Value" value={formatRange(trialLow, trialHigh)} helper="Litigation exposure" />
            <SnapshotMetric label="Attorney Acceptance" value={`${attorneyAcceptancePercent}%`} helper={acceptanceLabel} accent />
          </View>
          <View style={styles.completenessCard}>
            <View style={styles.sectionHeader}>
              <Text style={styles.snapshotLabel}>Case Completeness</Text>
              <Text style={styles.completenessValue}>{caseCompletenessPercent}%</Text>
            </View>
            <View style={styles.progressTrack}>
              <View style={[styles.progressFill, { width: `${caseCompletenessPercent}%` }]} />
            </View>
          </View>
          <View style={styles.signalBlock}>
            <Text style={styles.signalTitle}>Severity factors</Text>
            <FactorRow label="MRI findings" present={hasMriSignal} />
            <FactorRow label="Treatment duration" present={hasTreatmentDurationSignal} />
            <FactorRow label="Injections" present={hasInjectionSignal} />
            <FactorRow label="Surgery" present={hasSurgerySignal} />
          </View>
          {leadQuality?.recommendation?.rationale ? (
            <Text style={[styles.qualitySummary, styles.snapshotRationale]}>{leadQuality.recommendation.rationale}</Text>
          ) : null}
          {Array.isArray(leadQuality?.strengths) && leadQuality.strengths.length > 0 ? (
            <View style={styles.signalBlock}>
              <Text style={styles.signalTitle}>Why attorneys may like it</Text>
              {leadQuality.strengths.slice(0, 3).map((item) => (
                <Text key={item} style={styles.signalText}>✓ {item}</Text>
              ))}
            </View>
          ) : null}
          {Array.isArray(leadQuality?.risks) && leadQuality.risks.length > 0 ? (
            <View style={styles.signalBlock}>
              <Text style={styles.signalTitle}>Watch items</Text>
              {leadQuality.risks.slice(0, 3).map((item) => (
                <Text key={item} style={styles.signalText}>• {item}</Text>
              ))}
            </View>
          ) : null}
        </View>
        ) : null}

        {showTab('overview') ? (
        <View style={styles.card}>
          <View style={styles.sectionHeader}>
            <Text style={styles.cardTitle}>Conflict check</Text>
            <Text style={[styles.badgeText, latestConflict?.riskLevel === 'high' && styles.badgeDanger]}>
              {latestConflict ? `${latestConflict.riskLevel || 'review'} risk` : 'Not run'}
            </Text>
          </View>
          <Text style={styles.qualitySummary}>
            {latestConflict
              ? `Latest result: ${latestConflict.conflictType || 'conflict'}${latestConflict.isResolved ? ' · resolved' : ''}.`
              : 'Run a quick conflict screen before moving deeper into representation.'}
          </Text>
          <TouchableOpacity style={styles.inlineAction} onPress={handleConflictCheck} disabled={actionBusy === 'conflict'} activeOpacity={0.85}>
            {actionBusy === 'conflict' ? <ActivityIndicator color={colors.primary} /> : <Text style={styles.inlineActionText}>Run conflict check</Text>}
          </TouchableOpacity>
        </View>
        ) : null}

        {canWorkCase && tab === 'overview' ? (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Case status updates</Text>
          <Text style={styles.qualitySummary}>Update your internal pipeline or send a plaintiff-facing stage update.</Text>
          <View style={styles.chipRow}>
            {PIPELINE_STATUSES.map((item) => (
              <TouchableOpacity
                key={item.value}
                style={[styles.statusChip, lead.status?.toLowerCase() === item.value && styles.statusChipOn]}
                onPress={() => { void handlePipelineStatus(item.value) }}
                disabled={Boolean(actionBusy)}
                activeOpacity={0.85}
              >
                <Text style={[styles.statusChipText, lead.status?.toLowerCase() === item.value && styles.statusChipTextOn]}>{item.label}</Text>
              </TouchableOpacity>
            ))}
          </View>
          <TouchableOpacity style={styles.inlineAction} onPress={() => setPlaintiffStatusOpen(true)} activeOpacity={0.85}>
            <Text style={styles.inlineActionText}>Update plaintiff status</Text>
          </TouchableOpacity>
        </View>
        ) : null}

        {/* Working the document pass is post-acceptance casework. Before that
            this is a review-only offer, and the Evidence files card below still
            shows what was uploaded so the accept/decline call is informed (CP-416). */}
        {canWorkCase && tab === 'documents' ? (
        <View style={styles.card}>
          <View style={styles.sectionHeader}>
            <Text style={styles.cardTitle}>Document review checklist</Text>
            <Text style={styles.sectionCount}>{checklistItems.length ? `${checklistUploaded}/${checklistItems.length}` : `${evidenceFiles.filter((file) => file.isVerified).length}/${evidenceFiles.length}`}</Text>
          </View>
          {checklistItems.length > 0 ? (
            checklistItems.slice(0, 5).map((item) => (
              <View key={`${item.name || item.label}`} style={styles.checkRow}>
                <Ionicons name={item.uploaded ? 'checkmark-circle-outline' : 'ellipse-outline'} size={18} color={item.uploaded ? colors.success : colors.muted} />
                <Text style={styles.checkText}>{item.name || item.label || 'Document'}</Text>
                {item.critical ? <Text style={styles.criticalText}>Critical</Text> : null}
              </View>
            ))
          ) : (
            <Text style={styles.emptyEvidenceText}>Open files below and mark reviewed as you finish the document pass.</Text>
          )}
          <TouchableOpacity style={styles.inlineAction} onPress={() => id && router.push({ pathname: '/(app)/request-docs', params: { leadId: id } })} activeOpacity={0.85}>
            <Text style={styles.inlineActionText}>Request missing documents</Text>
          </TouchableOpacity>
        </View>
        ) : null}

        {canWorkCase && tab === 'resolution' ? (
        <View style={styles.card}>
          <View style={styles.sectionHeader}>
            <Text style={styles.cardTitle}>Settlement tracker</Text>
            <Text style={styles.sectionCount}>{negotiations.length}</Text>
          </View>
          <Row icon="trending-up-outline" label="Latest demand" value={formatMoney(negotiationSummary.latestDemand ?? negotiationSummary.latest?.demand)} />
          <Row icon="cash-outline" label="Latest offer" value={formatMoney(negotiationSummary.latestOffer ?? negotiationSummary.latest?.offer)} />
          {latestNegotiation ? <Text style={styles.signalText}>Last logged: {formatNegotiationType(latestNegotiation.eventType)} {latestNegotiation.amount ? `· ${formatMoney(latestNegotiation.amount)}` : ''}</Text> : null}
          {negotiationSummary.recommendedMove || negotiationSummary.nextMove ? (
            <Text style={styles.qualitySummary}>{negotiationSummary.recommendedMove || negotiationSummary.nextMove}</Text>
          ) : null}
          <View style={styles.overviewBlock}>
            <Text style={styles.overviewLabel}>Demand, offer and settlement history</Text>
            {negotiations.length > 0 ? (
              negotiations.slice(0, 10).map((event) => (
                <InfoLine
                  key={event.id}
                  label={`${formatNegotiationType(event.eventType)} · ${fmtFull(event.eventDate || event.createdAt)}`}
                  value={event.amount ? formatMoney(event.amount) : event.notes || '—'}
                />
              ))
            ) : (
              <Text style={styles.emptyOverviewText}>No demands or offers logged yet.</Text>
            )}
          </View>
          <TouchableOpacity style={[styles.inlineAction, styles.inlineActionSpaced]} onPress={() => setNegotiationOpen(true)} activeOpacity={0.85}>
            <Text style={styles.inlineActionText}>Log offer / demand</Text>
          </TouchableOpacity>
        </View>
        ) : null}

        {showTab('overview') ? (
        <View style={[styles.card, isSolUrgent && styles.warningCard]}>
          <View style={styles.sectionHeader}>
            <Text style={styles.cardTitle}>Statute of limitations alert</Text>
            <Text style={[styles.badgeText, isSolUrgent && styles.badgeDanger]}>{Number.isFinite(solDays) ? `${solDays} days` : 'Check'}</Text>
          </View>
          {/* "SOL" on its own meant nothing to people new to the product, so
              spell out what the deadline is and show the actual date (CP-417). */}
          <Text style={styles.qualitySummary}>
            The statute of limitations is the legal deadline to file this claim in court. Miss it and the
            claim is barred, no matter how strong it is.
          </Text>
          {solDeadlineDate ? (
            <Text style={styles.signalText}>
              Deadline: {solDeadlineDate.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' })}
              {Number.isFinite(solDays) ? ` · ${solDays} days left` : ''}
            </Text>
          ) : (
            <Text style={styles.signalText}>Deadline not confirmed yet. Verify the incident date.</Text>
          )}
          <LegalVerificationNotice verification={leadQuality?.sol?.verification} audience="attorney" />
          <Text style={styles.qualitySummary}>
            {isSolUrgent
              ? 'This deadline is close. Track it as a task now so it does not slip.'
              : canWorkCase
                ? 'Create a deadline task so it stays visible in your workflow.'
                : 'Factor this deadline into your accept or decline decision.'}
          </Text>
          <View style={styles.inlineActionRow}>
            {canWorkCase ? (
              <TouchableOpacity style={styles.inlineAction} onPress={handleSolTask} disabled={actionBusy === 'sol'} activeOpacity={0.85}>
                {actionBusy === 'sol' ? <ActivityIndicator color={colors.primary} /> : <Text style={styles.inlineActionText}>Create SOL task</Text>}
              </TouchableOpacity>
            ) : null}
            {solDeadlineDate ? (
              <TouchableOpacity style={styles.inlineActionGhost} onPress={() => { void handleAddSolToCalendar() }} activeOpacity={0.85} accessibilityRole="button" accessibilityLabel="Add the statute of limitations deadline to your calendar">
                <Ionicons name="calendar-outline" size={15} color={colors.primary} />
                <Text style={styles.inlineActionText}>Add to calendar</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        </View>
        ) : null}

        {showTab('documents') ? (
        <View style={styles.card}>
          <View style={styles.sectionHeader}>
            <Text style={styles.cardTitle}>Evidence files</Text>
            <Text style={styles.sectionCount}>{evidenceFiles.length}</Text>
          </View>
          {evidenceError ? (
            <InlineErrorBanner message={evidenceError} onAction={() => { setLoading(true); loadLead() }} />
          ) : evidenceFiles.length === 0 ? (
            <Text style={styles.emptyEvidenceText}>No evidence files are attached to this case yet.</Text>
          ) : (
            evidenceFiles.map((file) => (
              <View key={file.id} style={styles.fileReviewBlock}>
                <TouchableOpacity
                  style={styles.fileRow}
                  onPress={() => {
                    void openEvidenceFile(file)
                  }}
                  activeOpacity={0.85}
                >
                  <View style={styles.fileIconWrap}>
                    <Ionicons name={file.isVerified ? 'checkmark-done-outline' : 'document-attach-outline'} size={20} color={file.isVerified ? colors.success : colors.primary} />
                  </View>
                  <View style={styles.fileBody}>
                    <Text style={styles.fileName}>{file.originalName || file.filename}</Text>
                    <Text style={styles.fileMeta}>{formatEvidenceMeta(file)}{file.isVerified ? ' · Reviewed' : ''}</Text>
                  </View>
                  <Ionicons name="open-outline" size={18} color={colors.primary} />
                </TouchableOpacity>
                {canWorkCase ? (
                  <View style={styles.fileReviewActions}>
                    <TouchableOpacity style={styles.reviewButton} onPress={() => { void handleReviewEvidence(file, 'reviewed') }} disabled={actionBusy === `review:${file.id}`}>
                      <Text style={styles.reviewButtonText}>Mark reviewed</Text>
                    </TouchableOpacity>
                    <TouchableOpacity style={[styles.reviewButton, styles.reviewButtonWarn]} onPress={() => { void handleReviewEvidence(file, 'needs_follow_up') }} disabled={actionBusy === `review:${file.id}`}>
                      <Text style={styles.reviewButtonText}>Needs follow-up</Text>
                    </TouchableOpacity>
                  </View>
                ) : null}
              </View>
            ))
          )}
        </View>
        ) : null}

        {showTab('claim') ? (
        <>
        <View style={styles.card}>
          <Text style={styles.cardTitle}>What the claimant reported</Text>
          <InfoLine label="Incident type" value={formatClaimType(assessment.claimType) || 'Not provided'} />
          <InfoLine
            label="When"
            value={[facts?.incident?.date, facts?.incident?.time].filter(Boolean).join(' · ') || 'Not provided'}
          />
          <InfoLine label="Where" value={facts?.incident?.location || (venueText !== '—' ? venueText : 'Not provided')} />
          <InfoLine
            label="Parties involved"
            value={
              Array.isArray(facts?.incident?.parties) && facts.incident.parties.filter(Boolean).length
                ? String(facts.incident.parties.filter(Boolean).length)
                : 'Not provided'
            }
          />
          <InfoLine
            label="Alleged fault"
            value={
              facts?.liability?.fault
                ? String(facts.liability.fault).replace(/_/g, ' ').replace(/\b\w/g, (c: string) => c.toUpperCase())
                : 'Not provided'
            }
          />
          <Text style={styles.reportedLabel}>How it happened</Text>
          {narrative ? (
            <Text style={styles.narrative}>{narrative}</Text>
          ) : (
            <Text style={styles.reportedMissing}>The claimant didn&apos;t describe how the incident happened.</Text>
          )}
        </View>

        {id ? (
          <SceneDiagramCard
            key={id}
            leadId={id}
            sceneImageUrl={assessment.sceneImageUrl || null}
            sceneImageStatus={assessment.sceneImageStatus || null}
          />
        ) : null}
        <MedicalReviewCard
          facts={facts}
          medicalSharing={assessment.medicalSharing}
          hasMedicalFiles={evidenceFiles.some((f) =>
            ['medical', 'medical_records', 'bills', 'medical_bill'].includes(String(f.category || ''))
          )}
        />
        <InsuranceReviewCard facts={facts} />
        {canWorkCase && id ? (
          <>
            <CorrectionImpactCard leadId={id} />
            <LiabilityCard leadId={id} />
            <DamagesCard leadId={id} />
            <MedicalTimelineCard leadId={id} />
            <InsurancePoliciesCard leadId={id} />
          </>
        ) : null}
        </>
        ) : null}

        {canWorkCase && tab === 'resolution' && id ? (
          <>
            <DemandLettersCard leadId={id} />
            <DeliveryJobsCard leadId={id} />
            <SettlementCard leadId={id} />
          </>
        ) : null}

        {canWorkCase && tab === 'documents' && id ? <ESignCard leadId={id} userEmail={user?.email} /> : null}

        {canWorkCase && tab === 'billing' ? (
        <View style={styles.card}>
          <View style={styles.sectionHeader}>
            <Text style={styles.cardTitle}>Billing</Text>
            <TouchableOpacity onPress={() => openRoute('/(app)/billing')} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
              <Text style={styles.viewAllLink}>View all</Text>
            </TouchableOpacity>
          </View>
          {billingError ? <InlineErrorBanner message={billingError} onAction={() => { void loadBilling() }} /> : null}
          <Row icon="time-outline" label="Hours logged" value={billingTime ? String(Math.round(billingTime.totals.totalHours * 10) / 10) : '—'} />
          <Row icon="cash-outline" label="Billable" value={billingTime ? formatMoney(billingTime.totals.billableAmount) : '—'} />
          <Row icon="pricetag-outline" label="Case costs" value={billingCosts != null ? formatMoney(billingCosts) : '—'} />
          <View style={[styles.inlineActionRow, styles.inlineActionSpaced]}>
            {billingTime?.canLog !== false ? (
              <TouchableOpacity style={styles.inlineAction} onPress={() => setEntryKind('time')} activeOpacity={0.85}>
                <Text style={styles.inlineActionText}>Log time</Text>
              </TouchableOpacity>
            ) : null}
            <TouchableOpacity style={styles.inlineAction} onPress={() => setEntryKind('expense')} activeOpacity={0.85}>
              <Text style={styles.inlineActionText}>Add cost</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.inlineAction} onPress={() => setEntryKind('invoice')} activeOpacity={0.85}>
              <Text style={styles.inlineActionText}>Invoice</Text>
            </TouchableOpacity>
          </View>
        </View>
        ) : null}
        {canWorkCase && tab === 'billing' && id ? <ReferralsCard leadId={id} /> : null}

        {!canDecide && showTab('overview') && (lifecycleHelp || !canWorkCase) && (
          <View style={styles.infoBanner}>
            <Ionicons name="information-circle-outline" size={20} color={colors.primary} />
            <Text style={styles.infoBannerText}>
              {lifecycleHelp || `Decisions can be recorded while status is "Needs review". This case is already ${formatStatus(lead.status)}.`}
            </Text>
          </View>
        )}
      </ScrollView>

      {canDecide && feeCheckoutUrl && (
        <View style={[styles.feePanel, { paddingBottom: space.lg + insets.bottom }]}>
          <Text style={styles.feePanelTitle}>Finish paying the case fee</Text>
          <Text style={styles.feePanelText}>
            Complete the payment in your browser. When you come back, the case is accepted automatically.
          </Text>
          <View style={styles.modalButtons}>
            <TouchableOpacity style={styles.modalCancel} onPress={() => void openExternal(feeCheckoutUrl)} disabled={deciding}>
              <Text style={styles.modalCancelText}>Open payment</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.modalAccept, deciding && styles.modalSubmitDisabled]}
              onPress={() => void handleAccept({ resumed: true })}
              disabled={deciding}
            >
              {deciding ? <ActivityIndicator color="#fff" /> : <Text style={styles.modalSubmitText}>I’ve paid</Text>}
            </TouchableOpacity>
          </View>
          <TouchableOpacity
            onPress={() => {
              awaitingFeeRef.current = false
              acceptOptsRef.current = {}
              setFeeCheckoutUrl(null)
              setDecisionError(null)
            }}
            disabled={deciding}
          >
            <Text style={styles.feePanelCancel}>Cancel accepting</Text>
          </TouchableOpacity>
        </View>
      )}

      {canDecide && !feeCheckoutUrl && (
        <View style={[styles.footerActions, { paddingBottom: space.lg + insets.bottom }]}>
          <TouchableOpacity
            style={[styles.cta, styles.ctaSecondary]}
            onPress={() => {
              setDecisionError(null)
              setDecisionNotice(null)
              setDeclineReason('')
              setDeclineOther('')
              setDeclineValidation(null)
              setDeclineOpen(true)
            }}
            disabled={deciding}
          >
            <Text style={styles.ctaSecondaryText}>Decline</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.cta, styles.ctaPrimary]}
            onPress={() => {
              setDecisionError(null)
              setDecisionNotice(null)
              setAcceptOpen(true)
            }}
            disabled={deciding}
          >
            {deciding && !declineOpen ? (
              <ActivityIndicator color="#fff" />
            ) : (
              <Text style={styles.ctaPrimaryText}>Accept case</Text>
            )}
          </TouchableOpacity>
        </View>
      )}

      <Modal visible={acceptOpen} animationType="slide" transparent>
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={styles.modalOverlay}
        >
          <View style={styles.modalSheet}>
            <Text style={styles.modalTitle}>Accept case</Text>
            <Text style={styles.modalSub}>
              You will be assigned as the reviewing attorney and the plaintiff will be notified.
            </Text>
            <View style={styles.acceptCard}>
              <Ionicons name="checkmark-circle-outline" size={22} color={colors.success} />
              <Text style={styles.acceptCardText}>
                Accepting removes this case from the needs-review queue and moves it into your active pipeline.
              </Text>
            </View>
            <View style={styles.modalButtons}>
              <TouchableOpacity style={styles.modalCancel} onPress={() => setAcceptOpen(false)} disabled={deciding}>
                <Text style={styles.modalCancelText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.modalAccept, deciding && styles.modalSubmitDisabled]} onPress={() => void handleAccept()} disabled={deciding}>
                {deciding ? (
                  <ActivityIndicator color="#fff" />
                ) : (
                  <Text style={styles.modalSubmitText}>Accept case</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      <Modal visible={Boolean(agreementDoc)} animationType="slide" transparent>
        <View style={styles.modalOverlay}>
          <View style={styles.modalSheet}>
            <Text style={styles.modalTitle}>{agreementDoc?.title || 'Attorney Participation Agreement'}</Text>
            <Text style={styles.modalSub}>Accept the agreement once to start accepting cases.</Text>
            <ScrollView style={styles.reasonList}>
              {(agreementDoc?.sections || []).map((section) => (
                <View key={section.heading} style={styles.agreementSection}>
                  <Text style={styles.agreementHeading}>{section.heading}</Text>
                  <Text style={styles.agreementBody}>{section.body}</Text>
                </View>
              ))}
            </ScrollView>
            <View style={styles.modalButtons}>
              <TouchableOpacity style={styles.modalCancel} onPress={() => setAgreementDoc(null)} disabled={agreementBusy}>
                <Text style={styles.modalCancelText}>Not now</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.modalAccept, agreementBusy && styles.modalSubmitDisabled]}
                onPress={() => void signAgreementAndAccept()}
                disabled={agreementBusy}
              >
                {agreementBusy ? <ActivityIndicator color="#fff" /> : <Text style={styles.modalSubmitText}>I agree</Text>}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      <Modal visible={declineOpen} animationType="slide" transparent>
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={styles.modalOverlay}
        >
          <View style={styles.modalSheet}>
            <Text style={styles.modalTitle}>Decline case</Text>
            <Text style={styles.modalSub}>Optional but helps route better matches later.</Text>
            <ScrollView style={styles.reasonList} keyboardShouldPersistTaps="handled">
              {DECLINE_REASONS.map((r) => (
                <TouchableOpacity
                  key={r.value}
                  style={[styles.reasonRow, declineReason === r.value && styles.reasonRowOn]}
                  onPress={() => {
                    setDeclineReason(r.value)
                    setDeclineValidation(null)
                    if (r.value !== 'other') {
                      setDeclineOther('')
                    }
                  }}
                >
                  <Ionicons
                    name={declineReason === r.value ? 'radio-button-on' : 'radio-button-off'}
                    size={22}
                    color={declineReason === r.value ? colors.primary : colors.muted}
                  />
                  <Text style={[styles.reasonLabel, declineReason === r.value && styles.reasonLabelOn]}>{r.label}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
            {declineReason === 'other' && (
              <TextInput
                style={styles.otherInput}
                placeholder="Brief explanation"
                placeholderTextColor={colors.muted}
                value={declineOther}
                onChangeText={(value) => {
                  setDeclineOther(value)
                  if (value.trim()) {
                    setDeclineValidation(null)
                  }
                }}
                multiline
              />
            )}
            {declineValidation ? (
              <View style={styles.validationBanner}>
                <Ionicons name="warning-outline" size={18} color={colors.warning} />
                <Text style={styles.validationText}>{declineValidation}</Text>
              </View>
            ) : null}
            <View style={styles.modalButtons}>
              <TouchableOpacity
                style={styles.modalCancel}
                onPress={() => {
                  setDeclineOpen(false)
                  setDeclineValidation(null)
                }}
                disabled={deciding}
              >
                <Text style={styles.modalCancelText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.modalSubmit, !declineReason && styles.modalSubmitDisabled]}
                onPress={submitDecline}
                disabled={!declineReason || deciding}
              >
                {deciding ? (
                  <ActivityIndicator color="#fff" />
                ) : (
                  <Text style={styles.modalSubmitText}>Submit decline</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      <Modal visible={plaintiffStatusOpen} animationType="slide" transparent>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.modalOverlay}>
          <View style={styles.modalSheet}>
            <Text style={styles.modalTitle}>Update plaintiff status</Text>
            <Text style={styles.modalSub}>This changes the stage the plaintiff sees in their case tracker. They get an email and a notification, and your message is sent to their inbox.</Text>
            <View style={styles.chipRow}>
              {PLAINTIFF_STATUSES.map((item) => (
                <TouchableOpacity
                  key={item.value}
                  style={[styles.statusChip, plaintiffStatus === item.value && styles.statusChipOn]}
                  onPress={() => setPlaintiffStatus(item.value)}
                >
                  <Text style={[styles.statusChipText, plaintiffStatus === item.value && styles.statusChipTextOn]}>{item.label}</Text>
                </TouchableOpacity>
              ))}
            </View>
            <TextInput
              style={styles.otherInput}
              placeholder="Optional message to your client"
              placeholderTextColor={colors.muted}
              value={plaintiffMessage}
              onChangeText={setPlaintiffMessage}
              multiline
            />
            <View style={styles.modalButtons}>
              <TouchableOpacity style={styles.modalCancel} onPress={() => setPlaintiffStatusOpen(false)} disabled={actionBusy === 'plaintiff-status'}>
                <Text style={styles.modalCancelText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.modalAccept, actionBusy === 'plaintiff-status' && styles.modalSubmitDisabled]} onPress={submitPlaintiffStatus} disabled={actionBusy === 'plaintiff-status'}>
                {actionBusy === 'plaintiff-status' ? <ActivityIndicator color="#fff" /> : <Text style={styles.modalSubmitText}>Update</Text>}
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {id ? (
        <BillingEntrySheet
          kind={entryKind}
          leadId={id}
          activityTypes={billingTime?.activityTypes || []}
          onClose={() => setEntryKind(null)}
          onSaved={() => {
            setEntryKind(null)
            void loadBilling()
          }}
        />
      ) : null}

      <Modal visible={negotiationOpen} animationType="slide" transparent>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.modalOverlay}>
          <View style={styles.modalSheet}>
            <Text style={styles.modalTitle}>Log settlement activity</Text>
            <Text style={styles.modalSub}>Track demands, offers, counters, and negotiation notes from mobile.</Text>
            <View style={styles.chipRow}>
              {NEGOTIATION_TYPES.map((item) => (
                <TouchableOpacity
                  key={item.value}
                  style={[styles.statusChip, negotiationType === item.value && styles.statusChipOn]}
                  onPress={() => setNegotiationType(item.value)}
                >
                  <Text style={[styles.statusChipText, negotiationType === item.value && styles.statusChipTextOn]}>{item.label}</Text>
                </TouchableOpacity>
              ))}
            </View>
            <TextInput
              style={styles.singleInput}
              placeholder="Amount (optional)"
              placeholderTextColor={colors.muted}
              value={negotiationAmount}
              onChangeText={setNegotiationAmount}
              keyboardType="numeric"
            />
            <TextInput
              style={styles.otherInput}
              placeholder="Notes"
              placeholderTextColor={colors.muted}
              value={negotiationNotes}
              onChangeText={setNegotiationNotes}
              multiline
            />
            <View style={styles.modalButtons}>
              <TouchableOpacity style={styles.modalCancel} onPress={() => setNegotiationOpen(false)} disabled={actionBusy === 'negotiation'}>
                <Text style={styles.modalCancelText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.modalAccept, actionBusy === 'negotiation' && styles.modalSubmitDisabled]} onPress={submitNegotiation} disabled={actionBusy === 'negotiation'}>
                {actionBusy === 'negotiation' ? <ActivityIndicator color="#fff" /> : <Text style={styles.modalSubmitText}>Log</Text>}
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </>
  )
}

function Row({ icon, label, value }: { icon: keyof typeof Ionicons.glyphMap; label: string; value: string }) {
  return (
    <View style={styles.row}>
      <Ionicons name={icon} size={20} color={colors.textSecondary} style={styles.rowIcon} />
      <View style={{ flex: 1 }}>
        <Text style={styles.rowLabel}>{label}</Text>
        <Text style={styles.rowValue}>{value}</Text>
      </View>
    </View>
  )
}

function SnapshotMetric({ label, value, helper, accent }: { label: string; value: string; helper: string; accent?: boolean }) {
  return (
    <View style={[styles.snapshotMetric, accent && styles.snapshotMetricAccent]}>
      <Text style={styles.snapshotLabel}>{label}</Text>
      <Text style={[styles.snapshotValue, accent && styles.snapshotValueAccent]}>{value}</Text>
      <Text style={styles.snapshotHelper}>{helper}</Text>
    </View>
  )
}

function InfoLine({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <View style={styles.infoLine}>
      <Text style={styles.infoLineLabel}>{label}</Text>
      <Text style={[styles.infoLineValue, mono && styles.infoLineMono]} numberOfLines={1}>
        {value}
      </Text>
    </View>
  )
}

function fmtFull(iso?: string | null) {
  if (!iso) return '—'
  const d = new Date(iso)
  if (!Number.isFinite(d.getTime())) return '—'
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

function FactorRow({ label, present }: { label: string; present: boolean }) {
  return (
    <View style={styles.factorRow}>
      <Ionicons
        name={present ? 'checkmark-circle-outline' : 'close-circle-outline'}
        size={16}
        color={present ? colors.success : colors.muted}
      />
      <Text style={styles.factorText}>{label}</Text>
    </View>
  )
}

function formatMoney(value: unknown) {
  const amount = Number(value)
  if (!Number.isFinite(amount) || amount <= 0) return '—'
  return `$${Math.round(amount).toLocaleString()}`
}

function formatRange(low: unknown, high: unknown) {
  const lowAmount = Number(low)
  const highAmount = Number(high)
  if (!Number.isFinite(lowAmount) || !Number.isFinite(highAmount) || lowAmount <= 0 || highAmount <= 0) return '—'
  return `${formatMoney(lowAmount)} - ${formatMoney(Math.max(lowAmount, highAmount))}`
}

function normalizePercent(value: unknown) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric) || numeric <= 0) return 0
  return Math.max(0, Math.min(100, Math.round(numeric <= 1 ? numeric * 100 : numeric)))
}

function scoreLabel(score: number, high: string, medium: string, low: string) {
  if (score >= 75) return high
  if (score >= 45) return medium
  return low
}

function buildAcceptanceProbability(params: {
  settlementLow: number
  settlementHigh: number
  liabilityPercent: number
  severityPercent: number
  completenessPercent: number
  evidenceCount: number
}) {
  const expectedSettlement = Math.max(params.settlementLow, params.settlementHigh * 0.55)
  const expectedFee = expectedSettlement * 0.33
  const estimatedCost = params.severityPercent >= 80 ? 15000 : params.severityPercent >= 60 ? 10000 : 6500
  const feeSpread = expectedFee - estimatedCost
  const economics = feeSpread >= 25000 ? 30 : feeSpread >= 12000 ? 23 : feeSpread >= 4000 ? 15 : 6
  const liability = params.liabilityPercent >= 75 ? 24 : params.liabilityPercent >= 55 ? 16 : 7
  const severity = params.severityPercent >= 75 ? 18 : params.severityPercent >= 55 ? 12 : 6
  const completeness = Math.min(14, Math.round(params.completenessPercent * 0.14))
  const evidence = Math.min(8, params.evidenceCount * 2)
  return Math.max(5, Math.min(98, Math.round(8 + economics + liability + severity + completeness + evidence)))
}

function hasTextSignal(facts: any, quality: LeadQualityDetails | null, keywords: string[]) {
  const haystack = JSON.stringify({
    facts,
    strengths: quality?.strengths || [],
    risks: quality?.risks || [],
    recommendation: quality?.recommendation?.rationale || '',
  }).toLowerCase()
  return keywords.some((keyword) => haystack.includes(keyword.toLowerCase()))
}

function formatNegotiationType(value?: string | null) {
  if (!value) return 'Activity'
  return value.charAt(0).toUpperCase() + value.slice(1).replace(/_/g, ' ')
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.surface },
  scrollPad: { padding: space.lg, paddingBottom: 120 },
  centered: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: colors.surface },
  errorText: { fontSize: 16, color: colors.textSecondary, padding: space.lg },
  hero: {
    backgroundColor: colors.nav,
    borderRadius: radii.xl,
    padding: space.xl,
    marginBottom: space.lg,
    borderLeftWidth: 4,
    borderLeftColor: colors.brandAccent,
    ...shadows.card,
  },
  heroPlaintiff: { fontSize: 24, fontWeight: '800', color: '#fff', letterSpacing: -0.4, marginBottom: 4 },
  heroType: { fontSize: 18, fontWeight: '700', color: 'rgba(248,250,252,0.95)', letterSpacing: -0.2 },
  heroStatus: { fontSize: 14, fontWeight: '600', color: 'rgba(148,163,184,0.95)', marginTop: 6 },
  heroLifecycle: { fontSize: 13, fontWeight: '700', color: colors.brandAccent, marginTop: 4 },
  nextStepCard: {
    backgroundColor: colors.card,
    borderRadius: radii.lg,
    padding: space.lg,
    marginBottom: space.md,
    borderWidth: 1,
    borderColor: colors.brandAccent + '66',
    ...shadows.soft,
  },
  nextStepHeader: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginBottom: space.sm },
  nextStepLabel: { fontSize: 12, fontWeight: '700', color: colors.textSecondary, textTransform: 'uppercase', letterSpacing: 0.5 },
  nextStepTitle: { fontSize: 16, fontWeight: '800', color: colors.text },
  nextStepDetail: { fontSize: 14, color: colors.textSecondary, marginTop: 6, lineHeight: 20 },
  nextStepCta: { fontSize: 14, fontWeight: '700', color: colors.primary, marginTop: space.sm },
  quickLinks: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: space.sm,
    marginBottom: space.md,
  },
  quickLink: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: space.sm,
    paddingHorizontal: space.md,
    borderRadius: radii.md,
    backgroundColor: colors.primary + '10',
    borderWidth: 1,
    borderColor: colors.primary + '28',
  },
  quickLinkText: { fontSize: 13, fontWeight: '700', color: colors.primaryDark },
  tabBarWrap: {
    backgroundColor: colors.surface,
    marginHorizontal: -space.lg,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
    marginBottom: space.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  tabBar: { gap: space.xs },
  tabItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: space.sm,
    paddingHorizontal: space.md,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
  },
  tabItemOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  tabItemText: { fontSize: 14, fontWeight: '700', color: colors.textSecondary },
  tabItemTextOn: { color: '#fff' },
  tabBadge: {
    marginLeft: 6,
    minWidth: 18,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 999,
    backgroundColor: colors.primary,
    alignItems: 'center',
  },
  tabBadgeOn: { backgroundColor: 'rgba(255,255,255,0.25)' },
  tabBadgeText: { fontSize: 10, fontWeight: '800', color: '#fff' },
  tabBadgeTextOn: { color: '#fff' },
  lockedToolsCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: space.sm,
    marginBottom: space.md,
    padding: space.md,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  lockedToolsText: { flex: 1, fontSize: 13, lineHeight: 19, fontWeight: '600', color: colors.textSecondary },
  lockedHintText: { fontSize: 13, lineHeight: 19, color: colors.textSecondary },
  contactActionRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: space.sm,
    marginBottom: space.md,
  },
  contactActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radii.md,
    backgroundColor: colors.primary + '10',
    borderWidth: 1,
    borderColor: colors.primary + '28',
  },
  contactActionText: { fontSize: 13, fontWeight: '700', color: colors.primaryDark },
  card: {
    backgroundColor: colors.card,
    borderRadius: radii.lg,
    padding: space.lg,
    marginBottom: space.md,
    borderWidth: 1,
    borderColor: colors.border,
    ...shadows.soft,
  },
  warningCard: {
    borderColor: colors.warning + '77',
    backgroundColor: colors.warningMuted,
  },
  cardTitle: { fontSize: 14, fontWeight: '700', color: colors.textSecondary, marginBottom: space.sm },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: space.sm },
  sectionCount: { fontSize: 13, fontWeight: '700', color: colors.primary },
  badgeText: { fontSize: 12, fontWeight: '800', color: colors.primary, textTransform: 'uppercase' },
  badgeDanger: { color: colors.danger },
  qualitySummary: { fontSize: 15, lineHeight: 22, color: colors.text, marginBottom: space.md },
  overviewHeaderRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  overviewLabel: { fontSize: 12, fontWeight: '800', color: colors.textSecondary, textTransform: 'uppercase', letterSpacing: 0.45 },
  overviewMuted: { fontSize: 12, fontWeight: '700', color: colors.textSecondary },
  overviewBlock: { marginTop: space.md, paddingTop: space.md, borderTopWidth: 1, borderTopColor: colors.border },
  timelineMetaRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 8, marginBottom: 5 },
  timelineMeta: { fontSize: 11, fontWeight: '700', color: colors.textSecondary },
  timelineBarTrack: { height: 26, borderRadius: radii.md, backgroundColor: colors.border, overflow: 'hidden' },
  timelineBarFill: { flex: 1, height: '100%', borderRadius: radii.md, backgroundColor: colors.primary, justifyContent: 'center', paddingHorizontal: space.md },
  timelineBarText: { color: '#fff', fontSize: 11, fontWeight: '800' },
  stageChip: { alignSelf: 'flex-start', marginTop: 6, borderRadius: 999, backgroundColor: colors.primary + '14', paddingHorizontal: space.md, paddingVertical: 6, borderWidth: 1, borderColor: colors.primary + '33' },
  stageChipText: { fontSize: 13, fontWeight: '800', color: colors.primaryDark },
  viewAllLink: { fontSize: 13, fontWeight: '800', color: colors.primary },
  taskRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: 9, borderTopWidth: 1, borderTopColor: colors.border },
  // Completing and opening the task are separate targets in the same row, so the
  // checkbox needs enough width to be hit without catching the row underneath.
  taskCheckbox: { width: 36, height: 40, alignItems: 'flex-start', justifyContent: 'center' },
  taskRowBody: { flex: 1, justifyContent: 'center', minHeight: 40 },
  taskRowTitle: { fontSize: 14, fontWeight: '700', color: colors.text },
  taskRowMeta: { fontSize: 12, fontWeight: '600', color: colors.textSecondary, marginTop: 2 },
  taskRowMetaOverdue: { color: colors.danger },
  emptyOverviewText: { fontSize: 14, color: colors.textSecondary, marginTop: 6, lineHeight: 20 },
  infoLine: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.md, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.border },
  infoLineLabel: { fontSize: 11, fontWeight: '700', color: colors.textSecondary, textTransform: 'uppercase', letterSpacing: 0.4 },
  infoLineValue: { flex: 1, textAlign: 'right', fontSize: 14, fontWeight: '600', color: colors.text },
  infoLineMono: { fontSize: 12, color: colors.textSecondary, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' },
  snapshotGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginBottom: space.md },
  snapshotMetric: {
    width: '48%',
    minHeight: 106,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    padding: space.md,
  },
  snapshotMetricAccent: {
    borderColor: colors.primary + '55',
    backgroundColor: colors.primary + '10',
  },
  snapshotLabel: { fontSize: 11, fontWeight: '800', color: colors.textSecondary, textTransform: 'uppercase', letterSpacing: 0.45 },
  snapshotValue: { marginTop: 7, fontSize: 21, fontWeight: '900', color: colors.text, letterSpacing: -0.4 },
  snapshotValueAccent: { color: colors.primaryDark },
  snapshotHelper: { marginTop: 4, fontSize: 12, fontWeight: '700', color: colors.textSecondary, lineHeight: 16 },
  snapshotRationale: { marginTop: space.md, marginBottom: 0 },
  completenessCard: {
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.primary + '22',
    backgroundColor: colors.card,
    padding: space.md,
    marginBottom: space.sm,
  },
  completenessValue: { fontSize: 13, fontWeight: '900', color: colors.primaryDark },
  progressTrack: { height: 8, borderRadius: 999, backgroundColor: colors.border, overflow: 'hidden' },
  progressFill: { height: '100%', borderRadius: 999, backgroundColor: colors.primary },
  factorRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginTop: 6 },
  factorText: { fontSize: 14, color: colors.text, fontWeight: '600' },
  inlineAction: {
    alignSelf: 'flex-start',
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.primary + '44',
    backgroundColor: colors.primary + '10',
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    minHeight: 38,
    justifyContent: 'center',
  },
  inlineActionText: { fontSize: 14, fontWeight: '800', color: colors.primaryDark },
  inlineActionRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.sm },
  inlineActionSpaced: { marginTop: space.md },
  inlineActionGhost: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    alignSelf: 'flex-start',
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    minHeight: 38,
    justifyContent: 'center',
  },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginBottom: space.md },
  statusChip: {
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    backgroundColor: colors.card,
  },
  statusChipOn: { borderColor: colors.primary, backgroundColor: colors.primary + '14' },
  statusChipText: { fontSize: 13, fontWeight: '700', color: colors.textSecondary },
  statusChipTextOn: { color: colors.primaryDark },
  checkRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: 6 },
  checkText: { flex: 1, fontSize: 14, color: colors.text },
  criticalText: { fontSize: 11, fontWeight: '800', color: colors.danger, textTransform: 'uppercase' },
  signalBlock: {
    paddingTop: space.md,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    marginTop: space.sm,
  },
  signalTitle: { fontSize: 12, fontWeight: '800', color: colors.textSecondary, textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 6 },
  signalText: { fontSize: 14, color: colors.text, lineHeight: 21, marginTop: 3 },
  narrative: { fontSize: 15, lineHeight: 22, color: colors.text },
  reportedLabel: { fontSize: 12, color: colors.textSecondary, marginTop: space.md, marginBottom: space.xs },
  reportedMissing: { fontSize: 14, fontStyle: 'italic', color: colors.muted },
  emptyEvidenceText: { fontSize: 14, color: colors.textSecondary, lineHeight: 20 },
  fileRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingVertical: space.md,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  fileIconWrap: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.primary + '14',
    alignItems: 'center',
    justifyContent: 'center',
  },
  fileBody: { flex: 1 },
  fileName: { fontSize: 15, fontWeight: '700', color: colors.text },
  fileMeta: { fontSize: 13, color: colors.textSecondary, marginTop: 4 },
  fileReviewBlock: {
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingBottom: space.sm,
  },
  fileReviewActions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, paddingBottom: space.sm },
  reviewButton: {
    borderRadius: radii.md,
    backgroundColor: colors.successMuted,
    borderWidth: 1,
    borderColor: colors.success + '55',
    paddingHorizontal: space.md,
    paddingVertical: 8,
  },
  reviewButtonWarn: {
    backgroundColor: colors.warningMuted,
    borderColor: colors.warning + '55',
  },
  reviewButtonText: { fontSize: 12, fontWeight: '800', color: colors.text },
  row: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: space.md },
  rowIcon: { marginRight: space.md, marginTop: 2 },
  rowLabel: { fontSize: 12, fontWeight: '600', color: colors.textSecondary },
  rowValue: { fontSize: 16, fontWeight: '600', color: colors.text, marginTop: 2 },
  infoBanner: {
    flexDirection: 'row',
    gap: space.sm,
    backgroundColor: colors.primary + '12',
    padding: space.lg,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.primary + '40',
  },
  infoBannerText: { flex: 1, fontSize: 14, color: colors.text, lineHeight: 20 },
  noticeBanner: {
    marginBottom: space.md,
    padding: space.md,
    borderRadius: radii.md,
    borderWidth: 1,
    gap: space.sm,
  },
  noticeSuccess: {
    backgroundColor: colors.successMuted,
    borderColor: colors.success,
  },
  noticeError: {
    backgroundColor: colors.dangerMuted,
    borderColor: colors.danger,
  },
  noticeCopy: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: space.sm,
  },
  noticeText: {
    flex: 1,
    fontSize: 14,
    lineHeight: 20,
    color: colors.text,
  },
  noticeActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: space.lg,
  },
  noticeAction: {
    fontSize: 15,
    fontWeight: '700',
    color: colors.primary,
  },
  noticeActionStrong: {
    fontWeight: '800',
    color: colors.primaryDark,
  },
  slaWrap: { marginBottom: space.md },
  footerActions: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: 'row',
    gap: space.md,
    padding: space.lg,
    paddingBottom: space.xl,
    backgroundColor: colors.card,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    ...shadows.soft,
  },
  feePanel: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    gap: space.sm,
    padding: space.lg,
    backgroundColor: colors.card,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    ...shadows.soft,
  },
  feePanelTitle: { fontSize: 16, fontWeight: '700', color: colors.text },
  feePanelText: { fontSize: 14, lineHeight: 20, color: colors.textSecondary },
  feePanelCancel: { fontSize: 13, color: colors.textSecondary, textAlign: 'center', paddingTop: space.xs },
  agreementSection: { marginBottom: space.md },
  agreementHeading: { fontSize: 14, fontWeight: '700', color: colors.text, marginBottom: space.xs },
  agreementBody: { fontSize: 14, lineHeight: 20, color: colors.textSecondary },
  cta: { flex: 1, borderRadius: radii.lg, paddingVertical: 16, alignItems: 'center', justifyContent: 'center' },
  ctaPrimary: { backgroundColor: colors.success, shadowColor: colors.success, shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.25, shadowRadius: 8, elevation: 3 },
  ctaPrimaryText: { color: '#fff', fontSize: 17, fontWeight: '800' },
  ctaSecondary: { backgroundColor: colors.card, borderWidth: 2, borderColor: colors.border },
  ctaSecondaryText: { color: colors.text, fontSize: 17, fontWeight: '700' },
  modalOverlay: {
    flex: 1,
    backgroundColor: '#000000aa',
    justifyContent: 'flex-end',
  },
  modalSheet: {
    backgroundColor: colors.card,
    borderTopLeftRadius: radii.xl,
    borderTopRightRadius: radii.xl,
    padding: space.lg,
    maxHeight: '88%',
  },
  modalTitle: { fontSize: 22, fontWeight: '800', color: colors.text },
  modalSub: { fontSize: 14, color: colors.textSecondary, marginTop: 4, marginBottom: space.md },
  acceptCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: space.sm,
    padding: space.md,
    borderRadius: radii.md,
    backgroundColor: colors.successMuted,
    borderWidth: 1,
    borderColor: colors.success + '55',
  },
  acceptCardText: {
    flex: 1,
    fontSize: 14,
    lineHeight: 20,
    color: colors.text,
  },
  reasonList: { maxHeight: 280 },
  reasonRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingVertical: space.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  reasonRowOn: { backgroundColor: colors.surface },
  reasonLabel: { fontSize: 16, color: colors.text },
  reasonLabelOn: { fontWeight: '700' },
  otherInput: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.md,
    padding: space.md,
    marginTop: space.md,
    minHeight: 72,
    textAlignVertical: 'top',
    fontSize: 15,
    color: colors.text,
  },
  singleInput: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.md,
    padding: space.md,
    marginTop: space.sm,
    marginBottom: space.sm,
    fontSize: 15,
    color: colors.text,
  },
  validationBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: space.sm,
    marginTop: space.md,
    padding: space.md,
    borderRadius: radii.md,
    backgroundColor: colors.warningMuted,
    borderWidth: 1,
    borderColor: colors.warning + '55',
  },
  validationText: {
    flex: 1,
    fontSize: 14,
    lineHeight: 20,
    color: colors.text,
  },
  modalButtons: { flexDirection: 'row', gap: space.md, marginTop: space.lg },
  modalCancel: {
    flex: 1,
    padding: space.lg,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
  },
  modalCancelText: { fontSize: 16, fontWeight: '700', color: colors.textSecondary },
  modalAccept: { flex: 1, padding: space.lg, borderRadius: radii.lg, backgroundColor: colors.success, alignItems: 'center' },
  modalSubmit: { flex: 1, padding: space.lg, borderRadius: radii.lg, backgroundColor: colors.danger, alignItems: 'center' },
  modalSubmitDisabled: { opacity: 0.5 },
  modalSubmitText: { fontSize: 16, fontWeight: '800', color: '#fff' },
})
