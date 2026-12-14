import {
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

const PROVIDERS: Record<string, DeliveryProvider> = {
  manual: manualProvider,
  deterministic_mock: deterministicMockProvider,
}

export function getDeliveryProvider(id: string): DeliveryProvider | null {
  return PROVIDERS[id] || null
}

export function listDeliveryProviderMeta(): DeliveryProviderMeta[] {
  return Object.values(PROVIDERS).map((provider) => provider.meta())
}
