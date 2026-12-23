import { describe, expect, it } from 'vitest'
import { careReceived, scoringMonths, treatmentCourses, treatmentDuration } from './treatment-episodes'

const facts = (treatment: Record<string, any>[], extra: Record<string, any> = {}) => ({ treatment, ...extra })

describe('treatmentCourses', () => {
  it('counts one course entered under several body regions once', () => {
    const courses = treatmentCourses(facts([
      { type: 'pt', region: 'neck' },
      { type: 'pt', region: 'upper_back' },
      { type: 'physical_therapy', region: 'lower_back' },
    ]))
    expect(courses).toHaveLength(1)
    expect(courses[0]).toMatchObject({ kind: 'pt', ongoing: true, entries: 3, regions: ['neck', 'upper_back', 'lower_back'] })
  })

  it('keeps different kinds of care apart', () => {
    expect(treatmentCourses(facts([{ type: 'pt' }, { type: 'chiropractic' }, { type: 'specialist' }]))).toHaveLength(3)
  })

  it('keeps the same kind of care from different providers apart', () => {
    expect(treatmentCourses(facts([{ type: 'pt', provider: 'Valley PT' }, { type: 'pt', provider: 'Coast Rehab' }]))).toHaveLength(2)
  })

  it('treats dated visits within one course as one course', () => {
    const visits = ['2026-01-05', '2026-01-19', '2026-02-02', '2026-02-16'].map((date) => ({ type: 'pt', date }))
    expect(treatmentCourses(facts(visits))).toHaveLength(1)
  })

  it('splits a kind of care resumed after a long break', () => {
    const courses = treatmentCourses(facts([
      { type: 'pt', date: '2026-01-05' },
      { type: 'pt', date: '2026-02-01' },
      { type: 'pt', date: '2026-08-01' },
    ]))
    expect(courses.map((c) => [c.firstDate, c.lastDate])).toEqual([
      ['2026-01-05', '2026-02-01'],
      ['2026-08-01', '2026-08-01'],
    ])
  })

  it('tells free-text "other" treatments apart by their text', () => {
    expect(treatmentCourses(facts([{ type: 'other_tx', notes: 'TENS unit' }, { type: 'other_tx', notes: 'Cupping' }]))).toHaveLength(2)
  })

  it('does not count imaging, surgery, recommendations or findings as care', () => {
    expect(treatmentCourses(facts([
      { type: 'mri', region: 'neck' },
      { type: 'imaging', imaging: 'ct_scan' },
      { type: 'surgery', region: 'lower_back' },
      { type: 'surgery_status', status: 'completed' },
      { type: 'future_treatment', recommendation: 'surgery' },
      { type: 'procedure', procedure: 'epidural' },
      { type: 'back_finding', finding: 'radiating_pain' },
    ]))).toEqual([])
  })
})

describe('treatmentDuration', () => {
  it('uses a recorded duration first', () => {
    expect(treatmentDuration(facts([{ type: 'pt' }], { treatmentProfile: { durationMonths: 7 } }))).toEqual({ months: 7, basis: 'recorded' })
  })

  it('measures dated visits by their span, not their number', () => {
    const visits = Array.from({ length: 12 }, (_, i) => ({ type: 'pt', date: `2026-01-${String(1 + i * 2).padStart(2, '0')}` }))
    expect(treatmentDuration(facts(visits))).toEqual({ months: 1, basis: 'dated' })
  })

  it('measures care derived from uploaded records across the visit dates the record prints', () => {
    const fromRecords = {
      provider: 'From uploaded records',
      diagnosis: 'M51.26',
      treatment: 'Lumbar disc herniation, PT and pain management',
      date: '2026-02-01',
      visitDates: ['2026-02-01', '2026-03-15', '2026-06-20'],
      sourceFileId: 'file-1',
    }
    expect(treatmentCourses(facts([fromRecords]))).toHaveLength(1)
    expect(treatmentDuration(facts([fromRecords, { type: 'pt', region: 'lower_back' }]))).toEqual({ months: 5, basis: 'dated' })
  })

  it('reports ongoing care without dates as unknown duration, however many regions or courses', () => {
    expect(treatmentDuration(facts([{ type: 'pt', region: 'neck' }]))).toEqual({ months: null, basis: 'unknown' })
    expect(treatmentDuration(facts([
      { type: 'pt', region: 'neck' }, { type: 'pt', region: 'lower_back' }, { type: 'chiropractic' }, { type: 'pain_management' },
    ]))).toEqual({ months: null, basis: 'unknown' })
  })

  it('gives single visits no ongoing duration', () => {
    expect(treatmentDuration(facts([{ type: 'urgent_care' }, { type: 'injection', region: 'neck' }]))).toEqual({ months: 0, basis: 'visits_only' })
  })

  it('gives imaging, surgery and recommendations no duration', () => {
    expect(treatmentDuration(facts([
      { type: 'mri' }, { type: 'surgery' }, { type: 'surgery_status', status: 'completed' }, { type: 'future_treatment', recommendation: 'pt' },
    ]))).toEqual({ months: 0, basis: 'none' })
  })

  it('scores unknown duration at the lowest band only', () => {
    expect(scoringMonths({ months: null, basis: 'unknown' })).toBe(1)
    expect(scoringMonths({ months: 0, basis: 'visits_only' })).toBe(0)
    expect(scoringMonths({ months: 9, basis: 'dated' })).toBe(9)
  })
})

describe('careReceived', () => {
  it('is "treated" when care is on file', () => {
    expect(careReceived(facts([{ type: 'urgent_care' }]))).toBe('treated')
  })

  it('is "not_treated" only when the claimant said so', () => {
    expect(careReceived(facts([], { intakeData: { initialCare: { facility: 'none' } } }))).toBe('not_treated')
    expect(careReceived(facts([], { careReceived: 'not_treated' }))).toBe('not_treated')
  })

  it('is "unknown" when the claimant did not say', () => {
    expect(careReceived(facts([]))).toBe('unknown')
    expect(careReceived(facts([{ type: 'mri' }]))).toBe('unknown')
  })
})
