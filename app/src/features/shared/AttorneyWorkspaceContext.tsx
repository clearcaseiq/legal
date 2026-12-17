import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { getStoredRole, getStoredUser } from '../../lib/auth'
import { getAttorneyUnreadCount, getFirmDirectMessageUnread, getAttorneyNotificationUnreadCount } from '../../lib/api'
import { useFirmDashboardSummary } from '../../hooks/useFirmDashboardSummary'
import { useVisibilityPoll } from '../../hooks/useVisibilityPoll'

/** How often (ms) to refresh the unread badges while this tab is visible. */
export const UNREAD_POLL_MS = 30_000

const backgroundGet = { retries: 0 }

export interface AttorneyIdentity {
  id: string | null
  name: string
  email: string | null
  firmName: string | null
}

export interface AttorneyWorkspaceValue {
  attorney: AttorneyIdentity
  /** Firm role resolved from the firm workspace context (e.g. 'firm_admin', 'attorney'). */
  firmRole: string | null
  /** Firm permission strings resolved for the current member. */
  permissions: string[]
  /** True when the signed-in attorney can see firm-wide (all-attorney) surfaces. */
  isFirmAdmin: boolean
  /** Non-attorney firm staff (paralegal, intake, …) opening a case from the firm dashboard. */
  isStaff: boolean
  loading: boolean
  /** Unread in-app client messages across all of this attorney's threads (polled). */
  unreadMessages: number
  /** Unread direct messages from firm colleagues (Team Chat), polled. */
  unreadTeamMessages: number
  /** Unread in-app notifications (matches, deadlines, activity), polled. */
  unreadNotifications: number
}

const AttorneyWorkspaceContext = createContext<AttorneyWorkspaceValue | null>(null)

function readStoredAttorney(): AttorneyIdentity {
  const attorney = getStoredUser<{
    id?: string
    name?: string
    firstName?: string
    lastName?: string
    email?: string
    firmName?: string
  }>('attorney')
  const user = getStoredUser<{ firstName?: string; lastName?: string; email?: string }>('user')

  const firstName = attorney?.firstName || user?.firstName || ''
  const lastName = attorney?.lastName || user?.lastName || ''
  const composed = `${firstName} ${lastName}`.trim()

  return {
    id: attorney?.id ?? null,
    name: attorney?.name || composed || 'Attorney',
    email: attorney?.email || user?.email || null,
    firmName: attorney?.firmName ?? null,
  }
}

export function AttorneyWorkspaceProvider({ children }: { children: ReactNode }) {
  const { data, loading } = useFirmDashboardSummary()
  const [unreadMessages, setUnreadMessages] = useState(0)
  const [unreadTeamMessages, setUnreadTeamMessages] = useState(0)
  const [unreadNotifications, setUnreadNotifications] = useState(0)

  // Poll the unread-message counts so the "Messages" / "Team Chat" nav badges stay
  // fresh while the attorney works elsewhere. Best-effort; errors are ignored.
  // Also refresh immediately when a thread is marked read (CP-602) or the tab
  // regains focus / visibility.
  const isStaff = getStoredRole() === 'staff'

  const refreshUnread = (signal: AbortSignal) => {
    const opts = { ...backgroundGet, signal }
    if (!isStaff) {
      void getAttorneyUnreadCount(opts)
        .then((res) => {
          if (!signal.aborted) setUnreadMessages(Number(res?.unreadCount) || 0)
        })
        .catch(() => {
          /* ignore transient failures */
        })
    }
    void getFirmDirectMessageUnread(opts)
      .then((dm) => {
        if (!signal.aborted) setUnreadTeamMessages(Number(dm?.count) || 0)
      })
      .catch(() => {
        /* ignore transient failures */
      })
    void getAttorneyNotificationUnreadCount(opts)
      .then((notif) => {
        if (!signal.aborted) setUnreadNotifications(Number(notif?.count) || 0)
      })
      .catch(() => {
        /* ignore transient failures */
      })
  }

  useVisibilityPoll(refreshUnread, UNREAD_POLL_MS)

  useEffect(() => {
    const onMarkedRead = () => refreshUnread(new AbortController().signal)
    window.addEventListener('attorney-unread-refresh', onMarkedRead)
    return () => window.removeEventListener('attorney-unread-refresh', onMarkedRead)
  }, [isStaff])

  const value = useMemo<AttorneyWorkspaceValue>(() => {
    const attorney = readStoredAttorney()
    const workspace = (data?.workspace ?? {}) as { currentRole?: string; permissions?: string[] }
    const firmRole = workspace.currentRole ?? null
    const permissions = Array.isArray(workspace.permissions) ? workspace.permissions : []
    const isFirmAdmin =
      firmRole === 'firm_admin' ||
      permissions.includes('view_all_cases') ||
      permissions.includes('manage_users')

    return { attorney, firmRole, permissions, isFirmAdmin, isStaff, loading, unreadMessages, unreadTeamMessages, unreadNotifications }
  }, [data, loading, isStaff, unreadMessages, unreadTeamMessages, unreadNotifications])

  return <AttorneyWorkspaceContext.Provider value={value}>{children}</AttorneyWorkspaceContext.Provider>
}

/** Null outside the workspace layout, e.g. on /firm-settings. */
export function useOptionalAttorneyWorkspace(): AttorneyWorkspaceValue | null {
  return useContext(AttorneyWorkspaceContext)
}

export function useAttorneyWorkspace(): AttorneyWorkspaceValue {
  const ctx = useContext(AttorneyWorkspaceContext)
  if (!ctx) {
    throw new Error('useAttorneyWorkspace must be used within an AttorneyWorkspaceProvider')
  }
  return ctx
}
