/**
 * Internal canonical-case + reconciliation routes (firm users).
 *
 *   GET  /v1/cases/proposals            firm-wide reconciliation inbox
 *   POST /v1/cases/proposals/:id/approve
 *   POST /v1/cases/proposals/:id/reject
 *   GET  /v1/cases/:ref                 canonical record (+ ETag)
 *   GET  /v1/cases/:ref/changes         recent change-feed events for the case
 *   GET  /v1/cases/:ref/proposals       pending external write proposals
 *
 * The `/proposals*` literal routes are declared before `/:ref` so the param
 * route does not shadow them. These power the reconciliation inbox where a
 * human approves external writes.
 */
import { Router } from 'express'
import { z } from 'zod'
import { authMiddleware, type AuthRequest } from '../lib/auth'
import { prisma } from '../lib/prisma'
import { getActorFirmContext } from '../lib/firm-context'
import { buildCanonicalCase, caseEtag, resolveAssessmentIdByReference } from '../lib/canonical-case'
import { approveExternalWriteProposal, rejectExternalWriteProposal } from '../lib/case-reconciliation'
import { computeSettlement } from '../lib/settlement'
import {
  TRUST_BUCKETS,
  canMutateTrust,
  fromCents,
  nextStatementVersion,
  reconcileBuckets,
  runningBalances,
  stableSnapshot,
  statementApprovalState,
  toCents,
  wouldReversalCreateNegativeBalance,
  type ApprovalDecision,
  type ApprovalRole,
} from '../lib/trust-accounting'
import { recordCaseChange } from '../lib/data-authority'
import { isMemberlessFirm, resolveMemberAccess } from '../lib/firm-access'

const router = Router()

/** Firm/attorney scope check for a canonical case the actor is trying to read. */
function actorCanAccess(
  canonical: { law_firm_id: string | null; assigned_attorney_id: string | null },
  ctx: { lawFirmId: string | null; attorneyId: string | null },
): boolean {
  if (ctx.lawFirmId && canonical.law_firm_id === ctx.lawFirmId) return true
  if (ctx.attorneyId && canonical.assigned_attorney_id === ctx.attorneyId) return true
  return false
}

async function assertProposalInFirm(proposalId: string, lawFirmId: string | null): Promise<boolean> {
  if (!lawFirmId) return false
  const proposal = await prisma.externalWriteProposal.findUnique({
    where: { id: proposalId },
    select: { lawFirmId: true },
  })
  return Boolean(proposal && proposal.lawFirmId === lawFirmId)
}

async function authorizedAssessment(req: AuthRequest, ref: string) {
  const ctx = await getActorFirmContext(req)
  const assessmentId = await resolveAssessmentIdByReference(ref)
  if (!assessmentId) return null
  const canonical = await buildCanonicalCase(assessmentId)
  return canonical && actorCanAccess(canonical, ctx) ? assessmentId : null
}

async function authorizedTrustMutation(req: AuthRequest, ref: string) {
  const assessmentId = await authorizedAssessment(req, ref)
  if (!assessmentId) return null
  const ctx = await getActorFirmContext(req)
  const member = await resolveMemberAccess(prisma as any, req.user)
  if (member) {
    if (!canMutateTrust({ membershipStatus: 'active', permissions: member.permissions })) return null
    return member.lawFirmId === ctx.lawFirmId ? assessmentId : null
  }
  if (!ctx.attorneyId) return null
  const memberlessFirm = !ctx.lawFirmId || await isMemberlessFirm(prisma as any, ctx.lawFirmId)
  return canMutateTrust({ assignedAttorney: true, memberlessFirm }) ? assessmentId : null
}

const LedgerBody = z.object({
  entryType: z.enum(['credit', 'debit']).default('credit'),
  bucket: z.enum(TRUST_BUCKETS),
  amount: z.union([z.string(), z.number()]),
  description: z.string().trim().min(1).max(500),
  effectiveAt: z.coerce.date().optional(),
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
})

const DecisionBody = z.object({
  decision: z.enum(['approved', 'rejected']),
  note: z.string().trim().max(2000).optional(),
})

async function auditTrustMutation(
  assessmentId: string,
  req: AuthRequest,
  action: string,
  entityType: string,
  entityId: string,
  summary: string,
) {
  await recordCaseChange({
    assessmentId,
    source: 'attorney',
    action,
    entityType,
    entityId,
    summary,
    actor: { type: 'user', id: req.user?.id ?? null, label: req.user?.email ?? null },
  })
}

// --- Firm-wide reconciliation inbox ----------------------------------------
router.get('/proposals', authMiddleware, async (req: AuthRequest, res) => {
  const ctx = await getActorFirmContext(req)
  if (!ctx.lawFirmId) return res.json({ proposals: [] })
  const proposals = await prisma.externalWriteProposal.findMany({
    // Specialist proposals are excluded: they are awaiting the claimant's
    // confirmation, and listing them here invites a firm user to answer a
    // question about the claimant's own account that only the claimant can.
    where: { lawFirmId: ctx.lawFirmId, status: 'pending', source: { not: 'specialist' } },
    orderBy: { createdAt: 'desc' },
    take: 200,
  })
  res.json({ proposals })
})

router.post('/proposals/:id/approve', authMiddleware, async (req: AuthRequest, res) => {
  const ctx = await getActorFirmContext(req)
  if (!(await assertProposalInFirm(req.params.id, ctx.lawFirmId))) {
    return res.status(404).json({ error: 'Proposal not found' })
  }
  const result = await approveExternalWriteProposal(req.params.id, {
    userId: req.user?.id ?? null,
    label: req.user?.email ?? null,
    as: 'firm',
  })
  if (!result.ok) return res.status(409).json({ error: result.reason })
  res.json({ ok: true, proposal: result.proposal })
})

const RejectBody = z.object({ note: z.string().max(500).optional() })

router.post('/proposals/:id/reject', authMiddleware, async (req: AuthRequest, res) => {
  const ctx = await getActorFirmContext(req)
  if (!(await assertProposalInFirm(req.params.id, ctx.lawFirmId))) {
    return res.status(404).json({ error: 'Proposal not found' })
  }
  const parsed = RejectBody.safeParse(req.body ?? {})
  const result = await rejectExternalWriteProposal(
    req.params.id,
    { userId: req.user?.id ?? null, label: req.user?.email ?? null, as: 'firm' },
    parsed.success ? parsed.data.note : undefined,
  )
  if (!result.ok) return res.status(409).json({ error: result.reason })
  res.json({ ok: true, proposal: result.proposal })
})

// --- Trust accounting (records only; never moves funds) --------------------
router.get('/trust-summary', authMiddleware, async (req: AuthRequest, res) => {
  const ctx = await getActorFirmContext(req)
  if (!ctx.lawFirmId) return res.json({ pendingApproval: [], unbalanced: [] })
  const cases = await prisma.assessment.findMany({
    where: { lawFirmId: ctx.lawFirmId },
    select: {
      id: true,
      referenceCode: true,
      caseName: true,
      settlementStatements: {
        where: { status: 'submitted' },
        select: { id: true, version: true, submittedAt: true },
        orderBy: { version: 'desc' },
        take: 1,
      },
      trustReconciliationRuns: {
        select: { id: true, balanced: true, differenceTotal: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
        take: 1,
      },
    },
  })
  res.json({
    pendingApproval: cases
      .filter((item) => item.settlementStatements.length)
      .map((item) => ({ assessmentId: item.id, referenceCode: item.referenceCode, caseName: item.caseName, statement: item.settlementStatements[0] })),
    unbalanced: cases
      .filter((item) => item.trustReconciliationRuns[0] && !item.trustReconciliationRuns[0].balanced)
      .map((item) => ({
        assessmentId: item.id,
        referenceCode: item.referenceCode,
        caseName: item.caseName,
        run: { ...item.trustReconciliationRuns[0], differenceTotal: item.trustReconciliationRuns[0].differenceTotal.toString() },
      })),
  })
})

router.get('/:ref/trust-ledger', authMiddleware, async (req: AuthRequest, res) => {
  const assessmentId = await authorizedAssessment(req, req.params.ref)
  if (!assessmentId) return res.status(404).json({ error: 'Case not found' })
  const entries = await prisma.trustLedgerEntry.findMany({
    where: { assessmentId },
    orderBy: [{ effectiveAt: 'asc' }, { createdAt: 'asc' }],
  })
  const balances = runningBalances(
    entries.filter((entry) => entry.status === 'approved').map((entry) => ({
      id: entry.id,
      entryType: entry.entryType as 'credit' | 'debit' | 'reversal',
      bucket: entry.bucket as (typeof TRUST_BUCKETS)[number],
      amount: entry.amount,
    })),
  )
  const balanceById = new Map(balances.map((entry) => [entry.id, entry.balance]))
  res.json({
    notice: 'Records transactions reported by the firm. ClearCaseIQ does not move or hold funds.',
    balance: balances.at(-1)?.balance ?? '0.00',
    entries: entries.map((entry) => ({ ...entry, amount: entry.amount.toString(), balance: balanceById.get(entry.id) ?? null })),
  })
})

router.post('/:ref/trust-ledger', authMiddleware, async (req: AuthRequest, res) => {
  const assessmentId = await authorizedTrustMutation(req, req.params.ref)
  if (!assessmentId) return res.status(403).json({ error: 'Active firm membership with financial or case-management permission is required.' })
  const parsed = LedgerBody.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid ledger entry', details: parsed.error.flatten() })
  let amount: string
  try {
    amount = fromCents(toCents(parsed.data.amount))
    if (toCents(amount) <= 0n) throw new Error('positive')
  } catch {
    return res.status(400).json({ error: 'amount must be a positive value with at most two decimal places' })
  }
  if (parsed.data.idempotencyKey) {
    const existing = await prisma.trustLedgerEntry.findUnique({
      where: { assessmentId_idempotencyKey: { assessmentId, idempotencyKey: parsed.data.idempotencyKey } },
    })
    if (existing) return res.json({ entry: { ...existing, amount: existing.amount.toString() }, idempotent: true })
  }
  let entry
  try {
    entry = await prisma.trustLedgerEntry.create({
      data: {
        assessmentId,
        entryType: parsed.data.entryType,
        bucket: parsed.data.bucket,
        amount,
        description: parsed.data.description,
        effectiveAt: parsed.data.effectiveAt ?? new Date(),
        idempotencyKey: parsed.data.idempotencyKey,
        reportedById: req.user?.id,
        reportedByName: req.user?.email,
      },
    })
  } catch (error: any) {
    if (error?.code === 'P2002' && parsed.data.idempotencyKey) {
      const existing = await prisma.trustLedgerEntry.findUnique({
        where: { assessmentId_idempotencyKey: { assessmentId, idempotencyKey: parsed.data.idempotencyKey } },
      })
      if (existing) return res.json({ entry: { ...existing, amount: existing.amount.toString() }, idempotent: true })
    }
    return res.status(500).json({ error: 'Could not record trust entry' })
  }
  await auditTrustMutation(assessmentId, req, 'trust_entry_appended', 'trust_ledger_entry', entry.id, `Reported ${parsed.data.entryType} ${amount}`)
  res.status(201).json({ entry: { ...entry, amount: entry.amount.toString() } })
})

router.post('/:ref/trust-ledger/:entryId/approve', authMiddleware, async (req: AuthRequest, res) => {
  const assessmentId = await authorizedTrustMutation(req, req.params.ref)
  if (!assessmentId) return res.status(403).json({ error: 'Active firm membership with financial or case-management permission is required.' })
  try {
    const entry = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "assessments" WHERE "id" = ${assessmentId} FOR UPDATE`
      const target = await tx.trustLedgerEntry.findFirst({ where: { id: req.params.entryId, assessmentId } })
      if (!target) throw new Error('NOT_FOUND')
      if (target.status === 'approved') return target
      const approved = await tx.trustLedgerEntry.findMany({ where: { assessmentId, status: 'approved' } })
      const balance = approved.reduce((sum, item) => {
        const cents = toCents(item.amount)
        return sum + (item.entryType === 'credit' ? cents : -cents)
      }, 0n)
      if (target.entryType !== 'credit' && balance - toCents(target.amount) < 0n) throw new Error('NEGATIVE_BALANCE')
      return tx.trustLedgerEntry.update({
        where: { id: target.id },
        data: { status: 'approved', approvedAt: new Date(), approvedById: req.user?.id, approvedByName: req.user?.email },
      })
    })
    await auditTrustMutation(assessmentId, req, 'trust_entry_approved', 'trust_ledger_entry', entry.id, 'Approved reported trust entry')
    res.json({ entry: { ...entry, amount: entry.amount.toString() } })
  } catch (error: any) {
    if (error?.message === 'NOT_FOUND') return res.status(404).json({ error: 'Ledger entry not found' })
    if (error?.message === 'NEGATIVE_BALANCE') return res.status(409).json({ code: 'NEGATIVE_TRUST_BALANCE', error: 'This debit would make the matter trust balance negative.' })
    return res.status(500).json({ error: 'Could not approve trust entry' })
  }
})

async function appendReversal(req: AuthRequest, res: any, action: 'void' | 'reverse') {
  const assessmentId = await authorizedTrustMutation(req, req.params.ref)
  if (!assessmentId) return res.status(403).json({ error: 'Active firm membership with financial or case-management permission is required.' })
  try {
    const reversal = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "assessments" WHERE "id" = ${assessmentId} FOR UPDATE`
      const original = await tx.trustLedgerEntry.findFirst({ where: { id: req.params.entryId, assessmentId } })
      if (!original) throw new Error('NOT_FOUND')
      if (original.status === 'pending') {
        if (action === 'reverse') throw new Error('NOT_APPROVED')
        return tx.trustLedgerEntry.update({ where: { id: original.id }, data: { status: 'void' } })
      }
      const existing = await tx.trustLedgerEntry.findUnique({ where: { reversalOfId: original.id } })
      if (existing) return existing
      const approved = await tx.trustLedgerEntry.findMany({ where: { assessmentId, status: 'approved' } })
      const balance = approved.reduce((sum, item) => {
        const cents = toCents(item.amount)
        return sum + (item.entryType === 'credit' ? cents : -cents)
      }, 0n)
      if (wouldReversalCreateNegativeBalance(balance, {
        entryType: original.entryType as 'credit' | 'debit' | 'reversal',
        bucket: original.bucket as (typeof TRUST_BUCKETS)[number],
        amount: original.amount,
      })) throw new Error('NEGATIVE_BALANCE')
      return tx.trustLedgerEntry.create({
        data: {
          assessmentId,
          entryType: original.entryType === 'credit' ? 'reversal' : 'credit',
          bucket: original.bucket,
          amount: original.amount,
          description: `${action === 'void' ? 'Void' : 'Reversal'} of: ${original.description}`,
          effectiveAt: new Date(),
          status: 'approved',
          approvedAt: new Date(),
          approvedById: req.user?.id,
          approvedByName: req.user?.email,
          reportedById: req.user?.id,
          reportedByName: req.user?.email,
          reversalOfId: original.id,
        },
      })
    })
    await auditTrustMutation(
      assessmentId,
      req,
      `trust_entry_${action}ed`,
      'trust_ledger_entry',
      reversal.id,
      reversal.reversalOfId ? `Appended ${action} reversal` : 'Voided pending trust entry',
    )
    res.json({ entry: { ...reversal, amount: reversal.amount.toString() } })
  } catch (error: any) {
    if (error?.message === 'NOT_FOUND') return res.status(404).json({ error: 'Ledger entry not found' })
    if (error?.message === 'NOT_APPROVED') return res.status(409).json({ error: 'Only an approved ledger entry can be reversed.' })
    if (error?.message === 'NEGATIVE_BALANCE') return res.status(409).json({ code: 'NEGATIVE_TRUST_BALANCE', error: 'This reversal would make the matter trust balance negative.' })
    return res.status(500).json({ error: 'Could not reverse trust entry' })
  }
}

router.post('/:ref/trust-ledger/:entryId/void', authMiddleware, (req: AuthRequest, res) => appendReversal(req, res, 'void'))
router.post('/:ref/trust-ledger/:entryId/reverse', authMiddleware, (req: AuthRequest, res) => appendReversal(req, res, 'reverse'))

router.get('/:ref/settlement-statements', authMiddleware, async (req: AuthRequest, res) => {
  const assessmentId = await authorizedAssessment(req, req.params.ref)
  if (!assessmentId) return res.status(404).json({ error: 'Case not found' })
  const statements = await prisma.settlementStatement.findMany({
    where: { assessmentId },
    include: { approvals: true },
    orderBy: { version: 'desc' },
  })
  res.json({ statements: statements.map((statement) => ({ ...statement, grossAmount: statement.grossAmount.toString(), netToClient: statement.netToClient.toString() })) })
})

router.post('/:ref/settlement-statements/generate', authMiddleware, async (req: AuthRequest, res) => {
  const assessmentId = await authorizedTrustMutation(req, req.params.ref)
  if (!assessmentId) return res.status(403).json({ error: 'Active firm membership with financial or case-management permission is required.' })
  const waterfall = await computeSettlement(assessmentId)
  if (!(waterfall.gross > 0)) return res.status(409).json({ error: 'Enter an agreed settlement amount before generating a statement.' })
  const statement = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "assessments" WHERE "id" = ${assessmentId} FOR UPDATE`
    const versions = await tx.settlementStatement.findMany({ where: { assessmentId }, select: { version: true } })
    const version = nextStatementVersion(versions.map((item) => item.version))
    const snapshot = {
      version,
      generatedAt: new Date().toISOString(),
      gross: waterfall.gross,
      attorneyFee: waterfall.attorneyFee,
      costs: waterfall.costs,
      liens: waterfall.liensFinal,
      netToClient: waterfall.netToClient,
      buckets: {
        client: waterfall.netToClient,
        attorney_fee: waterfall.attorneyFee,
        case_cost: waterfall.costs,
        lien: waterfall.liensFinal,
        other: 0,
      },
    }
    const stable = stableSnapshot(snapshot)
    return tx.settlementStatement.create({
      data: {
        assessmentId,
        version,
        snapshotJson: stable.json,
        snapshotHash: stable.hash,
        grossAmount: fromCents(toCents(waterfall.gross.toFixed(2))),
        netToClient: fromCents(toCents(waterfall.netToClient.toFixed(2))),
        generatedById: req.user?.id,
        generatedByName: req.user?.email,
      },
    })
  })
  await auditTrustMutation(assessmentId, req, 'settlement_statement_generated', 'settlement_statement', statement.id, `Generated settlement statement v${statement.version}`)
  res.status(201).json({ statement: { ...statement, grossAmount: statement.grossAmount.toString(), netToClient: statement.netToClient.toString() } })
})

router.post('/:ref/settlement-statements/:statementId/submit', authMiddleware, async (req: AuthRequest, res) => {
  const assessmentId = await authorizedTrustMutation(req, req.params.ref)
  if (!assessmentId) return res.status(403).json({ error: 'Active firm membership with financial or case-management permission is required.' })
  const updated = await prisma.settlementStatement.updateMany({
    where: { id: req.params.statementId, assessmentId, status: { in: ['draft', 'rejected'] } },
    data: { status: 'submitted', submittedAt: new Date(), rejectedAt: null },
  })
  if (!updated.count) return res.status(409).json({ error: 'Only a draft or rejected statement can be submitted.' })
  await prisma.settlementApproval.deleteMany({ where: { statementId: req.params.statementId } })
  await auditTrustMutation(assessmentId, req, 'settlement_statement_submitted', 'settlement_statement', req.params.statementId, 'Submitted settlement statement for approval')
  res.json({ ok: true })
})

router.post('/:ref/settlement-statements/:statementId/decision', authMiddleware, async (req: AuthRequest, res) => {
  const assessmentId = await authorizedTrustMutation(req, req.params.ref)
  if (!assessmentId) return res.status(403).json({ error: 'Active firm membership with financial or case-management permission is required.' })
  const parsed = DecisionBody.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: 'Invalid decision' })
  const statement = await prisma.settlementStatement.findFirst({ where: { id: req.params.statementId, assessmentId, status: 'submitted' } })
  if (!statement) return res.status(409).json({ error: 'Statement is not awaiting approval.' })
  await prisma.settlementApproval.upsert({
    where: { statementId_role: { statementId: statement.id, role: 'attorney' } },
    create: { statementId: statement.id, role: 'attorney', decision: parsed.data.decision, actorId: req.user?.id, actorName: req.user?.email, note: parsed.data.note },
    update: { decision: parsed.data.decision, actorId: req.user?.id, actorName: req.user?.email, note: parsed.data.note, decidedAt: new Date() },
  })
  const approvals = await prisma.settlementApproval.findMany({ where: { statementId: statement.id } })
  const status = statementApprovalState(approvals as Array<{ role: ApprovalRole; decision: ApprovalDecision }>)
  await prisma.settlementStatement.update({
    where: { id: statement.id },
    data: { status, approvedAt: status === 'approved' ? new Date() : null, rejectedAt: status === 'rejected' ? new Date() : null },
  })
  await auditTrustMutation(assessmentId, req, `settlement_statement_${parsed.data.decision}`, 'settlement_statement', statement.id, `Attorney ${parsed.data.decision} settlement statement`)
  res.json({ ok: true, status })
})

router.post('/:ref/settlement-statements/:statementId/void', authMiddleware, async (req: AuthRequest, res) => {
  const assessmentId = await authorizedTrustMutation(req, req.params.ref)
  if (!assessmentId) return res.status(403).json({ error: 'Active firm membership with financial or case-management permission is required.' })
  const updated = await prisma.settlementStatement.updateMany({
    where: { id: req.params.statementId, assessmentId, status: { not: 'void' } },
    data: { status: 'void', voidedAt: new Date() },
  })
  if (!updated.count) return res.status(404).json({ error: 'Statement not found' })
  await auditTrustMutation(assessmentId, req, 'settlement_statement_voided', 'settlement_statement', req.params.statementId, 'Voided settlement statement version')
  res.json({ ok: true })
})

router.post('/:ref/trust-reconciliations', authMiddleware, async (req: AuthRequest, res) => {
  const assessmentId = await authorizedTrustMutation(req, req.params.ref)
  if (!assessmentId) return res.status(403).json({ error: 'Active firm membership with financial or case-management permission is required.' })
  const [statement, entries] = await Promise.all([
    prisma.settlementStatement.findFirst({ where: { assessmentId, status: 'approved' }, orderBy: { version: 'desc' } }),
    prisma.trustLedgerEntry.findMany({ where: { assessmentId, status: 'approved' }, orderBy: [{ effectiveAt: 'asc' }, { createdAt: 'asc' }] }),
  ])
  if (!statement) return res.status(409).json({ error: 'An approved settlement statement is required for reconciliation.' })
  const snapshot = JSON.parse(statement.snapshotJson) as { buckets?: Record<string, string | number> }
  const result = reconcileBuckets(snapshot.buckets ?? {}, entries.map((entry) => ({
    entryType: entry.entryType as 'credit' | 'debit' | 'reversal',
    bucket: entry.bucket as (typeof TRUST_BUCKETS)[number],
    amount: entry.amount,
  })))
  const run = await prisma.trustReconciliationRun.create({
    data: {
      assessmentId,
      statementId: statement.id,
      expectedJson: JSON.stringify(result.expected),
      actualJson: JSON.stringify(result.actual),
      differencesJson: JSON.stringify(result.differences),
      expectedTotal: result.expectedTotal,
      actualTotal: result.actualTotal,
      differenceTotal: result.differenceTotal,
      balanced: result.balanced,
      runById: req.user?.id,
      runByName: req.user?.email,
    },
  })
  await auditTrustMutation(assessmentId, req, 'trust_reconciliation_run', 'trust_reconciliation', run.id, result.balanced ? 'Trust reconciliation balanced' : 'Trust reconciliation has differences')
  res.status(201).json({ run: { ...run, expectedTotal: run.expectedTotal.toString(), actualTotal: run.actualTotal.toString(), differenceTotal: run.differenceTotal.toString() } })
})

router.get('/:ref/trust-reconciliations', authMiddleware, async (req: AuthRequest, res) => {
  const assessmentId = await authorizedAssessment(req, req.params.ref)
  if (!assessmentId) return res.status(404).json({ error: 'Case not found' })
  const runs = await prisma.trustReconciliationRun.findMany({ where: { assessmentId }, orderBy: { createdAt: 'desc' }, take: 50 })
  res.json({ runs: runs.map((run) => ({ ...run, expectedTotal: run.expectedTotal.toString(), actualTotal: run.actualTotal.toString(), differenceTotal: run.differenceTotal.toString() })) })
})

// --- Canonical read ---------------------------------------------------------
router.get('/:ref', authMiddleware, async (req: AuthRequest, res) => {
  const ctx = await getActorFirmContext(req)
  const assessmentId = await resolveAssessmentIdByReference(req.params.ref)
  if (!assessmentId) return res.status(404).json({ error: 'Case not found' })
  const canonical = await buildCanonicalCase(assessmentId)
  if (!canonical) return res.status(404).json({ error: 'Case not found' })
  if (!actorCanAccess(canonical, ctx)) return res.status(404).json({ error: 'Case not found' })

  const etag = caseEtag(canonical.assessment_id, canonical.revision)
  if (req.headers['if-none-match'] === etag) return res.status(304).end()
  res.setHeader('ETag', etag)
  res.json({ case: canonical })
})

// --- Per-case change feed ---------------------------------------------------
router.get('/:ref/changes', authMiddleware, async (req: AuthRequest, res) => {
  const ctx = await getActorFirmContext(req)
  const assessmentId = await resolveAssessmentIdByReference(req.params.ref)
  if (!assessmentId) return res.status(404).json({ error: 'Case not found' })
  const canonical = await buildCanonicalCase(assessmentId)
  if (!canonical || !actorCanAccess(canonical, ctx)) return res.status(404).json({ error: 'Case not found' })

  const events = await prisma.caseChangeEvent.findMany({
    where: { assessmentId },
    orderBy: { seq: 'desc' },
    take: 100,
    select: {
      seq: true,
      revision: true,
      source: true,
      actorLabel: true,
      action: true,
      entityType: true,
      entityId: true,
      summary: true,
      createdAt: true,
    },
  })
  res.json({ events })
})

// --- Per-case pending proposals --------------------------------------------
router.get('/:ref/proposals', authMiddleware, async (req: AuthRequest, res) => {
  const ctx = await getActorFirmContext(req)
  const assessmentId = await resolveAssessmentIdByReference(req.params.ref)
  if (!assessmentId) return res.status(404).json({ error: 'Case not found' })
  const canonical = await buildCanonicalCase(assessmentId)
  if (!canonical || !actorCanAccess(canonical, ctx)) return res.status(404).json({ error: 'Case not found' })

  const proposals = await prisma.externalWriteProposal.findMany({
    where: { assessmentId, status: 'pending', source: { not: 'specialist' } },
    orderBy: { createdAt: 'desc' },
  })
  res.json({ proposals })
})

export default router
