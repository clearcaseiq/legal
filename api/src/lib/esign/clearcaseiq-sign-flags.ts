/**
 * ClearCaseIQ Sign feature toggles (Workstream A retainers + Workstream B HIPAA).
 *
 * Keys live in FeatureToggle. Defaults are off so QA/ops must opt in.
 */
import { prisma } from '../prisma'

export const CLEARCASEIQ_SIGN_FLAGS = {
  ENABLED: 'CLEARCASEIQ_SIGN_ENABLED',
  RETAINERS: 'CLEARCASEIQ_SIGN_RETAINERS_ENABLED',
  TEMPLATE_EDITOR: 'CLEARCASEIQ_SIGN_TEMPLATE_EDITOR_ENABLED',
  EXTERNAL_SIGNING: 'CLEARCASEIQ_SIGN_EXTERNAL_SIGNING_ENABLED',
  /** Workstream B: HIPAA + police/medical authorization envelopes on ClearCaseIQ Sign. */
  HIPAA: 'CLEARCASEIQ_SIGN_HIPAA_ENABLED',
} as const

export type ClearCaseIqSignFlagKey =
  (typeof CLEARCASEIQ_SIGN_FLAGS)[keyof typeof CLEARCASEIQ_SIGN_FLAGS]

const FLAG_DESCRIPTIONS: Record<ClearCaseIqSignFlagKey, string> = {
  [CLEARCASEIQ_SIGN_FLAGS.ENABLED]:
    'Master switch for ClearCaseIQ Sign. When off, retainers continue on Dropbox Sign / Documenso.',
  [CLEARCASEIQ_SIGN_FLAGS.RETAINERS]:
    'Allow ClearCaseIQ Sign for attorney retainer envelopes (Workstream A).',
  [CLEARCASEIQ_SIGN_FLAGS.TEMPLATE_EDITOR]:
    'Enable the ClearCaseIQ Sign firm template library and field editor.',
  [CLEARCASEIQ_SIGN_FLAGS.EXTERNAL_SIGNING]:
    'Allow guest/external signing links for ClearCaseIQ Sign sessions.',
  [CLEARCASEIQ_SIGN_FLAGS.HIPAA]:
    'Workstream B: allow ClearCaseIQ Sign for HIPAA and police-report authorizations (PHI on platform).',
}

/** True when a global (or firm-scoped) toggle is enabled. Firm overrides global. */
export async function isClearCaseIqSignFlagEnabled(
  key: ClearCaseIqSignFlagKey,
  opts?: { lawFirmId?: string | null },
): Promise<boolean> {
  const lawFirmId = opts?.lawFirmId || null
  if (lawFirmId) {
    const firmToggle = await prisma.featureToggle.findFirst({
      where: { key, scope: 'firm', lawFirmId, enabled: true },
      select: { id: true },
    })
    if (firmToggle) return true
    const firmOff = await prisma.featureToggle.findFirst({
      where: { key, scope: 'firm', lawFirmId, enabled: false },
      select: { id: true },
    })
    if (firmOff) return false
  }
  const global = await prisma.featureToggle.findFirst({
    where: { key, scope: 'global', enabled: true },
    select: { id: true },
  })
  return Boolean(global)
}

/** Master + retainers must both be on before sending a ClearCaseIQ Sign retainer. */
export async function isClearCaseIqSignRetainersEnabled(lawFirmId?: string | null): Promise<boolean> {
  const master = await isClearCaseIqSignFlagEnabled(CLEARCASEIQ_SIGN_FLAGS.ENABLED, { lawFirmId })
  if (!master) return false
  return isClearCaseIqSignFlagEnabled(CLEARCASEIQ_SIGN_FLAGS.RETAINERS, { lawFirmId })
}

/** Master + HIPAA must both be on for Workstream B medical / police authorizations. */
export async function isClearCaseIqSignHipaaEnabled(lawFirmId?: string | null): Promise<boolean> {
  const master = await isClearCaseIqSignFlagEnabled(CLEARCASEIQ_SIGN_FLAGS.ENABLED, { lawFirmId })
  if (!master) return false
  return isClearCaseIqSignFlagEnabled(CLEARCASEIQ_SIGN_FLAGS.HIPAA, { lawFirmId })
}

/** Sync env opt-in used by provider.meta().hipaaCapable (cannot await FeatureToggle). */
export function isClearCaseIqSignHipaaCapableEnv(): boolean {
  const configured =
    process.env.ESIGN_PROVIDER === 'clearcaseiq_sign' ||
    /^(1|true|yes|on)$/i.test(String(process.env.CLEARCASEIQ_SIGN_CONFIGURED || '').trim())
  if (!configured) return false
  return /^(1|true|yes|on)$/i.test(String(process.env.CLEARCASEIQ_SIGN_HIPAA_CAPABLE || '').trim())
}

/**
 * Ensure ClearCaseIQ Sign global toggles exist (disabled). Safe to call repeatedly.
 */
export async function ensureClearCaseIqSignFeatureToggles(): Promise<{ created: number; existing: number }> {
  let created = 0
  let existing = 0
  for (const key of Object.values(CLEARCASEIQ_SIGN_FLAGS)) {
    const found = await prisma.featureToggle.findFirst({
      where: { key, scope: 'global', lawFirmId: null, userId: null },
      select: { id: true },
    })
    if (found) {
      existing += 1
      continue
    }
    await prisma.featureToggle.create({
      data: {
        key,
        description: FLAG_DESCRIPTIONS[key],
        enabled: false,
        scope: 'global',
      },
    })
    created += 1
  }
  return { created, existing }
}
