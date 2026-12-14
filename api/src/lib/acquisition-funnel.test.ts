import { describe, expect, it } from 'vitest'
import { buildAcquisitionFunnel, leadIdFromPaymentMetadata, type AcquisitionLead, type AcquisitionPayment } from './acquisition-funnel'

function lead(overrides: Partial<AcquisitionLead> & Pick<AcquisitionLead, 'id' | 'status'>): AcquisitionLead {
  return {
    submittedAt: new Date('2026-11-01T00:00:00Z'),
    routingLocked: false,
    assignedAttorneyId: null,
    introductionCount: 0,
    ...overrides,
  }
}

function payment(overrides: Partial<AcquisitionPayment> & Pick<AcquisitionPayment, 'attorneyId' | 'status'>): AcquisitionPayment {
  return {
    leadId: null,
    amount: 750,
    createdAt: new Date('2026-11-02T00:00:00Z'),
    ...overrides,
  }
}

describe('acquisition funnel', () => {
  it('reads a lead id from payment metadata', () => {
    expect(leadIdFromPaymentMetadata('{"leadId":"lead-1","pilot":true}')).toBe('lead-1')
    expect(leadIdFromPaymentMetadata('not-json "leadId":"lead-2"')).toBe('lead-2')
    expect(leadIdFromPaymentMetadata(null)).toBeNull()
  })

  it('counts qualified through retained and prices contribution after the estimated card fee', () => {
    const report = buildAcquisitionFunnel({
      windowDays: 90,
      leads: [
        lead({ id: 'q', status: 'submitted' }),
        lead({ id: 'r', status: 'submitted', introductionCount: 1 }),
        lead({ id: 'a', status: 'accepted', introductionCount: 1, assignedAttorneyId: 'att-1', routingLocked: true }),
        lead({ id: 'p', status: 'contacted', introductionCount: 1, assignedAttorneyId: 'att-1', routingLocked: true }),
        lead({ id: 'kept', status: 'retained', introductionCount: 1, assignedAttorneyId: 'att-1', routingLocked: true }),
      ],
      payments: [
        payment({ attorneyId: 'att-1', leadId: 'p', status: 'paid', createdAt: new Date('2026-11-03T00:00:00Z') }),
        payment({ attorneyId: 'att-1', leadId: 'kept', status: 'paid', createdAt: new Date('2026-11-04T00:00:00Z') }),
      ],
    })

    expect(report.stages.map((stage) => [stage.key, stage.count])).toEqual([
      ['qualified', 5],
      ['routed', 4],
      ['accepted', 3],
      ['paid', 2],
      ['retained', 1],
      ['repeatPurchased', 1],
    ])
    expect(report.collected).toBe(1500)
    expect(report.refunds).toBe(0)
    expect(report.net).toBe(1500)
    expect(report.estimatedProcessorFees).toBe(44.1)
    expect(report.contribution).toBe(1455.9)
    expect(report.margin).toBeCloseTo(1455.9 / 1500)
    expect(report.cohorts[0]).toMatchObject({ cohort: '2026-11', paid: 2, retained: 1, contribution: 1455.9 })
  })

  it('does not treat a waived fee as paid, and keeps a retained case visible when it was not charged', () => {
    const report = buildAcquisitionFunnel({
      windowDays: 90,
      leads: [lead({ id: 'waived', status: 'retained', routingLocked: true, introductionCount: 1 })],
      payments: [payment({ attorneyId: 'att-1', leadId: 'waived', status: 'skipped_payments_disabled', amount: 0 })],
    })

    expect(report.stages.find((stage) => stage.key === 'paid')?.count).toBe(0)
    expect(report.stages.find((stage) => stage.key === 'retained')?.count).toBe(0)
    expect(report.retainedUnpaid).toBe(1)
    expect(report.waived).toBe(1)
    expect(report.contribution).toBe(0)
    expect(report.margin).toBeNull()
  })

  it('counts a subscription credit as paid and leaves it out of cash contribution', () => {
    const report = buildAcquisitionFunnel({
      windowDays: 90,
      leads: [lead({ id: 'credit', status: 'retained', routingLocked: true, introductionCount: 1, assignedAttorneyId: 'att-1' })],
      payments: [payment({ attorneyId: 'att-1', leadId: 'credit', status: 'applied', amount: 0 })],
    })

    expect(report.stages.find((stage) => stage.key === 'paid')?.count).toBe(1)
    expect(report.subscriptionCovered).toBe(1)
    expect(report.collected).toBe(0)
    expect(report.contribution).toBe(0)
  })

  it('removes a refunded fee from paid cases and keeps the estimated card fee', () => {
    const report = buildAcquisitionFunnel({
      windowDays: 90,
      leads: [lead({ id: 'back', status: 'retained', routingLocked: true, introductionCount: 1, assignedAttorneyId: 'att-1' })],
      payments: [
        payment({ attorneyId: 'att-1', leadId: 'back', status: 'paid', createdAt: new Date('2026-11-02T00:00:00Z') }),
        payment({ attorneyId: 'att-1', leadId: 'back', status: 'refunded', createdAt: new Date('2026-11-05T00:00:00Z') }),
      ],
    })

    expect(report.stages.find((stage) => stage.key === 'paid')?.count).toBe(0)
    expect(report.collected).toBe(750)
    expect(report.refunds).toBe(750)
    expect(report.net).toBe(0)
    expect(report.estimatedProcessorFees).toBe(22.05)
    expect(report.contribution).toBe(-22.05)
    expect(report.margin).toBeNull()
  })

  it('does not call the next case a repeat when the earlier fee was refunded', () => {
    const report = buildAcquisitionFunnel({
      windowDays: 90,
      leads: [
        lead({ id: 'first', status: 'accepted', routingLocked: true, introductionCount: 1, assignedAttorneyId: 'att-1' }),
        lead({ id: 'second', status: 'accepted', routingLocked: true, introductionCount: 1, assignedAttorneyId: 'att-1' }),
      ],
      payments: [
        payment({ attorneyId: 'att-1', leadId: 'first', status: 'paid', createdAt: new Date('2026-10-01T00:00:00Z') }),
        payment({ attorneyId: 'att-1', leadId: 'first', status: 'refunded', createdAt: new Date('2026-10-02T00:00:00Z') }),
        payment({ attorneyId: 'att-1', leadId: 'second', status: 'paid', createdAt: new Date('2026-11-02T00:00:00Z') }),
      ],
    })

    expect(report.stages.find((stage) => stage.key === 'repeatPurchased')?.count).toBe(0)
    expect(report.stages.find((stage) => stage.key === 'paid')?.count).toBe(1)
  })

  it('does not treat a rejected case as accepted', () => {
    const report = buildAcquisitionFunnel({
      windowDays: 0,
      leads: [lead({ id: 'no', status: 'rejected', routingLocked: true, introductionCount: 1 })],
      payments: [],
    })

    expect(report.stages.find((stage) => stage.key === 'routed')?.count).toBe(1)
    expect(report.stages.find((stage) => stage.key === 'accepted')?.count).toBe(0)
  })
})
