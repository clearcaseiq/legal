import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./prisma', () => import('../test/universalPrismaMock'))
vi.mock('./platform-notifications', () => ({
  createNotificationEvent: vi.fn().mockResolvedValue({ id: 'event-1' }),
}))
vi.mock('./attorney-push', () => ({ notifyAttorneyByUserEmail: vi.fn() }))

import { prisma } from './prisma'
import { resetUniversalPrismaMock } from '../test/universalPrismaMock'
import { createNotificationEvent } from './platform-notifications'
import { sendPlaintiffStatusUpdate } from './case-notifications'

const createEvent = vi.mocked(createNotificationEvent)

describe('sendPlaintiffStatusUpdate', () => {
  beforeEach(() => {
    resetUniversalPrismaMock()
    createEvent.mockReset()
    createEvent.mockResolvedValue({ id: 'event-1' } as any)
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue({
      userId: 'user-1',
      user: { email: 'client@example.com', firstName: 'Dana' },
    } as any)
    vi.mocked(prisma.attorney.findUnique).mockResolvedValue({ id: 'att-1', name: 'Ari Cohen' } as any)
    vi.mocked(prisma.chatRoom.findUnique).mockResolvedValue({ id: 'room-1' } as any)
  })

  it('emails and notifies the client, and includes the attorney note', async () => {
    const ok = await sendPlaintiffStatusUpdate({
      assessmentId: 'assess-1',
      status: 'NEGOTIATION',
      message: 'The adjuster made a first offer.',
      attorneyId: 'att-1',
    })

    expect(ok).toBe(true)
    const channels = createEvent.mock.calls.map((call) => (call[0] as any).channel)
    expect(channels).toEqual(['email', 'in_app'])
    const email = createEvent.mock.calls[0][0] as any
    expect(email.recipient).toBe('client@example.com')
    expect(email.eventType).toBe('plaintiff.case_stage_changed')
    expect(email.subject).toBe('Your case status: Negotiation')
    expect(email.body).toContain('Message from Ari Cohen:')
    expect(email.body).toContain('The adjuster made a first offer.')
    expect((createEvent.mock.calls[1][0] as any).body).toContain('The adjuster made a first offer.')
  })

  it('posts the note to the client inbox as a message from the attorney', async () => {
    await sendPlaintiffStatusUpdate({
      assessmentId: 'assess-1',
      status: 'FILED',
      message: 'We filed today.',
      attorneyId: 'att-1',
    })

    expect(prisma.message.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ chatRoomId: 'room-1', senderType: 'attorney', content: 'We filed today.' }),
    })
  })

  it('sends no inbox message when there is no note', async () => {
    const ok = await sendPlaintiffStatusUpdate({ assessmentId: 'assess-1', status: 'FILED', attorneyId: 'att-1' })

    expect(ok).toBe(true)
    expect(createEvent).toHaveBeenCalledTimes(2)
    expect(prisma.message.create).not.toHaveBeenCalled()
  })

  it('reports false when the case has no client account to notify', async () => {
    vi.mocked(prisma.assessment.findUnique).mockResolvedValue({ userId: null, user: null } as any)

    const ok = await sendPlaintiffStatusUpdate({ assessmentId: 'assess-1', status: 'FILED', attorneyId: 'att-1' })

    expect(ok).toBe(false)
    expect(createEvent).not.toHaveBeenCalled()
  })

  it('ignores statuses the client tracker does not know', async () => {
    const ok = await sendPlaintiffStatusUpdate({ assessmentId: 'assess-1', status: 'BOGUS', attorneyId: 'att-1' })

    expect(ok).toBe(false)
    expect(createEvent).not.toHaveBeenCalled()
  })
})
