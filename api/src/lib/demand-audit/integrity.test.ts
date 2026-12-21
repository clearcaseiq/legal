import { describe, expect, it } from 'vitest'
import { runDeterministicRules } from './deterministic'
import { CLEAN_LETTER, baseContext, baseFiles, baseInput } from './fixtures'
import { resolutionRefusal, severityOf } from './rules'
import { normalizeStyleConfig } from '../demand-style'
import { EMPTY_BRIEF, type BriefFact } from '../demand-evidence-brief'

const findings = (input = baseInput()) => runDeterministicRules(input)
const only = (ruleId: string, input = baseInput()) => findings(input).filter((f) => f.ruleId === ruleId)
const withBody = (sentence: string) => CLEAN_LETTER.replace('See Exhibit 1.', `${sentence} See Exhibit 1.`)

describe('integrity audit: clean letter', () => {
  it('raises none of the integrity rules on the clean regression letter', () => {
    const ids = findings().map((f) => f.ruleId)
    for (const id of ['DQA-110', 'DQA-409', 'DQA-410', 'DQA-411', 'DQA-412', 'DQA-413', 'DQA-414', 'DQA-415']) expect(ids).not.toContain(id)
  })
})

describe('integrity audit: unsupported speed (DQA-110)', () => {
  it('flags a speed no case document records, as unsupported', () => {
    const [hit] = only('DQA-110', baseInput({ content: withBody('The other driver was traveling at 45 mph.') }))
    expect(hit).toMatchObject({ support: 'unsupported', title: 'The letter states a speed of 45 mph that no record supports' })
    expect(severityOf('DQA-110')).toBe('critical')
  })

  it('reads the police report itself, and calls a speed it left undetermined contradicted', () => {
    const files = baseFiles().map((f) => (f.id === 'f-police' ? { ...f, ocrText: `${f.ocrText} Speed of Party 2: Not determined.` } : f))
    const [hit] = only('DQA-110', baseInput({ files, content: withBody('The other driver was speeding.') }))
    expect(hit.support).toBe('contradicted')
    expect(hit.evidence?.[0]).toMatchObject({ role: 'conflict', fileId: 'f-police', exhibit: 1 })
    expect(hit.evidence?.[0].quote).toContain('Not determined')
  })

  it('accepts a speed a document states, and ignores a speed inside a quotation', () => {
    const files = baseFiles().map((f) => (f.id === 'f-police' ? { ...f, ocrText: `${f.ocrText} Party 2 estimated speed 45 mph.` } : f))
    expect(only('DQA-110', baseInput({ files, content: withBody('The other driver was traveling at 45 mph.') }))).toEqual([])
    expect(only('DQA-110', baseInput({ content: withBody('Our client wrote, "it felt like 60 mph."') }))).toEqual([])
  })
})

describe('integrity audit: illustration presented as a photograph (DQA-409)', () => {
  const photoInput = (label: string, sentence = '') => {
    const ctx = baseContext()
    ctx.caseRecord.exhibits = [...(ctx.caseRecord.exhibits ?? []), { number: 4, section: 'photos', label, fileId: 'f-img' }]
    const files = [
      ...baseFiles(),
      { id: 'f-img', originalName: 'scene.png', category: 'photos', identityCheck: null, contentHash: 'h', createdAt: new Date(), ocrText: 'ILLUSTRATION - SYNTHETIC TEST IMAGE' },
    ]
    return baseInput({ ctx, files, content: sentence ? withBody(sentence) : CLEAN_LETTER })
  }

  it('flags an illustration labelled or described as a photograph', () => {
    expect(only('DQA-409', photoInput('Photograph (scene.png)'))[0]).toMatchObject({ support: 'contradicted', title: 'Exhibit 4 is an illustration, not a photograph' })
    expect(only('DQA-409', photoInput('Scene (scene.png)', 'Photographs of the damage are enclosed as Exhibit 4.'))).toHaveLength(1)
    expect(resolutionRefusal('DQA-409', 'attorney_judgment', 'It looks like a photo to me, really.', { isAttorney: true })).toMatch(/cannot be dismissed/)
  })

  it('accepts an illustration described as one', () => {
    expect(only('DQA-409', photoInput('Illustration, not a photograph (scene.png)'))).toEqual([])
  })
})

describe('integrity audit: voice, statutory language, admissibility and approval claims', () => {
  it('flags the client first-person account, but not the attorney speaking for the firm', () => {
    expect(only('DQA-410', baseInput({ content: withBody('I was stopped at the light when my car was hit.') }))).toHaveLength(1)
    expect(only('DQA-410', baseInput({ content: withBody('Please contact me with any questions.') }))).toEqual([])
    expect(only('DQA-410', baseInput({ content: withBody('Our client wrote, "my neck hurt for weeks."') }))).toEqual([])
  })

  it('flags time-limited demand language unless an approved template covers the venue', () => {
    const content = withBody('This is a time-limited demand under Code Civ. Proc. \u00a7 999 and the offer will expire in 30 days.')
    expect(only('DQA-411', baseInput({ content }))).toHaveLength(1)
    const approved = baseContext()
    approved.style = {
      id: 's1',
      name: 'CA 999',
      letterhead: null,
      config: normalizeStyleConfig({ statutoryDemand: { jurisdiction: 'CA', statute: 'Cal. Code Civ. Proc. \u00a7 999', approvedByName: 'A. Partner', approvedAt: '2026-12-01' } }),
    }
    expect(only('DQA-411', baseInput({ content, ctx: approved }))).toEqual([])
    expect(only('DQA-411', baseInput({ content, ctx: approved, venueState: 'Nevada' }))).toHaveLength(1)
  })

  it('flags a blanket inadmissibility statement and a claim of attorney approval', () => {
    expect(only('DQA-412', baseInput({ content: withBody('This letter is not admissible for any purpose.') }))).toHaveLength(1)
    expect(only('DQA-413', baseInput({ content: `Attorney-Reviewed Settlement Demand Package\n\n${CLEAN_LETTER}` }))).toHaveLength(1)
    expect(severityOf('DQA-413')).toBe('critical')
  })
})

describe('integrity audit: facts from the evidence brief (DQA-414, DQA-415)', () => {
  const fact = (id: string, over: Partial<BriefFact> = {}): BriefFact => ({
    id,
    kind: 'diagnosis',
    assertionType: 'professional_opinion',
    standing: 'treating_provider',
    attribution: 'Bay Area Urgent Care',
    date: '2026-10-13',
    text: 'Cervical strain was diagnosed.',
    quote: 'Assessment: cervical strain.',
    fileId: 'f-med',
    fileName: '02_Medical_Records_Stephen_Hawking.pdf',
    category: 'medical_records',
    page: 1,
    exhibit: 2,
    verification: { quoteOnPage: true, numbersConsistent: true, polarityConsistent: true, semantic: 'supported' },
    status: 'verified',
    review: 'not_attorney_reviewed',
    conflicts: [],
    ...over,
  })

  it('lists cited facts no attorney has reviewed, and none once the record agrees', () => {
    const ctx = baseContext()
    ctx.brief = { ...EMPTY_BRIEF, semanticCheck: 'ok', facts: [fact('F1'), fact('F2', { page: 2, quote: 'Assessment: thoracic strain.' }), fact('F3', { page: 5 })] }
    const [hit] = only('DQA-414', baseInput({ ctx }))
    expect(hit.title).toBe('2 cited facts read from the documents by AI, not reviewed by an attorney')
    expect(hit.evidence?.map((e) => e.page)).toEqual([1, 2])
    expect(resolutionRefusal('DQA-414', 'acknowledged', '', { isAttorney: false })).toMatch(/attorney/)
    ctx.brief = { ...ctx.brief, facts: ctx.brief.facts.map((f) => ({ ...f, review: 'consistent_with_attorney_record' as const })) }
    expect(only('DQA-414', baseInput({ ctx }))).toEqual([])
  })

  it('surfaces records that disagree, with both sides', () => {
    const ctx = baseContext()
    ctx.brief = {
      ...EMPTY_BRIEF,
      semanticCheck: 'ok',
      facts: [fact('F1'), fact('F2', { fileId: 'f-police', exhibit: 1 })],
      conflicts: [{ id: 'C1', description: 'The report and the chart disagree on the date.', factIds: ['F1', 'F2'], source: 'documents' }],
    }
    const [hit] = only('DQA-415', baseInput({ ctx }))
    expect(hit).toMatchObject({ support: 'contradicted', detail: 'The report and the chart disagree on the date.' })
    expect(hit.evidence?.map((e) => e.fileId)).toEqual(['f-med', 'f-police'])
  })
})
