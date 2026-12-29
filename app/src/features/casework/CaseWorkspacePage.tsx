import { type ComponentType, type ReactNode, Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import {
  Activity,
  AlertTriangle,
  BadgeCheck,
  Bot,
  CalendarClock,
  CalendarPlus,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  ClipboardList,
  Clock,
  CloudUpload,
  Database,
  Download,
  ExternalLink,
  Eye,
  FileText,
  FolderOpen,
  Gavel,
  Handshake,
  History,
  Hourglass,
  Image as ImageIcon,
  Info,
  LayoutDashboard,
  LayoutGrid,
  ListChecks,
  Loader2,
  Lock,
  MapPin,
  MessageSquare,
  PartyPopper,
  PenLine,
  Pencil,
  Pill,
  Plus,
  Receipt,
  RefreshCw,
  Scale,
  Scissors,
  ScanLine,
  Search,
  Send,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Stethoscope,
  Merge,
  Trash2,
  Undo2,
  Upload,
  User,
  Users,
  Workflow,
  X,
} from 'lucide-react'
import {
  createDocumentRequest,
  textDocumentRequest,
  createLeadDamage,
  getLeadDamages,
  getCaseWorkflow,
  createLeadInsurance,
  createLeadTask,
  createLeadTasksFromReadiness,
  createLeadSolTask,
  deleteLeadEvidence,
  deleteLeadTask,
  getDeletedLeadTasks,
  restoreLeadTask,
  type DeletedLeadTask,
  mergeLeadTasks,
  downloadLeadCaseFile,
  downloadEvidenceByUrl,
  bulkDownloadEvidenceZip,
  getEvidenceObjectUrl,
  confirmDocumentIdentity,
  getAttorneyDashboard,
  getAttorneyDocumentRequests,
  getFirmColleagues,
  formatMailingAddress,
  getClaimantContact,
  getLead,
  getLeadCommandCenter,
  getLeadEvidenceFiles,
  type MedicalSharingStatus,
  getLeadMedicalChronologySummary,
  getLeadMedicalTimeline,
  saveLeadProviderContact,
  getLeadTasks,
  updateLeadTask,
  approveLeadTask,
  unapproveLeadTask,
  runLeadConflictCheck,
  uploadLeadEvidenceOnBehalf,
  getEvidenceNotes,
  type AttorneyDocumentRequest,
  type CaseCommandCenter,
  type EvidenceCategoryNote,
  type FirmColleague,
  type MedicalChronologySummary,
} from '../../lib/api'
import {
  CASE_SECTIONS as TABS,
  CASE_TAB_GROUPS,
  type CaseSection,
  groupForSection,
  resolveCaseSection,
  SECTION_SUBTAB_LABEL,
  TAB_TO_SECTION,
} from './caseSections'
import { getApiOrigin } from '../../lib/runtimeEnv'
import { trackFeature } from '../../lib/attorneyActivity'
import { useHeuristics } from '../../contexts/HeuristicsContext'
import { checkEvidenceCollect, checkPoliceReportCollect, confirmRetainerSigned, sendWelcomePacket } from '../../lib/api-esign'
import SignatureRequestPanel from '../../components/SignatureRequestPanel'
import { DocumentTemplatesSection, RequestDocumentsDialog, RequestsOverview } from './DocumentsSections'
import ModalPortal from '../../components/ModalPortal'
import { ChannelButton, displayTitle, type Channel } from '../../components/EnvelopeList'
import ClientContactDialog from './ClientContactDialog'
import ClientInfoPanel from './ClientInfoPanel'
import PartiesPanel from './PartiesPanel'
import type { ClaimantContact } from '../../lib/api'
import { useCaseChanged, useRealtimeEvent } from '../../lib/realtime'
import { createEchoSafeRefetch } from '../../lib/echoSafeRefetch'
import { createCoalescedRefresh, type CoalescedRefresh, type CoalescedRefreshOptions } from '../../lib/coalescedRefresh'
import { markCaseLoad } from '../../lib/caseLoadTiming'
import { useVisibilityPoll } from '../../hooks/useVisibilityPoll'
import { useRefetchOnReturn } from '../../hooks/useRefetchOnReturn'
import { joinClaimantName, resolveClaimantContact } from '../../lib/claimantContact'
import ChatDrawer from '../../components/ChatDrawer'
import ConfirmDialog from '../../components/ConfirmDialog'
import InsurancePanel from './InsurancePanel'
import ProviderLettersPanel from './ProviderLettersPanel'
import SettlementPanel from './SettlementPanel'
import CaseLifecycleControls from './CaseLifecycleControls'
import DamagesPanel from './DamagesPanel'
import NegotiationLogPanel from './NegotiationLogPanel'
import LiabilityPanel from './LiabilityPanel'
import MedicalTimelinePanel from './MedicalTimelinePanel'
import MedicalWorkspace from './MedicalWorkspace'
import PlaintiffImpactJournalPanel from './PlaintiffImpactJournalPanel'
import ImpactStatementPanel from './ImpactStatementPanel'
import CaseWorkflowPanel from './CaseWorkflowPanel'
import CaseTimePanel from './CaseTimePanel'
import CaseBillingPanel from './CaseBillingPanel'
import CaseReferralsPanel from './CaseReferralsPanel'
import CaseIntelligencePanel from './CaseIntelligencePanel'
import CaseCopilotPanel from './CaseCopilotPanel'
import CaseRosePanel from './CaseRosePanel'
import ConsultSchedulerModal from './ConsultSchedulerModal'
import CaseNotesPanel from './CaseNotesPanel'
import CaseHealthCard from './CaseHealthCard'
import TaskDetailModal from './TaskDetailModal'
import TaskOriginBadge, { isAiTask, isRoseTask } from './TaskOriginBadge'
import RoseRecommendationsTray from './RoseRecommendationsTray'
import SolLifecyclePanel from './SolLifecyclePanel'
import DemandApprovalPanel from './DemandApprovalPanel'
import {
  TASK_FILTERS,
  filterCounts,
  groupByParent,
  isAwaitingReview,
  matchesFilter,
  milestoneLock,
  isPinnedMilestone,
  waitingLabel,
  type TaskFilter,
} from './taskWorkspace'
import MergeTasksDialog from './MergeTasksDialog'
import {
  resolveTaskHelpTooltip,
  resolveTaskPrimaryAction,
  sectionForTaskAction,
  type TaskPrimaryActionKind,
} from './taskPrimaryActions'
import { BackButton, EmptyState } from '../shared/ui'
import { recordRecentCase } from './recentCases'
import { formatClaimType } from '../../lib/claimTypes'
import { resolveCaseName, suggestedCaseName } from '../../lib/caseName'
import { todayDateKey } from '../../lib/taskDueDate'
import CaseNameEditor from './CaseNameEditor'
import StartVideoCallButton from './StartVideoCallButton'
import DemandLetterWorkspace from './DemandLetterWorkspace'
import AttorneyPredictionReviewPanel from '../../components/AttorneyPredictionReviewPanel'
import { getStoredRole, getStoredUser } from '../../lib/auth'
import { useFirmAccess, type FirmAction } from '../../hooks/useFirmAccess'
import { STAFF_CASES_ROUTE } from '../shared/AttorneyWorkspaceLayout'

function claimLabel(type?: string) {
  return type ? formatClaimType(type) : 'Other'
}

const STATUS_LABEL: Record<string, string> = {
  submitted: 'New match',
  // First post-acceptance stage. Shown as "Accepted" so a freshly accepted
  // case reads clearly to the attorney instead of the internal "Contacted"
  // pipeline value (CP-597).
  contacted: 'Accepted',
  consulted: 'Consult scheduled',
  retained: 'Retained',
  rejected: 'Declined',
}

type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'danger'

const ROW_TONE: Record<Tone, string> = {
  neutral: 'text-slate-700',
  info: 'text-brand-700',
  success: 'text-emerald-700',
  warning: 'text-amber-700',
  danger: 'text-rose-700',
}

type Tab = CaseSection

// Fee-sharing referrals are served to attorneys only.
const STAFF_HIDDEN_TABS: ReadonlySet<Tab> = new Set<Tab>(['Referrals'])

/**
 * The permission group the API requires for every write on these tabs. Staff
 * without it see the tab view-only. Tabs whose writes are split across groups
 * (Tasks, Workflow, Medical, Evidence) gate their own controls instead.
 */
const TAB_WRITE_ACTION: Partial<Record<Tab, { action: FirmAction; what: string }>> = {
  'Client Info': { action: 'manage', what: 'editing case details' },
  Parties: { action: 'manage', what: 'editing case details' },
  Liability: { action: 'manage', what: 'editing case details' },
  Insurance: { action: 'manage', what: 'editing case details' },
  Damages: { action: 'manage', what: 'editing case details' },
  Negotiation: { action: 'manage', what: 'editing case details' },
  Settlement: { action: 'manage', what: 'editing case details' },
  Demand: { action: 'demand', what: 'preparing demand letters' },
  Billing: { action: 'billing', what: 'billing' },
}

/**
 * Renders a tab's content with every control disabled, for staff whose firm
 * role lacks the permission the server enforces for it.
 */
function StaffViewOnly({ locked, what, children }: { locked: boolean; what: string; children: ReactNode }) {
  if (!locked) return <>{children}</>
  return (
    <div className="space-y-3">
      <p className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
        <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden />
        View only. Your firm role doesn't include {what}; a firm admin can change that.
      </p>
      <fieldset disabled className="min-w-0">
        {children}
      </fieldset>
    </div>
  )
}

type TabMeta = { icon: ComponentType<{ className?: string }>; blurb: string }

const TAB_META: Record<Tab, TabMeta> = {
  Overview: { icon: LayoutDashboard, blurb: 'AI case summary, valuation, and readiness at a glance.' },
  'Client Info': { icon: User, blurb: 'The client’s contact details and mailing address on file. Edit to correct them.' },
  Parties: { icon: Users, blurb: 'Every defendant and witness on the case. Use + to add another.' },
  Notes: { icon: PenLine, blurb: 'Private team notes and a log of every call, email, text, and meeting with the client.' },
  'AI Copilot': {
    icon: Sparkles,
    blurb: 'Ask case-specific questions with cited answers, and see workup readiness for this matter.',
  },
  Rose: {
    icon: Bot,
    blurb: 'Rose reviews this case, raises next tasks, and surfaces the AI Case Coach feed.',
  },
  Workflow: { icon: Workflow, blurb: 'Your firm’s standard pipeline for this case — check off steps, assign owners, and track progress stage by stage.' },
  Tasks: { icon: ListChecks, blurb: 'Primary work queue for this case — recommended next steps, assignments, and open items.' },
  Documents: {
    icon: FolderOpen,
    blurb: 'Every file on the case, what the client still owes you, and your retainer and HIPAA templates.',
  },
  Medical: { icon: Stethoscope, blurb: 'Providers, treatment chronology, and cost benchmarks.' },
  Insurance: { icon: Shield, blurb: 'Insurance carriers, policy limits, adjusters, and claims.' },
  Liability: { icon: Gavel, blurb: 'Fault theory, comparative negligence, and liability evidence.' },
  Damages: { icon: Receipt, blurb: 'Itemized economic damages: medical, wage loss, and future costs.' },
  Negotiation: { icon: Handshake, blurb: 'Demands, offers, and settlement posture.' },
  Demand: { icon: Gavel, blurb: 'Demand package, case value, and policy limits.' },
  Timeline: { icon: Clock, blurb: 'A chronological record of everything on this matter.' },
  Settlement: { icon: Scale, blurb: 'Net-to-client waterfall: fees, case costs, and lien reductions.' },
  Time: { icon: Clock, blurb: 'Log team hours on this case for profitability and fee petitions.' },
  Billing: { icon: Receipt, blurb: 'Client invoices, payments received, and recurring billing for this case.' },
  Referrals: { icon: Handshake, blurb: 'Case sharing, referral fee splits, and co-counsel arrangements.' },
}

const GROUP_ICON: Record<string, ComponentType<{ className?: string }>> = {
  overview: LayoutDashboard,
  tasks: ListChecks,
  documents: FolderOpen,
  claim: Shield,
  resolution: Scale,
  billing: Receipt,
}

// Command-center next-best-action → button label + icon on the Overview card.
const NBA_META: Record<string, { label: string; Icon: ComponentType<{ className?: string }> }> = {
  request_documents: { label: 'Request documents', Icon: FileText },
  schedule_consult: { label: 'Schedule consult', Icon: CalendarClock },
  client_follow_up: { label: 'Message client', Icon: MessageSquare },
  prepare_demand: { label: 'Open demand', Icon: Gavel },
  review_negotiation: { label: 'Review negotiation', Icon: Handshake },
}

function money(n?: number | null) {
  if (n == null || !Number.isFinite(n) || n <= 0) return '—'
  return `$${Math.round(n).toLocaleString()}`
}

function formatDate(value?: string | null) {
  if (!value) return '—'
  // A bare YYYY-MM-DD is a calendar day; parsed as UTC it shows a day early west of Greenwich.
  const d = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00`) : new Date(value)
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function relativeTime(value?: string | null) {
  if (!value) return ''
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return ''
  const diff = Date.now() - d.getTime()
  const abs = Math.abs(diff)
  const day = 86_400_000
  if (abs < day) return 'today'
  const days = Math.round(abs / day)
  const fmt = (n: number, unit: string) => (diff >= 0 ? `${n}${unit} ago` : `in ${n}${unit}`)
  if (days < 30) return fmt(days, 'd')
  const months = Math.round(days / 30)
  if (months < 12) return fmt(months, 'mo')
  return fmt(Math.round(months / 12), 'y')
}

type TimelineEvent = {
  date: string
  title: string
  detail?: string
  by: string
  category: 'intake' | 'retainer' | 'contact' | 'treatment' | 'evidence' | 'negotiation' | 'demand'
}

type TimelineCat = {
  Icon: ComponentType<{ className?: string }>
  label: string
  wrap: string
  accent: string
  chip: string
}

function TimelineStat({
  icon: Icon,
  label,
  value,
  sub,
}: {
  icon: ComponentType<{ className?: string }>
  label: string
  value: string
  sub?: string
}) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white px-3 py-2.5 shadow-sm">
      <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
        <Icon className="h-3.5 w-3.5" />
        {label}
      </div>
      <p className="mt-1 truncate text-sm font-bold text-slate-900">{value}</p>
      {sub ? <p className="truncate text-[11px] text-slate-400">{sub}</p> : null}
    </div>
  )
}

const TIMELINE_CATEGORY: Record<TimelineEvent['category'], TimelineCat> = {
  intake: { Icon: FileText, label: 'Intake', wrap: 'bg-brand-50 text-brand-600', accent: 'border-l-brand-400', chip: 'bg-brand-50 text-brand-700' },
  retainer: { Icon: PenLine, label: 'Retainer', wrap: 'bg-violet-50 text-violet-600', accent: 'border-l-violet-400', chip: 'bg-violet-50 text-violet-700' },
  contact: { Icon: MessageSquare, label: 'Contact', wrap: 'bg-sky-50 text-sky-600', accent: 'border-l-sky-400', chip: 'bg-sky-50 text-sky-700' },
  treatment: { Icon: Stethoscope, label: 'Treatment', wrap: 'bg-emerald-50 text-emerald-600', accent: 'border-l-emerald-400', chip: 'bg-emerald-50 text-emerald-700' },
  evidence: { Icon: FolderOpen, label: 'Evidence', wrap: 'bg-slate-100 text-slate-500', accent: 'border-l-slate-300', chip: 'bg-slate-100 text-slate-600' },
  negotiation: { Icon: Handshake, label: 'Negotiation', wrap: 'bg-amber-50 text-amber-600', accent: 'border-l-amber-400', chip: 'bg-amber-50 text-amber-700' },
  demand: { Icon: Gavel, label: 'Demand', wrap: 'bg-brand-50 text-brand-600', accent: 'border-l-brand-400', chip: 'bg-brand-50 text-brand-700' },
}

function daysOpen(value?: string | null) {
  if (!value) return '—'
  const t = Date.parse(value)
  if (Number.isNaN(t)) return '—'
  return String(Math.max(0, Math.floor((Date.now() - t) / 86_400_000)))
}

interface TaskRow {
  id: string
  title: string
  dueDate?: string | null
  reminderAt?: string | null
  status?: string | null
  reviewStatus?: string | null
  priority?: string | null
  taskType?: string | null
  deadlineType?: string | null
  notes?: string | null
  completedAt?: string | null
  createdAt?: string | null
  createdByName?: string | null
  leadId?: string | null
  assignedUserId?: string | null
  assignedTo?: string | null
  assignedRole?: string | null
  /** Present when the task was materialized from a case workflow step. */
  workflowPhase?: string | null
  workflowPhaseOrder?: number | null
  workflowStage?: string | null
  workflowStageOrder?: number | null
  /** The linked step's position within its stage, as arranged on the Workflow tab. */
  workflowStepOrder?: number | null
  /** Canonical objective the task works toward; tasks sharing one are the same work. */
  objectiveKey?: string | null
  /** Parent workflow that groups related objectives (retainer, defendant insurance, …). */
  objectiveGroup?: { key: string; label: string } | null
  /** Canonical parent work item (Retainer, Medical records & bills, Demand, Deadlines, …). */
  parent?: { key: string; label: string } | null
  /** 'demand_approve' | 'sol': an attorney milestone the checkbox cannot complete. */
  protectedMilestone?: string | null
  /** Set while the firm waits on someone outside it (an open request, an unsigned envelope). */
  waitingOn?: { who: string; what: string; since: string } | null
}

interface CaseDetailVM {
  assessmentId: string | null
  /** The caption to display. Falls back to the client's name when none is set. */
  caseName: string
  /** The stored caption, or null when the case has never been renamed. */
  customCaseName: string | null
  /** The client's actual name. Keep using this for anything addressing them. */
  client: string
  clientEmail: string
  phone: string
  /** One-line mailing address, or null when none is on file. */
  mailingAddress: string | null
  type: string
  claimType: string
  venue: string
  stage: string
  caseValue: number
  policyLimit: number | null
  /** Coverage confirmed by a declarations page. */
  policyLimitConfirmed: boolean
  /** The latest attorney-approved demand, else the last demand sent. */
  demand: number | null
  demandLabel: string
  daysOpen: string
  adjuster: string
  adjusterContact: string | null
  defendant: string
  defendantCarrier: string
  claimNumber: string
  evidenceFiles: any[]
  /** Underwriting modeled range when available (distinct from prediction median). */
  modeledValueLow: number | null
  modeledValueHigh: number | null
  /** Plaintiff Journal entries from assessment.facts.painJournal. */
  painJournal: Array<{ date: string; level: number; note: string; days?: number; dailyWage?: number }>
}

export default function CaseWorkspacePage() {
  const { leadId, section } = useParams<{ leadId?: string; section?: string }>()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  // One-time celebratory banner shown right after an attorney buys/accepts a case
  // (both the routing-fee payment path and the direct-accept path land here with
  // ?accepted=1). Local state so it survives the URL cleanup below and can be dismissed.
  const [showCongrats, setShowCongrats] = useState(searchParams.get('accepted') === '1')
  // Right after a purchase/accept, prompt the attorney to schedule the first
  // consultation with the client (invokes the scheduling/Calendly engine).
  const [showScheduler, setShowScheduler] = useState(
    searchParams.get('accepted') === '1' || searchParams.get('schedule') === '1',
  )
  // Where the user came from, so the back button + tab navigation return there.
  const fromParam = searchParams.get('from')
  const fromSuffix = fromParam ? `?from=${fromParam}` : ''
  const isStaff = getStoredRole() === 'staff'
  const { can } = useFirmAccess()
  const backTarget =
    fromParam === 'tasks'
      ? { to: '/attorney-dashboard/cases/tasks', label: 'Tasks' }
      : fromParam === 'calendar'
        ? { to: '/attorney-dashboard/cases/calendar', label: 'Calendar' }
        : isStaff
          ? { to: STAFF_CASES_ROUTE, label: 'Active cases' }
          : { to: '/attorney-dashboard/cases/active', label: 'Active cases' }
  const visibleTabs = isStaff ? TABS.filter((t) => !STAFF_HIDDEN_TABS.has(t)) : TABS

  const activeCaseId = useRef(leadId)
  activeCaseId.current = leadId
  const [lead, setLead] = useState<any | null>(null)
  const [cc, setCc] = useState<CaseCommandCenter | null>(null)
  // Applied over the fetched case so a contact edit shows immediately, rather
  // than waiting on a refetch of the whole workspace.
  const [contactOverride, setContactOverride] = useState<ClaimantContact | null>(null)
  const [contactOpen, setContactOpen] = useState(false)
  const [contactNote, setContactNote] = useState<string | null>(null)
  const [tasks, setTasks] = useState<TaskRow[]>([])
  const [tasksError, setTasksError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [notFound, setNotFound] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [caseFileLoading, setCaseFileLoading] = useState(false)
  const [caseFileError, setCaseFileError] = useState<string | null>(null)
  const [chatOpen, setChatOpen] = useState(false)
  const [chatDraft, setChatDraft] = useState('')
  // Bumped on every open so the drawer remounts fresh and always seeds its
  // textarea from the draft we just passed (immune to stale internal state).
  const [chatSession, setChatSession] = useState(0)

  // Open the embedded ChatDrawer, optionally pre-filled with a suggested update.
  const openChat = (draft?: string) => {
    setChatDraft(draft || '')
    setChatSession((n) => n + 1)
    setChatOpen(true)
  }

  const requestedTab = resolveCaseSection(section)
  const tab: Tab = isStaff && STAFF_HIDDEN_TABS.has(requestedTab) ? 'Overview' : requestedTab
  const activeGroup = groupForSection(tab)
  const visibleGroups = CASE_TAB_GROUPS.map((g) => ({ ...g, sections: g.sections.filter((s) => visibleTabs.includes(s)) })).filter(
    (g) => g.sections.length > 0,
  )
  const activeSubtabs = visibleGroups.find((g) => g.id === activeGroup.id)?.sections ?? [tab]
  const openSection = (s: Tab) => navigate(`/attorney-dashboard/cases/${leadId}/${TAB_TO_SECTION[s]}${fromSuffix}`)

  // Single source of truth for this case's tasks — shared by the Tasks tab
  // (full CRUD) and the Deadlines tab, so a change in one updates the other.
  // A burst of tasks:updated events (including an echo of this fetch) becomes
  // one request plus at most one follow-up, then it stops.
  const reloadTasksNow = useCallback(async () => {
    if (!leadId) return
    try {
      const data = await getLeadTasks(leadId, { retries: 0 })
      if (activeCaseId.current !== leadId) return
      setTasks((Array.isArray(data) ? data : []) as TaskRow[])
      setTasksError(null)
    } catch (err: any) {
      if (activeCaseId.current === leadId) setTasksError(err?.response?.data?.error || err?.message || 'Could not load tasks')
    }
  }, [leadId])
  const reloadTasks = useMemo(() => createEchoSafeRefetch(reloadTasksNow, 1500), [reloadTasksNow])

  useRealtimeEvent(
    'tasks:updated',
    (event) => {
      if (event.leadId === leadId) void reloadTasks()
    },
    () => void reloadTasks(),
  )

  const reloadContact = useCallback(() => {
    if (!leadId) return
    getClaimantContact(leadId)
      .then((contact) => { if (activeCaseId.current === leadId) setContactOverride(contact) })
      .catch(() => {
        /* keep the details already shown */
      })
  }, [leadId])

  useRealtimeEvent(
    'client:updated',
    (event) => {
      if (event.leadId === leadId) reloadContact()
    },
    reloadContact,
  )

  // The initial load, tab changes, polling, realtime pushes and saves all read
  // the command center and often overlap. They share one request per case; a
  // save asks for `fresh` data so it is never handed a read that started before
  // its write. Created per case and disposed on switch/unmount, which aborts the
  // old case's request and drops its late response.
  const ccRefreshRef = useRef<CoalescedRefresh<CaseCommandCenter> | null>(null)
  useEffect(() => {
    if (!leadId) return
    const refresh = createCoalescedRefresh<CaseCommandCenter>((signal) =>
      getLeadCommandCenter(leadId, { retries: 0, signal }),
    )
    ccRefreshRef.current = refresh
    return () => {
      refresh.dispose()
      if (ccRefreshRef.current === refresh) ccRefreshRef.current = null
    }
  }, [leadId])

  /** Defaults to `fresh`: callers after a save need data read after the write. */
  const reloadCc = useCallback(async (opts: CoalescedRefreshOptions = { fresh: true }) => {
    const refresh = ccRefreshRef.current
    if (!leadId || !refresh) return
    try {
      const center = await refresh.request(opts)
      if (!center || activeCaseId.current !== leadId) return
      setCc(center)
    } catch {
      /* command center optional */
    }
  }, [leadId])

  // The header metrics come from the command center; the plaintiff can change
  // the inputs (insurance, damages, uploads) while this page is open.
  useEffect(() => {
    if (!leadId || loading) return
    void reloadCc({ fresh: false })
  }, [tab]) // eslint-disable-line react-hooks/exhaustive-deps

  // One refresh while the tab is visible. Focus and visibility used to each
  // fire their own request on top of this interval.
  useVisibilityPoll((signal) => {
    void reloadCc({ signal, fresh: false })
  }, 30_000, { immediate: false })
  // Tasks arrive by push (tasks:updated, with a refetch on reconnect); returning
  // to the tab covers anything missed while it was in the background.
  useRefetchOnReturn(() => void reloadTasks())

  useCaseChanged(leadId, () => reloadCc(), { cooldownMs: 3000 })

  useEffect(() => {
    if (!leadId) return
    let cancelled = false
    setLoading(true)
    setNotFound(false)
    setError(null)
    setCc(null)
    setLead(null)
    setContactOverride(null)
    setTasks([])
    setTasksError(null)
    const mark = (label: string) => markCaseLoad(leadId, label)
    mark('start')

    // Everything starts at once. Only the case itself gates the page; tasks,
    // the command center and contact details fill in when they arrive, so a
    // slow AI summary no longer holds the whole workspace on "Loading".
    getLeadTasks(leadId, { retries: 0 })
      .then((rows) => {
        if (cancelled) return
        setTasks((Array.isArray(rows) ? rows : []) as TaskRow[])
        setTasksError(null)
        mark('tasks')
      })
      .catch((err: any) => {
        if (!cancelled) setTasksError(err?.response?.data?.error || err?.message || 'Could not load tasks')
      })
    ccRefreshRef.current
      ?.request()
      .then((center) => {
        if (!center || cancelled || activeCaseId.current !== leadId) return
        setCc(center)
        mark('command-center')
      })
      .catch(() => {
        /* command center optional */
      })
    // Best-effort: the header falls back to the lead payload without it, but
    // this is the copy the platform texts and mails, so prefer it when we can.
    getClaimantContact(leadId)
      .then((c) => {
        if (!cancelled) setContactOverride(c)
      })
      .catch(() => {
        /* header degrades to the lead payload */
      })

    // The dashboard entry carries the full case shape the header reads. Firm
    // staff without an attorney profile get a 403 there, and a colleague on a
    // single workflow step won't find the case in it, so those fall back to the
    // direct lead fetch (CP-332). It stays a fallback: that endpoint also starts
    // scene-image generation for cases without one. The backend still enforces
    // same-firm/assignment access.
    const fromDashboard = isStaff
      ? Promise.resolve(null as any)
      : getAttorneyDashboard({ retries: 0 })
          .then((dash) => ((dash?.recentLeads as any[]) || []).find((l: any) => l.id === leadId) || null)
          .catch(() => null as any)

    ;(async () => {
      try {
        const found = (await fromDashboard) || (await getLead(leadId, { retries: 0 }).catch((err) => {
          if (err?.response?.status === 404) return null
          throw err
        }))
        if (cancelled) return
        setLead(found)
        if (!found) setNotFound(true)
        mark('case')
      } catch (err: any) {
        if (!cancelled) setError(err?.response?.data?.error || err?.message || 'Failed to load case')
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [leadId])

  useEffect(() => {
    if (leadId && !loading && lead) markCaseLoad(leadId, 'rendered', true)
  }, [loading, lead, leadId])

  const detail = useMemo<CaseDetailVM | null>(() => {
    if (!lead) return null
    const a = lead.assessment || {}
    const user = a.user || {}
    const preds = a.predictions
    const pred = Array.isArray(preds)
      ? [...preds].sort((x, y) => new Date(x?.createdAt || 0).getTime() - new Date(y?.createdAt || 0).getTime()).pop()
      : preds || {}
    let bands: any = {}
    if (pred?.bands) {
      try {
        bands = typeof pred.bands === 'string' ? JSON.parse(pred.bands) : pred.bands
      } catch {
        bands = {}
      }
    }
    const highBand = Number(bands.high ?? bands.p75 ?? bands.median ?? 0) || 0
    const caseValue = cc?.valueStory?.median || cc?.valueStory?.high || highBand
    const claimType = a.claimType || ''
    let plaintiffContext: Record<string, any> = {}
    let facts: Record<string, any> = {}
    try {
      facts = typeof a.facts === 'string' ? JSON.parse(a.facts || '{}') : (a.facts || {})
      plaintiffContext = (facts?.plaintiffContext || {}) as Record<string, any>
    } catch {
      facts = {}
    }
    // The command center's overview reads the current insurance policy and the
    // attorney-approved demand, and refreshes after every save. The lead payload
    // was loaded once (often from the dashboard list), so it only fills in until
    // the overview arrives.
    const overview = cc?.caseOverview
    const insuranceRows = Array.isArray(a.insuranceDetails) ? a.insuranceDetails : []
    const defendant =
      facts?.defendant?.name ||
      facts?.defendant?.fullName ||
      facts?.liability?.defendantName ||
      facts?.liability?.atFaultParty ||
      facts?.incident?.defendantName ||
      facts?.incident?.otherDriverName ||
      facts?.product?.manufacturer ||
      facts?.product?.brand ||
      insuranceRows.find((d: any) => String(d?.insuredParty || '').toLowerCase() === 'defendant')?.insuredName ||
      null
    const leadPolicy =
      insuranceRows.find((d: any) => !d?.archivedAt && String(d?.insuredParty || '').toLowerCase() === 'defendant') ||
      insuranceRows.find((d: any) => !d?.archivedAt && String(d?.insuredParty || '').toLowerCase() !== 'client')
    const defendantCarrier = overview
      ? overview.defendantCarrier
      : leadPolicy?.carrierName || facts?.insurance?.defendant_carrier || facts?.insurance?.carrier || null
    const claimNumber = overview ? overview.claimNumber : leadPolicy?.claimNumber || null
    const adjusterName = overview ? overview.adjuster?.name ?? null : leadPolicy?.adjusterName || null
    const adjusterContact = overview?.adjuster ? [overview.adjuster.email, overview.adjuster.phone].filter(Boolean).join(' · ') || null : null
    const approvedDemand = overview?.approvedDemand ?? null
    const sentDemand = cc?.negotiationSummary?.latestDemand ?? null
    return {
      assessmentId: lead.assessmentId || a.id || null,
      caseName: resolveCaseName(a, 'Client'),
      customCaseName: a.caseName ?? null,
      // `contactOverride` is the server's own answer, fetched on load and
      // refreshed after an edit; the resolver is the same rule applied to the
      // lead payload for the moment before it arrives.
      client: contactOverride?.firstName
        ? joinClaimantName(contactOverride.firstName, contactOverride.lastName)
        : resolveClaimantContact({ user, facts }).fullName || 'Client',
      clientEmail: contactOverride?.email ?? resolveClaimantContact({ user, facts }).email ?? '',
      phone: contactOverride?.phone ?? resolveClaimantContact({ user, facts }).phone ?? '—',
      mailingAddress: formatMailingAddress(contactOverride),
      type: claimLabel(claimType),
      claimType,
      venue: [a.venueCounty, a.venueState].filter(Boolean).join(', ') || '—',
      stage: cc?.stage?.title || STATUS_LABEL[lead.status] || lead.status,
      caseValue,
      policyLimit: overview ? overview.policyLimit : cc?.coverageStory?.policyLimit ?? null,
      policyLimitConfirmed: Boolean(overview?.policyLimitConfirmed),
      demand: approvedDemand?.amount ?? sentDemand,
      demandLabel: approvedDemand ? 'Approved demand' : sentDemand != null ? 'Demand sent' : 'Demand',
      daysOpen: daysOpen(lead.submittedAt || a.createdAt),
      adjuster: adjusterName || 'Not yet assigned',
      adjusterContact,
      defendant: defendant || 'Not yet identified',
      defendantCarrier: defendantCarrier || 'Unknown',
      claimNumber: claimNumber || 'Not yet identified',
      evidenceFiles: (a.evidenceFiles || a.files || []) as any[],
      modeledValueLow: null,
      modeledValueHigh: null,
      painJournal: Array.isArray(facts?.painJournal) ? facts.painJournal : [],
    }
  }, [lead, cc, contactOverride])

  // Remember this case as "recently opened" once it resolves, so the Case
  // Workspace launcher can offer quick re-entry (Continue working / Recent).
  useEffect(() => {
    if (leadId && lead) recordRecentCase(leadId)
  }, [leadId, lead])

  // Drop the one-time ?accepted=1 flag from the URL once we've captured it, so a
  // page refresh or shared link doesn't resurface the congratulations banner.
  useEffect(() => {
    if (searchParams.get('accepted') !== '1') return
    const next = new URLSearchParams(searchParams)
    next.delete('accepted')
    setSearchParams(next, { replace: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const downloadCaseFile = useCallback(async () => {
    if (!leadId) return
    setCaseFileLoading(true)
    setCaseFileError(null)
    try {
      const blob = await downloadLeadCaseFile(leadId)
      const url = window.URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `case-file-${leadId}.zip`
      document.body.appendChild(link)
      link.click()
      link.remove()
      window.URL.revokeObjectURL(url)
    } catch (err: any) {
      setCaseFileError(err?.response?.data?.error || err?.message || 'Failed to download case file')
    } finally {
      setCaseFileLoading(false)
    }
  }, [leadId])

  if (!leadId) return <EmptyState message="No case selected." />

  return (
    <div className="space-y-4">
      <BackButton to={backTarget.to} label={backTarget.label} />

      {showCongrats && (
        <div className="relative flex items-start gap-3 rounded-2xl border border-emerald-200 bg-gradient-to-r from-emerald-50 to-teal-50 p-4 shadow-sm">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-600">
            <PartyPopper className="h-5 w-5" />
          </div>
          <div className="min-w-0 pr-6">
            <p className="text-sm font-semibold text-emerald-900">
              Congratulations. This case is now yours!
            </p>
            <p className="mt-0.5 text-sm text-emerald-800">
              You can now manage everything for this matter right here. Client details, documents,
              tasks, deadlines, and messages all live in this workspace.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowCongrats(false)}
            className="absolute right-3 top-3 rounded-full p-1 text-emerald-500 transition hover:bg-emerald-100 hover:text-emerald-700"
            aria-label="Dismiss"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {showScheduler && detail && (
        <ConsultSchedulerModal
          leadId={leadId}
          clientName={detail.client}
          clientFirstName={lead?.assessment?.user?.firstName}
          userId={lead?.assessment?.user?.id ?? null}
          assessmentId={detail.assessmentId}
          onClose={() => setShowScheduler(false)}
        />
      )}

      {loading ? (
        <EmptyState message="Loading case workspace…" />
      ) : error ? (
        <EmptyState message={error} />
      ) : notFound || !detail ? (
        <EmptyState message="This case isn't in your caseload." />
      ) : (
        <>
          {/* Header card — client, type/venue, stage pill, key metrics + contact row */}
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <CaseNameEditor
                  leadId={leadId}
                  displayName={detail.caseName}
                  customName={detail.customCaseName}
                  suggestion={suggestedCaseName(lead?.assessment)}
                  onSaved={({ caseName }) =>
                    setLead((prev: any) =>
                      prev ? { ...prev, assessment: { ...(prev.assessment || {}), caseName } } : prev,
                    )
                  }
                />
                <p className="mt-0.5 text-sm text-slate-500">
                  Case ID:{' '}
                  <span className="font-mono text-xs text-slate-700">
                    {lead?.assessment?.referenceCode || lead?.assessment?.reference_code || '—'}
                  </span>
                </p>
                <p className="mt-0.5 text-sm">
                  <span className="font-semibold text-slate-700">{detail.type}</span>
                  <span className="text-slate-400"> · {detail.venue}</span>
                  {/* Keep the client reachable by name once a caption replaced it above. */}
                  {detail.customCaseName && detail.client !== 'Client' && (
                    <span className="text-slate-400"> · {detail.client}</span>
                  )}
                </p>
              </div>
              <div className="flex flex-col items-end gap-2">
                <span className="inline-flex rounded-full bg-emerald-50 px-3 py-1 text-sm font-semibold text-emerald-700">
                  {detail.stage}
                </span>
                {(!isStaff || can('message')) && (
                  <button
                    type="button"
                    onClick={() => openChat()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-1.5 text-sm font-semibold text-white shadow-sm transition hover:bg-brand-700"
                  >
                    <MessageSquare className="h-4 w-4" />
                    Message client
                  </button>
                )}
                {!isStaff && <StartVideoCallButton leadId={leadId} />}
                {!isStaff && (
                  <button
                    type="button"
                    onClick={() => void downloadCaseFile()}
                    disabled={caseFileLoading}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm font-semibold text-slate-700 shadow-sm transition hover:bg-slate-50 disabled:cursor-wait disabled:opacity-60"
                  >
                    {caseFileLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                    {caseFileLoading ? 'Preparing ZIP…' : 'Download case ZIP'}
                  </button>
                )}
              </div>
            </div>
            {caseFileError && (
              <p role="alert" className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">
                {caseFileError}
              </p>
            )}

            <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
              <Metric label="Case value (median)" value={detail.caseValue ? money(detail.caseValue) : 'Pending valuation'} accent />
              <Metric
                label={detail.policyLimit != null && !detail.policyLimitConfirmed ? 'Policy limit (unconfirmed)' : 'Policy limit'}
                value={money(detail.policyLimit)}
              />
              <Metric label={detail.demandLabel} value={money(detail.demand)} />
              <Metric label="Days open" value={detail.daysOpen} />
            </div>

            <div className="mt-4 flex flex-wrap gap-x-6 gap-y-1 border-t border-slate-100 pt-3 text-sm text-slate-500">
              <span>
                Client: <span className="text-slate-700">{detail.client}</span> · {detail.phone}
                {can('manage') && (
                  <button
                    type="button"
                    onClick={() => setContactOpen(true)}
                    title="Correct the client's name, email, or phone"
                    className="ml-2 font-semibold text-brand-700 hover:text-brand-800"
                  >
                    Edit
                  </button>
                )}
              </span>
              <span>
                Mailing address:{' '}
                <span className={detail.mailingAddress ? 'text-slate-700' : 'text-amber-600'}>
                  {detail.mailingAddress || 'Not on file'}
                </span>
              </span>
              <span>
                Defendant: <span className="text-slate-700">{detail.defendant}</span>
              </span>
              <span>
                Defendant carrier: <span className="text-slate-700">{detail.defendantCarrier}</span>
              </span>
              <span>
                Claim #: <span className="text-slate-700">{detail.claimNumber}</span>
              </span>
              <span>
                Adjuster: <span className="text-slate-700">{detail.adjuster}</span>
                {detail.adjusterContact ? <span className="text-slate-400"> · {detail.adjusterContact}</span> : null}
              </span>
            </div>
            {contactNote ? (
              <p className="mt-3 rounded-md border border-brand-200 bg-brand-50 px-3 py-2 text-xs text-brand-800">
                {contactNote}
              </p>
            ) : null}
          </section>

          {contactOpen ? (
            <ClientContactDialog
                leadId={leadId}
                initial={
                  contactOverride ?? {
                    firstName: detail.client.split(' ')[0] ?? '',
                    lastName: detail.client.split(' ').slice(1).join(' '),
                    email: detail.clientEmail,
                    phone: detail.phone === '—' ? '' : detail.phone,
                    addressLine1: null,
                    addressLine2: null,
                    city: null,
                    state: null,
                    postalCode: null,
                  }
                }
                onClose={() => setContactOpen(false)}
                onSaved={(contact, loginEmailUnchanged) => {
                  setContactOverride(contact)
                  setContactNote(
                    loginEmailUnchanged
                      ? 'Contact details saved. The client still signs in with their original email, so only the case contact address changed.'
                      : 'Contact details saved. Document request texts will go to this number.',
                  )
                  setTimeout(() => setContactNote(null), 8000)
              }}
            />
          ) : null}

          {/* Tab strip: one button per group; a group's sections show as subtabs in the body */}
          <div data-tour="case-tabs" className="flex flex-wrap items-center gap-1.5 rounded-2xl border border-slate-200 bg-slate-50 p-1.5 shadow-sm">
            {visibleGroups.map((g) => {
              const active = g.id === activeGroup.id
              const TabIcon = GROUP_ICON[g.id] ?? TAB_META[g.sections[0]].icon
              const isTasks = g.id === 'tasks'
              const openTaskCount = isTasks
                ? tasks.filter((row) => !['done', 'completed', 'cancelled'].includes(String(row.status || '').toLowerCase())).length
                : 0
              return (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => openSection(g.sections[0])}
                  title={isTasks ? 'Tasks — primary work queue for this case' : g.sections.map((s) => SECTION_SUBTAB_LABEL[s] ?? s).join(' · ')}
                  aria-label={isTasks && openTaskCount ? `Tasks, ${openTaskCount} open` : g.label}
                  aria-current={active ? 'page' : undefined}
                  className={`group relative inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl px-3 py-1.5 text-[13px] font-medium transition-all duration-200 ${
                    active
                      ? isTasks
                        ? 'scale-[1.04] bg-gradient-to-b from-brand-500 to-brand-800 px-3.5 py-2 font-bold text-white shadow-lg shadow-brand-700/40 ring-2 ring-brand-300/80'
                        : 'scale-[1.03] bg-gradient-to-b from-brand-500 to-brand-700 font-semibold text-white shadow-md shadow-brand-700/30 ring-1 ring-inset ring-white/15'
                      : isTasks
                        ? 'bg-brand-50 font-semibold text-brand-800 ring-1 ring-inset ring-brand-300 hover:bg-brand-100 hover:shadow-sm'
                        : 'text-slate-500 hover:bg-brand-100 hover:text-brand-700 hover:shadow-sm hover:ring-1 hover:ring-inset hover:ring-brand-200'
                  }`}
                >
                  <TabIcon className={`h-4 w-4 shrink-0 transition-colors ${active ? 'text-white' : isTasks ? 'text-brand-600' : 'text-slate-400 group-hover:text-brand-600'}`} />
                  <span>{g.label}</span>
                  {isTasks && openTaskCount > 0 ? (
                    <span
                      className={`inline-flex min-w-[1.25rem] items-center justify-center rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none ${
                        active ? 'bg-white/20 text-white' : 'bg-brand-600 text-white'
                      }`}
                    >
                      {openTaskCount > 99 ? '99+' : openTaskCount}
                    </span>
                  ) : null}
                </button>
              )
            })}
          </div>

          {/* Tab body */}
          <section data-tour="case-section" className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
            {activeSubtabs.length > 1 ? (
              <nav aria-label={`${activeGroup.label} sections`} className="flex flex-wrap gap-1 border-b border-slate-100 bg-white px-4 pt-3">
                {activeSubtabs.map((s) => {
                  const on = s === tab
                  return (
                    <button
                      key={s}
                      type="button"
                      onClick={() => openSection(s)}
                      aria-current={on ? 'page' : undefined}
                      className={`-mb-px border-b-2 px-3 pb-2.5 pt-1 text-sm font-medium transition-colors ${
                        on ? 'border-brand-600 text-brand-700' : 'border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-800'
                      }`}
                    >
                      {SECTION_SUBTAB_LABEL[s] ?? s}
                    </button>
                  )
                })}
              </nav>
            ) : null}
            <header className="flex items-center gap-3 border-b border-slate-100 bg-slate-50/60 px-5 py-4">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-600">
                {(() => {
                  const HeaderIcon = TAB_META[tab].icon
                  return <HeaderIcon className="h-5 w-5" />
                })()}
              </span>
              <div className="min-w-0">
                <h2 className="text-sm font-semibold text-slate-900">{SECTION_SUBTAB_LABEL[tab] && activeSubtabs.length > 1 ? `${activeGroup.label} · ${SECTION_SUBTAB_LABEL[tab]}` : tab}</h2>
                <p className="text-xs text-slate-500">{TAB_META[tab].blurb}</p>
              </div>
            </header>
            <div className="p-5 sm:p-6">
              <StaffViewOnly
                locked={Boolean(isStaff && TAB_WRITE_ACTION[tab] && !can(TAB_WRITE_ACTION[tab]!.action))}
                what={TAB_WRITE_ACTION[tab]?.what ?? ''}
              >
                <WorkstreamPanel tab={tab} section={section} lead={lead} detail={detail} cc={cc} tasks={tasks} tasksError={tasksError} reloadTasks={reloadTasks} reloadCc={reloadCc} onOpenChat={openChat} onContactSaved={(contact) => setContactOverride(contact)} onAssessmentPatch={(patch) => setLead((prev: any) => (prev ? { ...prev, assessment: { ...(prev.assessment || {}), ...patch } } : prev))} />
              </StaffViewOnly>
            </div>
          </section>

          <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-500">
            The case workspace holds all privileged work product for this retained matter. A declined or expired
            marketplace match never reaches this surface.
          </p>

          <ChatDrawer
            key={chatSession}
            open={chatOpen}
            onClose={() => setChatOpen(false)}
            initialDraft={chatDraft}
            plaintiffName={detail.client}
            phone={detail.phone}
            email={detail.clientEmail}
            caseLabel={detail.type}
            venue={detail.venue}
            leadId={leadId}
            userId={lead?.assessment?.user?.id ?? null}
            assessmentId={detail.assessmentId}
          />
        </>
      )}
    </div>
  )
}

function WorkstreamPanel({
  tab,
  section,
  lead,
  detail,
  cc,
  tasks,
  tasksError,
  reloadTasks,
  reloadCc,
  onOpenChat,
  onContactSaved,
  onAssessmentPatch,
}: {
  tab: Tab
  section?: string
  lead: any
  detail: CaseDetailVM
  cc: CaseCommandCenter | null
  tasks: TaskRow[]
  tasksError?: string | null
  reloadTasks: () => Promise<void> | void
  reloadCc: () => Promise<void> | void
  onOpenChat: (draft?: string) => void
  onContactSaved: (contact: ClaimantContact) => void
  onAssessmentPatch?: (patch: { caseStage?: string | null; litigationStatus?: string | null; closedAt?: string | null }) => void
}) {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const heuristics = useHeuristics()
  const isStaff = getStoredRole() === 'staff'
  const { can } = useFirmAccess()
  const staffLacks = (action: FirmAction) => isStaff && !can(action)
  const fromSuffix = searchParams.get('from') ? `?from=${searchParams.get('from')}` : ''
  const [actionBusy, setActionBusy] = useState<string | null>(null)
  const [actionMsg, setActionMsg] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null)
  const [requestedDocKeys, setRequestedDocKeys] = useState<Set<string>>(new Set())
  const [timelineNewestFirst, setTimelineNewestFirst] = useState(true)

  const goToSection = (s: string) =>
    navigate(`/attorney-dashboard/cases/${lead.id}/${s}${s.includes('?') ? fromSuffix.replace('?', '&') : fromSuffix}`)

  // Fire a plaintiff-facing document request for the given labels (best-effort,
  // with inline success/error feedback). `keys` marks which missing-item rows to
  // grey out once requested.
  const requestDocs = async (
    labels: string[],
    message: string | undefined,
    busyId: string,
    keys: string[],
    channel: Channel = 'email',
  ) => {
    if (!labels.length) return
    setActionBusy(busyId)
    setActionMsg(null)
    try {
      if (channel === 'text') {
        const result = await textDocumentRequest(lead.id, { requestedDocs: labels, customMessage: message || undefined })
        if (result.outcome !== 'sent') throw { response: { data: { error: result.warning || 'The text could not be sent.' } } }
        setActionMsg({ tone: 'ok', text: `Texted the request to •••${result.phoneLast4 || '••••'}.` })
      } else {
        await createDocumentRequest(lead.id, { requestedDocs: labels, customMessage: message || undefined })
        setActionMsg(null)
      }
      setRequestedDocKeys((prev) => new Set([...prev, ...keys]))
    } catch (err: any) {
      setActionMsg({ tone: 'err', text: err?.response?.data?.error || 'Could not send the document request.' })
    } finally {
      setActionBusy(null)
    }
  }

  // Run the command center's recommended next best action.
  const runNextBestAction = async () => {
    const nba = cc?.nextBestAction
    if (!nba) return
    switch (nba.actionType) {
      case 'schedule_consult':
        navigate(`/attorney-dashboard/schedule-consult/${lead.id}?returnTo=${encodeURIComponent(`/attorney-dashboard/cases/${lead.id}/tasks`)}`)
        break
      case 'client_follow_up':
        onOpenChat(cc?.suggestedPlaintiffUpdate || '')
        break
      case 'prepare_demand':
        goToSection('demand')
        break
      case 'review_negotiation':
        goToSection('negotiation')
        break
      case 'request_documents': {
        const sug = cc?.suggestedDocumentRequest
        const docKeys = sug?.requestedDocs?.length
          ? sug.requestedDocs
          : (cc?.missingItems || []).map((m) => m.key)
        if (docKeys.length) await requestDocs(docKeys, sug?.customMessage, 'nba', (cc?.missingItems || []).map((m) => m.key))
        else goToSection('documents')
        break
      }
      default:
        goToSection('overview')
    }
  }
  if (tab === 'Client Info') {
    return <ClientInfoPanel leadId={lead.id} tasks={tasks} reloadTasks={reloadTasks} onSaved={onContactSaved} />
  }
  if (tab === 'Parties') {
    return <PartiesPanel leadId={lead.id} onChanged={() => void reloadCc()} />
  }

  if (tab === 'Notes') {
    return <CaseNotesPanel leadId={lead.id} />
  }

  if (tab === 'Documents') {
    return <DocumentsPanel lead={lead} detail={detail} section={section} />
  }

  if (tab === 'Medical') {
    return (
      <MedicalWorkspace
        leadId={lead.id}
        canEdit={!staffLacks('chronology')}
        onOpenSection={goToSection}
        treatment={(onChanged) => (
          <StaffViewOnly locked={staffLacks('chronology')} what="editing the medical chronology">
            <MedicalTimelinePanel leadId={lead.id} showFindings={false} onChanged={onChanged} />
          </StaffViewOnly>
        )}
        chronology={(reloadKey, onProvidersChanged) => (
          <MedicalPanel
            leadId={lead.id}
            cc={cc}
            onOpenSection={goToSection}
            reloadKey={reloadKey}
            onProvidersChanged={onProvidersChanged}
          />
        )}
        providerLetters={(reloadKey) => (
          <StaffViewOnly locked={staffLacks('request')} what="sending provider letters">
            <ProviderLettersPanel
              key={reloadKey}
              leadId={lead.id}
              onOpenSection={goToSection}
              openLetter={searchParams.get('letter') === '1'}
            />
          </StaffViewOnly>
        )}
        impact={
          <>
            <PlaintiffImpactJournalPanel entries={detail.painJournal || []} />
            <StaffViewOnly locked={staffLacks('chronology')} what="editing the daily-impact statement">
              <ImpactStatementPanel
                leadId={lead.id}
                journalCount={(detail.painJournal || []).length}
                onChanged={() => void reloadTasks()}
              />
            </StaffViewOnly>
          </>
        }
      />
    )
  }

  if (tab === 'Insurance') {
    return (
      <InsurancePanel
        leadId={lead.id}
        claimType={detail.claimType}
        onChanged={() => void reloadCc()}
        openLetter={searchParams.get('letter') === '1'}
        openRequest={searchParams.get('request') === '1'}
      />
    )
  }

  if (tab === 'Damages') {
    return <DamagesPanel leadId={lead.id} />
  }

  if (tab === 'Liability') {
    return <LiabilityPanel leadId={lead.id} onChanged={() => void reloadCc()} />
  }

  if (tab === 'Negotiation') {
    const n = cc?.negotiationSummary
    const median = cc?.valueStory?.median || detail.caseValue || 0
    const high = cc?.valueStory?.high || 0
    const policy = detail.policyLimit || 0

    // Empty state — negotiation hasn't opened until a demand is on file.
    if (!n || n.eventCount === 0) {
      return (
        <div className="space-y-4">
          <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
            <div className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-brand-50 text-brand-600">
              <Handshake className="h-6 w-6" />
            </div>
            <h3 className="mt-4 text-base font-semibold text-slate-900">Negotiation hasn’t opened yet</h3>
            <p className="mx-auto mt-1.5 max-w-md text-sm leading-relaxed text-slate-500">
              Offers and counters will track here once the demand package is sent to the carrier. Prepare and send the
              demand to start the negotiation clock.
            </p>
            <button
              type="button"
              onClick={() => goToSection('demand')}
              className="mt-5 inline-flex items-center gap-2 rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-brand-700"
            >
              <Send className="h-4 w-4" /> Prepare demand
            </button>
            {median > 0 || policy > 0 ? (
              <div className="mt-7 border-t border-slate-100 pt-5">
                <p className="mb-3 text-[11px] font-semibold uppercase tracking-wide text-slate-400">Negotiation targets</p>
                <div className="grid grid-cols-2 gap-3 text-left sm:grid-cols-3">
                  <Metric label="Case value (median)" value={money(median)} />
                  {high > 0 ? <Metric label="Upside (high)" value={money(high)} /> : null}
                  <Metric label="Policy limit" value={money(policy)} accent />
                </div>
              </div>
            ) : null}
          </div>
          <NegotiationLogPanel leadId={lead.id} clientName={detail.client} canManage={!staffLacks('manage')} onChanged={() => void reloadCc()} />
        </div>
      )
    }

    const demand = n.latestDemand ?? 0
    const offer = n.latestOffer ?? 0
    const gapClosedPct = demand > 0 && offer > 0 ? Math.round((offer / demand) * 100) : null
    const scaleMax = Math.max(demand, offer, policy, median) || 1
    const asPct = (v: number) => Math.max(0, Math.min(100, (v / scaleMax) * 100))

    return (
      <div className="space-y-4">
        <div className="rounded-2xl border border-brand-100 bg-brand-50/50 p-5">
          <div className="flex items-start gap-3">
            <div className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-white text-brand-600 shadow-sm">
              <Handshake className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-brand-600">Settlement posture</p>
              <p className="mt-0.5 text-sm font-medium text-slate-800">{n.posture || '—'}</p>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Metric label="Latest offer" value={money(offer)} />
          <Metric label="Latest demand" value={money(demand)} />
          <Metric label="Gap to demand" value={money(n.gapToDemand)} />
          <Metric label="Policy limit" value={money(policy)} accent />
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">Negotiation ladder</h3>
            {gapClosedPct != null ? (
              <span className="text-xs font-medium text-slate-500">Offer is {gapClosedPct}% of demand</span>
            ) : null}
          </div>
          <div className="relative mx-1 mb-8 mt-9 h-3 rounded-full bg-slate-100">
            <div
              className="absolute inset-y-0 left-0 rounded-full bg-gradient-to-r from-amber-400 to-amber-500"
              style={{ width: `${asPct(offer)}%` }}
            />
            {offer > 0 ? <LadderMarker pct={asPct(offer)} label="Offer" value={money(offer)} color="amber" align="bottom" /> : null}
            {demand > 0 ? <LadderMarker pct={asPct(demand)} label="Demand" value={money(demand)} color="brand" align="top" /> : null}
            {policy > 0 ? <LadderMarker pct={asPct(policy)} label="Policy" value={money(policy)} color="emerald" align="top" /> : null}
          </div>
        </div>

        <NegotiationLogPanel leadId={lead.id} clientName={detail.client} canManage={!staffLacks('manage')} onChanged={() => void reloadCc()} />

        {n.recommendedMove ? (
          <div className="flex items-start gap-2.5 rounded-xl border border-brand-100 bg-brand-50/60 px-4 py-3 text-sm leading-relaxed text-slate-700">
            <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-brand-500" />
            <div>
              <span className="font-semibold text-slate-900">Recommended move · </span>
              {n.recommendedMove}
            </div>
          </div>
        ) : null}
      </div>
    )
  }

  if (tab === 'Demand') {
    const n = cc?.negotiationSummary
    const v = cc?.valueStory
    const bm = cc?.medicalCostBenchmark
    const policy = detail.policyLimit || 0
    const median = v?.median || detail.caseValue || 0
    const low = v?.low || 0
    const high = v?.high || 0
    const readinessScore = Number(cc?.readiness?.score ?? 0)
    const blockers = cc?.missingItems || []
    const requestableBlockers = blockers.filter((b) => !BLOCKER_SECTIONS[b.key])
    const latestDemand = n?.latestDemand ?? 0
    const medSpecials = bm?.medCharges ?? bm?.benchmarkTypicalTotal ?? 0

    // The letter itself renders even with no valuation yet, since a case can be
    // worth drafting before the value model has anything to say.
    if (!v && latestDemand === 0 && median === 0) {
      return (
        <div className="space-y-4">
          <Note>Demand not started. A demand package is prepared once treatment stabilizes and evidence is complete.</Note>
          <DemandLetterWorkspace leadId={lead.id} clientName={detail.client} />
        </div>
      )
    }

    // Suggested opening demand: anchor above the modeled high to leave negotiating
    // room, rounded to a clean figure the attorney can defend.
    const anchor = Math.max(high, median * 1.4)
    const roundTo = anchor >= 100_000 ? 25_000 : anchor >= 25_000 ? 5_000 : 1_000
    const suggestedDemand = anchor > 0 ? Math.ceil(anchor / roundTo) * roundTo : 0
    const demandReady = readinessScore >= heuristics.readinessLabels.demandGateMin

    const rangeMax = Math.max(high, policy, median, latestDemand) || 1
    const rPct = (x: number) => Math.max(0, Math.min(100, (x / rangeMax) * 100))

    return (
      <div className="space-y-4">
        <DemandLetterWorkspace
          leadId={lead.id}
          clientName={detail.client}
          // Case readiness only until a letter exists; after that the Demand
          // Intelligence panel carries the one readiness score for the letter.
          intro={
        <div className={`flex items-start gap-3 rounded-2xl border p-4 ${demandReady ? 'border-emerald-200 bg-emerald-50/60' : 'border-amber-200 bg-amber-50/60'}`}>
          <div className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-white shadow-sm ${demandReady ? 'text-emerald-600' : 'text-amber-600'}`}>
            {demandReady ? <Check className="h-5 w-5" /> : <AlertTriangle className="h-5 w-5" />}
          </div>
          <div className="min-w-0">
            <p className={`text-sm font-semibold ${demandReady ? 'text-emerald-800' : 'text-amber-800'}`}>
              {demandReady ? 'Prepared for demand drafting' : 'Not yet prepared for a demand'}
            </p>
            <p className="mt-0.5 text-sm text-slate-600">
              {demandReady
                ? `Case preparation is ${readinessScore}%. Draft the package; release still requires a passing audit and attorney approval.`
                : `Case preparation is ${readinessScore}%. Close the ${blockers.length} item${blockers.length === 1 ? '' : 's'} below to strengthen the file before drafting.`}
            </p>
          </div>
        </div>
          }
          below={({ isSuper }) =>
            isSuper ? null : (
              <>

        {cc?.readiness ? (
          <MeterCard
            label="Case preparation"
            percent={readinessScore}
            caption={cc.readiness.label}
            barClass={readinessBar(readinessScore)}
            breakdown={cc.readiness.factors}
          />
        ) : null}

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h3 className="text-sm font-semibold text-slate-900">Valuation &amp; demand anchor</h3>
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Metric label="Medical specials" value={money(medSpecials)} />
            <Metric label="Case value (median)" value={money(median)} />
            <Metric label="Suggested opening demand" value={money(suggestedDemand)} accent />
            <Metric label="Policy limit" value={money(policy)} />
          </div>

          {high > 0 ? (
            <div className="relative mx-1 mb-9 mt-10 h-3 rounded-full bg-slate-100">
              <div
                className="absolute inset-y-0 rounded-full bg-brand-200"
                style={{ left: `${rPct(low)}%`, width: `${Math.max(2, rPct(high) - rPct(low))}%` }}
              />
              {low > 0 ? <LadderMarker pct={rPct(low)} label="Low" value={money(low)} color="brand" align="bottom" /> : null}
              {median > 0 ? <LadderMarker pct={rPct(median)} label="Median" value={money(median)} color="brand" align="top" /> : null}
              {high > 0 ? <LadderMarker pct={rPct(high)} label="High" value={money(high)} color="brand" align="bottom" /> : null}
              {policy > 0 ? <LadderMarker pct={rPct(policy)} label="Policy" value={money(policy)} color="emerald" align="top" /> : null}
              {latestDemand > 0 ? <LadderMarker pct={rPct(latestDemand)} label="Demanded" value={money(latestDemand)} color="amber" align="top" /> : null}
            </div>
          ) : null}

          {policy > 0 && high > policy ? (
            <div className="mt-2 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50/60 px-3 py-2 text-xs text-amber-800">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>Modeled value runs above the known policy limit. Build the demand with a policy-limits strategy and document the excess exposure.</span>
            </div>
          ) : null}
          {v?.detail ? <p className="mt-3 text-sm leading-relaxed text-slate-500">{v.detail}</p> : null}
        </div>
              </>
            )
          }
        />

        <div className="grid gap-3 sm:grid-cols-2">
          <StoryCard title="Liability" label={cc?.liabilityStory?.label} detail={cc?.liabilityStory?.detail} />
          <StoryCard title="Coverage" label={cc?.coverageStory?.label} detail={cc?.coverageStory?.detail} />
        </div>

        {actionMsg ? (
          <div
            className={`rounded-lg px-3 py-2 text-sm ${
              actionMsg.tone === 'err' ? 'bg-rose-50 text-rose-700' : 'bg-emerald-50 text-emerald-800'
            }`}
          >
            {actionMsg.text}
          </div>
        ) : null}

        {blockers.length ? (
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex items-center justify-between gap-3">
              <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Close before sending demand</h4>
              {requestableBlockers.length ? (
                <ChannelButton
                  label="Request all from client"
                  busy={actionBusy === 'all'}
                  busyLabel="Requesting…"
                  icon={Send}
                  onSend={(channel) =>
                    void requestDocs(
                      requestableBlockers.map((b) => b.label),
                      cc?.suggestedDocumentRequest?.customMessage,
                      'all',
                      requestableBlockers.map((b) => b.key),
                      channel,
                    )
                  }
                  disabled={actionBusy != null || requestableBlockers.every((b) => requestedDocKeys.has(b.key))}
                  title="Email or text the client a request for the documents they can send"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-brand-200 bg-brand-50 px-2.5 py-1 text-xs font-semibold text-brand-700 transition hover:bg-brand-100 disabled:opacity-50"
                />
              ) : null}
            </div>
            <ul className="mt-2.5 space-y-1.5">
              {blockers.map((m) => {
                const target = BLOCKER_SECTIONS[m.key]
                if (target) {
                  return (
                    <li key={m.key} className="flex items-center gap-2.5 text-sm">
                      <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded border border-slate-300 bg-slate-50" aria-hidden />
                      <span className="flex-1 truncate text-slate-700">{m.label}</span>
                      <PriorityBadge priority={m.priority} />
                      <button
                        type="button"
                        onClick={() => goToSection(target.section)}
                        title={`Open the ${target.tab} tab`}
                        className="inline-flex items-center rounded-md px-2 py-1 text-xs font-semibold text-brand-700 transition hover:bg-brand-50"
                      >
                        Open {target.tab}
                      </button>
                    </li>
                  )
                }
                const done = requestedDocKeys.has(m.key)
                const busy = actionBusy === `doc-${m.key}`
                return (
                  <li key={m.key} className="flex items-center gap-2.5 text-sm">
                    <span
                      className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                        done ? 'border-emerald-400 bg-emerald-50 text-emerald-600' : 'border-slate-300 bg-slate-50'
                      }`}
                      aria-hidden
                    >
                      {done ? '✓' : ''}
                    </span>
                    <span className={`flex-1 truncate ${done ? 'text-slate-400 line-through' : 'text-slate-700'}`}>{m.label}</span>
                    <PriorityBadge priority={m.priority} />
                    <ChannelButton
                      label={done ? 'Requested' : 'Request'}
                      busy={busy}
                      busyLabel="Requesting…"
                      icon={null}
                      onSend={(channel) =>
                        void requestDocs([m.label], cc?.suggestedDocumentRequest?.customMessage, `doc-${m.key}`, [m.key], channel)
                      }
                      disabled={done || actionBusy != null}
                      className="inline-flex items-center rounded-md px-2 py-1 text-xs font-semibold text-brand-700 transition hover:bg-brand-50 disabled:cursor-default disabled:text-slate-400 disabled:hover:bg-transparent"
                    />
                  </li>
                )
              })}
            </ul>
          </div>
        ) : (
          <div className="flex items-center gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50/60 px-4 py-3 text-sm text-emerald-800">
            <Check className="h-4 w-4 shrink-0" />
            All key records are in. No outstanding items blocking the demand.
          </div>
        )}

        {cc?.nextBestAction ? (
          <Note>
            <span className="font-medium text-slate-700">Next: </span>
            {cc.nextBestAction.title}
            {cc.nextBestAction.detail ? ` — ${cc.nextBestAction.detail}` : ''}
          </Note>
        ) : null}
      </div>
    )
  }

  if (tab === 'Timeline') {
    const a = lead?.assessment || {}
    const events: TimelineEvent[] = []
    const openedAt = lead?.submittedAt || a?.createdAt || null
    if (openedAt) events.push({ date: openedAt, title: 'Case submitted', detail: 'Intake completed and matter opened.', by: 'Client', category: 'intake' })
    const retainedAt = lead?.convertedAt || lead?.retainedAt
    if (lead?.status === 'retained' && retainedAt)
      events.push({ date: retainedAt, title: 'Representation active', detail: 'Retainer executed — matter retained.', by: 'Attorney', category: 'retainer' })
    if (lead?.lastContactAt) events.push({ date: lead.lastContactAt, title: 'Client contact made', by: 'Attorney', category: 'contact' })
    const treatedAt = cc?.treatmentMonitor?.latestTreatmentDate
    if (treatedAt) {
      const tm = cc!.treatmentMonitor
      const bits = [tm.providerCount ? `${tm.providerCount} provider${tm.providerCount === 1 ? '' : 's'}` : '', tm.chronologyCount ? `${tm.chronologyCount} visit${tm.chronologyCount === 1 ? '' : 's'}` : ''].filter(Boolean)
      events.push({ date: treatedAt, title: 'Latest treatment recorded', detail: bits.join(' · ') || undefined, by: 'Provider', category: 'treatment' })
    }
    const negotiatedAt = cc?.negotiationSummary?.latestEventDate
    if (negotiatedAt) {
      const ns = cc!.negotiationSummary
      const isDemand = ns.latestEventType === 'demand'
      events.push({
        date: negotiatedAt,
        title: isDemand ? `Demand sent · ${money(ns.latestDemand)}` : `Negotiation · ${ns.latestStatus || ns.latestEventType || 'update'}`,
        detail: !isDemand && ns.latestOffer != null ? `Carrier offer ${money(ns.latestOffer)}` : undefined,
        by: 'Carrier',
        category: isDemand ? 'demand' : 'negotiation',
      })
    }
    ;(a.evidenceFiles || []).forEach((f: any) => {
      if (f.createdAt) events.push({ date: f.createdAt, title: `Uploaded ${f.filename || 'document'}`, detail: f.category ? claimLabel(f.category) : undefined, by: 'Case team', category: 'evidence' })
    })
    if (!events.length) return <Note>No timeline events yet. Activity appears here as the case progresses.</Note>

    const times = events.map((e) => new Date(e.date).getTime()).filter((t) => !Number.isNaN(t))
    const firstAt = times.length ? new Date(Math.min(...times)) : null
    const lastAt = times.length ? new Date(Math.max(...times)) : null
    const sorted = [...events].sort((x, y) => {
      const dx = new Date(x.date).getTime()
      const dy = new Date(y.date).getTime()
      return timelineNewestFirst ? dy - dx : dx - dy
    })
    const usedCategories = Array.from(new Set(sorted.map((e) => e.category)))
    const monthKey = (d: string) => {
      const dt = new Date(d)
      return Number.isNaN(dt.getTime()) ? '' : `${dt.getFullYear()}-${dt.getMonth()}`
    }
    const monthLabel = (d: string) => {
      const dt = new Date(d)
      return Number.isNaN(dt.getTime()) ? '' : dt.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
    }

    return (
      <div className="space-y-4">
        {/* Stat header + legend */}
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-gradient-to-br from-white to-slate-50 shadow-sm">
          <div className="flex flex-wrap items-stretch justify-between gap-4 p-4">
            <div className="grid flex-1 grid-cols-3 gap-3">
              <TimelineStat icon={FileText} label="Opened" value={formatDate(firstAt?.toISOString())} sub={relativeTime(firstAt?.toISOString())} />
              <TimelineStat icon={Activity} label="Events" value={String(events.length)} sub={`${usedCategories.length} categories`} />
              <TimelineStat icon={Clock} label="Last activity" value={formatDate(lastAt?.toISOString())} sub={relativeTime(lastAt?.toISOString())} />
            </div>
            <button
              type="button"
              onClick={() => setTimelineNewestFirst((prev) => !prev)}
              className="inline-flex h-9 shrink-0 items-center gap-1.5 self-start rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-600 shadow-sm transition hover:bg-slate-50"
            >
              {timelineNewestFirst ? 'Newest first' : 'Oldest first'}
              <ChevronDown className={`h-3.5 w-3.5 transition-transform ${timelineNewestFirst ? '' : 'rotate-180'}`} />
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-slate-100 bg-white/60 px-4 py-2.5">
            {usedCategories.map((c) => {
              const cat = TIMELINE_CATEGORY[c]
              const CIcon = cat.Icon
              return (
                <span key={c} className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-500">
                  <span className={`grid h-4 w-4 place-items-center rounded-full ${cat.wrap}`}>
                    <CIcon className="h-2.5 w-2.5" />
                  </span>
                  {cat.label}
                </span>
              )
            })}
          </div>
        </div>

        {/* Rail */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="relative">
            <span className="absolute bottom-2 left-4 top-2 w-px bg-gradient-to-b from-slate-200 via-slate-200 to-transparent" aria-hidden />
            <ul className="space-y-3">
              {sorted.map((e, i) => {
                const cat = TIMELINE_CATEGORY[e.category] || TIMELINE_CATEGORY.evidence
                const CatIcon = cat.Icon
                const showMonth = i === 0 || monthKey(sorted[i - 1].date) !== monthKey(e.date)
                return (
                  <Fragment key={`${e.category}-${e.date}-${i}`}>
                    {showMonth ? (
                      <li className="relative flex items-center gap-3 pt-1">
                        <span className="z-10 ml-[10px] h-3 w-3 rounded-full bg-slate-300 ring-4 ring-white" aria-hidden />
                        <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">{monthLabel(e.date)}</span>
                      </li>
                    ) : null}
                    <li className="relative flex items-stretch gap-3">
                      <span className={`z-10 grid h-8 w-8 shrink-0 place-items-center rounded-full ring-4 ring-white ${cat.wrap} shadow-sm`}>
                        <CatIcon className="h-4 w-4" />
                      </span>
                      <div className={`group flex-1 rounded-xl border border-l-4 border-slate-200 bg-white px-4 py-3 shadow-sm transition hover:shadow-md ${cat.accent}`}>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${cat.chip}`}>{cat.label}</span>
                          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-500">{relativeTime(e.date)}</span>
                        </div>
                        <p className="mt-1.5 text-sm font-semibold text-slate-900">{e.title}</p>
                        {e.detail ? <p className="mt-0.5 text-sm text-slate-500">{e.detail}</p> : null}
                        <p className="mt-1.5 text-xs text-slate-400">
                          {formatDate(e.date)} · {e.by}
                        </p>
                      </div>
                    </li>
                  </Fragment>
                )
              })}
            </ul>
          </div>
        </div>
      </div>
    )
  }

  if (tab === 'Workflow') {
    return <CaseWorkflowPanel leadId={lead.id} canManage={!staffLacks('manage')} />
  }

  if (tab === 'Time') {
    return <CaseTimePanel leadId={lead.id} />
  }

  if (tab === 'Billing') {
    return <CaseBillingPanel leadId={lead.id} />
  }

  if (tab === 'Referrals') {
    return <CaseReferralsPanel leadId={lead.id} />
  }

  if (tab === 'Settlement') {
    return (
      <div className="space-y-4">
        <CaseLifecycleControls
          leadId={lead.id}
          caseStage={lead?.assessment?.caseStage ?? null}
          litigationStatus={lead?.assessment?.litigationStatus ?? null}
          closedAt={lead?.assessment?.closedAt ?? null}
          onLocalUpdate={onAssessmentPatch}
        />
        <SettlementPanel leadId={lead.id} />
      </div>
    )
  }

  if (tab === 'Tasks') {
    return (
      <div className="space-y-3">
        {tasksError ? (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            <span>{tasksError}</span>
            <button type="button" className="font-semibold underline" onClick={() => void reloadTasks()}>
              Try again
            </button>
          </div>
        ) : null}
        <TasksPanel
          leadId={lead.id}
          tasks={tasks}
          reload={reloadTasks}
          caseLabel={`${detail.client} · ${detail.type}`}
          canManage={!staffLacks('manage')}
          isAttorney={!isStaff}
          userId={getStoredUser<{ id?: string }>('user')?.id ?? null}
        />
      </div>
    )
  }

  if (tab === 'AI Copilot') {
    return (
      <CaseCopilotPanel
        leadId={lead.id}
        cc={cc}
        onGoSection={(s) => goToSection(s)}
      />
    )
  }

  if (tab === 'Rose') {
    return (
      <CaseRosePanel
        leadId={lead.id}
        tasks={tasks}
        reloadTasks={reloadTasks}
        onGoTasks={() => goToSection('tasks')}
      />
    )
  }

  // Overview — a case-at-a-glance summary built from the command center (cc).
  {
    const n = cc?.negotiationSummary

    return (
      <div className="space-y-4">
        {/* AI Case Intelligence — Summary first so attorneys see the case at a glance */}
        <CaseIntelligencePanel leadId={lead.id} onUpdated={() => void reloadCc()} onGoSection={goToSection} />
        {!isStaff && <AttorneyPredictionReviewPanel leadId={lead.id} />}
        <CaseHealthCard leadId={lead.id} canSave={!isStaff || can('manage')} />

        {actionMsg ? (
          <div
            className={`rounded-lg px-3 py-2 text-sm ${
              actionMsg.tone === 'err' ? 'bg-rose-50 text-rose-700' : 'bg-emerald-50 text-emerald-800'
            }`}
          >
            {actionMsg.text}
          </div>
        ) : null}

        {n && n.latestOffer != null ? (
          <OverviewCollapsible title="Negotiation">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <Metric label="Latest offer" value={money(n.latestOffer)} />
              {n.gapToDemand != null ? <Metric label="Gap to demand" value={money(n.gapToDemand)} /> : null}
              <Metric label="Adjuster" value={detail.adjuster} />
            </div>
          </OverviewCollapsible>
        ) : null}

      </div>
    )
  }
}

const UPLOAD_CATEGORIES = [
  { id: 'medical_records', label: 'Medical records' },
  { id: 'police_report', label: 'Police report' },
  { id: 'bills', label: 'Bills' },
  { id: 'photos', label: 'Photos' },
  { id: 'wage_loss', label: 'Wage loss' },
  { id: 'insurance', label: 'Insurance / dec page' },
  { id: 'correspondence', label: 'Correspondence' },
  { id: 'agreements', label: 'Agreements' },
  { id: 'other', label: 'Other' },
]

const KNOWN_CATEGORY_IDS = new Set(UPLOAD_CATEGORIES.map((c) => c.id))

// Raw evidence `category` values vary across the upload paths (client inline
// uploader, attorney upload, document-request fulfillment), e.g. wage_verification,
// insurance_letters, dec_page, medical, injury_photos. Fold those synonyms into the
// eight canonical buckets so the filter dropdown, counts, and grouping never "miss"
// a file whose stored category is just a spelling variant (CP: attorney evidence
// category missing). Unknown categories are kept as-is so they still show up as
// their own selectable option instead of silently disappearing.
const EVIDENCE_CATEGORY_ALIASES: Record<string, string> = {
  medical: 'medical_records',
  medical_record: 'medical_records',
  medical_records: 'medical_records',
  records: 'medical_records',
  prior_treatment: 'medical_records',
  prior_medical: 'medical_records',
  prior_records: 'medical_records',
  medical_bills: 'bills',
  medical_bill: 'bills',
  bill: 'bills',
  invoice: 'bills',
  police: 'police_report',
  incident_report: 'police_report',
  injury: 'photos',
  injuries: 'photos',
  injury_photos: 'photos',
  photo: 'photos',
  property_damage: 'photos',
  damage_photos: 'photos',
  product: 'photos',
  product_photos: 'photos',
  product_evidence: 'photos',
  wage: 'wage_loss',
  wages: 'wage_loss',
  wage_verification: 'wage_loss',
  lost_wages: 'wage_loss',
  income_loss: 'wage_loss',
  insurance_letters: 'insurance',
  insurance_letter: 'insurance',
  insurance_card: 'insurance',
  insurance_info: 'insurance',
  insurance_policy: 'insurance',
  dec_page: 'insurance',
  declarations: 'insurance',
  carrier_letters: 'correspondence',
  correspondance: 'correspondence',
  email: 'correspondence',
  letter: 'correspondence',
  letters: 'correspondence',
}

function canonicalEvidenceCategory(raw?: string | null): string {
  const key = String(raw || '').trim().toLowerCase()
  if (!key) return 'other'
  if (KNOWN_CATEGORY_IDS.has(key)) return key
  return EVIDENCE_CATEGORY_ALIASES[key] || key
}

/** Executed retainers and authorizations: the signed record, not evidence. */
function isAgreementDoc(doc: any): boolean {
  return (
    doc?.uploadMethod === 'esign' ||
    doc?.subcategory === 'signed_agreement' ||
    doc?.subcategory === 'signed_authorization' ||
    canonicalEvidenceCategory(doc?.category) === 'agreements'
  )
}

/** A file's bucket. Signed agreements filed before Agreements existed sit under "other". */
function docCategory(doc: any): string {
  return isAgreementDoc(doc) ? 'agreements' : canonicalEvidenceCategory(doc?.category)
}

function evidenceCategoryLabel(doc: any): string {
  const id = docCategory(doc)
  return UPLOAD_CATEGORIES.find((c) => c.id === id)?.label || id.replace(/_/g, ' ')
}

// Upload guardrails enforced client-side before we hit the API.
const MAX_UPLOAD_MB = 25
const ACCEPTED_EXTENSIONS = ['pdf', 'doc', 'docx', 'jpg', 'jpeg', 'png', 'gif', 'webp', 'txt']

function fileExt(name: string) {
  const parts = (name || '').split('.')
  return parts.length > 1 ? parts.pop()!.toLowerCase() : ''
}

// Best-effort audit "source" for an evidence file, derived from the upload method
// and provenance metadata (attorney uploads use the file picker; client portal
// uploads come through drag/drop or camera).
function evidenceSource(doc: any): { label: string; tone: Tone } {
  const method = String(doc.uploadMethod || '').toLowerCase()
  const prov = String(doc.provenanceSource || doc.provenanceActor || '').toLowerCase()
  if (method === 'file_picker' || prov.includes('attorney') || prov.includes('firm') || prov.includes('paralegal')) {
    return { label: 'By attorney', tone: 'info' }
  }
  if (method === 'camera') return { label: 'Client photo', tone: 'neutral' }
  if (method === 'drag_drop' || prov.includes('client') || prov.includes('plaintiff') || prov.includes('portal')) {
    return { label: 'Client upload', tone: 'neutral' }
  }
  return { label: 'Uploaded', tone: 'neutral' }
}

function parseHighlights(raw: any): string[] {
  if (!raw) return []
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
    if (Array.isArray(parsed)) {
      return parsed
        .map((h) => (typeof h === 'string' ? h : h?.text || h?.snippet || ''))
        .filter(Boolean)
    }
  } catch {
    if (typeof raw === 'string' && raw.trim()) return [raw.trim()]
  }
  return []
}

// `id` is the canonical key persisted on the request. Sending the label instead
// meant no uploaded evidence category ever matched it, so the request stayed
// stuck on "pending" and the plaintiff saw a raw label (CP-330, CP-318).
const REQUESTABLE_DOCS: { id: string; label: string }[] = [
  { id: 'medical_records', label: 'Medical records' },
  { id: 'bills', label: 'Medical bills' },
  { id: 'police_report', label: 'Police / incident report' },
  { id: 'injury_photos', label: 'Photos of injuries' },
  { id: 'photos', label: 'Photos of property damage' },
  { id: 'insurance', label: 'Insurance information' },
  { id: 'wage_loss', label: 'Wage-loss documentation' },
  { id: 'prior_treatment', label: 'Prior treatment records' },
]

// Demand blockers that are the firm's own work in a case tab, not something the
// client can send. "Request" on these emailed the client a document request.
const BLOCKER_SECTIONS: Record<string, { section: string; tab: string }> = {
  defendant_carrier: { section: 'insurance', tab: 'Insurance' },
  defendant_policy_limits: { section: 'insurance', tab: 'Insurance' },
  coverage_unconfirmed: { section: 'insurance', tab: 'Insurance' },
  claim_not_opened: { section: 'insurance', tab: 'Insurance' },
  defendant_identity: { section: 'liability', tab: 'Liability' },
  liability_evidence: { section: 'liability', tab: 'Liability' },
  comparative_negligence_theory: { section: 'liability', tab: 'Liability' },
  witness_statements: { section: 'liability', tab: 'Liability' },
  damages_ledger_empty: { section: 'damages', tab: 'Damages' },
  medical_specials_missing: { section: 'damages', tab: 'Damages' },
}

// Keys other surfaces put on a request (Dec Page flow, AI suggestions) that the
// picker above does not offer.
const OTHER_REQUEST_LABELS: Record<string, string> = {
  dec_page: 'Insurance declarations (Dec) page',
  hipaa: 'HIPAA authorization',
  product_preservation: 'Product preservation confirmation',
  other: 'Other documents',
}

const CUSTOM_REQUEST_PREFIX = 'custom:'

function labelRequestedDoc(idOrLabel: string): string {
  if (idOrLabel.toLowerCase().startsWith(CUSTOM_REQUEST_PREFIX)) return idOrLabel.slice(CUSTOM_REQUEST_PREFIX.length)
  const hit = REQUESTABLE_DOCS.find((d) => d.id === idOrLabel || d.label === idOrLabel)
  return hit?.label || OTHER_REQUEST_LABELS[idOrLabel] || idOrLabel.replace(/_/g, ' ')
}

function evidenceExtractedTotal(doc: any): number | null {
  const row = Array.isArray(doc?.extractedData) ? doc.extractedData[0] : doc?.extractedData
  const n = Number(row?.totalAmount)
  return Number.isFinite(n) && n > 0 ? n : null
}

function damagesPayloadForEvidence(doc: any): {
  category: string
  billingStatus?: string
  description: string
  amount: number
  notes: string
  source: 'evidence'
} | null {
  const amount = evidenceExtractedTotal(doc)
  if (amount == null) return null
  const cat = String(doc.category || '').toLowerCase()
  const sub = String(doc.subcategory || '').toLowerCase()
  const name = String(doc.originalName || doc.filename || 'Evidence file')
  if (cat === 'bills' || sub === 'medical_bill' || cat === 'medical_records') {
    return {
      category: 'medical',
      billingStatus: 'billed',
      description: name,
      amount,
      notes: `From evidence ${doc.id}`,
      source: 'evidence',
    }
  }
  if (cat === 'wage_loss' || cat === 'wage_verification' || sub.includes('wage')) {
    return {
      category: 'lost_wages',
      description: name,
      amount,
      notes: `From evidence ${doc.id}`,
      source: 'evidence',
    }
  }
  // Any other file with an OCR total can still seed the ledger; attorney can edit category on Damages.
  return {
    category: 'other',
    description: name,
    amount,
    notes: `From evidence ${doc.id}`,
    source: 'evidence',
  }
}

function moneyShort(n: number): string {
  if (!Number.isFinite(n)) return '$0'
  return n >= 1000 ? `$${Math.round(n).toLocaleString()}` : `$${Math.round(n * 100) / 100}`
}

// The core documents a well-prepared PI file is expected to carry. Drives the
// evidence-coverage strip: present categories show a check, missing ones offer a
// one-click "request from client". `req` is a canonical REQUESTABLE_DOCS id.
const COVERAGE_CHECKLIST = [
  { id: 'medical_records', label: 'Medical records', req: 'medical_records' },
  { id: 'bills', label: 'Bills', req: 'bills' },
  { id: 'police_report', label: 'Police report', req: 'police_report' },
  { id: 'photos', label: 'Photos', req: 'injury_photos' },
]

// Case-specific records the attorney can add to coverage. Adding one asks the
// client for it; the chip then tracks it until a file in that category arrives.
const OPTIONAL_COVERAGE = [
  { id: 'wage_loss', label: 'Wage loss', req: 'wage_loss' },
  { id: 'insurance', label: 'Insurance', req: 'insurance' },
]

// Requestable records that file under a broader category (prior treatment lands
// in medical records), so their chip shows only while the request is open.
const REQUEST_ONLY_COVERAGE = [
  { id: 'prior_treatment', label: 'Prior treatment records', req: 'prior_treatment' },
  { id: 'property_photos', label: 'Property damage photos', req: 'photos' },
]

// The two buckets the API withholds until the HIPAA authorization is signed.
// Absent from the file list does not mean the client never sent them, so these
// cannot offer "request from client" the way the other categories do.
const HIPAA_GATED_COVERAGE_IDS = new Set(['medical_records', 'bills'])

const STATUS_BADGE: Record<Tone, string> = {
  neutral: 'bg-slate-100 text-slate-600',
  info: 'bg-brand-50 text-brand-700',
  success: 'bg-emerald-50 text-emerald-700',
  warning: 'bg-amber-50 text-amber-700',
  danger: 'bg-rose-50 text-rose-700',
}

function formatSize(bytes?: number) {
  if (!bytes) return ''
  const k = 1024
  const sizes = ['B', 'KB', 'MB', 'GB']
  const i = Math.floor(Math.log(bytes) / Math.log(k))
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`
}

type MedicalTimelineEvent = {
  id: string
  date: string | null
  label: string
  source: 'incident' | 'treatment' | 'evidence' | 'medical_record' | string
  details?: string
  provider?: string
  amount?: number
  sourceFileId?: string
  sourceFileName?: string
  extractionConfidence?: 'documented' | 'estimated' | 'needs_review'
}

const CONFIDENCE_BADGE: Record<string, { label: string; cls: string }> = {
  documented: { label: 'Documented', cls: 'bg-emerald-50 text-emerald-700 ring-emerald-200' },
  estimated: { label: 'Estimated', cls: 'bg-amber-50 text-amber-700 ring-amber-200' },
  needs_review: { label: 'Needs review', cls: 'bg-rose-50 text-rose-700 ring-rose-200' },
}

const TIMELINE_SOURCE_ICON: Record<string, ComponentType<{ className?: string }>> = {
  incident: AlertTriangle,
  treatment: Stethoscope,
  medical_record: FileText,
  evidence: FolderOpen,
}

function gapTone(gapDays: number): { cls: string; label: string } {
  if (gapDays >= 90) return { cls: 'border-rose-200 bg-rose-50 text-rose-700', label: 'High causation risk' }
  if (gapDays >= 45) return { cls: 'border-amber-200 bg-amber-50 text-amber-700', label: 'Moderate risk' }
  return { cls: 'border-slate-200 bg-slate-50 text-slate-600', label: 'Minor gap' }
}

function daysBetween(a?: string | null, b?: string | null): number | null {
  if (!a || !b) return null
  const t1 = Date.parse(a)
  const t2 = Date.parse(b)
  if (Number.isNaN(t1) || Number.isNaN(t2)) return null
  return Math.max(0, Math.round(Math.abs(t2 - t1) / 86400000))
}

/** Section header with an icon, used across the medical workspace. */
function MedSection({ icon: Icon, title, count }: { icon: ComponentType<{ className?: string }>; title: string; count?: number }) {
  return (
    <div className="flex items-center gap-2">
      <Icon className="h-4 w-4 text-brand-600" />
      <h4 className="text-sm font-semibold text-slate-800">{title}</h4>
      {typeof count === 'number' ? (
        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-500">{count}</span>
      ) : null}
    </div>
  )
}

/** Chip row for coded clinical data (diagnoses, procedures, meds, imaging, surgeries). */
function ChipGroup({
  icon,
  title,
  items,
  tone = 'slate',
}: {
  icon: ComponentType<{ className?: string }>
  title: string
  items: string[]
  tone?: 'slate' | 'brand' | 'violet' | 'sky'
}) {
  if (!items.length) return null
  const toneCls: Record<string, string> = {
    slate: 'bg-slate-50 text-slate-700 ring-slate-200',
    brand: 'bg-brand-50 text-brand-700 ring-brand-200',
    violet: 'bg-violet-50 text-violet-700 ring-violet-200',
    sky: 'bg-sky-50 text-sky-700 ring-sky-200',
  }
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4">
      <MedSection icon={icon} title={title} count={items.length} />
      <div className="mt-3 flex flex-wrap gap-1.5">
        {items.map((it, i) => (
          <span
            key={`${it}-${i}`}
            className={`rounded-full px-2.5 py-1 text-xs font-medium ring-1 ring-inset ${toneCls[tone]}`}
          >
            {it}
          </span>
        ))}
      </div>
    </div>
  )
}

/**
 * Rich clinical workspace for a retained matter. Pulls the full medical
 * chronology summary (diagnoses, procedures, imaging, surgeries, medications,
 * billed total, treatment gaps, and a documented timeline with source files) so
 * the attorney can build the damages story without leaving the case file.
 */
const TIMELINE_COLLAPSED_KEY = 'caseMedical.timelineCollapsed'

function sameProviderName(a: string | null | undefined, b: string | null | undefined) {
  const norm = (s: string | null | undefined) => (s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
  const x = norm(a)
  const y = norm(b)
  return Boolean(x && y) && (x === y || x.includes(y) || y.includes(x))
}

/** What the records show for one provider: visits, codes, charges and the documents they came from. */
function ProviderDetail({
  leadId,
  name,
  events,
  confirmedCount,
  onClose,
  onOpenSection,
  onProviderAdded,
}: {
  leadId: string
  name: string
  events: MedicalTimelineEvent[]
  confirmedCount: number
  onClose: () => void
  onOpenSection: (section: string) => void
  onProviderAdded?: () => void
}) {
  const [adding, setAdding] = useState(false)
  const [added, setAdded] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const dated = events.filter((e) => e.date).map((e) => String(e.date).slice(0, 10)).sort()
  const charges = events.reduce((s, e) => s + (typeof e.amount === 'number' ? e.amount : 0), 0)
  const files = [...new Map(events.filter((e) => e.sourceFileName).map((e) => [e.sourceFileId || e.sourceFileName, e.sourceFileName!])).values()]

  const addToLetters = async () => {
    setAdding(true)
    setError(null)
    try {
      await saveLeadProviderContact(leadId, { name })
      setAdded(true)
      onProviderAdded?.()
    } catch (err: any) {
      setError(err?.response?.data?.error || 'Could not add the provider.')
    } finally {
      setAdding(false)
    }
  }

  return (
    <div className="mt-4 rounded-xl border border-brand-100 bg-brand-50/30 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-slate-900">{name}</p>
          <p className="mt-0.5 text-xs">
            {confirmedCount > 0 ? (
              <span className="font-medium text-emerald-700">
                {confirmedCount} confirmed visit{confirmedCount === 1 ? '' : 's'} on the timeline
              </span>
            ) : (
              <span className="font-medium text-amber-700">Not confirmed: no visits with this provider on the timeline yet</span>
            )}
          </p>
        </div>
        <button type="button" onClick={onClose} className="rounded p-1 text-slate-400 hover:bg-white hover:text-slate-600" aria-label="Close provider details">
          <X className="h-4 w-4" />
        </button>
      </div>

      <dl className="mt-3 grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
        <div>
          <dt className="text-slate-500">Visits found</dt>
          <dd className="mt-0.5 font-semibold text-slate-800">{events.length}</dd>
        </div>
        <div>
          <dt className="text-slate-500">First visit</dt>
          <dd className="mt-0.5 font-semibold text-slate-800">{formatDate(dated[0] || null)}</dd>
        </div>
        <div>
          <dt className="text-slate-500">Last visit</dt>
          <dd className="mt-0.5 font-semibold text-slate-800">{formatDate(dated[dated.length - 1] || null)}</dd>
        </div>
        <div>
          <dt className="text-slate-500">Charges read (unverified)</dt>
          <dd className="mt-0.5 font-semibold text-slate-800">{charges > 0 ? money(charges) : '—'}</dd>
        </div>
      </dl>

      {events.length ? (
        <ul className="mt-3 divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white">
          {events.map((ev, i) => (
            <li key={ev.id || i} className="flex items-start justify-between gap-3 px-3 py-2 text-sm">
              <div className="min-w-0">
                <p className="font-medium text-slate-800">
                  {formatDate(ev.date)} · {ev.label}
                </p>
                {ev.details ? <p className="mt-0.5 text-xs text-slate-500">{ev.details}</p> : null}
                {ev.sourceFileName ? (
                  <button
                    type="button"
                    onClick={() => onOpenSection('documents')}
                    className="mt-0.5 inline-flex items-center gap-1 text-[11px] font-medium text-brand-600 hover:text-brand-700"
                  >
                    <FileText className="h-3 w-3" /> {ev.sourceFileName}
                  </button>
                ) : null}
              </div>
              {ev.amount ? <span className="shrink-0 font-semibold tabular-nums text-slate-800">{money(ev.amount)}</span> : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-3 text-xs text-slate-500">
          This provider is named in the records{files.length ? '' : ' or intake answers'}, but no dated visit was read for them.
        </p>
      )}

      {error ? <p className="mt-2 text-xs text-rose-700">{error}</p> : null}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {added ? (
          <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
            <Check className="h-3.5 w-3.5" /> Added to letters of representation below
          </span>
        ) : (
          <button
            type="button"
            onClick={() => void addToLetters()}
            disabled={adding}
            className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-700 disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" /> {adding ? 'Adding…' : 'Add to letters of representation'}
          </button>
        )}
        <span className="text-[11px] text-slate-500">
          Confirm visits in "Visits found in the records" above to put them on the treatment timeline.
        </span>
      </div>
    </div>
  )
}

function MedicalPanel({
  leadId,
  cc,
  onOpenSection,
  reloadKey = 0,
  onProvidersChanged,
}: {
  leadId: string
  cc: CaseCommandCenter | null
  onOpenSection: (section: string) => void
  reloadKey?: number
  onProvidersChanged?: () => void
}) {
  const [summary, setSummary] = useState<MedicalChronologySummary | null>(null)
  const [selectedProvider, setSelectedProvider] = useState<string | null>(null)
  const [searchParams, setSearchParams] = useSearchParams()
  const providersRef = useRef<HTMLDivElement>(null)
  const timelineRef = useRef<HTMLDivElement>(null)
  const gapsRef = useRef<HTMLDivElement>(null)
  const jumpTo = (ref: { current: HTMLElement | null }) =>
    window.setTimeout(() => ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0)
  const [confirmed, setConfirmed] = useState<Array<{ date: string | null; provider: string }>>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [timelineOpen, setTimelineOpen] = useState(() => {
    try {
      return localStorage.getItem(TIMELINE_COLLAPSED_KEY) !== '1'
    } catch {
      return true
    }
  })
  const toggleTimeline = () => {
    setTimelineOpen((open) => {
      try {
        localStorage.setItem(TIMELINE_COLLAPSED_KEY, open ? '1' : '0')
      } catch {
        /* storage unavailable: the toggle still works for this visit */
      }
      return !open
    })
  }
  const showTimeline = () => {
    if (!timelineOpen) toggleTimeline()
    jumpTo(timelineRef)
  }

  const load = () => {
    setLoading(true)
    setError(null)
    getLeadMedicalChronologySummary(leadId)
      .then((s) => setSummary(s))
      .catch(() => setError('Could not load the medical chronology.'))
      .finally(() => setLoading(false))
  }

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    getLeadMedicalChronologySummary(leadId)
      .then((s) => {
        if (!cancelled) setSummary(s)
      })
      .catch(() => {
        if (!cancelled) setError('Could not load the medical chronology.')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    getLeadMedicalTimeline(leadId)
      .then((res) => {
        if (cancelled) return
        const entries = (res.timeline?.entries || []) as Array<{ startDate: string | null; provider: string; isFuture: boolean }>
        setConfirmed(entries.filter((e) => !e.isFuture).map((e) => ({ date: e.startDate, provider: e.provider })))
      })
      .catch(() => {
        /* confirmation tags are optional */
      })
    return () => {
      cancelled = true
    }
  }, [leadId, reloadKey])

  const isConfirmedEvent = (ev: MedicalTimelineEvent) => {
    if (!ev.date) return false
    const day = String(ev.date).slice(0, 10)
    const firstWord = (ev.provider || '').toLowerCase().split(/\s+/)[0] || ''
    return confirmed.some(
      (c) => c.date?.slice(0, 10) === day && (!firstWord || c.provider.toLowerCase().includes(firstWord)),
    )
  }

  const tm = cc?.treatmentMonitor
  const bench = cc?.medicalCostBenchmark

  const providerCount = summary?.providers.length ?? tm?.providerCount ?? 0
  const eventCount = summary?.eventCount ?? tm?.chronologyCount ?? 0
  const providers = summary?.providers?.length ? summary.providers : tm?.providers ?? []
  const billed = summary?.billedTotal ?? 0
  const firstDate = summary?.firstTreatmentDate ?? null
  const lastDate = summary?.lastTreatmentDate ?? null
  const spanDays = daysBetween(firstDate, lastDate)
  const gaps = summary?.treatmentGaps ?? []
  const largestGap = gaps.reduce((m, g) => Math.max(m, g.gapDays || 0), tm?.largestGapDays ?? 0)
  const timeline = (summary?.timeline ?? []) as MedicalTimelineEvent[]

  const hasAnything = eventCount > 0 || providerCount > 0 || (summary && summary.eventCount > 0)

  if (loading) {
    return (
      <div className="flex items-center gap-2 text-sm text-slate-500">
        <RefreshCw className="h-4 w-4 animate-spin" /> Loading medical chronology…
      </div>
    )
  }

  if (!hasAnything) {
    return (
      <div className="space-y-3">
        {error ? (
          <Note>
            {error}{' '}
            <button onClick={load} className="font-medium text-brand-600 hover:text-brand-700">
              Retry
            </button>
          </Note>
        ) : (
          <Note>
            {tm?.recommendedAction ||
              'No medical records processed yet. As treatment records and bills are uploaded, providers, diagnoses, costs, and a treatment timeline will appear here.'}
          </Note>
        )}
        <button
          onClick={() => onOpenSection('documents?uploadCategory=medical_records')}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
        >
          <Upload className="h-4 w-4" /> Add medical records
        </button>
      </div>
    )
  }

  const statusTone =
    largestGap >= 90 ? 'danger' : largestGap >= 45 ? 'warning' : eventCount >= 4 ? 'success' : 'info'
  const statusToneCls: Record<string, string> = {
    danger: 'border-rose-200 bg-rose-50 text-rose-800',
    warning: 'border-amber-200 bg-amber-50 text-amber-800',
    success: 'border-emerald-200 bg-emerald-50 text-emerald-800',
    info: 'border-brand-100 bg-brand-50/60 text-brand-800',
  }

  return (
    <div className="space-y-5">
      {/* Snapshot */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <Metric
          label="Providers named"
          value={String(providerCount)}
          title="Show the providers"
          onClick={() => {
            if (providers.length && !selectedProvider) setSelectedProvider(providers[0])
            jumpTo(providersRef)
          }}
        />
        <Metric label="Events found" value={String(eventCount)} title="Show the timeline" onClick={showTimeline} />
        <Metric
          label="Read from bills (unverified)"
          value={billed > 0 ? money(billed) : '—'}
          accent={false}
          title="Review the charges on the bills"
          onClick={() => {
            const params = new URLSearchParams(searchParams)
            params.set('medTab', 'bills')
            setSearchParams(params, { replace: true })
            window.scrollTo({ top: 0, behavior: 'smooth' })
          }}
        />
        <Metric
          title="Show the timeline"
          onClick={showTimeline}
          label="Treatment span"
          value={
            firstDate && lastDate ? (
              <span className="text-sm">
                {formatDate(firstDate)} – {formatDate(lastDate)}
                {spanDays != null ? <span className="ml-1 text-xs font-normal text-slate-400">({spanDays}d)</span> : null}
              </span>
            ) : (
              '—'
            )
          }
        />
        <Metric
          label="Largest gap"
          value={largestGap > 0 ? `${largestGap}d` : 'None'}
          accent={false}
          title={gaps.length ? 'Show the treatment gaps' : 'Show the timeline'}
          onClick={() => (gaps.length ? jumpTo(gapsRef) : showTimeline())}
        />
      </div>

      {/* Status banner */}
      {tm?.status ? (
        <div className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 text-sm ${statusToneCls[statusTone]}`}>
          <Activity className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="min-w-0">
            <p className="font-semibold">{tm.status}</p>
            {tm.recommendedAction ? <p className="mt-0.5 opacity-90">{tm.recommendedAction}</p> : null}
          </div>
        </div>
      ) : null}

      {/* Treatment gaps */}
      {gaps.length > 0 ? (
        <div ref={gapsRef} className="scroll-mt-4 rounded-xl border border-slate-200 bg-white p-4">
          <MedSection icon={AlertTriangle} title="Treatment gaps" count={gaps.length} />
          <p className="mt-1 text-xs text-slate-500">
            Unexplained gaps let the defense argue you recovered or the injury was unrelated. Document the reason for each.
          </p>
          <div className="mt-3 space-y-2">
            {gaps
              .slice()
              .sort((a, b) => (b.gapDays || 0) - (a.gapDays || 0))
              .map((g, i) => {
                const t = gapTone(g.gapDays)
                return (
                  <div key={i} className={`flex items-center justify-between rounded-lg border px-3 py-2 text-sm ${t.cls}`}>
                    <span className="font-medium">
                      {formatDate(g.startDate)} → {formatDate(g.endDate)}
                    </span>
                    <span className="flex items-center gap-2">
                      <span className="font-bold tabular-nums">{g.gapDays} days</span>
                      <span className="rounded-full bg-white/60 px-2 py-0.5 text-[11px] font-semibold">{t.label}</span>
                    </span>
                  </div>
                )
              })}
          </div>
        </div>
      ) : null}

      {/* Clinical picture */}
      {summary ? (
        <div className="grid gap-3 md:grid-cols-2">
          <ChipGroup
            icon={Activity}
            title="Diagnoses (ICD-10)"
            items={summary.diagnoses.map((d) => (d.code ? `${d.label} · ${d.code}` : d.label)).filter(Boolean)}
            tone="brand"
          />
          <ChipGroup
            icon={ListChecks}
            title="Procedures (CPT)"
            items={summary.procedures.map((p) => (p.code ? `${p.label} · ${p.code}` : p.label)).filter(Boolean)}
            tone="sky"
          />
          <ChipGroup icon={Scissors} title="Surgeries" items={summary.surgeries} tone="violet" />
          <ChipGroup icon={ScanLine} title="Imaging" items={summary.imaging} tone="slate" />
          <ChipGroup icon={Pill} title="Medications" items={summary.medications} tone="slate" />
        </div>
      ) : null}

      {/* Cost benchmark */}
      {bench && bench.status === 'available' && bench.matchedCategories.length ? (
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <MedSection icon={Receipt} title="Cost benchmarks" />
          <p className="mt-1 mb-3 text-xs text-slate-500">
            Typical vs. high paid amounts per patient for the treatment on file. Anchors your damages ask.
          </p>
          <DataTable
            headers={['Treatment category', 'Typical / patient', 'High / patient']}
            align={['left', 'right', 'right']}
            rows={bench.matchedCategories.map((c) => [
              c.categoryLabel,
              money(c.medianPaidPerPatient),
              money(c.p90PaidPerPatient),
            ])}
          />
        </div>
      ) : null}

      {/* Treatment timeline */}
      {timeline.length > 0 ? (
        <div ref={timelineRef} className="scroll-mt-4 rounded-xl border border-slate-200 bg-white p-4">
          <button
            type="button"
            onClick={toggleTimeline}
            aria-expanded={timelineOpen}
            className="flex w-full items-center justify-between gap-2 text-left"
          >
            <MedSection icon={Clock} title="Treatment timeline" count={timeline.length} />
            <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-500">
              {timelineOpen ? 'Hide' : 'Show'}
              {timelineOpen ? <ChevronDown className="h-4 w-4" aria-hidden /> : <ChevronRight className="h-4 w-4" aria-hidden />}
            </span>
          </button>
          {timelineOpen ? (
          <ol className="mt-3 space-y-0">
            {timeline.map((ev, i) => {
              const Icon = TIMELINE_SOURCE_ICON[ev.source] || Stethoscope
              const conf = ev.extractionConfidence ? CONFIDENCE_BADGE[ev.extractionConfidence] : null
              const isLast = i === timeline.length - 1
              return (
                <li key={ev.id || i} className="relative flex gap-3 pb-4">
                  {!isLast ? <span className="absolute left-[15px] top-8 h-full w-px bg-slate-200" /> : null}
                  <span className="z-10 grid h-8 w-8 shrink-0 place-items-center rounded-full border border-slate-200 bg-slate-50 text-slate-500">
                    <Icon className="h-4 w-4" />
                  </span>
                  <div className="min-w-0 flex-1 rounded-lg border border-slate-100 bg-slate-50/50 px-3 py-2">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-slate-800">{ev.label}</p>
                        <p className="mt-0.5 text-xs text-slate-500">
                          {formatDate(ev.date)}
                          {ev.provider ? <> · {ev.provider}</> : null}
                        </p>
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-1">
                        {ev.amount ? <span className="text-sm font-semibold tabular-nums text-slate-800">{money(ev.amount)}</span> : null}
                        {ev.source === 'medical_record' ? (
                          isConfirmedEvent(ev) ? (
                            <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-200">
                              Confirmed
                            </span>
                          ) : (
                            <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-700 ring-1 ring-inset ring-amber-200">
                              Not confirmed
                            </span>
                          )
                        ) : null}
                        {conf ? (
                          <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ring-inset ${conf.cls}`}>
                            {conf.label}
                          </span>
                        ) : null}
                      </div>
                    </div>
                    {ev.details ? <p className="mt-1 line-clamp-2 text-xs text-slate-500">{ev.details}</p> : null}
                    {ev.sourceFileName ? (
                      <button
                        onClick={() => onOpenSection('documents')}
                        className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-medium text-brand-600 hover:text-brand-700"
                      >
                        <FileText className="h-3 w-3" /> {ev.sourceFileName}
                      </button>
                    ) : null}
                  </div>
                </li>
              )
            })}
          </ol>
          ) : null}
        </div>
      ) : null}

      {/* Providers */}
      {providers.length ? (
        <div ref={providersRef} className="scroll-mt-4 rounded-xl border border-slate-200 bg-white p-4">
          <MedSection icon={MapPin} title="Providers named in the records" count={providers.length} />
          <p className="mt-1 text-xs text-slate-500">Click a provider to see what the records show for them.</p>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {providers.map((p, i) => {
              const selected = selectedProvider === p
              return (
                <button
                  type="button"
                  key={`${p}-${i}`}
                  onClick={() => setSelectedProvider(selected ? null : p)}
                  aria-expanded={selected}
                  className={`rounded-full px-2.5 py-1 text-xs font-medium ring-1 ring-inset transition ${
                    selected
                      ? 'bg-brand-600 text-white ring-brand-600'
                      : 'bg-slate-50 text-slate-700 ring-slate-200 hover:bg-brand-50 hover:text-brand-700 hover:ring-brand-200'
                  }`}
                >
                  {p}
                </button>
              )
            })}
          </div>
          {selectedProvider ? (
            <ProviderDetail
              leadId={leadId}
              name={selectedProvider}
              events={timeline.filter((ev) => sameProviderName(ev.provider, selectedProvider))}
              confirmedCount={confirmed.filter((c) => sameProviderName(c.provider, selectedProvider)).length}
              onClose={() => setSelectedProvider(null)}
              onOpenSection={onOpenSection}
              onProviderAdded={onProvidersChanged}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

type DocumentsView = 'files' | 'requests' | 'signatures' | 'templates'

const DOCUMENTS_VIEWS: { id: DocumentsView; label: string }[] = [
  { id: 'files', label: 'All files' },
  { id: 'signatures', label: 'Signatures' },
  { id: 'requests', label: 'Requests' },
  { id: 'templates', label: 'Templates' },
]

/**
 * Documents: every file on the case, what the client still owes (uploads and
 * signatures), and the firm's retainer and HIPAA templates.
 */
/** Notes the client left on evidence categories ("I didn't see a doctor"). */
function EvidenceClientNotes({ assessmentId, reloadKey }: { assessmentId?: string | null; reloadKey: number }) {
  const [notes, setNotes] = useState<Record<string, EvidenceCategoryNote>>({})
  useEffect(() => {
    if (!assessmentId) return
    let cancelled = false
    getEvidenceNotes(assessmentId)
      .then((next) => {
        if (!cancelled) setNotes(next)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [assessmentId, reloadKey])

  const entries = Object.entries(notes).sort((a, b) => (b[1].updatedAt || '').localeCompare(a[1].updatedAt || ''))
  if (entries.length === 0) return null
  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50/50 px-4 py-3">
      <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-amber-800">
        <MessageSquare className="h-3.5 w-3.5" aria-hidden /> Client notes on evidence
      </p>
      <ul className="mt-2 divide-y divide-amber-100">
        {entries.map(([category, entry]) => (
          <li key={category} className="py-2">
            <p className="text-xs font-semibold text-slate-700">
              {entry.label}
              {entry.updatedAt ? <span className="font-normal text-slate-500"> · {formatDate(entry.updatedAt)}</span> : null}
            </p>
            <p className="mt-0.5 whitespace-pre-wrap break-words text-sm text-slate-800">{entry.note}</p>
          </li>
        ))}
      </ul>
    </div>
  )
}

const DOCUMENT_CHANGE_KINDS = ['EvidenceFile', 'DocumentFinding', 'DocumentRequest', 'DocumentEnvelope', 'SignatureEnvelope', 'RetainerAgreement', 'Consent']

function DocumentsPanel({ lead, detail, section }: { lead: any; detail: CaseDetailVM; section?: string }) {
  const [searchParams, setSearchParams] = useSearchParams()
  const { can } = useFirmAccess()
  const sectionKey = (section || '').toLowerCase()
  const docParam = (searchParams.get('doc') || '').toLowerCase()
  const viewParam = searchParams.get('view') as DocumentsView | null
  const view: DocumentsView =
    viewParam && DOCUMENTS_VIEWS.some((v) => v.id === viewParam)
      ? viewParam
      : sectionKey === 'signatures' || sectionKey === 'esign' || sectionKey === 'retainer' || docParam
        ? 'signatures'
        : 'files'
  const setView = (next: DocumentsView) => {
    const params = new URLSearchParams(searchParams)
    params.set('view', next)
    setSearchParams(params, { replace: true })
  }

  const initialDoc =
    docParam === 'police_report_authorization' || docParam === 'police'
      ? 'police_report_authorization'
      : docParam === 'retainer'
        ? 'retainer'
        : docParam === 'fee_agreement'
          ? 'fee_agreement'
          : docParam === 'hipaa_authorization' || docParam === 'hipaa'
            ? 'hipaa_authorization'
            : docParam || 'hipaa_authorization'

  const uploadTrigger = useRef<((category: string) => void) | null>(null)
  const registerUploadTrigger = useCallback((open: ((category: string) => void) | null) => {
    uploadTrigger.current = open
  }, [])
  // Uploads land in All files, which shows the result and any follow-up (e.g. dec-page coverage).
  const uploadAs = (category: string) => {
    if (view !== 'files') setView('files')
    uploadTrigger.current?.(category)
  }
  const [requestUploads, setRequestUploads] = useState<string[] | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  useCaseChanged(lead.id, () => setReloadKey((k) => k + 1), { kinds: DOCUMENT_CHANGE_KINDS })
  const [notice, setNotice] = useState<string | null>(null)
  const [signDocType, setSignDocType] = useState<string | null>(null)
  const [coverage, setCoverage] = useState<CoverageData | null>(null)
  const canUpload = can('documents')
  const canRequest = can('request')
  const canSign = can('documents') || can('manage')

  const openRequest = (uploadKeys: string[] = []) => {
    setNotice(null)
    setRequestUploads(uploadKeys)
  }

  const openSingleSign = (docType: string) => {
    setNotice(null)
    setSignDocType(docType)
  }

  // Deep links like ?doc=retainer ("Send retainer" elsewhere) open the send form.
  useEffect(() => {
    if (docParam && canSign) setSignDocType(initialDoc)
  }, [docParam, canSign, initialDoc])

  const closeSingleSign = () => {
    setSignDocType(null)
    if (searchParams.has('doc')) {
      const params = new URLSearchParams(searchParams)
      params.delete('doc')
      setSearchParams(params, { replace: true })
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl bg-slate-100 p-1" role="tablist" aria-label="Documents sections">
          {DOCUMENTS_VIEWS.map((v) => (
            <button
              key={v.id}
              type="button"
              role="tab"
              aria-selected={view === v.id}
              onClick={() => setView(v.id)}
              className={`rounded-lg px-3.5 py-1.5 text-sm font-semibold transition ${
                view === v.id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700'
              }`}
            >
              {v.label}
            </button>
          ))}
        </div>
      </div>

      {notice ? (
        <p className="flex items-start justify-between gap-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="shrink-0 text-emerald-600 hover:text-emerald-800" aria-label="Dismiss">
            <X className="h-4 w-4" />
          </button>
        </p>
      ) : null}

      {/* Kept mounted so the Upload files button can open its picker from any section. */}
      <div className={view === 'files' ? 'space-y-4' : 'hidden'}>
        <EvidenceClientNotes assessmentId={detail.assessmentId} reloadKey={reloadKey} />
        <EvidencePanel
          leadId={lead.id}
          assessmentId={detail.assessmentId}
          clientName={detail.client}
          initialFiles={detail.evidenceFiles}
          reloadKey={reloadKey}
          registerUploadTrigger={registerUploadTrigger}
          onRequestDocuments={openRequest}
          onOpenRequests={() => setView('requests')}
          onCoverageChange={setCoverage}
        />
      </div>

      {view === 'requests' && coverage ? (
        <EvidenceCoverageCard
          coverage={coverage}
          clientName={detail.client}
          onRequestDocuments={openRequest}
          onUpload={canUpload ? uploadAs : undefined}
        />
      ) : null}

      {view === 'requests' || view === 'signatures' ? (
        <RequestsOverview
          key={view}
          mode={view === 'signatures' ? 'signatures' : 'uploads'}
          leadId={lead.id}
          reloadKey={reloadKey}
          canRequest={canRequest}
          canReview={canUpload}
          canSign={canSign}
          onChanged={() => setReloadKey((k) => k + 1)}
          onViewFiles={() => setView('files')}
          clientName={detail.client}
          onSign={openSingleSign}
          onSendPacket={() => openRequest()}
          onUploadSigned={canUpload ? () => uploadAs('agreements') : undefined}
        />
      ) : null}

      {signDocType ? (
        <ModalPortal>
          <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-900/40 p-4" onClick={closeSingleSign}>
            <div className="flex min-h-full items-start justify-center sm:items-center">
              <div
                className="flex max-h-[calc(100vh-2rem)] w-full max-w-2xl flex-col overflow-hidden rounded-2xl bg-white shadow-xl"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex shrink-0 items-center justify-between border-b border-slate-100 px-5 py-4">
                  <h3 className="flex items-center gap-2 text-base font-semibold text-slate-900">
                    <PenLine className="h-4 w-4 text-violet-600" /> Send a document for signature
                  </h3>
                  <button
                    type="button"
                    onClick={closeSingleSign}
                    className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                    aria-label="Close"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                <div className="overflow-y-auto p-5">
                  <SignatureRequestPanel
                    leadId={lead.id}
                    defaultSignerName={detail.client}
                    defaultSignerEmail={detail.clientEmail}
                    initialDocumentType={signDocType}
                    onSent={(_env, summary) => {
                      closeSingleSign()
                      setNotice(summary)
                      setReloadKey((k) => k + 1)
                      setView('signatures')
                    }}
                  />
                </div>
              </div>
            </div>
          </div>
        </ModalPortal>
      ) : null}

      {view === 'templates' ? <DocumentTemplatesSection leadId={lead.id} clientName={detail.client} /> : null}

      {requestUploads ? (
        <RequestDocumentsDialog
          leadId={lead.id}
          clientName={detail.client}
          initialUploads={requestUploads}
          labelFor={labelRequestedDoc}
          onClose={() => setRequestUploads(null)}
          onSent={(summary) => {
            setRequestUploads(null)
            setNotice(summary)
            setReloadKey((k) => k + 1)
          }}
        />
      ) : null}
    </div>
  )
}

/** Upload button that asks which category the files belong to, then opens the picker. */
function UploadCategoryButton({
  label,
  className,
  align = 'left',
  onPick,
}: {
  label: string
  className: string
  align?: 'left' | 'right'
  onPick: (category: string) => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [open])
  return (
    <div className="relative" ref={ref}>
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className={className}>
        <CloudUpload className="h-4 w-4 text-brand-600" /> {label}
      </button>
      {open ? (
        <div
          className={`absolute ${align === 'right' ? 'right-0' : 'left-0'} z-30 mt-1 w-56 overflow-hidden rounded-xl border border-slate-200 bg-white py-1 shadow-lg`}
        >
          <p className="px-3 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">File as</p>
          {UPLOAD_CATEGORIES.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => {
                setOpen(false)
                onPick(c.id)
              }}
              className="flex w-full items-center px-3 py-2 text-left text-sm text-slate-700 hover:bg-slate-50"
            >
              {c.label}
            </button>
          ))}
          <p className="border-t border-slate-100 px-3 py-1.5 text-[11px] text-slate-400">
            PDF, DOC, or images · up to 10 files · max {MAX_UPLOAD_MB} MB each
          </p>
        </div>
      ) : null}
    </div>
  )
}

export type CoverageData = {
  catCounts: Record<string, number>
  pendingKeys: string[]
  medicalSharing: MedicalSharingStatus | null
}

/**
 * What the case file needs: the four core records plus any case-specific items
 * requested or on file. Missing items start a client request.
 */
function EvidenceCoverageCard({
  coverage,
  clientName,
  onRequestDocuments,
  onUpload,
}: {
  coverage: CoverageData
  clientName: string
  onRequestDocuments: (uploadKeys: string[]) => void
  /** Opens the file picker for the chosen category; omitted when the user cannot upload. */
  onUpload?: (category: string) => void
}) {
  const { catCounts, medicalSharing } = coverage
  const presentCats = new Set(Object.keys(catCounts))
  const pendingRequestedKeys = new Set(coverage.pendingKeys)
  const coverageMet = COVERAGE_CHECKLIST.filter((c) => presentCats.has(c.id)).length
  const trackedOptional = OPTIONAL_COVERAGE.filter((c) => presentCats.has(c.id) || pendingRequestedKeys.has(c.req))
  const coveredReqKeys = new Set([...COVERAGE_CHECKLIST, ...OPTIONAL_COVERAGE].map((c) => c.req))
  const trackedRequestOnly = [...pendingRequestedKeys]
    .filter((key) => !coveredReqKeys.has(key))
    .map((key) => ({
      id: `req:${key}`,
      label: REQUEST_ONLY_COVERAGE.find((c) => c.req === key)?.label || labelRequestedDoc(key),
      req: key,
    }))
  const addableCoverage = [...OPTIONAL_COVERAGE, ...REQUEST_ONLY_COVERAGE].filter(
    (c) => !trackedOptional.some((t) => t.id === c.id) && !pendingRequestedKeys.has(c.req),
  )
  const requestCategory = (reqKey: string) => onRequestDocuments([reqKey])

  const [coverageAddOpen, setCoverageAddOpen] = useState(false)
  const coverageAddRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!coverageAddOpen) return
    const close = (e: MouseEvent) => {
      if (coverageAddRef.current && !coverageAddRef.current.contains(e.target as Node)) setCoverageAddOpen(false)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [coverageAddOpen])

  return (
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-center gap-2">
          <ClipboardList className="h-5 w-5 text-brand-600" />
          <p className="text-base font-semibold text-slate-900">Evidence coverage</p>
          <span className="rounded-full bg-brand-50 px-2.5 py-0.5 text-xs font-semibold text-brand-700">
            {coverageMet}/{COVERAGE_CHECKLIST.length} case docs
          </span>
          <span className="text-xs text-slate-400">Supporting case records only — signed agreements don’t count.</span>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          {[...COVERAGE_CHECKLIST, ...trackedOptional, ...trackedRequestOnly].map((c) => {
            const required = COVERAGE_CHECKLIST.some((r) => r.id === c.id)
            const have = presentCats.has(c.id)
            const alreadyRequested = pendingRequestedKeys.has(c.req)
            // The client may well have uploaded these already — we just cannot see
            // them yet. Showing "request" here had attorneys chasing clients for
            // files that were sitting behind the authorization.
            const withheld =
              !have &&
              HIPAA_GATED_COVERAGE_IDS.has(c.id) &&
              medicalSharing?.canShareMedicalData === false &&
              medicalSharing.medicalFileCount > 0
            return have ? (
              <span
                key={c.id}
                className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-sm font-medium text-emerald-800"
              >
                <CheckCircle2 className="h-4 w-4 fill-emerald-500 text-white" />
                {c.label}
                <span className="text-emerald-600">· {catCounts[c.id] || 0}</span>
              </span>
            ) : withheld ? (
              <span
                key={c.id}
                title={medicalSharing?.message || undefined}
                className="inline-flex items-center gap-1.5 rounded-full border border-brand-200 bg-brand-50 px-3 py-1.5 text-sm font-medium text-brand-700"
              >
                <Shield className="h-3.5 w-3.5" />
                {c.label}
                <span className="text-brand-500">· on file, pending authorization</span>
              </span>
            ) : alreadyRequested ? (
              <span
                key={c.id}
                title={`${c.label} is already requested — nudge the client from Waiting on the client below`}
                className="inline-flex items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-3 py-1.5 text-sm font-medium text-amber-700"
              >
                <Send className="h-3.5 w-3.5" />
                {c.label}
                <span className="text-amber-500">· requested</span>
              </span>
            ) : (
              <button
                key={c.id}
                type="button"
                onClick={() => requestCategory(c.req)}
                title={`Request ${c.label} from ${clientName || 'the client'}`}
                className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 shadow-sm transition hover:border-brand-300 hover:text-brand-700"
              >
                <Plus className="h-4 w-4 text-slate-500" />
                {c.label}
                <span className="text-[11px] font-normal text-slate-400">{required ? 'Required' : 'Added'}</span>
              </button>
            )
          })}
          {/* Stays up once every preset is requested: "Other…" is the only way left to ask for something new. */}
          <div className="relative" ref={coverageAddRef}>
            <button
              type="button"
              onClick={() => setCoverageAddOpen((v) => !v)}
              aria-expanded={coverageAddOpen}
              className="inline-flex items-center gap-1.5 rounded-full border border-dashed border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-600 transition hover:border-brand-300 hover:text-brand-700"
            >
              <Plus className="h-4 w-4" /> Add item
            </button>
            {coverageAddOpen ? (
              <div className="absolute left-0 z-20 mt-1 w-60 overflow-hidden rounded-xl border border-slate-200 bg-white py-1 shadow-lg">
                <p className="px-3 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                  Request from {clientName || 'the client'}
                </p>
                {addableCoverage.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => {
                      setCoverageAddOpen(false)
                      requestCategory(c.req)
                    }}
                    className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-slate-700 hover:bg-slate-50"
                  >
                    <Plus className="h-3.5 w-3.5 text-slate-400" /> {c.label}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => {
                    setCoverageAddOpen(false)
                    onRequestDocuments([])
                  }}
                  className={`flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-slate-700 hover:bg-slate-50 ${
                    addableCoverage.length ? 'border-t border-slate-100' : ''
                  }`}
                >
                  <Plus className="h-3.5 w-3.5 text-slate-400" /> Other…
                </button>
              </div>
            ) : null}
          </div>
          {onUpload ? (
            <UploadCategoryButton
              label="Upload"
              onPick={onUpload}
              className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 shadow-sm transition hover:border-brand-300 hover:text-brand-700"
            />
          ) : null}
        </div>
        {medicalSharing?.canShareMedicalData === false && medicalSharing.medicalFileCount > 0 ? (
          <p className="mt-2 text-xs text-brand-700">
            {medicalSharing.medicalFileCount} medical{' '}
            {medicalSharing.medicalFileCount === 1 ? 'file is' : 'files are'} on this case but stay hidden
            until {clientName || 'the client'}
            {medicalSharing.hasPlaintiffAccount
              ? ' signs the HIPAA authorization.'
              : ' creates an account and signs the HIPAA authorization.'}{' '}
            They do not count toward coverage above.
          </p>
        ) : null}
      </div>
  )
}

function EvidencePanel({
  leadId,
  assessmentId,
  clientName,
  initialFiles,
  reloadKey,
  registerUploadTrigger,
  onRequestDocuments,
  onOpenRequests,
  onCoverageChange,
}: {
  leadId: string
  assessmentId: string | null
  clientName: string
  initialFiles: any[]
  /** Bumped when something outside (a packet, a review) changed the files or requests. */
  reloadKey: number
  /** Hands the parent a way to open the file picker from its own button click. */
  registerUploadTrigger: (open: ((category: string) => void) | null) => void
  onRequestDocuments: (uploadKeys: string[]) => void
  onOpenRequests: () => void
  /** Reports what is on file and requested, for the coverage card on Requests. */
  onCoverageChange?: (coverage: CoverageData) => void
}) {
  const [spEv] = useSearchParams()
  const { can } = useFirmAccess()
  const canUpload = can('documents')
  const initialCategory = spEv.get('uploadCategory') || 'other'
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [docs, setDocs] = useState<any[]>(initialFiles || [])
  const [uploading, setUploading] = useState(false)
  const [category, setCategory] = useState(initialCategory)
  // The category picked from an Upload menu; the picker's change event reads it.
  const pickCategoryRef = useRef(initialCategory)
  const [openRequests, setOpenRequests] = useState<AttorneyDocumentRequest[]>([])
  const [banner, setBanner] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null)
  const [search, setSearch] = useState('')
  const [filterCat, setFilterCat] = useState('all')
  const [sortBy, setSortBy] = useState<'recent' | 'name'>('recent')
  const [dragOver, setDragOver] = useState(false)
  const [groupByCategory, setGroupByCategory] = useState(false)
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [bulkBusy, setBulkBusy] = useState(false)
  const [previewDoc, setPreviewDoc] = useState<any | null>(null)
  // Null until the first load, and on an older API that does not send it.
  const [medicalSharing, setMedicalSharing] = useState<MedicalSharingStatus | null>(null)
  const [addingDamageId, setAddingDamageId] = useState<string | null>(null)
  const [addedDamageIds, setAddedDamageIds] = useState<Set<string>>(() => new Set())
  const [replacingId, setReplacingId] = useState<string | null>(null)
  const replaceInputRef = useRef<HTMLInputElement>(null)
  // Dec-page → policy-limit capture. `coverageOpen` holds the file name that
  // triggered the prompt so the attorney has context.
  const [coverageOpen, setCoverageOpen] = useState<string | null>(null)
  const [coverageCarrier, setCoverageCarrier] = useState('')
  const [coverageLimit, setCoverageLimit] = useState('')
  const [coverageSaving, setCoverageSaving] = useState(false)

  const refreshDocs = () => {
    getLeadEvidenceFiles(leadId)
      .then(({ files, medicalSharing }) => {
        if (Array.isArray(files)) setDocs(files)
        setMedicalSharing(medicalSharing)
      })
      .catch(() => {})
  }
  const refreshRequests = () => {
    getAttorneyDocumentRequests(leadId)
      .then((rs) => setOpenRequests((rs || []).filter((r) => r.leadId === leadId && r.status !== 'completed')))
      .catch(() => {})
  }

  const openUploadPicker = useCallback((cat: string) => {
    pickCategoryRef.current = cat
    setCategory(cat)
    fileInputRef.current?.click()
  }, [])

  useEffect(() => {
    registerUploadTrigger(canUpload ? openUploadPicker : null)
    return () => registerUploadTrigger(null)
  }, [canUpload, registerUploadTrigger, openUploadPicker])

  useEffect(() => {
    if (!reloadKey) return
    refreshDocs()
    refreshRequests()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadKey])

  useEffect(() => {
    refreshDocs()
    refreshRequests()
    // Evidence-sourced ledger lines carry "From evidence <fileId>" in notes;
    // seed from the saved ledger so added files stay hidden across reloads.
    getLeadDamages(leadId)
      .then(({ items }) => {
        const ids = new Set<string>()
        for (const it of items || []) {
          const m = /From evidence (\S+)/.exec(String(it?.notes || ''))
          if (m) ids.add(m[1])
        }
        setAddedDamageIds((prev) => new Set([...prev, ...ids]))
      })
      .catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leadId])

  // Extraction finishes server-side after the upload returns, so re-check while
  // anything is still processing. Capped so a file stuck in `pending` can't poll forever.
  const hasProcessingDocs = docs.some((d) => evidenceStatusLabel(d.processingStatus) === 'Processing')
  useEffect(() => {
    if (!hasProcessingDocs) return
    let polls = 0
    const timer = window.setInterval(() => {
      polls += 1
      if (polls > 60) {
        window.clearInterval(timer)
        return
      }
      refreshDocs()
    }, 4000)
    return () => window.clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasProcessingDocs, leadId])

  // Prevent the browser's default "open the dropped file" behavior. Without this,
  // a file dropped anywhere outside the dropzone navigates the tab to the file and
  // unloads the SPA (which is why the view resets to New Matches).
  useEffect(() => {
    const prevent = (e: DragEvent) => e.preventDefault()
    window.addEventListener('dragover', prevent)
    window.addEventListener('drop', prevent)
    return () => {
      window.removeEventListener('dragover', prevent)
      window.removeEventListener('drop', prevent)
    }
  }, [])

  // Reject unsupported types / oversized files before hitting the network so the
  // attorney gets instant feedback instead of a slow server error.
  const validateFiles = (list: File[]): { valid: File[]; rejected: string[] } => {
    const valid: File[] = []
    const rejected: string[] = []
    for (const f of list) {
      const ext = fileExt(f.name)
      if (!ACCEPTED_EXTENSIONS.includes(ext)) {
        rejected.push(`${f.name} — unsupported type`)
        continue
      }
      if (f.size > MAX_UPLOAD_MB * 1024 * 1024) {
        rejected.push(`${f.name} — over ${MAX_UPLOAD_MB} MB`)
        continue
      }
      valid.push(f)
    }
    return { valid, rejected }
  }

  const uploadFiles = async (
    list: File[],
    opts?: { categoryOverride?: string; descriptionOverride?: string },
  ): Promise<boolean> => {
    if (!list.length) return false
    if (!assessmentId) {
      setBanner({ tone: 'err', text: 'This case is missing an assessment reference; cannot upload.' })
      return false
    }
    const { valid, rejected } = validateFiles(list)
    if (rejected.length) {
      setBanner({ tone: 'err', text: `Skipped ${rejected.length}: ${rejected.join('; ')}` })
    }
    if (!valid.length) {
      if (fileInputRef.current) fileInputRef.current.value = ''
      return false
    }
    if (valid.length > 10) {
      setBanner({ tone: 'err', text: 'You can upload at most 10 files at a time.' })
      if (fileInputRef.current) fileInputRef.current.value = ''
      return false
    }
    const cat = opts?.categoryOverride ?? category
    const desc = opts?.descriptionOverride ?? ''
    setUploading(true)
    if (!rejected.length) setBanner(null)
    let succeeded = false
    try {
      // Upload through the attorney "on behalf" endpoint (authorized by case
      // assignment). The generic /v1/evidence endpoint checks assessment
      // ownership and 403s for the attorney. Endpoint is single-file, so loop.
      const created: any[] = []
      const failedNames: string[] = []
      for (const file of valid) {
        try {
          const rec = await uploadLeadEvidenceOnBehalf(leadId, file, { category: cat, description: desc })
          const doc = rec?.id ? rec : rec?.file || rec?.evidenceFile || rec
          if (doc?.id) created.push(doc)
        } catch (e: any) {
          failedNames.push(`${file.name} — ${e?.response?.data?.error || 'failed'}`)
        }
      }
      if (created.length) {
        setDocs((prev) => [...created, ...prev])
        succeeded = true
      }
      if (failedNames.length) {
        setBanner({ tone: 'err', text: `Some files failed: ${failedNames.join('; ')}` })
      }
      if (fileInputRef.current) fileInputRef.current.value = ''
      if (succeeded) {
        setBanner((b) => (b && b.tone === 'err' ? b : { tone: 'ok', text: `Uploaded ${created.length} document${created.length === 1 ? '' : 's'}.` }))
        // Keep the flat list authoritative (server enrichment, provenance, etc.).
        refreshDocs()
      }
      // If the attorney filed a dec page / insurance doc, offer to capture the
      // policy limit right away so the coverage ceiling flows into the Overview.
      if (succeeded && cat === 'insurance') setCoverageOpen(valid[0]?.name || 'insurance document')
    } catch (err: any) {
      setBanner({ tone: 'err', text: err?.response?.data?.error || 'Upload failed.' })
    } finally {
      setUploading(false)
    }
    return succeeded
  }

  const handleFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    await uploadFiles(Array.from(e.target.files || []), { categoryOverride: pickCategoryRef.current })
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    setDragOver(false)
    const list = Array.from(e.dataTransfer?.files || [])
    if (list.length) uploadFiles(list)
  }

  const handleAddToDamages = async (doc: any) => {
    const payload = damagesPayloadForEvidence(doc)
    if (!payload) {
      setBanner({ tone: 'err', text: 'No dollar amount extracted from this file yet.' })
      return
    }
    if (addedDamageIds.has(doc.id)) {
      setBanner({ tone: 'ok', text: 'Already added to the damages ledger from this file.' })
      return
    }
    setAddingDamageId(doc.id)
    try {
      await createLeadDamage(leadId, payload)
      setAddedDamageIds((prev) => new Set(prev).add(doc.id))
      const kind =
        payload.category === 'lost_wages'
          ? 'wage loss'
          : payload.category === 'medical'
            ? 'medical specials'
            : 'damages'
      setBanner({
        tone: 'ok',
        text: `Added ${moneyShort(payload.amount)} ${kind} to the Damages ledger.`,
      })
    } catch (err: any) {
      setBanner({ tone: 'err', text: err?.response?.data?.error || 'Could not add to damages ledger.' })
    } finally {
      setAddingDamageId(null)
    }
  }

  // Doc keys already covered by an open (non-completed) client request — block re-request.
  // Requests to the carrier or other side (the LOR's dec page / statement / estimate ask)
  // are not owed by the client and must not show as client items here.
  const pendingRequestedKeys = useMemo(() => {
    const keys = new Set<string>()
    for (const r of openRequests) {
      if (r.targetType && r.targetType !== 'plaintiff') continue
      for (const d of r.requestedDocs || []) {
        const id = REQUESTABLE_DOCS.find((x) => x.id === d || x.label === d)?.id || d
        if (id) keys.add(id)
      }
    }
    return keys
  }, [openRequests])

  useEffect(() => {
    if (!onCoverageChange) return
    const catCounts: Record<string, number> = {}
    for (const d of docs) {
      const c = canonicalEvidenceCategory(d.category)
      catCounts[c] = (catCounts[c] || 0) + 1
    }
    onCoverageChange({ catCounts, pendingKeys: [...pendingRequestedKeys], medicalSharing })
  }, [docs, pendingRequestedKeys, medicalSharing, onCoverageChange])

  // Deleting evidence is destructive, so it gets the branded in-app dialog
  // rather than a native browser confirm() (CP-434).
  const [pendingDelete, setPendingDelete] = useState<
    { kind: 'one'; id: string; name: string } | { kind: 'bulk'; count: number } | null
  >(null)

  const performDelete = async (id: string) => {
    try {
      await deleteLeadEvidence(leadId, id)
      setDocs((prev) => prev.filter((d) => d.id !== id))
      setSelected((prev) => {
        if (!prev.has(id)) return prev
        const next = new Set(prev)
        next.delete(id)
        return next
      })
      if (previewDoc?.id === id) setPreviewDoc(null)
    } catch {
      setBanner({ tone: 'err', text: 'Could not delete the document.' })
    }
  }

  const handleDelete = (id: string) => {
    const doc = docs.find((d) => d.id === id)
    setPendingDelete({ kind: 'one', id, name: doc?.originalName || doc?.filename || 'this document' })
  }

  const toggleSelect = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev)
      next.has(id) ? next.delete(id) : next.add(id)
      return next
    })

  const setSelectionForVisible = (ids: string[], on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev)
      ids.forEach((id) => (on ? next.add(id) : next.delete(id)))
      return next
    })

  const toggleCollapsed = (cat: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev)
      next.has(cat) ? next.delete(cat) : next.add(cat)
      return next
    })

  const bulkDownload = async () => {
    const targets = docs.filter((d) => selected.has(d.id))
    if (!targets.length) return
    setBulkBusy(true)
    setBanner(null)
    try {
      if (targets.length === 1) {
        // A single selection downloads the file itself (with its real name).
        const d = targets[0]
        const url = d.fileUrl || d.url
        if (!url) throw new Error('This document has no downloadable file.')
        await downloadEvidenceByUrl(url, d.originalName || d.filename || 'document')
      } else {
        // Multiple files become ONE zip so the browser doesn't prompt per file.
        await bulkDownloadEvidenceZip(leadId, targets.map((d) => d.id))
      }
      setBanner({
        tone: 'ok',
        text:
          targets.length === 1
            ? 'Downloaded 1 document.'
            : `Downloaded ${targets.length} documents as a zip.`,
      })
    } catch {
      setBanner({ tone: 'err', text: 'Could not download the selected documents.' })
    } finally {
      setBulkBusy(false)
    }
  }

  const lockedIds = new Set(docs.filter((d) => d.locked || d.uploadMethod === 'esign').map((d) => d.id))
  const deletableSelected = [...selected].filter((id) => !lockedIds.has(id))

  const bulkDelete = () => {
    if (!deletableSelected.length) {
      setBanner({ tone: 'err', text: 'Signed documents can’t be deleted.' })
      return
    }
    setPendingDelete({ kind: 'bulk', count: deletableSelected.length })
  }

  const performBulkDelete = async () => {
    const ids = deletableSelected
    if (!ids.length) return
    setBulkBusy(true)
    setBanner(null)
    let failures = 0
    for (const id of ids) {
      try {
        await deleteLeadEvidence(leadId, id)
      } catch {
        failures += 1
      }
    }
    const failedSet = new Set<string>()
    setDocs((prev) => prev.filter((d) => !ids.includes(d.id) || failedSet.has(d.id)))
    setSelected(new Set())
    setBulkBusy(false)
    setBanner(
      failures
        ? { tone: 'err', text: `Deleted ${ids.length - failures} of ${ids.length}; ${failures} failed.` }
        : { tone: 'ok', text: `Deleted ${ids.length} document(s).` },
    )
  }

  const startReplace = (id: string) => {
    setReplacingId(id)
    replaceInputRef.current?.click()
  }

  const handleReplaceFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = (e.target.files || [])[0]
    e.target.value = ''
    const oldId = replacingId
    setReplacingId(null)
    if (!file || !oldId) return
    const oldDoc = docs.find((d) => d.id === oldId)
    if (!oldDoc) return
    const ok = await uploadFiles([file], {
      categoryOverride: oldDoc.category || 'other',
      descriptionOverride: oldDoc.description || '',
    })
    if (ok) {
      try {
        await deleteLeadEvidence(leadId, oldId)
        setDocs((prev) => prev.filter((d) => d.id !== oldId))
        setBanner({ tone: 'ok', text: `Replaced “${oldDoc.originalName || oldDoc.filename || 'document'}”.` })
      } catch {
        setBanner({ tone: 'err', text: 'Uploaded the new file, but could not remove the old version.' })
      }
    }
  }

  const saveCoverage = async () => {
    if (!coverageCarrier.trim()) {
      setBanner({ tone: 'err', text: 'Enter the carrier name to record coverage.' })
      return
    }
    setCoverageSaving(true)
    try {
      const limit = Number(String(coverageLimit).replace(/[^0-9.]/g, ''))
      await createLeadInsurance(leadId, {
        carrierName: coverageCarrier.trim(),
        policyLimit: Number.isFinite(limit) && limit > 0 ? limit : null,
        coverageConfirmed: true,
      })
      setBanner({ tone: 'ok', text: 'Policy coverage recorded from the dec page.' })
      setCoverageOpen(null)
      setCoverageCarrier('')
      setCoverageLimit('')
    } catch (err: any) {
      setBanner({ tone: 'err', text: err?.response?.data?.error || 'Could not record coverage.' })
    } finally {
      setCoverageSaving(false)
    }
  }

  const [downloadingId, setDownloadingId] = useState<string | null>(null)
  const handleDownload = async (doc: any) => {
    const fileUrl = doc.fileUrl || doc.url
    if (!fileUrl) {
      setBanner({ tone: 'err', text: 'This document has no downloadable file.' })
      return
    }
    setDownloadingId(doc.id)
    setBanner(null)
    try {
      await downloadEvidenceByUrl(fileUrl, doc.originalName || doc.filename || 'document')
    } catch {
      setBanner({ tone: 'err', text: 'Could not download the document.' })
    } finally {
      setDownloadingId(null)
    }
  }

  const apiOrigin = getApiOrigin() || (typeof window !== 'undefined' ? window.location.origin : '')

  // Derived views for the toolbar (search / filter / sort) and the summary strip.
  const query = search.trim().toLowerCase()
  const catCounts = docs.reduce<Record<string, number>>((acc, d) => {
    const c = canonicalEvidenceCategory(d.category)
    acc[c] = (acc[c] || 0) + 1
    return acc
  }, {})
  const presentCats = new Set(Object.keys(catCounts))
  const totalSize = docs.reduce((s, d) => s + (Number(d.size) || 0), 0)
  const lastUpload = docs.reduce((m, d) => Math.max(m, Date.parse(d.createdAt || '') || 0), 0)
  const visibleDocs = docs
    .filter((d) => filterCat === 'all' || canonicalEvidenceCategory(d.category) === filterCat)
    .filter((d) => !query || (d.originalName || d.filename || '').toLowerCase().includes(query))
    .sort((a, b) =>
      sortBy === 'name'
        ? (a.originalName || a.filename || '').localeCompare(b.originalName || b.filename || '')
        : (Date.parse(b.createdAt || '') || 0) - (Date.parse(a.createdAt || '') || 0),
    )
  const coverageMet = COVERAGE_CHECKLIST.filter((c) => presentCats.has(c.id)).length

  const catLabel = (id: string) =>
    UPLOAD_CATEGORIES.find((c) => c.id === id)?.label || (id || 'other').replace(/_/g, ' ')

  // Filter dropdown = canonical buckets plus any present category that isn't one of
  // them, so a file's category can never be un-selectable ("category is missing").
  const filterOptions = [
    ...UPLOAD_CATEGORIES,
    ...Object.keys(catCounts)
      .filter((id) => !KNOWN_CATEGORY_IDS.has(id))
      .sort()
      .map((id) => ({ id, label: catLabel(id) })),
  ]

  // Group the visible docs by category for the collapsible view, ordered by the
  // canonical category list with any stragglers appended.
  const groupedDocs = (() => {
    const map = new Map<string, any[]>()
    for (const d of visibleDocs) {
      const c = canonicalEvidenceCategory(d.category)
      if (!map.has(c)) map.set(c, [])
      map.get(c)!.push(d)
    }
    const ordered = [
      ...UPLOAD_CATEGORIES.map((c) => c.id).filter((id) => map.has(id)),
      ...[...map.keys()].filter((id) => !UPLOAD_CATEGORIES.some((c) => c.id === id)),
    ]
    return ordered.map((cat) => ({ cat, label: catLabel(cat), items: map.get(cat)! }))
  })()

  const visibleIds = visibleDocs.map((d) => d.id)
  const selectedVisibleCount = visibleIds.filter((id) => selected.has(id)).length
  const allVisibleSelected = visibleIds.length > 0 && selectedVisibleCount === visibleIds.length

  const renderRow = (doc: any) => {
    const isImage = (doc.mimetype || doc.mimeType || '').startsWith('image/')
    const tone = evidenceStatusTone(doc.processingStatus)
    const href = doc.fileUrl ? `${apiOrigin}${doc.fileUrl}` : null
    const source = evidenceSource(doc)
    const hasAi = Boolean(doc.aiSummary || parseHighlights(doc.aiHighlights).length)
    const isSelected = selected.has(doc.id)
    const damagePayload = damagesPayloadForEvidence(doc)
    const damageAdded = addedDamageIds.has(doc.id)
    const locked = Boolean(doc.locked) || doc.uploadMethod === 'esign'
    return (
      <li
        key={doc.id}
        className={`flex items-center justify-between gap-3 px-3 py-3 transition ${
          isSelected ? 'bg-brand-50/60' : 'hover:bg-slate-50/70'
        }`}
      >
        <div className="flex min-w-0 items-center gap-3">
          <input
            type="checkbox"
            checked={isSelected}
            onChange={() => toggleSelect(doc.id)}
            className="h-4 w-4 shrink-0 rounded border-slate-300 text-brand-600 focus:ring-brand-400"
            aria-label={`Select ${doc.originalName || doc.filename || 'document'}`}
          />
          <button
            type="button"
            onClick={() => setPreviewDoc(doc)}
            className="relative grid h-11 w-11 shrink-0 place-items-center overflow-hidden rounded-lg bg-brand-50"
            title="Preview"
          >
            {isImage ? <ImageIcon className="h-5 w-5 text-brand-500" /> : <FileText className="h-5 w-5 text-brand-500" />}
            {isImage && href ? (
              <img
                src={href}
                alt=""
                loading="lazy"
                className="absolute inset-0 h-full w-full object-cover"
                onError={(e) => {
                  ;(e.currentTarget as HTMLImageElement).style.display = 'none'
                }}
              />
            ) : null}
          </button>
          <div className="min-w-0">
            <button
              type="button"
              onClick={() => setPreviewDoc(doc)}
              className="block max-w-full truncate text-left text-sm font-semibold text-slate-800 hover:text-brand-700"
            >
              {doc.originalName || doc.filename || 'Document'}
            </button>
            <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
              <span className="capitalize">{evidenceCategoryLabel(doc.category)}</span>
              {doc.size ? <span>· {formatSize(doc.size)}</span> : null}
              {doc.createdAt ? <span>· {formatDate(doc.createdAt)}</span> : null}
              {locked ? (
                <button
                  type="button"
                  onClick={onOpenRequests}
                  title={
                    doc.signedEnvelope?.title
                      ? `Signed from “${displayTitle(doc.signedEnvelope.title)}”. The executed record can’t be edited.`
                      : 'The executed record can’t be edited.'
                  }
                  className="ml-1 inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 hover:bg-emerald-100"
                >
                  <Lock className="h-3 w-3" /> Signed · view request
                </button>
              ) : (
                <span className={`ml-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${STATUS_BADGE[source.tone]}`}>{source.label}</span>
              )}
              {doc.identityCheck?.verdict === 'mismatch' ? (
                <span
                  className="inline-flex items-center gap-0.5 rounded-full bg-rose-50 px-2 py-0.5 text-[10px] font-semibold text-rose-700"
                  title={
                    doc.identityCheck.reason === 'claimant_not_named'
                      ? `Never mentions ${doc.identityCheck.claimantName}`
                      : `Names ${doc.identityCheck.documentName}, not ${doc.identityCheck.claimantName}`
                  }
                >
                  <AlertTriangle className="h-3 w-3" />{' '}
                  {doc.identityCheck.reason === 'claimant_not_named' ? 'Client not named' : 'Different name'}
                </span>
              ) : doc.identityCheck?.verdict === 'unverified' ? (
                <span
                  className="inline-flex items-center rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600"
                  title={
                    doc.identityCheck.reason === 'no_claimant_name'
                      ? 'The case has no client name to compare against'
                      : 'No name could be read off this document'
                  }
                >
                  Name not verified
                </span>
              ) : null}
              {hasAi ? (
                <span className="inline-flex items-center gap-0.5 rounded-full bg-violet-50 px-2 py-0.5 text-[10px] font-semibold text-violet-700">
                  <Sparkles className="h-3 w-3" /> AI
                </span>
              ) : null}
              {evidenceExtractedTotal(doc) != null ? (
                <span className="inline-flex items-center rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                  {moneyShort(evidenceExtractedTotal(doc)!)}
                </span>
              ) : null}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {/* Fixed status width so Verified / Processing lines up across rows. */}
          <span
            className={`mr-2 inline-flex min-w-[5.5rem] items-center justify-center gap-1 rounded-full border px-2.5 py-1 text-xs font-semibold ${STATUS_BADGE[tone]} ${
              tone === 'success' ? 'border-emerald-200' : 'border-transparent'
            }`}
          >
            {tone === 'success' ? <CheckCircle2 className="h-3.5 w-3.5 fill-emerald-500 text-white" /> : null}
            {evidenceStatusLabel(doc.processingStatus)}
          </span>
          {/* Always reserve the damages-action slot so optional $ doesn't shift peers. */}
          <div className="grid h-8 w-8 shrink-0 place-items-center">
            {damagePayload ? (
              <button
                type="button"
                onClick={() => void handleAddToDamages(doc)}
                disabled={addingDamageId === doc.id || damageAdded}
                className="rounded-lg p-1.5 text-emerald-600 hover:bg-emerald-50 disabled:opacity-50"
                title={
                  damageAdded
                    ? 'Already on the damages ledger'
                    : `Add ${moneyShort(damagePayload.amount)} to damages ledger`
                }
              >
                {addingDamageId === doc.id ? (
                  <RefreshCw className="h-4 w-4 animate-spin" />
                ) : (
                  <Receipt className="h-4 w-4" />
                )}
              </button>
            ) : null}
          </div>
          <button
            type="button"
            onClick={() => setPreviewDoc(doc)}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-brand-600"
            title="Preview"
          >
            <Eye className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => handleDownload(doc)}
            disabled={downloadingId === doc.id}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-brand-600 disabled:opacity-50"
            title="Download"
          >
            <Download className="h-4 w-4" />
          </button>
          {locked ? (
            <span className="grid h-8 w-[3.75rem] place-items-center text-slate-300" title="Signed documents can’t be replaced or deleted">
              <Lock className="h-4 w-4" />
            </span>
          ) : (
            <>
              <button
                type="button"
                onClick={() => startReplace(doc.id)}
                disabled={uploading}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-brand-600 disabled:opacity-50"
                title="Replace with a new version"
              >
                <RefreshCw className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => handleDelete(doc.id)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                title="Delete"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </>
          )}
        </div>
      </li>
    )
  }

  return (
    <div className="space-y-5">
      {banner ? (
        <div
          className={`rounded-lg px-3 py-2 text-sm ${
            banner.tone === 'ok' ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'
          }`}
        >
          {banner.text}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-4">
        <div className="flex flex-wrap items-stretch divide-x divide-slate-200 rounded-xl bg-slate-50 px-1 py-2">
          <EvidenceStat icon={FileText} value={docs.length} label="Documents" />
          <EvidenceStat icon={Database} value={totalSize ? formatSize(totalSize) : '—'} label="Total size" />
          <EvidenceStat icon={LayoutGrid} value={presentCats.size} label="Categories" />
          <EvidenceStat
            icon={History}
            value={lastUpload ? formatDate(new Date(lastUpload).toISOString()) : '—'}
            label="Updated"
            labelFirst
          />
        </div>
      </div>

      <button
        type="button"
        onClick={onOpenRequests}
        className="inline-flex items-center gap-2 self-start text-sm text-slate-600 hover:text-brand-700"
      >
        <ClipboardList className="h-4 w-4 text-brand-600" />
        <span>
          Evidence coverage{' '}
          <span className="font-semibold text-slate-900">
            {coverageMet}/{COVERAGE_CHECKLIST.length}
          </span>{' '}
          case docs
        </span>
        <span className="font-semibold text-brand-700">View in Requests →</span>
      </button>

      {(() => {
        const ready = docs.filter((d) => damagesPayloadForEvidence(d) && !addedDamageIds.has(d.id))
        if (!ready.length) return null
        return (
          <div className="relative overflow-hidden rounded-2xl border border-emerald-200 bg-gradient-to-br from-emerald-50 to-white p-4 shadow-sm">
            <Receipt
              className="pointer-events-none absolute -right-2 -top-3 hidden h-24 w-24 rotate-12 text-emerald-200/70 sm:block"
              aria-hidden
            />
            <div className="relative flex items-start gap-3">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-emerald-600 shadow-sm">
                <ShieldCheck className="h-5 w-5 text-white" />
              </span>
              <div>
                <p className="text-base font-semibold text-slate-900">Amounts ready for the damages ledger</p>
                <p className="mt-0.5 text-sm text-slate-500">
                  OCR pulled totals from medical bills / wage docs. Add them as line items on Damages.
                </p>
              </div>
            </div>
            <ul className="relative mt-4 space-y-2">
              {ready.slice(0, 6).map((d) => {
                const p = damagesPayloadForEvidence(d)!
                const label =
                  p.category === 'lost_wages' ? 'Wage loss' : p.category === 'medical' ? 'Medical' : 'Other'
                return (
                  <li
                    key={d.id}
                    className="flex items-center justify-between gap-3 rounded-xl border border-emerald-100 bg-white px-3 py-2.5 shadow-sm"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-emerald-50">
                        <FileText className="h-4 w-4 text-emerald-600" />
                      </span>
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-slate-800">
                          {d.originalName || d.filename || 'Document'}
                        </p>
                        <p className="text-xs text-slate-500">
                          {label} · {moneyShort(p.amount)}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleAddToDamages(d)}
                      disabled={addingDamageId === d.id}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50"
                    >
                      {addingDamageId === d.id ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
                      Add
                    </button>
                  </li>
                )
              })}
            </ul>
          </div>
        )
      })()}

      {/* Opened by the Upload menus (this list and Evidence coverage). */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        onChange={handleFiles}
        className="hidden"
        accept=".pdf,.doc,.docx,.jpg,.jpeg,.png,.gif,.webp,.txt"
      />

      {/* Hidden input used by the per-row "replace" action */}
      <input ref={replaceInputRef} type="file" onChange={handleReplaceFile} className="hidden" accept=".pdf,.doc,.docx,.jpg,.jpeg,.png,.gif,.webp,.txt" />

      {/* Document list + toolbar; files dropped here are filed as the last-picked category. */}
      <div
        onDragOver={(e) => {
          if (!canUpload) return
          e.preventDefault()
          if (!dragOver) setDragOver(true)
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false)
        }}
        onDrop={(e) => {
          if (canUpload) handleDrop(e)
        }}
        className={`relative rounded-2xl border p-4 shadow-sm transition ${
          dragOver ? 'border-brand-400 bg-brand-50/60' : 'border-slate-200 bg-white'
        }`}
      >
        {dragOver || uploading ? (
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-2xl border-2 border-dashed border-brand-400 bg-brand-50/80 text-sm font-semibold text-brand-700">
            <CloudUpload className="mr-2 h-5 w-5" />
            {uploading
              ? 'Uploading…'
              : `Drop to upload as ${UPLOAD_CATEGORIES.find((c) => c.id === category)?.label || category}`}
          </div>
        ) : null}
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <div className="mr-auto flex items-center gap-2.5">
            <span className="grid h-8 w-8 place-items-center rounded-lg bg-brand-50">
              <FileText className="h-4 w-4 text-brand-600" />
            </span>
            <p className="text-base font-semibold text-slate-900">
              Documents{' '}
              <span className="font-normal text-slate-400">
                ({visibleDocs.length}
                {visibleDocs.length !== docs.length ? ` of ${docs.length}` : ''})
              </span>
            </p>
            {canUpload ? (
              <UploadCategoryButton
                label="Upload files"
                onPick={openUploadPicker}
                className="ml-1 inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm font-semibold text-slate-700 shadow-sm hover:border-brand-300 hover:text-brand-700"
              />
            ) : null}
          </div>
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search files"
              className="w-48 rounded-lg border border-slate-200 py-1.5 pl-8 pr-2.5 text-sm text-slate-800 focus:border-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-100"
            />
          </div>
          <select
            value={filterCat}
            onChange={(e) => setFilterCat(e.target.value)}
            className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-sm text-slate-700 focus:border-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-100"
          >
            <option value="all">All categories</option>
            {filterOptions.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
                {catCounts[c.id] ? ` (${catCounts[c.id]})` : ''}
              </option>
            ))}
          </select>
          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as 'recent' | 'name')}
            className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-sm text-slate-700 focus:border-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-100"
          >
            <option value="recent">Newest first</option>
            <option value="name">Name (A–Z)</option>
          </select>
          <div className="inline-flex overflow-hidden rounded-lg border border-slate-200">
            <button
              type="button"
              onClick={() => setGroupByCategory(false)}
              className={`px-2.5 py-1.5 text-xs font-semibold transition ${
                !groupByCategory ? 'bg-brand-50 text-brand-700' : 'bg-white text-slate-500 hover:bg-slate-50'
              }`}
            >
              List
            </button>
            <button
              type="button"
              onClick={() => setGroupByCategory(true)}
              className={`border-l border-slate-200 px-2.5 py-1.5 text-xs font-semibold transition ${
                groupByCategory ? 'bg-brand-50 text-brand-700' : 'bg-white text-slate-500 hover:bg-slate-50'
              }`}
            >
              Group
            </button>
          </div>
        </div>

        {/* Bulk selection bar */}
        {visibleDocs.length > 0 ? (
          <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 px-3 py-2.5 text-sm">
            <label className="inline-flex items-center gap-2 font-medium text-slate-600">
              <input
                type="checkbox"
                checked={allVisibleSelected}
                ref={(el) => {
                  if (el) el.indeterminate = selectedVisibleCount > 0 && !allVisibleSelected
                }}
                onChange={(e) => setSelectionForVisible(visibleIds, e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-400"
              />
              {selected.size > 0 ? `${selected.size} selected` : 'Select all'}
            </label>
            {selected.size > 0 ? (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={bulkDownload}
                  disabled={bulkBusy}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  <Download className="h-3.5 w-3.5" /> {bulkBusy ? 'Working…' : 'Download'}
                </button>
                <button
                  type="button"
                  onClick={bulkDelete}
                  disabled={bulkBusy}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-white px-2.5 py-1 text-xs font-semibold text-rose-600 hover:bg-rose-50 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" /> Delete
                </button>
                <button
                  type="button"
                  onClick={() => setSelected(new Set())}
                  className="text-xs font-semibold text-slate-500 hover:text-slate-700"
                >
                  Clear
                </button>
              </div>
            ) : null}
          </div>
        ) : null}

        {docs.length === 0 ? (
          <EmptyState message="No documents on this case yet. Upload one or request from the client." />
        ) : visibleDocs.length === 0 ? (
          <EmptyState message="No documents match your search or filter." />
        ) : groupByCategory ? (
          <div className="mt-3 space-y-3">
            {groupedDocs.map((group) => {
              const isCollapsed = collapsed.has(group.cat)
              return (
                <div key={group.cat} className="overflow-hidden rounded-xl border border-slate-200 bg-white">
                  <button
                    type="button"
                    onClick={() => toggleCollapsed(group.cat)}
                    className="flex w-full items-center gap-2 bg-slate-50/70 px-3 py-2 text-left"
                  >
                    {isCollapsed ? (
                      <ChevronRight className="h-4 w-4 text-slate-400" />
                    ) : (
                      <ChevronDown className="h-4 w-4 text-slate-400" />
                    )}
                    <span className="text-sm font-semibold capitalize text-slate-700">{group.label}</span>
                    <span className="rounded-full bg-slate-200/70 px-2 py-0.5 text-xs font-semibold text-slate-600">
                      {group.items.length}
                    </span>
                  </button>
                  {isCollapsed ? null : <ul className="divide-y divide-slate-100">{group.items.map((doc) => renderRow(doc))}</ul>}
                </div>
              )
            })}
          </div>
        ) : (
          <ul className="divide-y divide-slate-100">{visibleDocs.map((doc) => renderRow(doc))}</ul>
        )}
      </div>

      {/* Dec-page → policy-limit capture */}
      {coverageOpen ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onClick={() => (coverageSaving ? null : setCoverageOpen(null))}>
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start gap-3">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-brand-50">
                <Shield className="h-5 w-5 text-brand-600" />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-slate-800">Record policy coverage</p>
                <p className="mt-0.5 text-xs text-slate-500">
                  You filed “{coverageOpen}”. Capture the policy limit so it flows into the case Overview.
                </p>
              </div>
            </div>
            <div className="mt-4 space-y-3">
              <label className="block text-xs font-medium text-slate-500">
                Carrier
                <input
                  type="text"
                  value={coverageCarrier}
                  onChange={(e) => setCoverageCarrier(e.target.value)}
                  placeholder="e.g. State Farm"
                  className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-sm text-slate-800 focus:border-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-100"
                />
              </label>
              <label className="block text-xs font-medium text-slate-500">
                Policy limit (USD)
                <input
                  type="text"
                  inputMode="numeric"
                  value={coverageLimit}
                  onChange={(e) => setCoverageLimit(e.target.value)}
                  placeholder="e.g. 100000"
                  className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-sm text-slate-800 focus:border-brand-400 focus:outline-none focus:ring-2 focus:ring-brand-100"
                />
              </label>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCoverageOpen(null)}
                disabled={coverageSaving}
                className="rounded-lg px-3 py-1.5 text-sm font-semibold text-slate-500 hover:text-slate-700 disabled:opacity-50"
              >
                Skip
              </button>
              <button
                type="button"
                onClick={saveCoverage}
                disabled={coverageSaving}
                className="inline-flex items-center gap-2 rounded-lg bg-brand-600 px-3.5 py-1.5 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-50"
              >
                {coverageSaving ? 'Saving…' : 'Save coverage'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {previewDoc ? (
        <EvidencePreviewDrawer
          doc={previewDoc}
          apiOrigin={apiOrigin}
          onClose={() => setPreviewDoc(null)}
          onDownload={() => handleDownload(previewDoc)}
          onAddToDamages={() => void handleAddToDamages(previewDoc)}
          addingToDamages={addingDamageId === previewDoc.id}
          alreadyOnDamages={addedDamageIds.has(previewDoc.id)}
          onConfirmIdentity={
            canUpload
              ? async () => {
                  const { identityCheck } = await confirmDocumentIdentity(leadId, previewDoc.id)
                  setDocs((prev) => prev.map((d) => (d.id === previewDoc.id ? { ...d, identityCheck } : d)))
                  setPreviewDoc((d: any) => (d && d.id === previewDoc.id ? { ...d, identityCheck } : d))
                }
              : undefined
          }
        />
      ) : null}

      <ConfirmDialog
        open={!!pendingDelete}
        busy={bulkBusy}
        title={pendingDelete?.kind === 'bulk' ? 'Delete selected documents?' : 'Delete this document?'}
        message={
          pendingDelete?.kind === 'bulk'
            ? `${pendingDelete.count} document${pendingDelete.count === 1 ? '' : 's'} will be removed from this case. This cannot be undone.`
            : pendingDelete
              ? `“${pendingDelete.name}” will be removed from this case. This cannot be undone.`
              : undefined
        }
        confirmLabel={pendingDelete?.kind === 'bulk' ? 'Delete documents' : 'Delete document'}
        onConfirm={() => {
          const target = pendingDelete
          setPendingDelete(null)
          if (!target) return
          if (target.kind === 'bulk') void performBulkDelete()
          else void performDelete(target.id)
        }}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  )
}

function EvidenceStat({
  icon: Icon,
  value,
  label,
  labelFirst = false,
}: {
  icon: ComponentType<{ className?: string }>
  value: ReactNode
  label: string
  labelFirst?: boolean
}) {
  return (
    <div className="flex items-center gap-2.5 px-4">
      <Icon className="h-5 w-5 shrink-0 text-slate-500" />
      <div className={`flex ${labelFirst ? 'flex-col-reverse' : 'flex-col'}`}>
        <span className="text-sm font-semibold leading-tight text-slate-900">{value}</span>
        <span className="text-[11px] leading-tight text-slate-500">{label}</span>
      </div>
    </div>
  )
}

// Slide-over that previews the file inline (image/PDF), surfaces any AI
// extraction (summary + highlights) and shows the provenance/audit trail.
function EvidencePreviewDrawer({
  doc,
  apiOrigin,
  onClose,
  onDownload,
  onAddToDamages,
  addingToDamages,
  alreadyOnDamages,
  onConfirmIdentity,
}: {
  doc: any
  apiOrigin: string
  onClose: () => void
  onDownload: () => void
  onAddToDamages?: () => void
  addingToDamages?: boolean
  alreadyOnDamages?: boolean
  onConfirmIdentity?: () => Promise<void>
}) {
  const [confirming, setConfirming] = useState(false)
  const [confirmError, setConfirmError] = useState<string | null>(null)
  const confirmIdentity = async () => {
    if (!onConfirmIdentity) return
    setConfirming(true)
    setConfirmError(null)
    try {
      await onConfirmIdentity()
    } catch (err: any) {
      setConfirmError(err?.response?.data?.error || 'Could not confirm the document.')
    } finally {
      setConfirming(false)
    }
  }
  const href = doc.fileUrl ? `${apiOrigin}${doc.fileUrl}` : null
  const mime = String(doc.mimetype || doc.mimeType || '')
  const isImage = mime.startsWith('image/')
  const isPdf = mime === 'application/pdf' || fileExt(doc.originalName || doc.filename || '') === 'pdf'
  const highlights = parseHighlights(doc.aiHighlights)
  const source = evidenceSource(doc)
  const damagePayload = damagesPayloadForEvidence(doc)
  const canEmbed = isImage || isPdf
  // Load the file through the authenticated API client as a same-origin blob URL.
  // Embedding the API URL directly fails cross-origin (X-Frame-Options / mixed
  // host), which is why a new tab works but the inline iframe/img does not.
  const [blobUrl, setBlobUrl] = useState<string | null>(null)
  const [loadState, setLoadState] = useState<'idle' | 'loading' | 'error'>(canEmbed ? 'loading' : 'idle')

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    if (!doc.fileUrl || !canEmbed) return
    let cancelled = false
    let created: string | null = null
    setLoadState('loading')
    getEvidenceObjectUrl(doc.fileUrl)
      .then((url) => {
        if (cancelled) {
          URL.revokeObjectURL(url)
          return
        }
        created = url
        setBlobUrl(url)
        setLoadState('idle')
      })
      .catch(() => {
        if (!cancelled) setLoadState('error')
      })
    return () => {
      cancelled = true
      if (created) URL.revokeObjectURL(created)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.fileUrl])

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/40" onClick={onClose}>
      <div
        className="flex h-full w-full max-w-xl flex-col bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-4 py-3">
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-slate-800">{doc.originalName || doc.filename || 'Document'}</p>
            <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
              <span className="capitalize">{evidenceCategoryLabel(doc.category)}</span>
              {doc.size ? <span>· {formatSize(doc.size)}</span> : null}
              {doc.createdAt ? <span>· {formatDate(doc.createdAt)}</span> : null}
              <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${STATUS_BADGE[source.tone]}`}>{source.label}</span>
              {doc.isHIPAA ? (
                <span className="rounded bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-600">HIPAA</span>
              ) : null}
            </p>
            {doc.identityCheck?.verdict === 'mismatch' && doc.identityCheck.reason === 'claimant_not_named' ? (
              <p className="mt-2 flex items-start gap-1.5 rounded-lg bg-amber-50 px-2.5 py-2 text-xs text-amber-800">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  <span className="font-semibold">{doc.identityCheck.claimantName}</span> isn't mentioned anywhere in
                  this document. Confirm it's the report for this client's incident.
                </span>
              </p>
            ) : doc.identityCheck?.verdict === 'mismatch' ? (
              <p className="mt-2 flex items-start gap-1.5 rounded-lg bg-rose-50 px-2.5 py-2 text-xs text-rose-800">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  Names <span className="font-semibold">{doc.identityCheck.documentName}</span>, not{' '}
                  <span className="font-semibold">{doc.identityCheck.claimantName}</span>. Its charges and treatment are
                  held back from this case until you confirm it belongs here.
                  {onConfirmIdentity ? (
                    <button
                      type="button"
                      onClick={() => void confirmIdentity()}
                      disabled={confirming}
                      className="mt-2 block rounded-md bg-white px-2.5 py-1 text-xs font-semibold text-rose-700 ring-1 ring-inset ring-rose-200 hover:bg-rose-100 disabled:opacity-50"
                    >
                      {confirming ? 'Confirming…' : `It belongs to ${doc.identityCheck.claimantName} — read it`}
                    </button>
                  ) : null}
                  {confirmError ? <span className="mt-1 block text-rose-700">{confirmError}</span> : null}
                </span>
              </p>
            ) : doc.identityCheck?.confirmedAt ? (
              <p className="mt-2 rounded-lg bg-emerald-50 px-2.5 py-2 text-xs text-emerald-800">
                Names {doc.identityCheck.documentName || 'someone else'}; confirmed as {doc.identityCheck.claimantName}'s by{' '}
                {doc.identityCheck.confirmedBy || 'an attorney'}. Its charges are being read and will appear under Medical → Bills &amp; damages.
              </p>
            ) : doc.identityCheck?.verdict === 'unverified' ? (
              <p className="mt-2 rounded-lg bg-slate-50 px-2.5 py-2 text-xs text-slate-600">
                {doc.identityCheck.reason === 'no_claimant_name'
                  ? 'Name not verified: this case has no client name to compare the document against.'
                  : 'Name not verified: no name could be read off this document. Check that it belongs to the client.'}
              </p>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={onDownload}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-brand-600"
              title="Download"
            >
              <Download className="h-4 w-4" />
            </button>
            {href ? (
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-brand-600"
                title="Open in new tab"
              >
                <ExternalLink className="h-4 w-4" />
              </a>
            ) : null}
            <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100" title="Close">
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto">
          <div className="grid place-items-center bg-slate-100 p-3" style={{ minHeight: '16rem' }}>
            {canEmbed && loadState === 'loading' ? (
              <div className="flex flex-col items-center gap-2 py-10 text-center text-slate-400">
                <RefreshCw className="h-6 w-6 animate-spin" />
                <p className="text-sm">Loading preview…</p>
              </div>
            ) : canEmbed && loadState === 'error' ? (
              <div className="flex flex-col items-center gap-2 py-10 text-center text-slate-400">
                <FileText className="h-8 w-8" />
                <p className="text-sm">Preview couldn’t load.</p>
                {href ? (
                  <a href={href} target="_blank" rel="noopener noreferrer" className="text-sm font-semibold text-brand-700 hover:text-brand-800">
                    Open in a new tab
                  </a>
                ) : null}
              </div>
            ) : blobUrl && isImage ? (
              <img src={blobUrl} alt={doc.originalName || ''} className="max-h-[60vh] w-auto rounded-lg object-contain" />
            ) : blobUrl && isPdf ? (
              <iframe title="document preview" src={blobUrl} className="h-[60vh] w-full rounded-lg border-0 bg-white" />
            ) : (
              <div className="flex flex-col items-center gap-2 py-10 text-center text-slate-400">
                <FileText className="h-8 w-8" />
                <p className="text-sm">No inline preview for this file type.</p>
                {href ? (
                  <a href={href} target="_blank" rel="noopener noreferrer" className="text-sm font-semibold text-brand-700 hover:text-brand-800">
                    Open in a new tab
                  </a>
                ) : null}
              </div>
            )}
          </div>

          {doc.aiSummary || highlights.length ? (
            <div className="border-t border-slate-100 p-4">
              <div className="mb-2 flex items-center gap-1.5">
                <Sparkles className="h-4 w-4 text-violet-600" />
                <p className="text-sm font-semibold text-slate-800">AI extraction</p>
              </div>
              {doc.aiSummary ? <p className="text-sm leading-relaxed text-slate-600">{doc.aiSummary}</p> : null}
              {highlights.length ? (
                <ul className="mt-2 space-y-1.5">
                  {highlights.slice(0, 8).map((h, i) => (
                    <li key={i} className="flex gap-2 text-sm text-slate-600">
                      <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-violet-400" />
                      <span>{h}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : (
            <div className="border-t border-slate-100 p-4 text-sm text-slate-400">
              No AI extraction yet — processing status: {evidenceStatusLabel(doc.processingStatus).toLowerCase()}.
            </div>
          )}

          {damagePayload ? (
            <div className="border-t border-slate-100 p-4">
              <div className="mb-2 flex items-center gap-1.5">
                <Receipt className="h-4 w-4 text-emerald-600" />
                <p className="text-sm font-semibold text-slate-800">Damages ledger</p>
              </div>
              <p className="text-sm text-slate-600">
                Extracted{' '}
                <span className="font-semibold text-emerald-700">{moneyShort(damagePayload.amount)}</span>
                {damagePayload.category === 'medical'
                  ? ' as medical specials'
                  : damagePayload.category === 'lost_wages'
                    ? ' as wage loss'
                    : ' as an economic item'}
                . Add it to the Damages tab ledger so valuation and demand use this figure.
              </p>
              <button
                type="button"
                onClick={onAddToDamages}
                disabled={!onAddToDamages || addingToDamages || alreadyOnDamages}
                className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {addingToDamages ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Receipt className="h-3.5 w-3.5" />}
                {alreadyOnDamages ? 'On damages ledger' : 'Add to damages ledger'}
              </button>
            </div>
          ) : null}

          <div className="border-t border-slate-100 p-4">
            <p className="mb-2 text-sm font-semibold text-slate-800">Details</p>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
              <div>
                <dt className="text-xs text-slate-400">Source</dt>
                <dd className="text-slate-700">{source.label}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-400">Uploaded</dt>
                <dd className="text-slate-700">{doc.createdAt ? formatDate(doc.createdAt) : '—'}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-400">Type</dt>
                <dd className="truncate text-slate-700">{mime || '—'}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-400">Status</dt>
                <dd className="text-slate-700">{evidenceStatusLabel(doc.processingStatus)}</dd>
              </div>
              {doc.description ? (
                <div className="col-span-2">
                  <dt className="text-xs text-slate-400">Description</dt>
                  <dd className="text-slate-700">{doc.description}</dd>
                </div>
              ) : null}
            </dl>
          </div>
        </div>
      </div>
    </div>
  )
}

function evidenceStatusLabel(status?: string) {
  const s = (status || '').toLowerCase()
  if (s === 'completed' || s === 'processed' || s === 'verified') return 'Verified'
  if (s === 'processing' || s === 'pending') return 'Processing'
  if (s === 'failed') return 'Needs review'
  return 'Received'
}

function evidenceStatusTone(status?: string): Tone {
  const s = (status || '').toLowerCase()
  if (s === 'completed' || s === 'processed' || s === 'verified') return 'success'
  if (s === 'failed') return 'danger'
  if (s === 'processing' || s === 'pending') return 'warning'
  return 'neutral'
}

/** Collapsible card used by Overview sections (default open). */
function OverviewCollapsible({
  title,
  badge,
  defaultOpen = true,
  headerActions,
  className = 'rounded-xl border border-slate-200 bg-white p-4',
  children,
}: {
  title: string
  badge?: ReactNode
  defaultOpen?: boolean
  headerActions?: ReactNode
  className?: string
  children: ReactNode
}) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <div className={className}>
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-lg text-left hover:bg-black/[0.02] focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-300"
        >
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">{title}</h4>
              {badge}
            </div>
          </div>
          <ChevronDown className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`} />
        </button>
        {headerActions}
      </div>
      {open ? <div className="mt-2.5">{children}</div> : null}
    </div>
  )
}

function Metric({
  label,
  value,
  accent = false,
  onClick,
  title,
}: {
  label: string
  value: ReactNode
  accent?: boolean
  onClick?: () => void
  title?: string
}) {
  const cls = `min-w-0 overflow-hidden rounded-xl border px-4 py-3 text-left ${
    accent ? 'border-brand-100 bg-brand-50/50' : 'border-slate-200 bg-slate-50/60'
  }`
  const body = (
    <>
      <p className="truncate text-[11px] font-semibold uppercase tracking-wide text-slate-500" title={label}>
        {label}
      </p>
      <p className={`mt-1 truncate text-lg font-bold leading-tight ${accent ? 'text-brand-700' : 'text-slate-900'}`}>{value}</p>
    </>
  )
  if (!onClick) return <div className={cls}>{body}</div>
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className={`${cls} transition hover:border-brand-300 hover:bg-white hover:shadow-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-400`}
    >
      {body}
    </button>
  )
}

function Note({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm leading-relaxed text-slate-600">
      <Info className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
      <div className="min-w-0">{children}</div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Tasks tab — full CRUD work list for a case.
// ---------------------------------------------------------------------------

const TASK_PRIORITIES = [
  { id: 'high', label: 'High', badge: 'bg-rose-50 text-rose-700 ring-rose-200', dot: 'bg-rose-500' },
  { id: 'medium', label: 'Medium', badge: 'bg-amber-50 text-amber-700 ring-amber-200', dot: 'bg-amber-500' },
  { id: 'low', label: 'Low', badge: 'bg-slate-100 text-slate-600 ring-slate-200', dot: 'bg-slate-400' },
] as const

const PRIORITY_META: Record<string, (typeof TASK_PRIORITIES)[number]> = {
  high: TASK_PRIORITIES[0],
  medium: TASK_PRIORITIES[1],
  low: TASK_PRIORITIES[2],
}

const TASK_PRIORITY_RANK: Record<string, number> = { urgent: 0, high: 1, medium: 2, low: 3 }
const taskPriorityRank = (p?: string | null) => TASK_PRIORITY_RANK[(p || 'medium').toLowerCase()] ?? 2

/** Start-of-day epoch for a due date (Infinity when unset). */
function dueDayStart(value?: string | null): number {
  const t = value ? Date.parse(value) : NaN
  if (Number.isNaN(t)) return Infinity
  const d = new Date(t)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

type DayGroupKey = 'overdue' | 'today' | 'week' | 'later' | 'none'
const DAY_GROUPS: { key: DayGroupKey; label: string }[] = [
  { key: 'overdue', label: 'Overdue' },
  { key: 'today', label: 'Due today' },
  { key: 'week', label: 'This week' },
  { key: 'later', label: 'Later' },
  { key: 'none', label: 'No due date' },
]
/** Which day bucket a due date falls into, relative to today. */
function dayGroupOf(value?: string | null): DayGroupKey {
  const ms = dueDayStart(value)
  if (ms === Infinity) return 'none'
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const diff = Math.round((ms - today.getTime()) / 86_400_000)
  if (diff < 0) return 'overdue'
  if (diff === 0) return 'today'
  if (diff <= 7) return 'week'
  return 'later'
}

const OTHER_TASKS_SECTION = 'Other Tasks'

const TASK_TYPES = [
  { id: 'general', label: 'Other task' },
  { id: 'evidence', label: 'Evidence' },
  { id: 'medical', label: 'Medical records' },
  { id: 'client', label: 'Client follow-up' },
  { id: 'demand', label: 'Demand prep' },
  { id: 'negotiation', label: 'Negotiation' },
  { id: 'filing', label: 'Filing / court' },
  { id: 'deadline', label: 'Deadline' },
]

// Display-only labels. `coach` and `question` are system-generated, so they are
// kept out of TASK_TYPES (the manual-create dropdown) but still need a name here.
const TASK_TYPE_LABEL: Record<string, string> = {
  ...Object.fromEntries(TASK_TYPES.map((t) => [t.id, t.label])),
  coach: 'AI Coach',
  question: 'Plaintiff questions',
}

interface TaskFormState {
  title: string
  dueDate: string
  priority: string
  taskType: string
  /** JSON `[phase, stage]` from the case Workflow; '' files the task under General. */
  section: string
  assignedRole: string
  assignedUserId: string
  notes: string
}

const EMPTY_TASK_FORM: TaskFormState = {
  title: '',
  dueDate: '',
  priority: 'medium',
  taskType: 'general',
  section: '',
  assignedRole: 'attorney',
  assignedUserId: '',
  notes: '',
}

function isAutoIntakeMilestone(title: string): boolean {
  return (
    /confirm signed (retainer|representation)/i.test(title) ||
    /complete conflict check/i.test(title) ||
    /open matter.*conflict check/i.test(title) ||
    /^run conflict check$/i.test(title) ||
    /^send retainer to client$/i.test(title)
  )
}

function taskAssigneeLabel(t: {
  title?: string | null
  assignedUserId?: string | null
  assignedTo?: string | null
  assignedRole?: string | null
  createdByName?: string | null
  taskType?: string | null
}): string {
  if (isRoseTask(t)) return t.assignedUserId && t.assignedTo ? t.assignedTo : 'Unassigned'
  // Named person always wins.
  if (t.assignedTo && t.assignedRole !== 'client' && t.assignedRole !== 'plaintiff') return t.assignedTo
  if (t.assignedRole === 'client' || t.assignedRole === 'plaintiff') {
    // Intake auto-milestones are never "for the plaintiff" — that label is confusing here.
    if (t.title && isAutoIntakeMilestone(t.title)) return 'Auto'
    return 'Client'
  }
  // System-completed intake milestones: show Auto, not Paralegal/Plaintiff role noise.
  if (t.title && isAutoIntakeMilestone(t.title)) {
    if (t.assignedUserId && t.assignedTo) return t.assignedTo
    return 'Auto'
  }
  return 'Unassigned'
}

const isDone = (t: TaskRow) => String(t.status || '').toLowerCase() === 'done'

/** Due-date countdown chip (overdue / today / soon / later). */
function dueChip(dueDate?: string | null): { label: string; cls: string } | null {
  if (!dueDate) return null
  const t = Date.parse(dueDate)
  if (Number.isNaN(t)) return null
  const startOfToday = new Date()
  startOfToday.setHours(0, 0, 0, 0)
  const d = Math.floor((new Date(t).setHours(0, 0, 0, 0) - startOfToday.getTime()) / 86_400_000)
  if (d < 0) return { label: `${Math.abs(d)}d overdue`, cls: 'bg-rose-50 text-rose-700 ring-rose-200' }
  if (d === 0) return { label: 'Due today', cls: 'bg-amber-50 text-amber-700 ring-amber-200' }
  if (d <= 7) return { label: `in ${d}d`, cls: 'bg-amber-50 text-amber-700 ring-amber-200' }
  return { label: `in ${d}d`, cls: 'bg-slate-100 text-slate-600 ring-slate-200' }
}

function TaskStat({ label, value, tone }: { label: string; value: number; tone: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white px-3 py-2.5">
      <p className={`text-lg font-bold tabular-nums ${tone}`}>{value}</p>
      <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">{label}</p>
    </div>
  )
}

function TasksPanel({
  leadId,
  tasks,
  reload,
  caseLabel,
  canManage = true,
  isAttorney = true,
  userId = null,
}: {
  leadId: string
  tasks: TaskRow[]
  reload: () => Promise<void> | void
  caseLabel?: string | null
  /** False makes the panel view-only: tasks can be opened and read, but not created, completed, edited, assigned or commented on. */
  canManage?: boolean
  /** Attorney milestones (demand approval, SOL) lock for everyone else. */
  isAttorney?: boolean
  /** For "My tasks". */
  userId?: string | null
}) {
  const navigate = useNavigate()
  const [msg, setMsg] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [formOpen, setFormOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [form, setForm] = useState<TaskFormState>(EMPTY_TASK_FORM)
  const [detailTaskId, setDetailTaskId] = useState<string | null>(null)
  const [taskToDelete, setTaskToDelete] = useState<TaskRow | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [mergeOpen, setMergeOpen] = useState(false)
  const [merging, setMerging] = useState(false)
  const [groupBy, setGroupBy] = useState<'work' | 'workflow' | 'due'>('work')
  const [filter, setFilter] = useState<TaskFilter>('open')
  // Parents expand by default while they hold open work; completed work stays behind each parent's "Show completed".
  const [parentOpen, setParentOpen] = useState<Record<string, boolean>>({})
  // Explicit open/closed choices per section; unset sections collapse once every task is done.
  const [sectionOpenOverride, setSectionOpenOverride] = useState<Record<string, boolean>>({})
  const [showDoneFor, setShowDoneFor] = useState<Record<string, boolean>>({})
  const [groupOpen, setGroupOpen] = useState<Record<string, boolean>>({})
  const [colleagues, setColleagues] = useState<FirmColleague[]>([])
  const [workflowPhases, setWorkflowPhases] = useState<{ phase: string; stages: string[] }[]>([])

  useEffect(() => {
    getFirmColleagues({ includeSelf: true })
      .then((res) => setColleagues(Array.isArray(res?.colleagues) ? res.colleagues : []))
      .catch(() => setColleagues([]))
  }, [])

  useEffect(() => {
    getCaseWorkflow(leadId)
      .then((res) => {
        const phases = [...(res?.workflow?.phases ?? [])].sort((a, b) => a.order - b.order)
        setWorkflowPhases(
          phases
            .map((p) => ({
              phase: p.name,
              stages: [...p.stages].sort((a, b) => a.order - b.order).map((s) => s.name).filter(Boolean),
            }))
            .filter((p) => p.phase && p.stages.length),
        )
      })
      .catch(() => setWorkflowPhases([]))
  }, [leadId])

  const load = async () => {
    await reload()
  }

  const assignTask = async (t: TaskRow, value: string) => {
    setBusy(t.id)
    try {
      if (!value) {
        // Clearing an auto-milestone override returns it to system/Auto handling.
        await updateLeadTask(leadId, t.id, {
          assignedUserId: null,
          assignedTo: null,
          assignedRole: isAutoIntakeMilestone(t.title) ? 'attorney' : null,
        })
      } else {
        await updateLeadTask(leadId, t.id, { assignedUserId: value })
      }
      await load()
    } catch (err: any) {
      flash('err', err?.response?.data?.error || 'Failed to assign task.')
    } finally {
      setBusy(null)
    }
  }

  const goCaseSection = (section: string) => {
    navigate(`/attorney-dashboard/cases/${leadId}/${section}`)
  }

  const checkPoliceCollectForTask = async (t: TaskRow) => {
    if (isDone(t)) {
      goCaseSection(sectionForTaskAction('collect_police', { done: isDone(t) })!)
      return
    }
    setBusy(t.id)
    let onFile = false
    try {
      // Best-effort: mark done when a report is already on file, then always open Documents.
      const res = await checkPoliceReportCollect(leadId)
      onFile = Boolean(res.reportOnFile)
      if (res.reportOnFile && res.completedTasks) {
        flash('ok', 'Police/incident report is on file — collect task marked done.')
        await load()
      }
    } catch {
      // Ignore — Collect's job is to open Documents either way.
    } finally {
      setBusy(null)
      goCaseSection(sectionForTaskAction('collect_police', { done: onFile })!)
    }
  }

  const checkEvidenceCollectForTask = async (t: TaskRow, kind: 'medical_records' | 'bills') => {
    const taskKind = kind === 'medical_records' ? 'collect_medical_records' : 'collect_bills'
    if (isDone(t)) {
      goCaseSection(sectionForTaskAction(taskKind, { done: true })!)
      return
    }
    setBusy(t.id)
    let onFile = false
    try {
      const res = await checkEvidenceCollect(leadId, kind)
      onFile = Boolean(res.onFile)
      if (res.onFile && res.completedTasks) {
        flash('ok', `${res.label} on file — collect task marked done.`)
        await load()
      }
    } catch {
      // Ignore — Collect still opens Documents.
    } finally {
      setBusy(null)
      goCaseSection(sectionForTaskAction(taskKind, { done: onFile })!)
    }
  }

  const checkConfirmSignedForTask = async (t: TaskRow) => {
    if (isDone(t)) {
      goCaseSection('documents?view=signatures')
      return
    }
    setBusy(t.id)
    try {
      const res = await confirmRetainerSigned(leadId)
      if (res.signed) {
        flash(
          'ok',
          res.alreadyDone
            ? `Retainer already signed${res.title ? ` (“${res.title}”)` : ''}. Opening Documents.`
            : `Retainer signed${res.title ? ` (“${res.title}”)` : ''} — confirm task marked done.`,
        )
        await load()
        if (res.alreadyDone) goCaseSection('documents?view=signatures')
      } else {
        flash(
          'err',
          'No signed retainer found yet. Opening Documents so you can remind the client or wait for signature.',
        )
        goCaseSection('documents?view=signatures')
      }
    } catch (err: any) {
      flash('err', err?.response?.data?.error || 'Failed to check retainer signature status.')
    } finally {
      setBusy(null)
    }
  }

  const runConflictCheckForTask = async (t: TaskRow) => {
    setBusy(t.id)
    try {
      const res = await runLeadConflictCheck(leadId, { phase: 'post_acquire' })
      const risk = String(res?.conflictCheck?.riskLevel || res?.details?.riskLevel || 'low')
      const type = String(res?.conflictCheck?.conflictType || res?.details?.conflictType || 'none')
      flash(
        'ok',
        type === 'none' || risk === 'low'
          ? 'Conflict check complete — no issues found. Step marked done.'
          : `Conflict check complete — ${risk} risk (${type}). Review the result; step marked done.`,
      )
      await load()
    } catch (err: any) {
      flash('err', err?.response?.data?.error || 'Failed to run conflict check.')
    } finally {
      setBusy(null)
    }
  }

  const checkHipaaForTask = async (t: TaskRow) => {
    // GET /tasks re-syncs and auto-completes when consent or a signed envelope is on file.
    setBusy(t.id)
    try {
      await load()
    } finally {
      setBusy(null)
      goCaseSection(sectionForTaskAction('send_hipaa', { done: isDone(t) })!)
    }
  }

  const sendWelcomePacketForTask = async (t: TaskRow) => {
    if (isDone(t)) {
      goCaseSection('documents?view=signatures')
      return
    }
    setBusy(t.id)
    try {
      const res = await sendWelcomePacket(leadId)
      const sent = [res.retainer?.title, res.hipaa?.title, ...(res.templates || []).map((e) => e.title)].filter(Boolean)
      const failedNote = res.failed?.length ? ` ${res.failed.length} document(s) could not be sent.` : ''
      flash(
        res.failed?.length ? 'err' : 'ok',
        `Welcome packet sent to ${res.signerEmail}: ${sent.length} document${sent.length === 1 ? '' : 's'} for signature.${failedNote}`,
      )
      await load()
    } catch (err: any) {
      const data = err?.response?.data
      flash('err', data?.error || data?.detail || 'Failed to send the welcome packet.')
      if (data?.code === 'missing_client_contact') goCaseSection('client-info')
      else if (data?.code === 'packet_already_sent' || data?.code === 'no_hipaa_provider') goCaseSection('documents?view=signatures')
    } finally {
      setBusy(null)
    }
  }

  const runPrimaryAction = async (t: TaskRow, kind: TaskPrimaryActionKind) => {
    trackFeature('task_primary_action', leadId)
    if (kind === 'send_welcome') {
      await sendWelcomePacketForTask(t)
      return
    }
    if (kind === 'run_conflict') {
      if (!isDone(t)) await runConflictCheckForTask(t)
      return
    }
    if (kind === 'check_retainer') {
      await checkConfirmSignedForTask(t)
      return
    }
    if (kind === 'send_hipaa') {
      await checkHipaaForTask(t)
      return
    }
    if (kind === 'collect_police') {
      await checkPoliceCollectForTask(t)
      return
    }
    if (kind === 'collect_medical_records') {
      await checkEvidenceCollectForTask(t, 'medical_records')
      return
    }
    if (kind === 'collect_bills') {
      await checkEvidenceCollectForTask(t, 'bills')
      return
    }
    if (kind === 'open_task_detail') {
      setDetailTaskId(t.id)
      return
    }
    const section = sectionForTaskAction(kind, { done: isDone(t) })
    if (section) goCaseSection(section)
  }

  const primaryActionIcon = (kind: TaskPrimaryActionKind) => {
    switch (kind) {
      case 'run_conflict':
        return ShieldAlert
      case 'open_insurance':
      case 'request_insurance':
        return Shield
      case 'collect_bills':
      case 'open_damages':
        return Receipt
      case 'collect_police':
      case 'collect_medical_records':
      case 'open_evidence':
        return FolderOpen
      case 'open_overview':
      case 'open_task_detail':
        return LayoutDashboard
      case 'open_medical':
        return Stethoscope
      case 'open_liability':
      case 'open_demand':
        return Gavel
      case 'open_negotiation':
        return Handshake
      case 'open_settlement':
        return Scale
      case 'open_workflow':
        return Workflow
      case 'send_welcome':
        return Send
      default:
        return PenLine
    }
  }

  const toggleSelected = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  // The plaintiff-questions task is rebuilt from scratch on every AI run, so it
  // cannot take part in a merge in either direction.
  const mergeable = tasks.filter((t) => selected.has(t.id) && t.taskType !== 'question')
  const excludedFromMerge = selected.size - mergeable.length

  const mergeTasks = async (survivorId: string) => {
    setMerging(true)
    try {
      const result = await mergeLeadTasks(leadId, survivorId, mergeable.filter((t) => t.id !== survivorId).map((t) => t.id))
      flash('ok', `Merged ${result.mergedCount + 1} tasks into "${result.title}".`)
      setSelected(new Set())
      setMergeOpen(false)
      await load()
    } catch (e: any) {
      flash('err', e?.response?.data?.error || 'Could not merge those tasks.')
    } finally {
      setMerging(false)
    }
  }

  const flash = (tone: 'ok' | 'err', text: string) => {
    setMsg({ tone, text })
    window.setTimeout(() => setMsg(null), 3500)
  }

  const openCreate = () => {
    setEditingId(null)
    setForm(EMPTY_TASK_FORM)
    setFormOpen(true)
  }


  const closeForm = () => {
    setFormOpen(false)
    setEditingId(null)
    setForm(EMPTY_TASK_FORM)
  }

  const submit = async () => {
    if (!form.title.trim()) {
      flash('err', 'Task title is required.')
      return
    }
    setBusy('save')
    const [sectionPhase, sectionStage] = form.section ? (JSON.parse(form.section) as [string, string]) : [null, null]
    const payload = {
      title: form.title.trim(),
      dueDate: form.dueDate || null,
      priority: form.priority,
      ...(workflowPhases.length
        ? {
            taskType: form.assignedRole === 'client' ? 'client' : 'general',
            workflowPhase: sectionPhase,
            workflowStage: sectionStage,
          }
        : { taskType: form.taskType }),
      assignedRole: form.assignedRole,
      assignedUserId: form.assignedRole === 'client' ? null : form.assignedUserId || null,
      notes: form.notes.trim() || null,
    }
    try {
      if (editingId) {
        await updateLeadTask(leadId, editingId, payload)
        flash('ok', 'Task updated.')
      } else {
        await createLeadTask(leadId, payload)
        flash('ok', 'Task added.')
      }
      closeForm()
      await load()
    } catch (err: any) {
      flash('err', err?.response?.data?.error || 'Failed to save task.')
    } finally {
      setBusy(null)
    }
  }

  const toggleDone = async (t: TaskRow) => {
    setBusy(t.id)
    try {
      const nextStatus = isDone(t) ? 'open' : 'done'
      const res = await updateLeadTask(leadId, t.id, { status: nextStatus })
      await load()
      const unlock = res?.stageUnlock
      if (nextStatus === 'done' && unlock?.newTasks > 0) {
        flash(
          'ok',
          `Next stage unlocked — ${unlock.newTasks} new task${unlock.newTasks === 1 ? '' : 's'}.`,
        )
      }
    } catch (err: any) {
      flash('err', err?.response?.data?.error || 'Failed to update task.')
    } finally {
      setBusy(null)
    }
  }

  const remove = (t: TaskRow) => setTaskToDelete(t)

  const [deletedOpen, setDeletedOpen] = useState(false)
  const [deletedTasks, setDeletedTasks] = useState<DeletedLeadTask[] | null>(null)
  const loadDeleted = useCallback(async () => {
    try {
      setDeletedTasks(await getDeletedLeadTasks(leadId))
    } catch {
      setDeletedTasks([])
    }
  }, [leadId])
  useEffect(() => {
    if (deletedOpen) void loadDeleted()
  }, [deletedOpen, loadDeleted])

  const restore = async (t: DeletedLeadTask) => {
    setBusy(t.id)
    try {
      await restoreLeadTask(leadId, t.id)
      flash('ok', `Restored "${t.title}".`)
      await Promise.all([load(), loadDeleted()])
    } catch (err: any) {
      flash('err', err?.response?.data?.error || 'Failed to restore task.')
    } finally {
      setBusy(null)
    }
  }

  const confirmRemove = async () => {
    const t = taskToDelete
    if (!t) return
    setBusy(t.id)
    try {
      await deleteLeadTask(leadId, t.id)
      flash('ok', 'Task deleted. Restore it from Deleted tasks below.')
      setTaskToDelete(null)
      await load()
      if (deletedOpen) void loadDeleted()
    } catch (err: any) {
      flash('err', err?.response?.data?.error || 'Failed to delete task.')
    } finally {
      setBusy(null)
    }
  }

  const setApproval = async (t: TaskRow, approved: boolean) => {
    setBusy(t.id)
    try {
      if (approved) await approveLeadTask(leadId, t.id)
      else await unapproveLeadTask(leadId, t.id)
      flash(
        'ok',
        approved
          ? 'Task approved. It is now live and assigned.'
          : 'Approval taken back. The task is un-assigned and back in review.',
      )
      await load()
    } catch (err: any) {
      flash('err', err?.response?.data?.error || `Failed to ${approved ? 'approve' : 'unapprove'} task.`)
    } finally {
      setBusy(null)
    }
  }

  const generate = async () => {
    setBusy('generate')
    try {
      const res = await createLeadTasksFromReadiness(leadId)
      flash('ok', res?.createdCount ? `Added ${res.createdCount} task${res.createdCount === 1 ? '' : 's'} from case readiness.` : 'No new tasks needed. The case is on track.')
      await load()
    } catch (err: any) {
      flash('err', err?.response?.data?.error || 'Failed to generate tasks.')
    } finally {
      setBusy(null)
    }
  }

  const addSol = async () => {
    setBusy('sol')
    try {
      await createLeadSolTask(leadId)
      flash('ok', 'Statute-of-limitations deadline added.')
      await load()
    } catch (err: any) {
      flash('err', err?.response?.data?.error || 'Failed to add SOL deadline.')
    } finally {
      setBusy(null)
    }
  }

  const filterCtx = { userId }
  // Rose's suggestions are not work until someone accepts them: they live in the tray.
  const suggestions = tasks.filter(isAwaitingReview)
  const work = tasks.filter((t) => !isAwaitingReview(t))
  const counts = filterCounts(work, filterCtx)
  // Under All open, completed tasks stay in their groups behind "Show completed"; other filters are about open work.
  const listed = work.filter((t) =>
    isDone(t) ? filter === 'open' : matchesFilter(t, filter, filterCtx) || Boolean(t.protectedMilestone),
  )
  const parents = groupByParent(work, filter, filterCtx)

  // Open first, then by due date (soonest/overdue first), then priority, then
  // title. Done tasks stay in the same groups — they just sort below open ones.
  const sortListed = (list: TaskRow[]) =>
    [...list].sort(
      (a, b) =>
        Number(isDone(a)) - Number(isDone(b)) ||
        dueDayStart(a.dueDate) - dueDayStart(b.dueDate) ||
        taskPriorityRank(a.priority) - taskPriorityRank(b.priority) ||
        (a.title || '').localeCompare(b.title || ''),
    )

  const listedByDay = DAY_GROUPS.map((g) => ({
    ...g,
    items: sortListed(listed.filter((t) => dayGroupOf(t.dueDate) === g.key)),
  })).filter((g) => g.items.length)

  type WorkflowStageGroup = { stage: string; stageOrder: number; items: TaskRow[] }
  type WorkflowPhaseGroup = { phase: string; phaseOrder: number; stages: WorkflowStageGroup[]; count: number }

  const listedByWorkflow: WorkflowPhaseGroup[] = (() => {
    const phaseMap = new Map<string, WorkflowPhaseGroup>()
    for (const t of listed) {
      const phase = (t.workflowPhase || '').trim() || OTHER_TASKS_SECTION
      const phaseOrder = typeof t.workflowPhaseOrder === 'number' ? t.workflowPhaseOrder : 999
      const stage = (t.workflowStage || '').trim() || (phase === OTHER_TASKS_SECTION ? OTHER_TASKS_SECTION : 'Tasks')
      const stageOrder = typeof t.workflowStageOrder === 'number' ? t.workflowStageOrder : 999
      const phaseKey = `${phaseOrder}:${phase}`
      if (!phaseMap.has(phaseKey)) {
        phaseMap.set(phaseKey, { phase, phaseOrder, stages: [], count: 0 })
      }
      const pg = phaseMap.get(phaseKey)!
      let sg = pg.stages.find((s) => s.stage === stage)
      if (!sg) {
        sg = { stage, stageOrder, items: [] }
        pg.stages.push(sg)
      }
      sg.items.push(t)
      pg.count += 1
    }
    const phases = [...phaseMap.values()].sort((a, b) => a.phaseOrder - b.phaseOrder || a.phase.localeCompare(b.phase))
    // Within a stage, the attorney's Workflow order wins; tasks with no linked
    // step fall in after the ordered ones, by due date as elsewhere.
    const stepOrder = (t: TaskRow) => (typeof t.workflowStepOrder === 'number' ? t.workflowStepOrder : Number.MAX_SAFE_INTEGER)
    for (const p of phases) {
      p.stages.sort((a, b) => a.stageOrder - b.stageOrder || a.stage.localeCompare(b.stage))
      for (const s of p.stages) {
        s.items = sortListed(s.items).sort(
          (a, b) => Number(isDone(a)) - Number(isDone(b)) || stepOrder(a) - stepOrder(b),
        )
      }
    }
    return phases
  })()

  const hasWorkflowGroups =
    workflowPhases.length > 0 || tasks.some((t) => Boolean(t.workflowPhase || t.workflowStage))

  const toggleShowDone = (key: string) => setShowDoneFor((prev) => ({ ...prev, [key]: !prev[key] }))
  const toggleGroup = (key: string, open: boolean) => setGroupOpen((prev) => ({ ...prev, [key]: !open }))

  // Completed tasks stay out of view until asked for, and tasks sharing a parent
  // workflow (retainer, defendant insurance, …) render under one expandable row.
  const renderTaskList = (sectionKey: string, items: TaskRow[], listClass = 'divide-y divide-slate-100') => {
    const showDone = Boolean(showDoneFor[sectionKey])
    const doneCount = items.filter(isDone).length
    const visible = showDone ? items : items.filter((t) => !isDone(t))
    const groupSize = new Map<string, number>()
    for (const t of items) {
      if (t.objectiveGroup) groupSize.set(t.objectiveGroup.key, (groupSize.get(t.objectiveGroup.key) ?? 0) + 1)
    }
    type Entry = { kind: 'task'; task: TaskRow } | { kind: 'group'; key: string; label: string; members: TaskRow[] }
    const entries: Entry[] = []
    const placed = new Set<string>()
    for (const t of visible) {
      const g = t.objectiveGroup
      if (!g || (groupSize.get(g.key) ?? 0) < 2) {
        entries.push({ kind: 'task', task: t })
        continue
      }
      if (placed.has(g.key)) continue
      placed.add(g.key)
      entries.push({ kind: 'group', key: g.key, label: g.label, members: visible.filter((m) => m.objectiveGroup?.key === g.key) })
    }
    return (
      <>
        {entries.length ? (
          <ul className={listClass}>
            {entries.map((e) => {
              if (e.kind === 'task') return renderTask(e.task)
              const all = items.filter((m) => m.objectiveGroup?.key === e.key)
              const groupDone = all.filter(isDone).length
              const stateKey = `${sectionKey}:${e.key}`
              const open = groupOpen[stateKey] ?? true
              return (
                <li key={stateKey}>
                  <button
                    type="button"
                    onClick={() => toggleGroup(stateKey, open)}
                    aria-expanded={open}
                    className="flex w-full items-center justify-between gap-2 px-4 py-2.5 text-left transition hover:bg-slate-50"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      {open ? <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" /> : <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />}
                      <span className="truncate text-sm font-semibold text-slate-800">{e.label}</span>
                    </span>
                    <span className="shrink-0 text-[11px] font-semibold text-slate-500">
                      {groupDone} of {all.length} done
                    </span>
                  </button>
                  {open ? <ul className="ml-6 divide-y divide-slate-100 border-l border-slate-100">{e.members.map(renderTask)}</ul> : null}
                </li>
              )
            })}
          </ul>
        ) : null}
        {doneCount > 0 ? (
          <button
            type="button"
            onClick={() => toggleShowDone(sectionKey)}
            className="w-full px-4 py-2 text-left text-xs font-medium text-slate-500 transition hover:bg-slate-50 hover:text-slate-700"
          >
            {showDone ? 'Hide completed' : `Show ${doneCount} completed`}
          </button>
        ) : null}
      </>
    )
  }

  const sectionIsOpen = (key: string, items: TaskRow[]) =>
    sectionOpenOverride[key] ?? !(items.length > 0 && items.every(isDone))
  const toggleSection = (key: string, items: TaskRow[]) =>
    setSectionOpenOverride((prev) => ({ ...prev, [key]: !sectionIsOpen(key, items) }))

  // Fixed footprint so Run / Send / Collect / Review / Approve all align in the column.
  const taskActionBtn =
    'inline-flex h-7 w-[5.5rem] shrink-0 items-center justify-center gap-1 rounded-md px-1.5 text-[11px] font-semibold transition'

  const renderTask = (t: TaskRow) => {
    const p = PRIORITY_META[String(t.priority || 'medium').toLowerCase()] || PRIORITY_META.medium
    const chip = dueChip(t.dueDate)
    const taskDone = isDone(t)
    const rowBusy = busy === t.id
    const lock = milestoneLock(t, isAttorney)
    const pinned = isPinnedMilestone(t, filter, filterCtx)
    return (
      <li key={t.id} className={`group flex items-start gap-3 px-4 py-3 ${selected.has(t.id) ? 'bg-brand-50/60' : ''}`}>
        <input
          type="checkbox"
          checked={selected.has(t.id)}
          onChange={() => toggleSelected(t.id)}
          disabled={!canManage || t.taskType === 'question' || Boolean(lock?.structural)}
          aria-label={`Select ${t.title}`}
          title={
            t.taskType === 'question'
              ? 'The plaintiff questions task is maintained automatically and cannot be merged'
              : 'Select this task. Select multiple tasks, then Merge to combine them.'
          }
          className="mt-1 h-4 w-4 shrink-0 rounded border-slate-300 text-brand-600 focus:ring-brand-400 disabled:opacity-40"
        />
        {lock?.checkbox && !taskDone ? (
          <span className="mt-0.5 shrink-0 text-amber-500" title={lock.reason} aria-label={lock.reason}>
            <Lock className="h-5 w-5" />
          </span>
        ) : (
        <button
          onClick={() => toggleDone(t)}
          disabled={rowBusy || !canManage || (taskDone && Boolean(lock?.structural))}
          className="mt-0.5 shrink-0 text-slate-300 transition hover:text-emerald-500 disabled:opacity-50"
          aria-label={taskDone ? 'Mark task open' : 'Mark task done'}
          title={lock?.reason ?? (taskDone ? 'Mark as open' : 'Mark as done')}
        >
          {rowBusy ? (
            <Loader2 className="h-5 w-5 animate-spin text-slate-400" />
          ) : taskDone ? (
            <CheckCircle2 className="h-5 w-5 text-emerald-500" />
          ) : (
            <Circle className="h-5 w-5" />
          )}
        </button>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {(() => {
              const help = resolveTaskHelpTooltip(t)
              return (
                <>
                  <button
                    type="button"
                    onClick={() => setDetailTaskId(t.id)}
                    title={help || undefined}
                    className={`text-left text-sm font-medium transition hover:text-brand-700 hover:underline ${taskDone ? 'text-slate-400 line-through' : 'text-slate-800'}`}
                  >
                    {t.title}
                  </button>
                  {help ? (
                    <span className="group/help relative z-20 inline-flex shrink-0">
                      <button
                        type="button"
                        className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-slate-100 text-[11px] font-bold text-slate-600 ring-1 ring-inset ring-slate-300 transition hover:bg-brand-50 hover:text-brand-700 hover:ring-brand-300"
                        aria-label={`About: ${t.title}`}
                        title={help}
                        onClick={(e) => {
                          e.preventDefault()
                          e.stopPropagation()
                        }}
                      >
                        i
                      </button>
                      <span
                        role="tooltip"
                        className="pointer-events-none absolute left-0 top-full z-50 mt-1.5 hidden w-72 rounded-lg border border-slate-200 bg-white p-3 text-left text-xs font-normal normal-case leading-relaxed text-slate-600 shadow-lg group-hover/help:block group-focus-within/help:block"
                      >
                        <span className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                          What this means
                        </span>
                        {help}
                      </span>
                    </span>
                  ) : null}
                </>
              )
            })()}
            {!taskDone && chip ? (
              <span className={`inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${chip.cls}`}>
                {chip.label}
              </span>
            ) : null}
            <TaskOriginBadge taskType={t.taskType} />
            {t.protectedMilestone && !taskDone ? (
              <span
                className="inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800 ring-1 ring-inset ring-amber-200"
                title={lock?.reason ?? 'Attorney milestone'}
              >
                <Lock className="h-3 w-3" /> Attorney milestone
              </span>
            ) : null}
            {pinned ? (
              <span
                className="inline-flex shrink-0 items-center rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600 ring-1 ring-inset ring-slate-200"
                title="Attorney milestones stay visible under every filter. Not counted in this filter."
              >
                Pinned · not in filter
              </span>
            ) : null}
            {t.waitingOn && !taskDone ? (
              <span
                className="inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-700 ring-1 ring-inset ring-amber-200"
                title={`Waiting on ${t.waitingOn.who} since ${formatDate(t.waitingOn.since)}`}
              >
                <Hourglass className="h-3 w-3" /> {waitingLabel(t.waitingOn)}
              </span>
            ) : null}
            {t.reviewStatus === 'pending' ? (
              <span
                className="inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-700 ring-1 ring-inset ring-amber-200"
                title="Awaiting case-manager review: approve to assign it and make it live"
              >
                <ShieldAlert className="h-3 w-3" /> Pending review
              </span>
            ) : t.reviewStatus === 'approved' ? (
              <span
                className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-200"
                title="Reviewed and approved: unapprove to send it back"
              >
                <BadgeCheck className="h-3 w-3" /> Approved
              </span>
            ) : null}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
            {!taskDone ? (
              <span className={`inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 font-semibold ring-1 ring-inset ${p.badge}`}>
                <span className={`h-1.5 w-1.5 rounded-full ${p.dot}`} /> {p.label}
              </span>
            ) : null}
            {t.taskType && t.taskType !== 'general' && !isAiTask(t.taskType) ? (
              <span>{TASK_TYPE_LABEL[t.taskType] || t.taskType}</span>
            ) : null}
            {t.dueDate ? <span className="inline-flex items-center gap-1"><CalendarClock className="h-3 w-3" />{formatDate(t.dueDate)}</span> : null}
            {taskDone && t.completedAt ? <span className="text-emerald-600">Done {formatDate(t.completedAt)}</span> : null}
          </div>
          {t.notes && !(groupBy === 'workflow' && t.notes.startsWith('From workflow:')) ? (
            <p className="mt-1 text-xs leading-relaxed text-slate-500">{t.notes}</p>
          ) : null}
        </div>
        {/*
          Assign sits in its own fixed-width column so Approve / edit / delete
          never shove it left — otherwise pending-review rows look misaligned.
        */}
        <div className="flex w-[11rem] shrink-0 items-center self-center">
          {/*
            Auto intake milestones stay assignable so an attorney can override
            the system default and put a person on the row. Other completed
            tasks keep a read-only label.
          */}
          {!taskDone || isAutoIntakeMilestone(t.title) ? (
            <span
              className={`inline-flex h-7 w-full items-center gap-1 rounded-md px-1.5 text-xs ${
                t.assignedUserId
                  ? 'bg-indigo-50 text-indigo-700 ring-1 ring-indigo-200'
                  : isAutoIntakeMilestone(t.title)
                    ? 'bg-slate-50 text-slate-600 ring-1 ring-slate-200'
                    : 'text-slate-500 ring-1 ring-slate-200'
              }`}
              title={
                isAutoIntakeMilestone(t.title)
                  ? 'System-handled by default — pick a teammate to assign'
                  : 'Assign task'
              }
            >
              <User className="h-3.5 w-3.5 shrink-0" />
              <select
                value={t.assignedUserId || ''}
                disabled={rowBusy || (t.reviewStatus === 'pending' && !isRoseTask(t)) || !canManage}
                onChange={(e) => void assignTask(t, e.target.value)}
                aria-label={`Assign ${t.title}`}
                className="min-w-0 flex-1 truncate bg-transparent text-xs focus:outline-none disabled:opacity-50"
              >
                {isAutoIntakeMilestone(t.title) || !t.assignedUserId ? (
                  <option value="">{isAutoIntakeMilestone(t.title) ? 'Auto' : 'Pick a teammate'}</option>
                ) : null}
                {colleagues.map((m) => (
                  <option key={m.userId} value={m.userId}>
                    {m.name}
                  </option>
                ))}
              </select>
            </span>
          ) : (
            <span
              className="inline-flex h-7 w-full items-center gap-1 truncate px-1.5 text-xs text-slate-500"
              title={taskAssigneeLabel(t)}
            >
              <User className="h-3.5 w-3.5 shrink-0" />
              {taskAssigneeLabel(t)}
            </span>
          )}
        </div>
        <div className="flex w-[5.5rem] shrink-0 items-center justify-end self-center">
          {(() => {
            // Pending AI tasks must be approved before domain actions are useful.
            if (t.reviewStatus === 'pending') {
              if (!canManage) return <span className="text-[11px] font-medium text-slate-400">In review</span>
              return (
                <button
                  onClick={() => void setApproval(t, true)}
                  disabled={rowBusy}
                  className={`${taskActionBtn} bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50`}
                  title="Add Task: assign it and make it live"
                >
                  <BadgeCheck className="h-3.5 w-3.5 shrink-0" /> Add Task
                </button>
              )
            }
            const primary = canManage ? resolveTaskPrimaryAction(t) : null
            if (primary) {
              const ActionIcon = primaryActionIcon(primary.kind)
              const label = taskDone && primary.doneLabel ? primary.doneLabel : primary.label
              const hint = taskDone && primary.doneHint ? primary.doneHint : primary.hint
              const conflictDone = primary.kind === 'run_conflict' && taskDone
              const needsBusy =
                primary.kind === 'run_conflict' ||
                primary.kind === 'check_retainer' ||
                primary.kind === 'send_hipaa' ||
                primary.kind === 'collect_police'
              const tone =
                primary.kind === 'run_conflict'
                  ? taskDone
                    ? 'cursor-not-allowed bg-slate-200 text-slate-500'
                    : 'bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50'
                  : taskDone
                    ? 'bg-slate-200 text-slate-600 hover:bg-slate-300'
                    : 'bg-violet-600 text-white hover:bg-violet-700'
              return (
                <button
                  type="button"
                  onClick={() => void runPrimaryAction(t, primary.kind)}
                  disabled={rowBusy || conflictDone}
                  className={`${taskActionBtn} disabled:opacity-50 ${tone}`}
                  title={hint}
                >
                  {rowBusy && needsBusy ? (
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                  ) : (
                    <ActionIcon className="h-3.5 w-3.5 shrink-0" />
                  )}
                  {label}
                </button>
              )
            }
            if (t.reviewStatus === 'approved' && !taskDone && canManage) {
              return (
                <button
                  onClick={() => void setApproval(t, false)}
                  disabled={rowBusy}
                  className="grid h-7 w-7 place-items-center rounded-lg text-slate-400 opacity-0 transition hover:bg-amber-50 hover:text-amber-600 disabled:opacity-50 group-hover:opacity-100"
                  aria-label="Unapprove task"
                  title="Unapprove: un-assign it and send it back for review"
                >
                  <Undo2 className="h-3.5 w-3.5" />
                </button>
              )
            }
            return null
          })()}
        </div>
        <div className="flex w-[3.75rem] shrink-0 items-center justify-end gap-0.5 self-center">
          <button
            onClick={() => setDetailTaskId(t.id)}
            className="grid h-7 w-7 place-items-center rounded-lg text-slate-400 opacity-0 transition hover:bg-slate-100 hover:text-slate-700 group-hover:opacity-100"
            aria-label="Open task details"
            title="Open details"
          >
            <Pencil className="h-3.5 w-3.5" />
          </button>
          {canManage && !lock?.structural && (
            <button
              onClick={() => remove(t)}
              disabled={rowBusy}
              className="grid h-7 w-7 place-items-center rounded-lg text-slate-400 opacity-0 transition hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50 group-hover:opacity-100"
              aria-label={t.reviewStatus === 'pending' ? 'Reject task' : 'Delete task'}
              title={t.reviewStatus === 'pending' ? 'Reject' : 'Delete'}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </li>
    )
  }

  return (
    <div className="space-y-4">
      {detailTaskId ? (
        <TaskDetailModal
          leadId={leadId}
          taskId={detailTaskId}
          caseLabel={caseLabel}
          onClose={() => setDetailTaskId(null)}
          onChanged={() => void load()}
          readOnly={!canManage}
        />
      ) : null}
      <ConfirmDialog
        open={Boolean(taskToDelete)}
        title="Delete task?"
        message={
          taskToDelete ? (
            <>
              <span className="font-semibold">"{taskToDelete.title}"</span> will be removed from the task list. You can
              restore it from Deleted tasks at the bottom of this tab.
            </>
          ) : undefined
        }
        confirmLabel="Delete task"
        busy={Boolean(busy) && busy === taskToDelete?.id}
        onConfirm={() => void confirmRemove()}
        onCancel={() => setTaskToDelete(null)}
      />

      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-1 flex-wrap items-center gap-1.5" role="tablist" aria-label="Filter tasks">
          {TASK_FILTERS.map((f) => {
            const on = filter === f.id
            const n = counts[f.id]
            const alert = !on && n > 0 && (f.id === 'overdue' || f.id === 'unassigned')
            return (
              <button
                key={f.id}
                type="button"
                role="tab"
                aria-selected={on}
                onClick={() => setFilter(f.id)}
                className={`inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-semibold ring-1 ring-inset transition ${
                  on
                    ? 'bg-slate-900 text-white ring-slate-900'
                    : 'bg-white text-slate-600 ring-slate-200 hover:bg-slate-50 hover:text-slate-800'
                }`}
              >
                {f.label}
                <span
                  className={`rounded-full px-1.5 text-[11px] tabular-nums ${
                    on ? 'bg-white/20 text-white' : alert ? (f.id === 'overdue' ? 'bg-rose-100 text-rose-700' : 'bg-amber-100 text-amber-700') : 'bg-slate-100 text-slate-500'
                  }`}
                >
                  {n}
                </span>
              </button>
            )
          })}
        </div>
        <div className={`flex flex-wrap items-center gap-2 ${canManage ? '' : 'hidden'}`}>
          <span className="group relative inline-flex items-center">
            <button
              type="button"
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 shadow-sm transition hover:border-slate-300 hover:bg-slate-50 hover:text-slate-700"
              aria-label="How to merge tasks"
              title="Select multiple tasks with the checkboxes, then Merge to combine them into one."
            >
              <Info className="h-4 w-4" />
            </button>
            <span
              role="tooltip"
              className="pointer-events-none absolute right-0 top-full z-30 mt-2 hidden w-64 rounded-lg border border-slate-200 bg-white p-3 text-left text-xs leading-relaxed text-slate-600 shadow-lg group-hover:block group-focus-within:block"
            >
              <span className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Merge tasks
              </span>
              Select two or more tasks with the checkboxes, then choose <span className="font-semibold text-slate-800">Merge</span> to combine them into a single task.
            </span>
          </span>
          <button
            onClick={generate}
            disabled={busy === 'generate'}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 shadow-sm transition hover:border-slate-400 hover:bg-slate-50 disabled:opacity-60"
            title="Auto-create tasks from the case's readiness blockers"
          >
            {busy === 'generate' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4 text-brand-500" />}
            Auto-generate
          </button>
          {!formOpen && (
            <button
              onClick={openCreate}
              className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3.5 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-brand-700"
            >
              <Plus className="h-4 w-4" /> Add task
            </button>
          )}
        </div>
      </div>

      {msg ? (
        <div
          className={`rounded-xl px-4 py-2.5 text-sm ${
            msg.tone === 'ok' ? 'bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-200' : 'bg-rose-50 text-rose-700 ring-1 ring-inset ring-rose-200'
          }`}
        >
          {msg.text}
        </div>
      ) : null}

      {/* Merge bar — fixed to the viewport so it stays visible when selecting near the bottom. */}
      {selected.size > 0 ? (
        <div className="pointer-events-none fixed inset-x-0 bottom-0 z-40 flex justify-center px-4 pb-4 pt-2">
          <div className="pointer-events-auto flex w-full max-w-3xl flex-wrap items-center gap-3 rounded-xl border border-brand-200 bg-white px-4 py-2.5 text-sm shadow-lg ring-1 ring-brand-100">
            <span className="font-semibold text-slate-700">{selected.size} selected</span>
            {excludedFromMerge > 0 ? (
              <span className="text-xs text-slate-500">
                {excludedFromMerge} cannot be merged (the plaintiff questions task is maintained automatically)
              </span>
            ) : null}
            <div className="ml-auto flex items-center gap-2">
              <button
                onClick={() => setSelected(new Set())}
                className="rounded-lg px-2.5 py-1.5 text-sm font-medium text-slate-600 transition hover:bg-slate-50"
              >
                Clear
              </button>
              <button
                onClick={() => setMergeOpen(true)}
                disabled={mergeable.length < 2}
                title={mergeable.length < 2 ? 'Select at least two mergeable tasks' : 'Merge the selected tasks into one'}
                className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-1.5 text-sm font-semibold text-white shadow-sm transition hover:bg-brand-700 disabled:opacity-50"
              >
                <Merge className="h-4 w-4" /> Merge {mergeable.length > 1 ? mergeable.length : ''}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {mergeOpen ? (
        <MergeTasksDialog
          tasks={mergeable.map((t) => ({ id: t.id, title: t.title, dueDate: t.dueDate, priority: t.priority }))}
          busy={merging}
          onCancel={() => setMergeOpen(false)}
          onConfirm={(survivorId) => void mergeTasks(survivorId)}
        />
      ) : null}

      {/* Add / edit form */}
      {formOpen ? (
        <div className="rounded-xl border border-brand-200 bg-brand-50/40 p-4">
          <div className="mb-3 flex items-center justify-between">
            <h4 className="text-sm font-semibold text-slate-900">{editingId ? 'Edit task' : 'New task'}</h4>
            <button onClick={closeForm} className="grid h-7 w-7 place-items-center rounded-lg text-slate-400 transition hover:bg-white hover:text-slate-600" aria-label="Cancel">
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600">Title *</label>
              <input
                value={form.title}
                onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
                placeholder="e.g. Request updated medical records from Dr. Lin"
                autoFocus
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-brand-500 focus:ring-2 focus:ring-brand-500/30"
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">Due date</label>
                <input
                  type="date"
                  value={form.dueDate}
                  min={todayDateKey()}
                  onChange={(e) => setForm((f) => ({ ...f, dueDate: e.target.value }))}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-brand-500 focus:ring-2 focus:ring-brand-500/30"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">Priority</label>
                <select
                  value={form.priority}
                  onChange={(e) => setForm((f) => ({ ...f, priority: e.target.value }))}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-brand-500 focus:ring-2 focus:ring-brand-500/30"
                >
                  {TASK_PRIORITIES.map((p) => (
                    <option key={p.id} value={p.id}>{p.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">
                  {workflowPhases.length ? 'Workflow section' : 'Type'}
                </label>
                {workflowPhases.length ? (
                  <select
                    value={form.section}
                    onChange={(e) => setForm((f) => ({ ...f, section: e.target.value }))}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-brand-500 focus:ring-2 focus:ring-brand-500/30"
                  >
                    <option value="">Other task</option>
                    {workflowPhases.map((p) => (
                      <optgroup key={p.phase} label={p.phase}>
                        {p.stages.map((s) => (
                          <option key={`${p.phase}:${s}`} value={JSON.stringify([p.phase, s])}>
                            {s}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                ) : (
                <select
                  value={form.taskType}
                  onChange={(e) => {
                    const next = e.target.value
                    setForm((f) => ({ ...f, taskType: next }))
                  }}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-brand-500 focus:ring-2 focus:ring-brand-500/30"
                >
                  {TASK_TYPES.map((t) => (
                    <option key={t.id} value={t.id}>{t.label}</option>
                  ))}
                </select>
                )}
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-600">Assign</label>
                <select
                  value={form.assignedUserId || ''}
                  onChange={(e) => {
                    const next = e.target.value
                    if (!next) {
                      setForm((f) => ({ ...f, assignedRole: 'attorney', assignedUserId: '' }))
                    } else {
                      const member = colleagues.find((m) => m.userId === next)
                      setForm((f) => ({
                        ...f,
                        assignedUserId: next,
                        assignedRole: member?.role || 'attorney',
                      }))
                    }
                  }}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-brand-500 focus:ring-2 focus:ring-brand-500/30"
                >
                  <option value="">Pick a teammate</option>
                  {colleagues.map((m) => (
                    <option key={m.userId} value={m.userId}>
                      {m.name}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-[11px] text-slate-500">
                  Left empty, it goes to the teammate who holds that role on the case.
                </p>
              </div>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600">Notes</label>
              <textarea
                value={form.notes}
                onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
                rows={2}
                placeholder="Optional details or context"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-brand-500 focus:ring-2 focus:ring-brand-500/30"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button onClick={closeForm} className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50">
                Cancel
              </button>
              <button
                onClick={submit}
                disabled={busy === 'save'}
                className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3.5 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-brand-700 disabled:opacity-60"
              >
                {busy === 'save' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                {editingId ? 'Save changes' : 'Add task'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <p className="text-xs text-slate-500">
        Completing a task updates Workflow automatically. Use the Workflow tab for pipeline progress.
      </p>

      <RoseRecommendationsTray
        leadId={leadId}
        suggestions={suggestions}
        canManage={canManage}
        onReview={setDetailTaskId}
        onChanged={load}
        onMessage={flash}
      />

      {work.length ? (
        <div className="flex w-fit items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs font-semibold">
          <button
            type="button"
            onClick={() => setGroupBy('work')}
            className={`rounded-md px-2.5 py-1.5 transition ${
              groupBy === 'work' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700'
            }`}
          >
            By work item
          </button>
          {hasWorkflowGroups ? (
          <button
            type="button"
            onClick={() => setGroupBy('workflow')}
            className={`rounded-md px-2.5 py-1.5 transition ${
              groupBy === 'workflow' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700'
            }`}
          >
            By workflow
          </button>
          ) : null}
          <button
            type="button"
            onClick={() => setGroupBy('due')}
            className={`rounded-md px-2.5 py-1.5 transition ${
              groupBy === 'due' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700'
            }`}
          >
            By due date
          </button>
        </div>
      ) : null}

      {/* Done tasks stay in their group but are hidden behind "Show N completed". */}
      {work.length ? (
        groupBy === 'work' ? (
          <div className="space-y-3">
            {parents.length === 0 ? (
              <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50 px-4 py-6 text-center text-sm text-slate-500">
                Nothing matches {TASK_FILTERS.find((f) => f.id === filter)?.label.toLowerCase()}.
              </p>
            ) : null}
            {parents.map((g) => {
              const key = `parent:${g.key}`
              const open = parentOpen[key] ?? (g.open.length > 0 || g.key === 'deadlines')
              const allDone = g.open.length === 0 && g.total > 0
              return (
                <div key={key} className="overflow-hidden rounded-xl border border-slate-200 bg-white">
                  <button
                    type="button"
                    onClick={() => setParentOpen((prev) => ({ ...prev, [key]: !open }))}
                    aria-expanded={open}
                    className={`flex w-full items-center justify-between gap-3 bg-slate-50/80 px-4 py-2.5 text-left transition hover:bg-slate-100/80 ${open ? 'border-b border-slate-100' : ''}`}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      {open ? (
                        <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
                      ) : (
                        <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
                      )}
                      <h4 className="truncate text-sm font-semibold text-slate-800">{g.label}</h4>
                      {g.hasProtected ? <Lock className="h-3.5 w-3.5 shrink-0 text-amber-500" aria-label="Contains an attorney milestone" /> : null}
                      {!open && g.next ? (
                        <span className="hidden truncate text-xs font-normal text-slate-500 sm:inline">Next: {g.next.title}</span>
                      ) : null}
                    </span>
                    <span
                      className={`shrink-0 text-[11px] font-semibold tabular-nums ${allDone ? 'text-emerald-600' : 'text-slate-500'}`}
                    >
                      {g.doneCount} of {g.total} done
                    </span>
                  </button>
                  {open ? (
                    <>
                      {g.key === 'deadlines' ? (
                        <div className="border-b border-slate-100 p-3">
                          <SolLifecyclePanel leadId={leadId} isAttorney={isAttorney} reloadKey={tasks} onChanged={load} />
                        </div>
                      ) : null}
                      {g.key === 'demand' ? (
                        <DemandApprovalPanel
                          leadId={leadId}
                          approvalTaskId={g.open.find((t) => t.protectedMilestone === 'demand_approve')?.id ?? null}
                          attorneyName={(() => {
                            const u = getStoredUser<{ firstName?: string; lastName?: string }>('user')
                            return [u?.firstName, u?.lastName].filter(Boolean).join(' ') || null
                          })()}
                          reloadKey={tasks}
                          onChanged={load}
                          onOpenDemand={() => navigate(`/attorney-dashboard/cases/${leadId}/demand`)}
                        />
                      ) : null}
                      {renderTaskList(key, [...g.open, ...g.completed])}
                    </>
                  ) : null}
                </div>
              )
            })}
          </div>
        ) : groupBy === 'workflow' && hasWorkflowGroups ? (
          <div className="space-y-4">
            {listedByWorkflow.map((phase) => {
              const key = `wf:${phase.phaseOrder}:${phase.phase}`
              const items = phase.stages.flatMap((s) => s.items)
              const open = sectionIsOpen(key, items)
              return (
                <div key={key} className="overflow-hidden rounded-xl border border-slate-200 bg-white">
                  <button
                    type="button"
                    onClick={() => toggleSection(key, items)}
                    aria-expanded={open}
                    className={`flex w-full items-center justify-between gap-2 bg-slate-50/80 px-4 py-2.5 text-left transition hover:bg-slate-100/80 ${open ? 'border-b border-slate-100' : ''}`}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      {open ? (
                        <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
                      ) : (
                        <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
                      )}
                      <h4 className="truncate text-sm font-semibold text-slate-800">{phase.phase}</h4>
                    </span>
                    <TaskSectionCounts items={items} />
                  </button>
                  {open ? (
                    <div className="divide-y divide-slate-100">
                      {phase.stages.map((stage) => (
                        <div key={`${stage.stageOrder}:${stage.stage}`}>
                          {phase.stages.length > 1 || stage.stage !== phase.phase ? (
                            <div className="px-4 pt-3 pb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                              {stage.stage}
                            </div>
                          ) : null}
                          {renderTaskList(`${key}:${stage.stage}`, stage.items)}
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              )
            })}
          </div>
        ) : (
          <div className="space-y-3">
            {listedByDay.map((g) => {
              const key = `day:${g.key}`
              const open = sectionIsOpen(key, g.items)
              return (
                <div key={g.key}>
                  <button
                    type="button"
                    onClick={() => toggleSection(key, g.items)}
                    aria-expanded={open}
                    className="mb-1 flex w-full items-center justify-between gap-2 rounded-md px-1 py-0.5 text-left text-[11px] font-semibold uppercase tracking-wide text-slate-400 transition hover:text-slate-600"
                  >
                    <span className="flex items-center gap-1.5">
                      {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                      {g.label}
                    </span>
                    <TaskSectionCounts items={g.items} />
                  </button>
                  {open ? (
                    <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
                      {renderTaskList(key, g.items)}
                    </div>
                  ) : null}
                </div>
              )
            })}
          </div>
        )
      ) : !formOpen ? (
        <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50 px-4 py-10 text-center">
          <ListChecks className="mx-auto h-8 w-8 text-slate-300" />
          <p className="mt-2 text-sm font-medium text-slate-600">No tasks for this case</p>
          {canManage && (
            <p className="mt-0.5 text-xs text-slate-400">Add one manually, auto-generate from readiness, or drop in the filing deadline.</p>
          )}
          <div className={`mt-4 flex flex-wrap items-center justify-center gap-2 ${canManage ? '' : 'hidden'}`}>
            <button onClick={openCreate} className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3.5 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-brand-700">
              <Plus className="h-4 w-4" /> Add task
            </button>
            <button
              onClick={addSol}
              disabled={busy === 'sol'}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-semibold text-slate-700 shadow-sm transition hover:bg-slate-50 disabled:opacity-60"
            >
              {busy === 'sol' ? <Loader2 className="h-4 w-4 animate-spin" /> : <CalendarPlus className="h-4 w-4 text-slate-400" />}
              Add filing deadline
            </button>
          </div>
        </div>
      ) : null}

      <div className="rounded-xl border border-slate-200 bg-white">
        <button
          type="button"
          onClick={() => setDeletedOpen((v) => !v)}
          aria-expanded={deletedOpen}
          className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-semibold text-slate-500 transition hover:text-slate-700"
        >
          <span className="flex items-center gap-1.5">
            {deletedOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            <Trash2 className="h-3.5 w-3.5" /> Deleted tasks
          </span>
          {deletedTasks ? <span className="text-[11px] font-medium text-slate-400">{deletedTasks.length}</span> : null}
        </button>
        {deletedOpen ? (
          deletedTasks === null ? (
            <p className="flex items-center gap-2 border-t border-slate-100 px-3 py-3 text-xs text-slate-400">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading deleted tasks…
            </p>
          ) : deletedTasks.length === 0 ? (
            <p className="border-t border-slate-100 px-3 py-3 text-xs text-slate-400">No deleted tasks.</p>
          ) : (
            <ul className="divide-y divide-slate-100 border-t border-slate-100">
              {deletedTasks.map((t) => (
                <li key={t.id} className="flex items-center justify-between gap-3 px-3 py-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm text-slate-500 line-through decoration-slate-300">{t.title}</p>
                    <p className="text-[11px] text-slate-400">
                      Deleted {t.deletedAt ? relativeTime(t.deletedAt) : ''}
                      {t.deletedByName ? ` by ${t.deletedByName}` : ''}
                    </p>
                  </div>
                  {canManage && (
                    <button
                      type="button"
                      onClick={() => void restore(t)}
                      disabled={busy === t.id}
                      className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-60"
                    >
                      {busy === t.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Undo2 className="h-3.5 w-3.5" />}
                      Restore
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )
        ) : null}
      </div>
    </div>
  )
}

/** Vertical tick + label plotted on the negotiation ladder track. */
function LadderMarker({
  pct,
  label,
  value,
  color,
  align,
}: {
  pct: number
  label: string
  value: string
  color: 'amber' | 'brand' | 'emerald'
  align: 'top' | 'bottom'
}) {
  const line = { amber: 'bg-amber-500', brand: 'bg-brand-600', emerald: 'bg-emerald-600' }[color]
  const text = { amber: 'text-amber-600', brand: 'text-brand-700', emerald: 'text-emerald-700' }[color]
  // Keep the label inside the panel when the marker sits near an edge; otherwise a
  // centered label (e.g. "Policy") overflows the track and the panel border clips
  // it (CP-500). The marker line itself stays at the true position.
  const labelPos =
    pct <= 8
      ? 'left-0 translate-x-0 text-left'
      : pct >= 92
        ? 'right-0 translate-x-0 text-right'
        : 'left-1/2 -translate-x-1/2 text-center'
  return (
    <div className="absolute z-10" style={{ left: `${pct}%`, top: '50%', transform: 'translate(-50%, -50%)' }}>
      <div className={`h-6 w-0.5 rounded ${line}`} />
      <div
        className={`absolute whitespace-nowrap ${labelPos} ${
          align === 'top' ? 'bottom-full mb-1' : 'top-full mt-1'
        }`}
      >
        <span className={`block text-[10px] font-semibold uppercase tracking-wide ${text}`}>{label}</span>
        <span className="block text-xs font-bold text-slate-800">{value}</span>
      </div>
    </div>
  )
}

function compactMoney(n?: number | null) {
  if (n == null || !Number.isFinite(n) || n <= 0) return '—'
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
  if (n >= 1_000) return `$${Math.round(n / 1_000)}k`
  return `$${Math.round(n)}`
}

function readinessBar(score: number) {
  if (score >= 85) return 'bg-emerald-500'
  if (score >= 70) return 'bg-brand-500'
  if (score >= 50) return 'bg-amber-500'
  return 'bg-rose-500'
}

function MeterCard({
  label,
  percent,
  caption,
  barClass,
  breakdown,
  framed = true,
  hideLabel = false,
}: {
  label: string
  percent: number
  caption?: string
  barClass: string
  breakdown?: Array<{ key: string; label: string; points: number; max: number; hint?: string; basis?: string }>
  framed?: boolean
  hideLabel?: boolean
}) {
  const pct = Math.max(0, Math.min(100, Math.round(percent)))
  const hasBreakdown = Array.isArray(breakdown) && breakdown.length > 0
  return (
    <div className={framed ? 'rounded-xl border border-slate-200 bg-white px-4 py-3' : undefined}>
      <div className="flex items-baseline justify-between">
        <span className="flex items-center gap-1.5">
          {!hideLabel ? (
            <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{label}</span>
          ) : null}
          {hasBreakdown ? (
            <span className="group relative inline-flex">
              <Info className="h-3.5 w-3.5 cursor-help text-slate-400" />
              <span className="pointer-events-none absolute left-0 top-6 z-30 hidden w-64 rounded-lg border border-slate-200 bg-white p-3 text-left shadow-lg group-hover:block">
                <span className="mb-2 block text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  What's driving this score
                </span>
                {breakdown!.map((f) => {
                  const full = f.points >= f.max
                  const dot = full ? 'bg-emerald-500' : f.points > 0 ? 'bg-amber-500' : 'bg-slate-300'
                  const val = full ? 'text-emerald-600' : f.points > 0 ? 'text-amber-600' : 'text-slate-400'
                  return (
                    <span key={f.key} className="mb-1.5 flex items-start justify-between gap-2 text-xs last:mb-0">
                      <span className="flex items-start gap-1.5 text-slate-600">
                        <span className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${dot}`} />
                        <span>
                          {f.label}
                          {/* Points earned by the client's own description weigh differently in a
                              negotiation from points backed by a record. */}
                          {f.basis === 'self_reported' ? (
                            <span className="ml-1 rounded bg-amber-50 px-1 text-[10px] text-amber-700">Client-reported</span>
                          ) : null}
                          {f.hint && !full ? (
                            <span className="block text-[11px] leading-tight text-slate-400">{f.hint}</span>
                          ) : null}
                        </span>
                      </span>
                      <span className={`shrink-0 font-semibold tabular-nums ${val}`}>
                        +{f.points}/{f.max}
                      </span>
                    </span>
                  )
                })}
              </span>
            </span>
          ) : null}
        </span>
        <span className="text-sm font-bold text-slate-900">{pct}%</span>
      </div>
      <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-100">
        <div className={`h-full rounded-full transition-all ${barClass}`} style={{ width: `${pct}%` }} />
      </div>
      {caption ? <p className="mt-1.5 truncate text-xs text-slate-500">{caption}</p> : null}
    </div>
  )
}

const POSTURE_ACCENT: Record<'emerald' | 'amber' | 'rose', { text: string; dot: string }> = {
  emerald: { text: 'text-emerald-700', dot: 'bg-emerald-500' },
  amber: { text: 'text-amber-700', dot: 'bg-amber-500' },
  rose: { text: 'text-rose-700', dot: 'bg-rose-500' },
}

function PostureCard({
  title,
  accent,
  items,
  empty,
}: {
  title: string
  accent: 'emerald' | 'amber' | 'rose'
  items?: Array<{ title: string; detail: string; severity: string }>
  empty: string
}) {
  const a = POSTURE_ACCENT[accent]
  const list = items || []
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4">
      <h4 className={`text-xs font-semibold uppercase tracking-wide ${a.text}`}>{title}</h4>
      {list.length ? (
        <ul className="mt-2.5 space-y-2">
          {list.slice(0, 4).map((it, i) => (
            <li key={i} className="flex items-start gap-2 text-sm">
              <span className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${a.dot}`} aria-hidden />
              <span className="min-w-0">
                <span className="font-medium text-slate-800">{it.title}</span>
                {it.detail ? <span className="text-slate-500"> — {it.detail}</span> : null}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-sm text-slate-400">{empty}</p>
      )}
    </div>
  )
}

/** Compact narrative card for liability / coverage posture on the Demand tab. */
function StoryCard({ title, label, detail }: { title: string; label?: string | null; detail?: string | null }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4">
      <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">{title}</h4>
      <p className="mt-1.5 text-sm font-semibold text-slate-900">{label || '—'}</p>
      {detail ? <p className="mt-1 text-sm leading-relaxed text-slate-500">{detail}</p> : null}
    </div>
  )
}

const PRIORITY_BADGE: Record<string, string> = {
  high: 'bg-rose-50 text-rose-700 ring-rose-200',
  medium: 'bg-amber-50 text-amber-700 ring-amber-200',
  low: 'bg-slate-100 text-slate-600 ring-slate-200',
}

function TaskSectionCounts({ items }: { items: TaskRow[] }) {
  const doneCount = items.filter(isDone).length
  const openCount = items.length - doneCount
  const allDone = items.length > 0 && openCount === 0
  return (
    <span className="flex shrink-0 items-center gap-1.5 text-[11px] font-semibold normal-case tracking-normal">
      {allDone ? (
        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-emerald-700 ring-1 ring-inset ring-emerald-200">
          <CheckCircle2 className="h-3 w-3" /> All done
        </span>
      ) : (
        <span className="rounded-full bg-amber-50 px-2 py-0.5 text-amber-700 ring-1 ring-inset ring-amber-200">{openCount} open</span>
      )}
      {!allDone && doneCount > 0 ? (
        <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-emerald-700 ring-1 ring-inset ring-emerald-200">{doneCount} done</span>
      ) : null}
      <span className="rounded-full bg-white px-2 py-0.5 text-slate-500 ring-1 ring-inset ring-slate-200" title="Total tasks">
        {items.length} total
      </span>
    </span>
  )
}

function PriorityBadge({ priority }: { priority: string }) {
  const cls = PRIORITY_BADGE[priority] || PRIORITY_BADGE.low
  return (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide ring-1 ring-inset ${cls}`}>
      {priority}
    </span>
  )
}

function DataTable({
  headers,
  align,
  rows,
  tone,
}: {
  headers: string[]
  align: Array<'left' | 'right'>
  rows: ReactNode[][]
  tone?: Tone[]
}) {
  return (
    <div className="overflow-hidden rounded-xl border border-slate-200">
      <div className="overflow-x-auto">
        <table className="w-full border-separate border-spacing-0 text-sm">
          <thead>
            <tr className="bg-slate-50 text-left text-[11px] font-bold uppercase tracking-wider text-slate-600">
              {headers.map((h, i) => (
                <th
                  key={h}
                  className={`border-b border-slate-200 px-4 py-2.5 ${align[i] === 'right' ? 'text-right' : 'text-left'}`}
                >
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, ri) => (
              <tr
                key={ri}
                className={`group transition-colors hover:bg-slate-50/70 ${tone ? ROW_TONE[tone[ri]] : 'text-slate-700'}`}
              >
                {row.map((cell, ci) => (
                  <td
                    key={ci}
                    className={`border-b border-slate-100 px-4 py-3 align-middle group-last:border-0 ${
                      align[ci] === 'right' ? 'text-right tabular-nums' : 'text-left'
                    } ${ci === 0 ? 'font-medium text-slate-800' : ''}`}
                  >
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
