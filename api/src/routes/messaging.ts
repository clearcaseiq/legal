import { Router } from 'express'
import { prisma } from '../lib/prisma'
import { notifyAttorneyByUserEmail } from '../lib/attorney-push'
import { logger } from '../lib/logger'
import { z } from 'zod'
import { authMiddleware, AuthRequest } from '../lib/auth'
import {
  requireClientConsentsMiddleware,
  requireVerifiedEmailMiddleware,
} from '../lib/client-consent-guard'
import { notifyAttorneyInApp } from '../lib/case-notifications'
import { ATTORNEY_EVENTS } from '../lib/notification-events'
import { getPlaintiffLanguage } from '../lib/translate'
import { decorateMessagesForReader } from '../lib/messaging-translate'
import { resolveMemberAccess } from '../lib/firm-access'

const router = Router()

const attorneyChatSelect = {
  id: true,
  name: true,
  email: true,
  phone: true,
  bookingSlug: true,
  attorneyProfile: { select: { photoUrl: true } },
} as const

function mapAttorneyForChat(attorney: {
  id: string
  name: string
  // Attorney.email is nullable in the schema (bulk-imported attorneys may lack
  // one), so accept null here and pass it through to the client.
  email: string | null
  phone?: string | null
  bookingSlug?: string | null
  profile?: string | null
  attorneyProfile?: { photoUrl?: string | null } | null
} | null) {
  if (!attorney) return null
  let profile: unknown = null
  if (attorney.profile) {
    try {
      profile = JSON.parse(attorney.profile)
    } catch {
      profile = null
    }
  }
  return {
    id: attorney.id,
    name: attorney.name,
    email: attorney.email,
    phone: attorney.phone ?? null,
    bookingSlug: attorney.bookingSlug ?? null,
    photoUrl: attorney.attorneyProfile?.photoUrl || null,
    profile,
  }
}

const MessageCreate = z
  .object({
    chatRoomId: z.string().optional(),
    // attorneyId is only needed when opening a brand-new chat room. When posting
    // to an existing chatRoomId the room already knows the attorney, so requiring
    // it here caused every send to fail validation (attorneyId "Invalid input").
    attorneyId: z.string().optional(),
    assessmentId: z.string().optional(),
    content: z.string().min(1).max(2000),
    messageType: z.enum(['text', 'image', 'file']).default('text'),
    metadata: z.string().optional()
  })
  .refine((data) => Boolean(data.chatRoomId || data.attorneyId), {
    message: 'attorneyId is required when chatRoomId is not provided',
    path: ['attorneyId'],
  })

const ChatBotMessage = z.object({
  message: z.string().min(1).max(1000),
  sessionId: z.string().optional(),
  context: z.string().optional()
})

// Get or create chat room with an attorney
router.post(
  '/chat-room',
  authMiddleware,
  requireClientConsentsMiddleware(),
  requireVerifiedEmailMiddleware(),
  async (req: AuthRequest, res) => {
  try {
    const { attorneyId, assessmentId } = req.body

    if (!attorneyId) {
      return res.status(400).json({ error: 'Attorney ID is required' })
    }

    // Check if attorney exists
    const attorney = await prisma.attorney.findUnique({
      where: { id: attorneyId, isActive: true }
    })

    if (!attorney) {
      return res.status(404).json({ error: 'Attorney not found' })
    }

    // Get or create chat room
    let chatRoom = await prisma.chatRoom.findUnique({
      where: {
        userId_attorneyId: {
          userId: req.user!.id,
          attorneyId
        }
      },
      include: {
        messages: {
          orderBy: { createdAt: 'desc' },
          take: 20
        },
        attorney: {
          select: attorneyChatSelect,
        },
        assessment: {
          select: {
            id: true,
            claimType: true,
            venueState: true
          }
        }
      }
    })

    if (!chatRoom) {
      chatRoom = await prisma.chatRoom.create({
        data: {
          userId: req.user!.id,
          attorneyId,
          assessmentId
        },
        include: {
          messages: true,
          attorney: {
            select: attorneyChatSelect,
          },
          assessment: {
            select: {
              id: true,
              claimType: true,
              venueState: true
            }
          }
        }
      })
    }

    // Reverse messages to show oldest first
    chatRoom.messages = chatRoom.messages.reverse()

    // CP-572: keep original `content`; attach contentTranslated for the reader.
    const readerLang = getPlaintiffLanguage(req)
    const messages = await decorateMessagesForReader(chatRoom.messages, readerLang, 'user')

    res.json({
      chatRoomId: chatRoom.id,
      attorney: mapAttorneyForChat(chatRoom.attorney),
      assessment: chatRoom.assessment,
      messages,
      status: chatRoom.status,
      lastMessageAt: chatRoom.lastMessageAt,
      createdAt: chatRoom.createdAt
    })
  } catch (error) {
    logger.error('Failed to get or create chat room', { error, userId: req.user?.id })
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Get user's chat rooms
router.get('/chat-rooms', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const chatRooms = await prisma.chatRoom.findMany({
      where: { userId: req.user!.id },
      include: {
        attorney: {
          select: {
            ...attorneyChatSelect,
            profile: true,
          }
        },
        assessment: {
          select: {
            id: true,
            referenceCode: true,
            claimType: true,
            venueState: true
          }
        },
        messages: {
          orderBy: { createdAt: 'desc' },
          take: 1
        }
      },
      // lastMessageAt is null until the first message, and Postgres sorts NULLs
      // first on DESC — which pushed never-used rooms above active threads (CP-306).
      orderBy: [{ lastMessageAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }]
    })

    const parsedChatRooms = chatRooms.map((room) => ({
      ...room,
      attorney: mapAttorneyForChat(room.attorney),
    }))

    // CP-572: keep original last-message previews (no auto-translate).

    res.json(parsedChatRooms)
  } catch (error) {
    logger.error('Failed to get chat rooms', { error, userId: req.user?.id })
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Unread message summary for the plaintiff notification bell: total unread plus
// a per-conversation breakdown (attorney, case, last message, unread count).
router.get('/unread-summary', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const userId = req.user!.id

    const chatRooms = await prisma.chatRoom.findMany({
      where: { userId },
      include: {
        attorney: { select: { id: true, name: true } },
        assessment: { select: { id: true, referenceCode: true, claimType: true, venueState: true } },
        messages: { orderBy: { createdAt: 'desc' }, take: 1 }
      },
      orderBy: [{ lastMessageAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }]
    })

    const roomIds = chatRooms.map((r) => r.id)
    const unreadByRoom = roomIds.length > 0
      ? await prisma.message.groupBy({
          by: ['chatRoomId'],
          where: {
            chatRoomId: { in: roomIds },
            senderType: 'attorney',
            isRead: false
          },
          _count: { id: true }
        })
      : []
    const unreadMap: Record<string, number> = Object.fromEntries(
      unreadByRoom.map((u) => [u.chatRoomId, u._count.id])
    )

    const rooms = chatRooms.map((room) => ({
      id: room.id,
      assessmentId: room.assessmentId,
      attorney: room.attorney ? { id: room.attorney.id, name: room.attorney.name } : null,
      assessment: room.assessment,
      lastMessage: room.messages[0]
        ? {
            content: room.messages[0].content,
            senderType: room.messages[0].senderType,
            createdAt: room.messages[0].createdAt
          }
        : null,
      unreadCount: unreadMap[room.id] || 0
    }))

    const unreadCount = rooms.reduce((sum, r) => sum + r.unreadCount, 0)

    res.json({ unreadCount, rooms })
  } catch (error) {
    logger.error('Failed to get unread summary', { error, userId: req.user?.id })
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Attorney-side unread summary: total unread client messages plus a per-
// conversation breakdown (client, case, last message, unread, awaiting reply).
// Parallels the plaintiff /unread-summary but scoped to the attorney's rooms, so
// the attorney dashboard can power its Messages badges (Unread / Awaiting reply).
router.get('/attorney/unread-summary', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const email = req.user?.email
    if (!email) return res.status(401).json({ error: 'Unauthenticated' })
    const attorney = await prisma.attorney.findFirst({ where: { email }, select: { id: true } })
    let roomWhere: any
    if (attorney) {
      roomWhere = { attorneyId: attorney.id }
    } else {
      // Firm staff with "Message clients" see the firm's client threads on the
      // cases they can see: every one with View all cases, otherwise their case
      // team's and the firm's unstaffed cases (the Active Cases rule).
      const access = await resolveMemberAccess(prisma as any, req.user)
      if (!access || !access.permissions.includes('message_plaintiffs')) {
        return res.status(403).json({ error: 'Not an attorney account' })
      }
      const firmRoom = { attorney: { lawFirmId: access.lawFirmId } }
      roomWhere = access.permissions.includes('view_all_cases')
        ? firmRoom
        : {
            ...firmRoom,
            assessment: {
              OR: [
                { firmCaseAssignments: { some: { status: 'active', assignedUserId: access.userId } } },
                { firmCaseAssignments: { none: { status: 'active' } } },
              ],
            },
          }
    }

    const chatRooms = await prisma.chatRoom.findMany({
      where: roomWhere,
      include: {
        user: { select: { id: true, firstName: true, lastName: true, email: true, avatar: true } },
        assessment: { select: { id: true, referenceCode: true, claimType: true, venueState: true } },
        messages: { orderBy: { createdAt: 'desc' }, take: 1 },
      },
      orderBy: { lastMessageAt: 'desc' },
    })

    const assessmentIds = chatRooms.map((r) => r.assessmentId).filter(Boolean) as string[]
    const roomIds = chatRooms.map((r) => r.id)
    const [leadRows, unreadByRoom] = await Promise.all([
      assessmentIds.length > 0
        ? prisma.leadSubmission.findMany({
            where: { assessmentId: { in: assessmentIds } },
            select: { id: true, assessmentId: true },
          })
        : Promise.resolve([]),
      // Unread here means messages the CLIENT sent that the attorney hasn't read.
      roomIds.length > 0
        ? prisma.message.groupBy({
            by: ['chatRoomId'],
            where: { chatRoomId: { in: roomIds }, senderType: 'user', isRead: false },
            _count: { id: true },
          })
        : Promise.resolve([]),
    ])
    const leadByAssessment: Record<string, string> = Object.fromEntries(
      leadRows.map((l) => [l.assessmentId, l.id])
    )
    const unreadMap: Record<string, number> = Object.fromEntries(
      unreadByRoom.map((u) => [u.chatRoomId, u._count.id])
    )

    const rooms = await Promise.all(
      chatRooms.map(async (room) => {
        const last = room.messages[0]
        // CP-572: keep original last-message preview text.
        const lastMessage = last
          ? { content: last.content, senderType: last.senderType, createdAt: last.createdAt }
          : null
        const plaintiff = room.user
          ? {
              id: room.user.id,
              name: `${room.user.firstName || ''} ${room.user.lastName || ''}`.trim() || 'Plaintiff',
              email: room.user.email,
              avatar: room.user.avatar || null,
            }
          : null
        return {
          id: room.id,
          leadId: room.assessmentId ? leadByAssessment[room.assessmentId] || null : null,
          assessmentId: room.assessmentId,
          plaintiff,
          assessment: room.assessment,
          lastMessage,
          unreadCount: unreadMap[room.id] || 0,
          // Attorney sent the last message -> waiting on the client to respond.
          awaitingReply: last?.senderType === 'attorney',
        }
      })
    )

    const unreadCount = rooms.reduce((sum, r) => sum + r.unreadCount, 0)
    const awaitingReplyCount = rooms.filter((r) => r.awaitingReply).length

    res.json({ unreadCount, awaitingReplyCount, rooms })
  } catch (error) {
    logger.error('Failed to get attorney unread summary', { error, userId: req.user?.id })
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Send message
router.post(
  '/send',
  authMiddleware,
  requireClientConsentsMiddleware(),
  requireVerifiedEmailMiddleware(),
  async (req: AuthRequest, res) => {
  try {
    const parsed = MessageCreate.safeParse(req.body)
    if (!parsed.success) {
      return res.status(400).json({ 
        error: 'Invalid input', 
        details: parsed.error.flatten() 
      })
    }

    const { chatRoomId, attorneyId, assessmentId, content, messageType, metadata } = parsed.data

    let roomId = chatRoomId

    // Create chat room if it doesn't exist
    if (!roomId) {
      if (!attorneyId) {
        return res.status(400).json({ error: 'attorneyId is required to start a new conversation' })
      }
      const chatRoom = await prisma.chatRoom.create({
        data: {
          userId: req.user!.id,
          attorneyId,
          assessmentId
        }
      })
      roomId = chatRoom.id
    }

    // Create message
    const message = await prisma.message.create({
      data: {
        chatRoomId: roomId,
        senderId: req.user!.id,
        senderType: 'user',
        content,
        messageType,
        metadata
      }
    })

    // Update chat room last message time
    await prisma.chatRoom.update({
      where: { id: roomId },
      data: { lastMessageAt: new Date() }
    })

    try {
      const roomForPush = await prisma.chatRoom.findUnique({
        where: { id: roomId },
        include: { attorney: { select: { email: true } } },
      })
      const preview =
        content.length > 120 ? `${content.slice(0, 117)}…` : content
      await notifyAttorneyByUserEmail(roomForPush?.attorney?.email, {
        title: 'New message from client',
        body: preview,
        data: {
          type: 'chat_message',
          chatRoomId: String(roomId),
        },
      })

      // In-app notification for the attorney's notifications bell.
      if (roomForPush?.attorneyId) {
        const [leadRow, senderUser] = await Promise.all([
          roomForPush.assessmentId
            ? prisma.leadSubmission.findFirst({
                where: { assessmentId: roomForPush.assessmentId },
                select: { id: true },
              })
            : Promise.resolve(null),
          prisma.user.findUnique({
            where: { id: req.user!.id },
            select: { firstName: true, lastName: true },
          }),
        ])
        const senderName =
          [senderUser?.firstName, senderUser?.lastName].filter(Boolean).join(' ') || 'Your client'
        await notifyAttorneyInApp({
          attorneyId: roomForPush.attorneyId,
          assessmentId: roomForPush.assessmentId || null,
          eventType: ATTORNEY_EVENTS.new_message,
          subject: `New message from ${senderName}`,
          body: preview,
          leadId: leadRow?.id || null,
          link: leadRow?.id ? `/attorney-dashboard/lead/${leadRow.id}/overview` : undefined,
        }).catch(() => {})
      }
    } catch (pushErr: unknown) {
      logger.warn('Attorney push after plaintiff message failed', {
        error: pushErr instanceof Error ? pushErr.message : String(pushErr),
      })
    }

    logger.info('Message sent', { 
      messageId: message.id,
      chatRoomId: roomId,
      userId: req.user!.id
    })

    res.status(201).json({
      messageId: message.id,
      chatRoomId: roomId,
      content: message.content,
      messageType: message.messageType,
      senderType: message.senderType,
      createdAt: message.createdAt
    })
  } catch (error) {
    logger.error('Failed to send message', { error, userId: req.user?.id })
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Get messages for a chat room
router.get('/chat-room/:chatRoomId/messages', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const { chatRoomId } = req.params
    const { limit = 50, offset = 0 } = req.query

    // Verify user has access to this chat room
    const chatRoom = await prisma.chatRoom.findFirst({
      where: {
        id: chatRoomId,
        userId: req.user!.id
      },
      select: {
        id: true,
        attorney: {
          select: {
            id: true,
            name: true,
            attorneyProfile: { select: { photoUrl: true } },
          },
        },
        user: { select: { avatar: true, firstName: true, lastName: true } },
      },
    })

    if (!chatRoom) {
      return res.status(404).json({ error: 'Chat room not found' })
    }

    const messages = await prisma.message.findMany({
      where: { chatRoomId },
      orderBy: { createdAt: 'desc' },
      take: parseInt(limit as string),
      skip: parseInt(offset as string)
    })

    // Reverse to show oldest first
    messages.reverse()

    // CP-572: keep original `content`; attach contentTranslated for the reader.
    const readerLang = getPlaintiffLanguage(req)
    const decorated = await decorateMessagesForReader(messages, readerLang, 'user')
    res.json({
      messages: decorated,
      participants: {
        plaintiff: {
          avatar: chatRoom.user?.avatar || null,
          name:
            `${chatRoom.user?.firstName || ''} ${chatRoom.user?.lastName || ''}`.trim() ||
            'Plaintiff',
        },
        attorney: {
          photoUrl: chatRoom.attorney?.attorneyProfile?.photoUrl || null,
          name: chatRoom.attorney?.name || null,
        },
      },
    })
  } catch (error) {
    logger.error('Failed to get messages', { error, chatRoomId: req.params.chatRoomId })
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Mark messages as read
router.put('/chat-room/:chatRoomId/read', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const { chatRoomId } = req.params

    // Verify user has access to this chat room
    const chatRoom = await prisma.chatRoom.findFirst({
      where: {
        id: chatRoomId,
        userId: req.user!.id
      }
    })

    if (!chatRoom) {
      return res.status(404).json({ error: 'Chat room not found' })
    }

    // Mark all messages from attorneys as read
    await prisma.message.updateMany({
      where: {
        chatRoomId,
        senderType: 'attorney',
        isRead: false
      },
      data: {
        isRead: true,
        readAt: new Date()
      }
    })

    res.json({ success: true })
  } catch (error) {
    logger.error('Failed to mark messages as read', { error, chatRoomId: req.params.chatRoomId })
    res.status(500).json({ error: 'Internal server error' })
  }
})

// AI Chat Bot endpoint
router.post('/chatbot', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const parsed = ChatBotMessage.safeParse(req.body)
    if (!parsed.success) {
      return res.status(400).json({ 
        error: 'Invalid input', 
        details: parsed.error.flatten() 
      })
    }

    const { message, sessionId, context } = parsed.data

    // Simple AI responses based on keywords
    const responses = {
      'statute of limitations': 'The statute of limitations varies by state, case type and who is at fault, and some claims against public entities are due within months. Please ask an attorney to confirm the deadline for your case as soon as you can.',
      'how much is my case worth': 'Case value depends on many factors including medical bills, lost wages, pain and suffering, and liability. Our AI assessment can provide an estimate based on similar cases.',
      'do I need a lawyer': 'If you\'ve been injured due to someone else\'s negligence, consulting with an attorney can help protect your rights and maximize your recovery.',
      'what documents do I need': 'Important documents include medical records, police reports, insurance correspondence, photos of injuries/damage, and wage statements.',
      'how long does it take': 'Most personal injury cases settle within 6-18 months, but complex cases can take longer. Timeline depends on factors like case complexity and court schedules.'
    }

    let response = 'I understand you have questions about your legal case. Our qualified attorneys can provide specific guidance based on your situation. Would you like to schedule a free consultation?'

    // Simple keyword matching
    const messageLower = message.toLowerCase()
    for (const [keyword, reply] of Object.entries(responses)) {
      if (messageLower.includes(keyword)) {
        response = reply
        break
      }
    }

    // Store or update chatbot session
    let session
    if (sessionId) {
      session = await prisma.chatBotSession.findUnique({
        where: { sessionId }
      })
    }

    if (!session) {
      session = await prisma.chatBotSession.create({
        data: {
          userId: req.user!.id,
          sessionId: sessionId || `session_${Date.now()}`,
          context: context || '{}',
          lastInteraction: new Date()
        }
      })
    } else {
      await prisma.chatBotSession.update({
        where: { id: session.id },
        data: {
          lastInteraction: new Date(),
          context: context || session.context
        }
      })
    }

    logger.info('Chatbot interaction', { 
      userId: req.user!.id,
      sessionId: session.sessionId,
      messageLength: message.length
    })

    res.json({
      response,
      sessionId: session.sessionId,
      timestamp: new Date().toISOString()
    })
  } catch (error) {
    logger.error('Failed to process chatbot message', { error, userId: req.user?.id })
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Get chatbot sessions
router.get('/chatbot/sessions', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const sessions = await prisma.chatBotSession.findMany({
      where: { userId: req.user!.id },
      orderBy: { lastInteraction: 'desc' }
    })

    res.json(sessions)
  } catch (error) {
    logger.error('Failed to get chatbot sessions', { error, userId: req.user?.id })
    res.status(500).json({ error: 'Internal server error' })
  }
})

export default router
