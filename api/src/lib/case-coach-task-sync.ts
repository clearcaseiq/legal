import { createCoachTaskSyncQueue, enqueueCoachTaskSync } from './case-coach-task-sync-queue'
import { logger } from './logger'
import { prisma } from './prisma'

export type CoachTaskSyncEvent = 'answer_saved' | 'answer_cleared' | 'task_completed' | 'evidence_verified' |
  'evidence_withdrawn' | 'document_upload' | 'attorney_accept' | 'workflow_applied' | 'manual'

/**
 * For authorized mutation handlers that have already committed the source
 * write. Do not retry the source mutation on failure; the retained-case
 * sweep is the recovery path. For a single DB transaction, enqueue directly.
 */
export async function scheduleCoachTaskSync(assessmentId: string, event: CoachTaskSyncEvent): Promise<boolean> {
  try {
    await enqueueCoachTaskSync(prisma, assessmentId)
    return true
  } catch {
    logger.warn('Coach task event admission failed', { event, reason: 'job_store_unavailable' })
    return false
  }
}

export function startCoachTaskSyncWorker() {
  let queue: ReturnType<typeof createCoachTaskSyncQueue> | undefined
  let busy = false
  const timer = setInterval(async () => {
    if (busy) return
    busy = true
    try {
      if (!queue) {
        const { reconcileCoachTaskEvent } = await import('./case-coach-loop')
        queue = createCoachTaskSyncQueue(prisma, reconcileCoachTaskEvent, async (assessmentId) => {
          // Stage advancement is an independent system action after commit.
          const { syncCaseStage } = await import('./case-stage')
          await syncCaseStage(assessmentId, { source: 'system' })
        })
      }
      for (let i = 0; i < 10; i++) {
        const status = await queue.runNext()
        if (status === 'idle') break
        if (status === 'failed') logger.warn('Coach task sync exhausted retries', { reason: 'reconciliation_failed' })
      }
    } catch {
      logger.warn('Coach task sync worker failed', { reason: 'worker_error' })
    } finally {
      busy = false
    }
  }, 5000)
  timer.unref()
  return timer
}
