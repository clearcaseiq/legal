import { describe, expect, it } from 'vitest'
import { plaintiffTargetForNotification } from './webRoutes'

describe('plaintiff notification routing', () => {
  it('routes offers to native detail without attorney screens', () => {
    expect(
      plaintiffTargetForNotification({
        type: 'plaintiff.offer_received',
        eventId: 'offer-1',
        assessmentId: 'case-1',
      })
    ).toEqual({
      pathname: '/(app)/offer/[eventId]',
      params: { eventId: 'offer-1', caseId: 'case-1' },
    })
  })

  it('routes message, document, and signature notifications safely', () => {
    expect(plaintiffTargetForNotification({ type: 'chat_message', chatRoomId: 'room-1' })?.pathname).toBe(
      '/(app)/chat/[roomId]'
    )
    expect(plaintiffTargetForNotification({ type: 'plaintiff.document_request' })?.pathname).toBe(
      '/(app)/(tabs)/calendar'
    )
    expect(
      plaintiffTargetForNotification({
        type: 'plaintiff.signature_requested',
        link: '/sign/session/token-1',
      })?.pathname
    ).toBe('/(app)/sign-session')
  })
})
