/**
 * Tell the plaintiff their attorney sent documents to sign. The e-sign provider
 * sends its own signing email; this adds the attorney-branded email, a text and
 * the in-app notification that point the client to the signing link or their
 * Tasks tab, where pending signatures are listed alongside requested documents.
 */
import { prisma } from '../prisma'
import { logger } from '../logger'
import { webUrl } from '../app-url'
import { notifyPlaintiffInApp } from '../case-notifications'
import { deliverDirectNotification } from '../platform-notifications'
import { claimantPhoneForAssessment } from '../case-phone-binding'
import { sendSms } from '../sms'
import { emitCaseUpdatedForLead } from '../realtime'

export async function notifyPlaintiffSignatureRequested(envelopeIds: string[]): Promise<void> {
  if (!envelopeIds.length) return
  const envelopes = await prisma.documentEnvelope.findMany({
    where: { id: { in: envelopeIds } },
    select: {
      id: true,
      title: true,
      signerEmail: true,
      signerName: true,
      signingUrl: true,
      leadId: true,
      attorney: { select: { id: true, name: true, email: true } },
      lead: {
        select: {
          assessmentId: true,
          assessment: { select: { userId: true, user: { select: { email: true, firstName: true } } } },
        },
      },
    },
  })
  const first = envelopes[0]
  if (!first) return

  const attorney = first.attorney
  const attorneyName = attorney?.name || 'Your attorney'
  const assessmentId = first.lead?.assessmentId || null
  const userId = first.lead?.assessment?.userId || null
  const recipient = first.signerEmail || first.lead?.assessment?.user?.email || null
  const firstName = first.lead?.assessment?.user?.firstName || first.signerName?.split(/\s+/)[0] || 'there'
  const docList = envelopes.map((e) => `• ${e.title}`).join('\n')
  const tasksLink = '/dashboard?tab=tasks'
  const directSigningUrl = envelopes.find((e) => e.signingUrl)?.signingUrl || null

  if (userId) {
    await notifyPlaintiffInApp({
      userId,
      recipientEmail: recipient,
      attorneyId: attorney?.id,
      assessmentId,
      eventType: 'signature_requested',
      subject: `${attorneyName} sent documents for you to sign`,
      body: docList,
      link: tasksLink,
      payload: { leadId: first.leadId, envelopeIds },
    })
  }

  await textPlaintiffSignatureRequested({
    assessmentId,
    attorneyName,
    count: envelopes.length,
    url: directSigningUrl || webUrl(tasksLink),
  }).catch((err) =>
    logger.warn('Signature request text failed', { assessmentId, error: err instanceof Error ? err.message : String(err) }),
  )

  if (!recipient) return
  const message = `Hi ${firstName},\n\n${attorneyName} has sent the following documents for your signature:\n\n${docList}\n\n${
    directSigningUrl
      ? 'Use the button below to review and sign.'
      : 'You will also receive a separate email from our e-signature partner with your secure signing link.'
  } You can track this anytime under Tasks on your ClearCaseIQ dashboard.\n\nBest regards,\n${attorneyName}`

  await deliverDirectNotification({
    type: 'email',
    recipient,
    subject: `${attorneyName} sent documents for you to sign`,
    message,
    cta: directSigningUrl
      ? [
          { label: 'Review and sign', url: directSigningUrl },
          { label: 'View your tasks', url: webUrl(tasksLink) },
        ]
      : { label: 'View your tasks', url: webUrl(tasksLink) },
    userId,
    assessmentId,
    attorneyId: attorney?.id || null,
    role: 'plaintiff',
    replyTo: attorney?.email || null,
    fromName: attorney?.name || null,
    metadata: { eventType: 'signature_requested', leadId: first.leadId, envelopeIds },
  })

  const { recordBridgeSignatureNotification } = await import('./signature-notification-outbox')
  for (const env of envelopes) {
    await recordBridgeSignatureNotification({
      documentEnvelopeId: env.id,
      channel: 'email',
      kind: 'sent',
      status: 'sent',
    })
  }
}

/** A short text pointing the client at the same signing link as the email. */
async function textPlaintiffSignatureRequested(params: {
  assessmentId: string | null
  attorneyName: string
  count: number
  url: string
}): Promise<void> {
  if (!params.assessmentId) return
  const phone = await claimantPhoneForAssessment(params.assessmentId)
  if (!phone) return
  const what = params.count === 1 ? 'a document' : `${params.count} documents`
  await sendSms(
    phone,
    `${params.attorneyName} sent you ${what} to review and sign: ${params.url} Reply STOP to opt out.`,
  )
}

// Sending a welcome packet creates several envelopes in one request, each of
// which asks to notify the client. Collect them per case for a moment so the
// client gets one email, one text and one bell entry for the whole packet.
const BATCH_WINDOW_MS = 3000
const pendingByLead = new Map<string, Set<string>>()

function flushLead(leadId: string): void {
  const ids = pendingByLead.get(leadId)
  pendingByLead.delete(leadId)
  if (!ids?.size) return
  const envelopeIds = Array.from(ids)
  void notifyPlaintiffSignatureRequested(envelopeIds).catch(async (err) => {
    const message = err instanceof Error ? err.message : String(err)
    logger.warn('Signature request plaintiff notify failed', { leadId, error: message })
    const { recordBridgeSignatureNotification } = await import('./signature-notification-outbox')
    for (const documentEnvelopeId of envelopeIds) {
      await recordBridgeSignatureNotification({
        documentEnvelopeId,
        channel: 'email',
        kind: 'sent',
        status: 'queued',
        error: message,
        dedupeKey: `sent:${documentEnvelopeId}:email:queued`,
      })
    }
  })
}

export function notifyPlaintiffSignatureRequestedSafe(envelopeIds: string[]): void {
  if (!envelopeIds.length) return
  void prisma.documentEnvelope
    .findMany({ where: { id: { in: envelopeIds } }, select: { id: true, leadId: true } })
    .then((rows) => {
      for (const row of rows || []) {
        let ids = pendingByLead.get(row.leadId)
        if (!ids) {
          // The open dashboard refreshes now; only the email/text/bell wait for the batch.
          void emitCaseUpdatedForLead(row.leadId, 'signature_requested')
          ids = new Set()
          pendingByLead.set(row.leadId, ids)
          const timer = setTimeout(() => flushLead(row.leadId), BATCH_WINDOW_MS)
          timer.unref?.()
        }
        ids.add(row.id)
      }
    })
    .catch((err) =>
      logger.warn('Signature request plaintiff notify failed', {
        envelopeIds,
        error: err instanceof Error ? err.message : String(err),
      }),
    )
}

/**
 * After ClearCaseIQ Sign seals the PDF, tell the plaintiff their signed copy
 * is ready (email / SMS / in-app). Guest signing links soft-open to downloads.
 */
export async function notifyPlaintiffSignedCopyReady(
  signatureEnvelopeId: string,
  opts?: { channels?: Array<'email' | 'sms' | 'in_app'> },
): Promise<void> {
  const channels = new Set(opts?.channels || ['email', 'sms', 'in_app'])
  const envelope = await prisma.signatureEnvelope.findUnique({
    where: { id: signatureEnvelopeId },
    select: {
      id: true,
      title: true,
      status: true,
      leadId: true,
      assessmentId: true,
      attorneyId: true,
      documentEnvelopeId: true,
      recipients: {
        where: { role: 'plaintiff' },
        take: 1,
        select: { id: true, email: true, name: true },
      },
    },
  })
  if (!envelope || envelope.status !== 'COMPLETED') return

  const bridge = envelope.documentEnvelopeId
    ? await prisma.documentEnvelope.findUnique({
        where: { id: envelope.documentEnvelopeId },
        select: {
          id: true,
          title: true,
          signerEmail: true,
          signerName: true,
          signingUrl: true,
          attorneyId: true,
          leadId: true,
          attorney: { select: { id: true, name: true, email: true } },
          lead: {
            select: {
              assessmentId: true,
              assessment: { select: { userId: true, user: { select: { email: true, firstName: true } } } },
            },
          },
        },
      })
    : null

  const attorneyId = bridge?.attorneyId || envelope.attorneyId
  const attorney = bridge?.attorney
    || (attorneyId
      ? await prisma.attorney.findUnique({
          where: { id: attorneyId },
          select: { id: true, name: true, email: true },
        })
      : null)
  const attorneyName = attorney?.name || 'Your attorney'
  const assessmentId = bridge?.lead?.assessmentId || envelope.assessmentId || null
  const userId = bridge?.lead?.assessment?.userId || null
  const plaintiff = envelope.recipients[0]
  const recipient =
    plaintiff?.email ||
    bridge?.signerEmail ||
    bridge?.lead?.assessment?.user?.email ||
    null
  const firstName =
    bridge?.lead?.assessment?.user?.firstName ||
    plaintiff?.name?.split(/\s+/)[0] ||
    bridge?.signerName?.split(/\s+/)[0] ||
    'there'
  const title = bridge?.title || envelope.title
  const tasksLink = '/dashboard?tab=tasks'
  const downloadUrl = bridge?.signingUrl || webUrl(tasksLink)
  const leadId = bridge?.leadId || envelope.leadId || null

  if (userId && channels.has('in_app')) {
    await notifyPlaintiffInApp({
      userId,
      recipientEmail: recipient,
      attorneyId: attorney?.id || attorneyId || undefined,
      assessmentId,
      eventType: 'signature_signed_copy_ready',
      subject: `Your signed copy is ready: ${title}`,
      body: `“${title}” has been sealed. Open the link to download your signed PDF and certificate.`,
      link: downloadUrl.startsWith('http') ? tasksLink : downloadUrl,
      payload: {
        leadId,
        signatureEnvelopeId: envelope.id,
        documentEnvelopeId: bridge?.id || null,
      },
    }).catch(() => undefined)
  }

  const { recordSignatureNotification } = await import('./signature-notification-outbox')

  if (assessmentId && channels.has('sms')) {
    const phone = await claimantPhoneForAssessment(assessmentId).catch(() => null)
    if (phone) {
      try {
        await sendSms(
          phone,
          `${attorneyName}: your signed copy of "${title}" is ready — ${downloadUrl} Reply STOP to opt out.`,
        )
        await recordSignatureNotification({
          envelopeId: envelope.id,
          channel: 'sms',
          kind: 'signed_copy_ready',
          recipientId: plaintiff?.id || null,
          status: 'sent',
          dedupeKey: `signed_copy_ready:${envelope.id}:sms`,
        })
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        logger.warn('Signed-copy-ready text failed', { assessmentId, error: message })
        await recordSignatureNotification({
          envelopeId: envelope.id,
          channel: 'sms',
          kind: 'signed_copy_ready',
          recipientId: plaintiff?.id || null,
          status: 'queued',
          error: message,
          dedupeKey: `signed_copy_ready:${envelope.id}:sms`,
        }).catch(() => undefined)
      }
    }
  }

  if (recipient && channels.has('email')) {
    try {
      await deliverDirectNotification({
        type: 'email',
        recipient,
        subject: `Your signed copy is ready: ${title}`,
        message: `Hi ${firstName},\n\n${attorneyName} — your signed copy of “${title}” is ready to download.\n\nUse the button below to reopen your signing link and download the sealed PDF and certificate of completion. You can also find it under Tasks on your ClearCaseIQ dashboard.\n\nBest regards,\n${attorneyName}`,
        cta: [
          { label: 'Download signed copy', url: downloadUrl },
          { label: 'View your tasks', url: webUrl(tasksLink) },
        ],
        userId,
        assessmentId,
        attorneyId: attorney?.id || attorneyId || null,
        role: 'plaintiff',
        replyTo: attorney?.email || null,
        fromName: attorney?.name || null,
        metadata: {
          eventType: 'signature_signed_copy_ready',
          signatureEnvelopeId: envelope.id,
          documentEnvelopeId: bridge?.id || null,
          leadId,
        },
      })
      await recordSignatureNotification({
        envelopeId: envelope.id,
        channel: 'email',
        kind: 'signed_copy_ready',
        recipientId: plaintiff?.id || null,
        status: 'sent',
        dedupeKey: `signed_copy_ready:${envelope.id}:email`,
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      logger.warn('Signed-copy-ready email failed', { envelopeId: envelope.id, error: message })
      await recordSignatureNotification({
        envelopeId: envelope.id,
        channel: 'email',
        kind: 'signed_copy_ready',
        recipientId: plaintiff?.id || null,
        status: 'queued',
        error: message,
        dedupeKey: `signed_copy_ready:${envelope.id}:email`,
      }).catch(() => undefined)
    }
  }

  if (leadId && (!opts?.channels || opts.channels.includes('in_app'))) {
    await emitCaseUpdatedForLead(leadId, 'signature_completed').catch(() => undefined)
  }
}

/** Outbox redelivery for a single signed_copy_ready channel. */
export async function redeliverSignedCopyReadyChannel(params: {
  envelopeId: string
  channel: 'email' | 'sms' | 'in_app'
}): Promise<void> {
  if (params.channel === 'in_app') {
    await notifyPlaintiffSignedCopyReady(params.envelopeId, { channels: ['in_app'] })
    return
  }
  await notifyPlaintiffSignedCopyReady(params.envelopeId, { channels: [params.channel] })
}
