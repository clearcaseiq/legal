/**
 * Runs the proposed qualification beside the live pre-routing gate and logs both.
 *
 * Read-only by construction: every query here is a find or count, and it never
 * calls `getShareAuthorization` (which migrates legacy authorizations into the
 * Consent table on read). The result is logged and returned; nothing routes,
 * notifies, charges or stores on it.
 *
 * Off unless QUALIFICATION_SHADOW=1, so shipping it adds no database reads.
 */
import { prisma } from './prisma'
import { logger } from './logger'
import type { NormalizedCase } from './case-normalization'
import type { RoutingGateResult } from './pre-routing-gate'
import { normalizeClaimTypeForSOL } from './solRules'
import { isAttorneyOwnedCase } from './attorney-case-origin'
import { SHARE_AUTHORIZATION_CONSENT_TYPE } from './consent-templates'
import { contactPhoneDigits, findRecentSubmittedCaseForContact, incidentDateFromFacts } from './contact-duplicates'
import { evaluateCaseFraud } from './fraud-gate'
import { loadUnderwritingInput } from './underwriting-input'
import { underwriteCase } from './underwriting-engine'
import { careReceived } from './treatment-episodes'
import { qualifyCase, type QualificationInput, type QualificationOutcome, type QualificationResult } from './qualification'

export function isQualificationShadowEnabled(): boolean {
  return process.env.QUALIFICATION_SHADOW === '1'
}

export interface GateOptionsForShadow {
  supportedJurisdictions: readonly string[]
  supportedClaimTypes: readonly string[]
}

/** The live gate's decision in the same vocabulary as the proposed outcomes. */
export function liveGateOutcome(gate: RoutingGateResult): QualificationOutcome {
  if (gate.pass) return 'qualified'
  return gate.status === 'needs_more_info' ? 'needs_info' : 'held_for_review'
}

export interface ShadowComparison {
  assessmentId: string
  live: { outcome: QualificationOutcome; reason?: string }
  proposed: QualificationResult
  /** True when the live gate and the proposed paid-lead outcome disagree on routing at all. */
  disagrees: boolean
}

export function compareDecisions(assessmentId: string, gate: RoutingGateResult, proposed: QualificationResult): ShadowComparison {
  const live = liveGateOutcome(gate)
  const routesLive = live === 'qualified'
  const routesProposed = proposed.paidLead.outcome === 'qualified' || proposed.paidLead.outcome === 'qualified_with_flags'
  return {
    assessmentId,
    live: { outcome: live, reason: gate.reason },
    proposed,
    disagrees: routesLive !== routesProposed,
  }
}

function parseFacts(raw: unknown): Record<string, any> {
  if (raw && typeof raw === 'object') return raw as Record<string, any>
  try {
    return JSON.parse(String(raw || '{}'))
  } catch {
    return {}
  }
}

/** The share authorization as the gate would read it, without the legacy migration write. */
async function sharingAuthorized(assessmentId: string, facts: Record<string, any>): Promise<boolean> {
  const rows = await prisma.consent.findMany({
    where: { assessmentId, consentType: SHARE_AUTHORIZATION_CONSENT_TYPE },
    select: { granted: true, revokedAt: true, expiresAt: true },
  })
  if (rows.some((row) => row.revokedAt)) return false
  const now = new Date()
  if (rows.some((row) => row.granted && (!row.expiresAt || row.expiresAt > now))) return true
  return facts.consents?.attorneyShare?.authorized === true
}

async function contactVerification(assessmentId: string, userId: string | null, facts: Record<string, any>) {
  const user = userId
    ? await prisma.user.findUnique({ where: { id: userId }, select: { email: true, phone: true, emailVerified: true } })
    : null
  const email = String(facts.plaintiffContext?.email || user?.email || '').trim().toLowerCase() || null
  const phone = String(facts.plaintiffContext?.phone || user?.phone || '').trim() || null
  const otps = await prisma.caseSubmitOtp.findMany({
    where: { assessmentId, verifiedAt: { not: null } },
    select: { channel: true, destination: true },
  })
  const digits = contactPhoneDigits(phone)
  const emailVerified =
    Boolean(email) &&
    ((user?.emailVerified === true && user.email.toLowerCase() === email) ||
      otps.some((otp) => otp.channel === 'email' && otp.destination.toLowerCase() === email))
  const phoneVerified = digits.length === 10 && otps.some((otp) => otp.channel === 'sms' && contactPhoneDigits(otp.destination) === digits)
  return { email, phone, emailVerified, phoneVerified }
}

export async function gatherQualificationInput(
  normalizedCase: NormalizedCase,
  options: GateOptionsForShadow,
): Promise<QualificationInput | null> {
  const assessmentId = normalizedCase.case_id
  const assessment = await prisma.assessment.findUnique({
    where: { id: assessmentId },
    select: { id: true, userId: true, claimType: true, facts: true, manualReviewStatus: true },
  })
  if (!assessment) return null
  const facts = parseFacts(assessment.facts)
  // The gate's alias map folds workplace, assault, toxic and other claims into
  // slip_and_fall; that form decides support only, never the incident category.
  const gateClaimType = normalizeClaimTypeForSOL(normalizedCase.claim_type)
  const state = normalizedCase.jurisdiction_state?.toUpperCase() || null

  const evidenceFiles = await prisma.evidenceFile.findMany({
    where: { assessmentId },
    select: {
      category: true, originalName: true, mimetype: true, processingStatus: true, isVerified: true, isHIPAA: true,
      aiClassification: true, ocrText: true, exifData: true, location: true, identityCheck: true,
    },
  })
  const complianceSetting = await prisma.complianceSetting.findUnique({ where: { key: 'global' } }).catch(() => null)
  const fraud = await evaluateCaseFraud({
    normalizedCase,
    assessment: { id: assessmentId, userId: assessment.userId },
    evidenceFiles,
    complianceHipaaAligned: Boolean(complianceSetting?.hipaaAligned),
  })

  const contact = await contactVerification(assessmentId, assessment.userId, facts)
  const duplicate = contact.email || contact.phone
    ? await findRecentSubmittedCaseForContact({
        email: contact.email,
        phone: contact.phone,
        claimType: assessment.claimType,
        incidentDate: incidentDateFromFacts(facts),
        excludeAssessmentId: assessmentId,
      })
    : null

  const uwInput = await loadUnderwritingInput(assessmentId)
  let underwriting: QualificationInput['underwriting'] = null
  try {
    underwriting = uwInput ? underwriteCase(uwInput) : null
  } catch (error: any) {
    logger.warn('Qualification shadow: underwriting failed', { assessmentId, error: error?.message })
  }

  const viability = (normalizedCase.rawPrediction as any)?.viability || null

  return {
    claimType: assessment.claimType,
    facts,
    underwriting,
    care: careReceived(facts),
    solStatus: normalizedCase.statute_of_limitations_status,
    jurisdictionState: state,
    jurisdictionSupported: Boolean(state && options.supportedJurisdictions.includes(state)),
    claimTypeSupported: Boolean(gateClaimType && options.supportedClaimTypes.some((t) => t.toLowerCase() === gateClaimType)),
    attorneyOwned: isAttorneyOwnedCase(facts),
    caseTypeConflicts: normalizedCase.case_type_conflicts || [],
    contact,
    sharingAuthorized: await sharingAuthorized(assessmentId, facts),
    medicalInformationOnFile: evidenceFiles.some((f) => f.category === 'medical_records' || f.category === 'bills'),
    duplicateOfAssessmentId: duplicate?.assessmentId ?? null,
    fraud: { hold: fraud.hold, score: fraud.score, signalCodes: fraud.signals.map((s) => s.code) },
    manualReviewReleased: assessment.manualReviewStatus === 'released',
    storedScores: viability
      ? { overall: viability.overall, liability: viability.liability, causation: viability.causation, damages: viability.damages }
      : null,
  }
}

/**
 * Compute and log the proposed decision next to the live one. Never throws:
 * a shadow failure must not affect the routing run that called it.
 */
export async function runQualificationShadow(params: {
  normalizedCase: NormalizedCase
  gateResult: RoutingGateResult
  options: GateOptionsForShadow
}): Promise<ShadowComparison | null> {
  if (!isQualificationShadowEnabled()) return null
  try {
    const input = await gatherQualificationInput(params.normalizedCase, params.options)
    if (!input) return null
    const comparison = compareDecisions(params.normalizedCase.case_id, params.gateResult, qualifyCase(input))
    logger.info('Qualification shadow decision', {
      assessmentId: comparison.assessmentId,
      version: comparison.proposed.version,
      category: comparison.proposed.category,
      live: comparison.live,
      readiness: comparison.proposed.readiness.ready,
      matching: comparison.proposed.matching,
      paidLead: comparison.proposed.paidLead,
      flags: comparison.proposed.flags.map((f) => `${f.code}:${f.class}`),
      caseStrength: comparison.proposed.caseStrength,
      disagrees: comparison.disagrees,
    })
    return comparison
  } catch (error: any) {
    logger.warn('Qualification shadow failed', { assessmentId: params.normalizedCase.case_id, error: error?.message })
    return null
  }
}
