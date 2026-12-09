/**
 * Bridge ClearCaseIQ Sign envelopes ↔ legacy DocumentEnvelope rows.
 *
 * Existing attorney/plaintiff Documents & E-sign UIs read DocumentEnvelope.
 * ClearCaseIQ Sign persists rich state on signature_* tables and mirrors a
 * compatibility projection here so dual-run with Dropbox does not break UI.
 */
import { prisma } from '../prisma'

export type BridgeEnvelopeStatus =
  | 'draft'
  | 'sent'
  | 'viewed'
  | /** ClearCaseIQ Sign PDF seal in flight — not remindable / not open for countersign. */
    'sealing'
  | 'signed'
  | 'declined'
  | 'voided'
  | 'expired'
  | 'failed'

/** Map ClearCaseIQ Sign envelope states onto DocumentEnvelope.status values. */
export function toDocumentEnvelopeStatus(signStatus: string): BridgeEnvelopeStatus {
  switch (String(signStatus || '').toUpperCase()) {
    case 'DRAFT':
      return 'draft'
    case 'SENT':
    case 'IN_PROGRESS':
      return 'sent'
    case 'FINALIZING':
      return 'sealing'
    case 'COMPLETED':
      return 'signed'
    case 'DECLINED':
      return 'declined'
    case 'VOIDED':
      return 'voided'
    case 'EXPIRED':
      return 'expired'
    case 'FINALIZATION_FAILED':
      return 'failed'
    default:
      return 'draft'
  }
}

const OPENED_RECIPIENT_STATUSES = new Set(['VIEWED', 'CONSENTED', 'SIGNED'])

/**
 * Dropbox/Documenso project first-open as DocumentEnvelope `viewed`.
 * SignatureEnvelope stays SENT/IN_PROGRESS, so enrich the bridge mapping when
 * any recipient has opened or progressed past pending/notified.
 */
export function resolveBridgedViewStatus(
  signStatus: string,
  recipients: Array<{ status?: string | null; viewedAt?: Date | string | null }> = [],
): BridgeEnvelopeStatus {
  const base = toDocumentEnvelopeStatus(signStatus)
  if (base !== 'sent') return base
  const opened = recipients.some((r) => {
    if (r.viewedAt) return true
    return OPENED_RECIPIENT_STATUSES.has(String(r.status || '').toUpperCase())
  })
  return opened ? 'viewed' : base
}

export interface UpsertBridgeDocumentEnvelopeInput {
  /** Existing DocumentEnvelope id to update; omit to create. */
  documentEnvelopeId?: string | null
  leadId: string
  attorneyId: string
  documentType: string
  title: string
  signerName: string
  signerEmail: string
  externalEnvelopeId: string
  signingUrl?: string | null
  status: string
  templateId?: string | null
  sourceFilePath?: string | null
  sourceSha256?: string | null
  countersignerName?: string | null
  countersignerEmail?: string | null
  fieldValues?: Record<string, unknown> | null
  expiresAt?: Date | string | null
}

/**
 * Create or update the DocumentEnvelope projection for a ClearCaseIQ Sign send.
 * Returns the DocumentEnvelope id to store on SignatureEnvelope.documentEnvelopeId.
 */
export async function upsertBridgeDocumentEnvelope(
  input: UpsertBridgeDocumentEnvelopeInput,
): Promise<{ documentEnvelopeId: string }> {
  const status = toDocumentEnvelopeStatus(input.status)
  const data = {
    leadId: input.leadId,
    attorneyId: input.attorneyId,
    documentType: input.documentType,
    title: input.title,
    signerName: input.signerName,
    signerEmail: input.signerEmail,
    provider: 'clearcaseiq_sign',
    externalEnvelopeId: input.externalEnvelopeId,
    signingUrl: input.signingUrl ?? null,
    status,
    templateId: input.templateId ?? null,
    sourceFilePath: input.sourceFilePath ?? null,
    sourceSha256: input.sourceSha256 ?? null,
    countersignerName: input.countersignerName ?? null,
    countersignerEmail: input.countersignerEmail ?? null,
    fieldValues: input.fieldValues ? JSON.stringify(input.fieldValues) : null,
    ...(input.expiresAt ? { expiresAt: new Date(input.expiresAt) } : {}),
    ...(status === 'sent' ? { sentAt: new Date() } : {}),
    ...(status === 'signed' ? { signedAt: new Date() } : {}),
    ...(status === 'declined' ? { declinedAt: new Date() } : {}),
  }

  if (input.documentEnvelopeId) {
    const updated = await prisma.documentEnvelope.update({
      where: { id: input.documentEnvelopeId },
      data,
      select: { id: true },
    })
    return { documentEnvelopeId: updated.id }
  }

  const created = await prisma.documentEnvelope.create({
    data,
    select: { id: true },
  })
  return { documentEnvelopeId: created.id }
}

/** Link SignatureEnvelope.documentEnvelopeId after bridge upsert (A7+). */
export async function linkSignatureEnvelopeBridge(
  signatureEnvelopeId: string,
  documentEnvelopeId: string,
): Promise<void> {
  await prisma.signatureEnvelope.update({
    where: { id: signatureEnvelopeId },
    data: { documentEnvelopeId },
  })
}
