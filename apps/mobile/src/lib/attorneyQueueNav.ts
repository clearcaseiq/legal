import { Linking } from 'react-native'
import { router } from 'expo-router'
import { zonedWallClock } from './calendar'
import { webLink } from './legalLinks'
import { caseTarget, mobileTargetForWebPath, type MobileTarget } from './webRoutes'

/** Matches server `AttorneyQueueItem.actionType` */
export type QueueActionType =
  | 'request_documents'
  | 'document_request'
  | 'documents'
  | 'send_message'
  | 'reply_message'
  | 'schedule_consult'
  | 'consult_reminder'
  | 'open_demand'
  | 'open_negotiation'
  | 'open_health'
  | 'case_health'
  | 'review_documents'
  | 'review_evidence'
  | 'review_task'
  | 'task_due'
  | 'new_lead'
  | 'open_lead'

export function openMobileTarget(target: MobileTarget) {
  router.push((target.params ? { pathname: target.pathname, params: target.params } : target.pathname) as any)
}

/** Open a web URL or path on the matching app screen, or in the browser when the app has none. */
export function openWebLinkInApp(link: string) {
  const target = mobileTargetForWebPath(link)
  if (target) openMobileTarget(target)
  else void Linking.openURL(/^https?:\/\//i.test(link) ? link : webLink(link))
}

/** Same destinations as the web's daily queue (AttorneyDashboardShell queue actions). */
export function navigateAttorneyQueueItem(params: { actionType: QueueActionType; leadId: string }) {
  const { actionType, leadId } = params
  if (!leadId) {
    router.push('/(app)/(tabs)/inbox')
    return
  }
  switch (actionType) {
    case 'send_message':
    case 'reply_message':
      openMobileTarget({ pathname: '/(app)/lead/[id]', params: { id: leadId, action: 'message' } })
      return
    case 'review_task':
    case 'task_due':
      openMobileTarget(caseTarget(leadId, 'tasks'))
      return
    case 'request_documents':
    case 'document_request':
      openMobileTarget({ pathname: '/(app)/request-docs', params: { leadId } })
      return
    case 'documents':
    case 'review_documents':
    case 'review_evidence':
      openMobileTarget(caseTarget(leadId, 'documents'))
      return
    case 'schedule_consult':
      openMobileTarget({ pathname: '/(app)/schedule-consult', params: { leadId } })
      return
    case 'open_demand':
      openMobileTarget(caseTarget(leadId, 'demand'))
      return
    case 'open_negotiation':
      openMobileTarget(caseTarget(leadId, 'negotiation'))
      return
    case 'consult_reminder':
    case 'open_health':
    case 'case_health':
    case 'new_lead':
    case 'open_lead':
    default:
      openMobileTarget(caseTarget(leadId))
  }
}

/**
 * Whether `iso` falls on the same calendar day as `ref` — in `timeZone` when one
 * is given, otherwise the device's. "Today" has to mean the attorney's business
 * day: read against a device in another zone, an evening consult counted as
 * tomorrow and dropped off the today list (CP-425).
 */
export function isSameCalendarDay(iso: string, timeZone?: string | null, ref: Date = new Date()) {
  const d = zonedWallClock(iso, timeZone)
  if (Number.isNaN(d.getTime())) return false
  const refLocal = zonedWallClock(ref, timeZone)
  return (
    d.getFullYear() === refLocal.getFullYear() &&
    d.getMonth() === refLocal.getMonth() &&
    d.getDate() === refLocal.getDate()
  )
}
