/**
 * ClearCaseIQ Sign ops health — dead/failed seal jobs + failed notification outbox.
 * Surfaces what production readiness still only warns about as "monitoring".
 */
import { prisma } from '../prisma'

export type SignOpsHealthReport = {
  generatedAt: string
  summary: {
    finalization: Record<string, number>
    notifications: Record<string, number>
    deadJobs: number
    failedJobs: number
    failedNotifications: number
    queuedNotifications: number
  }
  deadJobs: Array<{
    id: string
    envelopeId: string
    title: string | null
    leadId: string | null
    envelopeStatus: string | null
    attemptCount: number
    lastError: string | null
    updatedAt: string
  }>
  failedJobs: Array<{
    id: string
    envelopeId: string
    title: string | null
    leadId: string | null
    envelopeStatus: string | null
    attemptCount: number
    lastError: string | null
    availableAt: string
    updatedAt: string
  }>
  failedNotifications: Array<{
    id: string
    envelopeId: string
    title: string | null
    kind: string
    channel: string
    attemptCount: number
    error: string | null
    updatedAt: string
  }>
}

function countByStatus(rows: Array<{ status: string; _count: { _all: number } }>): Record<string, number> {
  const out: Record<string, number> = {}
  for (const row of rows) out[row.status] = row._count._all
  return out
}

export async function getClearCaseIqSignOpsHealth(opts?: {
  limit?: number
}): Promise<SignOpsHealthReport> {
  const limit = Math.min(Math.max(opts?.limit || 25, 1), 100)

  const [finalizationCounts, notificationCounts, deadJobs, failedJobs, failedNotifications] = await Promise.all([
    prisma.signatureFinalizationJob.groupBy({
      by: ['status'],
      _count: { _all: true },
    }),
    prisma.signatureNotification.groupBy({
      by: ['status'],
      _count: { _all: true },
    }),
    prisma.signatureFinalizationJob.findMany({
      where: { status: 'dead' },
      orderBy: { updatedAt: 'desc' },
      take: limit,
      include: {
        envelope: { select: { id: true, title: true, leadId: true, status: true } },
      },
    }),
    prisma.signatureFinalizationJob.findMany({
      where: { status: 'failed' },
      orderBy: { updatedAt: 'desc' },
      take: limit,
      include: {
        envelope: { select: { id: true, title: true, leadId: true, status: true } },
      },
    }),
    prisma.signatureNotification.findMany({
      where: { status: 'failed' },
      orderBy: { updatedAt: 'desc' },
      take: limit,
      include: {
        envelope: { select: { id: true, title: true } },
      },
    }),
  ])

  const finalization = countByStatus(finalizationCounts as any)
  const notifications = countByStatus(notificationCounts as any)

  return {
    generatedAt: new Date().toISOString(),
    summary: {
      finalization,
      notifications,
      deadJobs: finalization.dead || 0,
      failedJobs: finalization.failed || 0,
      failedNotifications: notifications.failed || 0,
      queuedNotifications: notifications.queued || 0,
    },
    deadJobs: deadJobs.map((j) => ({
      id: j.id,
      envelopeId: j.envelopeId,
      title: j.envelope?.title || null,
      leadId: j.envelope?.leadId || null,
      envelopeStatus: j.envelope?.status || null,
      attemptCount: j.attemptCount,
      lastError: j.lastError,
      updatedAt: j.updatedAt.toISOString(),
    })),
    failedJobs: failedJobs.map((j) => ({
      id: j.id,
      envelopeId: j.envelopeId,
      title: j.envelope?.title || null,
      leadId: j.envelope?.leadId || null,
      envelopeStatus: j.envelope?.status || null,
      attemptCount: j.attemptCount,
      lastError: j.lastError,
      availableAt: j.availableAt.toISOString(),
      updatedAt: j.updatedAt.toISOString(),
    })),
    failedNotifications: failedNotifications.map((n) => ({
      id: n.id,
      envelopeId: n.envelopeId,
      title: n.envelope?.title || null,
      kind: n.kind,
      channel: n.channel,
      attemptCount: n.attemptCount,
      error: n.error,
      updatedAt: n.updatedAt.toISOString(),
    })),
  }
}
