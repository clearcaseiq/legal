import {
  DeliveryPolicyError,
  type DeliveryProvider,
  type DeliveryProviderMeta,
  type DeliveryRequest,
  type DeliveryResult,
} from './types'

const manualProvider: DeliveryProvider = {
  id: 'manual',
  meta: () => ({
    id: 'manual',
    label: 'Manual download and send',
    capabilities: ['fax', 'certified_mail', 'tracked_email', 'records_retrieval'],
    // Nothing is transmitted to a third party by this adapter.
    hipaaCapable: true,
    configured: true,
    automated: false,
    notes: 'Creates a tracked handoff while the user downloads and sends the document.',
  }),
  async submit(): Promise<DeliveryResult> {
    return { status: 'awaiting_manual', providerStatus: 'manual_handoff' }
  },
  verifyWebhook: () => null,
}

/**
 * Deterministic, network-free adapter for focused tests and gated QA. Payload
 * `mockFailures` makes the first N attempts fail; no external vendor is called.
 */
const deterministicMockProvider: DeliveryProvider = {
  id: 'deterministic_mock',
  meta: () => ({
    id: 'deterministic_mock',
    label: 'Deterministic mock (test only)',
    capabilities: ['fax', 'certified_mail', 'tracked_email', 'records_retrieval'],
    hipaaCapable: false,
    configured: process.env.NODE_ENV === 'test' || process.env.DELIVERY_MOCK_CONFIGURED === 'true',
    automated: true,
    notes: 'Network-free QA adapter. It must still be enabled by firm feature flags.',
  }),
  async submit(request: DeliveryRequest): Promise<DeliveryResult> {
    const failures = Math.max(0, Number(request.payload.mockFailures || 0))
    const attempt = Math.max(1, Number(request.payload.attemptNumber || 1))
    if (attempt <= failures) throw new Error(`Deterministic mock failure ${attempt} of ${failures}`)
    const externalId = `mock_${request.idempotencyKey.replace(/[^a-z0-9]/gi, '').slice(0, 32)}`
    return request.capability === 'records_retrieval'
      ? {
          status: 'submitted',
          externalId,
          retrievalReference: `retrieval_${externalId}`,
          providerStatus: 'retrieval_requested',
        }
      : { status: 'delivered', externalId, providerStatus: 'delivered' }
  },
  verifyWebhook: () => null,
}

function attested(name: string) {
  return process.env[name] === 'true'
}

const documoFaxProvider: DeliveryProvider = {
  id: 'documo_fax',
  meta: () => {
    const configured = Boolean(process.env.DOCUMO_API_KEY && attested('DOCUMO_BAA_ATTESTED'))
    return {
      id: 'documo_fax',
      label: 'Documo fax',
      capabilities: ['fax'],
      hipaaCapable: configured,
      configured,
      automated: true,
      notes: configured
        ? 'Documo is configured and a BAA is attested. The firm flag must still be on.'
        : 'Off until DOCUMO_API_KEY is set and DOCUMO_BAA_ATTESTED=true.',
    }
  },
  async submit(request: DeliveryRequest): Promise<DeliveryResult> {
    if (!process.env.DOCUMO_API_KEY || !attested('DOCUMO_BAA_ATTESTED')) {
      throw new DeliveryPolicyError('NOT_CONFIGURED', 'Documo fax is not configured. A key and a signed BAA are required.')
    }
    const faxNumber = String(request.destination.faxNumber || '').replace(/[^\d+]/g, '')
    const file = request.payload.fileBase64
    if (!faxNumber || typeof file !== 'string' || !file) {
      throw new DeliveryPolicyError('NOT_CONFIGURED', 'Documo needs a fax number and a base64 PDF.')
    }
    const form = new FormData()
    form.set('faxNumber', faxNumber)
    form.set('attachments', new Blob([Buffer.from(file, 'base64')], { type: 'application/pdf' }), 'document.pdf')
    const response = await fetch('https://api.documo.com/v1/faxes', {
      method: 'POST',
      headers: { Authorization: `Basic ${Buffer.from(`${process.env.DOCUMO_API_KEY}:`).toString('base64')}` },
      body: form,
    })
    if (!response.ok) throw new Error(`Documo fax failed (${response.status})`)
    const body = (await response.json().catch(() => ({}))) as { messageId?: string; id?: string }
    return { status: 'submitted', externalId: String(body.messageId || body.id || request.idempotencyKey), providerStatus: 'submitted' }
  },
  verifyWebhook: () => null,
}

const recordsPartnerProvider: DeliveryProvider = {
  id: 'records_partner',
  meta: () => {
    const configured = Boolean(process.env.RECORDS_PARTNER_API_URL && process.env.RECORDS_PARTNER_API_KEY && attested('RECORDS_PARTNER_BAA_ATTESTED'))
    return {
      id: 'records_partner',
      label: 'Records retrieval partner',
      capabilities: ['records_retrieval'],
      hipaaCapable: configured,
      configured,
      automated: true,
      notes: configured
        ? 'Records partner is configured and a BAA is attested. The firm flag must still be on.'
        : 'Off until RECORDS_PARTNER_API_URL, RECORDS_PARTNER_API_KEY, and RECORDS_PARTNER_BAA_ATTESTED=true are set.',
    }
  },
  async submit(request: DeliveryRequest): Promise<DeliveryResult> {
    const url = process.env.RECORDS_PARTNER_API_URL
    const key = process.env.RECORDS_PARTNER_API_KEY
    if (!url || !key || !attested('RECORDS_PARTNER_BAA_ATTESTED')) {
      throw new DeliveryPolicyError('NOT_CONFIGURED', 'Records retrieval is not configured. An endpoint, key, and signed BAA are required.')
    }
    const response = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotencyKey: request.idempotencyKey,
        capability: 'records_retrieval',
        destination: request.destination,
      }),
    })
    if (!response.ok) throw new Error(`Records partner failed (${response.status})`)
    const body = (await response.json().catch(() => ({}))) as { id?: string; reference?: string }
    return {
      status: 'submitted',
      externalId: String(body.id || request.idempotencyKey),
      retrievalReference: body.reference,
      providerStatus: 'retrieval_requested',
    }
  },
  verifyWebhook: () => null,
}

const PROVIDERS: Record<string, DeliveryProvider> = {
  manual: manualProvider,
  deterministic_mock: deterministicMockProvider,
  documo_fax: documoFaxProvider,
  records_partner: recordsPartnerProvider,
}

export function getDeliveryProvider(id: string): DeliveryProvider | null {
  return PROVIDERS[id] || null
}

export function listDeliveryProviderMeta(): DeliveryProviderMeta[] {
  return Object.values(PROVIDERS).map((provider) => provider.meta())
}
