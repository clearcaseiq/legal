import { describe, expect, it } from 'vitest'
import {
  activeMentionQuery,
  describeHistory,
  estimateFromInputs,
  fmtMinutes,
  insertMention,
  isRoseTask,
  reminderIso,
} from './taskDetail'
import { caseTabForTaskAction, resolveTaskPrimaryAction } from './taskPrimaryActions'

describe('task detail helpers', () => {
  it('formats and parses time estimates', () => {
    expect(fmtMinutes(95)).toBe('1h 35m')
    expect(fmtMinutes(0)).toBe('0m')
    expect(estimateFromInputs('1', '30')).toBe(90)
    expect(estimateFromInputs('', '')).toBeNull()
    expect(estimateFromInputs('abc', '-5')).toBeNull()
  })

  it('describes history entries the way the web does', () => {
    expect(describeHistory({ id: '1', action: 'task_status_changed', actor: 'A', metadata: { to: 'done' }, createdAt: '' })).toBe(
      'marked the task complete'
    )
    expect(describeHistory({ id: '2', action: 'task_assigned', actor: 'A', metadata: { assignee: 'Dana' }, createdAt: '' })).toBe(
      'assigned the task to Dana'
    )
    expect(describeHistory({ id: '3', action: 'something_new', actor: 'A', createdAt: '' })).toBe('something new')
  })

  it('finds and completes a trailing @mention', () => {
    expect(activeMentionQuery('Please check @da')).toBe('da')
    expect(activeMentionQuery('@')).toBe('')
    expect(activeMentionQuery('email me at a@b.com')).toBeNull()
    expect(activeMentionQuery('@dana done')).toBeNull()
    expect(insertMention('Please check @da', { name: 'Dana Lee', email: 'dana@firm.com' })).toBe('Please check @dana@firm.com ')
    expect(insertMention('@da', { name: 'Dana Lee', email: null })).toBe('@Dana_Lee ')
  })

  it('builds a reminder timestamp from a local date and time', () => {
    const iso = reminderIso('2026-12-08', '09:00')
    expect(iso).not.toBeNull()
    const d = new Date(iso as string)
    expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()]).toEqual([2026, 11, 8, 9, 0])
    expect(reminderIso('12/08/2026', '09:00')).toBeNull()
  })

  it('recognises tasks Rose raised', () => {
    expect(isRoseTask({ taskType: 'coach' })).toBe(true)
    expect(isRoseTask({ taskType: 'manual', createdByName: 'Rose — AI Case Manager' })).toBe(true)
    expect(isRoseTask({ taskType: 'manual', createdByName: 'Sri Reddy' })).toBe(false)
  })
})

describe('caseTabForTaskAction', () => {
  it('maps a task Next step onto the mobile case tabs', () => {
    expect(caseTabForTaskAction('open_insurance')).toBe('claim')
    expect(caseTabForTaskAction('open_demand')).toBe('resolution')
    expect(caseTabForTaskAction('send_retainer')).toBe('documents')
    expect(caseTabForTaskAction('collect_item', { done: true })).toBe('documents')
    expect(caseTabForTaskAction('open_client_info')).toBe('overview')
    expect(caseTabForTaskAction('open_workflow')).toBe('tasks')
    expect(caseTabForTaskAction('run_conflict')).toBeNull()
  })

  it('gives a conflict-check task the Run action', () => {
    expect(resolveTaskPrimaryAction({ title: 'Complete conflict check' })?.kind).toBe('run_conflict')
  })
})
