import { describe, expect, it } from 'vitest'
import { findingsForClaims, type SourcePage, type VerifiedClaim } from './claims'
import { baseContext } from './fixtures'
import { attributeClaim, computedFigureFor, recordFactsOf } from './provenance'

function ctxWithRecord() {
  const ctx = baseContext()
  ctx.caseRecord.liability = {
    ...ctx.caseRecord.liability,
    defendantName: 'Marcus Lindqvist',
    faultPosture: 'admitted',
    policeReportStatus: 'received',
    policeReportNumber: 'OPD-26-030217',
    witnessCount: 1,
    witnessStatements: [{ name: 'Alicia Gomez', excerpt: 'The SUV never slowed down. Its light had been red for a few seconds when it went through.' }],
  }
  ctx.caseRecord.medical!.status = { mmi: true, mmiDate: '2026-09-02', symptoms: ['aching in the right shoulder at night'] }
  ctx.caseRecord.impactStatement = 'I could not lift my daughter for two months.'
  return ctx
}

const claim = (text: string, over: Partial<VerifiedClaim> = {}): VerifiedClaim => ({
  id: 'C1',
  sentence: text,
  claim: text,
  type: 'other',
  material: true,
  cites: [],
  status: 'unsupported',
  evidence: [],
  explanation: 'The passages are silent.',
  correction: null,
  ...over,
})

const pages: SourcePage[] = [
  { fileId: 'f-police', fileName: 'OPD-26-030217.pdf', exhibit: 1, page: 1, category: 'police_report', text: 'TRAFFIC COLLISION REPORT\nReport OPD-26-030217' },
  { fileId: 'f-med', fileName: 'records.pdf', exhibit: 2, page: 1, category: 'medical_records', text: 'Assessment: cervical strain.' },
]

const settle = (c: VerifiedClaim) => {
  const ctx = ctxWithRecord()
  return attributeClaim(c, ctx, recordFactsOf(ctx), pages)
}

describe('claim provenance', () => {
  it('names the attorney-entered witness statement instead of "no case document"', () => {
    const c = settle(claim('Witness Alicia Gomez stated that the SUV never slowed down and its light had been red for a few seconds when it went through.', { type: 'witness' }))
    expect(c.status).toBe('unsupported')
    expect(c.provenance).toBe('attorney_record')
    const [f] = findingsForClaims([c])
    expect(f.ruleId).toBe('DQA-107')
    expect(f.title).toContain('rests on the attorney-entered record, not a case document')
    expect(f.detail).toContain('Liability tab: witness statement (Alicia Gomez)')
    expect(f.evidence?.[0]).toMatchObject({ provenance: 'attorney_record', fileId: null })
  })

  it('attributes admitted fault and the MMI date to the record entries they restate', () => {
    expect(settle(claim('Marcus Lindqvist has admitted fault for the incident.')).provenance).toBe('attorney_record')
    expect(settle(claim('Stephen Hawking reached maximum medical improvement on September 2, 2026.', { status: 'unverifiable' })).provenance).toBe('attorney_record')
  })

  it('attributes a witness count written with digits, and records no citation when none was issued', () => {
    const ctx = baseContext()
    ctx.caseRecord.liability = { ...ctx.caseRecord.liability, witnessCount: 2, citationIssuedTo: 'none' }
    const facts = recordFactsOf(ctx)
    expect(facts.find((f) => f.where === 'Liability tab: citation')).toBeUndefined()
    const c = attributeClaim(claim('There are 2 identified witnesses to the collision.', { type: 'witness' }), ctx, facts, [])
    expect(c.provenance).toBe('attorney_record')
    expect(findingsForClaims([c])[0].ruleId).toBe('DQA-107')
  })

  it('marks the client\u2019s own account as plaintiff-reported', () => {
    const c = settle(claim('Stephen Hawking has ongoing complaints of aching in the right shoulder at night.', { type: 'symptoms' }))
    expect(c.provenance).toBe('plaintiff_reported')
    expect(findingsForClaims([c])[0].title).toContain('the client\u2019s own account')
  })

  it('never reclassifies a contradicted claim', () => {
    const c = claim('Marcus Lindqvist has admitted fault for the incident.', {
      status: 'contradicted',
      evidence: [{ role: 'conflict', fileId: 'f-police', fileName: 'x', exhibit: 1, page: 1, quote: 'Fault: disputed' }],
    })
    expect(settle(c)).toBe(c)
    expect(findingsForClaims([settle(c)])[0].ruleId).toBe('DQA-108')
  })

  it('leaves a claim that matches nothing on the case as it was', () => {
    const c = claim('The defendant was texting at the time of the crash.')
    expect(settle(c)).toEqual(c)
    expect(findingsForClaims([c])[0].ruleId).toBe('DQA-107')
    expect(findingsForClaims([c])[0].title).toContain('not supported by any case document')
  })

  it('settles a total computed from the ledger, but not a different figure', () => {
    const ok = settle(claim('The total economic damages amount to $4,175.', { type: 'damages_amount' }))
    expect(ok.status).toBe('supported')
    expect(ok.evidence[0]).toMatchObject({ provenance: 'computed' })
    expect(findingsForClaims([ok])).toEqual([])
    const off = settle(claim('The total economic damages amount to $4,200.', { type: 'damages_amount' }))
    expect(off.status).toBe('unsupported')
    expect(findingsForClaims([off])[0].ruleId).toBe('DQA-309')
  })

  it('settles a ledger total the model "contradicted" by summing only some of its lines', () => {
    const partial = { role: 'conflict' as const, fileId: 'f-bills', fileName: 'bills.pdf', exhibit: 3, page: 1, quote: 'Bay Area Urgent Care $1,675.00' }
    const c = settle(claim('Total medical specials amount to $4,175.', { type: 'damages_amount', status: 'contradicted', evidence: [partial] }))
    expect(c.status).toBe('supported')
    expect(c.explanation).toContain('only some of the ledger lines')
    const foreign = { ...partial, quote: 'Bay Area Urgent Care $1,900.00' }
    expect(settle(claim('Total medical specials amount to $4,175.', { type: 'damages_amount', status: 'contradicted', evidence: [foreign] })).status).toBe('contradicted')
    const wrongTotal = settle(claim('Total medical specials amount to $4,500.', { type: 'damages_amount', status: 'contradicted', evidence: [partial] }))
    expect(wrongTotal.status).toBe('contradicted')
  })

  it('does not treat a line item that equals a total as computed', () => {
    expect(computedFigureFor('She paid $4,175 for a rental car on October 14, 2026.', ctxWithRecord())).toBeNull()
  })

  it('settles a treatment chronology only when the count and dates match the record', () => {
    expect(settle(claim('Stephen Hawking had 2 documented treatment encounters from October 13, 2026 to October 16, 2026.')).status).toBe('supported')
    expect(settle(claim('Stephen Hawking had 3 documented treatment encounters from October 13, 2026 to October 16, 2026.')).status).toBe('unsupported')
    expect(settle(claim('Stephen Hawking had 2 documented treatment encounters from October 13, 2026 to November 2, 2026.')).status).toBe('unsupported')
  })

  it('settles a "spanned ... across N providers" chronology only when the provider count and dates match', () => {
    expect(settle(claim('Treatment spanned October 13, 2026 through October 16, 2026 across 2 providers.')).status).toBe('supported')
    expect(settle(claim('Treatment spanned October 13, 2026 through October 16, 2026 across 3 providers.')).status).toBe('unsupported')
  })

  it('settles a matching chronology "contradicted" only by visits inside its span, and keeps a visit outside it', () => {
    const visit = (quote: string) => ({ role: 'conflict' as const, fileId: 'f-bills', fileName: 'bills.pdf', exhibit: 3, page: 1, quote })
    const sentence = 'Treatment: 2 documented encounters from October 13, 2026 through October 16, 2026.'
    const inside = settle(claim(sentence, { status: 'contradicted', evidence: [visit('2026-10-13 Bay Area Urgent Care $1,675'), visit('Assessment: thoracic strain')] }))
    expect(inside.status).toBe('supported')
    expect(inside.explanation).toContain('visits within the same span of care')
    expect(settle(claim(sentence, { status: 'contradicted', evidence: [visit('2026-11-02 Pacific Physical Therapy $300')] })).status).toBe('contradicted')
  })

  it('attributes the insured, carrier and claim number to the attorney-entered record', () => {
    expect(settle(claim('Your Insured: Marcus Lindqvist')).provenance).toBe('attorney_record')
    expect(settle(claim('Carrier: Acme Insurance')).provenance).toBe('attorney_record')
    expect(settle(claim('Claim No.: CLM-77881')).provenance).toBe('attorney_record')
  })

  it('attributes a dated pain-journal entry quoted inside the letter\u2019s own framing to the client', () => {
    const ctx = ctxWithRecord()
    ctx.facts = { ...(ctx.facts as any), painJournal: [{ date: '2026-05-26', note: 'Cast is heavy and throbbing. Cannot cut food or button my shirt with my left hand.' }] } as any
    const quoted = claim('Our client\u2019s pain journal entries vividly describe the daily challenges faced: on May 26, 2026, the cast was described as heavy and throbbing, making it impossible to cut food or button a shirt.')
    const c = attributeClaim(quoted, ctx, recordFactsOf(ctx), pages)
    expect(c.provenance).toBe('plaintiff_reported')
    expect(c.evidence.at(-1)?.fileName).toBe('Pain journal, May 26, 2026')
  })

  it('reads "2 identified witnesses" as the recorded witness count', () => {
    const ctx = ctxWithRecord()
    ctx.caseRecord.liability = { ...ctx.caseRecord.liability, witnessCount: 2, witnessStatements: [] }
    const c = attributeClaim(claim('There are 2 identified witnesses to the collision.', { type: 'witness' }), ctx, recordFactsOf(ctx), pages)
    expect(c.provenance).toBe('attorney_record')
    expect(findingsForClaims([c])[0].ruleId).toBe('DQA-107')
  })

  it('attributes household impact restated in other word forms to the client', () => {
    const ctx = ctxWithRecord()
    ctx.facts = { ...(ctx.facts as any), damages: { household_impact: 'Could not cook, drive or play guitar for about two months' } } as any
    const c = attributeClaim(claim('The injuries significantly impacted his daily activities, preventing him from cooking, driving, or playing guitar for about two months.'), ctx, recordFactsOf(ctx), pages)
    expect(c.provenance).toBe('plaintiff_reported')
    expect(settle(claim('Liability is supported by Marcus Lindqvist admitting fault.')).provenance).toBe('attorney_record')
  })

  it('reads a charge off the page its ledger line cites, and only when the amount and date are printed there', () => {
    const bills: SourcePage = { fileId: 'f-bills', fileName: 'bills.pdf', exhibit: 3, page: 1, category: 'bills', text: 'ITEMIZED STATEMENT\n2026-10-13 Bay Area Urgent Care visit $1,675\n2026-10-16 Pacific Physical Therapy $2,500' }
    const ctx = ctxWithRecord()
    const read = (text: string, on = [bills]) => attributeClaim(claim(text, { type: 'damages_amount' }), ctx, recordFactsOf(ctx), on)
    const ok = read('The claimant incurred $2,500 for physical therapy on October 16, 2026.')
    expect(ok.status).toBe('supported')
    expect(ok.evidence[0]).toMatchObject({ provenance: 'document', fileId: 'f-bills', quote: '2026-10-16 Pacific Physical Therapy $2,500' })
    expect(read('The claimant incurred $2,500 for physical therapy on October 20, 2026.').status).toBe('unsupported')
    expect(read('The claimant incurred $2,500 for physical therapy on October 16, 2026.', [{ ...bills, text: 'ITEMIZED STATEMENT\n2026-10-16 Pacific Physical Therapy $2,050' }]).status).toBe('unsupported')
  })

  it('does not let a short record entry claim a long sentence that only mentions it', () => {
    const c = settle(claim('Marcus Lindqvist was speeding, texting and ran two red lights before the collision on Telegraph Avenue.'))
    expect(c.provenance).toBeUndefined()
  })

  it('settles that a police report exists from document classification, not what it says', () => {
    const exists = settle(claim('The police report documents the incident.', { status: 'unverifiable' }))
    expect(exists.status).toBe('supported')
    expect(exists.evidence[0]).toMatchObject({ provenance: 'document', fileId: 'f-police', quote: 'TRAFFIC COLLISION REPORT' })
    const says = settle(claim('The police report confirms the defendant ran the red light.', { type: 'police_citation' }))
    expect(says.status).toBe('unsupported')
  })

  it('does not settle a report claim when no file is classified as a police report', () => {
    const ctx = ctxWithRecord()
    const c = attributeClaim(claim('The police report documents the incident.'), ctx, recordFactsOf(ctx), pages.slice(1))
    expect(c.status).toBe('unsupported')
    expect(c.provenance).toBe('attorney_record')
  })
})
