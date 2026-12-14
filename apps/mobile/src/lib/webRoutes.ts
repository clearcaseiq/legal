/**
 * Maps web attorney URLs to the app screen that shows the same thing, so a
 * link, notification or queue item opens the same place on the phone as on the
 * web. Web routes: app/src/App.tsx; case sections and their aliases:
 * app/src/features/casework/caseSections.ts; notification targets:
 * app/src/lib/notifications.ts.
 */
import type { MobileCaseTab } from './taskPrimaryActions'

export type MobileTarget = { pathname: string; params?: Record<string, string> }

const CASE_TAB_BY_SECTION: Record<string, MobileCaseTab> = {}
const SECTION_GROUPS: Array<[MobileCaseTab, string[]]> = [
  [
    'overview',
    [
      'overview', 'client-info', 'notes', 'timeline', 'deadlines', 'case-insights', 'recommendations', 'health',
      'info', 'client', 'contact', 'contacts', 'communications', 'messages', 'consult', 'contact-log', 'activity',
      'chronology',
    ],
  ],
  ['tasks', ['tasks', 'workflow', 'copilot', 'rose', 'ai', 'companion', 'ai-manager']],
  ['documents', ['documents', 'evidence', 'inbox', 'signatures', 'esign', 'retainer']],
  ['claim', ['medical', 'liability', 'insurance', 'damages', 'fault', 'claim', 'coverage']],
  ['resolution', ['demand', 'negotiation', 'settlement', 'resolution', 'expenses']],
  [
    'billing',
    ['time', 'billing', 'invoices', 'payments', 'finance', 'referrals', 'co-counsel', 'collaboration', 'sharing'],
  ],
]
for (const [tab, sections] of SECTION_GROUPS) for (const s of sections) CASE_TAB_BY_SECTION[s] = tab

/** The phone's case tab for a web case section (unknown sections open Overview, as on the web). */
export function caseTabForSection(section: string | null | undefined): MobileCaseTab {
  return CASE_TAB_BY_SECTION[String(section || '').split('?')[0].toLowerCase()] ?? 'overview'
}

/** Tasks subtab for a web section that lives under the Tasks group. */
const TASK_SUB_BY_SECTION: Record<string, string> = {
  tasks: 'queue',
  workflow: 'workflow',
  copilot: 'copilot',
  'ai-copilot': 'copilot',
  companion: 'copilot',
  ai: 'copilot',
  rose: 'rose',
  'ai-manager': 'rose',
  'ai-case-manager': 'rose',
}

export function caseTarget(leadId: string, section = 'overview'): MobileTarget {
  const key = String(section || '').split('?')[0].toLowerCase()
  const tab = caseTabForSection(section)
  const sub = TASK_SUB_BY_SECTION[key]
  return { pathname: '/(app)/lead/[id]', params: { id: leadId, tab, ...(sub ? { sub } : {}) } }
}

/** Web hub pages (exact path) and the app screen for each. */
const HUB_ROUTES: Record<string, string> = {
  '/attorney-dashboard': '/(app)/(tabs)',
  '/attorney-dashboard/overview': '/(app)/firm',
  '/attorney-dashboard/leadgen/analytics': '/(app)/firm',
  '/attorney-dashboard/cases/firm': '/(app)/firm-dashboard',
  '/firm-dashboard': '/(app)/firm-dashboard',
  '/attorney-dashboard/leadgen/matches': '/(app)/new-matches',
  '/attorney-dashboard/leadgen/quality': '/(app)/match-quality',
  '/attorney-dashboard/leadgen/marketplace': '/(app)/marketplace',
  '/attorney-dashboard/leadgen/intake': '/(app)/import-cases',
  '/attorney-dashboard/cases/intake': '/(app)/import-cases',
  '/attorney-dashboard/cases/active': '/(app)/(tabs)/inbox',
  '/attorney-dashboard/cases/workspace': '/(app)/(tabs)/inbox',
  '/attorney-dashboard/contacts': '/(app)/contacts',
  '/attorney-dashboard/cases/contacts': '/(app)/contacts',
  '/attorney-dashboard/cases/calendar': '/(app)/(tabs)/calendar',
  '/attorney-dashboard/calendar': '/(app)/(tabs)/calendar',
  '/attorney-dashboard/cases/scheduling': '/(app)/scheduling',
  '/attorney-dashboard/cases/messages': '/(app)/(tabs)/messages',
  '/attorney-dashboard/cases/team': '/(app)/(tabs)/messages',
  '/attorney-dashboard/cases/activity': '/(app)/(tabs)/messages',
  '/attorney-dashboard/cases/documents': '/(app)/document-requests',
  '/attorney-dashboard/cases/tasks': '/(app)/tasks',
  '/attorney-dashboard/cases/deadlines': '/(app)/deadlines',
  '/attorney-dashboard/cases/billing': '/(app)/billing',
  '/attorney-dashboard/notifications': '/(app)/notifications',
  '/attorney-dashboard/guides': '/(app)/help',
  '/attorney-dashboard/tours': '/(app)/help',
  '/help': '/(app)/help',
  '/integrations': '/(app)/integrations',
}

/** Single-case action pages (`/attorney-dashboard/<page>/:leadId`) and their app screens. */
const CASE_ACTION_ROUTES: Record<string, string> = {
  'request-docs': '/(app)/request-docs',
  'schedule-consult': '/(app)/schedule-consult',
  'add-task': '/(app)/tasks',
  'add-note': '/(app)/notes',
  'add-contact': '/(app)/contacts',
  'time-entry': '/(app)/billing',
  'add-expense': '/(app)/billing',
  'create-invoice': '/(app)/billing',
}

function splitLink(link: string): { path: string; query: URLSearchParams } | null {
  let rest = link.trim()
  if (!rest) return null
  const abs = rest.match(/^https?:\/\/[^/]+(\/.*)?$/i)
  if (abs) rest = abs[1] || '/'
  if (!rest.startsWith('/')) return null
  const [beforeHash] = rest.split('#')
  const [rawPath, rawQuery = ''] = beforeHash.split('?')
  const path = rawPath.replace(/\/+$/, '') || '/'
  return { path, query: new URLSearchParams(rawQuery) }
}

/** The app screen for a web URL or path, or null when the app has no equivalent (open it on the web). */
export function mobileTargetForWebPath(link: string | null | undefined): MobileTarget | null {
  const parts = link ? splitLink(link) : null
  if (!parts) return null
  const { path, query } = parts
  const seg = path.split('/').filter(Boolean)

  if (seg[0] === 'attorney-dashboard') {
    // Case file: /attorney-dashboard/(lead|cases)/:leadId/:section
    if ((seg[1] === 'lead' || seg[1] === 'cases') && seg.length >= 4) {
      const doc = query.get('doc')
      if (doc && caseTabForSection(seg[3]) === 'documents') {
        return { pathname: '/(app)/send-signature', params: { leadId: seg[2], doc } }
      }
      if (query.get('letter') === '1' && (seg[3] === 'insurance' || seg[3] === 'medical')) {
        return { pathname: '/(app)/letter', params: { leadId: seg[2], kind: seg[3] === 'insurance' ? 'carrier' : 'provider' } }
      }
      return caseTarget(seg[2], seg[3])
    }
    if (seg[1] === 'lead' && seg.length === 3) return caseTarget(seg[2])
    // Pre-acceptance review of a match
    if (seg[1] === 'leadgen' && seg[2] === 'matches' && seg[3]) return caseTarget(seg[3])
    if (seg[1] === 'documents' && seg[2]) return caseTarget(seg[2], 'documents')
    if (seg[1] === 'draft-message' && seg[2]) {
      return { pathname: '/(app)/lead/[id]', params: { id: seg[2], action: 'message' } }
    }
    if (seg[1] === 'guides' && seg[2]) return { pathname: '/(app)/guide/[slug]', params: { slug: seg[2] } }
    const action = CASE_ACTION_ROUTES[seg[1]]
    if (action && seg[2]) return { pathname: action, params: { leadId: seg[2] } }
    if (path === '/attorney-dashboard/cases/messages' || path === '/attorney-dashboard/cases/team') {
      const dm = query.get('dm')
      if (dm) return { pathname: '/(app)/team/[userId]', params: { userId: dm } }
    }
    const caseType = query.get('caseType')
    const stage = query.get('stage')
    if (path === '/attorney-dashboard/leadgen/matches' && caseType) {
      return { pathname: '/(app)/new-matches', params: { caseType } }
    }
    if (path === '/attorney-dashboard/cases/active' && (caseType || stage)) {
      return {
        pathname: '/(app)/(tabs)/inbox',
        params: { filter: 'all', ...(stage ? { stage } : {}), ...(caseType ? { caseType } : {}) },
      }
    }
    if ((path === '/attorney-dashboard/cases/calendar' || path === '/attorney-dashboard/calendar') && query.get('tab') === 'booking') {
      return { pathname: '/(app)/scheduling' }
    }
    if (path === '/attorney-dashboard/cases/tasks' && query.get('tab') === 'deadlines') {
      return { pathname: '/(app)/deadlines' }
    }
    if (path === '/attorney-dashboard/cases/active' && query.get('tab') === 'contacts') {
      return { pathname: '/(app)/contacts' }
    }
    if (path === '/attorney-dashboard/cases/documents' && query.get('view') === 'signatures') {
      return { pathname: '/(app)/signatures' }
    }
    if (path === '/attorney-dashboard/settings/profile') return { pathname: '/(app)/attorney-profile' }
  }

  if (path === '/attorney-profile') {
    const tab = query.get('tab')
    return { pathname: '/(app)/attorney-profile', ...(tab ? { params: { tab } } : {}) }
  }
  if (path === '/attorney-preferences') return { pathname: '/(app)/attorney-profile', params: { tab: 'preferences' } }
  if (path === '/firm-settings') return { pathname: '/(app)/firm-settings' }
  if (path === '/firm-dashboard' && query.get('tab')) {
    return { pathname: '/(app)/firm-dashboard', params: { tab: query.get('tab') as string } }
  }
  if (path === '/attorney-billing') {
    const status = query.get('status')
    return { pathname: '/(app)/attorney-billing', ...(status ? { params: { status } } : {}) }
  }

  // ClearCaseIQ Sign guest/attorney session (countersign + client preview).
  if (seg[0] === 'sign' && seg[1] === 'session' && seg[2]) {
    return { pathname: '/(app)/sign-session', params: { token: seg[2] } }
  }

  const hub = HUB_ROUTES[path]
  return hub ? { pathname: hub } : null
}

// --- Notifications (port of app/src/lib/notifications.ts) --------------------

const LEADGEN_TYPES = new Set([
  'attorney.case_routed',
  'attorney.case_expiring',
  'attorney.case_expired',
  'attorney.wave2_route',
])

const CONVERSATION_TYPES = new Set(['attorney.new_message', 'attorney.plaintiff_replied'])

const CASE_SECTION_BY_TYPE: Record<string, string> = {
  'attorney.doc_uploaded': 'documents',
  'attorney.client_suggested_documents': 'documents',
  'attorney.document_request_note': 'documents',
  'attorney.countersign_needed': 'documents',
  'attorney.task_assigned': 'tasks',
  'attorney.case_reminder': 'tasks',
  'attorney.workflow_assignment': 'workflow',
  'attorney.mention': 'timeline',
  'attorney.demand_package_ready': 'demand',
  'attorney.negotiation_decision': 'negotiation',
  'attorney.case_result_verified': 'settlement',
  'attorney.case_result_rejected': 'settlement',
}

export type NotificationCaseGroup<T> = {
  key: string
  /** Null for notifications that are not about a single case. */
  label: string | null
  caseId: string | null
  items: T[]
  unread: number
}

/** Bucket notifications by case, newest case activity first (web groupNotificationsByCase). */
export function groupNotificationsByCase<
  T extends { caseKey?: string | null; caseLabel?: string | null; caseId?: string | null; read: boolean; createdAt: string },
>(items: T[]): NotificationCaseGroup<T>[] {
  const groups = new Map<string, NotificationCaseGroup<T>>()
  for (const n of items) {
    const key = n.caseKey || '__general__'
    let group = groups.get(key)
    if (!group) {
      group = { key, label: n.caseKey ? n.caseLabel || 'Case' : null, caseId: n.caseId ?? null, items: [], unread: 0 }
      groups.set(key, group)
    }
    group.items.push(n)
    if (!n.read) group.unread += 1
  }
  const newest = (g: NotificationCaseGroup<T>) => Math.max(...g.items.map((n) => new Date(n.createdAt).getTime() || 0))
  return [...groups.values()].sort((a, b) => newest(b) - newest(a))
}

/** Same priority as the web's notificationDestination, resolved to an app screen. */
export function mobileTargetForNotification(n: {
  type?: string | null
  link?: string | null
  leadId?: string | null
}): MobileTarget | null {
  const type = n.type || ''
  if (n.leadId) {
    if (LEADGEN_TYPES.has(type)) return caseTarget(n.leadId)
    if (CONVERSATION_TYPES.has(type)) {
      return { pathname: '/(app)/lead/[id]', params: { id: n.leadId, action: 'message' } }
    }
    // Countersign emails often carry the /sign/session/:token link — open it in-app.
    if (type === 'attorney.countersign_needed') {
      const signTarget = mobileTargetForWebPath(n.link)
      if (signTarget?.pathname === '/(app)/sign-session') return signTarget
    }
    const fromLink = mobileTargetForWebPath(n.link)
    if (fromLink?.pathname === '/(app)/lead/[id]' && fromLink.params?.id === n.leadId) return fromLink
    if (fromLink?.pathname === '/(app)/sign-session') return fromLink
    return caseTarget(n.leadId, CASE_SECTION_BY_TYPE[type] ?? 'overview')
  }
  return mobileTargetForWebPath(n.link)
}

/** Claimant-safe notification destinations. Never returns an attorney/firm route. */
export function plaintiffTargetForNotification(data: Record<string, string | undefined>): MobileTarget | null {
  const type = String(data.type || data.eventType || '').toLowerCase()
  if ((type.includes('offer') || type.includes('negotiation')) && data.eventId && (data.caseId || data.assessmentId)) {
    return {
      pathname: '/(app)/offer/[eventId]',
      params: { eventId: data.eventId, caseId: data.caseId || data.assessmentId || '' },
    }
  }
  if (type.includes('offer') || type.includes('negotiation')) return { pathname: '/(app)/offers' }
  if ((type.includes('message') || type === 'chat_message') && data.chatRoomId) {
    return { pathname: '/(app)/chat/[roomId]', params: { roomId: data.chatRoomId } }
  }
  if (type.includes('document')) return { pathname: '/(app)/(tabs)/calendar' }
  if (type.includes('signature') || type.includes('sign')) {
    const sign = mobileTargetForWebPath(data.link)
    return sign?.pathname === '/(app)/sign-session' ? sign : null
  }
  return { pathname: '/(app)/(tabs)' }
}
