/**
 * Step 8: Attorney Notification System
 * Sends case alerts via Email, SMS, and in-platform notification.
 */

import { prisma } from './prisma'
import { logger } from './logger'
import { webUrl } from './app-url'
import { notifyAttorneyByUserEmail } from './attorney-push'
import { createNotificationEvent } from './platform-notifications'
import { emitCaseUpdated, emitLeadNew } from './realtime'
import { ATTORNEY_EVENTS, PLAINTIFF_EVENTS } from './notification-events'
import { buildOfferSms } from './offer-sms'
import { offerReferenceCode } from './offer-reference'
import { getCurrentAttorneyResponseDeadlineMinutes } from './matching-rules-config'
import { formatCaseTypeWithSubtype, formatClaimType } from './claim-types'

export interface CaseSummaryForNotification {
  claimType: string
  jurisdiction: string
  estimatedValueLow: number
  estimatedValueHigh: number
  evidenceSummary: string
  liabilityConfidence: string
  introductionId: string
  assessmentId: string
}

/**
 * The full case type, including the intake subtype when there is one.
 *
 * This used to be a local title-caser, so an email said "Auto" where every
 * screen said "Motor vehicle (Rear-end collision)". `formatCaseTypeWithSubtype`
 * is the canonical formatter the rest of the product already reads.
 */
function caseTypeLabelFor(assessment: {
  claimType?: string | null
  facts?: string | null
}): string {
  return formatCaseTypeWithSubtype(assessment.claimType, caseSubtypeOf(assessment.facts))
}

/** `facts.caseSubtype`, tolerating an unparseable blob. */
function caseSubtypeOf(facts: string | null | undefined): string | null {
  if (!facts) return null
  try {
    const parsed = JSON.parse(facts)
    const subtype = parsed?.caseSubtype ?? parsed?.incident?.caseSubtype
    return typeof subtype === 'string' ? subtype : null
  } catch {
    return null
  }
}

/**
 * Format currency for display
 */
function formatCurrency(n: number): string {
  if (n >= 1000) return `$${(n / 1000).toFixed(0)}k`
  return `$${n.toLocaleString()}`
}

/**
 * The login account behind an email, for notifications that need a `User`.
 *
 * Matched case-insensitively because nothing normalizes the column: signup
 * stores an address exactly as it was typed, and an attorney record is entered
 * separately by staff. When those two differed only in capitalization, this
 * returned null and every in-app notification for that attorney was silently
 * dropped — email and SMS kept arriving, because they address `attorney.email`
 * directly and never come through here (CP-813).
 */
async function findUserByEmail(email?: string | null) {
  if (!email) return null
  return prisma.user.findFirst({
    where: { email: { equals: email, mode: 'insensitive' } },
    select: { id: true, email: true }
  })
}

/**
 * Standardized attorney IN-APP notification for the notifications bell.
 *
 * Writes a `Notification` row (channel `in_app`) keyed to the attorney's User, with a
 * deep `link` + `leadId` carried in the payload so the bell can render and navigate.
 * `eventType` MUST be an `attorney.*` type — the bell lists Notification rows whose
 * `type` starts with `attorney.` (so we intentionally omit `templateKey`, which would
 * otherwise become the stored `type`).
 */
export async function notifyAttorneyInApp(input: {
  attorneyId: string
  userId?: string | null
  recipientEmail?: string | null
  assessmentId?: string | null
  eventType: string
  subject: string
  body: string
  leadId?: string | null
  link?: string | null
  payload?: Record<string, unknown>
}): Promise<boolean> {
  try {
    let userId = input.userId || null
    let email = input.recipientEmail || null
    if (!userId || !email) {
      const attorney = await prisma.attorney.findUnique({
        where: { id: input.attorneyId },
        select: { email: true },
      })
      const user = await findUserByEmail(attorney?.email)
      if (!user) {
        logger.warn('No login account for attorney; in-app notification skipped', {
          attorneyId: input.attorneyId,
          eventType: input.eventType,
          attorneyEmail: attorney?.email,
        })
        return false
      }
      userId = user.id
      email = user.email
    }
    await createNotificationEvent({
      userId,
      attorneyId: input.attorneyId,
      assessmentId: input.assessmentId || undefined,
      role: 'attorney',
      channel: 'in_app',
      eventType: input.eventType,
      subject: input.subject,
      body: input.body,
      recipient: email || undefined,
      payload: {
        ...(input.payload || {}),
        eventType: input.eventType,
        ...(input.leadId ? { leadId: input.leadId } : {}),
        ...(input.link ? { link: input.link } : {}),
      },
    })
    if (input.eventType === ATTORNEY_EVENTS.case_routed && input.assessmentId) {
      const introductionId = input.payload?.introductionId
      void emitLeadNew(input.attorneyId, {
        assessmentId: input.assessmentId,
        leadId: input.leadId ?? null,
        introductionId: typeof introductionId === 'string' ? introductionId : null,
      })
    }
    return true
  } catch (err) {
    logger.warn('notifyAttorneyInApp failed', {
      attorneyId: input.attorneyId,
      eventType: input.eventType,
      error: (err as Error).message,
    })
    return false
  }
}

/**
 * The bell entry (and new-lead popup) for a case offer.
 *
 * The tier routers and plaintiff-requested introductions create the
 * Introduction and text the attorney but never went through
 * `sendCaseOfferToAttorney`, so no `attorney.case_routed` row existed and the
 * new match only surfaced when New Matches was reloaded.
 */
export async function notifyAttorneyNewMatchInApp(attorneyId: string, introductionId: string): Promise<boolean> {
  try {
    const intro = await prisma.introduction.findUnique({
      where: { id: introductionId },
      select: {
        assessmentId: true,
        assessment: { select: { claimType: true, venueState: true, venueCounty: true, facts: true } },
      },
    })
    if (!intro) return false
    const lead = await prisma.leadSubmission.findFirst({
      where: { assessmentId: intro.assessmentId },
      select: { id: true },
    })
    const caseType = intro.assessment ? caseTypeLabelFor(intro.assessment) : 'New case'
    const place = [intro.assessment?.venueCounty, intro.assessment?.venueState].filter(Boolean).join(', ')
    return notifyAttorneyInApp({
      attorneyId,
      assessmentId: intro.assessmentId,
      eventType: ATTORNEY_EVENTS.case_routed,
      subject: 'New case match',
      body: place ? `${caseType} in ${place} is waiting in New Matches.` : `${caseType} is waiting in New Matches.`,
      leadId: lead?.id ?? null,
      link: lead?.id ? `/attorney-dashboard/leadgen/matches/${lead.id}/overview` : '/attorney-dashboard/leadgen/matches',
      payload: { introductionId },
    })
  } catch (err) {
    logger.warn('notifyAttorneyNewMatchInApp failed', { attorneyId, introductionId, error: (err as Error).message })
    return false
  }
}

/** Every plaintiff in-app notification type carries this prefix. See below. */
const PLAINTIFF_EVENT_PREFIX = 'plaintiff.'

/**
 * Standardized plaintiff IN-APP notification for the notifications bell.
 *
 * The mirror of notifyAttorneyInApp, and it exists because the plaintiff side
 * had no equivalent: routes wrote in-app rows for plaintiffs that no endpoint
 * could ever return, so the bell — which derived its contents from routing
 * status and document requests — never showed them (CP-412/CP-430).
 *
 * `eventType` MUST be a `plaintiff.*` type, since the feed lists Notification
 * rows whose `type` starts with `plaintiff.`. The prefix is applied here rather
 * than trusted from the caller, because a row with the wrong type is not a
 * visible error — it is simply a notification nobody ever sees. `templateKey`
 * is deliberately omitted for the same reason it is on the attorney side: it
 * would become the stored `type`.
 */
export async function notifyPlaintiffInApp(input: {
  userId: string
  recipientEmail?: string | null
  attorneyId?: string | null
  assessmentId?: string | null
  eventType: string
  subject: string
  body: string
  link?: string | null
  payload?: Record<string, unknown>
}): Promise<boolean> {
  try {
    let email = input.recipientEmail || null
    if (!email) {
      const user = await prisma.user.findUnique({
        where: { id: input.userId },
        select: { email: true },
      })
      email = user?.email || null
    }
    // The in-app writer drops events with no recipient, so bail loudly here
    // instead of reporting success for a row that was never created.
    if (!email) {
      logger.warn('notifyPlaintiffInApp skipped: no recipient email', {
        userId: input.userId,
        eventType: input.eventType,
      })
      return false
    }

    const eventType = input.eventType.startsWith(PLAINTIFF_EVENT_PREFIX)
      ? input.eventType
      : `${PLAINTIFF_EVENT_PREFIX}${input.eventType}`

    await createNotificationEvent({
      userId: input.userId,
      attorneyId: input.attorneyId || undefined,
      assessmentId: input.assessmentId || undefined,
      role: 'plaintiff',
      channel: 'in_app',
      eventType,
      subject: input.subject,
      body: input.body,
      recipient: email,
      payload: {
        ...(input.payload || {}),
        eventType,
        ...(input.assessmentId ? { assessmentId: input.assessmentId } : {}),
        ...(input.link ? { link: input.link } : {}),
      },
    })
    emitCaseUpdated(input.userId, { assessmentId: input.assessmentId || null, kind: eventType })
    return true
  } catch (err) {
    logger.warn('notifyPlaintiffInApp failed', {
      userId: input.userId,
      eventType: input.eventType,
      error: (err as Error).message,
    })
    return false
  }
}

/**
 * Text and email the attorney that an open offer's response window is nearly up.
 * The bell entry is sent separately by the expiry sweep.
 */
export async function sendOfferExpiringToAttorney(input: {
  attorneyId: string
  introductionId: string
  assessmentId: string
  leadId: string
  minutesLeft: number
}): Promise<{ sms: boolean; email: boolean }> {
  const attorney = await prisma.attorney.findUnique({
    where: { id: input.attorneyId },
    select: { email: true, phone: true },
  })
  if (!attorney) return { sms: false, email: false }

  const reviewUrl = webUrl(`/attorney-dashboard/leadgen/matches/${input.leadId}/overview`)
  const code = offerReferenceCode(input.introductionId)
  const left =
    input.minutesLeft >= 60
      ? `${Math.round(input.minutesLeft / 60)} hour${Math.round(input.minutesLeft / 60) === 1 ? '' : 's'}`
      : `${Math.max(1, Math.round(input.minutesLeft))} minutes`
  const payload = { introductionId: input.introductionId, leadId: input.leadId }
  let sms = false
  let email = false

  if (attorney.phone) {
    try {
      await createNotificationEvent({
        attorneyId: input.attorneyId,
        assessmentId: input.assessmentId,
        role: 'attorney',
        channel: 'sms',
        eventType: ATTORNEY_EVENTS.case_expiring,
        subject: 'Match expiring soon',
        body: [
          `ClearCaseIQ: About ${left} left to respond to a matched case.`,
          `Review: ${reviewUrl}`,
          `Reply ACCEPT ${code} or DECLINE ${code}.`,
          'Reply STOP to end texts.',
        ].join('\n'),
        recipient: attorney.phone,
        payload,
      })
      sms = true
    } catch (err) {
      logger.warn('Expiring-soon SMS failed', { attorneyId: input.attorneyId, error: (err as Error).message })
    }
  }

  if (attorney.email) {
    try {
      await createNotificationEvent({
        attorneyId: input.attorneyId,
        assessmentId: input.assessmentId,
        role: 'attorney',
        channel: 'email',
        eventType: ATTORNEY_EVENTS.case_expiring,
        subject: `Match expiring in about ${left}`,
        body: [
          `Your response window on a matched case closes in about ${left}.`,
          'If you do not accept or decline, the case is released to another attorney.',
          '',
          `Review the case: ${reviewUrl}`,
        ].join('\n'),
        recipient: attorney.email,
        payload,
      })
      email = true
    } catch (err) {
      logger.warn('Expiring-soon email failed', { attorneyId: input.attorneyId, error: (err as Error).message })
    }
  }

  return { sms, email }
}

/**
 * Send case offer to attorney via all channels: Email, SMS, in-platform
 */
export async function sendCaseOfferToAttorney(
  attorneyId: string,
  introductionId: string,
  summary: CaseSummaryForNotification,
  timeoutMinutes?: number,
  /** Set when the caller still has to create the LeadSubmission; it must emit `lead:new` itself afterwards. */
  options: { deferRealtime?: boolean } = {},
): Promise<{ sms: boolean; email: boolean; inPlatform: boolean }> {
  // Quote the window the expiry sweep will apply, not a number of its own.
  const responseWindowMinutes = timeoutMinutes ?? (await getCurrentAttorneyResponseDeadlineMinutes())
  const attorney = await prisma.attorney.findUnique({
    where: { id: attorneyId },
    select: { email: true, phone: true, name: true }
  })
  if (!attorney) {
    logger.warn('Attorney not found for notification', { attorneyId })
    return { sms: false, email: false, inPlatform: false }
  }

  const caseSummary = [
    `Claim: ${formatClaimType(summary.claimType)}`,
    `Location: ${summary.jurisdiction}`,
    `Est. Value: ${formatCurrency(summary.estimatedValueLow)}–${formatCurrency(summary.estimatedValueHigh)}`,
    `Evidence: ${summary.evidenceSummary}`,
    `Liability: ${summary.liabilityConfidence}`
  ].join('\n')

  // Deep-link to the lead detail page that actually exists in the web app
  const lead = await prisma.leadSubmission.findFirst({
    where: { assessmentId: summary.assessmentId },
    select: { id: true },
  })
  const reviewUrl = lead?.id
    ? webUrl(`/attorney-dashboard/leadgen/matches/${lead.id}/overview`)
    : webUrl('/attorney-dashboard')

  const fullMessage = [
    'New Case Match',
    '',
    caseSummary,
    '',
    `Review Case: ${reviewUrl}`
  ].join('\n')

  let smsSent = false
  let emailSent = false
  let inPlatformSent = false

  // 1. SMS
  if (attorney.phone) {
    await createNotificationEvent({
      attorneyId,
      assessmentId: summary.assessmentId,
      role: 'attorney',
      channel: 'sms',
      eventType: ATTORNEY_EVENTS.case_routed,
      templateKey: 'attorney_case_routed_sms',
      subject: 'New Case Match',
      // The email gets the labelled block above; a text gets something a
      // person can act on from the lock screen. See `offer-sms.ts`.
      body: buildOfferSms({
        claimTypeLabel: formatClaimType(summary.claimType),
        jurisdiction: summary.jurisdiction,
        estimatedValueLow: summary.estimatedValueLow,
        estimatedValueHigh: summary.estimatedValueHigh,
        evidenceSummary: summary.evidenceSummary,
        liabilityConfidence: summary.liabilityConfidence,
        introductionId,
        responseWindowMinutes,
      }),
      recipient: attorney.phone
    })
    smsSent = true
  }

  // 2. Email
  if (attorney.email) {
    try {
      await createNotificationEvent({
        attorneyId,
        assessmentId: summary.assessmentId,
        role: 'attorney',
        channel: 'email',
        eventType: ATTORNEY_EVENTS.case_routed,
        templateKey: 'attorney_case_routed_email',
        subject: `New Case Match: ${formatClaimType(summary.claimType)} - ${summary.jurisdiction}`,
        body: fullMessage,
        recipient: attorney.email,
        payload: {
          introductionId,
          assessmentId: summary.assessmentId,
          attorneyId,
          claimType: summary.claimType
        }
      })
      emailSent = true
    } catch (err: unknown) {
      logger.error('Failed to create email notification', { attorneyId, error: (err as Error).message })
    }
  }

  // 3. In-platform
  try {
    const user = await findUserByEmail(attorney.email)
    if (user) {
      await createNotificationEvent({
        userId: user.id,
        attorneyId,
        assessmentId: summary.assessmentId,
        role: 'attorney',
        channel: 'in_app',
        eventType: ATTORNEY_EVENTS.case_routed,
        subject: 'New case match',
        body: fullMessage,
        recipient: user.email,
        payload: {
          introductionId,
          assessmentId: summary.assessmentId,
          claimType: summary.claimType,
          ...(lead?.id ? { leadId: lead.id, link: `/attorney-dashboard/leadgen/matches/${lead.id}/overview` } : {}),
        }
      })
      inPlatformSent = true
      if (!options.deferRealtime) {
        void emitLeadNew(attorneyId, {
          assessmentId: summary.assessmentId,
          leadId: lead?.id ?? null,
          introductionId,
        })
      }
    } else {
      // The bell is keyed on a User id, so an attorney with no login account
      // cannot receive one. Say so: this branch used to fall through in silence,
      // leaving an attorney who got the email wondering why the bell was empty.
      logger.warn('No login account for attorney; in-app notification skipped', {
        attorneyId,
        attorneyEmail: attorney.email,
      })
    }
  } catch (err: unknown) {
    logger.error('Failed to create in-platform notification', { attorneyId, error: (err as Error).message })
  }

  // 4. Mobile push (Expo)
  try {
    await notifyAttorneyByUserEmail(attorney.email, {
      title: 'New case match',
      body: `${formatClaimType(summary.claimType)} — ${summary.jurisdiction}`,
      // NEW_LEAD category renders one-tap Accept/Decline action buttons on the device.
      categoryId: 'NEW_LEAD',
      data: {
        type: 'case_match',
        introductionId: String(introductionId),
        assessmentId: String(summary.assessmentId),
        leadId: lead?.id ? String(lead.id) : '',
      },
    })
  } catch (err: unknown) {
    logger.warn('Case offer push failed', { attorneyId, error: (err as Error).message })
  }

  logger.info('Case offer sent to attorney', {
    attorneyId,
    introductionId,
    sms: smsSent,
    email: emailSent,
    inPlatform: inPlatformSent
  })

  return { sms: smsSent, email: emailSent, inPlatform: inPlatformSent }
}

/**
 * Step 12: Plaintiff Notification when attorney accepts
 */
export async function sendPlaintiffAttorneyAccepted(
  assessmentId: string,
  attorneyId: string,
  attorneyName: string,
  firmName?: string,
  yearsExperience?: number
): Promise<boolean> {
  const assessment = await prisma.assessment.findUnique({
    where: { id: assessmentId },
    include: { user: true }
  })
  if (!assessment?.user?.email) {
    logger.warn('No plaintiff email for attorney-accepted notification', { assessmentId })
    return false
  }

  const experienceText = yearsExperience ? `${yearsExperience} years of experience` : 'an experienced attorney'
  const firmText = firmName ? ` at ${firmName}` : ''
  const greetingName = assessment.user.firstName ? ` ${assessment.user.firstName}` : ''
  // Which case, and when — the notification named neither, so a plaintiff with
  // more than one claim could not tell what had just been accepted (CP-437).
  const acceptedAt = new Date()
  const caseTypeLabel = assessment.claimType ? caseTypeLabelFor(assessment) : 'Personal injury'
  const acceptedDate = acceptedAt.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
  const acceptedTime = acceptedAt.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })
  const message = [
    `Hello${greetingName},`,
    '',
    `Good news. ${attorneyName}${firmText} has reviewed and accepted your case and would like to help.`,
    '',
    `Case type: ${caseTypeLabel}`,
    `Accepted: ${acceptedDate} at ${acceptedTime}`,
    `Your attorney: ${attorneyName}${firmName ? `, ${firmName}` : ''}`,
    `Experience: ${experienceText}`,
    '',
    'What happens next:',
    '1. Your attorney will reach out to schedule a consultation.',
    '2. You can message them and share documents securely from your ClearCaseIQ dashboard.',
    '',
    'We are glad to have connected you with representation for your claim.',
    '',
    'Warm regards,',
    'The ClearCaseIQ Team'
  ].join('\n')

  try {
    await createNotificationEvent({
      userId: assessment.userId!,
      attorneyId,
      assessmentId,
      role: 'plaintiff',
      channel: 'email',
      eventType: PLAINTIFF_EVENTS.attorney_match_found,
      templateKey: 'plaintiff_attorney_match_found_email',
      subject: 'An attorney is interested in your case',
      body: message,
      // The dashboard, not the results page. Results renders the attorney list
      // from the claimant's saved preferences and never reads acceptance, so
      // this mail announced an attorney by name and then linked to the one
      // screen that cannot show them. The dashboard reads routing status and
      // renders the matched attorney with their contact actions.
      cta: { label: 'View your case', url: webUrl('/dashboard') },
      recipient: assessment.user.email,
      payload: {
        assessmentId,
        attorneyId,
        attorneyName,
        firmName
      }
    })
    await createNotificationEvent({
      userId: assessment.userId!,
      attorneyId,
      assessmentId,
      role: 'plaintiff',
      channel: 'in_app',
      eventType: PLAINTIFF_EVENTS.attorney_match_found,
      subject: 'An attorney is interested in your case',
      body: message,
      recipient: assessment.user.email,
      payload: {
        assessmentId,
        attorneyId,
        attorneyName,
        firmName
      }
    })
    logger.info('Plaintiff notified of attorney acceptance', { assessmentId, attorneyId })
    return true
  } catch (err: unknown) {
    logger.error('Failed to notify plaintiff', { assessmentId, error: (err as Error).message })
    return false
  }
}

/**
 * Plaintiff notification when routing needs human/manual review.
 */
export async function sendPlaintiffManualReviewNeeded(
  assessmentId: string,
  reason?: string,
  note?: string
): Promise<boolean> {
  const assessment = await prisma.assessment.findUnique({
    where: { id: assessmentId },
    include: { user: true }
  })
  if (!assessment?.user?.email) {
    logger.warn('No plaintiff email for manual-review notification', { assessmentId })
    return false
  }

  // `reason` and `note` stay out of the body. They are engine diagnostics built
  // for the admin queue — the note is a candidate funnel, so this email used to
  // tell a claimant "No eligible attorneys (0 considered, 0 eligible)" or
  // "No attorneys passed quality gate (14 considered, 3 eligible, 0 qualified)".
  // They are still carried on the payload, where operators can see them.
  //
  // The copy also sets no timeframe. Every reason that lands here means routing
  // could not find a home for the case, so any estimate would be a guess.
  const message = [
    'Your case is being reviewed by our team.',
    '',
    'We are going over the details and working out the best next step for your claim.',
    '',
    'No action is required right now unless we contact you for additional information.'
  ].join('\n')

  try {
    await createNotificationEvent({
      userId: assessment.userId!,
      assessmentId,
      role: 'plaintiff',
      channel: 'email',
      eventType: PLAINTIFF_EVENTS.attorneys_reviewing,
      templateKey: 'plaintiff_manual_review_email',
      subject: 'Your case is in manual review',
      body: message,
      cta: { label: 'View your case', url: webUrl(`/results/${assessmentId}`) },
      recipient: assessment.user.email,
      payload: {
        assessmentId,
        reason,
        note
      }
    })
    await createNotificationEvent({
      userId: assessment.userId!,
      assessmentId,
      role: 'plaintiff',
      channel: 'in_app',
      eventType: PLAINTIFF_EVENTS.attorneys_reviewing,
      subject: 'Your case is in manual review',
      body: message,
      recipient: assessment.user.email,
      payload: {
        assessmentId,
        reason,
        note
      }
    })
    logger.info('Plaintiff notified of manual review', { assessmentId, reason })
    return true
  } catch (err: unknown) {
    logger.error('Failed to notify plaintiff of manual review', { assessmentId, error: (err as Error).message })
    return false
  }
}

/**
 * Ask the plaintiff to approve a further set of attorneys before any of them are
 * contacted.
 *
 * SB 37 / Bus. & Prof. Code § 6155(g): the safe harbour covers attorneys the
 * consumer "may select and initiate contact with". Once the attorneys the
 * consumer actually chose are exhausted we may not quietly continue to a fresh
 * batch, so routing stops here until they say yes.
 *
 * Guests have no User row, so fall back to the contact email captured at submit.
 */
export async function sendPlaintiffBatchApprovalRequest(
  assessmentId: string,
  attorneyNames: string[]
): Promise<boolean> {
  const assessment = await prisma.assessment.findUnique({
    where: { id: assessmentId },
    include: { user: true }
  })
  if (!assessment) return false

  let guestEmail: string | null = null
  if (!assessment.user?.email) {
    try {
      const facts = typeof assessment.facts === 'string' ? JSON.parse(assessment.facts) : assessment.facts || {}
      const contact = (facts?.plaintiffContext || {}) as Record<string, unknown>
      const candidate = typeof contact.email === 'string' ? contact.email.trim() : ''
      guestEmail = candidate || null
    } catch {
      guestEmail = null
    }
  }

  const recipient = assessment.user?.email || guestEmail
  if (!recipient) {
    logger.warn('No plaintiff email for batch-approval request', { assessmentId })
    return false
  }

  const reviewUrl = webUrl(`/results/${assessmentId}?review=attorneys`)
  const nameLines = attorneyNames.length
    ? attorneyNames.map((name, index) => `${index + 1}. ${name}`).join('\n')
    : 'We will show you the attorneys when you open your case.'
  const message = [
    'The attorneys you chose were not able to take your case.',
    '',
    'We found others who handle this type of matter in your area, and we will not',
    'contact anyone until you approve them:',
    '',
    nameLines,
    '',
    'You can change the order, remove anyone you would rather not work with, or stop here.'
  ].join('\n')
  const subject = 'Approve the next attorneys for your case'
  const cta = { label: 'Review and approve', url: reviewUrl }

  try {
    if (assessment.userId && assessment.user?.email) {
      for (const channel of ['email', 'in_app'] as const) {
        await createNotificationEvent({
          userId: assessment.userId,
          assessmentId,
          role: 'plaintiff',
          channel,
          eventType: PLAINTIFF_EVENTS.batch_approval_requested,
          ...(channel === 'email' ? { templateKey: `plaintiff_batch_approval_email`, cta } : {}),
          subject,
          body: message,
          recipient: assessment.user.email,
          payload: { assessmentId, attorneyNames, link: `/results/${assessmentId}?review=attorneys` }
        })
      }
    } else {
      const { deliverDirectNotification } = await import('./platform-notifications')
      await deliverDirectNotification({
        type: 'email',
        recipient,
        subject,
        message,
        cta,
        assessmentId,
        role: 'plaintiff',
        metadata: { eventType: PLAINTIFF_EVENTS.batch_approval_requested, assessmentId }
      })
    }
    logger.info('Plaintiff asked to approve the next attorney batch', {
      assessmentId,
      attorneyCount: attorneyNames.length
    })
    return true
  } catch (err: unknown) {
    logger.error('Failed to request plaintiff batch approval', {
      assessmentId,
      error: (err as Error).message
    })
    return false
  }
}

/**
 * Tell the plaintiff that every attorney they chose has passed.
 *
 * This is the one routing outcome with no good news in it, and it was the one we
 * stayed silent about: the case moved to manual review, the dashboard showed an
 * amber banner with no timeframe, and `no_attorney_response` — the event defined
 * for exactly this — was never emitted by anything.
 *
 * Silence here is worse than the news. A claimant watching a stalled case has a
 * filing deadline running, and needs to know the wait is not a queue they are
 * progressing through. Guests are covered too, via the contact email captured at
 * submit, because a case can be declined before an account ever exists.
 */
export async function sendPlaintiffNoAttorneyResponse(
  assessmentId: string,
  reason?: string
): Promise<boolean> {
  const assessment = await prisma.assessment.findUnique({
    where: { id: assessmentId },
    include: { user: true }
  })
  if (!assessment) return false

  let guestEmail: string | null = null
  if (!assessment.user?.email) {
    try {
      const facts = typeof assessment.facts === 'string' ? JSON.parse(assessment.facts) : assessment.facts || {}
      const contact = (facts?.plaintiffContext || {}) as Record<string, unknown>
      const candidate = typeof contact.email === 'string' ? contact.email.trim() : ''
      guestEmail = candidate || null
    } catch {
      guestEmail = null
    }
  }

  const recipient = assessment.user?.email || guestEmail
  if (!recipient) {
    logger.warn('No plaintiff email for no-attorney-response notification', { assessmentId })
    return false
  }

  const caseUrl = webUrl(`/results/${assessmentId}`)
  const subject = 'An update on the attorneys reviewing your case'
  const message = [
    'The attorneys you selected were not able to take your case.',
    '',
    'This happens for reasons that often have nothing to do with the strength of a',
    'claim — a conflict of interest, a full caseload, or the matter falling outside',
    'what that firm handles.',
    '',
    'Your case is now with our team, who will look for other attorneys who handle',
    'this type of matter in your area. We will contact you before reaching out to',
    'anyone new.',
    '',
    'If you would rather approach a firm directly in the meantime, you can — nothing',
    'here commits you to working with us.'
  ].join('\n')
  const cta = { label: 'View your case', url: caseUrl }

  try {
    if (assessment.userId && assessment.user?.email) {
      for (const channel of ['email', 'in_app'] as const) {
        await createNotificationEvent({
          userId: assessment.userId,
          assessmentId,
          role: 'plaintiff',
          channel,
          eventType: PLAINTIFF_EVENTS.no_attorney_response,
          ...(channel === 'email' ? { templateKey: 'plaintiff_no_attorney_response_email', cta } : {}),
          subject,
          body: message,
          recipient: assessment.user.email,
          payload: { assessmentId, reason, link: `/results/${assessmentId}` }
        })
      }
    } else {
      const { deliverDirectNotification } = await import('./platform-notifications')
      await deliverDirectNotification({
        type: 'email',
        recipient,
        subject,
        message,
        cta,
        assessmentId,
        role: 'plaintiff',
        metadata: { eventType: PLAINTIFF_EVENTS.no_attorney_response, assessmentId }
      })
    }
    logger.info('Plaintiff notified that ranked attorneys were exhausted', { assessmentId, reason })
    return true
  } catch (err: unknown) {
    logger.error('Failed to notify plaintiff of no attorney response', {
      assessmentId,
      error: (err as Error).message
    })
    return false
  }
}

/**
 * Plaintiff notification when case value increases after document upload
 */
export async function sendPlaintiffCaseValueUpdated(
  assessmentId: string,
  userId: string,
  previousValue: { p25: number; median: number; p75: number } | null,
  newValue: { p25: number; median: number; p75: number },
  reason: string
): Promise<boolean> {
  const prevStr = previousValue
    ? `${formatCurrency(previousValue.p25)} – ${formatCurrency(previousValue.p75)}`
    : 'Not yet estimated'
  const newStr = `${formatCurrency(newValue.p25)} – ${formatCurrency(newValue.p75)}`
  const message = [
    'Your case just got stronger.',
    '',
    reason === 'document_upload'
      ? 'New documents increased your estimated case value.'
      : `${reason.replace(/_/g, ' ')} increased your estimated case value.`,
    '',
    `Previous estimate: ${prevStr}`,
    `Updated estimate: ${newStr}`,
    '',
    'This keeps your case competitive with attorneys.'
  ].join('\n')

  try {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } })
    if (!user?.email) return false

    await createNotificationEvent({
      userId,
      assessmentId,
      role: 'plaintiff',
      channel: 'email',
      eventType: PLAINTIFF_EVENTS.case_score_updated,
      templateKey: 'plaintiff_case_value_updated_email',
      subject: 'Case Value Updated',
      body: message,
      cta: { label: 'View your case', url: webUrl(`/results/${assessmentId}`) },
      recipient: user.email,
      payload: {
        assessmentId,
        previousValue,
        newValue,
        reason
      }
    })
    await createNotificationEvent({
      userId,
      assessmentId,
      role: 'plaintiff',
      channel: 'in_app',
      eventType: PLAINTIFF_EVENTS.case_score_updated,
      subject: 'Case Value Updated',
      body: message,
      recipient: user.email,
      payload: {
        assessmentId,
        previousValue,
        newValue,
        reason
      }
    })
    logger.info('Plaintiff notified of case value update', { assessmentId, userId })
    return true
  } catch (err: unknown) {
    logger.error('Failed to notify plaintiff of case value update', { assessmentId, error: (err as Error).message })
    return false
  }
}

/**
 * Plaintiff notification + chat message when their case is settled and closed.
 *
 * Sends the close-out over email and the in-app bell, and drops a matching note
 * into the plaintiff↔attorney message thread so the closing shows up in their
 * inbox (not just the bell). Best-effort: any single channel failing is logged
 * and does not block the others.
 */
/** What the client is told on entering a stage; stages not listed stay quiet. */
const CLIENT_STAGE_UPDATES: Record<string, { subject: string; line: string; eventType: string }> = {
  RECORD_COLLECTION: {
    subject: 'Your attorney is collecting your records',
    line: 'Your attorney is now gathering your medical records and bills to build your claim.',
    eventType: PLAINTIFF_EVENTS.case_stage_changed,
  },
  DEMAND_SENT: {
    subject: 'Your demand has been sent',
    line: 'Your attorney has sent a settlement demand to the insurance company. Insurers usually take a few weeks to respond.',
    eventType: PLAINTIFF_EVENTS.demand_sent,
  },
  NEGOTIATION: {
    subject: 'Your case is in negotiation',
    line: 'The insurance company has responded and your attorney is negotiating on your behalf.',
    eventType: PLAINTIFF_EVENTS.case_stage_changed,
  },
  SETTLEMENT_PENDING: {
    subject: 'Your settlement is being finalized',
    line: 'A settlement is being finalized. Your attorney will walk you through the paperwork before anything is signed.',
    eventType: PLAINTIFF_EVENTS.case_stage_changed,
  },
  DISBURSEMENT: {
    subject: 'Your settlement funds are being disbursed',
    line: 'Settlement funds are being processed. Your attorney will share a breakdown of fees, liens, and your net amount.',
    eventType: PLAINTIFF_EVENTS.case_stage_changed,
  },
}

/** Tell the client their case moved forward. Sent once per stage per case. */
export async function sendPlaintiffStageUpdate(assessmentId: string, stage: string): Promise<boolean> {
  const update = CLIENT_STAGE_UPDATES[stage]
  if (!update) return false
  try {
    const assessment = await prisma.assessment.findUnique({
      where: { id: assessmentId },
      select: { userId: true, user: { select: { email: true, firstName: true } } },
    })
    if (!assessment?.userId || !assessment.user?.email) return false

    const already = await prisma.platformNotificationEvent.findFirst({
      where: { assessmentId, eventType: update.eventType, payloadJson: { contains: `"stage":"${stage}"` } },
      select: { id: true },
    })
    if (already) return false

    const greeting = assessment.user.firstName ? `Hello ${assessment.user.firstName},` : 'Hello,'
    const body = [greeting, '', update.line, '', 'You can follow every step in your case dashboard.'].join('\n')
    const payload = { assessmentId, stage }
    await createNotificationEvent({
      userId: assessment.userId,
      assessmentId,
      role: 'plaintiff',
      channel: 'email',
      eventType: update.eventType,
      subject: update.subject,
      body,
      cta: { label: 'View your case', url: webUrl(`/results/${assessmentId}`) },
      recipient: assessment.user.email,
      payload,
    })
    await createNotificationEvent({
      userId: assessment.userId,
      assessmentId,
      role: 'plaintiff',
      channel: 'in_app',
      eventType: update.eventType,
      subject: update.subject,
      body: update.line,
      recipient: assessment.user.email,
      payload: { ...payload, link: `/results/${assessmentId}` },
    })
    return true
  } catch (err) {
    logger.warn('Stage update notification failed', { assessmentId, stage, error: (err as Error).message })
    return false
  }
}

/** What the client is told when their attorney sets the case-tracker status by hand. */
const CLIENT_STATUS_UPDATES: Record<string, { label: string; line: string }> = {
  INTAKE: { label: 'Intake', line: 'Your case is in intake while your attorney gathers the basics.' },
  UNDER_REVIEW: { label: 'Under review', line: 'Your attorney is reviewing your case.' },
  FILED: { label: 'Filed', line: 'Your attorney has filed your case.' },
  NEGOTIATION: { label: 'Negotiation', line: 'Your attorney is negotiating with the insurance company on your behalf.' },
  SETTLED: { label: 'Settled', line: 'Your case has settled. Your attorney will walk you through the next steps.' },
  TRIAL: { label: 'Trial', line: 'Your case is headed to trial. Your attorney will keep you updated on dates.' },
  CLOSED: { label: 'Closed', line: 'Your case has been closed.' },
}

/**
 * Tell the client their attorney updated their case status, and pass along the
 * attorney's note. Email and bell always go out; the note also lands in the
 * plaintiff↔attorney message thread so it reads as a message from their attorney.
 */
export async function sendPlaintiffStatusUpdate(input: {
  assessmentId: string
  status: string
  message?: string | null
  attorneyId?: string | null
}): Promise<boolean> {
  const update = CLIENT_STATUS_UPDATES[input.status]
  if (!update) return false
  const note = input.message?.trim() || null

  const assessment = await prisma.assessment.findUnique({
    where: { id: input.assessmentId },
    select: { userId: true, user: { select: { email: true, firstName: true } } },
  })
  if (!assessment?.userId || !assessment.user?.email) return false

  const attorney = input.attorneyId
    ? await prisma.attorney.findUnique({ where: { id: input.attorneyId }, select: { id: true, name: true } })
    : null
  const attorneyName = attorney?.name || 'Your attorney'
  const greeting = assessment.user.firstName ? `Hello ${assessment.user.firstName},` : 'Hello,'
  const subject = `Your case status: ${update.label}`
  const body = [
    greeting,
    '',
    update.line,
    ...(note ? ['', `Message from ${attorneyName}:`, note] : []),
    '',
    'You can follow every step in your case dashboard.',
  ].join('\n')
  const payload = { assessmentId: input.assessmentId, status: input.status, attorneyId: attorney?.id || null, message: note }

  let ok = false
  try {
    await createNotificationEvent({
      userId: assessment.userId,
      attorneyId: attorney?.id || undefined,
      assessmentId: input.assessmentId,
      role: 'plaintiff',
      channel: 'email',
      eventType: PLAINTIFF_EVENTS.case_stage_changed,
      subject,
      body,
      cta: { label: 'View your case', url: webUrl(`/results/${input.assessmentId}`) },
      recipient: assessment.user.email,
      payload,
    })
    await createNotificationEvent({
      userId: assessment.userId,
      attorneyId: attorney?.id || undefined,
      assessmentId: input.assessmentId,
      role: 'plaintiff',
      channel: 'in_app',
      eventType: PLAINTIFF_EVENTS.case_stage_changed,
      subject,
      body: note ? `${update.line} ${attorneyName}: "${note}"` : update.line,
      recipient: assessment.user.email,
      payload: { ...payload, link: `/results/${input.assessmentId}` },
    })
    emitCaseUpdated(assessment.userId, { assessmentId: input.assessmentId, kind: PLAINTIFF_EVENTS.case_stage_changed })
    ok = true
  } catch (err: unknown) {
    logger.warn('Status update notification failed', { assessmentId: input.assessmentId, error: (err as Error).message })
  }

  if (note && attorney?.id) {
    try {
      let room = await prisma.chatRoom.findUnique({
        where: { userId_attorneyId: { userId: assessment.userId, attorneyId: attorney.id } },
        select: { id: true },
      })
      if (!room) {
        room = await prisma.chatRoom.create({
          data: { userId: assessment.userId, attorneyId: attorney.id, assessmentId: input.assessmentId },
          select: { id: true },
        })
      }
      await prisma.message.create({
        data: { chatRoomId: room.id, senderId: attorney.id, senderType: 'attorney', content: note, messageType: 'text' },
      })
      await prisma.chatRoom.update({ where: { id: room.id }, data: { lastMessageAt: new Date() } })
    } catch (chatErr: unknown) {
      logger.warn('Failed to post status update chat message', { assessmentId: input.assessmentId, error: (chatErr as Error).message })
    }
  }

  return ok
}

export const CASE_CLOSE_REASONS = ['settled', 'verdict', 'dropped', 'client_withdrew', 'referred_out', 'other'] as const
export type CaseCloseReason = (typeof CASE_CLOSE_REASONS)[number]

const CLOSE_REASON_PHRASE: Record<CaseCloseReason, string> = {
  settled: 'settled and closed',
  verdict: 'resolved at trial and closed',
  dropped: 'closed without a recovery',
  client_withdrew: 'closed at your request',
  referred_out: 'referred to another firm and closed here',
  other: 'closed',
}

export function isCaseCloseReason(value: unknown): value is CaseCloseReason {
  return typeof value === 'string' && (CASE_CLOSE_REASONS as readonly string[]).includes(value)
}

export async function sendPlaintiffCaseClosed(
  assessmentId: string,
  opts?: { attorneyId?: string | null; reason?: CaseCloseReason | null }
): Promise<boolean> {
  const assessment = await prisma.assessment.findUnique({
    where: { id: assessmentId },
    include: { user: true },
  })
  if (!assessment?.userId || !assessment.user?.email) {
    logger.warn('No plaintiff for case-closed notification', { assessmentId })
    return false
  }

  const attorney = opts?.attorneyId
    ? await prisma.attorney.findUnique({
        where: { id: opts.attorneyId },
        select: { id: true, name: true, lawFirm: { select: { name: true } } },
      })
    : null

  const greetingName = assessment.user.firstName ? ` ${assessment.user.firstName}` : ''
  const attorneyName = attorney?.name || 'Your attorney'
  const firmName = attorney?.lawFirm?.name || ''
  const attorneyLine = attorney?.name ? `${attorneyName}${firmName ? `, ${firmName}` : ''}` : ''
  const caseTypeLabel = assessment.claimType ? caseTypeLabelFor(assessment) : 'your'
  const subject = 'Your case has been closed'
  const message = [
    `Hello${greetingName},`,
    '',
    `Your ${caseTypeLabel} case has been ${CLOSE_REASON_PHRASE[opts?.reason || 'other']}${attorneyLine ? ` by ${attorneyLine}` : ''}.`,
    '',
    'Thank you for trusting ClearCaseIQ with your claim. Your case file and documents remain available in your dashboard for your records.',
    '',
    'If you have any questions about the closing of your case, please reach out to your attorney directly.',
    '',
    'Warm regards,',
    'The ClearCaseIQ Team',
  ].join('\n')

  const payload = {
    assessmentId,
    attorneyId: attorney?.id || null,
    attorneyName: attorney?.name || null,
    firmName: firmName || null,
    closeReason: opts?.reason || null,
  }

  let ok = false
  try {
    await createNotificationEvent({
      userId: assessment.userId,
      attorneyId: attorney?.id || undefined,
      assessmentId,
      role: 'plaintiff',
      channel: 'email',
      eventType: PLAINTIFF_EVENTS.case_closed,
      subject,
      body: message,
      cta: { label: 'View your case file', url: webUrl(`/results/${assessmentId}`) },
      recipient: assessment.user.email,
      payload,
    })
    await createNotificationEvent({
      userId: assessment.userId,
      attorneyId: attorney?.id || undefined,
      assessmentId,
      role: 'plaintiff',
      channel: 'in_app',
      eventType: PLAINTIFF_EVENTS.case_closed,
      subject,
      body: message,
      recipient: assessment.user.email,
      payload,
    })
    ok = true
  } catch (err: unknown) {
    logger.error('Failed to send case-closed notification', { assessmentId, error: (err as Error).message })
  }

  // Land it in the plaintiff's inbox as an actual message from their attorney.
  if (attorney?.id) {
    try {
      let room = await prisma.chatRoom.findUnique({
        where: { userId_attorneyId: { userId: assessment.userId, attorneyId: attorney.id } },
        select: { id: true },
      })
      if (!room) {
        room = await prisma.chatRoom.create({
          data: { userId: assessment.userId, attorneyId: attorney.id, assessmentId },
          select: { id: true },
        })
      }
      await prisma.message.create({
        data: {
          chatRoomId: room.id,
          senderId: attorney.id,
          senderType: 'attorney',
          content:
            'Your case has been settled and closed. Thank you for working with us — your case file and documents remain available in your dashboard. Please reach out if you have any questions.',
          messageType: 'text',
        },
      })
      await prisma.chatRoom.update({ where: { id: room.id }, data: { lastMessageAt: new Date() } })
    } catch (chatErr: unknown) {
      logger.error('Failed to post case-closed chat message', { assessmentId, error: (chatErr as Error).message })
    }
  }

  logger.info('Plaintiff notified of case closure', { assessmentId, attorneyId: attorney?.id || null })
  return ok
}

/**
 * Attorney notification when case has material update (value +20%, new liability evidence, etc.)
 */
export async function sendAttorneyCaseMaterialUpdate(
  assessmentId: string,
  newValue: { p25: number; median: number; p75: number },
  reason: string,
  hasNewLiabilityEvidence: boolean
): Promise<number> {
  const introductions = await prisma.introduction.findMany({
    where: { assessmentId, status: 'ACCEPTED' },
    include: { attorney: { select: { id: true, email: true } } }
  })
  if (introductions.length === 0) return 0

  const valueStr = `${formatCurrency(newValue.p25)} – ${formatCurrency(newValue.p75)}`
  const reasonText =
    reason === 'document_upload'
      ? 'Plaintiff uploaded new documents.'
      : hasNewLiabilityEvidence
        ? 'Plaintiff uploaded documents including liability evidence (e.g. police report).'
        : `${reason.replace(/_/g, ' ')}.`

  const materialLead = await prisma.leadSubmission.findFirst({
    where: { assessmentId },
    select: { id: true },
  })
  const materialLink = materialLead?.id
    ? `/attorney-dashboard/cases/${materialLead.id}/documents`
    : undefined

  const message = [
    'Case Update',
    '',
    reasonText,
    '',
    `New case value estimate: ${valueStr}`,
    '',
    `Review case: ${webUrl('/attorney-dashboard')}`
  ].join('\n')

  let count = 0
  for (const intro of introductions) {
    const user = await prisma.user.findFirst({
      where: { email: intro.attorney.email || undefined }
    })
    if (user) {
      try {
        await createNotificationEvent({
          userId: user.id,
          attorneyId: intro.attorneyId,
          assessmentId,
          role: 'attorney',
          channel: 'in_app',
          eventType: ATTORNEY_EVENTS.doc_uploaded,
          subject: 'Case update – new evidence',
          body: message,
          recipient: user.email,
          payload: {
            assessmentId,
            introductionId: intro.id,
            newValue,
            reason,
            ...(materialLead?.id ? { leadId: materialLead.id, link: materialLink } : {}),
          }
        })
        count++
      } catch (_) {}
    }
  }
  return count
}
