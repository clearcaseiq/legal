import { Router, type Response as ExpressResponse } from 'express'
import { createHash } from 'crypto'
import { z } from 'zod'
import { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma'
import { AssessmentWrite, AssessmentUpdate, RequestCaseSubmitOtp, SubmitCaseForReview } from '../lib/validators'
import { consumeCaseSubmitOtp, isCaseSubmitOtpRequired, issueCaseSubmitOtp, verifyCaseSubmitOtp } from '../lib/case-submit-otp'
import { CAPTCHA_FAILED_RESPONSE, captchaTokenFrom, verifyTurnstile } from '../lib/turnstile'
import { findRecentSubmittedCaseForContact, incidentDateFromFacts } from '../lib/contact-duplicates'
import { logger } from '../lib/logger'
import { caseOriginFromIp } from '../lib/case-origin'
import {
  addSuggestedDocument,
  listSuggestedDocuments,
  notifySuggestedDocument,
  removeSuggestedDocument,
} from '../lib/suggested-documents'
import { emailVerifiedByAttorneyId } from '../lib/attorney-email-verified'
import { optionalAuthMiddleware, authMiddleware, AuthRequest } from '../lib/auth'
import { canWriteClaimantIntake, enforceAssessmentAccess, enforceAssessmentReadAccess, withoutClaimantContact } from '../lib/assessment-access'
import { serializeCaseFacts, updateCaseFacts, type CaseFacts } from '../lib/case-facts'
import { assignReferenceCode, ensureReferenceCode } from '../lib/case-reference'
import { caseClaimHeader, createClaimToken, verifyClaimToken } from '../lib/claim-token'
import { claimCaseWithToken } from '../lib/case-claim'
import { recordCaseChange } from '../lib/data-authority'
import { webUrl } from '../lib/app-url'
import { cancelReportReadyForAssessment, caseReportUrl } from '../lib/report-ready'
import {
  ATTORNEY_PARTICIPATION_DISCLOSURE_VERSION,
  PLATFORM_DISCLOSURE_CONSENT_TYPE,
  getConsentTemplate,
} from '../lib/consent-templates'
import { recordShareAuthorization, withdrawShareAuthorization } from '../lib/share-authorization'
import {
  requireClientConsentsMiddleware,
  requireVerifiedEmailMiddleware,
  isGuestCaseUserEmail,
} from '../lib/client-consent-guard'
import { assessmentContactEmails, isTransferableCaseOwner } from '../lib/guest-case-adoption'
import { findOrCreateIntakeUser } from '../lib/intake-account'
import { plaintiffContextFromIntake, updateClaimantContact } from '../lib/claimant-contact'
import { normalizeSmsConsentLocale, recordSmsConsent } from '../lib/sms-consent'
import { analyzeCaseWithChatGPT, CaseAnalysisRequest } from '../services/chatgpt'
import {
  IDEMPOTENCY_HEADER,
  assessmentCreationKey,
  isUniqueViolation,
  parseIdempotencyKey,
} from '../lib/assessment-idempotency'
import { startAssessmentRouting } from '../lib/assessment-routing'
import { generateSceneImageForAssessment } from '../services/incident-scene'
import { buildCaseCommandCenter } from '../lib/case-command-center'
import {
  approvePendingRankedBatch,
  declinePendingRankedBatch,
  getPendingRankedBatch,
  placeAssessmentInManualReview,
  proposeInitialBatchForApproval,
  runEscalationWave
} from '../lib/routing-lifecycle'
import {
  CLAIMANT_REPRESENTED_NOTE,
  CLAIMANT_REPRESENTED_REASON,
  claimantReportsRetainedLawyer,
} from '../lib/claimant-representation'
import { getConfiguredWaveSize, getMatchingRules } from '../lib/matching-rules-config'
import { validateCaseTypeFromFacts } from '../lib/case-type-validation'
import { buildMedicalProfile } from '../lib/medical-profile'
import { underwriteCase, reconcileValueBandsWithUnderwriting } from '../lib/underwriting-engine'
import { intakeLimiter } from '../lib/rate-limits'
import { upsertMedicalStatus } from '../lib/medical-record'
import { syncCaseStage } from '../lib/case-stage'
import { runCaseRecalculation } from '../lib/case-recalculation'
import { buildCaseValueHistory } from '../lib/case-value-history'
import {
  requestedDocLabel,
  isRequestedDocFulfilled,
  countRequestUploads,
  evidenceCategoryForRequestKey,
  requestUploadSubcategory,
  parseRequestedDocs,
  parseClientNotes,
  CLIENT_NOTE_MAX_LENGTH,
} from '../lib/document-request-status'
import { loadSpecialistDocumentRequest } from '../lib/specialist-document-requests'
import { reconcileOrphanClientDocumentTasks } from '../lib/document-request-create'
import { deliverDirectNotification } from '../lib/platform-notifications'
import { notifyAttorneyInApp } from '../lib/case-notifications'
import { ATTORNEY_EVENTS } from '../lib/notification-events'
import { plaintiffSignatureDocList } from '../lib/esign/plaintiff-doc-list'

const router = Router()

/**
 * The signed-in user when they are a claimant. An admin or attorney testing the
 * claimant flow in the same browser must not become the owner of the case they
 * file, so on intake and submit they are treated like a guest.
 */
function claimantUser(req: AuthRequest) {
  return req.user && req.user.role === 'user' ? req.user : undefined
}

const DamageEstimates = z.object({
  medicalBillsEstimate: z.number().min(0).optional(),
  lostWagesEstimate: z.number().min(0).optional(),
  outOfPocketEstimate: z.number().min(0).optional(),
  propertyDamageEstimate: z.number().min(0).optional(),
  futureTreatmentEstimate: z.number().min(0).optional(),
  // Whether the plaintiff confirms the uploaded bills cover all treatment so far.
  // Drives the documented-vs-estimate decision rule in case recalculation.
  billsComplete: z.boolean().optional(),
  notes: z.string().trim().max(1000).optional(),
})

function parsePredictionExplain(value: string) {
  const parsed = JSON.parse(value)
  if (Array.isArray(parsed)) return { explainability: parsed, underwriting: null }
  return {
    explainability: Array.isArray(parsed?.explainability) ? parsed.explainability : parsed,
    underwriting: parsed?.underwriting ?? null
  }
}

/**
 * Value a case that has not been created yet, and store nothing.
 *
 * The intake wizard shows a settlement range on its final step, before the
 * assessment exists. With nothing to ask, it computed its own in the browser:
 * the medical-bill bracket midpoint times 0.8 and 2.4. That formula knows
 * nothing about liability, venue, severity, treatment, documentation or
 * coverage, so it disagreed with the modelled band the claimant saw seconds
 * later — $24,000-$72,000 at intake against $22,000-$50,000 on the snapshot for
 * one delayed-diagnosis case.
 *
 * The direction is the damaging one. A 2.4x ceiling on raw bills overstates
 * exactly the cases where liability or causation is contested, so the real
 * number almost always lands lower and the product appears to take money away
 * from a claimant who did nothing wrong. It also inverts the rule the rest of
 * the valuation is built on: an unevidenced estimate should only ever be
 * revised upward.
 *
 * This deliberately sits alongside the create route and shares its schema and
 * its fact enrichment. Accepting the same body the wizard is about to submit is
 * the point: a preview built from a second mapping would drift from the stored
 * valuation just as surely as a second formula did, only less visibly.
 */
router.post('/preview', intakeLimiter, optionalAuthMiddleware, async (req: AuthRequest, res) => {
  try {
    // The create route's schema, less the consent gate. The preview renders on
    // the consent step itself, so demanding accepted terms before showing an
    // estimate would invert the flow. Consents are not a valuation input, so
    // dropping them changes the fact mapping in no way that reaches a number.
    const parsed = AssessmentWrite.omit({ consents: true }).safeParse(req.body)
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid input', details: parsed.error.flatten() })
    }

    const enrichedFacts = {
      ...parsed.data,
      caseTypeValidation: validateCaseTypeFromFacts(parsed.data.claimType, parsed.data as Record<string, unknown>),
      medicalProfile: buildMedicalProfile(parsed.data as Record<string, unknown>),
    }

    const underwriting = underwriteCase({
      claimType: parsed.data.claimType,
      venueState: parsed.data.venue.state,
      venueCounty: parsed.data.venue.county ?? null,
      facts: enrichedFacts,
      // Nothing is uploaded yet. Passing no files is honest rather than
      // pessimistic: the documentation score stays low and the band stays wide,
      // which is the correct shape for a case with nothing on file.
      evidenceFiles: [],
    } as any)

    const bands = reconcileValueBandsWithUnderwriting(null, underwriting.settlement, underwriting.liability)

    res.json({
      settlement: {
        low: underwriting.settlement.low,
        expected: underwriting.settlement.expected,
        high: underwriting.settlement.high,
      },
      trial: { low: bands.trial.p25, expected: bands.trial.median, high: bands.trial.p75 },
      liabilityGrade: underwriting.liability.grade,
      documentationScore: underwriting.documentation.score,
      modelVersion: underwriting.modelVersion,
      preliminary: true,
    })
  } catch (error: any) {
    // A preview is never worth failing intake over. The client shows no figure
    // rather than falling back to a formula of its own.
    logger.warn('Valuation preview failed', { error: error?.message || String(error) })
    res.status(503).json({ error: 'Preview unavailable', code: 'preview_unavailable' })
  }
})

// Create new assessment
router.post('/', optionalAuthMiddleware, async (req: AuthRequest, res) => {
  try {
    const idempotency = parseIdempotencyKey(req.headers[IDEMPOTENCY_HEADER])
    if (!idempotency.ok) {
      return res.status(400).json({ error: idempotency.error, code: 'invalid_idempotency_key' })
    }
    const parsed = AssessmentWrite.safeParse(req.body)
    if (!parsed.success) {
      return res.status(400).json({ 
        error: 'Invalid input', 
        details: parsed.error.flatten() 
      })
    }

    const intakeContact = plaintiffContextFromIntake(parsed.data.intakeData)
    const enrichedFacts = {
      ...parsed.data,
      ...(Object.keys(intakeContact).length
        ? { plaintiffContext: { ...intakeContact, ...(parsed.data.plaintiffContext || {}) } }
        : {}),
      caseTypeValidation: validateCaseTypeFromFacts(parsed.data.claimType, parsed.data as Record<string, unknown>),
      // Canonical provenance-tagged medical profile from the structured intake.
      // Self-reported at creation; the document pipeline confirms/adds documented
      // findings during recalculation.
      medicalProfile: buildMedicalProfile(parsed.data as Record<string, unknown>),
    }

    const claimant = claimantUser(req)
    const creationKey = idempotency.key ? assessmentCreationKey(idempotency.key, claimant?.id) : null

    // A retry, double click or concurrent submit of the same intake gets the case
    // the first request created. None of the side effects below run again.
    const replay = async (existingId: string) => {
      const existing = await prisma.assessment.findUnique({
        where: { id: existingId },
        select: { id: true, userId: true, status: true, createdAt: true, referenceCode: true },
      })
      if (!existing) return res.status(409).json({ error: 'Submission conflict. Please try again.', code: 'idempotency_conflict' })
      // A guest case later claimed by an account is no longer the guest's to replay.
      if ((existing.userId ?? null) !== (claimant?.id ?? null)) {
        return res.status(409).json({ error: 'This submission key was already used.', code: 'idempotency_key_reused' })
      }
      let claimToken: string | null = null
      if (!claimant) {
        try {
          claimToken = createClaimToken(existing.id)
        } catch (tokenError) {
          logger.warn('Failed to mint claim token for replayed guest case', { assessmentId: existing.id, error: tokenError })
        }
      }
      logger.info('Assessment create replayed', { assessmentId: existing.id })
      res.set('Idempotent-Replayed', 'true')
      return res.json({
        assessment_id: existing.id,
        reference_code: existing.referenceCode ?? (await assignReferenceCode(existing.id)),
        status: existing.status,
        created_at: existing.createdAt,
        replayed: true,
        ...(claimToken ? { claim_token: claimToken } : {}),
      })
    }

    const keyedCase = async () =>
      creationKey
        ? prisma.assessmentCreationKey.findUnique({ where: { key: creationKey }, select: { assessmentId: true } })
        : null

    const prior = await keyedCase()
    if (prior) return replay(prior.assessmentId)

    let assessment
    try {
      // The nested key row commits with the case or not at all, so a concurrent
      // duplicate rolls back its own case when the key insert conflicts.
      assessment = await prisma.assessment.create({
        data: {
          userId: claimant?.id, // Associate with user if logged in
          claimType: parsed.data.claimType,
          venueState: parsed.data.venue.state,
          venueCounty: parsed.data.venue.county ?? null,
          status: 'DRAFT',
          facts: serializeCaseFacts(enrichedFacts),
          lastWriteSource: 'web',
          ...(creationKey ? { creationKey: { create: { key: creationKey } } } : {}),
          ...caseOriginFromIp(req.ip),
        }
      })
    } catch (createError) {
      if (creationKey && isUniqueViolation(createError)) {
        const winner = await keyedCase()
        if (winner) return replay(winner.assessmentId)
      }
      throw createError
    }

    // `keyed` measures how much traffic still comes from clients without an
    // Idempotency-Key (older bundles), which retries cannot deduplicate.
    logger.info('Assessment created', { assessmentId: assessment.id, claimType: assessment.claimType, keyed: Boolean(creationKey) })

    // Mint the human-friendly reference code up front so it is available the
    // moment the case exists (support lookups, the report header, etc.).
    const referenceCode = await assignReferenceCode(assessment.id)

    // The disclosure is acknowledged before an assessment exists, so the browser
    // holds it until there is a case to attach it to. Recorded here rather than
    // left in localStorage: it is the only point at which a claimant is told we
    // are not a law firm before answering questions, and an acknowledgement that
    // a cleared cache erases is not a record of anything. Best-effort, because
    // losing the case over an audit insert would be the worse failure.
    if (parsed.data.platformDisclosureAckAt) {
      const template = getConsentTemplate(PLATFORM_DISCLOSURE_CONSENT_TYPE)
      if (template) {
        const acknowledgedAt = new Date(parsed.data.platformDisclosureAckAt)
        void prisma.consent
          .create({
            data: {
              userId: claimant?.id ?? null,
              assessmentId: assessment.id,
              consentType: PLATFORM_DISCLOSURE_CONSENT_TYPE,
              version: template.version,
              documentId: template.documentId,
              granted: true,
              grantedAt: Number.isNaN(acknowledgedAt.getTime()) ? new Date() : acknowledgedAt,
              signatureMethod: 'clicked',
              consentText: template.content,
              consentHash: createHash('sha256').update(template.content).digest('hex'),
              ipAddress: req.ip || undefined,
              userAgent: req.get('User-Agent') || undefined,
              metadata: JSON.stringify({ context: 'intake_start' }),
            },
          })
          .catch((consentError: unknown) =>
            logger.error('Failed to record platform disclosure acknowledgement', {
              assessmentId: assessment.id,
              error: consentError instanceof Error ? consentError.message : String(consentError),
            })
          )
      }
    }

    // Kick off LLM analysis on submission (non-blocking)
    void (async () => {
      try {
        const analysisRequest: CaseAnalysisRequest = {
          assessmentId: assessment.id,
          caseData: {
            ...enrichedFacts,
            evidence: []
          }
        }

        const analysisResult = await analyzeCaseWithChatGPT(analysisRequest)
        await prisma.assessment.update({
          where: { id: assessment.id },
          data: {
            chatgptAnalysis: JSON.stringify(analysisResult),
            chatgptAnalysisDate: new Date()
          }
        })
      } catch (analysisError: any) {
        logger.error('Failed to generate ChatGPT analysis on submission', { 
          error: analysisError.message,
          assessmentId: assessment.id 
        })
      }
    })()
    
    // A guest's browser is the only holder of this case until they register. The
    // token lets sign-up keep this exact case even under a different email.
    let claimToken: string | null = null
    if (!claimant) {
      try {
        claimToken = createClaimToken(assessment.id)
      } catch (tokenError) {
        logger.warn('Failed to mint claim token for new guest case', { assessmentId: assessment.id, error: tokenError })
      }
    }

    res.json({ 
      assessment_id: assessment.id,
      reference_code: referenceCode,
      status: assessment.status,
      created_at: assessment.createdAt,
      ...(claimToken ? { claim_token: claimToken } : {}),
    })
  } catch (error: any) {
    logger.error('Failed to create assessment', { error })
    const isDev = process.env.NODE_ENV !== 'production'
    const msg = error?.message || ''
    const isDbError = /connect|ECONNREFUSED|ETIMEDOUT|unknown database|Access denied/i.test(msg)
    res.status(500).json({
      error: isDev && isDbError
        ? 'Database unavailable. Start MySQL (e.g. docker-compose up -d db) and ensure DATABASE_URL in api/.env is correct.'
        : (isDev ? msg : 'Internal server error')
    })
  }
})

router.post('/:id/damage-estimates', optionalAuthMiddleware, async (req: AuthRequest, res) => {
  try {
    const id = req.params.id
    const parsed = DamageEstimates.safeParse(req.body)
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Invalid damage estimates',
        details: parsed.error.flatten(),
      })
    }

    const writable = await canWriteClaimantIntake(id, req.user, req.get('x-case-claim'))
    if (!writable.allowed) return res.status(writable.status || 403).json({ error: writable.message })

    const estimates = parsed.data
    const written = await updateCaseFacts({
      assessmentId: id,
      source: 'web',
      action: 'damage_estimates_saved',
      entityType: 'damages',
      actor: { type: 'user', id: req.user?.id ?? null },
      columns: { status: 'IN_PROGRESS' },
      mutate: (facts) => {
        const damages = (facts.damages || {}) as Record<string, unknown>
        const medicalEstimate = estimates.medicalBillsEstimate ?? Number(damages.estimated_med_charges || 0)
        const wageEstimate = estimates.lostWagesEstimate ?? Number(damages.estimated_wage_loss || 0)
        return {
          ...facts,
          damages: {
            ...damages,
            estimated_med_charges: medicalEstimate,
            estimated_wage_loss: wageEstimate,
            estimated_out_of_pocket: estimates.outOfPocketEstimate ?? Number(damages.estimated_out_of_pocket || 0),
            estimated_property_damage:
              estimates.propertyDamageEstimate ?? Number(damages.estimated_property_damage || 0),
            estimated_future_med_charges:
              estimates.futureTreatmentEstimate ?? Number(damages.estimated_future_med_charges || 0),
            damage_estimate_notes: estimates.notes ?? damages.damage_estimate_notes,
            // Persist the self-reported figure and completeness signal; the authoritative
            // med_charges/source/discrepancy are derived in runCaseRecalculation below.
            intake_med_charges: medicalEstimate,
            bills_complete: estimates.billsComplete ?? damages.bills_complete ?? false,
            med_charges: Math.max(Number(damages.extracted_med_charges || 0), medicalEstimate),
            wage_loss: Math.max(Number(damages.extracted_wage_loss || 0), wageEstimate),
          },
        }
      },
    })

    const recalculation = await runCaseRecalculation(id, 'plaintiff_damage_estimates')
    const updated = await prisma.assessment.findUnique({ where: { id } })
    res.json({
      assessmentId: id,
      facts: updated ? JSON.parse(updated.facts) : written?.facts,
      recalculation,
    })
  } catch (error: any) {
    logger.error('Failed to save plaintiff damage estimates', {
      assessmentId: req.params.id,
      error: error?.message,
    })
    res.status(500).json({ error: 'Failed to save damage estimates' })
  }
})

/**
 * The claimant reports whether they are still treating.
 *
 * Their answer is what unfreezes the Treatment milestone on their own case
 * status. Until now only the firm could record this, on the medical timeline
 * panel, and on a case where nobody did the milestone stayed amber for the life
 * of the matter — which read to the claimant as though their uploads were
 * incomplete.
 *
 * Deliberately coarser than the firm's control. "I have finished treatment"
 * writes `completed`, not `mmi`: maximum medical improvement is a clinical
 * determination a treating physician makes, and letting a claimant assert it
 * would put a term of art with valuation consequences in the hands of someone
 * who has not been told what it means. `completed` is enough to advance the
 * stage, and the firm can still upgrade it to MMI when the records support that.
 */
router.post('/:id/treatment-status', optionalAuthMiddleware, async (req: AuthRequest, res) => {
  try {
    const id = req.params.id
    const parsed = z.object({ stillTreating: z.boolean() }).safeParse(req.body)
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid treatment status', details: parsed.error.flatten() })
    }

    const writable = await canWriteClaimantIntake(id, req.user, req.get('x-case-claim'))
    if (!writable.allowed) return res.status(writable.status || 403).json({ error: writable.message })

    const { stillTreating } = parsed.data
    await upsertMedicalStatus(
      id,
      { stillTreating, treatmentStatus: stillTreating ? 'treating' : 'completed' },
      { actorId: req.user?.id ?? null, source: 'web' },
    )

    // The stage engine reads `treatmentComplete`, which this just moved, so the
    // claimant's pipeline reflects the answer on their next load rather than
    // waiting for whatever unrelated event would next have triggered a sync.
    const caseStage = await syncCaseStage(id, { source: 'system' })

    res.json({ ok: true, stillTreating, caseStage })
  } catch (error: any) {
    logger.error('Failed to save claimant treatment status', {
      assessmentId: req.params.id,
      error: error?.message,
    })
    res.status(500).json({ error: 'Failed to save treatment status' })
  }
})

// Update assessment
router.patch(
  '/:id',
  authMiddleware,
  requireClientConsentsMiddleware(),
  requireVerifiedEmailMiddleware(),
  async (req: AuthRequest, res) => {
  try {
    const id = req.params.id
    logger.info('Assessment update request', { assessmentId: id, userId: req.user.id, bodyKeys: Object.keys(req.body) })
    
    const parsed = AssessmentUpdate.safeParse(req.body)
    
    if (!parsed.success) {
      logger.error('Assessment update validation failed', { 
        assessmentId: id, 
        errors: parsed.error.flatten(),
        body: req.body 
      })
      return res.status(400).json({ 
        error: 'Invalid input', 
        details: parsed.error.flatten() 
      })
    }

    // Get current facts and merge with updates
    const current = await prisma.assessment.findUnique({ where: { id } })
    if (!current) {
      return res.status(404).json({ error: 'Assessment not found' })
    }

    // Check if user owns this assessment (if assessment has a userId)
    if (current.userId && current.userId !== req.user.id) {
      return res.status(403).json({ error: 'Unauthorized to update this assessment' })
    }

    const written = await updateCaseFacts({
      assessmentId: id,
      source: 'web',
      action: 'facts_edited',
      entityType: 'assessment',
      summary: `Claimant edited ${Object.keys(parsed.data).join(', ')}`,
      actor: { type: 'user', id: req.user.id },
      columns: {
        status: 'IN_PROGRESS',
        ...(parsed.data.venue
          ? { venueState: parsed.data.venue.state, venueCounty: parsed.data.venue.county ?? null }
          : {}),
      },
      mutate: (facts) => {
        // Shallow, top-level merge: a key present in the body replaces its whole
        // subtree rather than being deep-merged into it.
        const next: CaseFacts = { ...facts, ...parsed.data }
        next.caseTypeValidation = validateCaseTypeFromFacts(
          (next.claimType as string) || current.claimType,
          next as Record<string, unknown>,
        )
        return next
      },
    })
    // `any` to match what `JSON.parse` used to hand the analysis request, which
    // takes a fully-typed case payload this loose document cannot prove it is.
    const updatedFacts: any = written?.facts ?? {}

    logger.info('Assessment updated', { assessmentId: id })

    // The stored prediction is what both dashboards show; without this, a
    // plaintiff's edit (e.g. insurance) left the value stale on every surface.
    void runCaseRecalculation(id, 'plaintiff_case_edit')

    // Re-run LLM analysis after edits (non-blocking)
    void (async () => {
      try {
        const assessmentWithEvidence = await prisma.assessment.findUnique({
          where: { id },
          include: { evidenceFiles: true }
        })

        if (!assessmentWithEvidence) return

        const evidenceData = (assessmentWithEvidence.evidenceFiles || []).map((file: any) => ({
          id: file.id,
          filename: file.filename,
          category: file.category,
          processed: file.processed,
          extractedData: file.extractedData ? JSON.parse(file.extractedData) : null
        }))

        const analysisRequest: CaseAnalysisRequest = {
          assessmentId: assessmentWithEvidence.id,
          caseData: {
            ...updatedFacts,
            evidence: evidenceData
          }
        }

        const analysisResult = await analyzeCaseWithChatGPT(analysisRequest)
        await prisma.assessment.update({
          where: { id },
          data: {
            chatgptAnalysis: JSON.stringify(analysisResult),
            chatgptAnalysisDate: new Date()
          }
        })
      } catch (analysisError: any) {
        logger.error('Failed to generate ChatGPT analysis after assessment update', { 
          error: analysisError.message,
          assessmentId: id 
        })
      }
    })()
    
    res.json({ 
      ok: true, 
      assessment_id: id,
      status: 'IN_PROGRESS'
    })
  } catch (error) {
    logger.error('Failed to update assessment', { error, assessmentId: req.params.id })
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Get assessment
router.get('/:id', optionalAuthMiddleware, async (req: AuthRequest, res) => {
  try {
    const id = req.params.id
    const access = await enforceAssessmentAccess({
      assessmentId: id,
      user: req.user,
      res,
      route: 'GET /assessments/:id',
      claimToken: caseClaimHeader(req.get('x-case-claim')),
    })
    if (!access.allowed) return

    const assessment = await prisma.assessment.findUnique({ 
      where: { id },
      include: {
        predictions: {
          orderBy: { createdAt: 'desc' },
          take: 25
        },
        leadSubmission: {
          select: { id: true, submittedAt: true, status: true, lifecycleState: true, routingLocked: true },
        },
        // Who was actually approached, and what each of them said. The results
        // page used to draw its "attorney review" list from the claimant's
        // saved preferences crossed with a live directory search, so it showed
        // the firms they picked at intake rather than the firms that hold an
        // offer — and the attorney who accepted, who need not be either, could
        // not appear at all.
        introductions: {
          orderBy: { requestedAt: 'asc' },
          select: {
            id: true,
            status: true,
            waveNumber: true,
            requestedAt: true,
            respondedAt: true,
            attorney: {
              select: {
                id: true,
                name: true,
                email: true,
                specialties: true,
                responseTimeHours: true,
                lawFirm: { select: { name: true } },
                attorneyProfile: { select: { photoUrl: true, yearsExperience: true } },
              },
            },
          },
        },
      }
    })
    
    if (!assessment) {
      return res.status(404).json({ error: 'Assessment not found' })
    }

    // Legacy cases created before reference codes existed get one on first read.
    const referenceCode = await ensureReferenceCode(assessment.id, assessment.referenceCode)

    const latest = assessment.predictions[0]
    const previous = assessment.predictions[1]
    const now = new Date()
    const fortyEightHoursAgo = new Date(now.getTime() - 48 * 60 * 60 * 1000)
    const latestRecent = latest && new Date(latest.createdAt) > fortyEightHoursAgo
    let caseValueUpdated: { previousValue: { p25: number; median: number; p75: number }; newValue: { p25: number; median: number; p75: number }; reason?: string } | null = null
    if (latest && previous && latestRecent) {
      const prevBands = JSON.parse(previous.bands) as { p25: number; median: number; p75: number }
      const newBands = JSON.parse(latest.bands) as { p25: number; median: number; p75: number }
      if (newBands.median > prevBands.median) {
        const explain = JSON.parse(latest.explain) as { reason?: string }
        caseValueUpdated = { previousValue: prevBands, newValue: newBands, reason: explain?.reason }
      }
    }

    const caseValueHistory = buildCaseValueHistory(assessment.predictions)
    const latestExplain = latest ? parsePredictionExplain(latest.explain) : null

    // Contact details are deliberately absent: this route answers to anyone
    // holding the assessment id (anonymous intake has no account to check), so
    // it carries only what the directory already publishes. The dashboard's
    // authenticated `attorneyMatched` keeps the email and phone.
    const emailVerifiedMap = await emailVerifiedByAttorneyId(assessment.introductions.map((intro) => intro.attorney))
    const introductions = assessment.introductions.map((intro) => ({
      id: intro.id,
      status: intro.status,
      waveNumber: intro.waveNumber,
      requestedAt: intro.requestedAt,
      respondedAt: intro.respondedAt,
      attorney: {
        id: intro.attorney.id,
        name: intro.attorney.name,
        firmName: intro.attorney.lawFirm?.name ?? null,
        photoUrl: intro.attorney.attorneyProfile?.photoUrl ?? null,
        emailVerified: emailVerifiedMap.get(intro.attorney.id) === true,
        specialties: intro.attorney.specialties,
        yearsExperience: intro.attorney.attorneyProfile?.yearsExperience ?? null,
        responseTimeHours: intro.attorney.responseTimeHours ?? 24,
      },
    }))
    const accepted = introductions.find((intro) => intro.status === 'ACCEPTED') ?? null

    res.json({
      id: assessment.id,
      reference_code: referenceCode,
      claimType: assessment.claimType,
      venue: {
        state: assessment.venueState,
        county: assessment.venueCounty
      },
      status: assessment.status,
      caseStage: assessment.caseStage ?? null,
      closedAt: assessment.closedAt ?? null,
      facts: access.idOnly ? withoutClaimantContact(JSON.parse(assessment.facts)) : JSON.parse(assessment.facts),
      created_at: assessment.createdAt,
      submittedForReview: !!assessment.leadSubmission,
      // `submittedForReview` is true from the moment a lead exists and never
      // moves again, so it cannot tell a case still out for review from one an
      // attorney has taken. These do.
      leadStatus: assessment.leadSubmission?.status ?? null,
      lifecycleState: assessment.leadSubmission?.lifecycleState ?? null,
      routingLocked: assessment.leadSubmission?.routingLocked ?? false,
      introductions,
      attorneyMatched: accepted
        ? { ...accepted.attorney, acceptedAt: accepted.respondedAt ?? null }
        : null,
      latest_prediction: latest ? {
        id: latest.id,
        model_version: latest.modelVersion,
        viability: JSON.parse(latest.viability),
        value_bands: JSON.parse(latest.bands),
        explainability: latestExplain?.explainability ?? [],
        underwriting: latestExplain?.underwriting ?? null,
        created_at: latest.createdAt
      } : null,
      caseValueHistory,
      caseValueUpdated
    })
  } catch (error) {
    logger.error('Failed to get assessment', { error, assessmentId: req.params.id })
    res.status(500).json({ error: 'Internal server error' })
  }
})

router.get('/:id/command-center', optionalAuthMiddleware, async (req: AuthRequest, res) => {
  try {
    const permitted = await enforceAssessmentReadAccess({
      assessmentId: req.params.id,
      user: req.user,
      res,
      route: 'GET /assessments/:id/command-center',
      claimToken: caseClaimHeader(req.get('x-case-claim')),
    })
    if (!permitted) return

    // The overview carries adjuster contacts and the attorney's demand figure: attorney-only.
    const { caseOverview: _attorneyOnly, ...summary } = await buildCaseCommandCenter({ assessmentId: req.params.id })
    res.json(summary)
  } catch (error: any) {
    logger.error('Failed to get assessment command center', {
      error: error.message,
      assessmentId: req.params.id,
    })
    const statusCode = /not found/i.test(error.message) ? 404 : 500
    res.status(statusCode).json({ error: statusCode === 404 ? 'Assessment not found' : 'Internal server error' })
  }
})

/** Signed e-sign documents (retainer, HIPAA, etc.) for the plaintiff Documents tab. */
router.get('/:id/signed-documents', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const { id } = req.params
    const assessment = await prisma.assessment.findUnique({
      where: { id },
      select: {
        userId: true,
        leadSubmission: {
          select: {
            id: true,
            documentEnvelopes: {
              // A countersigned agreement is only `signed` once the attorney signs;
              // the client's part is done (and theirs to see) at clientSignedAt.
              where: { OR: [{ status: 'signed' }, { clientSignedAt: { not: null }, status: { notIn: ['voided', 'declined'] } }] },
              orderBy: [{ signedAt: 'desc' }, { clientSignedAt: 'desc' }],
              select: {
                id: true,
                documentType: true,
                title: true,
                status: true,
                signedAt: true,
                clientSignedAt: true,
                signedFilePath: true,
                attorney: { select: { id: true, name: true } },
              },
            },
          },
        },
      },
    })

    if (!assessment) {
      return res.status(404).json({ error: 'Assessment not found' })
    }
    if (!assessment.userId || assessment.userId !== req.user!.id) {
      return res.status(403).json({ error: 'Unauthorized to view this assessment' })
    }

    const documents = (assessment.leadSubmission?.documentEnvelopes || []).map((env) => ({
      id: env.id,
      documentType: env.documentType,
      title: env.title,
      status: env.status,
      signedAt: env.signedAt || env.clientSignedAt,
      awaitingCountersign: env.status !== 'signed',
      downloadAvailable: env.status === 'signed' && Boolean(env.signedFilePath),
      attorney: env.attorney,
    }))

    res.json({
      assessmentId: id,
      leadId: assessment.leadSubmission?.id || null,
      documents,
    })
  } catch (error) {
    logger.error('Failed to load plaintiff signed documents', {
      error,
      assessmentId: req.params.id,
    })
    res.status(500).json({ error: 'Failed to load signed documents' })
  }
})

async function ownedAssessmentId(req: AuthRequest): Promise<string | null> {
  const assessment = await prisma.assessment.findUnique({ where: { id: req.params.id }, select: { userId: true } })
  return assessment?.userId && assessment.userId === req.user!.id ? req.params.id : null
}

// Extra supporting documents suggested by the client or their attorney.
router.get('/:id/suggested-documents', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const assessmentId = await ownedAssessmentId(req)
    if (!assessmentId) return res.status(403).json({ error: 'Unauthorized to view this assessment' })
    res.json({ documents: await listSuggestedDocuments(assessmentId) })
  } catch (error: any) {
    logger.error('Failed to load suggested documents', { error: error?.message, assessmentId: req.params.id })
    res.status(500).json({ error: 'Failed to load suggested documents' })
  }
})

router.post('/:id/suggested-documents', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const assessmentId = await ownedAssessmentId(req)
    if (!assessmentId) return res.status(403).json({ error: 'Unauthorized to update this assessment' })
    const label = typeof req.body?.label === 'string' ? req.body.label : ''
    if (!label.trim()) return res.status(400).json({ error: 'Name the document you want to add.' })
    const doc = await addSuggestedDocument(assessmentId, {
      label,
      note: typeof req.body?.note === 'string' ? req.body.note : null,
      suggestedBy: 'plaintiff',
    })
    if (!doc) return res.status(404).json({ error: 'Assessment not found' })
    void notifySuggestedDocument(assessmentId, doc)
    res.status(201).json({ document: doc })
  } catch (error: any) {
    logger.error('Failed to add suggested document', { error: error?.message, assessmentId: req.params.id })
    res.status(500).json({ error: 'Failed to add the document' })
  }
})

router.delete('/:id/suggested-documents/:docId', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const assessmentId = await ownedAssessmentId(req)
    if (!assessmentId) return res.status(403).json({ error: 'Unauthorized to update this assessment' })
    const result = await removeSuggestedDocument(assessmentId, req.params.docId, 'plaintiff')
    if (result === 'not_found') return res.status(404).json({ error: 'Document not found' })
    if (result === 'forbidden') return res.status(403).json({ error: 'Only your attorney can remove a document they suggested.' })
    if (result === 'has_files') return res.status(409).json({ error: 'Delete the uploaded files first.' })
    res.json({ ok: true })
  } catch (error: any) {
    logger.error('Failed to remove suggested document', { error: error?.message, assessmentId: req.params.id })
    res.status(500).json({ error: 'Failed to remove the document' })
  }
})

router.get('/:id/document-requests', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const { id } = req.params
    let assessment = await prisma.assessment.findUnique({
      where: { id },
      select: {
        userId: true,
        evidenceFiles: {
          select: {
            id: true,
            category: true,
            subcategory: true,
            originalName: true,
            createdAt: true
          }
        },
        leadSubmission: {
          select: {
            id: true,
            assignedAttorneyId: true,
            documentRequests: {
              where: { targetType: 'plaintiff' },
              orderBy: { createdAt: 'desc' },
              select: {
                id: true,
                requestedDocs: true,
                customMessage: true,
                uploadLink: true,
                status: true,
                lastNudgeAt: true,
                clientNotes: true,
                createdAt: true,
                attorney: {
                  select: {
                    id: true,
                    name: true,
                    email: true
                  }
                }
              }
            }
          }
        }
      }
    })

    if (!assessment) {
      return res.status(404).json({ error: 'Assessment not found' })
    }

    if (!assessment.userId || assessment.userId !== req.user.id) {
      return res.status(403).json({ error: 'Unauthorized to view this assessment' })
    }

    // Coach/Intelligence used to create client CaseTasks titled
    // "Request from client: …" without a DocumentRequest — migrate those so
    // they appear under Requested Documents with a real upload UI.
    if (assessment.leadSubmission?.id) {
      let attorneyId =
        assessment.leadSubmission.assignedAttorneyId ||
        assessment.leadSubmission.documentRequests?.[0]?.attorney?.id ||
        null
      if (!attorneyId) {
        const intro = await prisma.introduction.findFirst({
          where: { assessmentId: id, status: { in: ['ACCEPTED', 'accepted'] } },
          orderBy: { respondedAt: 'desc' },
          select: { attorneyId: true },
        })
        attorneyId = intro?.attorneyId || null
      }
      if (!attorneyId) {
        const chat = await prisma.chatRoom.findFirst({
          where: { assessmentId: id },
          orderBy: { lastMessageAt: 'desc' },
          select: { attorneyId: true },
        })
        attorneyId = chat?.attorneyId || null
      }
      const migrated = await reconcileOrphanClientDocumentTasks({
        assessmentId: id,
        leadId: assessment.leadSubmission.id,
        attorneyId,
      })
      if (migrated > 0) {
        assessment = await prisma.assessment.findUnique({
          where: { id },
          select: {
            userId: true,
            evidenceFiles: {
              select: {
                id: true,
                category: true,
                subcategory: true,
                originalName: true,
                createdAt: true,
              },
            },
            leadSubmission: {
              select: {
                id: true,
                assignedAttorneyId: true,
                documentRequests: {
                  where: { targetType: 'plaintiff' },
                  orderBy: { createdAt: 'desc' },
                  select: {
                    id: true,
                    requestedDocs: true,
                    customMessage: true,
                    uploadLink: true,
                    status: true,
                    lastNudgeAt: true,
                    clientNotes: true,
                    createdAt: true,
                    attorney: {
                      select: {
                        id: true,
                        name: true,
                        email: true,
                      },
                    },
                  },
                },
              },
            },
          },
        })
        if (!assessment) {
          return res.status(404).json({ error: 'Assessment not found' })
        }
      }
    }

    const evidenceFiles = assessment.evidenceFiles || []

    const requests = (assessment.leadSubmission?.documentRequests || []).map((request) => {
      const requestedDocs = parseRequestedDocs(request.requestedDocs)
      const clientNotes = parseClientNotes(request.clientNotes)
      const items = requestedDocs.map((key) => {
        const match = {
          key,
          evidenceFiles,
          requestCreatedAt: request.createdAt,
          requestKeys: requestedDocs,
        }
        return {
          key,
          label: requestedDocLabel(key),
          fulfilled: isRequestedDocFulfilled(match),
          uploadedCount: countRequestUploads(match),
          uploadCategory: evidenceCategoryForRequestKey(key),
          uploadSubcategory: requestUploadSubcategory(key),
          clientNote: (clientNotes[key]?.note ?? null) as string | null,
          clientNoteAt: (clientNotes[key]?.updatedAt || null) as string | null,
        }
      })
      const fulfilledCount = items.filter((item) => item.fulfilled).length
      const completionPercent = items.length > 0
        ? Math.round((fulfilledCount / items.length) * 100)
        : evidenceFiles.length > 0
          ? 50
          : 0
      const displayStatus = items.length > 0
        ? fulfilledCount === items.length
          ? 'completed'
          : fulfilledCount > 0
            ? 'partial'
            : request.status
        : request.status

      return {
        id: request.id,
        leadId: assessment.leadSubmission?.id || null,
        attorney: request.attorney,
        requestedDocs,
        items,
        fulfilledDocs: items.filter((item) => item.fulfilled).map((item) => item.key),
        remainingDocs: items.filter((item) => !item.fulfilled).map((item) => item.key),
        // The note is optional for the attorney, but a blank "Attorney note"
        // panel reads as a broken screen to the client (CP-318). Fall back to a
        // plain-language summary of what was actually requested.
        customMessage: request.customMessage?.trim()
          ? request.customMessage
          : items.length > 0
            ? `Please upload the following so we can move your case forward: ${items
                .map((item) => item.label)
                .join(', ')}.`
            : 'Please upload the documents listed below so we can move your case forward.',
        uploadLink: request.uploadLink as string | null,
        status: displayStatus,
        rawStatus: request.status,
        completionPercent,
        lastNudgeAt: request.lastNudgeAt,
        createdAt: request.createdAt
      }
    })

    // A case specialist's asks have no DocumentRequest row; they fold into one
    // request so the claimant sees them under Requested Documents too.
    const specialistRequest = await loadSpecialistDocumentRequest(id, evidenceFiles)
    if (specialistRequest) {
      const items = specialistRequest.items.map(({ askCount: _askCount, lastAskedAt: _lastAskedAt, ...item }) => ({
        ...item,
        clientNote: null,
        clientNoteAt: null,
      }))
      const fulfilledCount = items.filter((item) => item.fulfilled).length
      requests.push({
        id: `specialist-${id}`,
        leadId: assessment.leadSubmission?.id || null,
        attorney: { id: '', name: specialistRequest.requestedBy || 'Your ClearCaseIQ case specialist', email: '' },
        requestedDocs: items.map((item) => item.key),
        items,
        fulfilledDocs: items.filter((item) => item.fulfilled).map((item) => item.key),
        remainingDocs: items.filter((item) => !item.fulfilled).map((item) => item.key),
        customMessage:
          specialistRequest.message ||
          `Please upload the following so we can move your case forward: ${items.map((item) => item.label).join(', ')}.`,
        uploadLink: null,
        status: specialistRequest.status,
        rawStatus: specialistRequest.status,
        completionPercent: items.length > 0 ? Math.round((fulfilledCount / items.length) * 100) : 0,
        lastNudgeAt: null,
        createdAt: specialistRequest.lastAskedAt,
      })
    }

    res.json({
      assessmentId: id,
      evidenceCount: assessment.evidenceFiles.length,
      requests
    })
  } catch (error) {
    logger.error('Failed to load plaintiff document requests', { error, assessmentId: req.params.id })
    res.status(500).json({ error: 'Failed to load document requests' })
  }
})

const RequestItemNoteSchema = z.object({
  itemKey: z.string().min(1).max(200),
  note: z.string().max(CLIENT_NOTE_MAX_LENGTH),
})

// The claimant's note on one requested item ("I don't have any medical bills").
// An empty note clears it. The note doesn't complete the item: the attorney
// reads it and decides.
router.put('/:id/document-requests/:requestId/notes', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const parsed = RequestItemNoteSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: 'Notes are limited to 1000 characters.' })
    const { itemKey } = parsed.data
    const note = parsed.data.note.trim()

    const request = await prisma.documentRequest.findFirst({
      where: { id: req.params.requestId, targetType: 'plaintiff', lead: { assessmentId: req.params.id } },
      select: {
        id: true,
        leadId: true,
        attorneyId: true,
        requestedDocs: true,
        clientNotes: true,
        lead: { select: { assessment: { select: { userId: true } } } },
      },
    })
    if (!request) return res.status(404).json({ error: 'Request not found' })
    if (request.lead?.assessment?.userId !== req.user.id) {
      return res.status(403).json({ error: 'Unauthorized to update this request' })
    }
    if (!parseRequestedDocs(request.requestedDocs).includes(itemKey)) {
      return res.status(400).json({ error: 'That document is not part of this request.' })
    }

    const notes = parseClientNotes(request.clientNotes)
    const previous = notes[itemKey]?.note ?? ''
    if (note) notes[itemKey] = { note, updatedAt: new Date().toISOString() }
    else delete notes[itemKey]
    await prisma.documentRequest.update({
      where: { id: request.id },
      data: { clientNotes: Object.keys(notes).length ? notes : Prisma.DbNull },
    })

    if (note && note !== previous) {
      const label = requestedDocLabel(itemKey)
      void notifyAttorneyInApp({
        attorneyId: request.attorneyId,
        assessmentId: req.params.id,
        eventType: ATTORNEY_EVENTS.document_request_note,
        subject: `Client note on ${label}`,
        body: note,
        leadId: request.leadId,
        link: `/attorney-dashboard/cases/${request.leadId}/documents`,
        payload: { documentRequestId: request.id, itemKey },
      })
    }

    res.json({ itemKey, note: note || null, updatedAt: notes[itemKey]?.updatedAt ?? null })
  } catch (error: any) {
    logger.error('Failed to save document request note', { error: error?.message, requestId: req.params.requestId })
    res.status(500).json({ error: 'Failed to save your note' })
  }
})

type EvidenceNote = { note: string; label: string; updatedAt: string }

function parseEvidenceNotes(raw: unknown): Record<string, EvidenceNote> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, EvidenceNote> = {}
  for (const [category, entry] of Object.entries(raw as Record<string, unknown>)) {
    const note = (entry as any)?.note
    if (typeof note !== 'string' || !note.trim()) continue
    const label = (entry as any)?.label
    const updatedAt = (entry as any)?.updatedAt
    out[category] = {
      note,
      label: typeof label === 'string' && label.trim() ? label : category,
      updatedAt: typeof updatedAt === 'string' ? updatedAt : '',
    }
  }
  return out
}

// The claimant's notes on evidence categories, readable by anyone who may read the case.
router.get('/:id/evidence-notes', optionalAuthMiddleware, async (req: AuthRequest, res) => {
  try {
    const allowed = await enforceAssessmentReadAccess({
      assessmentId: req.params.id,
      user: req.user,
      res,
      route: 'GET /assessments/:id/evidence-notes',
    })
    if (!allowed) return
    const row = await prisma.assessment.findUnique({ where: { id: req.params.id }, select: { evidenceNotes: true } })
    res.json({ notes: parseEvidenceNotes(row?.evidenceNotes) })
  } catch (error: any) {
    logger.error('Failed to load evidence notes', { error: error?.message, assessmentId: req.params.id })
    res.status(500).json({ error: 'Failed to load notes' })
  }
})

const EvidenceNoteSchema = z.object({
  category: z.string().min(1).max(100),
  label: z.string().max(200).optional(),
  note: z.string().max(CLIENT_NOTE_MAX_LENGTH),
})

// The claimant's note on one evidence category ("I didn't take any photos").
// An empty note clears it.
router.put('/:id/evidence-notes', optionalAuthMiddleware, async (req: AuthRequest, res) => {
  try {
    const parsed = EvidenceNoteSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: 'Notes are limited to 1000 characters.' })
    const { category } = parsed.data
    const note = parsed.data.note.trim()

    const id = req.params.id
    const current = await prisma.assessment.findUnique({
      where: { id },
      select: {
        id: true,
        userId: true,
        evidenceNotes: true,
        leadSubmission: { select: { id: true, assignedAttorneyId: true } },
      },
    })
    if (!current) return res.status(404).json({ error: 'Assessment not found' })
    const writable = await canWriteClaimantIntake(id, req.user, req.get('x-case-claim'))
    if (!writable.allowed) return res.status(writable.status || 403).json({ error: writable.message })

    const notes = parseEvidenceNotes(current.evidenceNotes)
    const previous = notes[category]?.note ?? ''
    if (note) {
      notes[category] = {
        note,
        label: parsed.data.label?.trim() || notes[category]?.label || category,
        updatedAt: new Date().toISOString(),
      }
    } else {
      delete notes[category]
    }
    await prisma.assessment.update({
      where: { id },
      data: { evidenceNotes: Object.keys(notes).length ? notes : Prisma.DbNull },
    })

    const lead = current.leadSubmission
    if (note && note !== previous && lead?.assignedAttorneyId) {
      void notifyAttorneyInApp({
        attorneyId: lead.assignedAttorneyId,
        assessmentId: id,
        eventType: ATTORNEY_EVENTS.document_request_note,
        subject: `Client note on ${notes[category].label}`,
        body: note,
        leadId: lead.id,
        link: `/attorney-dashboard/cases/${lead.id}/documents`,
        payload: { evidenceCategory: category },
      })
    }

    res.json({ category, note: note || null, updatedAt: notes[category]?.updatedAt ?? null })
  } catch (error: any) {
    logger.error('Failed to save evidence note', { error: error?.message, assessmentId: req.params.id })
    res.status(500).json({ error: 'Failed to save your note' })
  }
})

// Tasks the attorney assigned to the client/plaintiff for this case. Only tasks
// explicitly assigned to the client role are surfaced — internal attorney and
// paralegal tasks stay private to the firm (#157).
router.get('/:id/tasks', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const { id } = req.params
    const assessment = await prisma.assessment.findUnique({
      where: { id },
      select: { userId: true },
    })

    if (!assessment) {
      return res.status(404).json({ error: 'Assessment not found' })
    }

    if (!assessment.userId || assessment.userId !== req.user.id) {
      return res.status(403).json({ error: 'Unauthorized to view this assessment' })
    }

    const tasks = await prisma.caseTask.findMany({
      where: {
        assessmentId: id,
        assignedRole: { in: ['client', 'plaintiff'] },
        status: { not: 'deleted' },
      },
      orderBy: [{ status: 'desc' }, { dueDate: 'asc' }, { createdAt: 'desc' }],
      select: {
        id: true,
        title: true,
        notes: true,
        status: true,
        priority: true,
        dueDate: true,
        taskType: true,
      },
    })

    // Documents the attorney sent for e-signature are plaintiff to-dos too.
    // Combined packets share one provider envelope, so list them once.
    const envelopes = await Promise.resolve()
      .then(() => prisma.documentEnvelope.findMany({
        where: {
          lead: { assessmentId: id },
          status: { in: ['sent', 'viewed', 'signed'] },
        },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          title: true,
          status: true,
          signingUrl: true,
          externalEnvelopeId: true,
          sentAt: true,
          clientSignedAt: true,
          attorney: { select: { name: true } },
        },
      }))
      .catch(() => [])
    const envelopeGroups = new Map<string, typeof envelopes>()
    for (const env of envelopes) {
      const key = env.externalEnvelopeId || env.id
      envelopeGroups.set(key, [...(envelopeGroups.get(key) || []), env])
    }
    const signatureTasks = Array.from(envelopeGroups.values()).map((group) => {
      const fullySigned = group.every((e) => e.status === 'signed')
      // The client's part is done once they sign; the attorney may still countersign.
      const signed = group.every((e) => e.status === 'signed' || e.clientSignedAt)
      const from = group[0].attorney?.name || 'Your attorney'
      const signingUrl = group.find((e) => e.signingUrl)?.signingUrl || null
      const documentTitle = plaintiffSignatureDocList(group.map((e) => e.title))
      return {
        id: `envelope:${group[0].id}`,
        title: `Sign: ${documentTitle}`,
        notes: fullySigned
          ? 'Signed. Thank you!'
          : signed
            ? 'You signed. Waiting for your attorney to countersign.'
          : signingUrl
            ? `${from} sent this for your signature.`
            : `${from} sent this for your signature. Check your email for the secure signing link.`,
        status: signed ? 'done' : 'open',
        priority: 'high',
        dueDate: null,
        taskType: 'signature',
        actionUrl: signed ? null : signingUrl,
        attorneyName: group[0].attorney?.name || null,
        documentTitle,
      }
    })

    res.json({
      assessmentId: id,
      tasks: [
        ...signatureTasks.filter((t) => t.status !== 'done'),
        ...tasks.map((task) => ({
          id: task.id,
          title: task.title,
          notes: task.notes,
          status: task.status,
          priority: task.priority,
          dueDate: task.dueDate,
          taskType: task.taskType,
        })),
        ...signatureTasks.filter((t) => t.status === 'done'),
      ],
    })
  } catch (error) {
    logger.error('Failed to load plaintiff case tasks', { error, assessmentId: req.params.id })
    res.status(500).json({ error: 'Failed to load tasks' })
  }
})

const opposingSuggestionSchema = z.object({
  requestedDocs: z.array(z.string()).optional(),
  recipientName: z.string().max(200).optional(),
  recipientRole: z.enum(['defendant', 'opposing_counsel', 'insurer']).optional(),
  note: z.string().max(2000).optional(),
})

// Plaintiff suggests documents the attorney should request from the defendant/opposing party.
// The plaintiff cannot serve discovery directly, so this is only a suggestion for their attorney.
router.post('/:id/opposing-document-suggestions', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const { id } = req.params
    const parsed = opposingSuggestionSchema.safeParse(req.body)
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid request', details: parsed.error.flatten() })
    }

    const assessment = await prisma.assessment.findUnique({
      where: { id },
      select: {
        userId: true,
        user: { select: { firstName: true, lastName: true } },
        leadSubmission: { select: { id: true, assignedAttorneyId: true } },
      },
    })
    if (!assessment) return res.status(404).json({ error: 'Assessment not found' })
    if (!assessment.userId || assessment.userId !== req.user.id) {
      return res.status(403).json({ error: 'Unauthorized to view this assessment' })
    }

    const docs = Array.isArray(parsed.data.requestedDocs) ? parsed.data.requestedDocs : []
    if (docs.length === 0 && !parsed.data.note?.trim()) {
      return res.status(400).json({ error: 'Select at least one document or add a note.' })
    }

    const suggestion = await prisma.opposingDocRequestSuggestion.create({
      data: {
        assessmentId: id,
        leadId: assessment.leadSubmission?.id || null,
        suggestedByUserId: req.user.id,
        requestedDocs: JSON.stringify(docs),
        recipientName: parsed.data.recipientName || null,
        recipientRole: parsed.data.recipientRole || null,
        note: parsed.data.note || null,
        status: 'pending',
      },
    })

    const lead = assessment.leadSubmission
    if (lead?.assignedAttorneyId) {
      const client = [assessment.user?.firstName, assessment.user?.lastName].filter(Boolean).join(' ') || 'Your client'
      const what = docs.length === 1 ? '1 document' : docs.length > 1 ? `${docs.length} documents` : 'documents'
      void notifyAttorneyInApp({
        attorneyId: lead.assignedAttorneyId,
        assessmentId: id,
        leadId: lead.id,
        eventType: 'attorney.client_suggested_documents',
        subject: `Document suggestion — ${client}`,
        body: `${client} suggested ${what} to request from the other side${parsed.data.recipientName ? ` (${parsed.data.recipientName})` : ''}.`,
        link: `/attorney-dashboard/lead/${lead.id}/documents?view=requests`,
      })
    }

    res.json({
      id: suggestion.id,
      requestedDocs: docs,
      recipientName: suggestion.recipientName,
      recipientRole: suggestion.recipientRole,
      note: suggestion.note,
      status: suggestion.status,
      createdAt: suggestion.createdAt,
    })
  } catch (error) {
    logger.error('Failed to create opposing-party document suggestion', { error, assessmentId: req.params.id })
    res.status(500).json({ error: 'Failed to submit suggestion' })
  }
})

// Plaintiff views their own opposing-party document suggestions.
router.get('/:id/opposing-document-suggestions', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const { id } = req.params
    const assessment = await prisma.assessment.findUnique({
      where: { id },
      select: { userId: true },
    })
    if (!assessment) return res.status(404).json({ error: 'Assessment not found' })
    if (!assessment.userId || assessment.userId !== req.user.id) {
      return res.status(403).json({ error: 'Unauthorized to view this assessment' })
    }

    const suggestions = await prisma.opposingDocRequestSuggestion.findMany({
      where: { assessmentId: id },
      orderBy: { createdAt: 'desc' },
      take: 50,
    })

    res.json(
      suggestions.map((s) => {
        let requested: string[] = []
        try {
          requested = JSON.parse(s.requestedDocs || '[]')
        } catch {
          requested = []
        }
        return {
          id: s.id,
          requestedDocs: requested,
          recipientName: s.recipientName,
          recipientRole: s.recipientRole,
          note: s.note,
          status: s.status,
          createdAt: s.createdAt,
        }
      })
    )
  } catch (error) {
    logger.error('Failed to load opposing-party document suggestions', { error, assessmentId: req.params.id })
    res.status(500).json({ error: 'Failed to load suggestions' })
  }
})

// List the caller's own assessments.
//
// The empty `where` for anonymous callers used to mean "no filter", so an
// unauthenticated request returned the 50 most recent cases belonging to
// everyone — claim type, venue, case name, reference code and latest valuation
// for real claimants, plus the ids needed to read their documents elsewhere.
//
// Anonymous callers now get an empty list rather than a 401: this runs behind
// optional auth and is polled from shared surfaces (the session summary probe,
// the notifications bell, the plaintiff case hint) on public pages, and the web
// client's 401 interceptor redirects to login, so rejecting would bounce
// logged-out visitors off the marketing and intake screens. Pre-account intake
// reaches a single case by id through `GET /:id`, which is where anonymous
// access is deliberately allowed; there is no such thing as an anonymous list.
router.get('/', optionalAuthMiddleware, async (req: AuthRequest, res) => {
  try {
    if (!req.user) {
      return res.json([])
    }

    const assessments = await prisma.assessment.findMany({
      where: { userId: req.user.id },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: {
        predictions: {
          orderBy: { createdAt: 'desc' },
          take: 1
        },
        leadSubmission: { select: { id: true, submittedAt: true, status: true, lifecycleState: true } },
      }
    })

    res.json(assessments.map(a => {
      const latest = a.predictions[0]
      const latestExplain = latest ? parsePredictionExplain(latest.explain) : null
      return {
        id: a.id,
        claimType: a.claimType,
        caseName: a.caseName ?? null,
        reference_code: a.referenceCode ?? null,
        venue: { state: a.venueState, county: a.venueCounty },
        status: a.status,
        created_at: a.createdAt,
        submittedForReview: !!a.leadSubmission,
        // Expose the case funnel state so the plaintiff sees the real case
        // status (e.g. "Accepted") instead of the assessment report status (#147).
        lifecycleState: a.leadSubmission?.lifecycleState ?? null,
        leadStatus: a.leadSubmission?.status ?? null,
        caseStage: a.caseStage ?? null,
        latest_prediction: latest ? {
          id: latest.id,
          model_version: latest.modelVersion,
          viability: JSON.parse(latest.viability),
          value_bands: JSON.parse(latest.bands),
          explainability: latestExplain?.explainability ?? [],
          underwriting: latestExplain?.underwriting ?? null,
          created_at: latest.createdAt
        } : null
      }
    }))
  } catch (error) {
    logger.error('Failed to list assessments', { error })
    res.status(500).json({ error: 'Internal server error' })
  }
})

const ResultsContact = z.object({
  email: z.string().trim().max(254).optional(),
  phone: z.string().trim().max(32).optional(),
  smsConsent: z.object({ version: z.string().max(16), locale: z.string().max(8).optional() }).optional(),
})

/**
 * Contact details for a claimant who skipped them at intake, asked for on the
 * results page. Fill-only: a case id travels in links, so this never replaces
 * an email or phone already on the case, and it answers only to the owner or
 * the browser holding the case's claim token.
 */
router.post('/:id/contact', intakeLimiter, optionalAuthMiddleware, async (req: AuthRequest, res) => {
  try {
    const id = req.params.id
    const parsed = ResultsContact.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: 'Invalid input' })

    const assessment = await prisma.assessment.findUnique({ where: { id }, select: { userId: true, facts: true } })
    if (!assessment) return res.status(404).json({ error: 'Assessment not found' })
    const claimToken = caseClaimHeader(req.get('x-case-claim'))
    const isOwner = !!req.user?.id && assessment.userId === req.user.id
    if (!isOwner && !(claimToken && verifyClaimToken(claimToken) === id)) {
      return res.status(403).json({ error: 'Not authorized' })
    }

    let facts: Record<string, any> = {}
    try {
      facts = JSON.parse(assessment.facts || '{}')
    } catch {
      facts = {}
    }
    const onFile = { ...plaintiffContextFromIntake(facts.intakeData), ...(facts.plaintiffContext || {}) }
    const email = parsed.data.email || undefined
    const phone = parsed.data.phone || undefined
    if (!email && !phone) return res.status(400).json({ error: 'Enter an email or phone number' })
    const patch = {
      ...(email && !onFile.email ? { email } : {}),
      ...(phone && !onFile.phone ? { phone } : {}),
    }
    const alreadyOnFile = [email && onFile.email ? 'email' : null, phone && onFile.phone ? 'phone' : null].filter(Boolean)
    if (!Object.keys(patch).length) return res.json({ saved: [], alreadyOnFile })

    const result = await updateClaimantContact({
      assessmentId: id,
      patch,
      audit: { source: 'web', actor: { type: 'user', id: req.user?.id ?? null, label: req.user?.email ?? 'claimant (results page)' } },
    })
    if (!result.ok) return res.status(result.status).json({ error: result.message })

    if (patch.phone && result.contact.phone && parsed.data.smsConsent) {
      await recordSmsConsent({
        phone: result.contact.phone,
        version: parsed.data.smsConsent.version,
        locale: normalizeSmsConsentLocale(parsed.data.smsConsent.locale),
        source: 'results_contact',
        userId: req.user?.id ?? null,
        ipAddress: req.ip || null,
        userAgent: req.get('user-agent') || null,
      })
    }

    res.json({ saved: Object.keys(patch), alreadyOnFile })
  } catch (error: any) {
    logger.error('Failed to save results-page contact', { assessmentId: req.params.id, error: error?.message })
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Send the one-time code the claimant must enter before the case goes to attorneys.
router.post('/:id/submit-otp', intakeLimiter, optionalAuthMiddleware, async (req: AuthRequest, res) => {
  try {
    const id = req.params.id
    const parsed = RequestCaseSubmitOtp.safeParse(req.body || {})
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid input', details: parsed.error.flatten() })
    }
    const allowed = await enforceAssessmentReadAccess({
      assessmentId: id,
      user: req.user,
      res,
      route: 'assessments.submit-otp',
      access: 'write',
    })
    if (!allowed) return

    if (!isCaseSubmitOtpRequired()) {
      return res.json({ required: false })
    }

    // Each request texts or emails whatever contact was typed, so it is gated
    // the same way lead creation is.
    const captcha = await verifyTurnstile(captchaTokenFrom(req.body), req.ip)
    if (!captcha.ok) {
      logger.info('Case submit OTP rejected by captcha', { assessmentId: id, errorCodes: captcha.errorCodes })
      return res.status(403).json(CAPTCHA_FAILED_RESPONSE)
    }

    const result = await issueCaseSubmitOtp({
      assessmentId: id,
      email: parsed.data.email,
      phone: parsed.data.phone,
      preferredContactMethod: parsed.data.preferredContactMethod,
    })
    if (!result.ok) {
      if (result.retryAfterSeconds) res.setHeader('Retry-After', String(result.retryAfterSeconds))
      return res.status(result.status).json({
        error: result.error,
        code: result.code,
        ...(result.retryAfterSeconds ? { retryAfterSeconds: result.retryAfterSeconds } : {}),
      })
    }
    res.json({
      required: true,
      channel: result.channel,
      destination: result.maskedDestination,
      expiresAt: result.expiresAt.toISOString(),
      resendAfterSeconds: result.resendAfterSeconds,
      ...(result.devCode ? { devCode: result.devCode } : {}),
    })
  } catch (error) {
    logger.error('Failed to issue case submit OTP', { error, assessmentId: req.params.id })
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Submit case for attorney review (plaintiff self-submission)
router.post('/:id/submit-for-review', optionalAuthMiddleware, async (req: AuthRequest, res) => {
  try {
    const id = req.params.id
    const parsed = SubmitCaseForReview.safeParse(req.body || {})
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Invalid input',
        details: parsed.error.flatten()
      })
    }

    const {
      firstName,
      email,
      phone,
      preferredContactMethod,
      hipaa,
      rankedAttorneyIds: rawRankedAttorneyIds = [],
      dismissedAttorneyIds: rawDismissedAttorneyIds = [],
      attorneyShareAuthorized
    } = parsed.data
    const dismissedAttorneyIds = [...new Set(rawDismissedAttorneyIds)]
    // Trim to the wave-1 size the plaintiff was actually shown rather than a
    // hardcoded three, which silently dropped their fourth and fifth choices
    // wherever an administrator had widened the first wave.
    const waveOneSize = getConfiguredWaveSize(await getMatchingRules(), 1)
    // A removal outranks a selection: if an id somehow arrives in both lists, honour the removal.
    const rankedAttorneyIds = [...new Set(rawRankedAttorneyIds)]
      .filter((attorneyId) => !dismissedAttorneyIds.includes(attorneyId))
      .slice(0, waveOneSize)

    // Submitting routes the case to real attorneys and rewrites the contact
    // details they will call, so it needs the same ownership test as reading the
    // case. Without it, anyone holding the id could push a stranger's case into
    // the network under their own phone number. Anonymous intake still submits,
    // because a case with no account behind it is reachable by id by design.
    const allowedToSubmit = await enforceAssessmentReadAccess({
      assessmentId: id,
      user: req.user,
      res,
      route: 'assessments.submit-for-review',
      access: 'write',
    })
    if (!allowedToSubmit) return
    const claimant = claimantUser(req)

    const assessment = await prisma.assessment.findUnique({
      where: { id },
      include: {
        leadSubmission: true,
        predictions: { orderBy: { createdAt: 'desc' }, take: 1 }
      }
    })
    if (!assessment) {
      return res.status(404).json({ error: 'Assessment not found' })
    }

    let verifiedOtpId: string | null = null
    if (isCaseSubmitOtpRequired()) {
      const otp = await verifyCaseSubmitOtp({ assessmentId: id, code: parsed.data.otpCode, email, phone })
      if (!otp.ok) {
        return res.status(otp.status).json({
          error: otp.error,
          code: otp.code,
          ...(otp.attemptsRemaining !== undefined ? { attemptsRemaining: otp.attemptsRemaining } : {}),
        })
      }
      verifiedOtpId = otp.otpId
    }

    // Someone re-running intake for a case we already have. Only checked once
    // they have proved they hold the contact, because the answer reveals that
    // the person behind it has a claim. They can still say it is a different
    // incident: a parent filing for themselves and a child after one crash is
    // two cases of the same type under one email.
    if ((verifiedOtpId || claimant) && !parsed.data.confirmSeparateCase) {
      const earlier = await findRecentSubmittedCaseForContact({
        email: email || claimant?.email || null,
        phone: phone || null,
        claimType: assessment.claimType,
        incidentDate: incidentDateFromFacts(assessment.facts),
        excludeAssessmentId: id,
      })
      if (earlier) {
        logger.info('Submission matched a recent case from the same contact', { assessmentId: id })
        return res.status(409).json({
          error: 'We already have your case.',
          code: 'CASE_ALREADY_SUBMITTED',
        })
      }
    }
    // A case with a lead row is not a case anyone has necessarily seen. Manual
    // review upserts one, an admin release upserts one, and a first attempt is
    // routinely held at the pre-routing gate before any attorney is offered it.
    //
    // This used to return `{ ok: true }` right here and write nothing, which
    // silently discarded the claimant's attorney order, their removals, the
    // share authorization, the HIPAA answer and the contact details, and skipped
    // routing — while the client, reading `ok`, showed the success screen. It
    // also made the resubmission handling further down unreachable. The rules
    // for an existing lead belong there: a case genuinely with an attorney is
    // rejected with a 409, and anything else has its lead row rewritten.

    const facts = typeof assessment.facts === 'string' ? JSON.parse(assessment.facts) : (assessment.facts || {})
    const plaintiffContext = (facts.plaintiffContext || {}) as Record<string, unknown>
    if (firstName) plaintiffContext.firstName = firstName
    if (email) plaintiffContext.email = email
    if (phone) plaintiffContext.phone = phone
    if (preferredContactMethod) plaintiffContext.preferredContactMethod = preferredContactMethod
    facts.plaintiffContext = plaintiffContext

    // Give the case an owner the submitter can actually sign in as.
    //
    // A guest submit left the case on nobody, or on the synthetic
    // `guest+<id>@caseiq.local` shadow user that evidence upload creates, while
    // intake separately provisioned a passwordless account under their real
    // email. Setting a password on that account then produced a sign-in with an
    // empty dashboard, because nothing ever joined the two rows (CP-811).
    const contactEmail = (email || (plaintiffContext.email as string | undefined) || '').trim()
    const contactPhone = (phone || (plaintiffContext.phone as string | undefined) || '').trim()
    let caseOwnerUserId = claimant?.id ?? assessment.userId ?? null
    if (!claimant && contactEmail) {
      const intakeUser = await findOrCreateIntakeUser({ email: contactEmail, phone: contactPhone })
      if (intakeUser) caseOwnerUserId = intakeUser.id
    }
    if (caseOwnerUserId && caseOwnerUserId !== assessment.userId) {
      // Ownership moves off an absent or shadow owner only. A case already held
      // by a real account stays put, the same rule `/associate` and `/claim` use,
      // so submitting can never capture someone else's case.
      const currentOwnerEmail = assessment.userId
        ? (await prisma.user.findUnique({ where: { id: assessment.userId }, select: { email: true } }))?.email || ''
        : ''
      if (!assessment.userId || isGuestCaseUserEmail(currentOwnerEmail)) {
        await prisma.assessment.update({ where: { id }, data: { userId: caseOwnerUserId } })
        await prisma.evidenceFile.updateMany({ where: { assessmentId: id }, data: { userId: caseOwnerUserId } })
      } else {
        caseOwnerUserId = assessment.userId
      }
    }
    // Removals are recorded even when the slate ends up empty, so a plaintiff who
    // rejected everyone is not offered the same attorneys again.
    const plaintiffAttorneyPreferences =
      rankedAttorneyIds.length > 0 || dismissedAttorneyIds.length > 0
        ? {
            rankedAttorneyIds,
            ...(dismissedAttorneyIds.length > 0 ? { dismissedAttorneyIds } : {}),
            mode: 'sequential_ranked_top3',
            source: 'plaintiff',
            batchNumber: 1,
            rankedAt: new Date().toISOString()
          }
        : undefined
    facts.plaintiffAttorneyPreferences = plaintiffAttorneyPreferences

    const consents = ((facts.consents as Record<string, unknown> | undefined) || {}) as Record<string, unknown>
    if (hipaa === true) {
      consents.hipaa = true
    }
    // The case is disclosed to a firm because the plaintiff instructed it, so record the
    // authorization itself alongside the version of the disclosure they were shown. The
    // attorney list is stored too: the authorization covers those firms, not any firm.
    if (attorneyShareAuthorized === true) {
      consents.attorneyShare = {
        authorized: true,
        authorizedAt: new Date().toISOString(),
        disclosureVersion: ATTORNEY_PARTICIPATION_DISCLOSURE_VERSION,
        authorizedAttorneyIds: rankedAttorneyIds
      }
      // The durable copy, in the audited table the routing gate reads. Written for
      // guests too: most submissions are pre-account, and before the consent record
      // could be scoped to a case those authorizations existed only as the boolean
      // above — no version, hash, IP or timestamp.
      await recordShareAuthorization({
        assessmentId: id,
        userId: caseOwnerUserId,
        attorneyIds: rankedAttorneyIds,
        context: 'case_submission',
        signatureMethod: 'clicked',
        ipAddress: req.ip || (req.socket as { remoteAddress?: string } | undefined)?.remoteAddress || null,
        userAgent: req.get('User-Agent') || null
      })
    }
    facts.consents = consents

    if (rankedAttorneyIds.length > 0) {
      const rankedAttorneys = await prisma.attorney.findMany({
        where: {
          id: { in: rankedAttorneyIds },
          isActive: true
        },
        select: { id: true }
      })
      const availableAttorneyIds = new Set(rankedAttorneys.map((attorney) => attorney.id))
      const missingAttorneyIds = rankedAttorneyIds.filter((attorneyId) => !availableAttorneyIds.has(attorneyId))
      if (missingAttorneyIds.length > 0) {
        return res.status(400).json({
          error: 'One or more ranked attorneys are no longer available.'
        })
      }
    }

    const medicalSharingAuthorized = Boolean(claimant && consents.hipaa === true)

    await updateCaseFacts({
      assessmentId: id,
      source: 'web',
      action: 'submitted',
      // The 'submitted' lifecycle event is recorded once the LeadSubmission
      // lands below, so this write must not add a second one to the feed — and
      // must not claim the case was submitted if the submission then fails.
      recordChange: false,
      mutate: (current) => ({
        ...current,
        plaintiffContext,
        plaintiffAttorneyPreferences,
        consents,
      }),
    })

    const prediction = assessment.predictions[0]
    const viability = prediction ? JSON.parse(prediction.viability) : {}
    const scores = {
      viabilityScore: viability.overall ?? 0.5,
      liabilityScore: viability.liability ?? 0.5,
      causationScore: viability.causation ?? 0.5,
      damagesScore: viability.damages ?? 0.5
    }
    const leadData = {
      ...scores,
      evidenceChecklist: JSON.stringify({ required: [] }),
      isExclusive: false,
      sourceType: 'plaintiff',
      sourceDetails: JSON.stringify({
        ...(claimant ? { userId: claimant.id } : {}),
        submissionScope: medicalSharingAuthorized ? 'full_with_medical_authorization' : 'limited_non_medical',
        medicalSharing: {
          canShareMedicalData: medicalSharingAuthorized,
          hasPlaintiffAccount: Boolean(claimant),
          hasHipaaConsent: consents.hipaa === true,
          message: medicalSharingAuthorized
            ? null
            : 'Medical records and extracted treatment details are pending plaintiff account creation and HIPAA authorization. The visible case summary is based on intake answers only until the plaintiff authorizes medical document sharing.'
        },
        plaintiffAttorneyPreferences
      }),
      status: 'submitted'
    }

    // Sending a case has to be repeatable. A first attempt can stop before any
    // attorney sees it — held at the pre-routing gate is the ordinary way — and
    // because assessmentId is unique, a plain create met the retry with a
    // constraint violation. The plaintiff was then stuck for good on a case
    // nobody had been shown, with no route forward from the UI.
    const existingLead = await prisma.leadSubmission.findUnique({
      where: { assessmentId: id },
      select: { status: true, routingLocked: true, assignedAttorneyId: true, sourceType: true }
    })

    // Whether the claimant has been through this endpoint before, which decides
    // the one-time side effects below. `sourceType` records which code path
    // created the row, so a lead left by manual review ('routing_engine') or by
    // an admin release ('admin') means they have not — and still need their
    // receipt and their place in the change feed.
    const claimantSubmittedBefore = existingLead?.sourceType === 'plaintiff'

    // Once a case is genuinely with an attorney, a resend is a mistake rather
    // than a retry: rewriting the row would restart the response clock and drop
    // the case back into routing underneath the attorney already working it.
    if (
      existingLead &&
      (existingLead.routingLocked || existingLead.assignedAttorneyId || existingLead.status !== 'submitted')
    ) {
      return res.status(409).json({ error: 'This case has already been sent to attorneys.' })
    }

    if (existingLead) {
      await prisma.leadSubmission.update({
        where: { assessmentId: id },
        data: {
          ...leadData,
          // Leave the row as a fresh submission would: the response window the
          // attorney sees runs from now, and the hold recorded by the previous
          // attempt has to clear or routing will not look at the case again.
          submittedAt: new Date(),
          lifecycleState: 'routing_active'
        }
      })
    } else {
      await prisma.leadSubmission.create({ data: { assessmentId: id, ...leadData } })
    }
    logger.info('Case submitted for review', { assessmentId: id, userId: claimant?.id })
    if (verifiedOtpId) await consumeCaseSubmitOtp(verifiedOtpId)

    // A guest has just proved they hold this case's contact details, so hand back
    // the same claim token the receipt email carries. Sign-up redeems it, which
    // keeps this case id on their account even if they register under a
    // different email than the one they submitted with.
    let claimToken: string | null = null
    if (!claimant) {
      try {
        claimToken = createClaimToken(id)
      } catch (tokenErr) {
        logger.warn('Could not mint claim token on submit', {
          assessmentId: id,
          error: tokenErr instanceof Error ? tokenErr.message : String(tokenErr),
        })
      }
    }
    const claimExtras = claimToken ? { claim_token: claimToken } : {}

    // The report email queued when the assessment finished would otherwise land
    // beside the receipt below, which now carries the report link itself.
    void cancelReportReadyForAssessment(id)

    // Canonical lifecycle event → the change feed external systems sync from.
    // Once per claimant submission: a retry of a case that never reached anyone
    // is the same submission, and should not read as a second one downstream.
    if (!claimantSubmittedBefore) {
      void recordCaseChange({
        assessmentId: id,
        source: 'web',
        action: 'submitted',
        entityType: 'assessment',
        entityId: id,
        summary: 'Case submitted to the attorney network',
        actor: { type: 'user', id: claimant?.id ?? null, label: (email as string | undefined) ?? null },
      })
    }

    // Every case carries a short reference the plaintiff can quote to support.
    // Minted at creation, but ensured here for legacy/edge cases.
    const referenceCode = await ensureReferenceCode(id, assessment.referenceCode)

    // Confirm receipt by email so the submitter — including guests without an
    // account — knows the case went through. Best-effort and non-blocking so a
    // mail failure never breaks submission/routing (CP-361).
    const confirmationEmail = (email || (plaintiffContext.email as string | undefined) || '').trim()
    // Not on a retry they have already been thanked for. Resending "we received
    // your case" for a case they submitted once and are now re-sending because
    // the first attempt stalled reads as a duplicate rather than progress.
    if (confirmationEmail && !claimantSubmittedBefore) {
      const submitterName =
        (firstName && firstName.trim()) || (plaintiffContext.firstName as string | undefined) || 'there'
      const referenceLine = referenceCode
        ? `\n\nYour Case ID is ${referenceCode}. Keep it handy — quote it if you call or email us.`
        : ''
      // Submitting cancels the separate report email, so this is the claimant's
      // link back to the report they just finished.
      const ctas = [{ label: 'View your case report', url: caseReportUrl(id) }]
      // Guests have no way back to their case once they close the tab (the URL
      // is their only key). Give them a one-click path to register — or to sign
      // in, since plenty of submitters already have an account — and have this
      // exact case attached to it so they can track it.
      let claimLine = ''
      if (!claimant) {
        try {
          const claimUrl = webUrl(`/register?claim=${encodeURIComponent(createClaimToken(id))}`)
          // A button, not a pasted URL. The claim token is a JWT, so spelled out
          // in the body it ran to four wrapped lines of blue text in the middle
          // of the mail, which reads as broken rather than as an invitation.
          claimLine = `\n\nWant to track your case and add documents anytime? Create your free account below — or sign in, if you already have one. Your case is already linked.`
          ctas.push({ label: 'Create your free account', url: claimUrl })
        } catch (linkErr) {
          logger.warn('Could not build claim link for confirmation email', {
            assessmentId: id,
            error: linkErr instanceof Error ? linkErr.message : String(linkErr),
          })
        }
      }
      void deliverDirectNotification({
        type: 'email',
        recipient: confirmationEmail,
        subject: 'We received your case — ClearCaseIQ',
        // No response time is quoted here. This goes out before routing runs, so
        // it cannot know whether anyone will be offered the case at all — it was
        // promising an attorney reply "within about 24 hours" even when nobody
        // eligible existed, and the follow-up then had to contradict it.
        message: `Hi ${submitterName},\n\nThanks for submitting your case to ClearCaseIQ. Our team is reviewing it now and looking for attorneys who handle this type of claim in your area. We'll email you as soon as there is an update.${referenceLine}\n\nWhat happens next:\n• We review your case summary and match it against attorneys in your area\n• We email you as soon as an attorney responds\n• You can add documents anytime to strengthen your case${claimLine}\n\nBest regards,\nClearCaseIQ`,
        cta: ctas,
        userId: claimant?.id || null,
        assessmentId: id,
        role: 'plaintiff',
        metadata: { eventType: 'case_submitted_confirmation', assessmentId: id },
      }).catch((err: any) =>
        logger.error('Failed to send case submission confirmation email', { assessmentId: id, error: err?.message }),
      )
    }

    // Generate the AI incident-scene schematic once, up front, for every routed lead
    // (non-blocking — never delays submission/routing).
    void generateSceneImageForAssessment(id).catch(() => {})

    // No plaintiff selection means nobody has been identified to this consumer, so
    // routing waits for approval instead of falling through to tier routing, where
    // offer priority is influenced by attorney subscriptions (SB 37, § 6155(g)).
    // Proposing a batch skips the pre-routing gate, so the represented-claimant
    // hold it would apply is repeated here.
    if (rankedAttorneyIds.length === 0 && claimantReportsRetainedLawyer(facts)) {
      void placeAssessmentInManualReview(id, CLAIMANT_REPRESENTED_REASON, CLAIMANT_REPRESENTED_NOTE).catch((err) =>
        logger.error('Failed to hold represented claimant on submit', { assessmentId: id, error: err.message })
      )
      return res.json({ ok: true, submitted: true, reference_code: referenceCode, ...claimExtras })
    }

    if (rankedAttorneyIds.length === 0) {
      void proposeInitialBatchForApproval(id)
        .then(async (proposal) => {
          if (proposal.proposed) {
            logger.info('Held submission for plaintiff attorney approval', {
              assessmentId: id,
              proposedAttorneyIds: proposal.attorneyIds
            })
            return
          }
          logger.info('No attorneys available to propose on submit', {
            assessmentId: id,
            error: proposal.error
          })
          // Never leave a submitted case sitting with nobody assigned to it.
          await placeAssessmentInManualReview(
            id,
            'no_attorneys_available_to_propose',
            proposal.error || 'We could not find attorneys to propose for this case.'
          )
        })
        .catch((err) =>
          logger.error('Failed to propose attorneys on submit', { assessmentId: id, error: err.message })
        )

      return res.json({ ok: true, submitted: true, awaitingAttorneyApproval: true, reference_code: referenceCode, ...claimExtras })
    }

    // Trigger unified routing orchestration against the attorneys the plaintiff chose.
    void startAssessmentRouting(id, {
      maxAttorneysPerWave: 1,
      preferredAttorneyIds: rankedAttorneyIds
    }).then(async result => {
      if (result.success && result.routedTo?.length) {
        logger.info('Case auto-routed after submit', {
          assessmentId: id,
          strategy: result.strategy,
          tierNumber: result.tierNumber,
          attorneyIds: result.routedTo
        })
      } else if (!result.gatePassed) {
        logger.info('Case held at pre-routing gate', { assessmentId: id, reason: result.gateReason, status: result.gateStatus })
      } else if (result.errors?.length) {
        const escalationResult = await runEscalationWave(id)
        logger.info('Ranked attorney queue advanced after submit', {
          assessmentId: id,
          errors: result.errors,
          escalationResult
        })
      } else {
        logger.info('Case was not placed during automatic routing', {
          assessmentId: id,
          strategy: result.strategy,
          tierNumber: result.tierNumber,
          errors: result.errors
        })
      }
    }).catch(err => logger.error('Unified routing failed on submit', { assessmentId: id, error: err.message }))

    res.json({ ok: true, submitted: true, reference_code: referenceCode, ...claimExtras })
  } catch (error: any) {
    logger.error('Failed to submit case for review', { error, assessmentId: req.params.id })
    res.status(500).json({ error: 'Internal server error' })
  }
})

/**
 * Only the plaintiff decides who gets contacted about their case. Mirrors the read
 * rule in assessment-access: an owned case needs its owner, and a pre-account
 * intake is reachable by whoever holds the id.
 */
async function resolveRoutingDecider(
  assessmentId: string,
  user: { id: string } | undefined,
  res: ExpressResponse,
  claimToken?: string | null
): Promise<boolean> {
  const assessment = await prisma.assessment.findUnique({
    where: { id: assessmentId },
    select: { id: true, userId: true }
  })
  if (!assessment) {
    res.status(404).json({ error: 'Assessment not found' })
    return false
  }
  if (assessment.userId && assessment.userId !== user?.id) {
    res.status(user ? 403 : 401).json({ error: 'Not authorized to make routing decisions on this case' })
    return false
  }
  // A submitted case's id has been shown to attorneys, so with no owner the
  // decision needs the token held by the claimant's browser.
  const token = claimToken?.trim()
  if (!assessment.userId && (!token || verifyClaimToken(token) !== assessmentId)) {
    res.status(401).json({ error: 'Sign in, or continue from the browser that sent this case' })
    return false
  }
  return true
}

// The attorneys we would contact next, held until the plaintiff approves them.
router.get('/:id/routing/pending-batch', optionalAuthMiddleware, async (req: AuthRequest, res) => {
  try {
    if (!(await resolveRoutingDecider(req.params.id, req.user, res, req.get('x-case-claim')))) return
    const pending = await getPendingRankedBatch(req.params.id)
    res.json({ pending })
  } catch (error: any) {
    logger.error('Failed to load pending attorney batch', { error, assessmentId: req.params.id })
    res.status(500).json({ error: 'Internal server error' })
  }
})

router.post('/:id/routing/pending-batch/approve', optionalAuthMiddleware, async (req: AuthRequest, res) => {
  try {
    if (!(await resolveRoutingDecider(req.params.id, req.user, res, req.get('x-case-claim')))) return
    const approvedAttorneyIds = Array.isArray(req.body?.approvedAttorneyIds)
      ? (req.body.approvedAttorneyIds as unknown[]).filter((v): v is string => typeof v === 'string' && v.length > 0)
      : []
    const result = await approvePendingRankedBatch(req.params.id, approvedAttorneyIds, {
      userId: req.user?.id ?? null,
      ipAddress: req.ip || (req.socket as { remoteAddress?: string } | undefined)?.remoteAddress || null,
      userAgent: req.get('User-Agent') || null
    })
    if (!result.success) {
      return res.status(400).json({ error: result.error || 'Could not approve those attorneys' })
    }
    res.json({ ok: true, routed: result.routed ?? false, attorneyId: result.attorneyId ?? null })
  } catch (error: any) {
    logger.error('Failed to approve pending attorney batch', { error, assessmentId: req.params.id })
    res.status(500).json({ error: 'Internal server error' })
  }
})

router.post('/:id/routing/pending-batch/decline', optionalAuthMiddleware, async (req: AuthRequest, res) => {
  try {
    if (!(await resolveRoutingDecider(req.params.id, req.user, res, req.get('x-case-claim')))) return
    const result = await declinePendingRankedBatch(req.params.id)
    if (!result.success) {
      return res.status(400).json({ error: result.error || 'Nothing is awaiting approval' })
    }
    res.json({ ok: true })
  } catch (error: any) {
    logger.error('Failed to decline pending attorney batch', { error, assessmentId: req.params.id })
    res.status(500).json({ error: 'Internal server error' })
  }
})

/**
 * Withdraw permission to send this case to any further law firm.
 *
 * Consent was previously verified once, before wave 1, so a plaintiff who
 * changed their mind had no way to stop the next wave — there was nothing to
 * change and nothing that would have read it. Marking the authorization
 * withdrawn is what the per-wave check now looks for. Disclosures already made
 * to a firm in reliance on the authorization are not undone by this.
 */
router.post('/:id/routing/authorization/withdraw', optionalAuthMiddleware, async (req: AuthRequest, res) => {
  try {
    if (!(await resolveRoutingDecider(req.params.id, req.user, res, req.get('x-case-claim')))) return
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.slice(0, 500) : null
    const result = await withdrawShareAuthorization({
      assessmentId: req.params.id,
      userId: req.user?.id ?? null,
      reason,
      ipAddress: req.ip || (req.socket as { remoteAddress?: string } | undefined)?.remoteAddress || null,
      userAgent: req.get('User-Agent') || null
    })
    res.json({ ok: true, withdrawn: result.withdrawn })
  } catch (error: any) {
    logger.error('Failed to withdraw share authorization', { error, assessmentId: req.params.id })
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Associate anonymous assessments with user
router.post('/associate', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const { assessmentIds } = req.body
    
    if (!Array.isArray(assessmentIds)) {
      return res.status(400).json({ error: 'assessmentIds must be an array' })
    }

    const candidates = await prisma.assessment.findMany({
      where: { id: { in: assessmentIds } },
      select: {
        id: true,
        userId: true,
        facts: true,
        user: {
          select: {
            email: true,
            passwordHash: true,
            provider: true,
          },
        },
      },
    })

    const callerEmail = req.user!.email?.trim().toLowerCase() || ''
    const transferableAssessmentIds: string[] = []
    for (const assessment of candidates) {
      if (!isTransferableCaseOwner(assessment.userId ? assessment.user : null)) continue

      // Holding an id is not evidence the case is yours. Ids travel — through
      // URLs, the `?case=` param, shared links — and the caller simply names
      // them in the request body, so this endpoint would hand any unclaimed case
      // to whoever asked for it by id. The submitter's own address is the check
      // the id cannot stand in for. A case that recorded no address is genuinely
      // anonymous: there is no one it could belong to instead, and possession
      // stays the only signal it will ever have (CP-815).
      const contactEmails = await assessmentContactEmails(assessment.id, assessment.facts)
      if (contactEmails.length > 0 && !contactEmails.includes(callerEmail)) {
        logger.warn('Refused to associate a case submitted under another address', {
          assessmentId: assessment.id,
          userId: req.user!.id,
        })
        continue
      }

      transferableAssessmentIds.push(assessment.id)
    }

    const updatedAssessments = transferableAssessmentIds.length > 0
      ? await prisma.assessment.updateMany({
          where: {
            id: { in: transferableAssessmentIds },
          },
          data: {
            userId: req.user!.id,
          },
        })
      : { count: 0 }

    if (transferableAssessmentIds.length > 0) {
      await prisma.evidenceFile.updateMany({
        where: {
          assessmentId: { in: transferableAssessmentIds },
        },
        data: {
          userId: req.user!.id,
        },
      })
    }

    logger.info('Associated assessments with user', { 
      userId: req.user!.id, 
      assessmentIds,
      transferableAssessmentIds,
      updatedCount: updatedAssessments.count 
    })

    res.json({ 
      message: 'Assessments associated successfully',
      updatedCount: updatedAssessments.count 
    })
  } catch (error) {
    logger.error('Failed to associate assessments', { error, userId: req.user?.id })
    res.status(500).json({ error: 'Failed to associate assessments' })
  }
})

/**
 * The claimant's name and address out of the case facts.
 *
 * Where an imported case keeps them: the `User` row on one of these is a
 * `guest+…@caseiq.local` shadow, so the facts blob is the only place the real
 * address exists. Anything unreadable comes back null rather than throwing —
 * a prefill is a convenience, and failing to manage one must not stop someone
 * signing up.
 */
function claimantContactFromFacts(raw: string | null | undefined): {
  email: string | null
  firstName: string | null
} {
  if (!raw) return { email: null, firstName: null }
  try {
    const facts = JSON.parse(raw) as {
      plaintiffContext?: { email?: unknown; firstName?: unknown }
    }
    const email = facts?.plaintiffContext?.email
    const firstName = facts?.plaintiffContext?.firstName
    return {
      email: typeof email === 'string' && email.trim() ? email.trim() : null,
      firstName: typeof firstName === 'string' && firstName.trim() ? firstName.trim() : null,
    }
  } catch {
    return { email: null, firstName: null }
  }
}

/**
 * Who an emailed claim link was addressed to, so the sign-up form can say so.
 *
 * Deliberately unauthenticated: the person this exists for has no account yet.
 * That is safe because the token is an unguessable signed JWT naming one case,
 * and it was delivered to the very address this returns — a holder of the link
 * is already in the inbox the address belongs to, and can already take
 * ownership of the case by registering. This discloses nothing they do not
 * have, and only the two fields the form needs.
 *
 * Without it, an invited claimant had to retype the address their attorney had
 * already entered, and typing a different one produced an account that could
 * still claim the case but matched nothing else about them.
 */
router.post('/claim/lookup', async (req, res) => {
  try {
    const token = typeof req.body?.token === 'string' ? req.body.token : ''
    if (!token) return res.status(400).json({ error: 'A claim token is required' })

    const assessmentId = verifyClaimToken(token)
    if (!assessmentId) {
      return res.status(400).json({ error: 'This claim link is invalid or has expired.' })
    }

    const assessment = await prisma.assessment.findUnique({
      where: { id: assessmentId },
      select: {
        id: true,
        userId: true,
        facts: true,
        user: { select: { email: true, passwordHash: true, provider: true } },
      },
    })
    if (!assessment) return res.status(404).json({ error: 'Case not found' })

    // A case a real account already holds will not transfer, so prefilling a
    // sign-up form for it would walk the person into a 409. Say so instead and
    // let the page send them to sign in.
    if (!isTransferableCaseOwner(assessment.userId ? assessment.user : null)) {
      return res.json({ alreadyClaimed: true, email: null, firstName: null })
    }

    const contact = claimantContactFromFacts(assessment.facts)
    res.json({ alreadyClaimed: false, ...contact })
  } catch (error) {
    logger.error('Failed to look up a claim link', { error })
    res.status(500).json({ error: 'Failed to read that claim link' })
  }
})

/**
 * Claim a case from an emailed "claim your case" link.
 *
 * The signed token names one assessment, and it was delivered to the address the
 * case was submitted under, so clicking it proves control of that inbox. That is
 * why this route asks nothing about the caller's own address, where `/associate`
 * must: the link is the evidence, and requiring the two addresses to match would
 * lock out the very case this link exists to hand back — one submitted under an
 * address the person then did not sign up with.
 *
 * A case held by a real account still never moves, so a stale or forwarded link
 * cannot capture one.
 */
router.post('/claim', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const token = typeof req.body?.token === 'string' ? req.body.token : ''
    if (!token) return res.status(400).json({ error: 'A claim token is required' })

    const result = await claimCaseWithToken(token, req.user!.id)
    if (!result.ok) return res.status(result.status).json({ error: result.error })
    res.json({ claimed: true, assessmentId: result.assessmentId, reference_code: result.referenceCode })
  } catch (error) {
    logger.error('Failed to claim case', { error, userId: req.user?.id })
    res.status(500).json({ error: 'Failed to claim case' })
  }
})

const ClaimVerificationRequest = z.object({ email: z.string().trim().max(320) })
const ClaimVerificationConfirm = z.object({ code: z.string().trim().min(1).max(12) })

/** The transferable case and the address on record that a claim code is sent to. */
async function claimVerificationTarget(
  assessmentId: string,
): Promise<{ error: { status: number; message: string } } | { contactEmails: string[] }> {
  const assessment = await prisma.assessment.findUnique({
    where: { id: assessmentId },
    select: { id: true, userId: true, facts: true, user: { select: { email: true, passwordHash: true, provider: true } } },
  })
  if (!assessment) return { error: { status: 404, message: 'Case not found' } }
  if (!isTransferableCaseOwner(assessment.userId ? assessment.user : null)) {
    return { error: { status: 409, message: 'This case is already linked to another account.' } }
  }
  const contactEmails = await assessmentContactEmails(assessment.id, assessment.facts)
  return { contactEmails }
}

/**
 * Start keeping a not-yet-sent case on an account registered under a new email.
 *
 * `/associate` only moves a case to an account whose email is on the case,
 * because a case id alone proves nothing. A claimant who signs up under a
 * different address therefore has to show they still hold the original one:
 * the code goes to the address on record, never to the one being typed.
 */
router.post('/:id/claim-verification', intakeLimiter, optionalAuthMiddleware, async (req: AuthRequest, res) => {
  try {
    const parsed = ClaimVerificationRequest.safeParse(req.body || {})
    if (!parsed.success) return res.status(400).json({ error: 'Invalid input' })
    // No read-access gate: once sent, the case is owned by the provisional intake
    // account, so a signed-out claimant would be refused. The code only ever goes
    // to the address on record, which is what keeps this safe.
    const target = await claimVerificationTarget(req.params.id)
    if ('error' in target) return res.status(target.error.status).json({ error: target.error.message })

    const typed = parsed.data.email.toLowerCase()
    if (target.contactEmails.length === 0 || target.contactEmails.includes(typed)) {
      return res.json({ required: false })
    }

    const result = await issueCaseSubmitOtp({
      assessmentId: req.params.id,
      email: target.contactEmails[0],
      preferredContactMethod: 'email',
      purpose: 'claim',
    })
    if (!result.ok) {
      if (result.retryAfterSeconds) res.setHeader('Retry-After', String(result.retryAfterSeconds))
      return res.status(result.status).json({ error: result.error, code: result.code })
    }
    res.json({
      required: true,
      channel: result.channel,
      destination: result.maskedDestination,
      resendAfterSeconds: result.resendAfterSeconds,
      ...(result.devCode ? { devCode: result.devCode } : {}),
    })
  } catch (error) {
    logger.error('Failed to start claim verification', { error, assessmentId: req.params.id })
    res.status(500).json({ error: 'Could not send a verification code' })
  }
})

/** Exchange a claim code for the same signed claim token a sent case receives. */
router.post('/:id/claim-verification/verify', intakeLimiter, optionalAuthMiddleware, async (req: AuthRequest, res) => {
  try {
    const parsed = ClaimVerificationConfirm.safeParse(req.body || {})
    if (!parsed.success) return res.status(400).json({ error: 'Enter the verification code we sent you.' })

    const target = await claimVerificationTarget(req.params.id)
    if ('error' in target) return res.status(target.error.status).json({ error: target.error.message })
    if (target.contactEmails.length === 0) return res.status(400).json({ error: 'Please request a verification code first.' })

    const verified = await verifyCaseSubmitOtp({
      assessmentId: req.params.id,
      code: parsed.data.code,
      email: target.contactEmails[0],
    })
    if (!verified.ok) {
      return res.status(verified.status).json({ error: verified.error, code: verified.code })
    }
    await consumeCaseSubmitOtp(verified.otpId)
    logger.info('Claim verification passed', { assessmentId: req.params.id })
    res.json({ claim_token: createClaimToken(req.params.id) })
  } catch (error) {
    logger.error('Failed to verify claim code', { error, assessmentId: req.params.id })
    res.status(500).json({ error: 'Could not verify the code' })
  }
})

export default router
