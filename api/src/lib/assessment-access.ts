/**
 * Read authorization for a single assessment.
 *
 * Assessment reads had no authorization at all: `GET /assessments/:id` and
 * `GET /assessments/:id/command-center` served a plaintiff's injury facts,
 * valuation bands and viability scores to any caller holding an id. Once a
 * plaintiff registers, their case is owned by a real account, so serving it
 * unauthenticated leaks an identified person's medical and financial detail.
 *
 * The wrinkle is that intake is deliberately anonymous. A visitor completes
 * `/assess` and lands on `/results/:id` before any account exists, so a blanket
 * auth requirement would break the funnel it is meant to protect. Access is
 * therefore scoped by whether the assessment has an owner yet:
 *
 *  - Owned by a user: the caller must be that user, an attorney the case was
 *    routed to, a member of the firm holding it, or an admin.
 *  - Not yet owned: the id alone allows a read until the case is sent for
 *    review. That is a capability URL and is treated as one — see
 *    `noIndexAssessmentResponse`. After submission, and for every write, the
 *    claim token minted for the browser that created the case is required.
 *  - Just submitted by a guest: submit moves the case onto a passwordless
 *    intake account and returns a claim token. That token keeps read access
 *    for the browser that sent the case, so "view the full report" does not
 *    bounce them to login. It does not authorize writes to an owned case.
 *
 * Kept separate from the route handlers so the plaintiff, attorney and mobile
 * read paths cannot drift into different answers about who may see a case.
 */

import type { Response } from 'express'
import { prisma } from './prisma'
import { logger } from './logger'
import { verifyClaimToken } from './claim-token'
import { isGuestCaseUserEmail } from './client-consent-guard'
import { isSpecialistRole } from './specialist-access'

export interface AssessmentAccessResult {
  allowed: boolean
  /** HTTP status to return when `allowed` is false. */
  status?: 401 | 403 | 404
  message?: string
  /** True when the assessment has no owner and was reached by id alone. */
  anonymous?: boolean
}

export type AssessmentAccessMode = 'read' | 'write'

/**
 * Whether `user` may access `assessmentId`.
 *
 * `user` is the decoded request user, or null/undefined for an unauthenticated
 * caller (i.e. behind `optionalAuthMiddleware`).
 */
export async function canAccessAssessment(
  assessmentId: string,
  user: { id: string; email?: string; role?: string } | null | undefined,
  mode: AssessmentAccessMode = 'read',
): Promise<AssessmentAccessResult> {
  const assessment = await prisma.assessment.findUnique({
    where: { id: assessmentId },
    select: {
      id: true,
      userId: true,
      lawFirmId: true,
      user: { select: { email: true } },
      leadSubmission: { select: { assignedAttorneyId: true, assignmentType: true, status: true, routingLocked: true } },
    },
  })
  if (!assessment) return { allowed: false, status: 404, message: 'Assessment not found' }

  // Pre-account intake. The id is the credential; nothing more can be checked.
  // Uploading evidence during anonymous intake attaches the assessment to a
  // synthetic guest-case user (`guest+<id>@caseiq.local`) so the file has an
  // owner row. That is not a real account, so the case is still reachable by id
  // alone — treat it as anonymous rather than locking the guest out with a 401
  // the moment they add a document (the pre-account funnel must keep working).
  const ownerless = !assessment.userId || (!!assessment.user?.email && isGuestCaseUserEmail(assessment.user.email))

  // Once the case is sent for review its id is shown to attorneys with an offer,
  // so it no longer stands in for the claimant. Reads then take the claim token
  // (accepted by `enforceAssessmentAccess`) or a caller the checks below admit.
  // Writes already require the claim token for every ownerless case.
  if (ownerless && !(mode === 'read' && assessment.leadSubmission)) return { allowed: true, anonymous: true }

  if (!user) {
    return {
      allowed: false,
      status: 401,
      message: ownerless ? 'Sign in, or continue from the browser that started this case' : 'Authentication required',
    }
  }
  if (user.role === 'admin') return { allowed: true }
  if (assessment.userId === user.id) return { allowed: true }

  // Case Assistance specialists work the pre-routing queue and already read
  // everything else on these cases — facts, contact details, medical and wage
  // figures — through the assistance workspace. Documents were the one thing
  // they could not open, which left them chasing files they had already been
  // sent. Scoped to the same visibility rule the assistance router uses, so a
  // specialist reaches their own cases and the unassigned pool, not the queue
  // at large. (Admins are already allowed above, in their supervisory role.)
  if (isSpecialistRole(user)) {
    const assistance = await prisma.caseAssistance.findUnique({
      where: { assessmentId: assessment.id },
      select: { assignedSpecialistId: true },
    })
    if (
      assistance &&
      (!assistance.assignedSpecialistId || assistance.assignedSpecialistId === user.id)
    ) {
      return { allowed: true }
    }
  }

  // Attorneys and firm staff reach cases through the routing record rather than
  // ownership, so resolve the caller's attorney identity and firm membership.
  const [attorney, memberships] = await Promise.all([
    prisma.attorney.findFirst({
      where: { OR: [{ claimedByUserId: user.id }, ...(user.email ? [{ email: user.email }] : [])] },
      select: { id: true, lawFirmId: true },
    }),
    prisma.firmMember.findMany({
      where: { userId: user.id, status: 'active' },
      select: { lawFirmId: true },
    }),
  ])

  // The routing engine sets assignedAttorneyId and stamps the firm when it
  // *offers* a case, and decline/expiry never clear either. Both only mean the
  // case is held once it is locked, which acceptance, an attorney's own case
  // and a signed retainer set and routing never does.
  const lead = assessment.leadSubmission
  const held = !lead || lead.routingLocked === true
  if (attorney) {
    if (held && lead?.assignedAttorneyId === attorney.id) return { allowed: true }
    // Only an accepted relationship reaches the case itself. A pending offer is
    // reviewed through the attorney dashboard's de-identified lead preview;
    // these reads and writes serve the identified case, its documents and
    // insights. Terminal offers confer no access at all.
    const intro = await prisma.introduction.findFirst({
      where: { assessmentId, attorneyId: attorney.id, status: 'ACCEPTED' },
      select: { id: true, status: true },
    })
    if (intro) return { allowed: true }
  }

  // Firm access comes only from an active FirmMember row. Attorney.lawFirmId is
  // denormalized profile data and can outlive suspension/removal from the firm;
  // treating it as membership let a stale profile keep reading firm cases.
  const firmIds = new Set(memberships.map((m) => m.lawFirmId))
  if (held && assessment.lawFirmId && firmIds.has(assessment.lawFirmId)) {
    // A stamp left by an offer to another firm survives a rival's acceptance.
    if (!lead?.assignedAttorneyId) return { allowed: true }
    const holderInFirm = await prisma.attorney.count({
      where: {
        id: lead.assignedAttorneyId,
        OR: [
          { lawFirmId: assessment.lawFirmId },
          { firmMemberships: { some: { lawFirmId: assessment.lawFirmId, status: 'active' } } },
        ],
      },
    })
    if (holderInFirm > 0) return { allowed: true }
  }

  return { allowed: false, status: 403, message: 'Not authorized to view this assessment' }
}

/**
 * Whether the caller may change the claimant's own intake answers (estimates,
 * treatment status, notes).
 *
 * Before submission an ownerless case is written with the claim token minted
 * for the browser that started it, so the anonymous funnel keeps working
 * without the id itself being a credential. Once it is sent for review only the
 * signed-in owner may write, even when a phone-only submission left the case on
 * its guest owner.
 */
export async function canWriteClaimantIntake(
  assessmentId: string,
  user: { id: string } | null | undefined,
  claimToken?: string | null,
): Promise<AssessmentAccessResult> {
  const assessment = await prisma.assessment.findUnique({
    where: { id: assessmentId },
    select: { id: true, userId: true, user: { select: { email: true } }, leadSubmission: { select: { id: true } } },
  })
  if (!assessment) return { allowed: false, status: 404, message: 'Assessment not found' }
  if (assessment.userId && user?.id === assessment.userId) return { allowed: true }

  const ownerless = !assessment.userId || isGuestCaseUserEmail(assessment.user?.email || '')
  if (!ownerless) return { allowed: false, status: 403, message: 'Unauthorized to update this assessment' }
  if (assessment.leadSubmission) {
    return { allowed: false, status: 401, message: 'Sign in to update a case that has been sent for review' }
  }
  const token = claimToken?.trim()
  if (!token || verifyClaimToken(token) !== assessmentId) {
    return { allowed: false, status: 401, message: 'Sign in, or continue from the browser that started this case' }
  }
  return { allowed: true, anonymous: true }
}

/** Backward-compatible read-only entry point for callers that only fetch data. */
export async function canReadAssessment(
  assessmentId: string,
  user: { id: string; email?: string; role?: string } | null | undefined,
): Promise<AssessmentAccessResult> {
  return canAccessAssessment(assessmentId, user, 'read')
}

/**
 * Mark a response as non-indexable.
 *
 * An anonymous results page is reachable by id alone, which makes it a
 * capability URL. If a crawler ever reaches one, the case detail becomes a
 * public document — and under California's SB 37 definition of an
 * advertisement, a publicly reachable page carrying a settlement estimate is an
 * advertisement subject to disclosure requirements it does not satisfy.
 */
export function noIndexAssessmentResponse(res: Response): void {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive')
}

/**
 * Apply the access decision to a response.
 *
 * Returns true when the caller may proceed; when false, the response has
 * already been sent.
 */
export async function enforceAssessmentReadAccess(params: {
  assessmentId: string
  user: { id: string; email?: string; role?: string } | null | undefined
  res: Response
  route: string
  access?: AssessmentAccessMode
  /** Signed claim token from the browser that submitted this case. Read only. */
  claimToken?: string | null
}): Promise<boolean> {
  return (await enforceAssessmentAccess(params)).allowed
}

export interface EnforcedAssessmentAccess {
  allowed: boolean
  /**
   * The caller reached the case by its id alone: no owner, assignment, firm or
   * claim token stands behind the read. The claimant's contact details are not
   * theirs to see.
   */
  idOnly: boolean
}

/** `enforceAssessmentReadAccess`, also saying whether the caller holds anything beyond the id. */
export async function enforceAssessmentAccess(params: Parameters<typeof enforceAssessmentReadAccess>[0]): Promise<EnforcedAssessmentAccess> {
  const access = params.access ?? 'read'
  const decision = await canAccessAssessment(params.assessmentId, params.user, access)
  const claimToken = (params.claimToken ?? (params.res as any).req?.get?.('x-case-claim'))?.trim()
  const claimMatches = !!claimToken && verifyClaimToken(claimToken) === params.assessmentId

  if (decision.allowed) {
    // An ownerless case's id travels in URLs and to attorneys; it is not proof
    // of being the claimant. Changing the case takes the token minted for the
    // browser that started it.
    if (decision.anonymous && access === 'write' && !claimMatches) {
      params.res.status(401).json({ error: 'Sign in, or continue from the browser that started this case' })
      return { allowed: false, idOnly: false }
    }
    if (decision.anonymous) noIndexAssessmentResponse(params.res)
    return { allowed: true, idOnly: Boolean(decision.anonymous) && !claimMatches }
  }

  if (access === 'read' && decision.status !== 404 && claimMatches) {
    noIndexAssessmentResponse(params.res)
    return { allowed: true, idOnly: false }
  }

  if (decision.status === 403) {
    logger.warn('Blocked unauthorized assessment read', {
      assessmentId: params.assessmentId,
      userId: params.user?.id ?? null,
      route: params.route,
    })
  }
  params.res.status(decision.status || 403).json({ error: decision.message || 'Not authorized' })
  return { allowed: false, idOnly: false }
}

const CONTACT_FIELDS = ['firstName', 'lastName', 'fullName', 'name', 'email', 'phone', 'preferredContactMethod', 'address', 'dateOfBirth']

/**
 * The case facts without the claimant's name and contact details, for a caller
 * who reached the case by id alone. The id travels in links, emails and
 * browser history; the person's email and phone should not travel with it.
 */
export function withoutClaimantContact<T>(facts: T): T {
  if (!facts || typeof facts !== 'object') return facts
  const out: any = { ...(facts as any) }
  if (out.plaintiffContext && typeof out.plaintiffContext === 'object') {
    out.plaintiffContext = { ...out.plaintiffContext }
    for (const field of CONTACT_FIELDS) delete out.plaintiffContext[field]
  }
  if (out.intakeData && typeof out.intakeData === 'object' && 'contact' in out.intakeData) {
    const { contact: _contact, ...rest } = out.intakeData
    out.intakeData = rest
  }
  return out
}
