import type { TaskHistoryEntry } from './api'

/** Creator name the API stamps on everything Rose writes. */
const AI_AUTHOR_NAME = 'Rose — AI Case Manager'

/** Any task Rose raised, including a suggestion someone accepted. */
export function isRoseTask(task: { taskType?: string | null; createdByName?: string | null }): boolean {
  return (
    task.taskType === 'coach' ||
    task.taskType === 'question' ||
    task.taskType === 'proposed' ||
    task.createdByName === AI_AUTHOR_NAME
  )
}

export function fmtMinutes(min?: number | null): string {
  if (!min || min <= 0) return '0m'
  const h = Math.floor(min / 60)
  const m = min % 60
  return [h ? `${h}h` : '', m ? `${m}m` : ''].filter(Boolean).join(' ') || '0m'
}

/** Hours + minutes inputs to a total, or null when nothing (or nonsense) is entered. */
export function estimateFromInputs(hours: string, minutes: string): number | null {
  const h = Math.max(0, Math.floor(Number(hours) || 0))
  const m = Math.max(0, Math.floor(Number(minutes) || 0))
  const total = h * 60 + m
  return total > 0 ? total : null
}

/** Turn an audit entry into a readable history line (same wording as the web). */
export function describeHistory(entry: TaskHistoryEntry): string {
  const m = entry.metadata || {}
  switch (entry.action) {
    case 'task_created':
      return 'created this task'
    case 'task_status_changed':
      return `marked the task ${m.to === 'done' ? 'complete' : 'incomplete'}`
    case 'task_assigned':
      return `assigned the task to ${m.assignee || 'someone'}`
    case 'task_due_changed':
      return m.dueDate ? `set the due date to ${new Date(m.dueDate).toLocaleDateString()}` : 'cleared the due date'
    case 'task_subtasks_updated':
      return `updated subtasks (${m.completed ?? 0}/${m.total ?? 0} complete)`
    case 'task_renamed':
      return `renamed the task${m.title ? ` to "${m.title}"` : ''}`
    case 'task_priority_changed':
      return `changed priority to ${m.priority || 'none'}`
    case 'task_estimate_changed':
      return m.estimateMinutes ? `set the time estimate to ${fmtMinutes(Number(m.estimateMinutes))}` : 'cleared the time estimate'
    case 'task_comment_added':
      return `commented: "${String(m.snippet || '').trim()}"`
    case 'task_review_approved':
      return `approved this AI task${m.assignee ? `, assigning it to ${m.assignee}` : ''}`
    case 'task_review_unapproved':
      return 'sent this AI task back for review'
    case 'tasks_merged': {
      const count = Number(m.mergedCount ?? 0)
      const titles = Array.isArray(m.mergedTitles) ? m.mergedTitles.join('", "') : ''
      return `merged ${count} ${count === 1 ? 'task' : 'tasks'} into this one${titles ? `: "${titles}"` : ''}`
    }
    case 'task_merged_away':
      return `merged this task into${m.intoTitle ? ` "${m.intoTitle}"` : ' another task'}`
    default:
      return entry.action.replace(/_/g, ' ')
  }
}

/**
 * The @mention being typed at the end of a comment, or null. Phones have no
 * reliable caret position, so only a mention at the end of the text counts.
 */
export function activeMentionQuery(text: string): string | null {
  const match = /(^|\s)@([^\s@]*)$/.exec(text)
  return match ? match[2] : null
}

/**
 * Replace the trailing @query with the colleague's tag. The tag format is the
 * one the server parses: `@email`, or `@First_Last` when there is no email.
 */
export function insertMention(text: string, colleague: { name: string; email?: string | null }): string {
  const tag = colleague.email ? `@${colleague.email}` : `@${colleague.name.replace(/\s+/g, '_')}`
  return text.replace(/(^|\s)@([^\s@]*)$/, (_m, lead: string) => `${lead}${tag} `)
}

/** Local date key (YYYY-MM-DD) plus a 24h "HH:MM" time, as an ISO timestamp. */
export function reminderIso(dateKey: string, time: string): string | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey)
  const t = /^(\d{1,2}):(\d{2})$/.exec(time)
  if (!d || !t) return null
  const at = new Date(Number(d[1]), Number(d[2]) - 1, Number(d[3]), Number(t[1]), Number(t[2]), 0, 0)
  return Number.isNaN(at.getTime()) ? null : at.toISOString()
}

export function fmtDateTime(value?: string | null): string {
  if (!value) return ''
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}
