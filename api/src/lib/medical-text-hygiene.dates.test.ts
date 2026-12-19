import { describe, expect, it } from 'vitest'
import { careDates, classifyDates, serviceDateFor } from './medical-text-hygiene'

// Text as the PDF reader returns it, page markers included.
const ED_RECORD = `Emergency Department Record
Facility: Westside Community Hospital Emergency Department
Patient: Avery Example, DOB 03/02/1990
Arrival: 09/14/2026 8:05 PM, private vehicle
Chief complaint: Neck and upper back pain after rear-end motor vehicle collision at about 6:40 PM today.
Diagnoses
S13.4XXA Sprain of ligaments of cervical spine (cervical strain), initial encounter.
Disposition
Discharged 10:20 PM. Follow up with primary care within one week. Work note: off work through 09/18/2026 pending primary
care follow-up.

-- 1 of 1 --
`

const PCP_RECORD = `Primary Care Records
Practice: Harbor Family Medicine
Patient: Avery Example, DOB 03/02/1990
09/18/2026 - New patient visit (CPT 99203)
Seen 4 days after a rear-end collision on 09/14/2026; ED records reviewed. Assessment: cervical strain S13.4XXD.
Plan: physical therapy; off work through 09/25/2026, return 09/28/2026 with PT appointments as needed.

-- 1 of 2 --

10/23/2026 - Follow-up (CPT 99213)
New intermittent tingling in the right forearm. Assessment: paresthesia R20.2. Plan: MRI cervical spine.
11/20/2026 - Follow-up and discharge (CPT 99213)
Tingling resolved by 11/10/2026. Discharged from care; no further treatment anticipated.
Causation: the cervical strain was caused by the 09/14/2026 motor vehicle collision.
Electronically signed by Riley Example, MD on 11/21/2026

-- 2 of 2 --
`

const IMAGING_REPORT = `Diagnostic Imaging Report
Facility: Pacific Imaging Center
Patient: Avery Example, DOB 03/02/1990
Exam: MRI cervical spine without contrast (CPT 72141)
Date: 10/28/2026
Indication: Neck pain after motor vehicle collision 09/14/2026
Impression: mild C5-C6 disc bulge; age-indeterminate.
Report date: 10/29/2026

-- 1 of 1 --
`

const PT_RECORD = `Physical Therapy Records
Patient: Avery Example, DOB 03/02/1990
Referral: Riley Example, MD, 09/18/2026: cervical and thoracic strain after MVC 09/14/2026
Initial evaluation 09/22/2026
Visit log
09/22/2026 Visit 1 of 3: pain 7/10. Evaluation; therapeutic exercise.
09/24/2026 Visit 2 of 3: pain 7/10. Manual therapy.
09/29/2026 Visit 3 of 3: pain 6/10. Manual therapy.
Discharge summary 09/29/2026
Follow-up scheduled for 12/05/2026.
`

describe('classifyDates', () => {
  it('labels each date in an ED record and does not mistake the date of birth for care', () => {
    const kinds = classifyDates(ED_RECORD).map((d) => [d.iso, d.kind])
    expect(kinds).toEqual([
      ['1990-03-02', 'birth'],
      ['2026-09-14', 'admission'],
      ['2026-09-18', 'work_status'],
    ])
  })

  it('reads a multi-visit record entry by entry, with pages and the entry text as the quote', () => {
    const dates = classifyDates(PCP_RECORD)
    const byIso = (iso: string) => dates.filter((d) => d.iso === iso).map((d) => d.kind)
    expect(byIso('1990-03-02')).toEqual(['birth'])
    expect(byIso('2026-09-14')).toEqual(['injury', 'injury'])
    expect(byIso('2026-09-25')).toEqual(['work_status'])
    expect(byIso('2026-09-28')).toEqual(['work_status'])
    expect(byIso('2026-11-10')).toEqual(['unlabeled'])
    expect(byIso('2026-11-21')).toEqual(['signature'])
    const visits = dates.filter((d) => d.kind === 'service')
    expect(visits.map((d) => [d.iso, d.page])).toEqual([
      ['2026-09-18', 1],
      ['2026-10-23', 2],
      ['2026-11-20', 2],
    ])
    expect(visits[0].quote).toMatch(/^09\/18\/2026 - New patient visit .*Assessment: cervical strain S13\.4XXD/)
    expect(visits[0].quote).not.toMatch(/10\/23\/2026/)
  })

  it('keeps a label the reader wrapped onto the line before the date', () => {
    const wrapped = 'Plan: continue ibuprofen; off work through\n09/25/2026, return 09/28/2026 with PT as needed.\n10/23/2026 - Follow-up (CPT 99213)'
    expect(classifyDates(wrapped).map((d) => `${d.iso}:${d.kind}`)).toEqual([
      '2026-09-25:work_status',
      '2026-09-28:work_status',
      '2026-10-23:service',
    ])
  })

  it('takes a bare "Date:" on an imaging report as the imaging date, not the report date', () => {
    const kinds = Object.fromEntries(classifyDates(IMAGING_REPORT).map((d) => [d.iso, d.kind]))
    expect(kinds).toEqual({
      '1990-03-02': 'birth',
      '2026-10-28': 'imaging',
      '2026-09-14': 'injury',
      '2026-10-29': 'report',
    })
  })

  it('tells a referral, evaluation, visits, discharge and a future appointment apart', () => {
    const kinds = classifyDates(PT_RECORD).map((d) => `${d.iso}:${d.kind}`)
    expect(kinds).toEqual([
      '1990-03-02:birth',
      '2026-09-18:report',
      '2026-09-14:injury',
      '2026-09-22:examination',
      '2026-09-22:service',
      '2026-09-24:service',
      '2026-09-29:service',
      '2026-09-29:discharge',
      '2026-12-05:future',
    ])
  })
})

describe('serviceDateFor', () => {
  it('returns the arrival date when the date of birth is printed first', () => {
    const d = serviceDateFor(ED_RECORD)
    expect(d).toMatchObject({ iso: '2026-09-14', kind: 'admission', page: 1, needsReview: false })
    expect(d.quote).toContain('Arrival: 09/14/2026')
  })

  it('returns the first visit of a multi-visit record and lists every visit', () => {
    const d = serviceDateFor(PCP_RECORD)
    expect(d).toMatchObject({ iso: '2026-09-18', kind: 'service', page: 1, needsReview: false })
    expect(d.visitDates).toEqual(['2026-09-18', '2026-10-23', '2026-11-20'])
  })

  it('returns the imaging date of an imaging report', () => {
    expect(serviceDateFor(IMAGING_REPORT)).toMatchObject({ iso: '2026-10-28', kind: 'imaging', needsReview: false })
  })

  it('flags a record with only a date of birth and an injury date instead of guessing', () => {
    const d = serviceDateFor('Patient: A. Example, DOB 03/02/1990\nInjured in a collision on 09/14/2026. Neck pain.')
    expect(d).toMatchObject({ iso: null, needsReview: true })
    expect(d.candidates.map((c) => c.kind)).toEqual(['birth', 'injury'])
  })

  it('flags unlabelled dates for review rather than picking one', () => {
    const d = serviceDateFor('Chiropractic note 04/02/2026. Prior note 03/15/2026. Neck adjustment.')
    expect(d).toMatchObject({ iso: null, needsReview: true })
    expect(d.reason).toMatch(/2 unlabelled dates need review/)
  })

  it('handles single-line scanned text where the date of birth comes first', () => {
    const d = serviceDateFor('Westside Urgent Care Patient Jane Roe DOB 01/05/1985 Date of service 07/09/2026 Dx S13.4XXA')
    expect(d).toMatchObject({ iso: '2026-07-09', kind: 'service', page: null, needsReview: false })
  })
})

describe('careDates on records with several kinds of date', () => {
  it('keeps only the visits of a multi-visit record', () => {
    expect(careDates(PCP_RECORD)).toEqual(['2026-09-18', '2026-10-23', '2026-11-20'])
  })
  it('keeps the arrival but not the birth or work-note dates of an ED record', () => {
    expect(careDates(ED_RECORD)).toEqual(['2026-09-14'])
  })
  it('leaves a future appointment off the dates of care', () => {
    expect(careDates(PT_RECORD)).not.toContain('2026-12-05')
    expect(careDates(PT_RECORD)).toEqual(['2026-09-22', '2026-09-24', '2026-09-29'])
  })
})
