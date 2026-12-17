import { describe, expect, it, vi } from 'vitest'

vi.mock('./prisma', () => ({ prisma: {} }))

import type { CaseGap } from './case-intelligence'
import {
  annotateGaps,
  clampDeferUntil,
  computeReadiness,
  parseGapOverrides,
  type GapLinkContext,
} from './gap-readiness'

function gap(over: Partial<CaseGap> & { key: string }): CaseGap {
  return {
    label: over.key,
    category: 'evidence',
    severity: 3,
    valueImpact: 'medium',
    rationale: '',
    actions: ['request_from_client'],
    ...over,
  }
}

const emptyCtx: GapLinkContext = { openTasks: [], openRequests: [], evidenceFiles: [], overrides: new Map() }

describe('annotateGaps', () => {
  it('links an open gap to the open task covering its work', () => {
    const [g] = annotateGaps([gap({ key: 'police_report', requestedDoc: 'police_report' })], {
      ...emptyCtx,
      openTasks: [
        { id: 't1', title: 'Secure police report', checkpointType: null, notes: null, assignedTo: 'Pat', assignedRole: 'paralegal' },
      ],
    })
    expect(g.tracking.status).toBe('tasked')
    expect(g.tracking.task?.id).toBe('t1')
  })

  it('falls back to an open document request for the same doc', () => {
    const [g] = annotateGaps([gap({ key: 'medical_records', requestedDoc: 'medical_records' })], {
      ...emptyCtx,
      openRequests: [{ id: 'r1', requestedDocs: JSON.stringify(['medical_records']) }],
    })
    expect(g.tracking.status).toBe('requested')
    expect(g.tracking.documentRequestId).toBe('r1')
    expect(g.tracking.home).toBe('documents')
  })

  it('separates received evidence from verified evidence', () => {
    const received = annotateGaps([gap({ key: 'police_report', resolved: true })], {
      ...emptyCtx,
      evidenceFiles: [{ category: 'police_report', isVerified: false }],
    })[0]
    const verified = annotateGaps([gap({ key: 'police_report', resolved: true })], {
      ...emptyCtx,
      evidenceFiles: [{ category: 'police_report', isVerified: true }],
    })[0]
    expect(received.tracking.status).toBe('received')
    expect(verified.tracking.status).toBe('verified')
  })

  it('applies an attorney override to an open gap', () => {
    const overrides = parseGapOverrides([
      { action: 'gap_not_applicable', metadata: JSON.stringify({ gapKey: 'prior_injuries', reason: 'None' }), createdAt: new Date() },
    ])
    const [g] = annotateGaps([gap({ key: 'prior_injuries' })], { ...emptyCtx, overrides })
    expect(g.tracking.status).toBe('not_applicable')
    expect(g.tracking.override?.reason).toBe('None')
  })
})

describe('parseGapOverrides', () => {
  it('lets a later reopen clear an earlier dismissal', () => {
    const t = Date.now()
    const map = parseGapOverrides([
      { action: 'gap_dismissed', metadata: JSON.stringify({ gapKey: 'photos' }), createdAt: new Date(t) },
      { action: 'gap_reopened', metadata: JSON.stringify({ gapKey: 'photos' }), createdAt: new Date(t + 1) },
    ])
    expect(map.has('photos')).toBe(false)
  })

  it('drops a deferral once its date has passed', () => {
    const map = parseGapOverrides(
      [{ action: 'gap_deferred', metadata: JSON.stringify({ gapKey: 'photos', until: '2026-01-01T00:00:00.000Z' }), createdAt: new Date('2025-12-01') }],
      new Date('2026-02-01'),
    )
    expect(map.has('photos')).toBe(false)
  })
})

describe('computeReadiness', () => {
  it('counts outstanding gaps by impact and ranks the top three', () => {
    const tracked = annotateGaps(
      [
        gap({ key: 'police_report', severity: 5, valueImpact: 'high' }),
        gap({ key: 'defendant_carrier', severity: 5, valueImpact: 'high' }),
        gap({ key: 'prior_injuries', severity: 3, valueImpact: 'medium' }),
        gap({ key: 'daily_impact', severity: 2, valueImpact: 'low' }),
        gap({ key: 'photos', resolved: true }),
      ],
      emptyCtx,
    )
    const r = computeReadiness(tracked)
    expect(r.counts).toEqual({ high: 2, medium: 1, low: 1 })
    expect(r.outstanding).toBe(4)
    expect(r.topPriorities.map((p) => p.key)).toEqual(['police_report', 'defendant_carrier', 'prior_injuries'])
    expect(r.status).toBe('action_required')
    expect(r.completeness).toBe(20)
  })

  it('excludes set-aside gaps from completeness and reports ready when nothing is left', () => {
    const overrides = parseGapOverrides([
      { action: 'gap_dismissed', metadata: JSON.stringify({ gapKey: 'daily_impact' }), createdAt: new Date() },
    ])
    const r = computeReadiness(
      annotateGaps([gap({ key: 'daily_impact' }), gap({ key: 'photos', resolved: true })], { ...emptyCtx, overrides }),
    )
    expect(r.setAside).toBe(1)
    expect(r.completeness).toBe(100)
    expect(r.status).toBe('ready')
  })
})

describe('clampDeferUntil', () => {
  it('defaults to two weeks and caps at 180 days', () => {
    const now = new Date('2026-01-01T00:00:00Z')
    expect(clampDeferUntil(undefined, now).toISOString()).toBe('2026-01-15T00:00:00.000Z')
    expect(clampDeferUntil('2030-01-01T00:00:00Z', now).toISOString()).toBe('2026-06-30T00:00:00.000Z')
  })
})
