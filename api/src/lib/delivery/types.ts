export const DELIVERY_CAPABILITIES = [
  'fax',
  'certified_mail',
  'tracked_email',
  'records_retrieval',
] as const

export type DeliveryCapability = (typeof DELIVERY_CAPABILITIES)[number]
export type DeliveryProviderId = 'manual' | 'deterministic_mock' | 'documo_fax' | 'records_partner'

export const TERMINAL_DELIVERY_STATUSES = new Set([
  'delivered',
  'completed',
  'failed',
  'cancelled',
])

export interface DeliveryProviderMeta {
  id: DeliveryProviderId
  label: string
  capabilities: DeliveryCapability[]
  hipaaCapable: boolean
  configured: boolean
  automated: boolean
  notes?: string
}

export interface DeliveryRequest {
  jobId: string
  idempotencyKey: string
  capability: DeliveryCapability
  containsPhi: boolean
  destination: Record<string, unknown>
  payload: Record<string, unknown>
}

export interface DeliveryResult {
  status: 'awaiting_manual' | 'submitted' | 'delivered' | 'completed'
  externalId?: string
  retrievalReference?: string
  providerStatus?: string
  response?: Record<string, unknown>
}

export interface DeliveryWebhookEvent {
  externalId: string
  status: DeliveryResult['status'] | 'failed'
  idempotencyKey?: string
  detail?: string
}

export interface DeliveryProvider {
  readonly id: DeliveryProviderId
  meta(): DeliveryProviderMeta
  submit(request: DeliveryRequest): Promise<DeliveryResult>
  cancel?(externalId: string): Promise<void>
  /**
   * Implementations must verify the provider signature before returning an
   * event. Returning null rejects an unverified or irrelevant webhook.
   */
  verifyWebhook(rawBody: string, headers: Record<string, string>): DeliveryWebhookEvent | null
}

export class DeliveryPolicyError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'DeliveryPolicyError'
    this.code = code
  }
}
