import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prismaMock, completionMock, createMedicalEntryMock, writeThroughMock, partiesMock, liabilityMock } = vi.hoisted(() => ({
  partiesMock: {
    listLiabilityParties: vi.fn(),
    createEvidenceItem: vi.fn(),
    updateEvidenceItem: vi.fn(),
    createDefendant: vi.fn(),
  },
  liabilityMock: { getLiabilityRecord: vi.fn(), upsertLiabilityRecord: vi.fn() },
  prismaMock: {
    evidenceFile: { findUnique: vi.fn(), findFirst: vi.fn().mockResolvedValue(null) },
    liabilityEvidenceItem: { findMany: vi.fn(), findFirst: vi.fn() },
    insuranceDetail: { findMany: vi.fn(), findFirst: vi.fn().mockResolvedValue(null), create: vi.fn(), update: vi.fn() },
    insuranceDocument: { findFirst: vi.fn().mockResolvedValue(null) },
    documentFinding: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      deleteMany: vi.fn(),
      createMany: vi.fn(),
      update: vi.fn(),
    },
    medicalTreatmentEntry: { findMany: vi.fn(), findFirst: vi.fn() },
    damageItem: { findMany: vi.fn(), create: vi.fn() },
    $transaction: vi.fn(),
  },
  completionMock: vi.fn(),
  createMedicalEntryMock: vi.fn(),
  writeThroughMock: vi.fn(),
}))

vi.mock('./prisma', () => ({ prisma: prismaMock }))
vi.mock('./logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('./ai-run', () => ({ recordAiRun: vi.fn() }))
vi.mock('./llm-client', () => ({
  getLlmChatClient: () => ({ chat: { completions: { create: completionMock } } }),
  LLM_CHAT_MODEL: 'gpt-test',
}))
vi.mock('./llm-prompt-sanitize', () => ({ llmAllowPhi: () => true }))
vi.mock('./medical-record', () => ({
  VISIT_TYPES: ['initial_eval', 'follow_up', 'procedure', 'surgery', 'imaging', 'therapy', 'er', 'other'],
  createMedicalEntry: createMedicalEntryMock,
}))
vi.mock('./damages-ledger', () => ({
  MEDICAL_BILLING_STATUSES: ['billed', 'paid', 'outstanding', 'reduced', 'written_off'],
  writeThroughDamages: writeThroughMock,
  recordDamageItemChanges: vi.fn(),
}))
vi.mock('./liability-parties', () => partiesMock)
vi.mock('./liability-record', () => liabilityMock)

import {
  acceptDocumentFinding,
  chunkPages,
  dateSpellings,
  extractChargeLines,
  extractRuleFindings,
  categoriesForKinds,
  findingFingerprint,
  fillProviders,
  generateDocumentFindings,
  isClinicianName,
  namesMatch,
  verifyCandidate,
  verifyDocumentProvider,
} from './document-findings'

const pages = [
  { page: 1, text: 'Bay Area Orthopedics\nPatient: Maria Lopez\nDate of service: 03/14/2026\nDx: M54.2 cervicalgia\nCPT 99204 New patient visit' },
  { page: 2, text: 'STATEMENT\n03/14/2026 99204 Office visit, new patient $425.00\nPayment received $100.00\nBalance due $325.00' },
]

describe('verifyCandidate', () => {
  it('keeps a finding whose quote, date, amount and codes are on the page', () => {
    const f = verifyCandidate(
      {
        kind: 'medical_charge',
        page: 2,
        quote: '03/14/2026 99204 Office visit, new patient $425.00',
        date: '2026-03-14',
        amount: 425,
        cptCodes: ['99204'],
        provider: 'Bay Area Orthopedics',
        confidence: 0.9,
      },
      pages,
    )
    expect(f).not.toBeNull()
    expect(f!.page).toBe(2)
    expect(f!.data.amount).toBe(425)
    expect(f!.data.date).toBe('2026-03-14')
    expect(f!.data.cptCodes).toEqual(['99204'])
    expect(f!.data.checks).toEqual({ date: true, amount: true })
  })

  it('drops a finding whose quote is not in the document', () => {
    expect(
      verifyCandidate({ kind: 'treatment_visit', page: 1, quote: 'MRI of the lumbar spine showed a herniation', date: '2026-03-14' }, pages),
    ).toBeNull()
  })

  it('drops a charge whose amount is not printed on its page', () => {
    expect(
      verifyCandidate({ kind: 'medical_charge', page: 2, quote: '03/14/2026 99204 Office visit, new patient $425.00', amount: 4250 }, pages),
    ).toBeNull()
  })

  it('corrects the page when the quote is on a different one', () => {
    const f = verifyCandidate({ kind: 'treatment_visit', page: 2, quote: 'Date of service: 03/14/2026', provider: 'Bay Area Orthopedics' }, pages)
    expect(f!.page).toBe(1)
  })

  it('clears a date and codes the page does not show, and lowers confidence', () => {
    const f = verifyCandidate(
      {
        kind: 'treatment_visit',
        page: 1,
        quote: 'Bay Area Orthopedics Patient: Maria Lopez',
        date: '2026-04-01',
        icdCodes: ['M54.2', 'S13.4XXA'],
        confidence: 0.95,
      },
      pages,
    )
    expect(f!.data.date).toBeNull()
    expect(f!.data.icdCodes).toEqual(['M54.2'])
    expect(f!.confidence).toBeLessThanOrEqual(0.4)
  })

  it('maps an unknown visit type to other', () => {
    const f = verifyCandidate({ kind: 'treatment_visit', page: 1, quote: 'CPT 99204 New patient visit', visitType: 'consult' }, pages)
    expect(f!.data.visitType).toBe('other')
  })
})

describe('dateSpellings', () => {
  it('covers numeric and written forms', () => {
    const forms = dateSpellings('2026-03-04')
    expect(forms).toContain('03 04 2026')
    expect(forms).toContain('3 4 26')
    expect(forms).toContain('march 4 2026')
    expect(forms).toContain('mar 4 2026')
  })
})

describe('findingFingerprint', () => {
  it('matches the same charge read twice and separates different ones', () => {
    const a = { kind: 'medical_charge' as const, data: { date: '2026-03-14', provider: 'Bay Area Orthopedics Inc', amount: 425 } }
    const b = { kind: 'medical_charge' as const, data: { date: '2026-03-14', provider: 'bay area orthopedics', amount: 425 } }
    const c = { kind: 'medical_charge' as const, data: { date: '2026-03-14', provider: 'Bay Area Orthopedics', amount: 99 } }
    expect(findingFingerprint(a)).toBe(findingFingerprint(b))
    expect(findingFingerprint(a)).not.toBe(findingFingerprint(c))
  })
})

describe('extractChargeLines', () => {
  it('reads dated charge lines and skips payments and balances', () => {
    const found = extractChargeLines(pages) as any[]
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ kind: 'medical_charge', page: 2, date: '2026-03-14', amount: 425 })
  })
})

describe('extractRuleFindings', () => {
  const bill = [
    {
      page: 1,
      text: 'FICTIONAL QA MATERIAL - NOT AUTHENTIC EVIDENCE Page 1 SYNTHETIC TEST DATA - NOT A REAL RECORD Billing summary Provider (fictional) Date CPT Charge Harborview Demo Urgent Care 2026-10-12 99284 $1,850.00 Cedar Demo Clinic 2026-10-14 99213 $310.00 Cedar Demo Clinic 2026-10-14 99000 $40.00 Total billed: $2,200.00. Example codes for QA extraction: S16.1XXA.',
    },
  ]

  it('proposes each bill row as a charge and one visit per provider per day, all verifiable', () => {
    const verified = (extractRuleFindings(bill, 'bills') as any[]).map((r) => verifyCandidate(r, bill)).filter(Boolean) as any[]
    const charges = verified.filter((f) => f.kind === 'medical_charge')
    const visits = verified.filter((f) => f.kind === 'treatment_visit')
    expect(charges.map((c) => c.data.amount)).toEqual([1850, 310, 40])
    expect(visits).toHaveLength(2)
    expect(visits[0].data).toMatchObject({ date: '2026-10-12', provider: 'Harborview Demo Urgent Care', visitType: 'er' })
    expect(verified.every((f) => !/FICTIONAL|SYNTHETIC|QA/.test(f.data.provider || ''))).toBe(true)
  })

  it('proposes a visit per date of care in an unitemized record, not the incident date', () => {
    const record = [{ page: 2, text: 'Bay Area Orthopedics\nIncident: 03/01/2026\nOffice visit 03/14/2026. Neck pain improving with therapy.' }]
    const verified = (extractRuleFindings(record, 'medical_records') as any[]).map((r) => verifyCandidate(r, record)).filter(Boolean) as any[]
    expect(verified).toHaveLength(1)
    expect(verified[0]).toMatchObject({ kind: 'treatment_visit', page: 2, data: { date: '2026-03-14', provider: 'Bay Area Orthopedics' } })
  })

  it('drops an AI finding quoting a disclaimer', () => {
    const raw = { kind: 'treatment_visit', page: 1, quote: 'Example codes for QA extraction: S16.1XXA.', date: null }
    expect(verifyCandidate(raw, bill)).toBeNull()
  })
})

describe('bills printed date first, and employer wage letters', () => {
  const datedBill: PageText[] = [
    {
      page: 1,
      text: [
        'Itemized Medical Billing Summary',
        'Patient: Avery Synthetic-Demo, DOB 03/02/1990. Date of injury: 09/14/2026. Charges as billed by each',
        'provider; account statements on file.',
        '09/14/2026 Westside Community Hospital Emergency Department (fictional) Emergency department visit,',
        'level 4 (CPT 99284) $3,240.00',
        '09/14/2026 Westside Community Hospital Emergency Department (fictional) X-ray, cervical spine, 2-3',
        'views (CPT 72040) $780.00',
        '09/18/2026 Harbor Family Medicine (fictional) New patient office visit (CPT 99203) $285.00',
        '09/22/2026 Sunset Physical Therapy (fictional) PT evaluation, low complexity, with therapeutic exercise',
        '(CPT 97161, 97110) $485.00',
        'Total billed: $4,790.00',
        'SYNTHETIC TEST DATA - fictional person, events and records. Not a real record.',
      ].join('\n'),
    },
  ]
  const wageLetter: PageText[] = [
    {
      page: 1,
      text: [
        'Employer Wage-Loss Verification',
        'Brightside Dental Group (fictional), Human Resources. Date: 12/01/2026.',
        'Rate of pay: $42.00 per hour',
        'Scheduled shifts missed in full (8 hours each): 09/15/2026, 09/16/2026, 09/17/2026, 09/21/2026,',
        '09/22/2026, 09/23/2026, 09/24/2026. Hours: 56.',
        'Total hours lost: 68',
        'Total wages lost: 68 hours x $42.00 = $2,856.00',
        'SYNTHETIC TEST DATA - fictional person, events and records. Not a real record.',
      ].join('\n'),
    },
  ]

  it('reads every wrapped, date-first row as a verifiable charge, and never the total', () => {
    const charges = (extractRuleFindings(datedBill, 'bills') as any[])
      .map((r) => verifyCandidate(r, datedBill))
      .filter((c: any) => c?.kind === 'medical_charge') as any[]
    expect(charges.map((c) => [c.data.date, c.data.amount])).toEqual([
      ['2026-09-14', 3240],
      ['2026-09-14', 780],
      ['2026-09-18', 285],
      ['2026-09-22', 485],
    ])
    expect(charges[0].data.provider).toBe('Westside Community Hospital Emergency Department')
    expect(charges[0].data.cptCodes).toEqual(['99284'])
  })

  it('keeps a priced row whose provider carries a "(fictional)" label, and still drops a banner', () => {
    const row = { kind: 'medical_charge', page: 1, quote: '09/18/2026 Harbor Family Medicine (fictional) New patient office visit (CPT 99203) $285.00', date: '2026-09-18', amount: 285 }
    expect(verifyCandidate(row, datedBill)).not.toBeNull()
    const banner = { kind: 'treatment_visit', page: 1, quote: 'SYNTHETIC TEST DATA - fictional person, events and records.', date: null }
    expect(verifyCandidate(banner, datedBill)).toBeNull()
  })

  it('proposes the wage total the employer prints, never a figure it computes', () => {
    const found = (extractRuleFindings(wageLetter, 'wage_verification') as any[]).map((r) => verifyCandidate(r, wageLetter)).filter(Boolean) as any[]
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ kind: 'wage_loss', page: 1, data: { amount: 2856 } })
    expect(found[0].quote).toBe('Total wages lost: 68 hours x $42.00 = $2,856.00')
    const noTotal: PageText[] = [{ page: 1, text: 'Rate of pay: $42.00 per hour\nHours missed: 56' }]
    expect(extractRuleFindings(noTotal, 'wage_verification')).toEqual([])
  })

  it('reads the loss figure however the employer words it, never a rate', () => {
    const read = (text: string) => (extractRuleFindings([{ page: 1, text }], 'wage_verification') as any[]).map((f) => f.amount)
    expect(read('EMPLOYER WAGE VERIFICATION\nOlive Street Bistro\nSix weeks off work (line cook): $5,280')).toEqual([5280])
    expect(read('EMPLOYER WAGE VERIFICATION\nMissed shifts, June 12\u201316: $690')).toEqual([690])
    expect(read('Lost wages, January 18 \u2013 December 1, 2026 (journeyman electrician): $78,500')).toEqual([78500])
    expect(read('Missed work while earning $25.00 per hour')).toEqual([])
    expect(read('Missed shifts, week 1: $400\nMissed shifts, week 2: $400\nTotal lost wages: $800')).toEqual([800])
  })
})

describe('chunkPages', () => {
  it('never splits a page across chunks', () => {
    const chunks = chunkPages(
      [
        { page: 1, text: 'a'.repeat(60) },
        { page: 2, text: 'b'.repeat(60) },
        { page: 3, text: 'c'.repeat(30) },
      ],
      100,
    )
    expect(chunks.map((c) => c.map((p) => p.page))).toEqual([[1], [2, 3]])
  })
})

describe('generateDocumentFindings', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    prismaMock.evidenceFile.findUnique.mockResolvedValue({
      id: 'f1',
      assessmentId: 'a1',
      category: 'bills',
      originalName: 'statement.pdf',
      identityCheck: null,
    })
    prismaMock.documentFinding.findMany.mockResolvedValue([])
    prismaMock.medicalTreatmentEntry.findMany.mockResolvedValue([])
    prismaMock.damageItem.findMany.mockResolvedValue([])
    prismaMock.liabilityEvidenceItem.findMany.mockResolvedValue([])
    prismaMock.insuranceDetail.findMany.mockResolvedValue([])
    prismaMock.documentFinding.deleteMany.mockReturnValue('delete-op')
    prismaMock.documentFinding.createMany.mockReturnValue('create-op')
    prismaMock.$transaction.mockResolvedValue([])
  })

  it('stores only verified findings and replaces the file\'s open proposals', async () => {
    completionMock.mockResolvedValue({
      choices: [
        {
          message: {
            content: JSON.stringify({
              findings: [
                { kind: 'medical_charge', page: 2, quote: '03/14/2026 99204 Office visit, new patient $425.00', date: '2026-03-14', amount: 425 },
                { kind: 'medical_charge', page: 2, quote: 'Surgery $48,000.00 on 03/20/2026', amount: 48000 },
              ],
            }),
          },
        },
      ],
    })
    const result = await generateDocumentFindings('f1', pages)
    expect(result).toEqual({ status: 'ok', proposed: 1, extractor: 'ai' })
    const rows = prismaMock.documentFinding.createMany.mock.calls[0][0].data
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ assessmentId: 'a1', evidenceFileId: 'f1', kind: 'medical_charge', pageNumber: 2 })
    expect(prismaMock.documentFinding.deleteMany).toHaveBeenCalledWith({ where: { evidenceFileId: 'f1', status: 'proposed' } })
  })

  it('does not propose a charge already accepted or rejected on the case', async () => {
    completionMock.mockResolvedValue({
      choices: [
        {
          message: {
            content: JSON.stringify({
              findings: [{ kind: 'medical_charge', page: 2, quote: '03/14/2026 99204 Office visit, new patient $425.00', date: '2026-03-14', amount: 425 }],
            }),
          },
        },
      ],
    })
    const verified = verifyCandidate(
      { kind: 'medical_charge', page: 2, quote: '03/14/2026 99204 Office visit, new patient $425.00', date: '2026-03-14', amount: 425 },
      pages,
    )!
    prismaMock.documentFinding.findMany.mockResolvedValue([{ fingerprint: findingFingerprint(verified) }])
    const result = await generateDocumentFindings('f1', pages)
    expect(result.proposed).toBe(0)
    expect(prismaMock.documentFinding.createMany).not.toHaveBeenCalled()
  })

  it('skips documents outside the record categories', async () => {
    prismaMock.evidenceFile.findUnique.mockResolvedValue({ id: 'f1', assessmentId: 'a1', category: 'photos', originalName: 'x.jpg' })
    expect((await generateDocumentFindings('f1', pages)).status).toBe('skipped')
    expect(completionMock).not.toHaveBeenCalled()
  })
})

describe('acceptDocumentFinding', () => {
  beforeEach(() => vi.clearAllMocks())

  it('adds a charge to Damages with its source and keeps the printed amount', async () => {
    prismaMock.documentFinding.findFirst.mockResolvedValue({
      id: 'df1',
      kind: 'medical_charge',
      status: 'proposed',
      evidenceFileId: 'f1',
      pageNumber: 2,
      sourceQuote: '03/14/2026 99204 Office visit $425.00',
      data: JSON.stringify({ date: '2026-03-14', amount: 425, provider: 'Bay Area Orthopedics', billingStatus: 'billed' }),
    })
    prismaMock.damageItem.create.mockResolvedValue({ id: 'd1', amount: 300, billingStatus: 'billed' })
    prismaMock.documentFinding.update.mockResolvedValue({
      id: 'df1',
      kind: 'medical_charge',
      status: 'accepted',
      data: '{}',
      sourceQuote: 'q',
      confidence: 0.9,
      extractor: 'ai',
      evidenceFileId: 'f1',
      createdAt: new Date(),
    })
    const result = await acceptDocumentFinding('a1', 'df1', { amount: 300 }, { actorId: 'u1', actorName: 'Jane' })
    expect(result).toMatchObject({ entityType: 'damage_item', entityId: 'd1' })
    expect(prismaMock.damageItem.create.mock.calls[0][0].data).toMatchObject({
      category: 'medical',
      amount: 300,
      documentedAmount: 425,
      source: 'evidence',
      sourceFileId: 'f1',
      sourcePage: 2,
      findingId: 'df1',
    })
    expect(writeThroughMock).toHaveBeenCalled()
  })

  it('refuses a finding that was already reviewed', async () => {
    prismaMock.documentFinding.findFirst.mockResolvedValue({ id: 'df1', status: 'accepted', data: '{}' })
    await expect(acceptDocumentFinding('a1', 'df1', {}, { actorId: null, actorName: null })).rejects.toMatchObject({ status: 409 })
  })
})

const reportPages = [
  {
    page: 1,
    text:
      'TRAFFIC COLLISION REPORT\nReport No. 2026-004512\nDate of collision: 03/12/2026 Time: 17:40\nOakland Police Department, Officer R. Diaz\n' +
      'Party 1: SMITH, JOHN — Insurance: Geico Policy 4410-22-981\nParty 2: Maria Lopez\nCitation issued to Party 1 for CVC 22350.',
  },
]

const insurancePages = [
  {
    page: 1,
    text:
      'State Farm Mutual Automobile Insurance Company\nClaim Number: 05-7731-K22\nPolicy Number: 881 2290-F14\n' +
      'Bodily Injury Limits: $25,000 each person / $50,000 each accident\nAdjuster: Karen Wu, karen.wu@statefarm.com, (510) 555-0199',
  },
]

describe('verifyCandidate — police reports and insurance documents', () => {
  it('keeps the report number, parties and citation the report prints', () => {
    const f = verifyCandidate(
      {
        kind: 'incident_report',
        page: 1,
        quote: 'Report No. 2026-004512',
        date: '2026-03-12',
        reportNumber: '2026-004512',
        defendantName: 'John Smith',
        defendantInsurer: 'Geico',
        defendantPolicyNumber: '4410-22-981',
        citationIssuedTo: 'defendant',
        officer: 'R. Diaz',
      },
      reportPages,
    )
    expect(f!.data).toMatchObject({
      date: '2026-03-12',
      reportNumber: '2026-004512',
      defendantName: 'John Smith',
      defendantInsurer: 'Geico',
      defendantPolicyNumber: '4410-22-981',
      citationIssuedTo: 'defendant',
    })
  })

  it('clears a report number and party the page does not print', () => {
    const f = verifyCandidate(
      { kind: 'incident_report', page: 1, quote: 'Report No. 2026-004512', date: '2026-03-12', reportNumber: '2026-009999', defendantName: 'Alan Brown' },
      reportPages,
    )
    expect(f!.data.reportNumber).toBeNull()
    expect(f!.data.defendantName).toBeNull()
    expect(f!.data.date).toBe('2026-03-12')
  })

  it('drops a report with no date, number or party on the page', () => {
    expect(
      verifyCandidate({ kind: 'incident_report', page: 1, quote: 'TRAFFIC COLLISION REPORT Report No', reportNumber: '1234' }, reportPages),
    ).toBeNull()
  })

  it('keeps a policy with its numbers, limits and adjuster as printed', () => {
    const f = verifyCandidate(
      {
        kind: 'insurance_policy',
        page: 1,
        quote: 'Claim Number: 05-7731-K22',
        carrierName: 'State Farm',
        claimNumber: '05-7731-K22',
        policyNumber: '881 2290-F14',
        policyLimit: 25000,
        perAccidentLimit: 50000,
        adjusterName: 'Karen Wu',
        adjusterEmail: 'Karen.Wu@statefarm.com',
        adjusterPhone: '510-555-0199',
        insuredParty: 'defendant',
        coverageType: 'liability',
      },
      insurancePages,
    )
    expect(f!.data).toMatchObject({
      carrierName: 'State Farm',
      claimNumber: '05-7731-K22',
      policyNumber: '881 2290-F14',
      policyLimit: 25000,
      perAccidentLimit: 50000,
      adjusterEmail: 'karen.wu@statefarm.com',
      adjusterPhone: '510-555-0199',
    })
  })

  it('drops a policy whose carrier is not on the page and clears an unprinted limit', () => {
    expect(verifyCandidate({ kind: 'insurance_policy', page: 1, quote: 'Claim Number: 05-7731-K22', carrierName: 'Allstate' }, insurancePages)).toBeNull()
    const f = verifyCandidate(
      { kind: 'insurance_policy', page: 1, quote: 'Claim Number: 05-7731-K22', carrierName: 'State Farm', policyLimit: 100000 },
      insurancePages,
    )
    expect(f!.data.policyLimit).toBeNull()
  })
})

describe('namesMatch and categoriesForKinds', () => {
  it('matches names written in a different order and ignores carrier filler words', () => {
    expect(namesMatch('SMITH, JOHN', 'John Smith')).toBe(true)
    expect(namesMatch('State Farm Mutual', 'State Farm Insurance Company')).toBe(true)
    expect(namesMatch('Geico', 'Progressive Insurance')).toBe(false)
  })

  it('reads police and insurance categories only for their own kinds', () => {
    expect(categoriesForKinds(['incident_report'])).toEqual(['police_report', 'police'])
    expect(categoriesForKinds(['insurance_policy'])).toContain('dec_page')
    expect(categoriesForKinds(['medical_charge'])).not.toContain('police_report')
  })
})

describe('generateDocumentFindings — police reports', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    prismaMock.evidenceFile.findUnique.mockResolvedValue({
      id: 'f2',
      assessmentId: 'a1',
      category: 'police_report',
      originalName: 'report.pdf',
      identityCheck: null,
    })
    prismaMock.documentFinding.findMany.mockResolvedValue([])
    prismaMock.medicalTreatmentEntry.findMany.mockResolvedValue([])
    prismaMock.damageItem.findMany.mockResolvedValue([])
    prismaMock.liabilityEvidenceItem.findMany.mockResolvedValue([])
    prismaMock.insuranceDetail.findMany.mockResolvedValue([])
    prismaMock.$transaction.mockResolvedValue([])
  })

  it('keeps only incident findings from a police report', async () => {
    completionMock.mockResolvedValue({
      choices: [
        {
          message: {
            content: JSON.stringify({
              findings: [
                { kind: 'incident_report', page: 1, quote: 'Report No. 2026-004512', reportNumber: '2026-004512', date: '2026-03-12' },
                { kind: 'treatment_visit', page: 1, quote: 'Date of collision: 03/12/2026', date: '2026-03-12', provider: 'Oakland PD' },
              ],
            }),
          },
        },
      ],
    })
    const result = await generateDocumentFindings('f2', reportPages)
    expect(result.proposed).toBe(1)
    expect(completionMock.mock.calls[0][0].messages[1].content).toContain('police or incident report')
    expect(prismaMock.documentFinding.createMany.mock.calls[0][0].data[0].kind).toBe('incident_report')
  })
})

describe('acceptDocumentFinding — police reports and policies', () => {
  const actor = { actorId: 'u1', actorName: 'Jane' }
  const accepted = { id: 'df2', status: 'accepted', data: '{}', sourceQuote: 'q', confidence: 0.9, extractor: 'ai', evidenceFileId: 'f2', createdAt: new Date() }

  beforeEach(() => {
    vi.clearAllMocks()
    prismaMock.documentFinding.update.mockResolvedValue(accepted)
    liabilityMock.getLiabilityRecord.mockResolvedValue({ citationIssuedTo: null, witnessCount: 0 })
  })

  it('adds a received police report, the defendant and the citation when the Liability tab has none', async () => {
    prismaMock.documentFinding.findFirst.mockResolvedValue({
      id: 'df2',
      kind: 'incident_report',
      status: 'proposed',
      evidenceFileId: 'f2',
      pageNumber: 1,
      sourceQuote: 'Report No. 2026-004512',
      data: JSON.stringify({ date: '2026-03-12', reportNumber: '2026-004512', defendantName: 'John Smith', defendantInsurer: 'Geico', citationIssuedTo: 'defendant', witnessCount: 2 }),
    })
    partiesMock.listLiabilityParties.mockResolvedValue({ defendants: [], evidence: [] })
    prismaMock.liabilityEvidenceItem.findFirst.mockResolvedValue({ id: 'ev1' })

    const result = await acceptDocumentFinding('a1', 'df2', {}, actor)
    expect(result).toMatchObject({ entityType: 'liability_evidence', entityId: 'ev1' })
    expect(partiesMock.createEvidenceItem.mock.calls[0][1]).toMatchObject({
      type: 'police_report',
      status: 'received',
      referenceNumber: '2026-004512',
      evidenceFileId: 'f2',
    })
    expect(partiesMock.createDefendant.mock.calls[0][1]).toMatchObject({ name: 'John Smith', insurerName: 'Geico' })
    expect(liabilityMock.upsertLiabilityRecord.mock.calls[0][1]).toEqual({ citationIssuedTo: 'defendant', witnessCount: 2, hasWitnesses: true })
  })

  it('keeps what the attorney entered and only marks the report received', async () => {
    prismaMock.documentFinding.findFirst.mockResolvedValue({
      id: 'df2',
      kind: 'incident_report',
      status: 'proposed',
      evidenceFileId: 'f2',
      pageNumber: 1,
      sourceQuote: 'q',
      data: JSON.stringify({ reportNumber: '2026-004512', defendantName: 'SMITH, JOHN', citationIssuedTo: 'plaintiff' }),
    })
    partiesMock.listLiabilityParties.mockResolvedValue({
      defendants: [{ name: 'John Smith' }],
      evidence: [{ id: 'ev9', type: 'police_report', referenceNumber: null, date: '2026-03-12', evidenceFileId: null, description: 'OPD' }],
    })
    liabilityMock.getLiabilityRecord.mockResolvedValue({ citationIssuedTo: 'defendant', witnessCount: 3 })

    await acceptDocumentFinding('a1', 'df2', {}, actor)
    expect(partiesMock.updateEvidenceItem.mock.calls[0][2]).toEqual({ status: 'received', referenceNumber: '2026-004512', evidenceFileId: 'f2' })
    expect(partiesMock.createDefendant).not.toHaveBeenCalled()
    expect(liabilityMock.upsertLiabilityRecord).not.toHaveBeenCalled()
  })

  it('fills the blanks of the matching policy without overwriting its numbers', async () => {
    prismaMock.documentFinding.findFirst.mockResolvedValue({
      id: 'df3',
      kind: 'insurance_policy',
      status: 'proposed',
      evidenceFileId: 'f3',
      pageNumber: 1,
      sourceQuote: 'q',
      data: JSON.stringify({ carrierName: 'State Farm', policyNumber: '881 2290-F14', claimNumber: '05-7731-K22', policyLimit: 25000 }),
    })
    prismaMock.insuranceDetail.findMany.mockResolvedValue([
      { id: 'p1', carrierName: 'State Farm Insurance', policyNumber: 'OLD-1', claimNumber: null, policyLimit: null, sourceEvidenceFileId: null },
    ])

    const result = await acceptDocumentFinding('a1', 'df3', {}, actor)
    expect(result).toMatchObject({ entityType: 'insurance_detail', entityId: 'p1' })
    const data = prismaMock.insuranceDetail.update.mock.calls[0][0].data
    expect(data).toMatchObject({ claimNumber: '05-7731-K22', policyLimit: 25000, sourceEvidenceFileId: 'f3' })
    expect(data.policyNumber).toBeUndefined()
    expect(prismaMock.insuranceDetail.create).not.toHaveBeenCalled()
  })

  it('files a dec page the adjuster sent back onto the policy it was requested for', async () => {
    prismaMock.documentFinding.findFirst.mockResolvedValue({
      id: 'df4',
      kind: 'insurance_policy',
      status: 'proposed',
      evidenceFileId: 'f4',
      pageNumber: 1,
      sourceQuote: 'q',
      data: JSON.stringify({ carrierName: 'Allstate Fire and Casualty Insurance Company', policyNumber: '9 04 112233', policyLimit: 50000 }),
    })
    prismaMock.insuranceDetail.findMany.mockResolvedValue([
      { id: 'p1', carrierName: 'Allstate', policyNumber: null, claimNumber: '0712-CL', policyLimit: null, sourceEvidenceFileId: null },
    ])
    prismaMock.insuranceDocument.findFirst.mockResolvedValueOnce(null)
    prismaMock.evidenceFile.findFirst.mockResolvedValueOnce({ provenanceSource: 'carrier_portal:p1' })
    prismaMock.insuranceDetail.findFirst.mockResolvedValueOnce({ id: 'p1' })

    const result = await acceptDocumentFinding('a1', 'df4', {}, actor)
    expect(result).toMatchObject({ entityType: 'insurance_detail', entityId: 'p1' })
    expect(prismaMock.insuranceDetail.update.mock.calls[0][0].data).toMatchObject({ policyNumber: '9 04 112233', policyLimit: 50000 })
    expect(prismaMock.insuranceDetail.create).not.toHaveBeenCalled()
  })

  it('creates a policy when none on the case matches', async () => {
    prismaMock.documentFinding.findFirst.mockResolvedValue({
      id: 'df3',
      kind: 'insurance_policy',
      status: 'proposed',
      evidenceFileId: 'f3',
      pageNumber: 1,
      sourceQuote: 'q',
      data: JSON.stringify({ carrierName: 'State Farm', claimNumber: '05-7731-K22', insuredParty: 'defendant' }),
    })
    prismaMock.insuranceDetail.findMany.mockResolvedValue([])
    prismaMock.insuranceDetail.create.mockResolvedValue({ id: 'p2' })

    await acceptDocumentFinding('a1', 'df3', {}, actor)
    expect(prismaMock.insuranceDetail.create.mock.calls[0][0].data).toMatchObject({
      assessmentId: 'a1',
      carrierName: 'State Farm',
      claimNumber: '05-7731-K22',
      insuredParty: 'defendant',
      sourceEvidenceFileId: 'f3',
    })
  })
})

describe('one proposal per encounter, with the provider the record names', () => {
  const record = [{ page: 1, text: 'Primary Care Records\nPractice: Harbor Family Medicine (fictional)\n09/18/2026 - New patient visit (CPT 99203) Seen 4 days after a rear-end collision.' }]
  const bill = [{ page: 1, text: 'Itemized Medical Billing Summary\n09/14/2026 Westside Community Hospital (fictional) Emergency department visit (CPT 99284) $3,240.00\n09/18/2026 Harbor Family Medicine (fictional) New patient office visit (CPT 99203) $285.00\n09/22/2026 Sunset Physical Therapy (fictional) PT evaluation (CPT 97161) $485.00\n09/24/2026 Sunset Physical Therapy (fictional) Therapeutic exercise (CPT 97110) $485.00' }]
  const recordVisit = { kind: 'treatment_visit', page: 1, quote: '09/18/2026 - New patient visit (CPT 99203)', date: '2026-09-18', provider: 'Harbor Family Medicine (fictional)', visitType: 'initial_eval' }
  const billVisit = { kind: 'treatment_visit', page: 1, quote: '09/18/2026 Harbor Family Medicine (fictional) New patient office visit', date: '2026-09-18', visitType: 'initial_eval' }
  const reply = (findings: unknown[], documentProvider?: unknown) => ({ choices: [{ message: { content: JSON.stringify({ findings, documentProvider }) } }] })
  const otherVisit = (id: string, category: string, status = 'proposed', provider: string | null = 'Harbor Family Medicine') => ({
    id, status, evidenceFile: { category }, data: JSON.stringify({ date: '2026-09-18', provider }),
  })
  let others: unknown[] = []

  beforeEach(() => {
    vi.clearAllMocks()
    others = []
    prismaMock.documentFinding.findMany.mockImplementation(async (args: any) => (args?.where?.kind === 'treatment_visit' ? others : []))
    prismaMock.medicalTreatmentEntry.findMany.mockResolvedValue([])
    prismaMock.damageItem.findMany.mockResolvedValue([])
    prismaMock.liabilityEvidenceItem.findMany.mockResolvedValue([])
    prismaMock.insuranceDetail.findMany.mockResolvedValue([])
    prismaMock.documentFinding.deleteMany.mockImplementation((args: unknown) => ({ deleteMany: args }))
    prismaMock.documentFinding.createMany.mockReturnValue('create-op')
    prismaMock.$transaction.mockResolvedValue([])
  })
  const asFile = (category: string) =>
    prismaMock.evidenceFile.findUnique.mockResolvedValue({ id: 'f-new', assessmentId: 'a1', category, originalName: 'x.pdf', identityCheck: null })
  const stored = () => (prismaMock.documentFinding.createMany.mock.calls[0]?.[0]?.data ?? []) as any[]

  it('keeps a provider name that carries a "(fictional)" label, without the label', () => {
    expect(verifyCandidate(recordVisit, record)!.data.provider).toBe('Harbor Family Medicine')
    expect(verifyDocumentProvider({ name: 'Harbor Family Medicine (fictional)' }, record)?.name).toBe('Harbor Family Medicine')
  })

  it("gives a bill's unnamed visit the provider of that day's rows, never the bill's most frequent provider", () => {
    const charge = (date: string, provider: string) => verifyCandidate({ kind: 'medical_charge', page: 1, quote: bill[0].text.split('\n').find((l) => l.startsWith(date.slice(5, 7) + '/' + date.slice(8) + '/'))!, date, amount: date === '2026-09-14' ? 3240 : date === '2026-09-18' ? 285 : 485, provider }, bill)!
    const visit = verifyCandidate({ kind: 'treatment_visit', page: 1, quote: '09/14/2026 Westside Community Hospital', date: '2026-09-14' }, bill)!
    const filled = fillProviders([charge('2026-09-14', 'Westside Community Hospital'), charge('2026-09-22', 'Sunset Physical Therapy'), charge('2026-09-24', 'Sunset Physical Therapy'), visit], null)
    expect(filled[3].data.provider).toBe('Westside Community Hospital')
    const orphan = verifyCandidate({ kind: 'treatment_visit', page: 1, quote: '09/18/2026 Harbor Family Medicine', date: '2026-09-18' }, bill)!
    expect(fillProviders([charge('2026-09-22', 'Sunset Physical Therapy'), charge('2026-09-14', 'Westside Community Hospital'), orphan], null)[2].data.provider).toBeNull()
  })

  it('gives a visit that names the clinician the practice on the letterhead, which bills it', () => {
    const notes = [{ page: 1, text: `${record[0].text}\nPhysician: Riley Example, MD (fictional)` }]
    const visit = verifyCandidate({ ...recordVisit, provider: 'Riley Example, MD (fictional)' }, notes)!
    expect(visit.data.provider).toBe('Riley Example, MD')
    const letterhead = verifyDocumentProvider({ name: 'Harbor Family Medicine (fictional)' }, notes)
    expect(fillProviders([visit], letterhead)[0].data).toMatchObject({ provider: 'Harbor Family Medicine', providerSource: 'document' })
    expect(fillProviders([visit], null)[0].data.provider).toBe('Riley Example, MD')
  })

  it('tells a clinician from a practice', () => {
    for (const name of ['Riley Example, MD', 'Jamie Sample, DPT', 'Dr. Ana Ruiz', 'Lee Park DO', 'Sam Roe, PA-C']) expect(isClinicianName(name)).toBe(true)
    for (const name of ['Harbor Family Medicine', 'Sunset Physical Therapy', 'Westside Community Hospital Emergency Department', 'Pacific Imaging Center']) expect(isClinicianName(name)).toBe(false)
  })

  it("does not propose a bill's visit when a clinical record already has that encounter", async () => {
    asFile('bills')
    others = [otherVisit('rec-1', 'medical_records', 'proposed', null)]
    completionMock.mockResolvedValue(reply([billVisit, { kind: 'medical_charge', page: 1, quote: '09/18/2026 Harbor Family Medicine (fictional) New patient office visit (CPT 99203) $285.00', date: '2026-09-18', amount: 285 }]))
    await generateDocumentFindings('f-new', bill)
    expect(stored().filter((r) => r.kind === 'treatment_visit')).toEqual([])
    expect(stored().filter((r) => r.kind === 'medical_charge').length).toBeGreaterThan(0)
  })

  it("replaces a bill's open visit when the clinical record for that encounter arrives", async () => {
    asFile('medical_records')
    others = [otherVisit('bill-1', 'bills'), otherVisit('bill-2', 'bills', 'accepted')]
    completionMock.mockResolvedValue(reply([recordVisit]))
    await generateDocumentFindings('f-new', record)
    expect(stored()).toHaveLength(1)
    expect(JSON.parse(stored()[0].data).possibleDuplicateOf ?? null).toBeNull()
    expect(prismaMock.documentFinding.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['bill-1'] }, status: 'proposed' } })
  })

  it('flags, rather than drops, a second clinical record of the same encounter', async () => {
    asFile('medical_records')
    others = [otherVisit('rec-1', 'medical_records'), otherVisit('rec-2', 'medical_records', 'proposed', 'Sunset Physical Therapy')]
    completionMock.mockResolvedValue(reply([recordVisit]))
    await generateDocumentFindings('f-new', record)
    expect(JSON.parse(stored()[0].data).possibleDuplicateOf).toBe('rec-1')
    expect(prismaMock.documentFinding.deleteMany).toHaveBeenCalledTimes(1)
  })
})
