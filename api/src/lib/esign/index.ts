/**
 * E-signature provider registry + selector.
 *
 * Choose the active provider with the ESIGN_PROVIDER env var (defaults to
 * dropbox_sign). Everything else in the app imports getESignatureProvider()
 * and stays provider-agnostic — routes never reference a vendor SDK directly.
 *
 * ClearCaseIQ Sign is registered but never selected as a silent fallback when
 * Dropbox/Documenso credentials are missing (Workstream A / QA opt-in only).
 */
import { clearcaseiqSignProvider } from './clearcaseiq-sign'
import {
  isClearCaseIqSignHipaaCapableEnv,
  isClearCaseIqSignHipaaEnabled,
  isClearCaseIqSignRetainersEnabled,
} from './clearcaseiq-sign-flags'
import { documensoProvider } from './documenso'
import { dropboxSignProvider } from './dropbox-sign'
import {
  ESignNotConfiguredError,
  type ESignProviderId,
  type ESignProviderMeta,
  type ESignatureProvider,
} from './types'

const PROVIDERS: Partial<Record<ESignProviderId, ESignatureProvider>> = {
  dropbox_sign: dropboxSignProvider,
  documenso: documensoProvider,
  clearcaseiq_sign: clearcaseiqSignProvider,
}

/** Prefer ClearCaseIQ Sign when configured; third-party providers remain fallbacks. */
const FALLBACK_ORDER: ESignProviderId[] = ['clearcaseiq_sign', 'dropbox_sign', 'documenso']

/**
 * Resolve a provider by id.
 *
 * An explicit id (e.g. the provider recorded on an existing envelope) is always
 * honoured — a envelope created on Dropbox Sign can only be voided there. When
 * the caller has no preference we take ESIGN_PROVIDER (default clearcaseiq_sign),
 * then any provider that actually has credentials (CP-436).
 */
export function getESignatureProvider(id?: string): ESignatureProvider {
  if (id) {
    const explicit = PROVIDERS[id as ESignProviderId]
    if (!explicit) throw new ESignNotConfiguredError(String(id))
    return explicit
  }

  const preferredId = (process.env.ESIGN_PROVIDER || 'clearcaseiq_sign') as ESignProviderId
  const preferred = PROVIDERS[preferredId]
  if (preferred?.meta().configured) return preferred

  const configured = FALLBACK_ORDER.map((pid) => PROVIDERS[pid]).find((p) => p?.meta().configured)
  if (configured) return configured

  throw new ESignNotConfiguredError(preferred?.id || preferredId)
}

/** True when at least one provider has usable credentials on this server. */
export function isESignatureConfigured(): boolean {
  return FALLBACK_ORDER.some((pid) => PROVIDERS[pid]?.meta().configured)
}

/** Metadata for every known provider (drives a settings/connect UI). */
export function listESignatureProviders(): ESignProviderMeta[] {
  return [clearcaseiqSignProvider.meta(), dropboxSignProvider.meta(), documensoProvider.meta()]
}

/** Put ClearCaseIQ Sign first when it is available for the requested document class. */
export function preferClearCaseIqSignProviders(
  providers: ESignProviderMeta[],
  opts?: { requireHipaaCapable?: boolean },
): ESignProviderMeta[] {
  const filtered = providers.filter(
    (p) => p.configured && (!opts?.requireHipaaCapable || p.hipaaCapable),
  )
  const cciq = filtered.find((p) => p.id === 'clearcaseiq_sign')
  if (!cciq) return filtered
  return [cciq, ...filtered.filter((p) => p.id !== 'clearcaseiq_sign')]
}

/**
 * Provider metadata scoped to a law firm.
 *
 * Host env alone can make ClearCaseIQ Sign look HIPAA-capable for every firm.
 * Firm FeatureToggles decide whether that firm may actually send; this list
 * mirrors that so the picker / welcome packet do not advertise a dead option.
 *
 * Dropbox Sign is configured for a firm when they connected their own API key
 * (BYO) or when the host still has DROPBOX_SIGN_API_KEY as a fallback.
 */
export async function listESignatureProvidersForFirm(
  lawFirmId?: string | null,
): Promise<ESignProviderMeta[]> {
  const base = listESignatureProviders()
  return Promise.all(
    base.map(async (meta) => {
      if (meta.id === 'clearcaseiq_sign') return enrichClearCaseIqSignMetaForFirm(meta, lawFirmId)
      if (meta.id === 'dropbox_sign') return enrichDropboxSignMetaForFirm(meta, lawFirmId)
      return meta
    }),
  )
}

/** Apply firm BYO Dropbox connection onto Dropbox Sign provider meta. */
export async function enrichDropboxSignMetaForFirm(
  meta: ESignProviderMeta,
  lawFirmId?: string | null,
): Promise<ESignProviderMeta> {
  const { firmHasDropboxSignConnection } = await import('./connections')
  const firmKey = await firmHasDropboxSignConnection(lawFirmId)
  const configured = meta.configured || firmKey
  return {
    ...meta,
    configured,
    notes: firmKey
      ? "Using your firm's Dropbox Sign account. Envelopes bill to your Dropbox plan."
      : meta.configured
        ? "Optional. Connect your firm's Dropbox Sign API key on Integrations so envelopes bill to your account. Host credentials are available as a fallback."
        : "Connect your firm's Dropbox Sign API key on Integrations to use Dropbox (billed to your account). ClearCaseIQ Sign remains the default.",
  }
}

/** Default provider id for a firm (ClearCaseIQ Sign when enabled, else first capable). */
export async function resolvePreferredProviderIdForFirm(
  lawFirmId: string | null | undefined,
  opts?: { requireHipaaCapable?: boolean },
): Promise<string | null> {
  const providers = await listESignatureProvidersForFirm(lawFirmId)
  return preferClearCaseIqSignProviders(providers, opts)[0]?.id || null
}

/** Apply firm retainers/HIPAA toggles onto ClearCaseIQ Sign provider meta. */
export async function enrichClearCaseIqSignMetaForFirm(
  meta: ESignProviderMeta,
  lawFirmId?: string | null,
): Promise<ESignProviderMeta> {
  if (!meta.configured) {
    return { ...meta, hipaaCapable: false }
  }
  const [retainers, hipaa] = await Promise.all([
    isClearCaseIqSignRetainersEnabled(lawFirmId),
    isClearCaseIqSignHipaaEnabled(lawFirmId),
  ])
  const hipaaCapable = isClearCaseIqSignHipaaCapableEnv() && hipaa
  const configured = retainers || hipaa
  return {
    ...meta,
    configured,
    hipaaCapable,
    notes: hipaaCapable
      ? 'ClearCaseIQ Sign (retainers + HIPAA). One PDF per envelope. PHI is processed on-platform for this firm.'
      : retainers
        ? 'ClearCaseIQ Sign retainers enabled for this firm. Enable CLEARCASEIQ_SIGN_HIPAA_* for Workstream B HIPAA.'
        : 'ClearCaseIQ Sign is configured on the host but not enabled for this firm yet.',
  }
}

/** True when the named provider is HIPAA-capable for this firm (env + toggles). */
export async function isProviderHipaaCapableForFirm(
  providerId: string,
  lawFirmId?: string | null,
): Promise<boolean> {
  const providers = await listESignatureProvidersForFirm(lawFirmId)
  return Boolean(providers.find((p) => p.id === providerId)?.hipaaCapable)
}

export * from './types'
export {
  CLEARCASEIQ_SIGN_FLAGS,
  ensureClearCaseIqSignFeatureToggles,
  isClearCaseIqSignFlagEnabled,
  isClearCaseIqSignRetainersEnabled,
} from './clearcaseiq-sign-flags'
export {
  assertClearCaseIqSignDocumentAllowed,
  allocateClearCaseIqSignEnvelopeId,
} from './clearcaseiq-sign'
export {
  toDocumentEnvelopeStatus,
  resolveBridgedViewStatus,
  upsertBridgeDocumentEnvelope,
  linkSignatureEnvelopeBridge,
} from './document-envelope-bridge'
export {
  listESignConnections,
  upsertDropboxSignConnection,
  disconnectESignConnection,
  resolveDropboxApiKeyForFirm,
  firmHasDropboxSignConnection,
  listDropboxSignApiKeysForWebhookVerification,
  type ESignConnectionView,
} from './connections'
