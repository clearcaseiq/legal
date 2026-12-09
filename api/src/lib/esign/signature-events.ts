/**
 * Append-only ClearCaseIQ Sign audit events (FR-016 foundation).
 * Hash-chains each event to the previous one for the same envelope/tenant scope.
 */
import { createHash } from 'crypto'
import { prisma } from '../prisma'

export type SignatureEventType =
  | 'TEMPLATE_UPLOADED'
  | 'TEMPLATE_VALIDATED'
  | 'TEMPLATE_CREATED'
  | 'TEMPLATE_PUBLISHED'
  | 'TEMPLATE_VERSION_CREATED'
  | 'TEMPLATE_ARCHIVED'
  | 'TEMPLATE_DUPLICATED'
  | 'TEMPLATE_DEFAULT_SET'
  | string

function hashEventPayload(parts: Record<string, unknown>): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

export async function appendSignatureEvent(params: {
  eventType: SignatureEventType
  lawFirmId?: string | null
  envelopeId?: string | null
  actorType?: string | null
  actorId?: string | null
  recipientId?: string | null
  correlationId?: string | null
  documentVersion?: string | null
  documentHash?: string | null
  metadata?: Record<string, unknown> | null
}): Promise<{ id: string; eventHash: string }> {
  let previousEventHash: string | null = null
  if (params.envelopeId) {
    const prev = await prisma.signatureEvent.findFirst({
      where: { envelopeId: params.envelopeId },
      orderBy: { createdAt: 'desc' },
      select: { eventHash: true },
    })
    previousEventHash = prev?.eventHash || null
  } else if (params.lawFirmId) {
    const prev = await prisma.signatureEvent.findFirst({
      where: { lawFirmId: params.lawFirmId, envelopeId: null },
      orderBy: { createdAt: 'desc' },
      select: { eventHash: true },
    })
    previousEventHash = prev?.eventHash || null
  }

  const createdAt = new Date().toISOString()
  const eventHash = hashEventPayload({
    eventType: params.eventType,
    lawFirmId: params.lawFirmId || null,
    envelopeId: params.envelopeId || null,
    actorId: params.actorId || null,
    previousEventHash,
    documentHash: params.documentHash || null,
    createdAt,
    metadata: params.metadata || null,
  })

  const created = await prisma.signatureEvent.create({
    data: {
      eventType: params.eventType,
      lawFirmId: params.lawFirmId || null,
      envelopeId: params.envelopeId || null,
      actorType: params.actorType || null,
      actorId: params.actorId || null,
      recipientId: params.recipientId || null,
      correlationId: params.correlationId || null,
      documentVersion: params.documentVersion || null,
      documentHash: params.documentHash || null,
      previousEventHash,
      eventHash,
      metadataJson: params.metadata ? JSON.stringify(params.metadata) : null,
    },
    select: { id: true, eventHash: true },
  })
  return created
}
