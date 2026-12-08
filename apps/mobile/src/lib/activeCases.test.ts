import { describe, expect, it } from 'vitest'
import {
  buildCaseRows,
  classifyDue,
  compactMoney,
  consultTodayLeadIds,
  EMPTY_FILTERS,
  listTitle,
  passesFilters,
  passesView,
  scopeRows,
  teamNameLookup,
  viewCounts,
} from './activeCases'
import { mobileTargetForWebPath } from './webRoutes'

const NOW = new Date(2026, 11, 7, 10, 0, 0)

function lead(id: string, overrides: any = {}) {
  return {
    id,
    status: 'retained',
    updatedAt: new Date(2026, 11, 1).toISOString(),
    ...overrides,
    assessment: { id: `a-${id}`, claimType: 'auto', venueState: 'CA', ...(overrides.assessment || {}) },
  }
}

describe('buildCaseRows', () => {
  it('keeps only accepted cases', () => {
    const rows = buildCaseRows([lead('1'), lead('2', { status: 'submitted' }), lead('3', { status: 'contacted' })], { now: NOW })
    expect(rows.map((r) => r.id)).toEqual(['1', '3'])
  })

  it('names the case by caption, then client, then claim type', () => {
    const rows = buildCaseRows(
      [
        lead('1', { assessment: { caseName: 'Rivera v. Delgado' } }),
        lead('2', { assessment: { user: { firstName: 'Ana', lastName: 'Rivera' } } }),
        lead('3'),
      ],
      { now: NOW },
    )
    expect(rows.map((r) => r.client)).toEqual(['Rivera v. Delgado', 'Ana Rivera', 'Vehicle accident'])
  })

  it('uses the server next action, tone and requested docs', () => {
    const [row] = buildCaseRows(
      [lead('1', { demandReadiness: { nextAction: { actionType: 'request_documents', requestedDocs: ['medical_records', 'bills'], targetSection: 'documents' } } })],
      { now: NOW },
    )
    expect(row.nextAction).toBe('Request medical records +1')
    expect(row.actionTone).toBe('amber')
    expect(row.actionHref).toBe('/attorney-dashboard/lead/1/documents')
  })

  it('turns overdue tasks rose and task-driven due labels', () => {
    const [row] = buildCaseRows(
      [lead('1', { demandReadiness: { overdueTaskCount: 2, nextAction: { actionType: 'open_demand' } } })],
      { now: NOW },
    )
    expect(row.actionTone).toBe('rose')
    expect(row.dueLabel).toBe('2 overdue')
  })

  it('closed cases show no live work', () => {
    const [row] = buildCaseRows([lead('1', { assessment: { caseStage: 'CLOSED' }, demandReadiness: { isDemandReady: true } })], {
      now: NOW,
      consultToday: new Set(['1']),
    })
    expect(row.nextAction).toBe('Case closed')
    expect(row.dueLabel).toBe('Closed')
    expect(viewCounts([row])).toEqual({ all: 1, consults: 0, tasks: 0, demands: 0 })
  })

  it('a consult today wins over the readiness action', () => {
    const [row] = buildCaseRows([lead('1', { demandReadiness: { nextAction: { actionType: 'open_demand' } } })], {
      now: NOW,
      consultToday: new Set(['1']),
    })
    expect(row.nextAction).toBe('Consultation today')
    expect(row.dueLabel).toBe('Today')
  })

  it('falls back to the stage heuristic and SLA due date', () => {
    const [row] = buildCaseRows([lead('1', { status: 'contacted', updatedAt: new Date(2026, 11, 2).toISOString() })], { now: NOW })
    expect(row.nextAction).toBe('Schedule consult')
    expect(row.actionHref).toBe('/attorney-dashboard/schedule-consult/1')
    expect(row.dueLabel).toBe('Overdue 3d')
  })

  it('shows lifecycle, litigation, value and team', () => {
    const [row] = buildCaseRows(
      [
        lead('1', {
          assessment: {
            caseStage: 'NEGOTIATION',
            litigationStatus: 'filed',
            predictions: [{ createdAt: '2026-01-01', bands: JSON.stringify({ low: 1000, high: 2000 }) }, { createdAt: '2026-06-01', bands: { p25: 20000, p75: 80000 } }],
            firmCaseAssignments: [{ assignedAttorneyId: 'att1' }, { assignedUserId: 'u2' }],
          },
        }),
      ],
      { now: NOW, teamNameFor: teamNameLookup({ attorneys: [{ id: 'att1', name: 'Jane Doe' }], members: [{ user: { id: 'u2', firstName: 'Sam' } }] }) },
    )
    expect(row.lifecycleLabel).toBe('Negotiation')
    expect(row.litigationLabel).toBe('Suit filed')
    expect(row.valueLabel).toBe('$20k–$80k')
    expect(row.team).toEqual(['Jane Doe', 'Sam'])
  })
})

describe('views and filters', () => {
  const rows = buildCaseRows(
    [
      lead('1', { demandReadiness: { nextAction: { actionType: 'open_demand' } }, assessment: { evidenceFiles: [{ category: 'photos' }], predictions: { bands: { high: 60000 } } } }),
      lead('2', { status: 'consulted', assessment: { claimType: 'dog_bite' } }),
      lead('3', { assessment: { closedAt: '2026-12-01' } }),
    ],
    { now: NOW, consultToday: new Set(['2']) },
  )

  it('scopes active, closed and all', () => {
    expect(scopeRows(rows, 'active').map((r) => r.id)).toEqual(['1', '2'])
    expect(scopeRows(rows, 'closed').map((r) => r.id)).toEqual(['3'])
    expect(scopeRows(rows, 'all')).toHaveLength(3)
  })

  it('tile views', () => {
    expect(rows.filter((r) => passesView(r, 'consults')).map((r) => r.id)).toEqual(['2'])
    expect(rows.filter((r) => passesView(r, 'demands')).map((r) => r.id)).toEqual(['1'])
  })

  it('filters by type canonically, stage, value and evidence', () => {
    const ids = (f: Partial<typeof EMPTY_FILTERS>) => rows.filter((r) => passesFilters(r, { ...EMPTY_FILTERS, ...f })).map((r) => r.id)
    expect(ids({ type: 'motor_vehicle' })).toEqual(['1', '3'])
    expect(ids({ stage: 'consulted' })).toEqual(['2'])
    expect(ids({ value: 'high' })).toEqual(['1'])
    expect(ids({ evidence: 'photos' })).toEqual(['1'])
    expect(ids({ evidence: 'none' })).toEqual(['2', '3'])
  })

  it('titles the list by view and scope', () => {
    expect(listTitle('all', 'active')).toBe('My active cases')
    expect(listTitle('all', 'closed')).toBe('Closed cases')
    expect(listTitle('tasks', 'all')).toBe('Tasks due')
  })
})

describe('helpers', () => {
  it('compactMoney', () => {
    expect(compactMoney(0)).toBe('—')
    expect(compactMoney(950)).toBe('$950')
    expect(compactMoney(12_400)).toBe('$12k')
    expect(compactMoney(1_500_000)).toBe('$1.50M')
    expect(compactMoney(2_000_000)).toBe('$2M')
  })

  it('classifyDue', () => {
    expect(classifyDue(new Date(2026, 11, 7, 23), NOW).key).toBe('today')
    expect(classifyDue(new Date(2026, 11, 8), NOW).label).toBe('Tomorrow')
    expect(classifyDue(new Date(2026, 11, 6), NOW).label).toBe('Overdue 1d')
  })

  it('consultTodayLeadIds', () => {
    const ids = consultTodayLeadIds(
      [
        { leadId: 'a', scheduledAt: new Date(2026, 11, 7, 15).toISOString() },
        { leadId: 'b', scheduledAt: new Date(2026, 11, 8, 9).toISOString() },
      ],
      NOW,
    )
    expect([...ids]).toEqual(['a'])
  })

  it('next-action links open app screens', () => {
    expect(mobileTargetForWebPath('/attorney-dashboard/schedule-consult/1')).toEqual({ pathname: '/(app)/schedule-consult', params: { leadId: '1' } })
    expect(mobileTargetForWebPath('/attorney-dashboard/lead/1/demand')).toEqual({ pathname: '/(app)/lead/[id]', params: { id: '1', tab: 'resolution' } })
  })
})
