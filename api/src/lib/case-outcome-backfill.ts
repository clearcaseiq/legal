import { prisma } from './prisma'
import { recordCaseOutcome } from './case-outcomes'

export type OutcomeBackfillResult = {
  dryRun: boolean
  scanned: number
  eligible: number
  created: number
  skipped: number
}

/** Backfill attorney outcome reports. It previews by default and is safe to repeat. */
export async function backfillCaseOutcomes(options: {
  dryRun?: boolean
  limit?: number
} = {}): Promise<OutcomeBackfillResult> {
  const dryRun = options.dryRun !== false
  const rows = await prisma.decisionMemory.findMany({
    where: {
      settlementAmount: { gt: 0 },
      outcomeStatus: { not: null },
    },
    orderBy: { createdAt: 'asc' },
    ...(options.limit ? { take: options.limit } : {}),
  })
  const result: OutcomeBackfillResult = {
    dryRun,
    scanned: rows.length,
    eligible: 0,
    created: 0,
    skipped: 0,
  }

  for (const row of rows) {
    const sourceReference = `decision_memory:${row.id}`
    const existing = await prisma.caseOutcome.findFirst({
      where: {
        OR: [
          { source: 'attorney_reported', sourceReference },
          { assessmentId: row.assessmentId },
        ],
      },
      select: { id: true },
    })
    if (existing) {
      result.skipped += 1
      continue
    }
    result.eligible += 1
    if (dryRun) continue
    await recordCaseOutcome({
      assessmentId: row.assessmentId,
      outcomeType: row.wentToTrial ? 'verdict' : 'settlement',
      grossAmount: row.settlementAmount,
      resolvedAt: row.outcomeAt,
      source: 'attorney_reported',
      sourceReference,
      verificationProvenance: {
        backfill: 'decision_memory',
        decisionMemoryId: row.id,
        attorneyId: row.attorneyId,
      },
      notes: row.outcomeNotes,
    })
    result.created += 1
  }
  return result
}
