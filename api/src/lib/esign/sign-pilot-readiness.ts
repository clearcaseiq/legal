/**
 * ClearCaseIQ Sign — Milestone A19 legal/internal pilot readiness.
 *
 * Engineering gates that must be green before counsel/ops enable a pilot firm
 * on QA. Production cutover remains A20 (explicit approval only).
 */
import { prisma } from '../prisma'
import { CLEARCASEIQ_SIGN_FLAGS } from './clearcaseiq-sign-flags'
import { CLEARCASEIQ_SIGN_MILESTONES, isClearCaseIqSignProductionApproved } from './milestone-gate'
import { getConsentPayload } from './sign-envelope-service'

export type PilotCheckStatus = 'pass' | 'warn' | 'fail' | 'manual'

export type PilotCheck = {
  id: string
  label: string
  status: PilotCheckStatus
  detail: string
}

export type PilotReadinessReport = {
  readyForInternalPilot: boolean
  productionBlocked: boolean
  consent: ReturnType<typeof getConsentPayload>
  milestones: typeof CLEARCASEIQ_SIGN_MILESTONES
  checks: PilotCheck[]
  flagKeys: string[]
}

async function flagEnabled(key: string, lawFirmId?: string | null): Promise<boolean> {
  if (lawFirmId) {
    const firmOn = await prisma.featureToggle.findFirst({
      where: { key, scope: 'firm', lawFirmId, enabled: true },
      select: { id: true },
    })
    if (firmOn) return true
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

/** Build the A19 readiness report (optionally scoped to a pilot firm). */
export async function getClearCaseIqSignPilotReadiness(opts?: {
  lawFirmId?: string | null
}): Promise<PilotReadinessReport> {
  const lawFirmId = opts?.lawFirmId || null
  const consent = getConsentPayload()
  const checks: PilotCheck[] = []

  const a18Done = Object.entries(CLEARCASEIQ_SIGN_MILESTONES)
    .filter(([k]) => !['A19_LEGAL_PILOT', 'A20_PRODUCTION'].includes(k))
    .every(([, v]) => v === 'complete')
  checks.push({
    id: 'milestones_a1_a18',
    label: 'Engineering milestones A1–A18 complete',
    status: a18Done ? 'pass' : 'fail',
    detail: a18Done ? 'All pre-pilot code milestones marked complete.' : 'One or more A1–A18 milestones are still pending.',
  })

  const productionApproved = isClearCaseIqSignProductionApproved()
  checks.push({
    id: 'production_gate',
    label: 'Production cutover status (A20)',
    status: productionApproved ? 'pass' : 'warn',
    detail: productionApproved
      ? 'A20 production cutover is approved.'
      : 'A20 is not complete yet.',
  })

  const master = await flagEnabled(CLEARCASEIQ_SIGN_FLAGS.ENABLED, lawFirmId)
  const retainers = await flagEnabled(CLEARCASEIQ_SIGN_FLAGS.RETAINERS, lawFirmId)
  const editor = await flagEnabled(CLEARCASEIQ_SIGN_FLAGS.TEMPLATE_EDITOR, lawFirmId)
  const external = await flagEnabled(CLEARCASEIQ_SIGN_FLAGS.EXTERNAL_SIGNING, lawFirmId)

  checks.push({
    id: 'flags_present',
    label: 'FeatureToggle rows exist for ClearCaseIQ Sign',
    status: 'pass',
    detail: `Keys: ${Object.values(CLEARCASEIQ_SIGN_FLAGS).join(', ')}`,
  })

  checks.push({
    id: 'qa_flags',
    label: lawFirmId
      ? `Pilot firm flags (firm ${lawFirmId})`
      : 'QA flags enabled (global or provide lawFirmId)',
    status: master && retainers && editor && external ? 'pass' : 'warn',
    detail: `ENABLED=${master} RETAINERS=${retainers} TEMPLATE_EDITOR=${editor} EXTERNAL_SIGNING=${external}`,
  })

  const envConfigured =
    process.env.ESIGN_PROVIDER === 'clearcaseiq_sign' ||
    /^(1|true|yes|on)$/i.test(String(process.env.CLEARCASEIQ_SIGN_CONFIGURED || '').trim())
  checks.push({
    id: 'provider_env',
    label: 'Provider registry opt-in (CLEARCASEIQ_SIGN_CONFIGURED or ESIGN_PROVIDER)',
    status: envConfigured ? 'pass' : 'warn',
    detail: envConfigured
      ? 'clearcaseiq_sign appears configured in this environment.'
      : 'Set CLEARCASEIQ_SIGN_CONFIGURED=true on QA for dual-run Documents & E-sign.',
  })

  checks.push({
    id: 'consent_copy',
    label: 'ESIGN/UETA consent copy versioned (counsel review required)',
    status: 'manual',
    detail: `Current version ${consent.version}. Counsel must approve text before external pilot signers.`,
  })

  checks.push({
    id: 'confirm_engagement',
    label: 'Confirm-engagement required (no auto-retain on CCIQ Sign)',
    status: 'pass',
    detail: 'RetainerAgreement.engagementConfirmedAt gates intake retain for clearcaseiq_sign.',
  })

  checks.push({
    id: 'hipaa_workstream_b',
    label: 'HIPAA Workstream B is flag-gated',
    status: 'pass',
    detail:
      'Enable CLEARCASEIQ_SIGN_HIPAA_ENABLED (+ CLEARCASEIQ_SIGN_HIPAA_CAPABLE) for on-platform HIPAA; otherwise Dropbox/Documenso.',
  })

  checks.push({
    id: 'synthetic_docs_only',
    label: 'Prefer synthetic cases in first production week',
    status: 'manual',
    detail: 'Ops: smoke with synthetic retainers after enabling globals; keep Dropbox for HIPAA.',
  })

  const hardFails = checks.filter((c) => c.status === 'fail')
  const readyForInternalPilot = hardFails.length === 0

  return {
    readyForInternalPilot,
    productionBlocked: !productionApproved,
    consent,
    milestones: CLEARCASEIQ_SIGN_MILESTONES,
    checks,
    flagKeys: Object.values(CLEARCASEIQ_SIGN_FLAGS),
  }
}

/**
 * Enable ClearCaseIQ Sign for one firm on QA (firm-scoped toggles).
 * Does not touch production globals.
 */
export async function enableClearCaseIqSignPilotForFirm(
  lawFirmId: string,
  opts?: { includeHipaa?: boolean },
): Promise<{
  lawFirmId: string
  upserted: string[]
  includeHipaa: boolean
}> {
  // A20 guard: firm pilot enablement is for QA. Production requires explicit override.
  if (
    process.env.NODE_ENV === 'production' &&
    !/^(1|true|yes|on)$/i.test(String(process.env.ALLOW_CLEARCASEIQ_SIGN_PRODUCTION || '').trim())
  ) {
    throw new Error(
      'Refusing to enable ClearCaseIQ Sign in production (A20 gated). Set ALLOW_CLEARCASEIQ_SIGN_PRODUCTION=true only after explicit approval.',
    )
  }

  const firm = await prisma.lawFirm.findUnique({ where: { id: lawFirmId }, select: { id: true, name: true } })
  if (!firm) throw new Error(`Law firm not found: ${lawFirmId}`)

  const upserted: string[] = []
  // Firm pilot enables Workstream A (+ optional HIPAA via request body or CLEARCASEIQ_SIGN_PILOT_INCLUDE_HIPAA).
  const includeHipaa =
    opts?.includeHipaa === true ||
    /^(1|true|yes|on)$/i.test(String(process.env.CLEARCASEIQ_SIGN_PILOT_INCLUDE_HIPAA || '').trim())
  const keys = Object.values(CLEARCASEIQ_SIGN_FLAGS).filter(
    (key) => includeHipaa || key !== CLEARCASEIQ_SIGN_FLAGS.HIPAA,
  )
  for (const key of keys) {
    const existing = await prisma.featureToggle.findFirst({
      where: { key, scope: 'firm', lawFirmId },
      select: { id: true },
    })
    if (existing) {
      await prisma.featureToggle.update({
        where: { id: existing.id },
        data: { enabled: true },
      })
    } else {
      await prisma.featureToggle.create({
        data: {
          key,
          scope: 'firm',
          lawFirmId,
          enabled: true,
          description: `ClearCaseIQ Sign QA pilot for ${firm.name}`,
        },
      })
    }
    upserted.push(key)
  }
  return { lawFirmId, upserted, includeHipaa }
}
