import { describe, expect, it } from 'vitest'
import { runDeterministicRules } from './deterministic'
import { CLEAN_LETTER, baseContext, baseFiles, baseInput } from './fixtures'
import { findingKindOf } from './rules'
import { accidentDatesIn, wageFactsIn } from './structured'
import { agreesOnCount, checkContradiction } from './claims'

const withLetter = (extra: string, overrides: Parameters<typeof baseInput>[0] = {}) =>
  baseInput({ content: CLEAN_LETTER.replace('We demand $25,000', `${extra}\n\nWe demand $25,000`), ...overrides })
const findings = (input: ReturnType<typeof baseInput>, ruleId: string) => runDeterministicRules(input).filter((f) => f.ruleId === ruleId)

const EMPLOYER_LETTER =
  'Employment and Wage Verification. Avery Example was absent from work following a motor vehicle collision on 09/14/2026, under physician work notes, and returned to full duty on 09/28/2026. Hourly rate: $34.00 per hour. Scheduled shifts missed in full (8 hours each): 09/15/2026, 09/16/2026, 09/17/2026, 09/21/2026, 09/22/2026, 09/23/2026, 09/24/2026. Total lost wages: $1,904.00.'
const wageFile = { id: 'f-wage', originalName: '09-employer-wage-verification.pdf', category: 'wage_verification', identityCheck: null, contentHash: 'h-w', createdAt: new Date('2026-10-18'), ocrText: EMPLOYER_LETTER }

describe('accident dates are read clause by clause', () => {
  it('does not take the date liability was accepted as an accident date', () => {
    const s = "- Liability: your insured rear-ended our client's stopped vehicle, was cited, and your office accepted 100% liability on October 5, 2026."
    expect(accidentDatesIn(s)).toEqual([])
  })
  it('still reads the accident date wherever the clause is about the accident', () => {
    expect(accidentDatesIn('On September 15, 2026, your insured rear-ended our client.').map((d) => d.iso)).toEqual(['2026-09-15'])
    expect(accidentDatesIn('Date of loss: September 15, 2026.').map((d) => d.iso)).toEqual(['2026-09-15'])
    expect(accidentDatesIn('The collision on 9/15/2026 was witnessed, and the carrier acknowledged the claim on 10/01/2026.').map((d) => d.iso)).toEqual(['2026-09-15'])
  })
  it('the audit raises no accident-date conflict for an acceptance date, and still raises a wrong accident date', () => {
    const acceptance = withLetter("Your insured rear-ended our client's vehicle, and your office accepted liability on October 15, 2026.", {
      files: [...baseFiles(), { ...wageFile, id: 'f-acc', originalName: 'acceptance.pdf', category: 'correspondence', ocrText: 'October 15, 2026. We accept liability for this claim.' }],
    })
    expect(findings(acceptance, 'DQA-003')).toEqual([])
    expect(findings(withLetter('The collision occurred on October 11, 2026.'), 'DQA-003').map((f) => f.key)).toEqual(['letter-date:2026-10-11'])
  })
})

describe('insurance correspondence dates', () => {
  it('flags a carrier date no case document prints, and passes one that a document prints', () => {
    const letter = 'Acme Insurance accepted liability on October 15, 2026.'
    expect(findings(withLetter(letter), 'DQA-011').map((f) => f.key)).toEqual(['correspondence-date:2026-10-15'])
    const filed = withLetter(letter, { files: [...baseFiles(), { ...wageFile, id: 'f-acc', originalName: 'acceptance.pdf', category: 'correspondence', ocrText: 'Dated 10/15/2026. Acme accepts liability.' }] })
    expect(findings(filed, 'DQA-011')).toEqual([])
  })
})

describe('dates of service', () => {
  it('flags a visit date no record lists, and passes the documented ones', () => {
    expect(findings(baseInput(), 'DQA-215')).toEqual([])
    const wrong = withLetter('He returned to Pacific Physical Therapy for a follow-up visit on October 18, 2026.')
    expect(findings(wrong, 'DQA-215').map((f) => f.key)).toEqual(['service-date:2026-10-18'])
  })
})

describe('lost wages', () => {
  it('reads shifts from a list of dates, the rate, hours per shift and the total', () => {
    expect(wageFactsIn(EMPLOYER_LETTER)).toMatchObject({ shifts: 7, hoursPerShift: 8, hourlyRate: 34, total: 1904 })
  })
  it('passes a letter that matches the employer letter and multiplies correctly', () => {
    const ok = withLetter('She missed seven scheduled 8-hour shifts (56 hours) at $34.00 per hour, for lost wages of $1,904.', { files: [...baseFiles(), wageFile] })
    expect(findings(ok, 'DQA-312')).toEqual([])
  })
  it('flags a shift count, rate or total that differs from the wage record, with the record quoted', () => {
    const bad = withLetter('She missed eight scheduled 8-hour shifts (64 hours) at $34.00 per hour, for lost wages of $2,176.', { files: [...baseFiles(), wageFile] })
    const keys = findings(bad, 'DQA-312').map((f) => f.key)
    expect(keys).toEqual(expect.arrayContaining(['wage:shifts:8:7', 'wage:total:2176:1904']))
    expect(findings(bad, 'DQA-312').find((f) => f.key === 'wage:shifts:8:7')?.evidence?.[0].quote).toMatch(/Scheduled shifts missed/)
  })
  it('flags the letter\u2019s own arithmetic', () => {
    const math = withLetter('She missed seven scheduled 8-hour shifts (56 hours) at $34.00 per hour, for lost wages of $2,856.')
    expect(findings(math, 'DQA-312').map((f) => f.title)).toEqual(['56 hours at $34.00 is $1,904, not $2,856'])
  })
})

describe('wage letters that show their arithmetic', () => {
  const printed = 'Rate of pay: $42.00 per hour\nScheduled shifts missed in full (8 hours each): 09/15/2026, 09/16/2026, 09/17/2026, 09/21/2026, 09/22/2026, 09/23/2026, 09/24/2026. Hours: 56.\nPartial absences for physical therapy appointments (2 hours each): 09/29/2026, 10/01/2026. Hours: 12.\nTotal hours lost: 68\nTotal wages lost: 68 hours x $42.00 = $2,856.00'
  it('reads a total printed after a long label without cutting the figure', () => {
    const payroll = 'EMPLOYER WAGE VERIFICATION\nIBEW Local 11 contractor payroll\nEmployee: Richard Rivera\nLost wages, January 18 \u2013 December 1, 2026 (journeyman electrician): $78,500'
    expect(wageFactsIn(payroll).total).toBe(78500)
    const letter = withLetter('Our client lost $78,500 in earnings.\n- Lost wages, January 18 \u2013 December 1, 2026 (journeyman electrician): $78,500 (Ex. 8, p. 1)', {
      files: [...baseFiles(), { ...wageFile, ocrText: payroll }],
    })
    expect(findings(letter, 'DQA-312')).toEqual([])
  })

  it('reads the total as the last figure, not the rate', () => {
    expect(wageFactsIn(printed)).toMatchObject({ hourlyRate: 42, total: 2856, totalHours: 68, shifts: 7, hoursPerShift: 8 })
  })
  it('does not call 7 shifts of 8 hours a conflict with 68 hours when the letter adds partial absences', () => {
    const letter = withLetter('She missed seven scheduled 8-hour shifts and 12 hours of partial absences for therapy, 68 hours in all, at $42.00 per hour: lost wages of $2,856.', {
      files: [...baseFiles(), { ...wageFile, ocrText: printed }],
    })
    expect(findings(letter, 'DQA-312')).toEqual([])
  })
})

describe('the ledger itself', () => {
  it('flags a medical or wage ledger line with no source document', () => {
    const ctx = baseContext()
    ctx.caseRecord.damageItems!.push({ category: 'lost_wages', description: '68 unpaid hours at $42.00/hour', amount: 2856, provider: 'Bright Smile Dental Group' } as any)
    const f = findings(baseInput({ ctx }), 'DQA-314')
    expect(f.map((x) => x.title)).toEqual(['$2,856 in lost wages (Bright Smile Dental Group) has no source document'])
    expect(findingKindOf('DQA-314', f[0].support)).toBe('missing_evidence')
    expect(findings(baseInput(), 'DQA-314')).toEqual([])
  })
  it('flags a summary line that restates itemized lines for the same provider and day', () => {
    const ctx = baseContext()
    const base = { category: 'medical', provider: 'Westside Community Hospital', incurredAt: '2026-10-13', sourceFileId: 'f-bills' }
    ctx.caseRecord.damageItems = [
      { ...base, description: 'ED visit', amount: 3240 },
      { ...base, description: 'Cervical X-ray', amount: 780 },
      { ...base, description: 'ED visit and X-ray', amount: 4020 },
    ] as any
    expect(findings(baseInput({ ctx }), 'DQA-308').map((f) => f.key)).toEqual(['aggregate:medical|westside community|2026-10-13:4020'])
  })
})

describe('policy limits', () => {
  it('flags a limit no document prints, and passes a documented one', () => {
    expect(findings(withLetter('Your insured carries policy limits of $100,000.'), 'DQA-313').map((f) => f.key)).toEqual(['policy-limit:100000'])
    const dec = { ...wageFile, id: 'f-dec', originalName: 'declarations.pdf', category: 'insurance', ocrText: 'Bodily injury limits: $100,000 per person / $300,000 per accident.' }
    expect(findings(withLetter('Your insured carries policy limits of $100,000.', { files: [...baseFiles(), dec] }), 'DQA-313')).toEqual([])
  })
})

describe('figures a document states trace to the case', () => {
  it('does not call an hourly rate in the wage record, or a limit on the declarations page, untraced', () => {
    const dec = { ...wageFile, id: 'f-dec', originalName: 'declarations.pdf', category: 'insurance', ocrText: 'Bodily injury limits: $100,000 per person / $300,000 per accident.' }
    const letter = withLetter('She earned $34.00 per hour. Your insured carries policy limits of $100,000.', { files: [...baseFiles(), wageFile, dec] })
    expect(findings(letter, 'DQA-309')).toEqual([])
    expect(findings(withLetter('She earned $34.00 per hour.'), 'DQA-309').map((f) => f.key)).toEqual(['amount:34'])
  })
})

describe('medical totals', () => {
  it('flags a labelled medical total that is not the ledger total', () => {
    expect(findings(baseInput(), 'DQA-301')).toEqual([])
    const off = baseInput({ content: CLEAN_LETTER.replace('Total medical specials: $4,175', 'Total medical specials: $4,715') })
    expect(findings(off, 'DQA-301').map((f) => f.key)).toContain('medical-total:4715')
  })
})

describe('treatment status', () => {
  const discharged = () => {
    const ctx = baseContext()
    ctx.facts = {
      ...ctx.facts,
      clinical: { attribution: { discharge: [{ quote: 'Discharged from care; no further treatment anticipated.', page: 2, sourceFileId: 'f-med', sourceDocument: '02_Medical_Records_Stephen_Hawking.pdf' }] } },
    }
    return ctx
  }
  it('flags "continues to treat" against a documented discharge, quoting it', () => {
    const f = findings(withLetter('Our client continues to treat for these injuries.', { ctx: discharged() }), 'DQA-216')
    expect(f).toHaveLength(1)
    expect(f[0].evidence?.[0]).toMatchObject({ role: 'conflict', exhibit: 2, page: 2 })
    expect(findingKindOf('DQA-216', f[0].support)).toBe('contradicted')
  })
  it('flags "completed treatment" when the case says treating and no record documents a discharge', () => {
    const ctx = baseContext()
    ctx.caseRecord.medical!.status = { symptoms: [], treatmentStatus: 'treating' } as any
    expect(findings(withLetter('Our client has completed the prescribed course of treatment.', { ctx }), 'DQA-216')).toHaveLength(1)
  })
})

describe('model contradictions held to the count', () => {
  const claim = {
    claim: 'She missed seven scheduled shifts totaling 56 hours and returned to full duty on September 28, 2026.',
    sentence: 'Under her physicians\u2019 work notes she missed seven scheduled 8-hour shifts (56 hours) and returned to full duty on September 28, 2026.',
  }
  const listQuote = 'Scheduled shifts missed in full (8 hours each): 09/15/2026, 09/16/2026, 09/17/2026, 09/21/2026, 09/22/2026, 09/23/2026, 09/24/2026.'

  it('counts listed dates as the count they list', () => {
    expect(agreesOnCount(claim.sentence, listQuote)).toBe(true)
    expect(agreesOnCount('She missed eight scheduled shifts.', listQuote)).toBe(false)
  })

  it('sets aside "seven shifts contradicted by seven shifts"', () => {
    const verdict = checkContradiction(
      claim,
      {
        status: 'contradicted',
        evidence: [{ role: 'conflict', fileId: 'f-wage', fileName: 'wage.pdf', exhibit: 9, page: 1, quote: listQuote }],
        explanation: 'While the return to full duty is supported, the claim incorrectly states the number of shifts missed as seven instead of the actual seven shifts listed.',
      },
      '2026-12-19',
    )
    expect(verdict.status).not.toBe('contradicted')
  })

  it('sets aside an explanation that names the same value on both sides, even without a list', () => {
    const verdict = checkContradiction(
      { claim: 'The hourly rate was $34.00.', sentence: 'Her hourly rate was $34.00.' },
      {
        status: 'contradicted',
        evidence: [{ role: 'conflict', fileId: 'f-wage', fileName: 'wage.pdf', exhibit: 9, page: 1, quote: 'Hourly rate: $34.00 per hour, overtime $51.00.' }],
        explanation: 'The letter states $34.00 instead of the actual $34.00.',
      },
      '2026-12-19',
    )
    expect(verdict.status).not.toBe('contradicted')
    expect(verdict.explanation).toMatch(/same value/)
  })

  it('keeps a genuine count contradiction', () => {
    const verdict = checkContradiction(
      { claim: 'She missed nine shifts.', sentence: 'She missed nine scheduled shifts.' },
      { status: 'contradicted', evidence: [{ role: 'conflict', fileId: 'f-wage', fileName: 'wage.pdf', exhibit: 9, page: 1, quote: listQuote }], explanation: 'The employer lists seven shifts, not nine.' },
      '2026-12-19',
    )
    expect(verdict.status).toBe('contradicted')
  })
})

describe('finding kinds', () => {
  it('separates contradicted, unsupported, missing evidence and attorney judgment', () => {
    expect(findingKindOf('DQA-108', 'contradicted')).toBe('contradicted')
    expect(findingKindOf('DQA-309', null)).toBe('unsupported')
    expect(findingKindOf('DQA-107', 'unsupported')).toBe('unsupported')
    expect(findingKindOf('DQA-304', 'unsupported')).toBe('missing_evidence')
    expect(findingKindOf('DQA-405', null)).toBe('attorney_judgment')
    expect(findingKindOf('DQA-217', null)).toBe('attorney_judgment')
    expect(findingKindOf('DQA-301', null)).toBe('contradicted')
  })
})
