/**
 * Active Cases rows, tiles and filters — a port of
 * app/src/features/casework/ActiveCasesPage.tsx so the phone's caseload reads
 * the same as the web's.
 */
import { formatClaimType, sameClaimType } from './formatLead'

export const ACCEPTED_STATUSES = ['contacted', 'consulted', 'retained']

export type StageTone = 'info' | 'warning' | 'success'
export type DueKey = 'overdue' | 'today' | 'tomorrow' | 'upcoming' | 'closed'
export type CaseView = 'all' | 'consults' | 'tasks' | 'demands'
export type CaseScope = 'active' | 'closed' | 'all'
export type ActionTone = 'rose' | 'amber' | 'brand' | 'slate'

export const STAGE: Record<string, { label: string; tone: StageTone; nextAction: string; slaDays: number }> = {
  contacted: { label: 'Accepted', tone: 'info', nextAction: 'Schedule consult', slaDays: 2 },
  consulted: { label: 'Consult scheduled', tone: 'warning', nextAction: 'Send retainer', slaDays: 3 },
  retained: { label: 'Retained', tone: 'success', nextAction: 'Prepare demand', slaDays: 14 },
}

export const CASE_STAGE_LABEL: Record<string, string> = {
  OPENING: 'Case opening',
  INVESTIGATION: 'Investigation',
  TREATMENT: 'Medical treatment',
  RECORD_COLLECTION: 'Records & bills',
  DEMAND_PREPARATION: 'Demand prep',
  DEMAND_SENT: 'Demand sent',
  NEGOTIATION: 'Negotiation',
  SETTLEMENT_PENDING: 'Settlement pending',
  DISBURSEMENT: 'Disbursement',
  CLOSED: 'Closed',
}

const LITIGATION_LABEL: Record<string, string> = {
  pre_suit: 'Prepping suit',
  filed: 'Suit filed',
  discovery: 'Discovery',
  mediation: 'Mediation',
  trial: 'Trial',
}

const ACTION_META: Record<string, { label: string; tone: ActionTone }> = {
  review_task: { label: 'Clear tasks', tone: 'rose' },
  schedule_consult: { label: 'Schedule consult', tone: 'amber' },
  request_documents: { label: 'Request documents', tone: 'amber' },
  send_message: { label: 'Message plaintiff', tone: 'amber' },
  open_demand: { label: 'Prepare demand', tone: 'brand' },
  open_negotiation: { label: 'Review negotiation', tone: 'brand' },
  open_lead: { label: 'Review case', tone: 'slate' },
}

export const ACTION_LEGEND: { tone: ActionTone; label: string }[] = [
  { tone: 'rose', label: 'Overdue / blocked' },
  { tone: 'amber', label: 'Needs outreach' },
  { tone: 'brand', label: 'Ready to advance' },
  { tone: 'slate', label: 'Routine review' },
]

export const VIEW_LABELS: Record<CaseView, string> = {
  all: 'My active cases',
  consults: 'Consults today',
  tasks: 'Tasks due',
  demands: 'Demands to send',
}

export const STAGE_FILTER_OPTIONS = [
  { value: 'contacted', label: 'Accepted' },
  { value: 'consulted', label: 'Consult scheduled' },
  { value: 'retained', label: 'Retained' },
]

export const VALUE_FILTER_OPTIONS = [
  { value: 'low', label: 'Under $10k' },
  { value: 'mid', label: '$10k–$50k' },
  { value: 'high', label: 'Over $50k' },
]

export const EVIDENCE_FILTER_OPTIONS = [
  { value: 'has', label: 'Has evidence' },
  { value: 'none', label: 'Missing evidence' },
  { value: 'photos', label: 'Photos' },
  { value: 'bills', label: 'Medical bills' },
  { value: 'medical_records', label: 'Medical records' },
  { value: 'police_report', label: 'Police / incident report' },
]

export type CaseFilters = { type: string; stage: string; value: string; evidence: string }
export const EMPTY_FILTERS: CaseFilters = { type: '', stage: '', value: '', evidence: '' }

export interface CaseRow {
  id: string
  assessmentId: string
  team: string[]
  client: string
  claimType: string
  typeLabel: string
  venue: string
  stageKey: string
  stageLabel: string
  stageTone: StageTone
  lifecycleLabel: string | null
  closed: boolean
  litigationLabel: string | null
  valueLow: number
  valueHigh: number
  valueLabel: string
  nextAction: string
  actionType: string
  /** Web path of the work; open it with `openWebLinkInApp`. */
  actionHref: string
  actionHint: string
  actionTone: ActionTone
  dueKey: DueKey
  dueLabel: string
  consultToday: boolean
  overdueTaskCount: number
  dueTodayTaskCount: number
  isDemandReady: boolean
  evidenceCount: number
  evidenceCategories: string[]
  unreadCount: number
}

export function compactMoney(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '—'
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 2).replace(/\.00$/, '')}M`
  if (n >= 1_000) return `$${Math.round(n / 1_000)}k`
  return `$${Math.round(n)}`
}

export function readBands(lead: any): { low: number; high: number } {
  const preds = lead?.assessment?.predictions
  const pred = Array.isArray(preds)
    ? [...preds].sort((a, b) => new Date(a?.createdAt || 0).getTime() - new Date(b?.createdAt || 0).getTime()).pop()
    : preds || {}
  let bands: any = {}
  if (pred?.bands) {
    try {
      bands = typeof pred.bands === 'string' ? JSON.parse(pred.bands) : pred.bands
    } catch {
      bands = {}
    }
  }
  return {
    low: Number(bands.low ?? bands.p25 ?? 0) || 0,
    high: Number(bands.high ?? bands.p75 ?? bands.median ?? 0) || 0,
  }
}

function startOfDay(d: Date) {
  const x = new Date(d)
  x.setHours(0, 0, 0, 0)
  return x
}

export function classifyDue(due: Date, now: Date = new Date()): { key: DueKey; label: string } {
  const diffDays = Math.round((startOfDay(due).getTime() - startOfDay(now).getTime()) / 86_400_000)
  if (diffDays < 0) return { key: 'overdue', label: `Overdue ${Math.abs(diffDays)}d` }
  if (diffDays === 0) return { key: 'today', label: 'Today' }
  if (diffDays === 1) return { key: 'tomorrow', label: 'Tomorrow' }
  return { key: 'upcoming', label: due.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) }
}

const DOC_SHORT: Record<string, string> = {
  medical_records: 'medical records',
  bills: 'bills',
  police_report: 'police report',
  injury_photos: 'injury photos',
}

export function docShortLabel(keys: string[]): string {
  const labels = keys.map((k) => DOC_SHORT[k] || k.replace(/_/g, ' '))
  if (labels.length <= 1) return labels[0] || 'documents'
  return `${labels[0]} +${labels.length - 1}`
}

/** Case caption, else the plaintiff's name, else the claim type (app/src/lib/caseName.ts). */
export function resolveLeadCaseName(lead: any, fallback = 'Case'): string {
  const source = lead?.assessment ?? lead
  const caption = String(source?.caseName ?? '').replace(/\s+/g, ' ').trim()
  if (caption) return caption
  const plaintiff = [source?.user?.firstName, source?.user?.lastName].filter(Boolean).join(' ').trim()
  if (plaintiff) return plaintiff
  return source?.claimType ? formatClaimType(source.claimType) : fallback
}

function actionHrefFor(leadId: string, actionType: string, targetSection?: string): string {
  if (actionType === 'schedule_consult') return `/attorney-dashboard/schedule-consult/${leadId}`
  return `/attorney-dashboard/lead/${leadId}/${targetSection || 'overview'}`
}

function fallbackActionHref(leadId: string, nextAction: string): string {
  const a = nextAction.toLowerCase()
  if (a.includes('consult')) return `/attorney-dashboard/schedule-consult/${leadId}`
  if (a.includes('demand')) return `/attorney-dashboard/lead/${leadId}/demand`
  if (a.includes('retainer')) return `/attorney-dashboard/lead/${leadId}/documents`
  return `/attorney-dashboard/lead/${leadId}/tasks`
}

/** Leads with a consult scheduled for today. */
export function consultTodayLeadIds(consults: any[], now: Date = new Date()): Set<string> {
  const today = startOfDay(now).getTime()
  const ids = new Set<string>()
  for (const c of consults || []) {
    const when = Date.parse(c?.scheduledAt || '')
    if (!Number.isNaN(when) && startOfDay(new Date(when)).getTime() === today && c?.leadId) ids.add(c.leadId)
  }
  return ids
}

type Assignee = { assignedAttorneyId?: string | null; assignedUserId?: string | null }
type FirmPeople = {
  attorneys?: Array<{ id?: string; name?: string | null }>
  members?: Array<{ user?: { id?: string; firstName?: string; lastName?: string; email?: string } | null; attorney?: { id?: string } | null }>
}

/** Case-team member name for an assignment, from the firm's people. */
export function teamNameLookup(firm: FirmPeople | null | undefined): (a: Assignee) => string | null {
  const names = new Map<string, string>()
  for (const a of firm?.attorneys || []) if (a?.id) names.set(`att:${a.id}`, a.name || 'Attorney')
  for (const m of firm?.members || []) {
    if (!m?.user?.id) continue
    const name = [m.user.firstName, m.user.lastName].filter(Boolean).join(' ').trim() || m.user.email || 'Member'
    names.set(`usr:${m.user.id}`, name)
    if (m.attorney?.id && !names.has(`att:${m.attorney.id}`)) names.set(`att:${m.attorney.id}`, name)
  }
  return (a) => names.get(a.assignedAttorneyId ? `att:${a.assignedAttorneyId}` : `usr:${a.assignedUserId}`) || null
}

/** Every accepted case, projected into the row shape the tiles and list use. */
export function buildCaseRows(
  leads: any[],
  opts: { consultToday?: Set<string>; teamNameFor?: (a: Assignee) => string | null; now?: Date } = {},
): CaseRow[] {
  const now = opts.now ?? new Date()
  const consultIds = opts.consultToday ?? new Set<string>()
  const teamNameFor = opts.teamNameFor ?? (() => null)
  return (leads || [])
    .filter((lead) => ACCEPTED_STATUSES.includes(lead?.status || ''))
    .map((lead) => {
      const stage = STAGE[lead.status] ?? STAGE.contacted
      const rawCaseStage = String(lead?.assessment?.caseStage || '')
      const lifecycleLabel = rawCaseStage ? CASE_STAGE_LABEL[rawCaseStage] || null : null
      const closed = rawCaseStage === 'CLOSED' || !!lead?.assessment?.closedAt
      const litigationLabel = LITIGATION_LABEL[String(lead?.assessment?.litigationStatus || 'none')] || null
      const consultToday = consultIds.has(lead.id)
      const due = new Date(lead?.lastContactAt || lead?.updatedAt || lead?.submittedAt || now)
      due.setDate(due.getDate() + stage.slaDays)
      const { low, high } = readBands(lead)
      const evidenceFiles: any[] = Array.isArray(lead?.assessment?.evidenceFiles) ? lead.assessment.evidenceFiles : []
      const evidenceCategories = Array.from(new Set(evidenceFiles.map((f) => String(f?.category || '')).filter(Boolean)))

      const readiness = lead?.demandReadiness
      const ra = readiness?.nextAction
      const overdueTaskCount = Number(readiness?.overdueTaskCount ?? 0) || 0
      const dueTodayTaskCount = Number(readiness?.dueTodayTaskCount ?? 0) || 0

      let actionType: string
      let nextAction: string
      let actionHref: string
      let actionHint: string
      let actionTone: ActionTone
      if (closed) {
        actionType = 'open_lead'
        nextAction = 'Case closed'
        actionHref = `/attorney-dashboard/lead/${lead.id}/timeline`
        actionHint = 'This matter is closed. Open the case to review or reopen it.'
        actionTone = 'slate'
      } else if (consultToday) {
        actionType = 'schedule_consult'
        nextAction = 'Consultation today'
        actionHref = `/attorney-dashboard/lead/${lead.id}/timeline`
        actionHint = 'A consultation is booked for today. Open the case to prep or review.'
        actionTone = 'amber'
      } else if (ra) {
        actionType = String(ra.actionType || 'open_lead')
        const meta = ACTION_META[actionType]
        nextAction = meta?.label ?? 'Review case'
        if (actionType === 'request_documents' && Array.isArray(ra.requestedDocs) && ra.requestedDocs.length) {
          nextAction = `Request ${docShortLabel(ra.requestedDocs)}`
        }
        actionHref = actionHrefFor(lead.id, actionType, ra.targetSection)
        actionHint = [ra.title, ra.detail].filter(Boolean).join(' — ') || 'Suggested next step from open tasks, missing docs, and case readiness.'
        actionTone = overdueTaskCount > 0 ? 'rose' : meta?.tone ?? 'slate'
      } else {
        const label = stage.nextAction
        const l = label.toLowerCase()
        actionType = l.includes('consult') ? 'schedule_consult' : l.includes('demand') ? 'open_demand' : 'open_lead'
        nextAction = label
        actionHref = fallbackActionHref(lead.id, label)
        actionHint = 'Suggested next step from case stage.'
        actionTone = 'slate'
      }

      let dueInfo: { key: DueKey; label: string }
      if (closed) dueInfo = { key: 'closed', label: 'Closed' }
      else if (consultToday) dueInfo = { key: 'today', label: 'Today' }
      else if (overdueTaskCount > 0) dueInfo = { key: 'overdue', label: overdueTaskCount === 1 ? '1 task overdue' : `${overdueTaskCount} overdue` }
      else if (dueTodayTaskCount > 0) dueInfo = { key: 'today', label: 'Task due today' }
      else dueInfo = classifyDue(due, now)

      const assignments: Assignee[] = Array.isArray(lead?.assessment?.firmCaseAssignments) ? lead.assessment.firmCaseAssignments : []
      const team = Array.from(new Set(assignments.map((a) => teamNameFor(a)).filter(Boolean))) as string[]

      return {
        id: lead.id,
        assessmentId: lead?.assessmentId || lead?.assessment?.id || '',
        team,
        client: resolveLeadCaseName(lead, 'Client'),
        claimType: lead?.assessment?.claimType || '',
        typeLabel: lead?.assessment?.claimType ? formatClaimType(lead.assessment.claimType) : 'Other',
        venue: [lead?.assessment?.venueCounty, lead?.assessment?.venueState].filter(Boolean).join(', '),
        stageKey: lead.status,
        stageLabel: stage.label,
        stageTone: stage.tone,
        lifecycleLabel,
        closed,
        litigationLabel,
        valueLow: low,
        valueHigh: high,
        valueLabel: low && high ? `${compactMoney(low)}–${compactMoney(high)}` : compactMoney(high || low),
        nextAction,
        actionType,
        actionHref,
        actionHint,
        actionTone,
        dueKey: dueInfo.key,
        dueLabel: dueInfo.label,
        consultToday,
        overdueTaskCount,
        dueTodayTaskCount,
        isDemandReady: Boolean(readiness?.isDemandReady),
        evidenceCount: evidenceFiles.length,
        evidenceCategories,
        unreadCount: Number(lead?.messaging?.unreadCount ?? 0) || 0,
      }
    })
}

// A closed matter has no live work, so it never counts toward the actionable tiles.
export const isConsultToday = (r: CaseRow) => !r.closed && r.consultToday
export const isTaskDue = (r: CaseRow) =>
  !r.closed && (r.overdueTaskCount > 0 || r.dueTodayTaskCount > 0 || r.dueKey === 'today' || r.dueKey === 'tomorrow' || r.dueKey === 'overdue')
export const isDemandFocus = (r: CaseRow) => !r.closed && (r.actionType === 'open_demand' || r.isDemandReady)

export function scopeRows(rows: CaseRow[], scope: CaseScope): CaseRow[] {
  return rows.filter((r) => (scope === 'closed' ? r.closed : scope === 'active' ? !r.closed : true))
}

export function passesView(r: CaseRow, view: CaseView): boolean {
  if (view === 'consults') return isConsultToday(r)
  if (view === 'tasks') return isTaskDue(r)
  if (view === 'demands') return isDemandFocus(r)
  return true
}

export function passesFilters(r: CaseRow, f: CaseFilters): boolean {
  if (f.type && !sameClaimType(r.claimType, f.type)) return false
  if (f.stage && r.stageKey !== f.stage) return false
  if (f.value === 'low' && r.valueHigh >= 10_000) return false
  if (f.value === 'mid' && (r.valueHigh < 10_000 || r.valueHigh >= 50_000)) return false
  if (f.value === 'high' && r.valueHigh < 50_000) return false
  if (f.evidence === 'has') return r.evidenceCount > 0
  if (f.evidence === 'none') return r.evidenceCount === 0
  if (f.evidence && !r.evidenceCategories.includes(f.evidence)) return false
  return true
}

export function viewCounts(scoped: CaseRow[]): Record<CaseView, number> {
  return {
    all: scoped.length,
    consults: scoped.filter(isConsultToday).length,
    tasks: scoped.filter(isTaskDue).length,
    demands: scoped.filter(isDemandFocus).length,
  }
}

export function listTitle(view: CaseView, scope: CaseScope): string {
  if (view === 'all' && scope !== 'active') return scope === 'closed' ? 'Closed cases' : 'All cases'
  return VIEW_LABELS[view]
}
