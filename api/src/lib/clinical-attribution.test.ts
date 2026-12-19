import { describe, expect, it } from 'vitest'
import {
  excludedConditions,
  mentionsCondition,
  readClinicalStatements,
  withoutExcludedConditions,
} from './clinical-attribution'

const PCP_DISCHARGE = `11/20/2026 - Follow-up and discharge (CPT 99213)
MRI reviewed: mild C5-C6 disc bulge without cord or nerve root compression. Tingling resolved by
11/10/2026. Pain 1-2/10, intermittent stiffness after prolonged driving or computer work. Full cervical range
of motion. Discharged from care with home exercise program; no further treatment anticipated.
Causation: Within reasonable medical probability, the cervical and thoracic strains were caused by the
09/14/2026 motor vehicle collision. The C5-C6 disc bulge is age-indeterminate; I do not attribute it to the
collision.

-- 1 of 2 --
`

const IMAGING = `Impression
1. No acute osseous abnormality. 2. Mild C5-C6 disc bulge without cord or nerve root compression; age-
indeterminate.

-- 1 of 1 --
`

describe('readClinicalStatements', () => {
  it('reads both a related and an unrelated causation opinion from one record, with the page', () => {
    const s = readClinicalStatements(PCP_DISCHARGE)
    expect(s.causation.map((c) => [c.stance, c.condition, c.page])).toEqual([
      ['related', 'cervical and thoracic strains', 1],
      ['unrelated', 'C5-C6 disc bulge', 1],
    ])
    expect(s.causation[1].quote).toBe('The C5-C6 disc bulge is age-indeterminate; I do not attribute it to the collision.')
  })

  it('reads a documented discharge and does not mistake "no further treatment" for future care', () => {
    const s = readClinicalStatements(PCP_DISCHARGE)
    expect(s.discharge).toHaveLength(1)
    expect(s.discharge[0].quote).toMatch(/^Discharged from care with home exercise program/)
    expect(s.futureCare).toEqual([])
  })

  it('reads recommended future care', () => {
    const s = readClinicalStatements('Assessment: L4-L5 herniation. Recommend lumbar epidural steroid injection; surgical consult if no relief.')
    expect(s.futureCare).toHaveLength(1)
  })

  it('notes an age-indeterminate finding wrapped across lines without calling it unrelated', () => {
    const s = readClinicalStatements(IMAGING)
    expect(s.conditions).toEqual([
      expect.objectContaining({ condition: 'C5-C6 disc bulge', nature: 'age_indeterminate', page: 1 }),
    ])
    expect(s.causation).toEqual([])
    expect(excludedConditions(s)).toEqual([])
  })

  it('reads a disputed causation opinion', () => {
    const s = readClinicalStatements('I cannot determine whether the shoulder tear resulted from the accident.')
    expect(s.causation).toEqual([expect.objectContaining({ stance: 'disputed', condition: 'shoulder tear' })])
  })

  it('does not treat a negated history as a pre-existing condition', () => {
    const s = readClinicalStatements('No history of neck injury or neck pain before the collision.')
    expect(s.conditions).toEqual([])
  })

  it('does not read "not caused by" as a related opinion', () => {
    const s = readClinicalStatements('The rotator cuff tear was not caused by the accident.')
    expect(s.causation.map((c) => c.stance)).toEqual(['unrelated'])
  })
})

describe('excludedConditions', () => {
  it('excludes what the physician does not attribute and keeps what the physician relates', () => {
    const ex = excludedConditions(readClinicalStatements(PCP_DISCHARGE))
    expect(ex).toEqual([expect.objectContaining({ condition: 'C5-C6 disc bulge', reason: 'physician_unrelated', page: 1 })])
  })

  it('excludes a pre-existing condition no record relates to the accident', () => {
    const ex = excludedConditions(readClinicalStatements('Pre-existing lumbar degenerative disc disease M51.36 noted on prior films.'))
    expect(ex.map((e) => e.reason)).toEqual(['pre_existing'])
  })

  it('does not exclude a pre-existing condition a physician says the accident aggravated', () => {
    const ex = excludedConditions(
      readClinicalStatements('Pre-existing lumbar disc disease. The lumbar disc disease was aggravated and is related to the collision.'),
    )
    expect(ex).toEqual([])
  })
})

describe('diagnosis lines', () => {
  const excluded = [{ condition: 'C5-C6 disc bulge' }]
  it('matches a diagnosis line that names the excluded condition', () => {
    expect(mentionsCondition('mild C5-C6 disc bulge without cord compression', 'C5-C6 disc bulge')).toBe(true)
    expect(mentionsCondition('Cervical strain, S13.4XXA', 'C5-C6 disc bulge')).toBe(false)
  })
  it('keeps the related parts of a mixed line and drops the excluded part', () => {
    expect(
      withoutExcludedConditions('MRI cervical spine without contrast: no acute osseous abnormality; mild C5-C6 disc bulge without cord or nerve root compression, age-indeterminate.', excluded),
    ).toBe('MRI cervical spine without contrast: no acute osseous abnormality')
    expect(withoutExcludedConditions('C5-C6 disc bulge', excluded)).toBeNull()
    expect(withoutExcludedConditions('Cervical strain', excluded)).toBe('Cervical strain')
  })
})
