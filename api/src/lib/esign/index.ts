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

/** Prefer third-party providers for automatic fallback; CCIQ Sign is opt-in. */
const FALLBACK_ORDER: ESignProviderId[] = ['dropbox_sign', 'documenso', 'clearcaseiq_sign']

/**
 * Resolve a provider by id.
 *
 * An explicit id (e.g. the provider recorded on an existing envelope) is always
 * honoured — a envelope created on Dropbox Sign can only be voided there. When
 * the caller has no preference we take ESIGN_PROVIDER, but fall back to any
 * provider that actually has credentials, so a server configured for Documenso
 * alone doesn't fail against the `dropbox_sign` default (CP-436).
 */
export function getESignatureProvider(id?: string): ESignatureProvider {
  if (id) {
    const explicit = PROVIDERS[id as ESignProviderId]
    if (!explicit) throw new ESignNotConfiguredError(String(id))
    return explicit
  }

  const preferredId = (process.env.ESIGN_PROVIDER || 'dropbox_sign') as ESignProviderId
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
  return [dropboxSignProvider.meta(), documensoProvider.meta(), clearcaseiqSignProvider.meta()]
}

/**
 * Provider metadata scoped to a law firm.
 *
 * Host env alone can make ClearCaseIQ Sign look HIPAA-capable for every firm.
 * Firm FeatureToggles decide whether that firm may actually send; this list
 * mirrors that so the picker / welcome packet do not advertise a dead option.
 */
export async function listESignatureProvidersForFirm(
  lawFirmId?: string | null,
): Promise<ESignProviderMeta[]> {
  const base = listESignatureProviders()
  return Promise.all(
    base.map(async (meta) => {
      if (meta.id !== 'clearcaseiq_sign') return meta
      return enrichClearCaseIqSignMetaForFirm(meta, lawFirmId)
    }),
  )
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
