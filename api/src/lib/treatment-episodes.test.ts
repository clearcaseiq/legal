import { describe, expect, it } from 'vitest'
import { careReceived, scoringMonths, treatmentCourses, treatmentDuration } from './treatment-episodes'
import { underwriteCase } from './underwriting-engine'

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
    expect(treatmentDuration(facts([{ type: 'pt' }], { treatmentProfile: { durationMonths: 7 } }))).toMatchObject({ months: 7, basis: 'recorded' })
  })

  it('measures dated visits by their span, not their number', () => {
    const visits = Array.from({ length: 12 }, (_, i) => ({ type: 'pt', date: `2026-01-${String(1 + i * 2).padStart(2, '0')}` }))
    expect(treatmentDuration(facts(visits))).toEqual({ months: 1, basis: 'dated', ongoing: true })
  })

  it('measures care derived from uploaded records across the visit dates the record prints', () => {
    const fromRecords = {
      provider: 'From uploaded records',
      diagnosis: 'M51.26',
      treatment: 'Lumbar disc herniation, PT and pain management',
      date: '2026-02-01',
      visitDates: ['2026-02-01', '2026-03-15', '2026-05-20'],
      sourceFileId: 'file-1',
    }
    expect(treatmentCourses(facts([fromRecords]))).toHaveLength(1)
    expect(treatmentDuration(facts([fromRecords, { type: 'pt', region: 'lower_back' }]))).toEqual({ months: 4, basis: 'dated', ongoing: true })
  })

  it('counts overlapping courses once', () => {
    // PT Jan 1 - Mar 2 and chiropractic Feb 1 - Apr 1 cover Jan 1 - Apr 1, not 4 months.
    const duration = treatmentDuration(facts([
      { type: 'pt', date: '2026-01-01' }, { type: 'pt', date: '2026-02-01' }, { type: 'pt', date: '2026-03-02' },
      { type: 'chiropractic', date: '2026-02-01' }, { type: 'chiropractic', date: '2026-03-01' }, { type: 'chiropractic', date: '2026-04-01' },
    ]))
    expect(duration).toEqual({ months: 3, basis: 'dated', ongoing: true })
  })

  it('does not count the time between separate courses', () => {
    // PT in January and again in August: two one-month courses, not eight months.
    const duration = treatmentDuration(facts([
      { type: 'pt', date: '2026-01-01' }, { type: 'pt', date: '2026-02-01' },
      { type: 'pt', date: '2026-08-01' }, { type: 'pt', date: '2026-09-01' },
    ]))
    expect(duration).toEqual({ months: 2, basis: 'dated', ongoing: true })
  })

  it('gives dated single visits no duration, however far apart', () => {
    expect(treatmentDuration(facts([{ type: 'er', date: '2026-01-01' }, { type: 'urgent_care', date: '2026-02-15' }])))
      .toEqual({ months: 0, basis: 'visits_only', ongoing: false })
  })

  it('reports dated care under a month as ongoing, at the lowest band', () => {
    const duration = treatmentDuration(facts([{ type: 'pt', date: '2026-01-01' }, { type: 'pt', date: '2026-01-10' }]))
    expect(duration).toEqual({ months: 0, basis: 'dated', ongoing: true })
    expect(scoringMonths(duration)).toBe(1)
  })

  it('reports ongoing care without dates as unknown duration, however many regions or courses', () => {
    expect(treatmentDuration(facts([{ type: 'pt', region: 'neck' }]))).toEqual({ months: null, basis: 'unknown', ongoing: true })
    expect(treatmentDuration(facts([
      { type: 'pt', region: 'neck' }, { type: 'pt', region: 'lower_back' }, { type: 'chiropractic' }, { type: 'pain_management' },
    ]))).toEqual({ months: null, basis: 'unknown', ongoing: true })
  })

  it('gives single visits no ongoing duration', () => {
    expect(treatmentDuration(facts([{ type: 'urgent_care' }, { type: 'injection', region: 'neck' }]))).toEqual({ months: 0, basis: 'visits_only', ongoing: false })
  })

  it('gives imaging, surgery and recommendations no duration', () => {
    expect(treatmentDuration(facts([
      { type: 'mri' }, { type: 'surgery' }, { type: 'surgery_status', status: 'completed' }, { type: 'future_treatment', recommendation: 'pt' },
    ]))).toEqual({ months: 0, basis: 'none', ongoing: false })
  })

  it('scores unknown duration at the lowest band only', () => {
    expect(scoringMonths({ months: null, basis: 'unknown', ongoing: true })).toBe(1)
    expect(scoringMonths({ months: 0, basis: 'visits_only', ongoing: false })).toBe(0)
    expect(scoringMonths({ months: 9, basis: 'dated', ongoing: true })).toBe(9)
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

describe('in underwriting', () => {
  const run = (f: Record<string, any>) =>
    underwriteCase({ claimType: 'auto', venueState: 'CA', venueCounty: 'Los Angeles', facts: { claimType: 'auto', ...f }, evidenceFiles: [] } as any).treatment

  it('keeps unknown duration distinct from no treatment', () => {
    const unknown = run(facts([{ type: 'pt', region: 'neck' }]))
    const none = run(facts([]))
    expect(unknown.score).toBeGreaterThan(none.score)
    expect(unknown.positives).toContain('Ongoing care reported; duration not recorded')
    expect(none.positives.join(' ')).not.toMatch(/month|ongoing care/i)
  })

  it('keeps the clinical weight of imaging, injections, specialists and surgery without counting them as months', () => {
    const result = run(facts(
      [
        { type: 'mri', region: 'lower_back' },
        { type: 'injection', region: 'lower_back', notes: 'epidural injection' },
        { type: 'specialist', notes: 'orthopedic specialist' },
        { type: 'surgery_status', status: 'completed' },
        { type: 'surgery', region: 'lower_back' },
      ],
      { injuries: [{ surgery: true, surgeryStatus: 'completed' }] },
    ))
    expect(result.positives).toEqual(expect.arrayContaining(['Specialist or pain-management care', 'Objective imaging (MRI or CT)']))
    expect(result.positives.join(' ')).not.toMatch(/month treatment profile/)
  })
})