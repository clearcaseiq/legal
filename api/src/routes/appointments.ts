import { Router } from 'express'
import { prisma } from '../lib/prisma'
import { logger } from '../lib/logger'
import { z } from 'zod'
import { authMiddleware, AuthRequest } from '../lib/auth'
import { generateAvailableTimeSlots, getDayBounds, getDayBoundsInTimezone, hasAppointmentConflict } from '../lib/availability-slots'
import { isEngagedLeadStatus } from '../lib/lead-status'
import { calendarEventBusy } from '../lib/calendar-event-busy'
import { formatInSchedulingTimezone, resolveSchedulingTimezone } from '../lib/scheduling-timezone'
import { recordRoutingEvent } from '../lib/routing-lifecycle'
import { createExternalCalendarEvent, deleteExternalCalendarEvent } from '../lib/calendar-sync'
import { createZoomMeeting } from '../lib/zoom'
import {
  getAppointmentPreparation,
  joinAppointmentWaitlist,
  notifyAppointmentEvent,
  notifyWaitlistForFreedSlot,
  parseCancellationReason,
  seedAppointmentPrepItems,
  syncLeadStatusAfterConsultCancelled,
  updateAppointmentPreparation,
} from '../lib/appointment-engagement'
import { notifyAttorneyInApp } from '../lib/case-notifications'
import { ATTORNEY_EVENTS } from '../lib/notification-events'

const router = Router()

// A slot a few minutes away cannot realistically be attended; hide it too.
const MIN_BOOKING_NOTICE_MINUTES = 15

const AppointmentCreate = z.object({
  attorneyId: z.string(),
  assessmentId: z.string().optional(),
  type: z.enum(['in_person', 'phone', 'video']),
  scheduledAt: z.string().datetime(),
  duration: z.number().min(15).max(240).default(30),
  notes: z.string().optional(),
  meetingUrl: z.string().optional(),
  location: z.string().optional(),
  phoneNumber: z.string().optional()
})

const AppointmentUpdate = z.object({
  type: z.enum(['in_person', 'phone', 'video']).optional(),
  scheduledAt: z.string().datetime().optional(),
  duration: z.number().min(15).max(240).optional(),
  notes: z.string().optional(),
  meetingUrl: z.string().optional(),
  location: z.string().optional(),
  phoneNumber: z.string().optional(),
  status: z.enum(['SCHEDULED', 'CONFIRMED', 'COMPLETED', 'CANCELLED', 'NO_SHOW']).optional(),
  cancellationReason: z.string().max(500).optional(),
})

const AppointmentWaitlistCreate = z.object({
  attorneyId: z.string(),
  assessmentId: z.string().optional(),
  appointmentId: z.string().optional(),
  preferredDate: z.string().datetime().optional(),
})

const AppointmentPrepUpdate = z.object({
  preparationNotes: z.string().optional(),
  checkInStatus: z.enum(['pending', 'completed']).optional(),
  items: z.array(z.object({
    id: z.string(),
    status: z.enum(['pending', 'uploaded', 'completed', 'skipped']),
  })).optional(),
})

function busyBlocksToAppointments(busyBlocks: Array<{ startTime: Date; endTime: Date }>) {
  return busyBlocks.map((block) => ({
    scheduledAt: block.startTime,
    duration: Math.max(1, Math.round((block.endTime.getTime() - block.startTime.getTime()) / 60000)),
  }))
}

// Create new appointment
router.post('/', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const parsed = AppointmentCreate.safeParse(req.body)
    if (!parsed.success) {
      return res.status(400).json({ 
        error: 'Invalid input', 
        details: parsed.error.flatten() 
      })
    }

    const { attorneyId, assessmentId, type, scheduledAt, duration, notes, meetingUrl, location, phoneNumber } = parsed.data
    const scheduledStart = new Date(scheduledAt)
    if (scheduledStart.getTime() < Date.now()) {
      return res.status(400).json({ error: 'That time has already passed. Please choose a later time.' })
    }
    const { startOfDay, endOfDay } = getDayBounds(scheduledStart)

    // Check if attorney exists and is available
    const attorney = await prisma.attorney.findFirst({
      where: { id: attorneyId, isActive: true }
    })

    if (!attorney) {
      return res.status(404).json({ error: 'Attorney not found or not available' })
    }

    if (assessmentId) {
      const assessment = await prisma.assessment.findFirst({
        where: {
          id: assessmentId,
          userId: req.user!.id
        },
        select: { id: true }
      })

      if (!assessment) {
        return res.status(404).json({ error: 'Assessment not found for this user' })
      }

      const acceptedIntroduction = await prisma.introduction.findFirst({
        where: {
          assessmentId,
          attorneyId,
          status: 'ACCEPTED'
        },
        select: { id: true }
      })

      // A case transferred within the firm keeps its introduction on the first
      // attorney; the lead's assignee is who the consult is actually with.
      const assignedLead = acceptedIntroduction
        ? null
        : await prisma.leadSubmission.findFirst({
            where: { assessmentId, assignedAttorneyId: attorneyId },
            select: { status: true },
          })
      if (!acceptedIntroduction && !isEngagedLeadStatus(assignedLead?.status)) {
        return res.status(409).json({ error: 'Booking is only available after the matched attorney accepts your case.' })
      }
    }

    const [existingAppointments, calendarBusyBlocks, eventBusy] = await Promise.all([
      prisma.appointment.findMany({
        where: {
          attorneyId,
          scheduledAt: {
            gte: startOfDay,
            lte: endOfDay
          },
          status: {
            in: ['SCHEDULED', 'CONFIRMED']
          }
        }
      }),
      prisma.attorneyCalendarBusyBlock.findMany({
        where: {
          attorneyId,
          startTime: { lt: endOfDay },
          endTime: { gt: startOfDay }
        },
        select: {
          startTime: true,
          endTime: true
        }
      }),
      calendarEventBusy(attorneyId, startOfDay, endOfDay),
    ])

    if (hasAppointmentConflict(scheduledStart, duration, [
      ...existingAppointments,
      ...busyBlocksToAppointments(calendarBusyBlocks),
      ...eventBusy,
    ])) {
      return res.status(409).json({ error: 'Time slot is not available' })
    }

    const appointment = await prisma.appointment.create({
      data: {
        userId: req.user!.id,
        attorneyId,
        assessmentId,
        type,
        scheduledAt: scheduledStart,
        duration,
        notes,
        meetingUrl,
        location,
        phoneNumber,
        status: 'SCHEDULED'
      },
      include: {
        attorney: {
          select: {
            id: true,
            name: true,
            email: true,
            phone: true
          }
        }
      }
    })

    logger.info('Appointment created', { 
      appointmentId: appointment.id,
      userId: req.user!.id,
      attorneyId 
    })

    await seedAppointmentPrepItems(appointment.id, assessmentId)
    await notifyAppointmentEvent({
      appointmentId: appointment.id,
      userId: req.user!.id,
      attorneyId,
      assessmentId,
      type: 'scheduled',
      scheduledAt: appointment.scheduledAt,
    }).catch((notificationError) => {
      logger.warn('Appointment scheduled notification failed', { notificationError, appointmentId: appointment.id })
    })

    // In-app notification for the attorney's notifications bell.
    try {
      const consultLead = assessmentId
        ? await prisma.leadSubmission.findFirst({ where: { assessmentId }, select: { id: true } })
        : null
      const whenLabel = appointment.scheduledAt.toLocaleString('en-US', {
        month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
      })
      await notifyAttorneyInApp({
        attorneyId,
        assessmentId: assessmentId || null,
        eventType: ATTORNEY_EVENTS.consult_scheduled,
        subject: 'Consult scheduled',
        body: `A ${type.replace(/_/g, ' ')} consultation was booked for ${whenLabel}.`,
        leadId: consultLead?.id || null,
        link: consultLead?.id ? `/attorney-dashboard/cases/${consultLead.id}/overview` : undefined,
      })
    } catch (notifyErr) {
      logger.warn('Attorney in-app consult notification failed', { appointmentId: appointment.id, error: (notifyErr as Error).message })
    }

    // For video consults, prefer a real Zoom meeting on the attorney's connected
    // account (Option B). Falls back to a Meet/Teams link below when Zoom isn't
    // connected. `resolvedMeetingUrl` tracks whether we already have a link so
    // the calendar step doesn't mint a duplicate room.
    let resolvedMeetingUrl = meetingUrl
    if (type === 'video' && !resolvedMeetingUrl) {
      try {
        const zoomMeeting = await createZoomMeeting({
          attorneyId,
          topic: 'ClearCaseIQ Consultation',
          start: appointment.scheduledAt,
          durationMinutes: appointment.duration,
          agenda: assessmentId
            ? `Consultation booked in ClearCaseIQ for assessment ${assessmentId}.`
            : 'Consultation booked in ClearCaseIQ.',
        })
        if (zoomMeeting) {
          resolvedMeetingUrl = zoomMeeting.joinUrl
          await prisma.appointment.update({
            where: { id: appointment.id },
            data: {
              meetingUrl: zoomMeeting.joinUrl,
              hostMeetingUrl: zoomMeeting.startUrl,
              externalCalendarProvider: 'zoom',
              externalCalendarSyncedAt: new Date(),
            },
          })
        }
      } catch (zoomError) {
        logger.warn('Zoom meeting creation failed', {
          zoomError,
          appointmentId: appointment.id,
          attorneyId,
        })
      }
    }

    try {
      const externalEvent = await createExternalCalendarEvent({
        attorneyId,
        title: `ClearCaseIQ Consultation (${type.replace('_', ' ')})`,
        start: appointment.scheduledAt,
        end: new Date(appointment.scheduledAt.getTime() + appointment.duration * 60000),
        description: assessmentId
          ? `Consultation booked in ClearCaseIQ for assessment ${assessmentId}.`
          : 'Consultation booked in ClearCaseIQ.',
        createVideoLink: type === 'video' && !resolvedMeetingUrl,
      })

      if (externalEvent) {
        await prisma.appointment.update({
          where: { id: appointment.id },
          data: {
            externalCalendarProvider: externalEvent.provider,
            externalCalendarEventId: externalEvent.externalEventId,
            externalCalendarSyncedAt: new Date(),
            ...(externalEvent.meetingUrl && !resolvedMeetingUrl
              ? { meetingUrl: externalEvent.meetingUrl }
              : {}),
          },
        })
      }
    } catch (calendarError) {
      logger.warn('External calendar event creation failed', {
        calendarError,
        appointmentId: appointment.id,
        attorneyId,
      })
    }

    if (assessmentId) {
      await Promise.all([
        // Never regress a retained/engaged matter back to consultation_scheduled
        // when a consult is (re)booked after the retainer is signed.
        prisma.leadSubmission.updateMany({
          where: {
            assessmentId,
            status: { not: 'retained' },
            lifecycleState: { notIn: ['engaged', 'closed'] },
          },
          data: {
            lifecycleState: 'consultation_scheduled',
            lastContactAt: new Date()
          }
        }),
        recordRoutingEvent(assessmentId, null, attorneyId, 'consultation_scheduled', {
          appointmentId: appointment.id,
          scheduledAt: appointment.scheduledAt.toISOString(),
          type
        })
      ])
    }

    res.status(201).json({
      appointment_id: appointment.id,
      attorney: appointment.attorney,
      type: appointment.type,
      scheduled_at: appointment.scheduledAt,
      duration: appointment.duration,
      status: appointment.status,
      meeting_url: appointment.meetingUrl,
      location: appointment.location,
      phone_number: appointment.phoneNumber
    })
  } catch (error) {
    logger.error('Failed to create appointment', { error, userId: req.user?.id })
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Get user's appointments
router.get('/', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const appointments = await prisma.appointment.findMany({
      where: { userId: req.user!.id },
      include: {
        attorney: {
          select: {
            id: true,
            name: true,
            email: true,
            phone: true,
            specialties: true,
            averageRating: true,
            totalReviews: true
          }
        },
        assessment: {
          select: {
            id: true,
            claimType: true,
            venueState: true
          }
        }
      },
      orderBy: { scheduledAt: 'asc' }
    })

    // Parse specialties for each attorney
    const parsedAppointments = appointments.map(apt => ({
      ...apt,
      attorney: {
        ...apt.attorney,
        specialties: JSON.parse(apt.attorney.specialties)
      }
    }))

    res.json(parsedAppointments)
  } catch (error) {
    logger.error('Failed to get appointments', { error, userId: req.user?.id })
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Get specific appointment
router.get('/:id', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const { id } = req.params

    const appointment = await prisma.appointment.findFirst({
      where: { 
        id,
        userId: req.user!.id 
      },
      include: {
        attorney: {
          select: {
            id: true,
            name: true,
            email: true,
            phone: true,
            specialties: true,
            averageRating: true,
            totalReviews: true
          }
        },
        assessment: {
          select: {
            id: true,
            claimType: true,
            venueState: true,
            facts: true
          }
        }
      }
    })

    if (!appointment) {
      return res.status(404).json({ error: 'Appointment not found' })
    }

    // Parse JSON fields
    const parsedAppointment = {
      ...appointment,
      attorney: {
        ...appointment.attorney,
        specialties: JSON.parse(appointment.attorney.specialties)
      },
      assessment: appointment.assessment ? {
        ...appointment.assessment,
        facts: JSON.parse(appointment.assessment.facts)
      } : null
    }

    res.json(parsedAppointment)
  } catch (error) {
    logger.error('Failed to get appointment', { error, appointmentId: req.params.id })
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Update appointment
router.put('/:id', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const { id } = req.params
    const parsed = AppointmentUpdate.safeParse(req.body)
    
    if (!parsed.success) {
      return res.status(400).json({ 
        error: 'Invalid input', 
        details: parsed.error.flatten() 
      })
    }

    // Check if appointment belongs to user
    const existing = await prisma.appointment.findFirst({
      where: { 
        id,
        userId: req.user!.id 
      }
    })

    if (!existing) {
      return res.status(404).json({ error: 'Appointment not found' })
    }

    const updateData: any = { ...parsed.data }
    if (updateData.scheduledAt) {
      updateData.scheduledAt = new Date(updateData.scheduledAt)
    }

    if (updateData.scheduledAt || updateData.duration) {
      const nextStart = updateData.scheduledAt || existing.scheduledAt
      const nextDuration = updateData.duration || existing.duration
      const { startOfDay, endOfDay } = getDayBounds(nextStart)
      const [sameDayAppointments, calendarBusyBlocks, eventBusy] = await Promise.all([
        prisma.appointment.findMany({
          where: {
            attorneyId: existing.attorneyId,
            id: { not: existing.id },
            scheduledAt: { gte: startOfDay, lte: endOfDay },
            status: { in: ['SCHEDULED', 'CONFIRMED'] },
          }
        }),
        prisma.attorneyCalendarBusyBlock.findMany({
          where: {
            attorneyId: existing.attorneyId,
            startTime: { lt: endOfDay },
            endTime: { gt: startOfDay }
          },
          select: {
            startTime: true,
            endTime: true
          }
        }),
        calendarEventBusy(existing.attorneyId, startOfDay, endOfDay),
      ])

      if (hasAppointmentConflict(nextStart, nextDuration, [
        ...sameDayAppointments,
        ...busyBlocksToAppointments(calendarBusyBlocks),
        ...eventBusy,
      ])) {
        return res.status(409).json({ error: 'Rescheduled time is not available' })
      }
    }

    let cancelReason: string | null = null
    if (parsed.data.status === 'CANCELLED') {
      const parsedReason = parseCancellationReason(parsed.data.cancellationReason)
      if (!parsedReason.ok) {
        return res.status(400).json({ error: parsedReason.error })
      }
      cancelReason = parsedReason.reason

      await deleteExternalCalendarEvent({
        attorneyId: existing.attorneyId,
        provider: existing.externalCalendarProvider,
        eventId: existing.externalCalendarEventId,
      }).catch((calendarError) => {
        logger.warn('External calendar event deletion failed during update', {
          calendarError,
          appointmentId: existing.id,
        })
      })

      updateData.cancellationReason = cancelReason
      updateData.externalCalendarEventId = null
      updateData.externalCalendarSyncedAt = new Date()
    } else {
      delete updateData.cancellationReason
    }

    const appointment = await prisma.appointment.update({
      where: { id },
      data: updateData,
      include: {
        attorney: {
          select: {
            id: true,
            name: true,
            email: true,
            phone: true
          }
        }
      }
    })

    logger.info('Appointment updated', { 
      appointmentId: id,
      userId: req.user!.id,
      updates: Object.keys(parsed.data)
    })

    if (parsed.data.status === 'CANCELLED') {
      const whenLabel = existing.scheduledAt.toLocaleString('en-US', {
        month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
      })
      await Promise.allSettled([
        notifyAppointmentEvent({
          appointmentId: existing.id,
          userId: req.user!.id,
          attorneyId: existing.attorneyId,
          assessmentId: existing.assessmentId,
          type: 'cancelled',
          cancellationReason: cancelReason,
        }),
        notifyWaitlistForFreedSlot({
          attorneyId: existing.attorneyId,
          slotStart: existing.scheduledAt,
          appointmentId: existing.id,
        }),
        syncLeadStatusAfterConsultCancelled({
          assessmentId: existing.assessmentId,
          cancelledAppointmentId: existing.id,
          attorneyId: existing.attorneyId,
          reason: cancelReason,
        }),
        (async () => {
          const lead = existing.assessmentId
            ? await prisma.leadSubmission.findFirst({ where: { assessmentId: existing.assessmentId }, select: { id: true } })
            : null
          await notifyAttorneyInApp({
            attorneyId: existing.attorneyId,
            assessmentId: existing.assessmentId || null,
            eventType: ATTORNEY_EVENTS.consult_cancelled,
            subject: 'Consult cancelled',
            body: `The plaintiff cancelled the consultation scheduled for ${whenLabel}.${cancelReason ? ` Reason: ${cancelReason}` : ''}`,
            leadId: lead?.id || null,
            link: lead?.id ? `/attorney-dashboard/cases/${lead.id}/overview` : undefined,
            payload: { appointmentId: existing.id, cancellationReason: cancelReason },
          })
        })(),
      ])
    } else if (parsed.data.scheduledAt) {
      const nextStart: Date = updateData.scheduledAt
      await Promise.allSettled([
        notifyAppointmentEvent({
          appointmentId: existing.id,
          userId: req.user!.id,
          attorneyId: existing.attorneyId,
          assessmentId: existing.assessmentId,
          type: 'rescheduled',
          scheduledAt: nextStart,
        }),
        notifyWaitlistForFreedSlot({
          attorneyId: existing.attorneyId,
          slotStart: existing.scheduledAt,
          appointmentId: existing.id,
        }),
        (async () => {
          const [attorney, lead] = await Promise.all([
            prisma.attorney.findUnique({ where: { id: existing.attorneyId }, select: { schedulingTimezone: true } }),
            existing.assessmentId
              ? prisma.leadSubmission.findFirst({ where: { assessmentId: existing.assessmentId }, select: { id: true } })
              : null,
          ])
          const tz = attorney?.schedulingTimezone
          await notifyAttorneyInApp({
            attorneyId: existing.attorneyId,
            assessmentId: existing.assessmentId || null,
            eventType: ATTORNEY_EVENTS.consult_scheduled,
            subject: 'Consult rescheduled',
            body: `The plaintiff moved the consultation from ${formatInSchedulingTimezone(existing.scheduledAt, tz)} to ${formatInSchedulingTimezone(nextStart, tz)}.`,
            leadId: lead?.id || null,
            link: lead?.id ? `/attorney-dashboard/cases/${lead.id}/overview` : undefined,
            payload: { appointmentId: existing.id, previousScheduledAt: existing.scheduledAt.toISOString(), scheduledAt: nextStart.toISOString() },
          })
        })(),
        // The attorney's synced calendar still holds the old time otherwise.
        (async () => {
          await deleteExternalCalendarEvent({
            attorneyId: existing.attorneyId,
            provider: existing.externalCalendarProvider,
            eventId: existing.externalCalendarEventId,
          }).catch(() => {})
          const externalEvent = await createExternalCalendarEvent({
            attorneyId: existing.attorneyId,
            title: `ClearCaseIQ Consultation (${appointment.type.replace('_', ' ')})`,
            start: nextStart,
            end: new Date(nextStart.getTime() + appointment.duration * 60000),
            description: 'Consultation rescheduled by the plaintiff in ClearCaseIQ.',
            createVideoLink: appointment.type === 'video' && !appointment.meetingUrl,
          })
          await prisma.appointment.update({
            where: { id: existing.id },
            data: {
              externalCalendarProvider: externalEvent?.provider ?? null,
              externalCalendarEventId: externalEvent?.externalEventId ?? null,
              externalCalendarSyncedAt: new Date(),
              ...(externalEvent?.meetingUrl && !appointment.meetingUrl ? { meetingUrl: externalEvent.meetingUrl } : {}),
            },
          })
        })().catch((calendarError) => {
          logger.warn('Calendar recreate on reschedule failed', { calendarError, appointmentId: existing.id })
        }),
      ])
    }

    res.json({
      appointment_id: appointment.id,
      attorney: appointment.attorney,
      type: appointment.type,
      scheduled_at: appointment.scheduledAt,
      duration: appointment.duration,
      status: appointment.status,
      meeting_url: appointment.meetingUrl,
      location: appointment.location,
      phone_number: appointment.phoneNumber
    })
  } catch (error) {
    logger.error('Failed to update appointment', { error, appointmentId: req.params.id })
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Cancel appointment
router.delete('/:id', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const { id } = req.params
    // Read the reason from the body OR the query string. A DELETE request body is
    // legal but is dropped by some proxies/CDNs, which made a cancel with a typed
    // reason fail server-side with "reason required" (CP: unable to cancel — the
    // validation message keeps showing). The client now also sends ?reason= so the
    // reason survives regardless of how the intermediary treats DELETE bodies.
    const parsedReason = parseCancellationReason(
      req.body?.reason ?? req.body?.cancellationReason ?? req.query?.reason ?? req.query?.cancellationReason,
    )
    if (!parsedReason.ok) {
      return res.status(400).json({ error: parsedReason.error })
    }
    const cancelReason = parsedReason.reason

    // Check if appointment belongs to user
    const appointment = await prisma.appointment.findFirst({
      where: { 
        id,
        userId: req.user!.id 
      }
    })

    if (!appointment) {
      return res.status(404).json({ error: 'Appointment not found' })
    }

    await deleteExternalCalendarEvent({
      attorneyId: appointment.attorneyId,
      provider: appointment.externalCalendarProvider,
      eventId: appointment.externalCalendarEventId,
    }).catch((calendarError) => {
      logger.warn('External calendar event deletion failed during cancel', {
        calendarError,
        appointmentId: appointment.id,
      })
    })

    await prisma.appointment.update({
      where: { id },
      data: {
        status: 'CANCELLED',
        cancellationReason: cancelReason,
        externalCalendarEventId: null,
        externalCalendarSyncedAt: new Date(),
      }
    })

    logger.info('Appointment cancelled', { 
      appointmentId: id,
      userId: req.user!.id
    })

    const whenLabel = appointment.scheduledAt.toLocaleString('en-US', {
      month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
    })
    await Promise.allSettled([
      notifyAppointmentEvent({
        appointmentId: appointment.id,
        userId: req.user!.id,
        attorneyId: appointment.attorneyId,
        assessmentId: appointment.assessmentId,
        type: 'cancelled',
        cancellationReason: cancelReason,
      }),
      notifyWaitlistForFreedSlot({
        attorneyId: appointment.attorneyId,
        slotStart: appointment.scheduledAt,
        appointmentId: appointment.id,
      }),
      syncLeadStatusAfterConsultCancelled({
        assessmentId: appointment.assessmentId,
        cancelledAppointmentId: appointment.id,
        attorneyId: appointment.attorneyId,
        reason: cancelReason,
      }),
      (async () => {
        const lead = appointment.assessmentId
          ? await prisma.leadSubmission.findFirst({ where: { assessmentId: appointment.assessmentId }, select: { id: true } })
          : null
        await notifyAttorneyInApp({
          attorneyId: appointment.attorneyId,
          assessmentId: appointment.assessmentId || null,
          eventType: ATTORNEY_EVENTS.consult_cancelled,
          subject: 'Consult cancelled',
          body: `The plaintiff cancelled the consultation scheduled for ${whenLabel}. Reason: ${cancelReason}`,
          leadId: lead?.id || null,
          link: lead?.id ? `/attorney-dashboard/cases/${lead.id}/overview` : undefined,
          payload: { appointmentId: appointment.id, cancellationReason: cancelReason },
        })
      })(),
    ])

    res.status(204).send()
  } catch (error) {
    logger.error('Failed to cancel appointment', { error, appointmentId: req.params.id })
    res.status(500).json({ error: 'Internal server error' })
  }
})

router.post('/waitlist', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const parsed = AppointmentWaitlistCreate.safeParse(req.body)
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Invalid input',
        details: parsed.error.flatten(),
      })
    }

    const entry = await joinAppointmentWaitlist({
      attorneyId: parsed.data.attorneyId,
      userId: req.user!.id,
      assessmentId: parsed.data.assessmentId,
      appointmentId: parsed.data.appointmentId,
      preferredDate: parsed.data.preferredDate ? new Date(parsed.data.preferredDate) : null,
    })

    res.status(201).json({
      waitlistId: entry.id,
      status: entry.status,
    })
  } catch (error) {
    logger.error('Failed to join appointment waitlist', { error, userId: req.user?.id })
    res.status(500).json({ error: 'Internal server error' })
  }
})

router.get('/:id/prep', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const data = await getAppointmentPreparation(req.params.id, req.user!.id)
    if (!data) {
      return res.status(404).json({ error: 'Appointment not found' })
    }
    res.json(data)
  } catch (error) {
    logger.error('Failed to get appointment prep', { error, appointmentId: req.params.id })
    res.status(500).json({ error: 'Internal server error' })
  }
})

router.put('/:id/prep', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const parsed = AppointmentPrepUpdate.safeParse(req.body)
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Invalid input',
        details: parsed.error.flatten(),
      })
    }
    const data = await updateAppointmentPreparation({
      appointmentId: req.params.id,
      userId: req.user!.id,
      preparationNotes: parsed.data.preparationNotes,
      checkInStatus: parsed.data.checkInStatus,
      items: parsed.data.items,
    })
    if (!data) {
      return res.status(404).json({ error: 'Appointment not found' })
    }
    res.json(data)
  } catch (error) {
    logger.error('Failed to update appointment prep', { error, appointmentId: req.params.id })
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Get available time slots for an attorney
router.get('/attorney/:attorneyId/availability', async (req, res) => {
  try {
    const { attorneyId } = req.params
    const { date, duration = 30 } = req.query

    if (!date) {
      return res.status(400).json({ error: 'Date parameter is required' })
    }

    const dateStr = String(date).slice(0, 10)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      return res.status(400).json({ error: 'Date must be YYYY-MM-DD' })
    }

    const attorney = await prisma.attorney.findUnique({
      where: { id: attorneyId },
      select: { schedulingTimezone: true },
    })
    if (!attorney) {
      return res.status(404).json({ error: 'Attorney not found' })
    }
    const timezone = resolveSchedulingTimezone(attorney.schedulingTimezone)

    const targetDate = new Date(`${dateStr}T00:00:00Z`)
    const dayOfWeek = targetDate.getUTCDay()

    // Get attorney's general availability for this day. An attorney can have
    // MULTIPLE windows per weekday (e.g. 09:00–12:00 and 13:00–17:00).
    const availabilityRows = await prisma.attorneyAvailability.findMany({
      where: { attorneyId, dayOfWeek },
    })

    // Resolve the bookable window(s). When the attorney has explicitly configured
    // this weekday we honor it (including an explicit "unavailable"). When there
    // is NO configuration at all, fall back to standard weekday business hours so
    // that plaintiffs can still book — otherwise attorneys who never set up a
    // weekly schedule would show zero slots on every day and consultations could
    // never be scheduled.
    const DEFAULT_START_TIME = '09:00'
    const DEFAULT_END_TIME = '17:00'
    let windows: { startTime: string; endTime: string }[]
    if (availabilityRows.length > 0) {
      windows = availabilityRows
        .filter((r) => r.isAvailable && r.startTime < r.endTime)
        .map((r) => ({ startTime: r.startTime, endTime: r.endTime }))
        .sort((a, b) => a.startTime.localeCompare(b.startTime))
      if (windows.length === 0) {
        return res.json({ slots: [], timezone })
      }
    } else {
      // No explicit schedule: weekdays default to business hours, weekends closed.
      if (dayOfWeek === 0 || dayOfWeek === 6) {
        return res.json({ slots: [], timezone })
      }
      windows = [{ startTime: DEFAULT_START_TIME, endTime: DEFAULT_END_TIME }]
    }

    // Busy lookup uses attorney-local day bounds (09:00 Pacific ≠ 09:00 UTC).
    const { startOfDay, endOfDay } = getDayBoundsInTimezone(dateStr, timezone)

    const [existingAppointments, calendarBusyBlocks, eventBusy] = await Promise.all([
      prisma.appointment.findMany({
        where: {
          attorneyId,
          scheduledAt: {
            gte: startOfDay,
            lte: endOfDay
          },
          status: {
            in: ['SCHEDULED', 'CONFIRMED']
          }
        }
      }),
      prisma.attorneyCalendarBusyBlock.findMany({
        where: {
          attorneyId,
          startTime: { lt: endOfDay },
          endTime: { gt: startOfDay }
        },
        select: {
          startTime: true,
          endTime: true
        }
      }),
      calendarEventBusy(attorneyId, startOfDay, endOfDay),
    ])

    // Generate available slots across every window. Windows are pre-sorted and
    // non-overlapping (enforced on save), so concatenation stays chronological.
    const busy = [...existingAppointments, ...busyBlocksToAppointments(calendarBusyBlocks), ...eventBusy]
    const notBefore = new Date(Date.now() + MIN_BOOKING_NOTICE_MINUTES * 60000)
    const slots = windows.flatMap((w) =>
      generateAvailableTimeSlots({
        dateStr,
        timezone,
        startTime: w.startTime,
        endTime: w.endTime,
        duration: parseInt(duration as string),
        existingAppointments: busy,
        notBefore,
      }),
    )

    res.json({ slots, timezone })
  } catch (error) {
    logger.error('Failed to get attorney availability', { error, attorneyId: req.params.attorneyId })
    res.status(500).json({ error: 'Internal server error' })
  }
})

export default router
