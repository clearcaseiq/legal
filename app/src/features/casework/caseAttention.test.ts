import { describe, expect, it } from 'vitest'
import type { CaseIntelligenceGap } from '../../lib/api'
import { buildAttentionItems, type AttentionTask } from './caseAttention'

const NOW = new Date('2026-12-21T09:00:00')
const inDays = (n: number) => new Date(NOW.getTime() + n * 86_400_000).toISOString()

const gap = (key: string, over: Partial<CaseIntelligenceGap> = {}): CaseIntelligenceGap => ({
  key,
  label: key.replace(/_/g, ' '),
  category: 'evidence',
  severity: 4,
  valueImpact: 'high',
  rationale: '',
  actions: ['assign_paralegal'],
  ...over,
})

const solTask: AttentionTask = { id: 'sol', title: 'Statute of limitations', deadlineType: 'sol', status: 'open', dueDate: inDays(600) }

function build(over: Partial<Parameters<typeof buildAttentionItems>[0]> = {}) {
  return buildAttentionItems({
    gaps: [],
    tasks: [solTask],
    healthAlerts: [],
    demandBlockers: [],
    demandPending: true,
    sol: { daysRemaining: 600, expiresAt: inDays(600) },
    now: NOW,
    ...over,
  })
}

describe('buildAttentionItems', () => {
  it('shows a gap once, with the task already covering it instead of a new one', () => {
    const items = build({
      gaps: [gap('police_report', { tracking: { status: 'tasked', home: 'tasks', task: { id: 't1', title: 'Order police report', assignedTo: 'Kim', assignedRole: null } } })],
      tasks: [solTask, { id: 't1', title: 'Order police report', status: 'open', dueDate: inDays(2) }],
    })
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ kind: 'gap', task: { id: 't1', assignedTo: 'Kim' }, section: 'tasks' })
  })

  it('folds a demand-gate blocker into the readiness gap that describes the same work', () => {
    const items = build({
      gaps: [gap('medical_records')],
      demandBlockers: [
        { key: 'no_medical_records', title: 'No medical records', detail: '' },
        { key: 'impact_evidence_missing', title: 'No impact evidence', detail: '' },
      ],
    })
    expect(items.map((i) => i.key)).toEqual(['gap:medical_records', 'gate:impact_evidence_missing'])
    expect(items[0].blocksDemand).toBe(true)
  })

  it('drops demand-gate blockers once the demand has gone out', () => {
    const items = build({ demandPending: false, demandBlockers: [{ key: 'impact_evidence_missing', title: 'x', detail: '' }] })
    expect(items).toEqual([])
  })

  it('leaves out health alerts that restate deadlines or evidence gaps, and repeats none', () => {
    const items = build({
      healthAlerts: [
        { type: 'deadline_risk', severity: 'warning', message: 'Upcoming deadlines within 7 days' },
        { type: 'evidence_gaps', severity: 'warning', message: 'Evidence gaps detected' },
        { type: 'stalled_case', severity: 'warning', message: 'No contact attempts logged' },
        { type: 'stalled_case', severity: 'warning', message: 'No contact attempts logged' },
      ],
    })
    expect(items.map((i) => i.title)).toEqual(['No contact attempts logged'])
    expect(items[0].section).toBe('notes')
  })

  it('pins overdue hard deadlines above everything else and ignores set-aside gaps', () => {
    const items = build({
      gaps: [gap('photos'), gap('witness_statements', { tracking: { status: 'dismissed', home: 'documents' } })],
      tasks: [solTask, { id: 'd1', title: 'File proof of service', taskType: 'filing', status: 'open', dueDate: inDays(-2) }],
    })
    expect(items[0]).toMatchObject({ key: 'task:d1', severity: 'critical', pinned: true, detail: 'Overdue by 2 days' })
    expect(items.map((i) => i.key)).not.toContain('gap:witness_statements')
  })

  it('flags an undocketed SOL and a docketed date that disagrees with the computed one', () => {
    expect(build({ tasks: [] })[0]).toMatchObject({ key: 'sol', severity: 'critical', pinned: true, title: 'Statute of limitations is not docketed' })
    expect(build({ sol: { daysRemaining: 590, expiresAt: inDays(590) } })[0].title).toBe('Docketed SOL differs from the computed date')
  })

  it('warns as the docketed SOL approaches and stays quiet when it is far off', () => {
    expect(build()).toEqual([])
    const near = { ...solTask, dueDate: inDays(60) }
    expect(build({ tasks: [near], sol: { daysRemaining: 60, expiresAt: inDays(60) } })[0]).toMatchObject({ severity: 'critical', title: 'Statute of limitations in 60 days' })
  })
})
