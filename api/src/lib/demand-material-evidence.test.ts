import { describe, expect, it } from 'vitest'
import { materialCategoriesOf, materialCoverage, scanMaterialEvidence } from './demand-material-evidence'
import { briefOf, disputed, fact, insufficient, page, preexisting, straightforward } from './demand-scenarios.fixture'

const byId = (id: string, brief = straightforward.brief) => brief.facts.find((f) => f.id === id)!

describe('materialCategoriesOf', () => {
  it('sorts the brief into the material evidence categories', () => {
    expect(materialCategoriesOf(byId('F3'))).toContain('defendant_admission')
    expect(materialCategoriesOf(byId('F4'))).toContain('independent_witness')
    expect(materialCategoriesOf(byId('F1'))).toContain('officer_finding')
    expect(materialCategoriesOf(byId('F2'))).toContain('officer_finding')
    expect(materialCategoriesOf(byId('F5'))).toContain('carrier_position')
    expect(materialCategoriesOf(byId('F16'))).toContain('causation_opinion')
    expect(materialCategoriesOf(byId('F8'))).toContain('objective_finding')
    expect(materialCategoriesOf(byId('F17'))).toContain('functional_limitation')
    expect(materialCategoriesOf(byId('F18'))).toContain('financial')
  })

  it('marks evidence that cuts against the claim as adverse', () => {
    expect(materialCategoriesOf(byId('F3', disputed.brief))).toContain('adverse')
    expect(materialCategoriesOf(byId('F4', disputed.brief))).toEqual(expect.arrayContaining(['carrier_position', 'adverse']))
    expect(materialCategoriesOf(byId('F1', preexisting.brief))).toContain('adverse')
  })

  it('reads comparative fault from the statement itself', () => {
    const f = fact('F9', { text: 'The officer found the client 20% at fault for unsafe lane change.', quote: 'Driver 1 contributed to the collision; 20% at fault', favors: 'defendant' })
    expect(materialCategoriesOf(f)).toEqual(expect.arrayContaining(['comparative_fault', 'adverse']))
  })
})

describe('scanMaterialEvidence', () => {
  it('finds the at-fault party\u2019s own statement and the officer\u2019s fault finding', () => {
    const found = scanMaterialEvidence(straightforward.pages)
    expect(found).toContainEqual(expect.objectContaining({ category: 'defendant_admission', quote: expect.stringContaining('never saw the stop sign') }))
    expect(found).toContainEqual(expect.objectContaining({ category: 'officer_finding', quote: expect.stringMatching(/Party at fault: Unit 2/) }))
    expect(found).toContainEqual(expect.objectContaining({ category: 'carrier_position' }))
  })

  it('does not take the client\u2019s own statement for an admission', () => {
    const found = scanMaterialEvidence(straightforward.pages)
    expect(found.filter((c) => c.category === 'defendant_admission').map((c) => c.quote).join(' ')).not.toMatch(/came out of nowhere/)
  })

  it('names no admission when fault is undetermined, and flags the carrier\u2019s refusal', () => {
    const found = scanMaterialEvidence(disputed.pages)
    expect(found.filter((c) => c.category === 'defendant_admission')).toEqual([])
    expect(found).toContainEqual(expect.objectContaining({ category: 'carrier_position', quote: expect.stringMatching(/not in a position to accept liability/) }))
  })

  it('reports a statement a witness heard, for the attorney to confirm who said it', () => {
    const found = scanMaterialEvidence([page('f-w', 'witness_statements', 'I stayed at the scene. Afterwards I heard the van driver tell the other driver, "Sorry, I was texting." I gave my name.')])
    expect(found).toContainEqual(expect.objectContaining({ category: 'defendant_admission', quote: expect.stringContaining('Sorry, I was texting'), confirmSpeaker: true }))
  })

  it('finds objective measures and adverse findings in the medical records', () => {
    const found = scanMaterialEvidence([...straightforward.pages, ...preexisting.pages])
    expect(found).toContainEqual(expect.objectContaining({ category: 'objective_finding', quote: expect.stringMatching(/Oswestry Disability Index 42%/) }))
    expect(found).toContainEqual(expect.objectContaining({ category: 'adverse', quote: expect.stringMatching(/degenerative/) }))
  })

  it('finds nothing material in a page that has none', () => {
    expect(scanMaterialEvidence([page('f-x', 'medical_records', 'Patient seen. Follow up as needed.')])).toEqual([])
  })
})

describe('materialCoverage', () => {
  const letterWith = (...parts: string[]) => parts.join('\n')

  it('flags a verified admission the letter leaves out', () => {
    const letter = letterWith('The officer cited Unit 2 (Ex. 1, p. 1).', 'Pat Onlooker stated that Unit 2 did not appear to slow down (Ex. 1, p. 1).')
    const { omitted } = materialCoverage({ brief: straightforward.brief, letter, pages: straightforward.pages })
    expect(omitted).toContainEqual(expect.objectContaining({ category: 'defendant_admission', factId: 'F3', status: 'omitted_from_letter', priority: 'critical' }))
  })

  it('counts evidence the letter states and cites as covered', () => {
    const letter = letterWith('Unit 2 told the officer, \u201CI never saw the stop sign, the tree was in the way\u201D (Ex. 1, p. 1).')
    const { items } = materialCoverage({ brief: straightforward.brief, letter, pages: straightforward.pages })
    expect(items.find((i) => i.factId === 'F3')?.status).toBe('covered')
  })

  it('flags material evidence on the page that the brief never extracted', () => {
    const brief = briefOf(straightforward.brief.facts.filter((f) => f.id !== 'F3'))
    const { omitted } = materialCoverage({ brief, letter: 'Nothing.', pages: straightforward.pages })
    expect(omitted).toContainEqual(expect.objectContaining({ category: 'defendant_admission', factId: null, status: 'not_extracted' }))
  })

  it('does not report an unrelated finding as missing from the letter', () => {
    const { omitted } = materialCoverage({ brief: preexisting.brief, letter: 'The orthopedist opined that the collision aggravated the condition (Ex. 2, p. 1).', pages: [] })
    expect(omitted.map((o) => o.factId)).not.toContain('F2')
    // The degenerative finding is adverse: the attorney must see it, but it is reported as adverse, not as a gap to argue.
    expect(omitted.find((o) => o.factId === 'F1')).toMatchObject({ category: 'adverse', priority: 'critical' })
  })

  it('raises nothing when the file has nothing material to cover', () => {
    const { omitted } = materialCoverage({ brief: insufficient.brief, letter: 'Urgent care diagnosed a neck strain (Ex. 1, p. 1).', pages: insufficient.pages })
    expect(omitted).toEqual([])
  })
})
