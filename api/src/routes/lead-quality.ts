import { Router } from 'express'
import { authMiddleware } from '../lib/auth'
import { logger } from '../lib/logger'
import { z } from 'zod'
import { prisma } from '../lib/prisma'
import { leadAccessOr, resolveRequestAttorneyId } from '../lib/lead-access'
import {
  runAndPersistConflictCheck,
  resolveConflictCheckAndCompleteTasks,
  type ConflictPhase,
} from '../lib/conflict-check'
import {
  DISPUTE_SLA_HOURS,
  DISPUTE_WINDOW_DAYS,
  getDisputeEntitlement,
  isLeadQualityPilotEnabled,
} from '../lib/lead-quality-disputes'
import { notifyAdmins } from '../lib/platform-notifications'

const router = Router()

const resolveAttorneyId = (req: any) => resolveRequestAttorneyId(req, prisma)

// Quality Report endpoints

const qualityReportSchema = z.object({
  leadId: z.string().min(1),
  disputeType: z.enum(['spam', 'duplicate', 'unreachable', 'wrong_jurisdiction', 'misrepresented', 'other']),
  requestedResolution: z.enum(['refund', 'credit']),
  overallQuality: z.enum(['excellent', 'good', 'fair', 'poor', 'spam']).default('poor'),
  qualityScore: z.number().min(0).max(100).optional(),
  issues: z.array(z.string()).optional(),
  reportReason: z.string().trim().min(10).max(2000),
})

// Report a paid, accepted lead-quality dispute.
router.post('/report', authMiddleware, async (req: any, res) => {
  try {
    const attorneyId = await resolveAttorneyId(req)
    if (!attorneyId) {
      return res.status(403).json({ error: 'No attorney record found for this account' })
    }
    const requestedLeadId = typeof req.body?.leadId === 'string' ? req.body.leadId : ''
    const accessibleLead = requestedLeadId
      ? await prisma.leadSubmission.findFirst({
          where: { id: requestedLeadId, OR: leadAccessOr(attorneyId) },
          select: { id: true },
        })
      : null
    if (!accessibleLead) {
      return res.status(404).json({ error: 'Lead not found or access denied' })
    }
    const parsed = qualityReportSchema.safeParse(req.body)
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid dispute', details: parsed.error.flatten() })
    }
    const input = parsed.data
    const entitlement = await getDisputeEntitlement(attorneyId, input.leadId)
    if (!entitlement.eligible) {
      const status = entitlement.code === 'PILOT_DISABLED' ? 403 : entitlement.code === 'WINDOW_EXPIRED' ? 410 : 422
      return res.status(status).json({ error: entitlement.message, code: entitlement.code })
    }

    const slaDueAt = new Date(Date.now() + DISPUTE_SLA_HOURS * 60 * 60 * 1000)

    const qualityReport = await prisma.qualityReport.create({
      data: {
        leadId: input.leadId,
        overallQuality: input.overallQuality,
        qualityScore: input.qualityScore,
        issues: input.issues ? JSON.stringify(input.issues) : null,
        isSpam: input.disputeType === 'spam',
        isDuplicate: input.disputeType === 'duplicate',
        reportedBy: attorneyId,
        reportReason: input.reportReason,
        disputeType: input.disputeType,
        requestedResolution: input.requestedResolution,
        slaDueAt,
      }
    })

    await notifyAdmins({
      subject: 'Lead-quality dispute needs review',
      message: `A ${input.disputeType.replace(/_/g, ' ')} dispute was submitted for lead ${input.leadId}.`,
      metadata: {
        eventType: 'lead_quality.dispute_submitted',
        reportId: qualityReport.id,
        leadId: input.leadId,
        attorneyId,
      },
    })

    res.status(201).json({ qualityReport })
  } catch (error: any) {
    if (error?.code === 'P2002') {
      return res.status(409).json({ error: 'You already submitted a dispute for this lead.', code: 'DUPLICATE_REPORT' })
    }
    logger.error('Failed to report lead quality', { error: error.message })
    res.status(500).json({ error: 'Failed to report quality issue' })
  }
})

// Get quality reports for attorney
router.get('/reports', authMiddleware, async (req: any, res) => {
  try {
    const attorneyId = await resolveAttorneyId(req)
    if (!attorneyId) {
      return res.status(403).json({ error: 'No attorney record found for this account' })
    }
    const { status, page = 1, limit = 20 } = req.query

    const whereClause: any = {
      reportedBy: attorneyId
    }

    if (status) whereClause.status = status

    const reports = await prisma.qualityReport.findMany({
      where: whereClause,
      include: {
        lead: {
          include: {
            assessment: true
          }
        }
      },
      orderBy: { createdAt: 'desc' },
      skip: (parseInt(page as string) - 1) * parseInt(limit as string),
      take: parseInt(limit as string)
    })

    const totalCount = await prisma.qualityReport.count({
      where: whereClause
    })
    const attorney = await prisma.attorney.findUnique({
      where: { id: attorneyId },
      select: { lawFirmId: true },
    })
    const pilotEnabled = await isLeadQualityPilotEnabled(attorney?.lawFirmId)

    res.json({
      reports,
      totalCount,
      page: parseInt(page as string),
      limit: parseInt(limit as string),
      pilotEnabled,
      reportWindowDays: DISPUTE_WINDOW_DAYS,
    })
  } catch (error: any) {
    logger.error('Failed to get quality reports', { error: error.message })
    res.status(500).json({ error: 'Failed to get quality reports' })
  }
})

// Conflict Check endpoints

// Run conflict check for a lead
router.post('/conflict-check', authMiddleware, async (req: any, res) => {
  try {
    const attorneyId = await resolveAttorneyId(req)
    if (!attorneyId) {
      return res.status(403).json({ error: 'No attorney record found for this account' })
    }
    const { leadId } = req.body

    // Get lead details
    const lead = await prisma.leadSubmission.findFirst({
      where: {
        id: leadId,
        OR: leadAccessOr(attorneyId)
      },
      include: {
        assessment: true
      }
    })

    if (!lead) {
      return res.status(404).json({ error: 'Lead not found or access denied' })
    }

    const facts = JSON.parse(lead.assessment.facts || '{}')
    const phaseRaw = String(req.body?.phase || 'pre_acquire')
    const phase: ConflictPhase = phaseRaw === 'post_acquire' ? 'post_acquire' : 'pre_acquire'

    const { saved, details } = await runAndPersistConflictCheck({
      attorneyId,
      leadId,
      phase,
      facts,
    })

    res.json({
      conflictCheck: saved,
      details,
    })
  } catch (error: any) {
    logger.error('Failed to run conflict check', { error: error.message })
    res.status(500).json({ error: 'Failed to run conflict check' })
  }
})

// Get conflict checks for attorney
router.get('/conflict-checks', authMiddleware, async (req: any, res) => {
  try {
    const attorneyId = await resolveAttorneyId(req)
    if (!attorneyId) {
      return res.status(403).json({ error: 'No attorney record found for this account' })
    }
    const { riskLevel, isResolved, page = 1, limit = 20 } = req.query

    const whereClause: any = {
      attorneyId
    }

    if (riskLevel) whereClause.riskLevel = riskLevel
    if (isResolved !== undefined) whereClause.isResolved = isResolved === 'true'

    const conflictChecks = await prisma.conflictCheck.findMany({
      where: whereClause,
      include: {
        lead: {
          include: {
            assessment: true
          }
        }
      },
      orderBy: { createdAt: 'desc' },
      skip: (parseInt(page as string) - 1) * parseInt(limit as string),
      take: parseInt(limit as string)
    })

    const totalCount = await prisma.conflictCheck.count({
      where: whereClause
    })

    res.json({
      conflictChecks,
      totalCount,
      page: parseInt(page as string),
      limit: parseInt(limit as string)
    })
  } catch (error: any) {
    logger.error('Failed to get conflict checks', { error: error.message })
    res.status(500).json({ error: 'Failed to get conflict checks' })
  }
})

// Resolve conflict check
router.put('/conflict-checks/:checkId/resolve', authMiddleware, async (req: any, res) => {
  try {
    const { checkId } = req.params
    const attorneyId = await resolveAttorneyId(req)
    if (!attorneyId) {
      return res.status(403).json({ error: 'No attorney record found for this account' })
    }
    const { resolutionNotes } = req.body

    const updated = await resolveConflictCheckAndCompleteTasks({
      checkId,
      attorneyId,
      resolutionNotes,
    })

    if (!updated) {
      return res.status(404).json({ error: 'Conflict check not found' })
    }

    res.json(updated)
  } catch (error: any) {
    logger.error('Failed to resolve conflict check', { error: error.message })
    res.status(500).json({ error: 'Failed to resolve conflict check' })
  }
})

// Evidence Checklist endpoints

// Update evidence checklist for a lead
router.put('/evidence-checklist/:leadId', authMiddleware, async (req: any, res) => {
  try {
    const { leadId } = req.params
    const attorneyId = await resolveAttorneyId(req)
    if (!attorneyId) {
      return res.status(403).json({ error: 'No attorney record found for this account' })
    }
    const { checklist } = req.body

    // Verify attorney has access to lead
    const lead = await prisma.leadSubmission.findFirst({
      where: {
        id: leadId,
        OR: leadAccessOr(attorneyId)
      }
    })

    if (!lead) {
      return res.status(404).json({ error: 'Lead not found or access denied' })
    }

    const updatedLead = await prisma.leadSubmission.update({
      where: { id: leadId },
      data: {
        evidenceChecklist: JSON.stringify(checklist)
      }
    })

    res.json(updatedLead)
  } catch (error: any) {
    logger.error('Failed to update evidence checklist', { error: error.message })
    res.status(500).json({ error: 'Failed to update evidence checklist' })
  }
})

// Get evidence checklist template
router.get('/evidence-checklist/template', authMiddleware, async (req: any, res) => {
  try {
    const { caseType } = req.query

    // Generate evidence checklist template based on case type
    const checklist = generateEvidenceChecklist(caseType)

    res.json({ checklist })
  } catch (error: any) {
    logger.error('Failed to get evidence checklist template', { error: error.message })
    res.status(500).json({ error: 'Failed to get checklist template' })
  }
})

// Helper functions

function generateEvidenceChecklist(caseType: string) {
  const baseChecklist = [
    { name: 'Police Report', uploaded: false, critical: true, category: 'incident' },
    { name: 'Medical Records', uploaded: false, critical: true, category: 'medical' },
    { name: 'Insurance Information', uploaded: false, critical: false, category: 'insurance' },
    { name: 'Witness Statements', uploaded: false, critical: false, category: 'witness' },
    { name: 'Photos/Videos', uploaded: false, critical: false, category: 'evidence' }
  ]

  switch (caseType?.toLowerCase()) {
    case 'auto_accident':
      return [
        ...baseChecklist,
        { name: 'Vehicle Damage Photos', uploaded: false, critical: true, category: 'evidence' },
        { name: 'DMV Records', uploaded: false, critical: false, category: 'official' },
        { name: 'Traffic Citations', uploaded: false, critical: false, category: 'official' }
      ]
    
    case 'slip_and_fall':
      return [
        ...baseChecklist,
        { name: 'Property Maintenance Records', uploaded: false, critical: false, category: 'property' },
        { name: 'Security Footage', uploaded: false, critical: false, category: 'evidence' },
        { name: 'Weather Reports', uploaded: false, critical: false, category: 'evidence' }
      ]
    
    case 'medical_malpractice':
      return [
        { name: 'Medical Records', uploaded: false, critical: true, category: 'medical' },
        { name: 'Expert Witness Reports', uploaded: false, critical: true, category: 'expert' },
        { name: 'Medical Bills', uploaded: false, critical: true, category: 'financial' },
        { name: 'Insurance Information', uploaded: false, critical: false, category: 'insurance' }
      ]
    
    default:
      return baseChecklist
  }
}

export default router
