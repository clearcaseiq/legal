/** Buckets and countdown copy for the Deadlines screen, matching the web DeadlinesPage. */

export type DeadlineBucket = 'all' | 'expired' | 'critical' | 'warning' | 'sol' | 'litigation' | 'task'

type DeadlineLike = { kind: 'sol' | 'task' | 'litigation'; severity: 'expired' | 'critical' | 'warning' | 'safe' }

export function deadlineCounts(items: DeadlineLike[]): Record<Exclude<DeadlineBucket, 'all'>, number> {
  return {
    expired: items.filter((i) => i.severity === 'expired').length,
    critical: items.filter((i) => i.severity === 'critical').length,
    warning: items.filter((i) => i.severity === 'warning').length,
    sol: items.filter((i) => i.kind === 'sol').length,
    litigation: items.filter((i) => i.kind === 'litigation').length,
    task: items.filter((i) => i.kind === 'task').length,
  }
}

export function filterDeadlines<T extends DeadlineLike>(items: T[], bucket: DeadlineBucket): T[] {
  switch (bucket) {
    case 'expired':
    case 'critical':
    case 'warning':
      return items.filter((i) => i.severity === bucket)
    case 'sol':
    case 'litigation':
    case 'task':
      return items.filter((i) => i.kind === bucket)
    default:
      return items
  }
}

export function deadlineCountdown(days: number): { text: string; tone: 'danger' | 'warning' | 'muted' } {
  if (days < 0) return { text: `${Math.abs(days)}d overdue`, tone: 'danger' }
  if (days === 0) return { text: 'Due today', tone: 'danger' }
  if (days <= 90) return { text: `${days}d left`, tone: 'warning' }
  if (days <= 365) return { text: `${days}d left`, tone: 'muted' }
  return { text: `${(days / 365).toFixed(1)}y left`, tone: 'muted' }
}

export function deadlineKindLabel(kind: DeadlineLike['kind']): string {
  return kind === 'sol' ? 'Statute' : kind === 'litigation' ? 'Litigation' : 'Task'
}
