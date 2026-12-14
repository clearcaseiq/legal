import { Router } from 'express'
import { prisma } from '../lib/prisma'
import { computeFeatures, predictViability, simulateScenario } from '../lib/prediction'
import { PredictionRequest, SimulationRequest } from '../lib/validators'
import { logger } from '../lib/logger'
import { authMiddleware, optionalAuthMiddleware, type AuthRequest } from '../lib/auth'
import { underwriteCase, reconcileValueBandsWithUnderwriting, reconcileViabilityWithUnderwriting } from '../lib/underwriting-engine'
import { loadVersionedUnderwritingInput } from '../lib/underwriting-input'
import { assignCaseAssistance } from '../lib/case-assistance-assignment'
import { buildPredictionLineage } from '../lib/prediction-lineage'
import { writePredictionVersion } from '../lib/prediction-writer'
import { recordShadowComparison } from '../lib/prediction-shadow'

const router = Router()

function canAccessAssessment(req: AuthRequest, assessmentUserId: string | null | undefined) {
  return req.user?.role === 'admin' || (!!req.user?.id && req.user.id === assessmentUserId)
}

/** Guest intake shadow user created when uploading evidence; same id is stored on the assessment. */
function isGuestShadowOwner(assessmentId: string, ownerEmail: string | null | undefined) {
  if (!ownerEmail) return false
  return ownerEmail.toLowerCase() === `guest+${assessmentId}@caseiq.local`.toLowerCase()
}

// Predict viability and value.
// Guest intake creates assessments with no userId; allow prediction without auth so the web client can reach /results
// without being redirected to login by the fetch 401 handler (assessment id is the capability).
router.post('/', optionalAuthMiddleware, async (req: AuthRequest, res) => {
  try {
    const parsed = PredictionRequest.safeParse(req.body)
    if (!parsed.success) {
      return res.status(400).json({ 
        error: 'Invalid input', 
        details: parsed.error.flatten() 
      })
    }

    const { assessmentId } = parsed.data
    const assessment = await prisma.assessment.findUnique({
      where: { id: assessmentId },
      include: {
        user: { select: { email: true } },
        evidenceFiles: {
          select: {
            category: true,
            originalName: true,
            aiClassification: true,
            aiSummary: true,
          }
        }
      },
    })

    if (!assessment) {
      return res.status(404).json({ error: 'Assessment not found' })
    }

    if (assessment.userId) {
      const guestShadow = isGuestShadowOwner(assessment.id, assessment.user?.email)
      if (!guestShadow) {
        if (!req.user) {
          return res.status(401).json({ error: 'Authentication required' })
        }
        if (!canAccessAssessment(req, assessment.userId)) {
          return res.status(403).json({ error: 'Unauthorized' })
        }
      }
    }

    const versionedInput = await loadVersionedUnderwritingInput(assessment.id)
    if (!versionedInput) return res.status(404).json({ error: 'Assessment not found' })
    const underwritingInput = versionedInput.input
    const features = computeFeatures({
      id: assessment.id,
      claimType: underwritingInput.claimType,
      venueState: underwritingInput.venueState,
      venueCounty: underwritingInput.venueCounty,
      facts: underwritingInput.facts,
    } as any)
    const result = await predictViability(features)

    // Underwriting refines the heuristic estimate, but it must never block a
    // valuation. Sparse cases (e.g. a dog-bite claim with no medical records
    // uploaded yet) should still return a preliminary estimate rather than a
    // 500. If underwriting throws, fall back to the heuristic value bands.
    let underwriting: ReturnType<typeof underwriteCase> | null = null
    let underwritingResult: any
    try {
      underwriting = underwriteCase(underwritingInput)
    } catch (underwritingError) {
      logger.error('Underwriting failed; returning preliminary heuristic estimate', {
        underwritingError,
        assessmentId: assessment.id,
      })
    }

    if (!underwriting) {
      underwritingResult = {
        ...result,
        modelVersion: result.modelVersion || 'heuristic-v1.0',
        inferenceSource: 'heuristic_fallback',
        preliminary: true,
      }
    } else {
    // Settlement is authoritative from the underwriting engine; the trial band is derived
    // from it here so the two never diverge (previously trial kept a heuristic value).
    const underwritingValueBands = reconcileValueBandsWithUnderwriting(result.value_bands, underwriting.settlement, underwriting.liability)
    underwritingResult = {
      ...result,
      viability: reconcileViabilityWithUnderwriting(result.viability, underwriting),
      value_bands: underwritingValueBands,
      underwriting,
      severity: {
        ...(result.severity || {}),
        score: underwriting.scores.severity / 100,
        underwritingScore: underwriting.scores.severity,
        label: underwriting.severity.tier,
        primaryInjury: underwriting.severity.primaryInjury,
        factors: underwriting.severity.factors,
      },
      liability: {
        ...(result.liability || {}),
        score: underwriting.scores.liability / 100,
        underwritingScore: underwriting.scores.liability,
        strength: underwriting.liability.grade.toLowerCase().replace(/\s+/g, '_'),
        factors: [...underwriting.liability.positives, ...underwriting.liability.negatives],
      },
      explainability: [
        ...(Array.isArray(result.explainability) ? result.explainability : []),
        { feature: 'attorney_acceptance_roi', direction: '+', impact: underwriting.attorneyAcceptance.roi },
        { feature: 'documentation_score', direction: underwriting.documentation.score >= 55 ? '+' : '-', impact: underwriting.documentation.score / 100 },
        { feature: 'treatment_quality', direction: underwriting.treatment.score >= 50 ? '+' : '-', impact: underwriting.treatment.score / 100 },
      ],
      modelVersion: underwriting.modelVersion,
      inferenceSource: 'underwriting_engine',
    }
    }
    const resolvedModelVersion = result.modelVersion || 'heuristic-v1.0'
    const storedModelVersion = underwritingResult.modelVersion
    const shadowModelVersion =
      'shadowPrediction' in result ? result.shadowPrediction?.modelVersion : undefined
    
    const lineage = await buildPredictionLineage({
      assessmentId: assessment.id,
      assessmentRevision: versionedInput.assessmentRevision,
      action: 'prediction_initial',
      heuristicFeatures: features,
      underwritingInput,
      configuration: {
        modelVersion: storedModelVersion,
        heuristicModelVersion: resolvedModelVersion,
        inferenceSource: underwritingResult.inferenceSource,
      },
    })

    // Store prediction in database
    const written = await writePredictionVersion({
        assessmentId: assessment.id,
        createdAt: versionedInput.inputCapturedAt,
        modelVersion: storedModelVersion,
        viability: JSON.stringify(underwritingResult.viability),
        bands: JSON.stringify(underwritingResult.value_bands),
        explain: JSON.stringify({
          explainability: underwritingResult.explainability,
          underwriting,
          reason: 'initial',
          trigger: 'initial',
        }),
        ...lineage,
    })
    const shadowPrediction = 'shadowPrediction' in result ? result.shadowPrediction : undefined
    if (shadowPrediction) {
      await recordShadowComparison({
        assessmentId: assessment.id,
        predictionId: written.prediction.id,
        heuristic: { modelVersion: resolvedModelVersion, viability: underwritingResult.viability },
        shadow: shadowPrediction,
        features,
      }).catch((error) => logger.warn('Failed to persist shadow comparison', { error }))
    }

    // Update assessment status
    await prisma.assessment.update({
      where: { id: assessmentId },
      data: { status: 'COMPLETED' }
    })

    // A completed report is the moment a case becomes workable by a specialist:
    // there is a valuation to talk about and a gap list to close. Fire-and-
    // forget, because the plaintiff is waiting on this response and an
    // unassigned case is still visible in the queue.
    void assignCaseAssistance(assessmentId)

    logger.info('Prediction completed', { 
      assessmentId, 
      viability: underwritingResult.viability.overall,
      severityLevel: underwritingResult.severity?.level,
      severityLabel: underwritingResult.severity?.label,
      attorneyAcceptance: underwriting?.attorneyAcceptance?.probability ?? null,
      modelVersion: storedModelVersion,
      inferenceSource: underwritingResult.inferenceSource,
      shadowModelVersion,
    })

    res.json({
      ...underwritingResult,
      assessment_id: assessmentId,
      model_version: storedModelVersion,
      previous_model_version: resolvedModelVersion,
    })
  } catch (error) {
    logger.error('Failed to predict', { error, assessmentId: req.body.assessmentId })
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Simulate scenario changes
router.post('/simulate', async (req, res) => {
  try {
    const parsed = SimulationRequest.safeParse(req.body)
    if (!parsed.success) {
      return res.status(400).json({ 
        error: 'Invalid input', 
        details: parsed.error.flatten() 
      })
    }

    const { base, toggles } = parsed.data
    const result = simulateScenario(base, toggles)
    
    res.json(result)
  } catch (error) {
    logger.error('Failed to simulate scenario', { error })
    res.status(500).json({ error: 'Internal server error' })
  }
})

// Get prediction history for an assessment
router.get('/:assessmentId', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const { assessmentId } = req.params

    const assessment = await prisma.assessment.findUnique({
      where: { id: assessmentId },
      select: { userId: true }
    })

    if (!assessment) {
      return res.status(404).json({ error: 'Assessment not found' })
    }

    if (!canAccessAssessment(req, assessment.userId)) {
      return res.status(403).json({ error: 'Unauthorized' })
    }

    const predictions = await prisma.prediction.findMany({
      where: { assessmentId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        modelVersion: true,
        viability: true,
        bands: true,
        explain: true,
        createdAt: true
      }
    })

    res.json(predictions.map(p => ({
      id: p.id,
      model_version: p.modelVersion,
      viability: JSON.parse(p.viability),
      value_bands: JSON.parse(p.bands),
      explainability: JSON.parse(p.explain),
      created_at: p.createdAt
    })))
  } catch (error) {
    logger.error('Failed to get predictions', { error, assessmentId: req.params.assessmentId })
    res.status(500).json({ error: 'Internal server error' })
  }
})

export default router
