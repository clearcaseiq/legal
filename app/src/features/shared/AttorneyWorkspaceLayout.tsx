import { useEffect, type ComponentType } from 'react'
import { Link, Outlet, useLocation } from 'react-router-dom'
import {
  Inbox,
  Gauge,
  Store,
  Upload,
  Briefcase,
  CalendarDays,
  MessagesSquare,
  FileSignature,
  ListChecks,
  Wallet,
  Building2,
  Bell,
  BookOpen,
  BarChart3,
  ChevronRight,
  Compass,
  LayoutDashboard,
  Plug,
} from 'lucide-react'
import { TourProvider } from '../tour/TourProvider'
import { AttorneyWorkspaceProvider, useAttorneyWorkspace } from './AttorneyWorkspaceContext'
import { initials } from './ui'
import GlobalSearch from './GlobalSearch'
import AttorneyReadinessBanner from './AttorneyReadinessBanner'
import { AttorneyAgreementGate } from '../../components/AttorneyAgreement'
import { isCalendarRoute, isWideAttorneyRoute } from '../../lib/layoutWidth'
import { useLanguage } from '../../contexts/LanguageContext'
import { useFirmAccess, type FirmAction } from '../../hooks/useFirmAccess'
import { screenFromPath, startUsageHeartbeat, trackScreen } from '../../lib/attorneyActivity'

function useWorkspaceUsage(pathname: string) {
  useEffect(() => startUsageHeartbeat(), [])
  useEffect(() => {
    const screen = screenFromPath(pathname)
    if (screen) trackScreen(screen.key, screen.leadId)
  }, [pathname])
}

interface NavEntry {
  to: string
  /** i18n id: label/description resolve to attorneyWorkspace.nav.<id>.* */
  id: string
  /** English fallback label (source of truth mirrored into en.json). */
  label: string
  description?: string
  icon: ComponentType<{ className?: string }>
  firmAdminOnly?: boolean
  comingSoon?: boolean
  /** Staff see the entry only when their firm permissions include this action. */
  staffAction?: FirmAction
  /** Staff see the entry only when they hold at least one of these firm permissions. */
  staffAnyPermission?: string[]
}

interface NavSection {
  id: string
  label: string
  entries: NavEntry[]
}

export const GUIDES_ROUTE = '/attorney-dashboard/guides'
export const TOURS_ROUTE = '/attorney-dashboard/tours'

const HELP_SECTION: NavSection = {
  id: 'help',
  label: 'Help',
  entries: [
    { to: GUIDES_ROUTE, id: 'guides', label: 'Guides', description: 'How-to guides for the workspace', icon: BookOpen },
    { to: TOURS_ROUTE, id: 'tours', label: 'Tours', description: 'Step-by-step walkthroughs', icon: Compass },
  ],
}

const NAV_SECTIONS: NavSection[] = [
  {
    id: 'workspace',
    label: 'Workspace',
    entries: [
      { to: '/attorney-dashboard/overview', id: 'overview', label: 'Overview', description: 'Firm activity and priorities', icon: LayoutDashboard },
      { to: '/attorney-dashboard/leadgen/analytics', id: 'analytics', label: 'Analytics', description: 'Lead and conversion performance', icon: BarChart3 },
      { to: '/integrations', id: 'integrations', label: 'Integrations & Exports', description: 'Connections and firm data exports', icon: Plug, firmAdminOnly: true },
    ],
  },
  {
    id: 'leadgen',
    label: 'Lead Generation',
    entries: [
      { to: '/attorney-dashboard/leadgen/matches', id: 'matches', label: 'New Matches', description: 'Cases awaiting review', icon: Inbox },
      { to: '/attorney-dashboard/leadgen/quality', id: 'quality', label: 'Match Quality', description: 'Conversion by practice area', icon: Gauge },
      { to: '/attorney-dashboard/leadgen/marketplace', id: 'marketplace', label: 'Marketplace Performance', description: 'Acquisition ROI', icon: Store },
      { to: '/attorney-dashboard/leadgen/intake', id: 'intake', label: 'Intake', description: 'Manual & imported leads', icon: Upload },
    ],
  },
  {
    id: 'casework',
    label: 'Case Management',
    entries: [
      { to: '/attorney-dashboard/cases/active', id: 'active', label: 'Active Cases', description: 'Caseload and parties directory', icon: Briefcase },
      { to: '/attorney-dashboard/cases/calendar', id: 'calendar', label: 'Calendar & Consults', description: 'Meetings and your booking link', icon: CalendarDays },
      { to: '/attorney-dashboard/cases/messages', id: 'messages', label: 'Messages', description: 'Clients, team chat and mentions', icon: MessagesSquare },
      { to: '/attorney-dashboard/cases/documents', id: 'documents', label: 'Documents & E-sign', description: 'Requests & signatures', icon: FileSignature },
      { to: '/attorney-dashboard/cases/tasks', id: 'tasks', label: 'Tasks', description: 'Cross-case queue and deadlines', icon: ListChecks },
      { to: '/attorney-dashboard/cases/billing', id: 'billing', label: 'Client billing', description: 'Client fees, invoices, and costs', icon: Wallet },
    ],
  },
  HELP_SECTION,
]

export const STAFF_CASES_ROUTE = '/attorney-dashboard/cases/active'
const STAFF_NEW_LEADS_ROUTE = '/attorney-dashboard/leadgen/matches'

/**
 * Firm permissions that involve working accepted cases. Review, accept &
 * decline alone is new-lead work, so it doesn't open Active Cases.
 */
export const STAFF_ACTIVE_CASE_PERMISSIONS = [
  'view_all_cases',
  'assign_cases',
  'manage_assigned_cases',
  'message_plaintiffs',
  'manage_documents',
  'manage_billing',
]

// Staff get New Matches and Active Cases (scoped server-side to their firm
// role) plus the pages their permissions open; the rest stays attorney-only.
const STAFF_NAV_SECTIONS: NavSection[] = [
  {
    id: 'casework',
    label: 'Case Management',
    entries: [
      {
        to: STAFF_NEW_LEADS_ROUTE,
        id: 'matches',
        label: 'New Leads',
        description: 'Cases awaiting review',
        icon: Inbox,
        staffAnyPermission: ['review_cases'],
      },
      {
        to: STAFF_CASES_ROUTE,
        id: 'active',
        label: 'Active Cases',
        description: 'Caseload & quick re-entry',
        icon: Briefcase,
        staffAnyPermission: STAFF_ACTIVE_CASE_PERMISSIONS,
      },
      { to: '/attorney-dashboard/cases/calendar', id: 'calendar', label: 'Calendar & Consults', description: 'Upcoming meetings', icon: CalendarDays, staffAction: 'schedule' },
      { to: '/attorney-dashboard/cases/messages', id: 'messages', label: 'Messages', description: 'Client threads', icon: MessagesSquare, staffAction: 'message' },
    ],
  },
  HELP_SECTION,
]

/** The sidebar sections for this user, with entries their role cannot use removed. */
function useNavSections(): NavSection[] {
  const { isFirmAdmin, isStaff } = useAttorneyWorkspace()
  const { access } = useFirmAccess()
  return (isStaff ? STAFF_NAV_SECTIONS : NAV_SECTIONS).map((section) => ({
    ...section,
    entries: section.entries.filter(
      (entry) =>
        (!entry.firmAdminOnly || isFirmAdmin || access?.permissions?.includes('manage_users')) &&
        (!entry.staffAction || access?.actions?.[entry.staffAction] === true) &&
        (!entry.staffAnyPermission || entry.staffAnyPermission.some((p) => access?.permissions?.includes(p))),
    ),
  }))
}

// Per-domain color coding for the nav chips + active states. Lead Generation is
// blue (acquisition), Case Management is emerald (delivery), Help is neutral.
type DomainId = 'workspace' | 'leadgen' | 'casework' | 'help'

const DOMAIN_STYLE: Record<DomainId, {
  row: string
  chipActive: string
  chipIdle: string
  bar: string
  desc: string
  pillActive: string
}> = {
  workspace: {
    row: 'bg-violet-50 text-violet-900',
    chipActive: 'bg-violet-600 text-white',
    chipIdle: 'bg-violet-50 text-violet-500 group-hover:bg-violet-100 group-hover:text-violet-700',
    bar: 'bg-violet-600',
    desc: 'text-violet-500',
    pillActive: 'border-violet-300 bg-violet-50 text-violet-700',
  },
  leadgen: {
    row: 'bg-blue-50 text-blue-900',
    chipActive: 'bg-blue-600 text-white',
    chipIdle: 'bg-blue-50 text-blue-500 group-hover:bg-blue-100 group-hover:text-blue-700',
    bar: 'bg-blue-600',
    desc: 'text-blue-500',
    pillActive: 'border-blue-300 bg-blue-50 text-blue-700',
  },
  casework: {
    row: 'bg-emerald-50 text-emerald-900',
    chipActive: 'bg-emerald-600 text-white',
    chipIdle: 'bg-emerald-50 text-emerald-600 group-hover:bg-emerald-100 group-hover:text-emerald-700',
    bar: 'bg-emerald-600',
    desc: 'text-emerald-600',
    pillActive: 'border-emerald-300 bg-emerald-50 text-emerald-700',
  },
  help: {
    row: 'bg-slate-100 text-slate-900',
    chipActive: 'bg-slate-700 text-white',
    chipIdle: 'bg-slate-100 text-slate-500 group-hover:bg-slate-200 group-hover:text-slate-700',
    bar: 'bg-slate-700',
    desc: 'text-slate-500',
    pillActive: 'border-slate-300 bg-slate-100 text-slate-800',
  },
}

function domainStyle(id: string) {
  return DOMAIN_STYLE[(id as DomainId)] ?? DOMAIN_STYLE.leadgen
}

// Static case-management pages that live directly under /cases/*. Anything else in
// that slot (or under /lead/*) is a single-case workspace file.
const STATIC_CASE_PAGES = new Set([
  // `copilot` kept so the legacy /cases/copilot redirect is not treated as a lead id.
  'active', 'workspace', 'calendar', 'scheduling', 'messages', 'team', 'activity', 'documents', 'tasks', 'deadlines', 'contacts', 'billing', 'firm', 'intake', 'ai-manager', 'copilot',
])

/** True when the path is a single-case workspace file (/lead/:id/... or /cases/:id/...). */
function isCaseFilePath(pathname: string): boolean {
  if (pathname.startsWith('/attorney-dashboard/lead/')) return true
  const m = pathname.match(/^\/attorney-dashboard\/cases\/([^/]+)/)
  return Boolean(m && !STATIC_CASE_PAGES.has(m[1]))
}

function navEntryActive(to: string, pathname: string): boolean {
  if (pathname === to || pathname.startsWith(`${to}/`)) return true
  // Active Cases is the single door into a case, so it owns the single-case
  // workspace file routes (/lead/:id/... and /cases/:id/...) for highlighting.
  if ((to === '/attorney-dashboard/cases/active' || to === STAFF_CASES_ROUTE) && isCaseFilePath(pathname)) return true
  return false
}

function domainForPath(pathname: string): 'leadGeneration' | 'caseManagement' | 'workspace' {
  if (pathname.startsWith('/attorney-dashboard/leadgen')) return 'leadGeneration'
  if (pathname.startsWith('/attorney-dashboard/cases')) return 'caseManagement'
  if (isCaseFilePath(pathname)) return 'caseManagement'
  return 'workspace'
}

const MESSAGES_ROUTE = '/attorney-dashboard/cases/messages'

function NavBadge({ count }: { count: number }) {
  if (count <= 0) return null
  return (
    <span className="ml-auto inline-flex h-5 min-w-[1.25rem] shrink-0 items-center justify-center rounded-full bg-rose-500 px-1.5 text-[11px] font-bold leading-none text-white">
      {count > 99 ? '99+' : count}
    </span>
  )
}

const NOTIFICATIONS_ROUTE = '/attorney-dashboard/notifications'

function Sidebar() {
  const location = useLocation()
  const { t } = useLanguage()
  const { attorney, isStaff, unreadMessages, unreadTeamMessages, unreadNotifications } = useAttorneyWorkspace()
  const firmName = useFirmAccess().access?.firm?.name || attorney.firmName
  const navSections = useNavSections()

  const isActive = (to: string) => navEntryActive(to, location.pathname)
  const badgeFor = (to: string) =>
    to === MESSAGES_ROUTE ? unreadMessages + (isStaff ? 0 : unreadTeamMessages) : 0

  return (
    <aside className="hidden w-64 shrink-0 lg:block">
      <div
        data-tour="sidebar"
        className="sticky top-24 max-h-[calc(100vh-7rem)] space-y-5 overflow-y-auto overscroll-contain rounded-2xl border border-slate-200 bg-white p-3 shadow-sm [scrollbar-width:thin] [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-slate-300 dark:[&::-webkit-scrollbar-thumb]:bg-slate-600 [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar]:w-2"
      >
        <Link
          to={isStaff ? '/staff-profile' : '/attorney-profile'}
          title={isStaff ? 'View your profile' : 'View your attorney profile'}
          className="group flex items-center gap-3 rounded-xl border border-slate-200 bg-gradient-to-br from-slate-50 to-white px-3 py-2.5 transition hover:border-brand-200 hover:shadow-sm"
        >
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-brand-500 to-brand-700 text-xs font-bold text-white shadow-sm">
            {initials(attorney.name)}
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-slate-800">{attorney.name}</p>
            <p className="truncate text-xs text-slate-500">{firmName || t('attorneyWorkspace.workspaceSubtitle')}</p>
          </div>
          <ChevronRight className="h-4 w-4 shrink-0 text-slate-300 transition group-hover:translate-x-0.5 group-hover:text-brand-500" />
        </Link>

        {!isStaff && (() => {
          const active = navEntryActive(NOTIFICATIONS_ROUTE, location.pathname)
          return (
            <Link
              to={NOTIFICATIONS_ROUTE}
              data-tour="nav-notifications"
              title={t('attorneyWorkspace.notifications.description')}
              className={`group relative flex items-center gap-3 rounded-xl px-2.5 py-1.5 text-sm transition ${
                active ? 'bg-brand-50 text-brand-900' : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              {active && <span className="absolute left-0 top-1/2 h-6 w-1 -translate-y-1/2 rounded-r-full bg-brand-600" />}
              <span
                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition ${
                  active ? 'bg-brand-600 text-white' : 'bg-slate-100 text-slate-500 group-hover:bg-slate-200'
                }`}
              >
                <Bell className="h-4 w-4" />
              </span>
              <span className="min-w-0 truncate font-medium leading-tight">{t('attorneyWorkspace.notifications.label')}</span>
              <NavBadge count={unreadNotifications} />
            </Link>
          )
        })()}

        {navSections.map((section) => {
          const entries = section.entries
          const style = domainStyle(section.id)
          return (
            <div key={section.id} data-tour={`nav-${section.id}`}>
              <p className="mb-1.5 px-2 text-[10px] font-bold uppercase tracking-[0.12em] text-slate-400">
                {t(`attorneyWorkspace.sections.${section.id}`)}
              </p>
              <nav className="space-y-0.5">
                {entries.map((entry) => {
                  const Icon = entry.icon
                  const active = isActive(entry.to)
                  if (entry.comingSoon) {
                    return (
                      <span
                        key={entry.to}
                        className="group relative flex items-center gap-3 rounded-xl px-2.5 py-2 text-sm opacity-50 cursor-default select-none"
                      >
                        <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${style.chipIdle}`}>
                          <Icon className="h-4 w-4" />
                        </span>
                        <span className="min-w-0">
                          <span className="block font-medium leading-tight">{t(`attorneyWorkspace.nav.${entry.id}.label`)}</span>
                          <span className="block text-[11px] leading-tight text-slate-400">{t('attorneyWorkspace.comingSoon')}</span>
                        </span>
                      </span>
                    )
                  }
                  return (
                    <Link
                      key={entry.to}
                      to={entry.to}
                      data-tour={`nav-${entry.id}`}
                      title={entry.description ? t(`attorneyWorkspace.nav.${entry.id}.description`) : undefined}
                      className={`group relative flex items-center gap-3 rounded-xl px-2.5 py-1.5 text-sm transition ${
                        active ? style.row : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                      }`}
                    >
                      {active && (
                        <span className={`absolute left-0 top-1/2 h-6 w-1 -translate-y-1/2 rounded-r-full ${style.bar}`} />
                      )}
                      <span
                        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition ${
                          active ? style.chipActive : style.chipIdle
                        }`}
                      >
                        <Icon className="h-4 w-4" />
                      </span>
                      <span className="min-w-0 truncate font-medium leading-tight">{t(`attorneyWorkspace.nav.${entry.id}.label`)}</span>
                      <NavBadge count={badgeFor(entry.to)} />
                    </Link>
                  )
                })}
              </nav>
            </div>
          )
        })}
      </div>
    </aside>
  )
}

function MobileNav() {
  const location = useLocation()
  const { t } = useLanguage()
  const { isStaff, unreadMessages, unreadTeamMessages, unreadNotifications } = useAttorneyWorkspace()
  const isActive = (to: string) => navEntryActive(to, location.pathname)
  const badgeFor = (to: string) =>
    to === MESSAGES_ROUTE ? unreadMessages + (isStaff ? 0 : unreadTeamMessages) : 0
  const entries = useNavSections().flatMap((s) => s.entries.map((e) => ({ ...e, domain: s.id })))
  const notificationsActive = navEntryActive(NOTIFICATIONS_ROUTE, location.pathname)
  return (
    <div className="lg:hidden">
      <div className="flex gap-2 overflow-x-auto pb-2 [-webkit-overflow-scrolling:touch]">
        {!isStaff && <Link
          to={NOTIFICATIONS_ROUTE}
          className={`flex shrink-0 items-center gap-2 rounded-full border py-1.5 pl-1.5 pr-3 text-xs font-semibold transition ${
            notificationsActive ? 'border-brand-300 bg-brand-50 text-brand-700' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
          }`}
        >
          <span
            className={`relative flex h-5 w-5 items-center justify-center rounded-full ${
              notificationsActive ? 'bg-brand-600 text-white' : 'bg-slate-100 text-slate-500'
            }`}
          >
            <Bell className="h-3 w-3" />
            {unreadNotifications > 0 && (
              <span className="absolute -right-1 -top-1 flex h-3.5 min-w-[0.875rem] items-center justify-center rounded-full bg-rose-500 px-1 text-[9px] font-bold leading-none text-white">
                {unreadNotifications > 9 ? '9+' : unreadNotifications}
              </span>
            )}
          </span>
          {t('attorneyWorkspace.notifications.label')}
        </Link>}
        {entries.map((entry) => {
          const Icon = entry.icon
          const active = isActive(entry.to)
          const style = domainStyle(entry.domain as string)
          if (entry.comingSoon) {
            return (
              <span
                key={entry.to}
                className="flex shrink-0 items-center gap-2 rounded-full border border-slate-200 bg-white py-1.5 pl-1.5 pr-3 text-xs font-semibold opacity-50 cursor-default select-none"
              >
                <span className={`flex h-5 w-5 items-center justify-center rounded-full ${style.chipIdle}`}>
                  <Icon className="h-3 w-3" />
                </span>
                {t(`attorneyWorkspace.nav.${entry.id}.label`)}
                <span className="text-[10px] font-normal text-slate-400">{t('attorneyWorkspace.soon')}</span>
              </span>
            )
          }
          return (
            <Link
              key={entry.to}
              to={entry.to}
              className={`flex shrink-0 items-center gap-2 rounded-full border py-1.5 pl-1.5 pr-3 text-xs font-semibold transition ${
                active ? style.pillActive : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
              }`}
            >
              <span
                className={`relative flex h-5 w-5 items-center justify-center rounded-full ${
                  active ? style.chipActive : style.chipIdle
                }`}
              >
                <Icon className="h-3 w-3" />
                {badgeFor(entry.to) > 0 && (
                  <span className="absolute -right-1 -top-1 flex h-3.5 min-w-[0.875rem] items-center justify-center rounded-full bg-rose-500 px-1 text-[9px] font-bold leading-none text-white">
                    {badgeFor(entry.to) > 9 ? '9+' : badgeFor(entry.to)}
                  </span>
                )}
              </span>
              {t(`attorneyWorkspace.nav.${entry.id}.label`)}
            </Link>
          )
        })}
      </div>
    </div>
  )
}

function WorkspaceChrome() {
  const location = useLocation()
  const { t } = useLanguage()
  const domain = domainForPath(location.pathname)
  // Global (case/contact/document) search is a Case Management tool — it's noise on
  // the Lead Generation screens (New Matches, Match Quality, Marketplace), so hide it there.
  const isLeadGen = location.pathname.startsWith('/attorney-dashboard/leadgen')
  // Dense, grid-based screens go full-bleed for more room; text/form pages stay
  // centered at a comfortable reading width. Calendar also hides global search.
  const isFullWidth = isWideAttorneyRoute(location.pathname)
  const isCalendar = isCalendarRoute(location.pathname)
  const { isStaff } = useAttorneyWorkspace()
  useWorkspaceUsage(location.pathname)
  const firmName = useFirmAccess().access?.firm?.name
  return (
    <div className={isFullWidth ? 'w-full' : 'mx-auto w-full max-w-7xl'}>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="flex min-w-0 items-center gap-2 text-xs font-medium text-slate-500">
          <span className="font-semibold text-slate-700">ClearCaseIQ</span>
          <span className="text-slate-300">/</span>
          <span className="truncate">{t(`attorneyWorkspace.domain.${domain}`)}</span>
        </div>
        {firmName && (
          <div
            className="mx-auto flex min-w-0 items-center gap-2 rounded-full border border-brand-200 bg-brand-50 px-3 py-1 text-xs text-brand-800"
            title={firmName}
          >
            <Building2 className="h-3.5 w-3.5 shrink-0 text-brand-600" />
            <span className="shrink-0 text-brand-600">{t('attorneyWorkspace.associatedWith')}</span>
            <span className="truncate font-semibold">{firmName}</span>
          </div>
        )}
      </div>
      <div className="flex gap-6">
        <Sidebar />
        <div className="min-w-0 flex-1 space-y-4">
          {!isLeadGen && !isCalendar && !isStaff && <GlobalSearch />}
          <MobileNav />
          {!isStaff && (
            <>
              <AttorneyAgreementGate />
              <AttorneyReadinessBanner />
            </>
          )}
          <Outlet />
        </div>
      </div>
    </div>
  )
}

export default function AttorneyWorkspaceLayout() {
  return (
    <AttorneyWorkspaceProvider>
      <TourProvider>
        <WorkspaceChrome />
      </TourProvider>
    </AttorneyWorkspaceProvider>
  )
}
