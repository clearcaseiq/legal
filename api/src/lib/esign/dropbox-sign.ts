/**
 * Dropbox Sign (formerly HelloSign) adapter.
 *
 * ClearCaseIQ Sign is the platform default. Dropbox remains available when a
 * firm connects its own API key (BYO) or when the host still has
 * DROPBOX_SIGN_API_KEY set. Uses the v3 REST API with HTTP Basic auth (API key
 * as the username, empty password).
 *
 * Docs: https://developers.hellosign.com/api/reference/
 */
import { AsyncLocalStorage } from 'async_hooks'
import { readFile } from 'fs/promises'
import { basename } from 'path'
import crypto from 'crypto'
import { logger } from '../logger'
import {
  ESignNotConfiguredError,
  type CreateEnvelopeInput,
  type CreateEnvelopeResult,
  type EnvelopeStatus,
  type EnvelopeStatusResult,
  type ESignProviderMeta,
  type ESignWebhookEvent,
  type ESignatureProvider,
} from './types'

const API_BASE = 'https://api.hellosign.com/v3'

type DropboxKeyContext = {
  /** Single key for outbound API calls (create / poll / void / remind). */
  apiKey?: string
  /** Candidate keys for webhook HMAC verification (platform + firm keys). */
  candidates?: string[]
}

const dropboxKeyStore = new AsyncLocalStorage<DropboxKeyContext>()

/** Run Dropbox Sign API work under a specific API key (firm BYO or resolved). */
export function withDropboxApiKey<T>(apiKey: string, fn: () => Promise<T> | T): Promise<T> {
  return Promise.resolve(dropboxKeyStore.run({ apiKey }, fn))
}

/** Try multiple API keys when verifying an inbound Dropbox Sign webhook HMAC. */
export function withDropboxApiKeyCandidates<T>(
  candidates: string[],
  fn: () => Promise<T> | T,
): Promise<T> {
  return Promise.resolve(dropboxKeyStore.run({ candidates }, fn))
}

function apiKey(): string | null {
  const ctx = dropboxKeyStore.getStore()
  if (ctx?.apiKey) return ctx.apiKey
  return process.env.DROPBOX_SIGN_API_KEY || null
}

function hmacCandidateKeys(): string[] {
  const ctx = dropboxKeyStore.getStore()
  if (ctx?.candidates?.length) return ctx.candidates
  if (ctx?.apiKey) return [ctx.apiKey]
  const env = process.env.DROPBOX_SIGN_API_KEY
  return env ? [env] : []
}

function configured(): boolean {
  return Boolean(apiKey())
}

function authHeader(): string {
  return `Basic ${Buffer.from(`${apiKey()}:`).toString('base64')}`
}

/** Validate a firm-supplied API key against Dropbox Sign before storing it. */
export async function verifyDropboxSignApiKey(
  key: string,
): Promise<{ email: string | null; accountId: string | null }> {
  const res = await fetch(`${API_BASE}/account`, {
    headers: { Authorization: `Basic ${Buffer.from(`${key}:`).toString('base64')}` },
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(
      res.status === 401 || res.status === 403
        ? 'Invalid Dropbox Sign API key'
        : `Dropbox Sign account check failed (${res.status}): ${text.slice(0, 200)}`,
    )
  }
  const data = (await res.json()) as {
    account?: { account_id?: number | string; email_address?: string }
  }
  return {
    email: data.account?.email_address || null,
    accountId: data.account?.account_id != null ? String(data.account.account_id) : null,
  }
}

function isTestMode(): boolean {
  // Explicit override wins so you can send test_mode requests even in a
  // production build (e.g. verifying the flow on EC2 without a paid API plan),
  // or force live sends in a non-prod build. Falls back to NODE_ENV otherwise.
  const override = process.env.DROPBOX_SIGN_TEST_MODE
  if (override != null && override.trim() !== '') {
    return /^(1|true|yes|on)$/i.test(override.trim())
  }
  return process.env.NODE_ENV !== 'production'
}

/**
 * Who Dropbox Sign names as the sender is not something this adapter can set.
 *
 * Claimants see the API key holder's own profile — "Sridhar Reddy" and their
 * personal mailbox — in the From line, the "X has requested a signature" line
 * and the audit trail. This file used to send `custom_requester_name` and
 * `custom_requester_email_address` to fix that. Neither exists: they appear
 * nowhere in the Dropbox Sign API, `requester_email_address` is a field on the
 * *response*, and the send endpoint ignores anything it does not recognise. So
 * the code claimed to brand the mail while changing nothing, and the retry it
 * carried for a rejection that could never arrive made it look deliberate.
 *
 * The sender identity is a property of the account the API key belongs to, and
 * the fixes are all outside this codebase:
 *
 *   - rename that account's profile to the product and give it a generic
 *     mailbox (the approach Dropbox Sign itself recommends), or
 *   - set a From address under account-level Branding, on a Standard or
 *     Premium API plan, or
 *   - move to Embedded Requesting or OAuth, where `requester_email_address` on
 *     an unclaimed draft does select a sender — and only one already on the
 *     team.
 */

/** Fetch the raw signature_request object (used by remind/update helpers). */
async function fetchSignatureRequest(externalEnvelopeId: string): Promise<{
  signatures?: { signature_id?: string; signer_email_address?: string; status_code?: string }[]
} | null> {
  const res = await fetch(`${API_BASE}/signature_request/${externalEnvelopeId}`, {
    headers: { Authorization: authHeader() },
  })
  if (!res.ok) return null
  const data = (await res.json()) as { signature_request?: { signatures?: { signature_id?: string; signer_email_address?: string; status_code?: string }[] } }
  return data.signature_request ?? null
}

/** The email of the (first, still-pending) signer on a request. */
async function firstSignerEmail(externalEnvelopeId: string): Promise<string | null> {
  const sr = await fetchSignatureRequest(externalEnvelopeId)
  const sigs = sr?.signatures ?? []
  const pending = sigs.find((s) => s.status_code !== 'signed') ?? sigs[0]
  return pending?.signer_email_address ?? null
}

/** The signature_id of the first signer (required to correct their email). */
async function firstSignatureId(externalEnvelopeId: string): Promise<string | null> {
  const sr = await fetchSignatureRequest(externalEnvelopeId)
  return sr?.signatures?.[0]?.signature_id ?? null
}

/** Map a Dropbox Sign per-signature status_code to our neutral status. */
function statusFromSignatureCode(code: string | undefined): EnvelopeStatus {
  switch (code) {
    case 'signed':
      return 'signed'
    case 'declined':
      return 'declined'
    case 'awaiting_signature':
    case 'on_hold':
      return 'sent'
    default:
      return 'sent'
  }
}

/** Map a Dropbox Sign callback event_type to our neutral status (or null). */
function statusFromEventType(eventType: string): EnvelopeStatus | null {
  switch (eventType) {
    case 'signature_request_sent':
      return 'sent'
    case 'signature_request_viewed':
      return 'viewed'
    case 'signature_request_signed':
    case 'signature_request_all_signed':
      return 'signed'
    case 'signature_request_declined':
      return 'declined'
    case 'signature_request_canceled':
      return 'voided'
    // Field problems (a tag naming a signer the request lacks, a field off the
    // page) are reported after the send was accepted. The request will never
    // be signable, so it must not sit as "sent".
    case 'signature_request_invalid':
      return 'voided'
    case 'signature_request_expired':
      return 'expired'
    default:
      return null // callback_test and everything else: ack but no state change
  }
}

/**
 * Extract a named field from a raw webhook body. Dropbox Sign posts the event
 * as multipart/form-data with a single `json` field, but also tolerate
 * urlencoded and bare-JSON delivery.
 */
function readField(rawBody: string, contentType: string, field: string): string | null {
  const ct = (contentType || '').toLowerCase()
  if (ct.includes('application/json')) return rawBody
  if (ct.includes('x-www-form-urlencoded')) return new URLSearchParams(rawBody).get(field)

  const boundaryMatch = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(ct)
  const boundary = boundaryMatch ? (boundaryMatch[1] || boundaryMatch[2]).trim() : null
  if (boundary) {
    for (const part of rawBody.split(`--${boundary}`)) {
      if (!new RegExp(`name="${field}"`).test(part)) continue
      const sep = part.indexOf('\r\n\r\n')
      if (sep === -1) continue
      return part.slice(sep + 4).replace(/\r\n--\s*$/, '').replace(/\r\n$/, '').trim()
    }
    return null
  }
  // Last resort: looks like a JSON object.
  return rawBody.trim().startsWith('{') ? rawBody : null
}

export const dropboxSignProvider: ESignatureProvider = {
  id: 'dropbox_sign',
  label: 'Dropbox Sign',

  meta(): ESignProviderMeta {
    return {
      id: 'dropbox_sign',
      label: 'Dropbox Sign',
      configured: configured(),
      hipaaCapable: true,
      multiDocument: true,
      notes:
        "Optional. Connect your firm's Dropbox Sign API key on Integrations so envelopes bill to your Dropbox account. ClearCaseIQ Sign remains the default.",
      docsUrl: 'https://developers.hellosign.com/api/reference/',
    }
  },

  async createEnvelope(input: CreateEnvelopeInput): Promise<CreateEnvelopeResult> {
    if (!configured()) throw new ESignNotConfiguredError('dropbox_sign')

    const fileBuf = await readFile(input.filePath)
    const form = new FormData()
    form.append('title', input.title)
    form.append('subject', input.title)
    form.append('signers[0][name]', input.signerName)
    form.append('signers[0][email_address]', input.signerEmail)
    form.append('signers[0][order]', '0')
    if (input.countersigner) {
      form.append('signers[1][name]', input.countersigner.name)
      form.append('signers[1][email_address]', input.countersigner.email)
      form.append('signers[1][order]', '1')
    }
    form.append(
      'file[0]',
      new Blob([new Uint8Array(fileBuf)], { type: 'application/pdf' }),
      basename(input.filePath)
    )
    let fileIndex = 1
    for (const extraPath of input.additionalFilePaths ?? []) {
      const extraBuf = await readFile(extraPath)
      form.append(
        `file[${fileIndex++}]`,
        new Blob([new Uint8Array(extraBuf)], { type: 'application/pdf' }),
        basename(extraPath)
      )
    }
    if (input.fieldMode === 'text_tags') {
      form.append('use_text_tags', '1')
    } else if (input.fieldMode === 'placed' && input.placedFields?.length) {
      form.append(
        'form_fields_per_document',
        JSON.stringify(
          input.placedFields.map((field) => ({
            document_index: 0,
            api_id: field.id,
            name: field.label || '',
            type: field.type,
            x: field.x,
            y: field.y,
            width: field.width,
            height: field.height,
            required: field.required,
            signer: field.signer,
            page: field.page,
          })),
        ),
      )
    }
    if (input.allowDecline) form.append('allow_decline', '1')
    if (input.reference) form.append('metadata[reference]', input.reference)
    for (const [k, v] of Object.entries(input.metadata ?? {})) {
      form.append(`metadata[${k}]`, v)
    }
    if (isTestMode()) form.append('test_mode', '1')

    const res = await fetch(`${API_BASE}/signature_request/send`, {
      method: 'POST',
      headers: { Authorization: authHeader() },
      body: form,
    })
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      throw new Error(`Dropbox Sign send failed (${res.status}): ${text.slice(0, 500)}`)
    }

    const data = (await res.json()) as {
      signature_request?: { signature_request_id?: string }
    }
    const externalEnvelopeId = data.signature_request?.signature_request_id
    if (!externalEnvelopeId) {
      throw new Error('Dropbox Sign send returned no signature_request_id')
    }

    // Email flow: the signer receives a link by email, so no embedded URL here.
    return { externalEnvelopeId, signingUrl: null, status: 'sent' }
  },

  async getStatus(externalEnvelopeId: string): Promise<EnvelopeStatusResult> {
    if (!configured()) throw new ESignNotConfiguredError('dropbox_sign')

    const res = await fetch(`${API_BASE}/signature_request/${externalEnvelopeId}`, {
      headers: { Authorization: authHeader() },
    })
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      throw new Error(`Dropbox Sign get failed (${res.status}): ${text.slice(0, 500)}`)
    }

    const data = (await res.json()) as {
      signature_request?: {
        is_complete?: boolean
        files_url?: string
        signatures?: { status_code?: string; signed_at?: number | null }[]
      }
    }
    const sr = data.signature_request
    const sig = sr?.signatures?.[0]
    // With a countersigner, the client's signature alone doesn't complete the request.
    const clientSigned = sig?.status_code === 'signed'
    const status: EnvelopeStatus = sr?.is_complete
      ? 'signed'
      : clientSigned
        ? 'viewed'
        : statusFromSignatureCode(sig?.status_code)
    const lastSignedAt = Math.max(0, ...(sr?.signatures ?? []).map((s) => Number(s.signed_at) || 0))
    return {
      status,
      signedAt: sr?.is_complete && lastSignedAt ? new Date(lastSignedAt * 1000).toISOString() : null,
      auditTrailUrl: sr?.files_url ?? null,
      clientSigned,
    }
  },

  async downloadSigned(externalEnvelopeId: string): Promise<Buffer> {
    if (!configured()) throw new ESignNotConfiguredError('dropbox_sign')

    const res = await fetch(
      `${API_BASE}/signature_request/files/${externalEnvelopeId}?file_type=pdf`,
      { headers: { Authorization: authHeader() } }
    )
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      throw new Error(`Dropbox Sign file download failed (${res.status}): ${text.slice(0, 300)}`)
    }
    return Buffer.from(await res.arrayBuffer())
  },

  async voidEnvelope(externalEnvelopeId: string): Promise<void> {
    if (!configured()) throw new ESignNotConfiguredError('dropbox_sign')

    // Cancel returns 200 with an empty body; there's no JSON to parse.
    const res = await fetch(`${API_BASE}/signature_request/cancel/${externalEnvelopeId}`, {
      method: 'POST',
      headers: { Authorization: authHeader() },
    })
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      throw new Error(`Dropbox Sign cancel failed (${res.status}): ${text.slice(0, 300)}`)
    }
  },

  async sendReminder(externalEnvelopeId: string): Promise<void> {
    if (!configured()) throw new ESignNotConfiguredError('dropbox_sign')

    // A reminder is scoped to a signer email, so look up the current signer.
    const email = await firstSignerEmail(externalEnvelopeId)
    if (!email) throw new Error('Dropbox Sign reminder failed: no signer email on record')

    const form = new FormData()
    form.append('email_address', email)
    const res = await fetch(`${API_BASE}/signature_request/remind/${externalEnvelopeId}`, {
      method: 'POST',
      headers: { Authorization: authHeader() },
      body: form,
    })
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      throw new Error(`Dropbox Sign reminder failed (${res.status}): ${text.slice(0, 300)}`)
    }
  },

  async updateSignerEmail(externalEnvelopeId: string, email: string, name?: string): Promise<void> {
    if (!configured()) throw new ESignNotConfiguredError('dropbox_sign')

    const signatureId = await firstSignatureId(externalEnvelopeId)
    if (!signatureId) throw new Error('Dropbox Sign update failed: no signature id on record')

    const form = new FormData()
    form.append('signature_id', signatureId)
    form.append('email_address', email)
    if (name) form.append('name', name)
    const res = await fetch(`${API_BASE}/signature_request/update/${externalEnvelopeId}`, {
      method: 'POST',
      headers: { Authorization: authHeader() },
      body: form,
    })
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      throw new Error(`Dropbox Sign update failed (${res.status}): ${text.slice(0, 300)}`)
    }
  },

  parseWebhook(rawBody: string, headers: Record<string, string>): ESignWebhookEvent | null {
    const keys = hmacCandidateKeys()
    if (keys.length === 0) return null

    const jsonStr = readField(rawBody, headers['content-type'] || '', 'json')
    if (!jsonStr) return null

    let payload: {
      event?: { event_time?: string; event_type?: string; event_hash?: string }
      signature_request?: { signature_request_id?: string; is_complete?: boolean }
    }
    try {
      payload = JSON.parse(jsonStr)
    } catch {
      return null
    }

    const ev = payload.event
    if (!ev?.event_time || !ev.event_type || !ev.event_hash) return null

    // Verify authenticity: HMAC-SHA256(key = api key, msg = event_time + event_type).
    // Try platform + firm BYO keys so multi-tenant webhooks verify correctly.
    const matched = keys.some((key) => {
      const expected = crypto
        .createHmac('sha256', key)
        .update(`${ev.event_time}${ev.event_type}`)
        .digest('hex')
      return expected === ev.event_hash
    })
    if (!matched) {
      logger.warn('Dropbox Sign webhook failed HMAC verification', { eventType: ev.event_type })
      return null
    }

    let status = statusFromEventType(ev.event_type)
    const externalEnvelopeId = payload.signature_request?.signature_request_id
    if (!status || !externalEnvelopeId) return null
    if (ev.event_type === 'signature_request_invalid') {
      logger.error('Dropbox Sign rejected a sent request as invalid (check its signature fields)', {
        externalEnvelopeId,
      })
    }

    // signature_request_signed fires per signer. Until all have signed (the
    // attorney countersigns after the client), it only records the client's part;
    // signature_request_all_signed completes the envelope.
    const partial =
      ev.event_type === 'signature_request_signed' && payload.signature_request?.is_complete === false
    if (partial) status = 'viewed'

    return {
      externalEnvelopeId,
      status,
      signedAt: status === 'signed' ? new Date(Number(ev.event_time) * 1000).toISOString() : null,
      clientSigned: partial || status === 'signed' ? true : undefined,
      rawType: ev.event_type,
      idempotencyKey: `dropbox_sign:${ev.event_hash}`,
    }
  },

  webhookAck(): string {
    return 'Hello API Event Received'
  },
}

export { API_BASE as DROPBOX_SIGN_API_BASE }
