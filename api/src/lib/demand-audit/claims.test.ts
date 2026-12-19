import { describe, expect, it } from 'vitest'
import { checkContradiction, findingsForClaims, quoteOnPage, restatesClaim, retrievePages, settleStatus, verifyDemandClaims, type Complete, type SourcePage } from './claims'
import { CLEAN_LETTER } from './fixtures'

const PAGES: SourcePage[] = [
  {
    fileId: 'f-police',
    fileName: '01_Police_Report.pdf',
    exhibit: 1,
    page: 1,
    text: 'Traffic Collision Report. Party 2 rear-ended Party 1 at low speed. Citations: None. No witnesses were identified.',
  },
  { fileId: 'f-med', fileName: '02_Medical_Records.pdf', exhibit: 2, page: 1, text: 'Bay Area Urgent Care. Assessment: cervical strain. X-ray of the cervical spine: normal.' },
  { fileId: 'f-med', fileName: '02_Medical_Records.pdf', exhibit: 2, page: 2, text: 'Pacific Physical Therapy. Assessment: thoracic strain.' },
  { fileId: 'f-photo', fileName: 'Hinton.jpg', exhibit: 4, page: 1, text: 'HINTON LAW GROUP - Injured? Call 1-800-555-0100 - No fee unless we win' },
]

/** A model that answers each prompt from a script, by what the prompt asks. */
function scripted(answers: { decompose: unknown; verify?: (prompt: string) => unknown; relevance?: unknown }): Complete {
  return async (_system, user) => {
    if (user.includes('Split the demand letter')) return JSON.stringify(answers.decompose)
    if (user.includes('Check each claim')) return JSON.stringify(answers.verify?.(user) ?? { results: [] })
    if (user.includes('exhibits enclosed')) return JSON.stringify(answers.relevance ?? { irrelevant: [] })
    return null
  }
}

const citeSentence =
  'The other driver was cited for following too closely, and a witness confirmed the account.'
const dxSentence = 'Stephen Hawking was seen at Bay Area Urgent Care on October 13, 2026 and diagnosed with a cervical strain (Ex. 2, p. 1).'

describe('claim verification', () => {
  it('accepts a quote only when it is printed on the page', () => {
    expect(quoteOnPage('Assessment: cervical strain', PAGES[1])).toBe('Assessment: cervical strain')
    expect(quoteOnPage('Assessment: herniated disc', PAGES[1])).toBeNull()
    expect(quoteOnPage('strain', PAGES[1])).toBeNull()
  })

  it('AT-020: a verdict without a validated passage is unverifiable, never supported', () => {
    expect(settleStatus('supported', [])).toBe('unverifiable')
    expect(settleStatus('contradicted', [])).toBe('unverifiable')
    expect(settleStatus('garbage', [])).toBe('unverifiable')
    expect(settleStatus('unsupported', [])).toBe('unsupported')
  })

  it('retrieves the page a claim cites and the pages that share its terms', () => {
    const idx = retrievePages(
      { id: 'C1', sentence: dxSentence, claim: 'Diagnosed with cervical strain', type: 'diagnosis', material: true, cites: [{ exhibit: 2, page: 2 }] },
      PAGES,
    )
    expect(idx[0]).toBe(2)
    expect(idx).toContain(1)
  })

  it('AT-003/AT-004: contradicted citation and witness claims in one sentence become one critical finding with both conflicting passages', async () => {
    const run = await verifyDemandClaims({
      letter: CLEAN_LETTER,
      pages: PAGES,
      exhibits: [],
      today: '2026-10-20',
      budgetMs: 5000,
      complete: scripted({
        decompose: {
          claims: [
            { sentence: citeSentence, claim: 'The other driver was cited', type: 'police_citation', material: true, cites: [{ exhibit: 1, page: null }] },
            { sentence: citeSentence, claim: 'A witness confirmed the account', type: 'witness', material: true, cites: [] },
          ],
        },
        verify: (prompt) => {
          const s = /\[(S\d+)\] 01_Police_Report\.pdf/.exec(prompt)?.[1]
          return {
            results: [
              { id: 'C1', status: 'contradicted', conflict: [{ source: s, quote: 'Citations: None.' }], explanation: 'The report records no citation.' },
              { id: 'C2', status: 'contradicted', conflict: [{ source: s, quote: 'No witnesses were identified.' }] },
            ],
          }
        },
      }),
    })
    expect(run.status).toBe('ok')
    expect(run.findings.map((f) => f.ruleId)).toEqual(['DQA-101'])
    const [finding] = run.findings
    expect(finding.evidence?.[0]).toMatchObject({ role: 'conflict', exhibit: 1, page: 1, quote: 'Citations: None.' })
    expect(finding.evidence?.map((e) => e.quote)).toContain('No witnesses were identified.')
    expect(finding.detail).toContain('A witness confirmed the account')
  })

  it('keeps one finding per sentence whichever rule the model files it under', () => {
    const base = { sentence: 'Mr. Doe was cited and two witnesses saw it.', material: true, cites: [], id: 'C1', evidence: [], explanation: '', correction: null }
    const asWitness = findingsForClaims([{ ...base, claim: 'Two witnesses saw it', type: 'witness', status: 'unsupported' } as any])
    const asCitation = findingsForClaims([{ ...base, claim: 'Mr. Doe was cited', type: 'police_citation', status: 'unsupported' } as any])
    expect(asWitness[0].key).toBe(asCitation[0].key)
  })

  it('raises no untraceable-amount finding on a damages line that states no figure', () => {
    const base = { material: true, cites: [], id: 'C1', evidence: [], explanation: '', correction: null, type: 'damages_amount', status: 'unsupported' }
    const general = 'Non-economic damages (pain, suffering and loss of enjoyment of life): as described above; not separately itemized.'
    expect(findingsForClaims([{ ...base, sentence: general, claim: 'The claimant seeks non-economic damages' } as any])).toEqual([])
    const billed = 'Harbor Chiropractic (12 visits): $2,160'
    expect(findingsForClaims([{ ...base, sentence: billed, claim: 'Chiropractic charges were $2,160' } as any])[0].ruleId).toBe('DQA-309')
  })

  it('drops an invented quote and a sentence the letter does not contain', async () => {
    const run = await verifyDemandClaims({
      letter: CLEAN_LETTER,
      pages: PAGES,
      exhibits: [],
      today: '2026-10-20',
      budgetMs: 5000,
      complete: scripted({
        decompose: {
          claims: [
            { sentence: dxSentence, claim: 'MRI showed a herniated disc', type: 'imaging', material: true, cites: [] },
            { sentence: 'The client will never walk again.', claim: 'Permanent paralysis', type: 'permanence_future_care', material: true, cites: [] },
          ],
        },
        verify: (prompt) => {
          const s = /\[(S\d+)\] 02_Medical_Records\.pdf/.exec(prompt)?.[1]
          return { results: [{ id: 'C1', status: 'supported', support: [{ source: s, quote: 'MRI: herniated disc at C5-6' }] }] }
        },
      }),
    })
    expect(run.claims).toHaveLength(1)
    expect(run.claims[0].status).toBe('unverifiable')
    expect(run.findings.map((f) => f.ruleId)).toEqual(['DQA-204'])
  })

  it('credits a verbatim quote to the page it is printed on when the model names the wrong source', async () => {
    const run = await verifyDemandClaims({
      letter: CLEAN_LETTER,
      pages: PAGES,
      exhibits: [],
      today: '2026-10-20',
      budgetMs: 5000,
      complete: scripted({
        decompose: { claims: [{ sentence: dxSentence, claim: 'Diagnosed with a cervical strain', type: 'diagnosis', material: true, cites: [] }] },
        verify: (prompt) => {
          const p2 = /\[(S\d+)\] 02_Medical_Records\.pdf \(Exhibit 2\), page 2/.exec(prompt)?.[1]
          return { results: [{ id: 'C1', status: 'supported', support: [{ source: p2, quote: 'Assessment: cervical strain.' }] }] }
        },
      }),
    })
    expect(run.claims[0].status).toBe('supported')
    expect(run.claims[0].evidence[0]).toMatchObject({ exhibit: 2, page: 1 })
  })

  it('asks once more when a verdict quotes words not on the page, and keeps the stricter verdict if it still does', async () => {
    const prompts: string[] = []
    const run = await verifyDemandClaims({
      letter: CLEAN_LETTER,
      pages: PAGES,
      exhibits: [],
      today: '2026-10-20',
      budgetMs: 5000,
      complete: scripted({
        decompose: {
          claims: [
            { sentence: dxSentence, claim: 'Diagnosed with a cervical strain', type: 'diagnosis', material: true, cites: [] },
            { sentence: dxSentence, claim: 'Seen at Bay Area Urgent Care', type: 'provider', material: true, cites: [] },
          ],
        },
        verify: (prompt) => {
          prompts.push(prompt)
          const s = /\[(S\d+)\] 02_Medical_Records\.pdf \(Exhibit 2\), page 1/.exec(prompt)?.[1]
          const retry = prompt.includes('Answer again')
          return {
            results: [
              { id: 'C1', status: 'supported', support: [{ source: s, quote: retry ? 'Assessment: cervical strain.' : dxSentence }] },
              { id: 'C2', status: 'supported', support: [{ source: s, quote: 'Seen at Bay Area Urgent Care on October 13' }] },
            ],
          }
        },
      }),
    })
    expect(prompts).toHaveLength(2)
    expect(run.claims.map((c) => c.status)).toEqual(['supported', 'unverifiable'])
  })

  it('AT-019: conflicting diagnoses keep both passages until a reviewer decides', async () => {
    const run = await verifyDemandClaims({
      letter: CLEAN_LETTER,
      pages: PAGES,
      exhibits: [],
      today: '2026-10-20',
      budgetMs: 5000,
      complete: scripted({
        decompose: { claims: [{ sentence: dxSentence, claim: 'Diagnosed with a cervical strain', type: 'diagnosis', material: true, cites: [] }] },
        verify: (prompt) => {
          const p1 = /\[(S\d+)\] 02_Medical_Records\.pdf \(Exhibit 2\), page 1/.exec(prompt)?.[1]
          const p2 = /\[(S\d+)\] 02_Medical_Records\.pdf \(Exhibit 2\), page 2/.exec(prompt)?.[1]
          return {
            results: [
              {
                id: 'C1',
                status: 'contradicted',
                support: [{ source: p1, quote: 'Assessment: cervical strain.' }],
                conflict: [{ source: p2, quote: 'Assessment: thoracic strain.' }],
              },
            ],
          }
        },
      }),
    })
    const f = run.findings[0]
    expect(f.ruleId).toBe('DQA-201')
    expect(f.evidence?.map((e) => e.role).sort()).toEqual(['conflict', 'support'])
  })

  it('AT-011: a promotional photo enclosed as an exhibit is DQA-401', async () => {
    const run = await verifyDemandClaims({
      letter: CLEAN_LETTER,
      pages: PAGES,
      exhibits: [
        { number: 1, label: 'Police report', category: 'police_report', text: PAGES[0].text },
        { number: 4, label: 'Accident photo (Hinton.jpg)', category: 'photos', text: PAGES[3].text },
      ],
      today: '2026-10-20',
      budgetMs: 5000,
      complete: scripted({
        decompose: { claims: [] },
        relevance: { irrelevant: [{ exhibit: 4, reason: 'A law-firm advertisement, not a photo of the accident.' }, { exhibit: 9, reason: 'not enclosed' }] },
      }),
    })
    expect(run.findings).toHaveLength(1)
    expect(run.findings[0]).toMatchObject({ ruleId: 'DQA-401', title: 'Exhibit 4 does not belong in the demand' })
  })

  it('tells the relevance check what the case is, so a photo from another matter stands out', async () => {
    let asked = ''
    const run = await verifyDemandClaims({
      letter: CLEAN_LETTER,
      pages: PAGES,
      exhibits: [{ number: 1, label: 'Photograph (dog_bite-photo-1.jpg)', category: 'photos', text: 'Puncture wounds to forearm documented for Barbara Moore.' }],
      today: '2026-10-20',
      budgetMs: 5000,
      matter: 'auto claim; incident on 2026-03-02; at Telegraph Ave at 40th St, Oakland, CA; client Barbara Moore',
      complete: async (_system, user) => {
        if (user.includes('Split the demand letter')) return JSON.stringify({ claims: [] })
        asked = user
        return JSON.stringify({ irrelevant: [{ exhibit: 1, reason: 'A dog-bite injury photo in a car-collision demand.' }] })
      },
    })
    expect(asked).toContain('The demand concerns: auto claim; incident on 2026-03-02')
    expect(run.findings[0]).toMatchObject({ ruleId: 'DQA-401', title: 'Exhibit 1 does not belong in the demand' })
  })

  it('AT-024: a model that does not answer in time fails closed', async () => {
    const run = await verifyDemandClaims({
      letter: CLEAN_LETTER,
      pages: PAGES,
      exhibits: [],
      today: '2026-10-20',
      budgetMs: 30,
      complete: () => new Promise(() => undefined),
    })
    expect(run.status).toBe('timeout')
    expect(run.findings).toEqual([])
  })
})

describe('contradiction guards', () => {
  const TODAY = '2026-12-18'
  const doc = (quote: string, role: 'support' | 'conflict' = 'conflict') => ({ role, fileId: 'f', fileName: 'records.pdf', exhibit: 2, page: 1, quote })
  const c = (text: string) => ({ claim: text, sentence: text })

  it('sets aside a "future date" objection when every date involved is on or before today', () => {
    const claim = c('The claimant received treatment across 6 documented encounters from January 18, 2026 to October 20, 2026.')
    const out = checkContradiction(
      claim,
      { status: 'contradicted', evidence: [doc('2026-02-20 Casa Colina Inpatient rehabilitation $68,400')], explanation: 'The treatment dates extend into the future.' },
      TODAY,
    )
    expect(out.status).toBe('unverifiable')
    expect(out.evidence).toEqual([])
    expect(out.explanation).toContain('treated a date on or before 2026-12-18 as a future date')
  })

  it('sets aside a conflict on a billed figure when the passage states no amount or date', () => {
    const claim = c('Dr. Elena Ruiz, MD — Primary care follow-up (Aug 5, 2026): $240 (Ex. 5, p. 1)')
    const out = checkContradiction(
      claim,
      { status: 'contradicted', evidence: [doc('Assessment: Resolving cervical strain')], explanation: 'The claim implies a different date.' },
      TODAY,
    )
    expect(out.status).toBe('unverifiable')
    expect(out.explanation).toContain('states no amount or date')
  })

  it('keeps a conflict on a billed figure when the passage states a different amount', () => {
    const claim = c('Dr. Elena Ruiz, MD — Primary care follow-up (Aug 5, 2026): $240 (Ex. 5, p. 1)')
    const out = checkContradiction(claim, { status: 'contradicted', evidence: [doc('Primary care follow-up 08/05/2026 charges $180.00')], explanation: 'The bill shows $180.' }, TODAY)
    expect(out.status).toBe('contradicted')
  })

  it('does not mistake "future care" in an explanation for date reasoning', () => {
    const claim = c('Our client completed physical therapy on September 15, 2026.')
    const out = checkContradiction(claim, { status: 'contradicted', evidence: [doc('PT plan: continue 2026-09-15 onward; future care planned')], explanation: 'Future care is planned.' }, TODAY)
    expect(out.status).toBe('contradicted')
  })

  it('keeps a "future" objection when a date really is after today', () => {
    const claim = c('The claimant completed physical therapy on February 3, 2027.')
    const out = checkContradiction(claim, { status: 'contradicted', evidence: [doc('PT scheduled 2027-02-03')], explanation: 'That visit is in the future.' }, TODAY)
    expect(out.status).toBe('contradicted')
  })

  it('treats a cited "conflict" that states the claim\u2019s own facts as support', () => {
    const claim = c('The claimant incurred $4,250 in medical charges for an epidural steroid injection on June 18, 2026.')
    const out = checkContradiction(
      claim,
      { status: 'contradicted', evidence: [doc('2026-06-18 Westside Pain Management Epidural steroid injection $4,250')], explanation: 'Mismatch.' },
      TODAY,
    )
    expect(out.status).toBe('partially_supported')
    expect(out.evidence[0].role).toBe('support')
  })

  it('keeps a real contradiction: a different amount, a different date, or different substance', () => {
    const claim = c('The claimant incurred $4,250 in medical charges for an epidural steroid injection on June 18, 2026.')
    for (const quote of [
      '2026-06-18 Westside Pain Management Epidural steroid injection $2,450',
      '2026-06-21 Westside Pain Management Epidural steroid injection $4,250',
    ]) {
      expect(checkContradiction(claim, { status: 'contradicted', evidence: [doc(quote)], explanation: 'x' }, TODAY).status).toBe('contradicted')
    }
    const liable = c('Ryan Castellano is responsible for the collision.')
    expect(checkContradiction(liable, { status: 'contradicted', evidence: [doc('Liability disputed; comparative fault recorded')], explanation: 'Liability is disputed.' }, TODAY).status).toBe('contradicted')
    const mmi = c('The claimant reached maximum medical improvement on August 5, 2026.')
    expect(checkContradiction(mmi, { status: 'contradicted', evidence: [doc('Assessment: Resolving cervical strain')], explanation: 'Still resolving.' }, TODAY).status).toBe('contradicted')
  })

  it('holds an MMI contradiction to a passage showing MMI not reached or care past that date', () => {
    const mmi = c('Our client reached maximum medical improvement on September 2, 2026.')
    const verdict = (quote: string) => checkContradiction(mmi, { status: 'contradicted', evidence: [doc(quote)], explanation: 'Ongoing issues.' }, TODAY)
    for (const residual of ['Healed repair; residual loss of overhead reach', 'Improved radicular pain; residual low back pain', 'Assessment: Wrist stiffness after fracture']) {
      const out = verdict(residual)
      expect(out.status).toBe('unverifiable')
      expect(out.evidence).toEqual([])
      expect(out.explanation).toContain('consistent with maximum medical improvement')
    }
    for (const ongoing of ['Not at MMI; continue physical therapy', 'Plan: follow-up in 6 weeks', 'Physical therapy 2026-10-01 to 2026-11-15']) {
      expect(verdict(ongoing).status).toBe('contradicted')
    }
  })

  it('holds an ongoing-care contradiction to a passage saying treatment ended', () => {
    const ongoing = c('Our client continues to treat for these injuries.')
    const verdict = (quote: string) => checkContradiction(ongoing, { status: 'contradicted', evidence: [doc(quote)], explanation: 'Future care is planned.' }, TODAY)
    expect(verdict('Total future medical care: $186,500').status).toBe('unverifiable')
    expect(verdict('Discharged from care on 2026-09-15').status).toBe('contradicted')
  })

  it('reads a dateless passage as agreement only when it carries nearly all of its words', () => {
    expect(restatesClaim('Assessment: Healed repair; residual loss of overhead reach', 'The September 2, 2026 record lists a healed repair and residual loss of overhead reach.')).toBe(true)
    expect(restatesClaim('Assessment: Healed repair; full overhead reach restored', 'The record lists a healed repair and residual loss of overhead reach.')).toBe(false)
  })

  it('leaves verdicts other than contradicted alone', () => {
    const v = { status: 'unsupported' as const, evidence: [], explanation: 'The date is in the future.' }
    expect(checkContradiction(c('x on May 1, 2026'), v, TODAY)).toBe(v)
  })
})
