import { describe, expect, it } from 'vitest'
import {
  acceptedCaseTypes,
  applyPerformance,
  boundedNumber,
  computeProfileStrength,
  formatCurrency,
  formatPercentage,
  licenseUploadOutcome,
  normalizeAttorneyProfile,
  phoneError,
  responseRoutingNote,
  toAttorneyCaseType,
  toProfileUpdatePayload,
  toggleAcceptedCaseType,
  toggleIntakeDay,
} from './attorneyProfile'

describe('normalizeAttorneyProfile', () => {
  it('parses JSON-string columns and falls back to registration specialties', () => {
    const p = normalizeAttorneyProfile({
      specialties: '[]',
      attorney: { name: 'Ann', specialties: '["vehicle"]' },
      languages: '["English","Spanish"]',
      jurisdictions: JSON.stringify([{ state: 'CA', counties: ['Los Angeles'] }]),
      intakeHours: '[{"dayOfWeek":1,"startTime":8,"endTime":16}]',
    })
    expect(p.specialties).toEqual(['vehicle'])
    expect(p.languages).toEqual(['English', 'Spanish'])
    expect(p.jurisdictions).toEqual([{ state: 'CA', counties: ['Los Angeles'], cities: [] }])
    expect(p.intakeHours).toEqual([{ dayOfWeek: 1, startTime: 8, endTime: 16 }])
  })

  it('treats missing intake hours as 24/7 and keeps an explicit empty list', () => {
    expect(normalizeAttorneyProfile({}).intakeHours).toBe('24/7')
    expect(normalizeAttorneyProfile({ intakeHours: [] }).intakeHours).toEqual([])
  })
})

describe('toProfileUpdatePayload', () => {
  it('sends every field with raw arrays', () => {
    const p = normalizeAttorneyProfile({ attorney: { name: 'Ann' }, languages: [' Spanish ', ''] })
    const payload = toProfileUpdatePayload(p)
    expect(payload.name).toBe('Ann')
    expect(payload.languages).toEqual(['Spanish'])
    expect(payload).toHaveProperty('excludedCaseTypes')
    expect(payload).toHaveProperty('firmLocations')
  })
})

describe('profile helpers', () => {
  it('applies performance counters over cached profile values', () => {
    const p = applyPerformance(normalizeAttorneyProfile({ totalCases: 1 }), { leadMetrics: { totalLeads: 9, conversionRate: 50 } })
    expect(p.totalCases).toBe(9)
    expect(p.successRate).toBe(50)
  })

  it('scores profile strength on the same four items as the web', () => {
    const s = computeProfileStrength({ photoUrl: 'x', bio: ' ', languages: ['Spanish'], totalSettlements: 0 })
    expect(s.percent).toBe(50)
    expect(s.missing.map((m) => m.label)).toEqual(['Practice Description', 'Settlement History'])
  })

  it('maps legacy case-type slugs and writes the excluded complement', () => {
    expect(toAttorneyCaseType('vehicle')).toBe('vehicle')
    const accepted = acceptedCaseTypes(['vehicle', 'medmal'], ['medmal'])
    expect(accepted).toEqual(['vehicle'])
    const next = toggleAcceptedCaseType(accepted, 'dog_bite')
    expect(next.specialties).toEqual(['vehicle', 'dog_bite'])
    expect(next.excludedCaseTypes).not.toContain('vehicle')
    expect(next.excludedCaseTypes).toContain('medmal')
  })

  it('toggles intake days in weekday order', () => {
    expect(toggleIntakeDay([{ dayOfWeek: 3, startTime: 9, endTime: 17 }], 1).map((w) => w.dayOfWeek)).toEqual([1, 3])
    expect(toggleIntakeDay([{ dayOfWeek: 3, startTime: 9, endTime: 17 }], 3)).toEqual([])
  })

  it('warns at the routing thresholds for response time', () => {
    expect(responseRoutingNote(24)).toBeNull()
    expect(responseRoutingNote(25)?.level).toBe('warning')
    expect(responseRoutingNote(49)?.level).toBe('danger')
  })

  it('bounds numeric inputs and formats percentages', () => {
    expect(boundedNumber('', 0, 4)).toBeNull()
    expect(boundedNumber('9', 0, 4)).toBe(4)
    expect(formatPercentage(87.5)).toBe('87.5%')
    expect(formatPercentage(0)).toBe('0%')
  })

  it('words each license upload outcome differently', () => {
    expect(licenseUploadOutcome(null).title).toBe('Document saved')
    const base = { licenseNumber: '123', state: 'CA', status: null, recordName: 'Ann Lee', nameMatch: 'match' }
    expect(licenseUploadOutcome({ ...base, verified: true }).body).toContain('for Ann Lee')
    expect(licenseUploadOutcome({ ...base, verified: false, nameMatch: 'mismatch' }).title).toBe('This license is under a different name')
    expect(licenseUploadOutcome({ ...base, verified: false, status: 'Inactive' }).body).toContain('as Inactive')
  })

  it('formats whole dollars', () => {
    expect(formatCurrency(12500.4)).toBe('$12,500')
    expect(formatCurrency(0)).toBe('$0')
  })

  it('validates phones like the web', () => {
    expect(phoneError('')).toBeNull()
    expect(phoneError('(555) 555-0100')).toBeNull()
    expect(phoneError('123-456-7890')).not.toBeNull()
    expect(phoneError('+44 20 7946 0958')).toBeNull()
  })
})
