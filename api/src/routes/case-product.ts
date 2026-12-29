import { Router, type Router as ExpressRouter } from 'express'
import { z } from 'zod'
import { authMiddleware, type AuthRequest } from '../lib/auth'
import { canReadAssessment } from '../lib/assessment-access'
import { buildCaseDeadlines } from '../lib/ca-deadlines'
import { deadlineInputFromFacts } from '../lib/deadline-engine'
import { applyLienNegotiation, LIEN_NEGOTIATION_KINDS } from '../lib/lien-negotiation'
import { firmAllows, resolveMemberAccess } from '../lib/firm-access'
import { getActorFirmContext } from '../lib/firm-context'
import { toAccountingCsv, type AccountingRow } from '../lib/accounting-export'
import { logger } from '../lib/logger'
import { prisma } from '../lib/prisma'

const router: ExpressRouter = Router()

function parseFacts(raw: string | null | undefined) {
  try {
    return raw ? JSON.parse(raw) : {}
  } catch {
    return {}
  }
}

router.get('/:assessmentId/deadlines', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const assessmentId = String(req.params.assessmentId || '')
    const access = await canReadAssessment(assessmentId, req.user)
    if (!access.allowed) return res.status(access.status || 403).json({ error: access.message || 'Not authorized' })
    const assessment = await prisma.assessment.findUnique({
      where: { id: assessmentId },
      select: { claimType: true, venueState: true, facts: true },
    })
    if (!assessment) return res.status(404).json({ error: 'Case not found' })
    const facts = parseFacts(assessment.facts)
    const incidentDate = facts?.incident?.date
    if (!incidentDate) return res.status(400).json({ error: 'This case has no incident date, so deadlines cannot be calculated.' })
    const deadlines = buildCaseDeadlines({
      incidentDate: String(incidentDate),
      venueState: assessment.venueState,
      claimType: assessment.claimType,
      facts: deadlineInputFromFacts({ facts, claimType: assessment.claimType, venueState: assessment.venueState }),
    })
    res.json({ success: true, docketSync: false, deadlines })
  } catch (error) {
    logger.error('Failed to calculate case deadlines', { error })
    const message = error instanceof Error ? error.message : 'Internal server error'
    res.status(400).json({ error: message })
  }
})

const negotiationSchema = z.object({
  kind: z.enum(LIEN_NEGOTIATION_KINDS),
  amount: z.number().finite().nonnegative().nullable().optional(),
  note: z.string().trim().max(2000).optional(),
  documentName: z.string().trim().max(300).optional(),
})

router.get('/:assessmentId/liens/:lienId/negotiations', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const assessmentId = String(req.params.assessmentId || '')
    const access = await canReadAssessment(assessmentId, req.user)
    if (!access.allowed) return res.status(access.status || 403).json({ error: access.message || 'Not authorized' })
    const rows = await prisma.lienNegotiation.findMany({
      where: { assessmentId, lienHolderId: String(req.params.lienId || '') },
      orderBy: { createdAt: 'asc' },
    })
    res.json({ success: true, data: rows })
  } catch (error) {
    logger.error('Failed to list lien negotiations', { error })
    res.status(500).json({ error: 'Internal server error' })
  }
})

router.post('/:assessmentId/liens/:lienId/negotiations', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const assessmentId = String(req.params.assessmentId || '')
    const access = await canReadAssessment(assessmentId, req.user)
    if (!access.allowed) return res.status(access.status || 403).json({ error: access.message || 'Not authorized' })
    const parsed = negotiationSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: 'Invalid negotiation', details: parsed.error.flatten() })
    const lien = await prisma.lienHolder.findFirst({ where: { id: String(req.params.lienId || ''), assessmentId } })
    if (!lien) return res.status(404).json({ error: 'Lien not found' })
    const next = applyLienNegotiation(
      { status: lien.status, finalAmount: lien.finalAmount },
      { kind: parsed.data.kind, amount: parsed.data.amount ?? null },
    )
    const [event] = await prisma.$transaction([
      prisma.lienNegotiation.create({
        data: {
          lienHolderId: lien.id,
          assessmentId,
          kind: parsed.data.kind,
          amount: parsed.data.amount ?? null,
          note: parsed.data.note,
          documentName: parsed.data.documentName,
          actorId: req.user?.id || null,
        },
      }),
      prisma.lienHolder.update({
        where: { id: lien.id },
        data: { status: next.status, finalAmount: next.finalAmount },
      }),
    ])
    res.status(201).json({ success: true, data: event, lien: next, fundsMoved: false })
  } catch (error) {
    logger.error('Failed to record lien negotiation', { error })
    res.status(500).json({ error: 'Internal server error' })
  }
})

router.get('/accounting/export.csv', authMiddleware, async (req: AuthRequest, res) => {
  try {
    const access = await resolveMemberAccess(prisma, req.user)
    if (access && !firmAllows(access, 'manage_users')) {
      return res.status(403).json({ error: 'Firm financial export requires a manager.' })
    }
    const actor = await getActorFirmContext(req)
    const lawFirmId = access?.lawFirmId || actor.lawFirmId
    if (!lawFirmId) return res.status(403).json({ error: 'No firm is associated with this account.' })

    const [expenses, statements, attorneys] = await Promise.all([
      prisma.caseExpense.findMany({
        where: { assessment: { lawFirmId } },
        select: { description: true, amount: true, incurredAt: true, createdAt: true, category: true, assessmentId: true },
      }),
      prisma.settlementStatement.findMany({
        where: { assessment: { lawFirmId }, status: { in: ['approved', 'submitted'] } },
        select: { assessmentId: true, netToClient: true, grossAmount: true, createdAt: true, version: true },
      }),
      prisma.attorney.findMany({ where: { lawFirmId }, select: { id: true } }),
    ])
    const payments = attorneys.length
      ? await prisma.platformPayment.findMany({
          where: { attorneyId: { in: attorneys.map((attorney) => attorney.id) }, type: 'routing_fee' },
          select: { amount: true, status: true, createdAt: true, metadata: true },
        })
      : []
    const rows: AccountingRow[] = [
      ...expenses.map((expense) => ({
        date: (expense.incurredAt || expense.createdAt).toISOString().slice(0, 10),
        type: 'expense',
        description: expense.description || expense.category,
        amount: Number(expense.amount || 0),
        account: 'Case Costs',
        assessmentId: expense.assessmentId,
      })),
      ...statements.map((statement) => ({
        date: statement.createdAt.toISOString().slice(0, 10),
        type: 'settlement',
        description: `Settlement statement v${statement.version}`,
        amount: Number(statement.netToClient || 0),
        account: 'Settlement Net To Client',
        assessmentId: statement.assessmentId,
      })),
      ...payments
        .filter((payment) => ['paid', 'succeeded', 'complete', 'completed'].includes(String(payment.status || '').toLowerCase()))
        .map((payment) => ({
          date: payment.createdAt.toISOString().slice(0, 10),
          type: 'routing_fee',
          description: 'Case routing fee',
          amount: Number(payment.amount || 0),
          account: 'Platform Fees',
          assessmentId: '',
        })),
    ]
    res.setHeader('Content-Type', 'text/csv; charset=utf-8')
    res.setHeader('Content-Disposition', 'attachment; filename="clearcaseiq-accounting.csv"')
    res.send(toAccountingCsv(rows))
  } catch (error) {
    logger.error('Failed to export accounting csv', { error })
    res.status(500).json({ error: 'Internal server error' })
  }
})

export default router
