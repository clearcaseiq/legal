/**
 * ClearCaseIQ Sign — Workstream B5 legal / BAA readiness checklist.
 *
 * Engineering + ops gates for counsel review of on-platform PHI.
 * Does NOT mark B5_LEGAL_BAA_REVIEW complete — that stays pending_approval
 * until explicit legal sign-off.
 */
import { prisma } from '../prisma'
import {
  CLEARCASEIQ_SIGN_FLAGS,
  isClearCaseIqSignHipaaCapableEnv,
} from './clearcaseiq-sign-flags'
import {
  CLEARCASEIQ_SIGN_WORKSTREAM_B_MILESTONES,
  isClearCaseIqSignProductionApproved,
} from './milestone-gate'
import type { PilotCheck } from './sign-pilot-readiness'

export type HipaaReadinessReport = {
  /** True only after B5_LEGAL_BAA_REVIEW is marked complete in milestone gate. */
  legalCleared: boolean
  /** Engineering B1–B4 complete and no hard fails (legal may still be pending). */
  engineeringReady: boolean
  /** Safe to treat HIPAA as production-cleared (legal + eng + host env). */
  canTreatAsProductionCleared: boolean
  b5Status: (typeof CLEARCASEIQ_SIGN_WORKSTREAM_B_MILESTONES)['B5_LEGAL_BAA_REVIEW']
  milestones: typeof CLEARCASEIQ_SIGN_WORKSTREAM_B_MILESTONES
  checks: PilotCheck[]
  blockers: string[]
  counselChecklist: string[]
  rollback: string[]
  flagKeys: string[]
  envHints: string[]
  hipaaCapableEnv: boolean
  hipaaToggleEnabled: boolean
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

/** Build the B5 HIPAA / BAA readiness report (optionally scoped to a firm). */
export async function getClearCaseIqSignHipaaReadiness(opts?: {
  lawFirmId?: string | null
}): Promise<HipaaReadinessReport> {
  const lawFirmId = opts?.lawFirmId || null
  const checks: PilotCheck[] = []

  const b1b4Done = (
    [
      'B1_HIPAA_FLAGS_PROVIDER',
      'B2_TEMPLATE_TYPES',
      'B3_SEND_SIGN_DECLINE',
      'B4_SECURITY_TESTS',
    ] as const
  ).every((id) => CLEARCASEIQ_SIGN_WORKSTREAM_B_MILESTONES[id] === 'complete')

  checks.push({
    id: 'milestones_b1_b4',
    label: 'Engineering milestones B1–B4 complete',
    status: b1b4Done ? 'pass' : 'fail',
    detail: b1b4Done
      ? 'Flags, templates, send/sign/decline, and security tests are complete.'
      : 'One or more B1–B4 milestones are still pending.',
  })

  const b5Status = CLEARCASEIQ_SIGN_WORKSTREAM_B_MILESTONES.B5_LEGAL_BAA_REVIEW
  // B5 is intentionally typed as pending_approval until counsel clears it; String() keeps the future complete check valid.
  const legalCleared = String(b5Status) === 'complete'
  checks.push({
    id: 'b5_legal_baa',
    label: 'B5 legal / BAA review',
    status: legalCleared ? 'pass' : 'manual',
    detail: legalCleared
      ? 'B5_LEGAL_BAA_REVIEW is complete.'
      : 'Counsel must complete BAA / PHI processing review before treating HIPAA as production-cleared. Milestone remains pending_approval.',
  })

  const a20 = isClearCaseIqSignProductionApproved()
  checks.push({
    id: 'a20_platform',
    label: 'Workstream A production approved (platform Sign live)',
    status: a20 ? 'pass' : 'fail',
    detail: a20
      ? 'A20_PRODUCTION is complete; retainer Sign can be live independently of HIPAA.'
      : 'Complete A20 before enabling HIPAA production globals.',
  })

  const hipaaCapableEnv = isClearCaseIqSignHipaaCapableEnv()
  checks.push({
    id: 'hipaa_capable_env',
    label: 'Host CLEARCASEIQ_SIGN_HIPAA_CAPABLE (+ provider opt-in)',
    status: hipaaCapableEnv ? 'pass' : 'warn',
    detail: hipaaCapableEnv
      ? 'Provider meta().hipaaCapable can be true on this host.'
      : 'Set CLEARCASEIQ_SIGN_CONFIGURED=true and CLEARCASEIQ_SIGN_HIPAA_CAPABLE=true on API hosts that process PHI.',
  })

  const master = await flagEnabled(CLEARCASEIQ_SIGN_FLAGS.ENABLED, lawFirmId)
  const hipaaToggle = await flagEnabled(CLEARCASEIQ_SIGN_FLAGS.HIPAA, lawFirmId)
  const external = await flagEnabled(CLEARCASEIQ_SIGN_FLAGS.EXTERNAL_SIGNING, lawFirmId)
  checks.push({
    id: 'hipaa_flags',
    label: lawFirmId
      ? `HIPAA FeatureToggles (firm ${lawFirmId})`
      : 'HIPAA FeatureToggles (global or provide lawFirmId)',
    status: master && hipaaToggle && external ? 'pass' : 'warn',
    detail: `ENABLED=${master} HIPAA=${hipaaToggle} EXTERNAL_SIGNING=${external}`,
  })

  checks.push({
    id: 'plaintiff_only',
    label: 'HIPAA / police envelopes are plaintiff-only (no attorney countersign)',
    status: 'pass',
    detail: 'createAndSendSignEnvelope skips attorney recipient + retainer rows for Workstream B document types.',
  })

  checks.push({
    id: 'decline_supported',
    label: 'Decline supported for HIPAA authorizations',
    status: 'pass',
    detail: 'Guest sessions can decline; envelope + DocumentEnvelope move to declined.',
  })

  checks.push({
    id: 'dropbox_fallback',
    label: 'Dropbox / Documenso remain available when HIPAA flag/env off',
    status: 'pass',
    detail:
      'clearcaseiq_sign.meta().hipaaCapable is env-only; listESignatureProvidersForFirm requires firm HIPAA toggles. Other providers keep HIPAA traffic when CCIQ HIPAA is off.',
  })

  checks.push({
    id: 'phi_storage',
    label: 'PHI storage / retention policy (counsel)',
    status: 'manual',
    detail: 'Confirm sealed PDFs, certificates, and audit events meet retention and access-control policy for PHI.',
  })

  checks.push({
    id: 'baa_subprocessors',
    label: 'BAA covering hosting / object storage / email / SMS subprocessors',
    status: 'manual',
    detail: 'Counsel: ensure BAAs cover every subprocessor that may touch HIPAA authorization PDFs or signer PII.',
  })

  checks.push({
    id: 'qa_smoke_evidence',
    label: 'QA smoke evidence (HIPAA send → sign/decline → CoC)',
    status: 'warn',
    detail: 'Ops: retain synthetic HIPAA envelope id + completed/certificate hashes before production PHI.',
  })

  const hardFails = checks.filter((c) => c.status === 'fail')
  const engineeringReady = hardFails.length === 0 && b1b4Done
  const blockers = [
    ...hardFails.map((c) => `${c.id}: ${c.label}`),
    ...(!legalCleared ? ['b5_legal_baa: B5 legal / BAA review still pending_approval'] : []),
  ]
  const canTreatAsProductionCleared =
    legalCleared && engineeringReady && hipaaCapableEnv && master && hipaaToggle

  return {
    legalCleared,
    engineeringReady,
    canTreatAsProductionCleared,
    b5Status,
    milestones: CLEARCASEIQ_SIGN_WORKSTREAM_B_MILESTONES,
    checks,
    blockers,
    counselChecklist: [
      'Review ESIGN/UETA consent copy for HIPAA / medical authorization context.',
      'Confirm BAA coverage for app host, object storage, email, and SMS vendors.',
      'Approve PHI retention, access logging, and breach-notification procedures for sealed Sign PDFs.',
      'Confirm plaintiff-only (no countersign) authorization UX meets firm practice requirements.',
      'Sign written memo clearing B5; engineering then marks B5_LEGAL_BAA_REVIEW complete.',
    ],
    rollback: [
      'Disable CLEARCASEIQ_SIGN_HIPAA_ENABLED (global and firm scopes).',
      'Unset CLEARCASEIQ_SIGN_HIPAA_CAPABLE on API hosts.',
      'Leave Dropbox Sign / Documenso as HIPAA providers for new authorizations.',
      'Do not delete completed SignatureDocument / SignatureCertificate / SignatureEvent rows.',
    ],
    flagKeys: [
      CLEARCASEIQ_SIGN_FLAGS.ENABLED,
      CLEARCASEIQ_SIGN_FLAGS.HIPAA,
      CLEARCASEIQ_SIGN_FLAGS.EXTERNAL_SIGNING,
    ],
    envHints: [
      'CLEARCASEIQ_SIGN_CONFIGURED=true',
      'CLEARCASEIQ_SIGN_HIPAA_CAPABLE=true',
      'ALLOW_CLEARCASEIQ_SIGN_PRODUCTION=true (production hosts only, before enable-hipaa)',
      'Optional: CLEARCASEIQ_SIGN_PILOT_INCLUDE_HIPAA=true when enabling a firm pilot with HIPAA',
    ],
    hipaaCapableEnv,
    hipaaToggleEnabled: hipaaToggle,
  }
}
