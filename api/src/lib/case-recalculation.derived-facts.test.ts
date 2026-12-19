import { describe, expect, it } from 'vitest'
import { mergeEvidenceIntoFacts } from './case-recalculation'

/**
 * Facts derived from uploads have to be reversible. Recalculation runs on every upload
 * and every deletion, so anything it derives must be re-derived from the files present
 * at that moment rather than accumulated. QA found the gap from the outside: a sweep
 * deleted every document from a case and the estimate came back higher than the case
 * had been worth before any document was ever attached.
 */
const medicalRecord = {
  id: 'file-records',
  originalName: 'er-records.pdf',
  category: 'medical_records',
  ocrText: 'Emergency department note. ICD-10: S13.4XXA cervical sprain.',
  extractedData: [{ icdCodes: '["S13.4XXA"]', dates: '["2026-01-04"]', totalAmount: 0 }],
}

describe('facts derived from uploads are reversible', () => {
  it('adds a diagnosis from an uploaded record', () => {
    const merged = mergeEvidenceIntoFacts({}, [medicalRecord]) as any

    expect(merged.treatment).toHaveLength(1)
    expect(merged.treatment[0]).toMatchObject({ diagnosis: 'S13.4XXA', provider: 'From uploaded records' })
  })

  it('takes the diagnosis back out when the record is deleted', () => {
    const afterUpload = mergeEvidenceIntoFacts({}, [medicalRecord])
    const afterDeletion = mergeEvidenceIntoFacts(afterUpload, []) as any

    expect(afterDeletion.treatment).toEqual([])
    expect(afterDeletion.clinical.icdCodes).toEqual([])
    expect(afterDeletion.evidence).toEqual([])
  })

  it('never accumulates duplicates when re-run against its own output', () => {
    const once = mergeEvidenceIntoFacts({}, [medicalRecord])
    const twice = mergeEvidenceIntoFacts(once, [medicalRecord])
    const thrice = mergeEvidenceIntoFacts(twice, [medicalRecord]) as any

    expect(thrice.treatment).toHaveLength(1)
  })

  it('leaves treatment the claimant reported themselves alone', () => {
    const selfReported = { treatment: [{ provider: 'Dr. Alvarez', treatment: 'Physical therapy' }] }
    const afterUpload = mergeEvidenceIntoFacts(selfReported, [medicalRecord])
    const afterDeletion = mergeEvidenceIntoFacts(afterUpload, []) as any

    expect(afterDeletion.treatment).toEqual([{ provider: 'Dr. Alvarez', treatment: 'Physical therapy' }])
  })

  it('dates a derived entry by its date of service, not the date of birth printed first', () => {
    const record = {
      id: 'file-ed',
      originalName: '04-emergency-department-record.pdf',
      category: 'medical_records',
      ocrText:
        'Emergency Department Record\nPatient: Avery Example, DOB 03/02/1990\nArrival: 09/14/2026 8:05 PM\nDiagnoses\nS13.4XXA cervical strain\n\n-- 1 of 2 --\n\nPage 1 of 1\n\n-- 2 of 2 --\n',
      extractedData: [{ icdCodes: '["S13.4XXA"]', dates: '["03/02/1990","09/14/2026"]', totalAmount: 0 }],
    }
    const merged = mergeEvidenceIntoFacts({}, [record]) as any

    expect(merged.treatment[0]).toMatchObject({
      date: '2026-09-14',
      dateKind: 'admission',
      dateNeedsReview: false,
      sourceFileId: 'file-ed',
      sourceDocument: '04-emergency-department-record.pdf',
      sourcePage: 1,
      sourceQuote: 'Arrival: 09/14/2026 8:05 PM',
    })
  })

  it('leaves the entry undated and flagged when the record labels no date of service', () => {
    const record = {
      id: 'file-note',
      originalName: 'note.pdf',
      category: 'medical_records',
      ocrText: 'Clinic note. Patient DOB 03/02/1990. Seen 04/02/2026 and 03/15/2026? S13.4XXA',
      extractedData: [{ icdCodes: '["S13.4XXA"]', dates: '["03/02/1990"]', totalAmount: 0 }],
    }
    const entry = (mergeEvidenceIntoFacts({}, [record]) as any).treatment[0]

    expect(entry.date).toBeNull()
    expect(entry.dateNeedsReview).toBe(true)
    expect(entry.dateCandidates.map((c: any) => c.kind)).toContain('birth')
    expect(entry.dateCandidates.map((c: any) => c.iso)).not.toContain(undefined)
  })

  it('keeps a code the record calls pre-existing out of the accident codes the valuation reads, without dropping it', () => {
    const record = {
      id: 'file-ortho',
      originalName: 'ortho.pdf',
      category: 'medical_records',
      ocrText:
        'Office visit 10/02/2026. Assessment: cervical strain S13.4XXA. The cervical strain was caused by the collision. Pre-existing lumbar degenerative disc disease M51.36, unrelated to the collision.',
      extractedData: [{ icdCodes: '["M51.36","S13.4XXA"]', totalAmount: 0 }],
    }
    const merged = mergeEvidenceIntoFacts({}, [record]) as any

    expect(merged.clinical.icdCodes).toEqual(['S13.4XXA'])
    expect(merged.clinical.unrelatedIcdCodes).toEqual(['M51.36'])
    expect(merged.treatment[0].diagnosis).toBe('S13.4XXA')
    expect(merged.clinical.attribution.excludedConditions[0]).toMatchObject({
      condition: 'lumbar degenerative disc disease',
      reason: 'physician_unrelated',
      sourceFileId: 'file-ortho',
      sourceDocument: 'ortho.pdf',
    })
    expect(merged.clinical.attribution.relatedOpinions[0]).toMatchObject({ condition: 'cervical strain', sourceFileId: 'file-ortho' })
  })

  it('flags a record with no dates at all', () => {
    const entry = (mergeEvidenceIntoFacts({}, [medicalRecord]) as any).treatment[0]
    expect(entry).toMatchObject({ date: null, dateNeedsReview: true, dateReviewReason: 'No date of service found in the record' })
  })

  it('never dates an entry from stored dates when the record text is missing', () => {
    const entry = (mergeEvidenceIntoFacts({}, [{ ...medicalRecord, ocrText: null }]) as any).treatment[0]
    expect(entry).toMatchObject({ date: null, dateNeedsReview: true })
    expect(entry.dateCandidates).toEqual([{ iso: '2026-01-04', kind: 'unlabeled', page: null, quote: '' }])
  })

  it('returns a case to its starting point once every document is deleted', () => {
    // The row 6 scenario: upload, then delete everything, and land back where you began.
    const intake = { damages: { wage_loss: 1500, med_charges: 4000 }, treatment: [] }
    const wageDoc = {
      id: 'file-wage',
      originalName: 'wage-verification.pdf',
      category: 'wage_loss',
      ocrText: 'Employer letter. Total Lost Wages: $22,000.00.',
      extractedData: [{ totalAmount: 22000, dollarAmounts: '["22000"]' }],
    }

    const loaded = mergeEvidenceIntoFacts(intake, [medicalRecord, wageDoc]) as any
    expect(loaded.damages.wage_loss).toBe(22000)

    const emptied = mergeEvidenceIntoFacts(loaded, []) as any
    expect(emptied.damages.wage_loss).toBe(1500)
    expect(emptied.damages.med_charges).toBe(4000)
    expect(emptied.treatment).toEqual([])
  })
})
