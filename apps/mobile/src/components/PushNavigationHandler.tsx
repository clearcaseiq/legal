import { useEffect } from 'react'
import * as Notifications from 'expo-notifications'
import * as Haptics from 'expo-haptics'
import { useRouter } from 'expo-router'
import { navigateAttorneyQueueItem, openMobileTarget, type QueueActionType } from '../lib/attorneyQueueNav'
import { caseTarget, mobileTargetForNotification, plaintiffTargetForNotification } from '../lib/webRoutes'
import { useAttorneyDashboardData } from '../contexts/AttorneyDashboardContext'
import { ACCEPT_LEAD_ACTION, DECLINE_LEAD_ACTION } from '../contexts/NotificationContext'
import { runOrQueue } from '../lib/offlineQueue'
import { useAuth } from '../contexts/AuthContext'

/**
 * Handles notification taps for deep linking (must render under the authenticated app stack).
 */
export function PushNavigationHandler() {
  const router = useRouter()
  const { user } = useAuth()
  const { refresh } = useAttorneyDashboardData()

  useEffect(() => {
    const refreshAfterNavigation = () => {
      void refresh({ force: true, silent: true })
    }

    const handleResponse = (response: Notifications.NotificationResponse) => {
      const data = response.notification.request.content.data as Record<string, string> | undefined
      const actionId = response.actionIdentifier

      if (user?.role === 'plaintiff') {
        const target = plaintiffTargetForNotification(data || {})
        if (target) openMobileTarget(target)
        return
      }

      // One-tap Accept from the notification's action button.
      if (actionId === ACCEPT_LEAD_ACTION && data?.leadId) {
        void (async () => {
          try {
            await runOrQueue({ type: 'lead_decision', payload: { leadId: data.leadId, decision: 'accept' } })
            try {
              await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
            } catch {
              /* no-op */
            }
          } catch {
            /* surfaced on the lead screen below */
          }
          router.push(`/(app)/lead/${data.leadId}`)
          refreshAfterNavigation()
        })()
        return
      }

      // One-tap Decline opens the lead with the decline reason picker (reasons matter for routing).
      if (actionId === DECLINE_LEAD_ACTION && data?.leadId) {
        router.push(`/(app)/lead/${data.leadId}?action=decline`)
        refreshAfterNavigation()
        return
      }

      const type = data?.type || data?.eventType
      if (!data || !type) return
      try {
        if (type === 'chat_message' && data.chatRoomId) {
          router.push(`/(app)/chat/${data.chatRoomId}`)
          refreshAfterNavigation()
          return
        }
        if (['case_match', 'new_lead', 'lead_expiring', 'lead_assigned', 'consult_reminder'].includes(type) && data.leadId) {
          router.push(`/(app)/lead/${data.leadId}`)
          refreshAfterNavigation()
          return
        }
        if (['document_request', 'document_uploaded', 'review_documents'].includes(type)) {
          if (data.leadId) openMobileTarget(caseTarget(data.leadId, 'documents'))
          else router.push('/(app)/document-requests')
          refreshAfterNavigation()
          return
        }
        if (['task_due', 'task_created', 'blocker_task', 'attorney.task_assigned'].includes(type)) {
          if (data.taskId && data.leadId) {
            router.push({ pathname: '/(app)/task/[taskId]', params: { taskId: data.taskId, leadId: data.leadId } })
          } else if (data.leadId) {
            openMobileTarget(caseTarget(data.leadId, 'tasks'))
          } else {
            router.push('/(app)/tasks')
          }
          refreshAfterNavigation()
          return
        }
        if (data.actionType && data.leadId) {
          navigateAttorneyQueueItem({
            actionType: data.actionType as QueueActionType,
            leadId: data.leadId,
          })
          refreshAfterNavigation()
          return
        }
        const target = mobileTargetForNotification({ type, link: data.link, leadId: data.leadId })
        if (target) {
          openMobileTarget(target)
          refreshAfterNavigation()
        }
      } catch (error) {
        if (__DEV__) {
          console.warn('[PushNavigationHandler] Failed to handle notification response', error)
        }
      }
    }

    Notifications.getLastNotificationResponseAsync()
      .then((response) => {
        if (response) handleResponse(response)
      })
      .catch(() => {})

    const sub = Notifications.addNotificationResponseReceivedListener(handleResponse)
    return () => sub.remove()
  }, [refresh, router, user?.role])

  return null
}
