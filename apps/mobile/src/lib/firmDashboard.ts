/**
 * Firm Dashboard rules, ported from app/src/pages/FirmDashboard.tsx so the app
 * shows the same tabs, roles, permissions and filters as the website.
 */
import type { FirmAttorneyRow, FirmCaseRow, FirmMemberRow, FirmTeam } from './firmApi'

export const FIRM_ROLES = [
  { value: 'firm_admin', label: 'Firm Admin' },
  { value: 'attorney', label: 'Attorney' },
  { value: 'case_manager', label: 'Case Manager' },
  { value: 'intake_specialist', label: 'Intake Specialist' },
  { value: 'paralegal', label: 'Paralegal' },
  { value: 'billing_admin', label: 'Billing/Admin' },
  { value: 'legal_assistant', label: 'Legal Assistant' },
  { value: 'demand_writer', label: 'Demand Writer' },
  { value: 'medical_records', label: 'Medical Records' },
] as const

export const PERMISSION_LABELS: Record<string, string> = {
  manage_users: 'Manage firm',
  manage_billing: 'Billing & payments',
  view_all_cases: 'View All Cases',
  assign_cases: 'Assign cases',
  manage_assigned_cases: 'Work on active cases',
  review_cases: 'Review, accept & decline cases',
  message_plaintiffs: 'Client communication',
  manage_documents: 'Documents, records & demands',
}

export const PERMISSION_DESCRIPTIONS: Record<string, string> = {
  manage_users:
    'Add, edit, and remove firm members and set their roles; configure routing and workflow; change the plan and seats; view firm performance, fees, ROI and platform spend.',
  manage_billing: 'Invoices, payments and firm billing.',
  view_all_cases: 'See every case in the firm.',
  assign_cases: 'Assign or reassign cases to attorneys and staff.',
  manage_assigned_cases: 'Do day-to-day work on active cases, including tasks and the medical chronology.',
  review_cases: 'Open and review incoming cases and new leads, and accept or decline them on behalf of the firm.',
  message_plaintiffs: "Message clients, and book and manage their consultations on the attorneys' calendars.",
  manage_documents:
    'Upload and manage case documents and records, request them from clients and providers, draft demand letters, and manage firm templates and send them for signature.',
}

export const PERMISSION_CATEGORIES: Array<{ label: string; permissions: string[] }> = [
  { label: 'Firm', permissions: ['manage_users', 'manage_billing'] },
  { label: 'Cases', permissions: ['view_all_cases', 'assign_cases', 'manage_assigned_cases', 'review_cases'] },
  { label: 'Clients & documents', permissions: ['message_plaintiffs', 'manage_documents'] },
]

/** Used only when the API hasn't sent roleCapabilities (older backend). */
export const FIRM_ROLE_PERMISSIONS_FALLBACK: Record<string, string[]> = {
  firm_admin: ['manage_users', 'manage_billing', 'view_all_cases', 'assign_cases'],
  attorney: ['review_cases', 'message_plaintiffs', 'manage_assigned_cases', 'view_all_cases', 'assign_cases', 'manage_documents'],
  case_manager: ['manage_documents', 'message_plaintiffs', 'manage_assigned_cases', 'view_all_cases'],
  intake_specialist: ['review_cases', 'message_plaintiffs', 'manage_documents'],
  paralegal: ['view_all_cases', 'manage_assigned_cases', 'manage_documents'],
  billing_admin: ['manage_billing'],
  legal_assistant: ['view_all_cases', 'manage_documents', 'message_plaintiffs'],
  demand_writer: ['view_all_cases', 'manage_documents'],
  medical_records: ['view_all_cases', 'manage_documents'],
}

export const TEAM_TYPES = [
  { value: 'case_team', label: 'Case Team' },
  { value: 'intake', label: 'Intake' },
  { value: 'litigation', label: 'Litigation' },
  { value: 'records', label: 'Medical Records' },
  { value: 'demand', label: 'Demand Writing' },
  { value: 'billing', label: 'Billing' },
  { value: 'negotiation', label: 'Negotiation' },
]

/** Case role a staff member gets by default when added to a case team. */
export const STAFF_DEFAULT_CASE_ROLE: Record<string, string> = {
  case_manager: 'case_manager',
  paralegal: 'paralegal',
  legal_assistant: 'paralegal',
  intake_specialist: 'intake_owner',
  billing_admin: 'billing_owner',
  demand_writer: 'demand_writer',
  medical_records: 'medical_records',
}

export const DEFAULT_ASSIGNMENT_ROLES = ['lead_attorney', 'secondary_attorney', 'case_manager', 'paralegal']
export const DEFAULT_MULTI_ASSIGNEE_ROLES = ['secondary_attorney', 'case_manager', 'paralegal']

const STAFF_ACTIVE_CASE_PERMISSIONS = ['view_all_cases', 'assign_cases', 'manage_assigned_cases', 'message_plaintiffs', 'manage_documents', 'manage_billing']
const CASE_ACCESS_PERMISSIONS = ['view_all_cases', 'manage_assigned_cases', 'review_cases', 'message_plaintiffs', 'manage_documents', 'manage_billing']
const FULL_ACCESS_FIRM_ROLES = ['firm_admin']

export const NAME_MAX = 120
export const EMAIL_MAX = 254

export const formatRole = (role: string | null | undefined) =>
  (role || '').split('_').map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(' ')

export const titleCase = (s?: string | null) => (s || '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())

export const humanizePermission = (p: string) => PERMISSION_LABELS[p] || p.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())

export const isValidEmail = (value: string): boolean => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())

/** Group `perms` under PERMISSION_CATEGORIES, with anything unrecognized under "Other". */
export function groupPermissions(perms: string[]): Array<{ label: string; permissions: string[] }> {
  const groups = PERMISSION_CATEGORIES.map((c) => ({ label: c.label, permissions: c.permissions.filter((p) => perms.includes(p)) })).filter(
    (g) => g.permissions.length
  )
  const known = new Set(PERMISSION_CATEGORIES.flatMap((c) => c.permissions))
  const other = perms.filter((p) => !known.has(p))
  return other.length ? [...groups, { label: 'Other', permissions: other }] : groups
}

/** A member's adjustments to their role: `{ grant, revoke }`, or a bare array of grants (legacy). */
export function parseMemberOverrides(value: unknown): { grant: string[]; revoke: string[] } {
  let parsed: any = value
  if (typeof value === 'string') {
    try {
      parsed = value.trim() ? JSON.parse(value) : null
    } catch {
      parsed = null
    }
  }
  const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : [])
  if (Array.isArray(parsed)) return { grant: list(parsed), revoke: [] }
  if (parsed && typeof parsed === 'object') return { grant: list(parsed.grant), revoke: list(parsed.revoke) }
  return { grant: [], revoke: [] }
}

/** "Custom +1 / −2" badge text for a member with overrides, or null. */
export function overrideBadge(member: Pick<FirmMemberRow, 'role' | 'permissions'>): string | null {
  if (member.role === 'firm_admin') return null
  const { grant, revoke } = parseMemberOverrides(member.permissions)
  if (!grant.length && !revoke.length) return null
  return `Custom ${[grant.length ? `+${grant.length}` : '', revoke.length ? `−${revoke.length}` : ''].filter(Boolean).join(' / ')}`
}

export type FirmTabKey = 'overview' | 'newleads' | 'caseload' | 'team' | 'templates' | 'workflow' | 'time'

export const FIRM_TABS: ReadonlyArray<{ id: FirmTabKey; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'newleads', label: 'New Leads' },
  { id: 'caseload', label: 'Active Cases' },
  { id: 'team', label: 'Team & Roles' },
  { id: 'templates', label: 'Firm Templates' },
  { id: 'workflow', label: 'Workflow' },
  { id: 'time', label: 'Time & Billing' },
]

export function isFirmTab(value: unknown): value is FirmTabKey {
  return typeof value === 'string' && FIRM_TABS.some((t) => t.id === value)
}

export function canSeeFirmTab(tab: FirmTabKey, role: string | undefined, permissions: string[]): boolean {
  if (!role || FULL_ACCESS_FIRM_ROLES.includes(role)) return true
  const has = (p: string) => permissions.includes(p)
  switch (tab) {
    case 'overview':
      return has('manage_users') || CASE_ACCESS_PERMISSIONS.some(has)
    case 'caseload':
      return has('manage_users') || STAFF_ACTIVE_CASE_PERMISSIONS.some(has)
    case 'newleads':
      return has('view_all_cases') || has('review_cases')
    case 'team':
      return has('manage_users') || has('assign_cases')
    case 'templates':
      return has('manage_documents')
    case 'workflow':
      return has('manage_users')
    case 'time':
      return has('manage_billing') || has('manage_assigned_cases') || has('view_all_cases')
    default:
      return false
  }
}

/** Tab to open first: the link's tab, else New Leads for reviewers and Active Cases for assigners. */
export function landingTab(requested: FirmTabKey | null, role: string | undefined, permissions: string[]): FirmTabKey {
  if (requested) return requested
  if (role && !FULL_ACCESS_FIRM_ROLES.includes(role)) {
    if (permissions.includes('review_cases')) return 'newleads'
    if (permissions.includes('assign_cases')) return 'caseload'
  }
  return 'overview'
}

export type FirmAbilities = {
  canManageUsers: boolean
  canAssignCases: boolean
  currentMemberId: string | null
  currentRole: string | undefined
}

export function firmAbilities(workspace: { currentRole?: string; permissions?: string[]; currentMemberId?: string | null } | undefined): FirmAbilities {
  const perms = workspace?.permissions || []
  const admin = workspace?.currentRole === 'firm_admin'
  return {
    canManageUsers: admin || perms.includes('manage_users'),
    canAssignCases: admin || perms.includes('assign_cases'),
    currentMemberId: workspace?.currentMemberId ?? null,
    currentRole: workspace?.currentRole,
  }
}

/** Attorneys may deactivate or delete anyone but a firm admin, never themselves. */
export function canManageMembershipOf(member: Pick<FirmMemberRow, 'id' | 'role'>, abilities: FirmAbilities): boolean {
  return (
    member.id !== abilities.currentMemberId &&
    (abilities.canManageUsers || (abilities.currentRole === 'attorney' && member.role !== 'firm_admin'))
  )
}

/** firm_admin can never lose manage_users. */
export const isLockedCell = (role: string, perm: string) => role === 'firm_admin' && perm === 'manage_users'

export function buildRoleMatrix(apiCaps: Record<string, string[]> | undefined) {
  const caps = apiCaps && Object.keys(apiCaps).length ? apiCaps : FIRM_ROLE_PERMISSIONS_FALLBACK
  const knownRoleOrder: string[] = FIRM_ROLES.map((r) => r.value)
  const roles = [...knownRoleOrder.filter((r) => caps[r]), ...Object.keys(caps).filter((r) => !knownRoleOrder.includes(r))]
  const present = new Set<string>()
  roles.forEach((r) => (caps[r] || []).forEach((p) => present.add(p)))
  const orderedKnown = PERMISSION_CATEGORIES.flatMap((c) => c.permissions)
  const extras = Array.from(present).filter((p) => !orderedKnown.includes(p))
  const columns = [...orderedKnown, ...extras]
  return { caps, roles, columns, columnGroups: groupPermissions(columns) }
}

// ---- Member permission overrides ----------------------------------------------------

export type OverrideDraft = { grant: string[]; revoke: string[] }

export function isPermActive(perm: string, roleDefaults: string[], draft: OverrideDraft): boolean {
  return !draft.revoke.includes(perm) && (roleDefaults.includes(perm) || draft.grant.includes(perm))
}

/** Adding a permission the role lacks is a grant; removing one it has is a revoke. */
export function togglePermOverride(perm: string, roleDefaults: string[], draft: OverrideDraft): OverrideDraft {
  const without = (list: string[]) => list.filter((p) => p !== perm)
  if (isPermActive(perm, roleDefaults, draft)) {
    return {
      grant: without(draft.grant),
      revoke: roleDefaults.includes(perm) ? [...without(draft.revoke), perm] : draft.revoke,
    }
  }
  return {
    grant: roleDefaults.includes(perm) ? draft.grant : [...without(draft.grant), perm],
    revoke: without(draft.revoke),
  }
}

/** Re-derive against the role being saved; null clears overrides. */
export function overridesPayload(role: string, roleDefaults: string[], draft: OverrideDraft): OverrideDraft | null {
  if (role === 'firm_admin') return null
  const grant = draft.grant.filter((p) => !roleDefaults.includes(p))
  const revoke = draft.revoke.filter((p) => roleDefaults.includes(p))
  return grant.length || revoke.length ? { grant, revoke } : null
}

// ---- People ---------------------------------------------------------------------------

export const isAttorneyMember = (m: FirmMemberRow) => Boolean(m.attorney || m.role === 'attorney')

export function memberDisplayName(m: FirmMemberRow): string {
  const userName = [m.user?.firstName, m.user?.lastName].filter(Boolean).join(' ').trim()
  return m.attorney?.name || userName || m.user?.email || m.attorney?.email || '—'
}

export function filterPeople(members: FirmMemberRow[], filter: 'all' | 'attorneys' | 'staff'): FirmMemberRow[] {
  if (filter === 'attorneys') return members.filter(isAttorneyMember)
  if (filter === 'staff') return members.filter((m) => !isAttorneyMember(m))
  return members
}

export function teamsByMember(teams: FirmTeam[]): Map<string, string[]> {
  const map = new Map<string, string[]>()
  for (const t of teams) {
    for (const mem of t.members || []) {
      const id = mem.firmMemberId || mem.id
      if (!id) continue
      map.set(id, [...(map.get(id) || []), t.name])
    }
  }
  return map
}

/** Split a stored full name into the first / middle / last fields the edit form uses. */
export function splitAttorneyName(name: string | null | undefined) {
  const parts = (name || '').trim().split(/\s+/).filter(Boolean)
  return {
    firstName: parts[0] || '',
    middleName: parts.length > 2 ? parts.slice(1, -1).join(' ') : '',
    lastName: parts.length > 1 ? parts[parts.length - 1] : '',
  }
}

export type CountiesByState = Record<string, string[]>

/** Routing reads an empty counties list as "the whole state", so counties are always sent. */
export function buildAttorneyJurisdictions(states: string[], counties: CountiesByState) {
  return states.map((state) => ({ state, counties: counties[state] ?? [] }))
}

export function readAttorneyCounties(jurisdictions: Array<{ state: string; counties?: unknown }> | undefined | null): CountiesByState {
  if (!Array.isArray(jurisdictions)) return {}
  return Object.fromEntries(
    jurisdictions
      .filter((entry) => entry && typeof entry.state === 'string' && entry.state.trim())
      .map((entry) => [
        entry.state,
        Array.isArray(entry.counties) ? entry.counties.filter((c): c is string => typeof c === 'string' && !!c.trim()) : [],
      ])
  )
}

export function leaderboard(attorneys: FirmAttorneyRow[]) {
  return attorneys
    .map((a) => ({
      id: a.id,
      name: a.name,
      accepted: a.dashboard?.totalLeadsAccepted ?? 0,
      fees: a.dashboard?.feesCollectedFromPayments ?? 0,
      responseTimeHours: a.responseTimeHours ?? 0,
      rating: a.averageRating ?? 0,
    }))
    .sort((x, y) => y.fees - x.fees || y.accepted - x.accepted)
}

// ---- Active cases -------------------------------------------------------------------

export type CaseloadStatus = 'all' | 'accepted' | 'retained'

export const CASELOAD_STATUS_LABELS: Record<Exclude<CaseloadStatus, 'all'>, string> = { accepted: 'Accepted', retained: 'Retained' }

const CASELOAD_STATUS_VALUES: Record<Exclude<CaseloadStatus, 'all'>, string[]> = {
  accepted: ['accepted', 'attorney_matched', 'matched'],
  retained: ['retained', 'engaged', 'signed'],
}

/** Active Cases member-filter value for cases with no owner or case team. */
export const UNASSIGNED_MEMBER = '__unassigned__'

export function filterCaseload(cases: FirmCaseRow[], opts: { status: CaseloadStatus; member: string; query: string }): FirmCaseRow[] {
  let list = cases
  if (opts.status !== 'all') {
    const wanted = new Set(CASELOAD_STATUS_VALUES[opts.status])
    list = list.filter((c) => wanted.has(String(c.leadStatus || '').toLowerCase()))
  }
  if (opts.member === UNASSIGNED_MEMBER) {
    list = list.filter((c) => c.unassigned)
  } else if (opts.member !== 'all') {
    list = list.filter((c) => c.primaryAttorney?.name === opts.member || (c.assignments || []).some((a) => a.name === opts.member))
  }
  const q = opts.query.trim().toLowerCase()
  if (q) {
    list = list.filter((c) =>
      [c.clientName, c.claimType, c.venueCounty, c.venueState, c.leadStatus, c.primaryAttorney?.name, ...(c.assignments || []).map((a) => a.name)]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(q)
    )
  }
  return list
}

/** Everyone who owns or works on at least one case, most cases first. */
export function caseloadPeople(cases: FirmCaseRow[]): Array<{ name: string; count: number }> {
  const counts = new Map<string, number>()
  for (const c of cases) {
    const names = new Set<string>()
    if (c.primaryAttorney?.name) names.add(c.primaryAttorney.name)
    for (const a of c.assignments || []) if (a.name) names.add(a.name)
    for (const n of names) counts.set(n, (counts.get(n) || 0) + 1)
  }
  return Array.from(counts.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
}

export function caseloadByOwner(cases: FirmCaseRow[]): Array<{ name: string; total: number; withTasks: number }> {
  const map = new Map<string, { name: string; total: number; withTasks: number }>()
  for (const c of cases) {
    const name = c.primaryAttorney?.name || 'Unassigned'
    const entry = map.get(name) || { name, total: 0, withTasks: 0 }
    entry.total += 1
    if ((c.openTaskCount || 0) > 0) entry.withTasks += 1
    map.set(name, entry)
  }
  return Array.from(map.values()).sort((a, b) => b.total - a.total || a.name.localeCompare(b.name))
}

export function caseTitle(c: { clientName?: string | null; claimType?: string | null }, formatClaimType: (s: string) => string): string {
  return c.clientName || (c.claimType ? formatClaimType(c.claimType) : 'Case')
}

// ---- Case team ----------------------------------------------------------------------

export type AssignOption = { key: string; label: string; sub: string; defaultRole: string }

export function caseTeamOptions(
  attorneys: FirmAttorneyRow[],
  members: FirmMemberRow[],
  assignmentRoles: string[]
): { attorneys: AssignOption[]; staff: AssignOption[] } {
  return {
    attorneys: attorneys.map((a) => ({ key: `att:${a.id}`, label: a.name, sub: 'Attorney', defaultRole: '' })),
    staff: members
      .filter((m) => m.user?.id && !m.attorney)
      .map((m) => {
        const preferred = STAFF_DEFAULT_CASE_ROLE[m.role]
        return {
          key: `usr:${m.user!.id}`,
          label: [m.user?.firstName, m.user?.lastName].filter(Boolean).join(' ').trim() || m.user?.email || 'Member',
          sub: formatRole(m.role),
          defaultRole: preferred && assignmentRoles.includes(preferred) ? preferred : 'case_manager',
        }
      }),
  }
}

/** Check or uncheck a person; attorneys default to lead until a lead is taken. */
export function toggleAssignPick(picks: Record<string, string>, key: string, defaultRole: string, caseHasLead: boolean): Record<string, string> {
  const next = { ...picks }
  if (next[key]) {
    delete next[key]
    return next
  }
  const leadTaken = caseHasLead || Object.values(next).includes('lead_attorney')
  next[key] = defaultRole || (leadTaken ? 'secondary_attorney' : 'lead_attorney')
  return next
}

/** Error when two picks share a single-person role, else null. */
export function assignPickError(picks: Record<string, string>, multiAssigneeRoles: string[]): string | null {
  const entries = Object.values(picks)
  if (entries.length === 0) return 'Select at least one person to add.'
  const counts = new Map<string, number>()
  for (const role of entries) if (!multiAssigneeRoles.includes(role)) counts.set(role, (counts.get(role) || 0) + 1)
  const clash = [...counts].find(([, n]) => n > 1)
  return clash ? `Only one person can be ${formatRole(clash[0])}. Change the role for the others.` : null
}

export function parsePickKey(key: string): { assignedAttorneyId?: string; assignedUserId?: string } {
  const [kind, id] = key.split(':')
  return kind === 'att' ? { assignedAttorneyId: id } : { assignedUserId: id }
}

export function rolesOnCase(assignments: FirmCaseRow['assignments']): Map<string, string[]> {
  const map = new Map<string, string[]>()
  for (const a of assignments.filter((x) => x.id)) {
    const key = a.assignedAttorneyId ? `att:${a.assignedAttorneyId}` : `usr:${a.assignedUserId}`
    map.set(key, [...(map.get(key) || []), a.role])
  }
  return map
}

/** Whole-number capacity, or undefined when blank or invalid. */
export function parseCapacity(raw: string): number | undefined {
  const n = Number(raw)
  return raw.trim() && Number.isFinite(n) ? Math.max(0, Math.floor(n)) : undefined
}

export function utilizationTone(util: number | null | undefined): 'neutral' | 'danger' | 'warning' | 'success' {
  if (util == null) return 'neutral'
  if (util >= 90) return 'danger'
  if (util >= 70) return 'warning'
  return 'success'
}
