/**
 * ClearCaseIQ Sign — Milestone A20 production rollout checklist + enable helpers.
 *
 * Enabling toggles still requires an explicit ops confirm string and, in
 * NODE_ENV=production, ALLOW_CLEARCASEIQ_SIGN_PRODUCTION=true on the host.
 */
import { prisma } from '../prisma'
import {
  CLEARCASEIQ_SIGN_FLAGS,
  ensureClearCaseIqSignFeatureToggles,
  isClearCaseIqSignHipaaCapableEnv,
} from './clearcaseiq-sign-flags'
import { CLEARCASEIQ_SIGN_MILESTONES, isClearCaseIqSignProductionApproved } from './milestone-gate'
import { getConsentPayload } from './sign-envelope-service'
import { getClearCaseIqSignPilotReadiness, type PilotCheck } from './sign-pilot-readiness'

export const ENABLE_PRODUCTION_CONFIRM = 'ENABLE_CLEARCASEIQ_SIGN_PRODUCTION'
export const ENABLE_HIPAA_PRODUCTION_CONFIRM = 'ENABLE_CLEARCASEIQ_SIGN_HIPAA_PRODUCTION'
export const DISABLE_HIPAA_PRODUCTION_CONFIRM = 'DISABLE_CLEARCASEIQ_SIGN_HIPAA_PRODUCTION'

export type ProductionReadinessReport = {
  productionApproved: boolean
  canEnableProduction: boolean
  blockers: string[]
  checks: PilotCheck[]
  rollback: string[]
  flagKeys: string[]
  consentVersion: string
  hostAllowFlag: boolean
  envHints: string[]
}

function hostAllowsProductionEnable(): boolean {
  if (process.env.NODE_ENV !== 'production') return true
  return /^(1|true|yes|on)$/i.test(String(process.env.ALLOW_CLEARCASEIQ_SIGN_PRODUCTION || '').trim())
}

/**
 * A20 checklist. After milestone approval, hard fails are empty; manual items
 * remain advisory. `canEnableProduction` follows A20 + no hard fails + host allow.
 */
export async function getClearCaseIqSignProductionReadiness(opts?: {
  lawFirmId?: string | null
}): Promise<ProductionReadinessReport> {
  const pilot = await getClearCaseIqSignPilotReadiness({ lawFirmId: opts?.lawFirmId })
  const consent = getConsentPayload()
  const productionApproved = isClearCaseIqSignProductionApproved()
  const hostAllowFlag = hostAllowsProductionEnable()

  const checks: PilotCheck[] = [
    ...pilot.checks.map((c) => {
      // After A20 approval, prior "production gated" advisory flips.
      if (c.id === 'production_gate') {
        return {
          ...c,
          status: productionApproved ? ('pass' as const) : c.status,
          detail: productionApproved
            ? 'A20 production cutover approved in milestone gate.'
            : c.detail,
        }
      }
      return c
    }),
    {
      id: 'a20_explicit_approval',
      label: 'Explicit production approval recorded (A20)',
      status: productionApproved ? 'pass' : 'fail',
      detail: productionApproved
        ? 'A20_PRODUCTION is complete.'
        : 'A20 remains pending_approval. Do not enable ClearCaseIQ Sign globally in production.',
    },
    {
      id: 'qa_pilot_evidence',
      label: 'QA pilot evidence (synthetic retainer signed end-to-end)',
      status: 'warn',
      detail: 'Ops: keep QA signed envelope id + CoC hash on file for audit.',
    },
    {
      id: 'counsel_consent_signoff',
      label: 'Counsel sign-off on ESIGN/UETA consent copy',
      status: 'warn',
      detail: `Current version ${consent.version} (${consent.textHash.slice(0, 12)}…). Retain counsel memo with release.`,
    },
    {
      id: 'hipaa_workstream_b',
      label: 'HIPAA on ClearCaseIQ Sign is opt-in (Workstream B)',
      status: 'pass',
      detail:
        'Set CLEARCASEIQ_SIGN_HIPAA_CAPABLE=true and enable CLEARCASEIQ_SIGN_HIPAA_ENABLED. Otherwise Dropbox/Documenso remain HIPAA providers.',
    },
    {
      id: 'confirm_engagement_prod',
      label: 'Confirm-engagement remains required in production',
      status: 'pass',
      detail: 'No auto-retain for clearcaseiq_sign retainers.',
    },
    {
      id: 'monitoring',
      label: 'Ops monitors sign-finalization sweep + error reporting',
      status: 'pass',
      detail:
        'Finalization + notification sweeps are registered. Use Admin → Feature toggles → Sign ops health for dead/failed seals and failed outbox rows.',
    },
    {
      id: 'host_allow_flag',
      label: 'Host allow flag (ALLOW_CLEARCASEIQ_SIGN_PRODUCTION)',
      status: hostAllowFlag ? 'pass' : 'fail',
      detail: hostAllowFlag
        ? 'Host permits production enable (non-production env, or allow flag set).'
        : 'On production hosts set ALLOW_CLEARCASEIQ_SIGN_PRODUCTION=true before enabling globals.',
    },
  ]

  const blockers = checks.filter((c) => c.status === 'fail').map((c) => `${c.id}: ${c.label}`)
  const canEnableProduction = productionApproved && blockers.length === 0

  return {
    productionApproved,
    canEnableProduction,
    blockers,
    checks,
    rollback: [
      'Disable CLEARCASEIQ_SIGN_ENABLED (global and firm scopes).',
      'Leave Dropbox Sign / Documenso as default for new envelopes.',
      'Do not delete completed SignatureDocument / SignatureEvent / RetainerAgreement rows.',
      'Unset CLEARCASEIQ_SIGN_CONFIGURED / ESIGN_PROVIDER=clearcaseiq_sign on API hosts if rolling back provider opt-in.',
      'Unset ALLOW_CLEARCASEIQ_SIGN_PRODUCTION on production hosts.',
    ],
    flagKeys: Object.values(CLEARCASEIQ_SIGN_FLAGS),
    consentVersion: consent.version,
    hostAllowFlag,
    envHints: [
      'CLEARCASEIQ_SIGN_CONFIGURED=true',
      'ALLOW_CLEARCASEIQ_SIGN_PRODUCTION=true (production hosts only)',
      'Optional: ESIGN_PROVIDER=clearcaseiq_sign only if ClearCaseIQ Sign should be the default provider',
    ],
  }
}

/**
 * Enable global ClearCaseIQ Sign FeatureToggles after A20 approval.
 * Requires confirm === ENABLE_PRODUCTION_CONFIRM and host allow rules.
 */
export async function enableClearCaseIqSignProductionGlobals(params: {
  confirm: string
  enabledBy?: string | null
}): Promise<{ upserted: string[]; readiness: ProductionReadinessReport }> {
  if (params.confirm !== ENABLE_PRODUCTION_CONFIRM) {
    throw new Error(`confirm must be exactly "${ENABLE_PRODUCTION_CONFIRM}"`)
  }
  if (!isClearCaseIqSignProductionApproved()) {
    throw new Error('A20_PRODUCTION is not complete; refusing production enable')
  }
  if (!hostAllowsProductionEnable()) {
    throw new Error(
      'Refusing production enable: set ALLOW_CLEARCASEIQ_SIGN_PRODUCTION=true on this host',
    )
  }

  await ensureClearCaseIqSignFeatureToggles()
  // Workstream A only — do not auto-enable HIPAA (Workstream B) with retainer cutover.
  const productionKeys = [
    CLEARCASEIQ_SIGN_FLAGS.ENABLED,
    CLEARCASEIQ_SIGN_FLAGS.RETAINERS,
    CLEARCASEIQ_SIGN_FLAGS.TEMPLATE_EDITOR,
    CLEARCASEIQ_SIGN_FLAGS.EXTERNAL_SIGNING,
  ]
  const upserted: string[] = []
  for (const key of productionKeys) {
    const existing = await prisma.featureToggle.findFirst({
      where: { key, scope: 'global', lawFirmId: null, userId: null },
      select: { id: true },
    })
    if (existing) {
      await prisma.featureToggle.update({
        where: { id: existing.id },
        data: {
          enabled: true,
          description: `ClearCaseIQ Sign production (A20) — enabled by ${params.enabledBy || 'ops'}`,
        },
      })
    } else {
      await prisma.featureToggle.create({
        data: {
          key,
          scope: 'global',
          enabled: true,
          description: `ClearCaseIQ Sign production (A20) — enabled by ${params.enabledBy || 'ops'}`,
        },
      })
    }
    upserted.push(key)
  }

  const readiness = await getClearCaseIqSignProductionReadiness()
  return { upserted, readiness }
}

/**
 * Enable Workstream B HIPAA FeatureToggle globally (separate from A20 retainer cutover).
 * Requires confirm + host allow + A20 approved (platform Sign must already be live).
 */
export async function enableClearCaseIqSignHipaaProduction(params: {
  confirm: string
  enabledBy?: string | null
}): Promise<{ upserted: string[]; readiness: ProductionReadinessReport }> {
  if (params.confirm !== ENABLE_HIPAA_PRODUCTION_CONFIRM) {
    throw new Error(`confirm must be exactly "${ENABLE_HIPAA_PRODUCTION_CONFIRM}"`)
  }
  if (!isClearCaseIqSignProductionApproved()) {
    throw new Error('Enable Workstream A production (A20) before enabling HIPAA on ClearCaseIQ Sign')
  }
  if (!isClearCaseIqSignHipaaCapableEnv()) {
    throw new Error(
      'Refusing HIPAA production enable: set CLEARCASEIQ_SIGN_HIPAA_CAPABLE=true on this host first',
    )
  }
  if (!hostAllowsProductionEnable()) {
    throw new Error(
      'Refusing HIPAA production enable: set ALLOW_CLEARCASEIQ_SIGN_PRODUCTION=true on this host',
    )
  }

  await ensureClearCaseIqSignFeatureToggles()
  const keys = [CLEARCASEIQ_SIGN_FLAGS.ENABLED, CLEARCASEIQ_SIGN_FLAGS.HIPAA, CLEARCASEIQ_SIGN_FLAGS.EXTERNAL_SIGNING]
  const upserted: string[] = []
  for (const key of keys) {
    const existing = await prisma.featureToggle.findFirst({
      where: { key, scope: 'global', lawFirmId: null, userId: null },
      select: { id: true },
    })
    if (existing) {
      await prisma.featureToggle.update({
        where: { id: existing.id },
        data: {
          enabled: true,
          description: `ClearCaseIQ Sign HIPAA (Workstream B) — enabled by ${params.enabledBy || 'ops'}`,
        },
      })
    } else {
      await prisma.featureToggle.create({
        data: {
          key,
          scope: 'global',
          enabled: true,
          description: `ClearCaseIQ Sign HIPAA (Workstream B) — enabled by ${params.enabledBy || 'ops'}`,
        },
      })
    }
    upserted.push(key)
  }

  const readiness = await getClearCaseIqSignProductionReadiness()
  return { upserted, readiness }
}

/**
 * Disable Workstream B HIPAA FeatureToggle only (global + firm scopes).
 * Leaves CLEARCASEIQ_SIGN_ENABLED / EXTERNAL_SIGNING intact so retainers stay live.
 */
export async function disableClearCaseIqSignHipaaProduction(params: {
  confirm: string
  disabledBy?: string | null
}): Promise<{ disabled: number; key: string; readiness: ProductionReadinessReport }> {
  if (params.confirm !== DISABLE_HIPAA_PRODUCTION_CONFIRM) {
    throw new Error(`confirm must be exactly "${DISABLE_HIPAA_PRODUCTION_CONFIRM}"`)
  }

  const key = CLEARCASEIQ_SIGN_FLAGS.HIPAA
  const who = params.disabledBy || 'ops'
  const result = await prisma.featureToggle.updateMany({
    where: {
      key,
      enabled: true,
      OR: [{ scope: 'global', lawFirmId: null, userId: null }, { scope: 'firm' }],
    },
    data: {
      enabled: false,
      description: `ClearCaseIQ Sign HIPAA (Workstream B) — disabled by ${who}`,
    },
  })

  const readiness = await getClearCaseIqSignProductionReadiness()
  return { disabled: result.count, key, readiness }
}
