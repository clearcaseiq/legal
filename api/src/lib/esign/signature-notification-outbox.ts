/**
 * Lightweight SignatureNotification outbox helpers.
 * Records send/remind/lifecycle attempts for audit + optional queued retries.
 */
import { prisma } from '../prisma'
import { logger } from '../logger'

export async function recordSignatureNotification(params: {
  envelopeId: string
  channel: 'email' | 'sms' | 'in_app'
  kind: string
  recipientId?: string | null
  dedupeKey?: string | null
  status?: 'queued' | 'sent' | 'failed' | 'deduped'
  providerRef?: string | null
  error?: string | null
}): Promise<void> {
  const status = params.status || 'sent'
  const dedupeKey =
    params.dedupeKey ||
    `${params.kind}:${params.envelopeId}:${params.channel}:${new Date().toISOString().slice(0, 13)}`
  try {
    await prisma.signatureNotification.create({
      data: {
        envelopeId: params.envelopeId,
        recipientId: params.recipientId || null,
        channel: params.channel,
        kind: params.kind,
        status,
        dedupeKey,
        providerRef: params.providerRef || null,
        error: params.error || null,
        attemptCount: 1,
        sentAt: status === 'sent' ? new Date() : null,
        nextAttemptAt: status === 'queued' ? new Date(Date.now() + 60_000) : null,
      },
    })
  } catch (err: any) {
    if (err?.code === 'P2002') {
      await prisma.signatureNotification
        .update({
          where: { dedupeKey },
          data: {
            status: status === 'failed' ? 'failed' : 'deduped',
            attemptCount: { increment: 1 },
            error: params.error || undefined,
          },
        })
        .catch(() => undefined)
      return
    }
    logger.warn('Failed to record signature notification', {
      envelopeId: params.envelopeId,
      kind: params.kind,
      error: err instanceof Error ? err.message : String(err),
    })
  }
}

/** Resolve SignatureEnvelope id from a DocumentEnvelope bridge id. */
export async function signatureEnvelopeIdForBridge(documentEnvelopeId: string): Promise<string | null> {
  const row = await prisma.signatureEnvelope.findFirst({
    where: { documentEnvelopeId },
    select: { id: true },
  })
  return row?.id || null
}

export async function recordBridgeSignatureNotification(params: {
  documentEnvelopeId: string
  channel: 'email' | 'sms' | 'in_app'
  kind: string
  status?: 'queued' | 'sent' | 'failed' | 'deduped'
  error?: string | null
  providerRef?: string | null
  dedupeKey?: string | null
}): Promise<void> {
  const envelopeId = await signatureEnvelopeIdForBridge(params.documentEnvelopeId)
  if (!envelopeId) return
  await recordSignatureNotification({
    envelopeId,
    channel: params.channel,
    kind: params.kind,
    status: params.status,
    error: params.error,
    providerRef: params.providerRef,
    dedupeKey: params.dedupeKey,
  })
}

const QUEUED_MAX_ATTEMPTS = 5

/**
 * Drain queued SignatureNotification rows. Currently re-dispatches:
 * - kind=sent → notifyPlaintiffSignatureRequested
 * - kind=countersign_needed → notifyCountersignerClientSigned
 * - kind=reminder → provider email reminder or SMS textEnvelopeToClient
 * - kind=signed_copy_ready → notifyPlaintiffSignedCopyReady
 * - kind=voided|expired|finalization_failed → redeliverSignLifecycleChannel
 * - kind=completed|declined → redeliverAuthorizationOutcomeChannel
 * Other kinds are marked failed (no worker yet).
 */
export async function processQueuedSignatureNotifications(limit = 20): Promise<{
  scanned: number
  sent: number
  failed: number
}> {
  const due = await prisma.signatureNotification.findMany({
    where: {
      status: 'queued',
      OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: new Date() } }],
    },
    orderBy: { createdAt: 'asc' },
    take: limit,
    include: {
      envelope: {
        select: {
          id: true,
          documentEnvelopeId: true,
          lawFirmId: true,
          leadId: true,
          assessmentId: true,
          status: true,
        },
      },
    },
  })

  let sent = 0
  let failed = 0
  for (const row of due) {
    const bridgeId = row.envelope.documentEnvelopeId
    try {
      if (row.kind === 'signed_copy_ready') {
        const { redeliverSignedCopyReadyChannel } = await import('./signature-request-notify')
        await redeliverSignedCopyReadyChannel({
          envelopeId: row.envelope.id,
          channel: (row.channel as 'email' | 'sms' | 'in_app') || 'email',
        })
      } else if (
        row.kind === 'voided' ||
        row.kind === 'expired' ||
        row.kind === 'finalization_failed'
      ) {
        const { redeliverSignLifecycleChannel } = await import('./sign-envelope-service')
        await redeliverSignLifecycleChannel({
          envelopeId: row.envelope.id,
          kind: row.kind,
          channel: row.channel as 'email' | 'sms' | 'in_app',
          dedupeKey: row.dedupeKey,
        })
      } else if (row.kind === 'completed' || row.kind === 'declined') {
        const { redeliverAuthorizationOutcomeChannel } = await import('./sign-envelope-service')
        await redeliverAuthorizationOutcomeChannel({
          envelopeId: row.envelope.id,
          kind: row.kind,
        })
      } else if (!bridgeId) {
        throw new Error('No bridged DocumentEnvelope')
      } else if (row.kind === 'sent') {
        const { notifyPlaintiffSignatureRequested } = await import('./signature-request-notify')
        await notifyPlaintiffSignatureRequested([bridgeId])
      } else if (row.kind === 'countersign_needed') {
        const { notifyCountersignerClientSigned } = await import('./countersign')
        await notifyCountersignerClientSigned(bridgeId)
      } else if (row.kind === 'reminder') {
        await dispatchQueuedReminder(row)
      } else {
        throw new Error(`No processor for kind "${row.kind}"`)
      }
      await prisma.signatureNotification.update({
        where: { id: row.id },
        data: { status: 'sent', sentAt: new Date(), error: null, attemptCount: { increment: 1 } },
      })
      sent += 1
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      const attempts = row.attemptCount + 1
      const giveUp = attempts >= QUEUED_MAX_ATTEMPTS
      const backoffMs = Math.min(60_000 * 2 ** Math.max(attempts - 1, 0), 6 * 60 * 60 * 1000)
      await prisma.signatureNotification.update({
        where: { id: row.id },
        data: {
          status: giveUp ? 'failed' : 'queued',
          error: message,
          attemptCount: attempts,
          nextAttemptAt: giveUp ? null : new Date(Date.now() + backoffMs),
        },
      })
      failed += 1
      logger.warn('Queued signature notification failed', {
        id: row.id,
        kind: row.kind,
        attempts,
        giveUp,
        error: message,
      })
    }
  }
  return { scanned: due.length, sent, failed }
}

async function dispatchQueuedReminder(row: {
  channel: string
  envelope: {
    id: string
    documentEnvelopeId: string | null
    lawFirmId: string
    leadId: string | null
    assessmentId: string | null
    status: string
  }
}): Promise<void> {
  const bridgeId = row.envelope.documentEnvelopeId
  if (!bridgeId) throw new Error('No bridged DocumentEnvelope')
  const open = new Set(['DRAFT', 'SENT', 'IN_PROGRESS', 'FINALIZING'])
  if (!open.has(row.envelope.status)) {
    throw new Error(`Cannot remind on an envelope that is "${row.envelope.status}"`)
  }
  const bridge = await prisma.documentEnvelope.findUnique({
    where: { id: bridgeId },
    select: { externalEnvelopeId: true, provider: true, leadId: true },
  })
  if (!bridge?.externalEnvelopeId) throw new Error('Envelope has not been sent yet')

  if (row.channel === 'sms') {
    const leadId = row.envelope.leadId || bridge.leadId
    const assessmentId =
      row.envelope.assessmentId ||
      (
        await prisma.leadSubmission.findUnique({
          where: { id: leadId || '__none__' },
          select: { assessmentId: true },
        })
      )?.assessmentId
    if (!leadId || !assessmentId) throw new Error('Cannot text-remind without a linked case')
    const firm = await prisma.lawFirm.findUnique({
      where: { id: row.envelope.lawFirmId },
      select: { name: true },
    })
    const { textEnvelopeToClient } = await import('../client-packet')
    const result = await textEnvelopeToClient({
      leadId,
      assessmentId,
      envelopeId: bridgeId,
      attorney: { id: '', name: null, email: null },
      firmName: firm?.name || null,
      reminder: true,
    })
    if (!result.ok) throw new Error(result.error || 'Text reminder failed')
    return
  }

  const { getESignatureProvider } = await import('./index')
  const provider = getESignatureProvider(bridge.provider || 'clearcaseiq_sign')
  if (!provider.sendReminder) throw new Error(`Provider "${provider.id}" does not support reminders`)
  await provider.sendReminder(bridge.externalEnvelopeId)
}

export async function runSignatureNotificationSweep(limit = 20) {
  return processQueuedSignatureNotifications(limit)
}

/** Requeue a failed outbox row for the next sweep (admin ops health). */
export async function requeueFailedSignatureNotification(notificationId: string): Promise<{
  ok: true
  id: string
  kind: string
}> {
  const row = await prisma.signatureNotification.findUnique({
    where: { id: notificationId },
    select: { id: true, status: true, kind: true },
  })
  if (!row) throw new Error('Notification not found')
  if (row.status !== 'failed') {
    throw new Error(`Cannot requeue a notification that is "${row.status}"`)
  }
  await prisma.signatureNotification.update({
    where: { id: row.id },
    data: {
      status: 'queued',
      nextAttemptAt: new Date(),
      error: null,
      attemptCount: 0,
    },
  })
  return { ok: true, id: row.id, kind: row.kind }
}
