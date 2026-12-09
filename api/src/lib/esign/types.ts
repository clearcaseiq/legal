/**
 * Provider-agnostic e-signature contract.
 *
 * Mirrors the CMS connector pattern (see ../cms/types.ts): one neutral
 * interface that Dropbox Sign, a self-hosted Documenso, or an eventual
 * in-house signer all implement. The rest of the app talks to
 * `ESignatureProvider` only, so swapping providers — or bringing signing
 * in-house later — never touches routes or UI.
 *
 * Envelope state is persisted on the `DocumentEnvelope` Prisma model; the
 * `status` column there is the source of truth for the "Documents & E-sign"
 * surface, replacing the old approach of inferring "retained" from lifecycle.
 */

import type { AbsoluteField } from './signature-fields'

export type ESignProviderId = 'dropbox_sign' | 'documenso' | 'clearcaseiq_sign' | 'internal'

export type EnvelopeStatus =
  | 'draft'
  | 'sent'
  | 'viewed'
  /** ClearCaseIQ Sign PDF seal in flight; not remindable. */
  | 'sealing'
  | 'signed'
  | 'declined'
  | 'voided'
  | 'expired'
  /** ClearCaseIQ Sign seal/finalization failed; not remindable. */
  | 'failed'

export type SignableDocumentType =
  | 'retainer'
  | 'hipaa_authorization'
  | 'police_report_authorization'
  | 'fee_agreement'
  | 'other'

export interface ESignProviderMeta {
  id: ESignProviderId
  label: string
  /** Whether the server has the credentials/config needed to use it. */
  configured: boolean
  /** True when the provider will sign a BAA (required for HIPAA authorizations). */
  hipaaCapable: boolean
  /** True when one envelope can carry several PDFs (`additionalFilePaths`). */
  multiDocument?: boolean
  /** Short note shown in the connect/settings UI. */
  notes?: string
  docsUrl?: string
}

/** Request to create + send a new signature envelope for a single signer. */
export interface CreateEnvelopeInput {
  documentType: SignableDocumentType
  title: string
  signerName: string
  signerEmail: string
  /** Second signer (the attorney), asked to sign only after the client has. */
  countersigner?: { name: string; email: string } | null
  /** Absolute path to the source PDF (rendered from a template) to be signed. */
  filePath: string
  /** Further PDFs signed in the same envelope. Only for `multiDocument` providers. */
  additionalFilePaths?: string[]
  /**
   * How signers' fields are located. `text_tags`: the PDF carries hidden tags
   * on its signature lines. `placed`: `placedFields` gives exact positions.
   * Unset: the provider decides, which for Dropbox Sign means a signature page
   * appended after the document.
   */
  fieldMode?: 'text_tags' | 'placed' | null
  placedFields?: AbsoluteField[]
  /** Let the signer decline this request (HIPAA must be refusable on its own). */
  allowDecline?: boolean
  /** Where to send the signer after completion (embedded/hosted flows). */
  redirectUrl?: string
  /** Opaque reference stored with the provider for idempotency + webhook match. */
  reference?: string
  /** Extra key/values surfaced to the provider (e.g. leadId, attorneyId). */
  metadata?: Record<string, string>
}

export interface CreateEnvelopeResult {
  externalEnvelopeId: string
  /** Embedded or hosted URL the signer uses; null for pure email flows. */
  signingUrl: string | null
  /** The countersigner's hosted signing URL, when the provider returns one. */
  countersignUrl?: string | null
  status: EnvelopeStatus
}

export interface EnvelopeStatusResult {
  status: EnvelopeStatus
  signedAt?: string | null
  auditTrailUrl?: string | null
  /** The client (first signer) has signed; the envelope may still await the countersigner. */
  clientSigned?: boolean
}

/** Normalized webhook event, mapped from a provider-specific payload. */
export interface ESignWebhookEvent {
  externalEnvelopeId: string
  status: EnvelopeStatus
  signedAt?: string | null
  /** One signer signed but the envelope is not complete (a countersigner is pending). */
  clientSigned?: boolean
  /** The raw provider event type, for logging/debugging. */
  rawType?: string
  /** Provider event id / hash used to dedupe retries. */
  idempotencyKey?: string
}

export interface ESignatureProvider {
  readonly id: ESignProviderId
  readonly label: string

  meta(): ESignProviderMeta

  /** Create + send an envelope. Returns the provider id to persist. */
  createEnvelope(input: CreateEnvelopeInput): Promise<CreateEnvelopeResult>

  /** Poll current status (fallback when webhooks are unavailable). */
  getStatus(externalEnvelopeId: string): Promise<EnvelopeStatusResult>

  /** Download the fully-executed PDF once status is `signed`. */
  downloadSigned(externalEnvelopeId: string): Promise<Buffer>

  /**
   * Cancel/void an in-flight envelope so it can no longer be signed. Optional:
   * providers that don't support cancellation omit it (routes surface a clear
   * "not supported" error).
   */
  voidEnvelope?(externalEnvelopeId: string): Promise<void>

  /** Re-send the signing email to nudge a signer who hasn't completed. Optional. */
  sendReminder?(externalEnvelopeId: string): Promise<void>

  /**
   * Correct the signer's email (and optionally name) on an in-flight envelope
   * and re-send. Optional. Used when a request went to the wrong address.
   */
  updateSignerEmail?(externalEnvelopeId: string, email: string, name?: string): Promise<void>

  /**
   * Verify + normalize an inbound webhook. Returns null when the payload is
   * not a recognized/relevant event. Implementations MUST verify the provider
   * signature before trusting the body.
   */
  parseWebhook(rawBody: string, headers: Record<string, string>): ESignWebhookEvent | null

  /**
   * Optional provider-specific acknowledgement body the webhook endpoint must
   * echo back verbatim (e.g. Dropbox Sign requires "Hello API Event Received").
   * Return undefined to send the default JSON ack.
   */
  webhookAck?(): string
}

export class ESignNotConfiguredError extends Error {
  /** Provider that was attempted, kept separate so logs stay specific. */
  readonly provider: string

  constructor(provider: string) {
    super(
      provider === 'clearcaseiq_sign'
        ? 'ClearCaseIQ Sign is not enabled for this firm yet. A firm admin can enable it under Admin → Feature toggles ' +
            '(or Firm Settings), or connect Dropbox Sign / Documenso under Firm Settings → Integrations.'
        : 'E-signature is not set up yet. A firm admin can connect Dropbox Sign or Documenso ' +
            'under Firm Settings → Integrations, or you can download the document and send it manually.',
    )
    this.name = 'ESignNotConfiguredError'
    this.provider = provider
  }
}

export class ESignNotImplementedError extends Error {
  constructor(provider: string, method: string) {
    super(`E-signature provider "${provider}" has not implemented ${method}() yet`)
    this.name = 'ESignNotImplementedError'
  }
}
