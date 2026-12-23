import { describe, expect, it } from 'vitest'
import { CONTACT_REVEALED_STATUSES, deidentifyAssessmentForOffer } from './offer-deidentify'

const assessment = () => ({
  id: 'a1',
  claimType: 'auto',
  caseName: 'Canseco v. Rideshare Co',
  user: { id: 'u1', firstName: 'Jose', lastName: 'Canseco', email: 'jose@example.com', phone: '555-201-3344' },
  facts: JSON.stringify({
    plaintiffContext: { firstName: 'Jose', lastName: 'Canseco', email: 'jose@example.com', phone: '5552013344', preferredContactMethod: 'sms' },
    incident: {
      date: '2026-08-01',
      narrative: 'Jose Canseco was rear-ended. Call me at (555) 201-3344 or jose@example.com. JOSE was hurt.',
    },
    damages: { pain_suffering_narrative: 'Canseco cannot sleep.', med_charges: 4200 },
  }),
})

describe('deidentifyAssessmentForOffer', () => {
  it('drops claimant contact details and keeps only the account id', () => {
    const out = deidentifyAssessmentForOffer(assessment())
    expect(out.user).toEqual({ id: 'u1' })
    const facts = JSON.parse(out.facts)
    expect(facts.plaintiffContext).toEqual({})
  })

  it('withholds raw intake answers and any section not on the allowlist', () => {
    const out = deidentifyAssessmentForOffer({
      facts: {
        claimType: 'auto',
        venue: { state: 'CA', county: 'Los Angeles', city: 'Pasadena', zip: '91101' },
        intakeData: {
          contact: { email: 'jose@example.com', phone: '5552013344' },
          narrative: 'Jose here',
          incidentZip: '91101',
        },
        consents: { tos: true },
        someFutureSection: { anything: 'new' },
        plaintiffContext: { firstName: 'Jose', attorneyStatus: 'no', acceptedSettlement: 'no' },
      },
    })
    expect(out.facts).toEqual({
      claimType: 'auto',
      venue: { state: 'CA', county: 'Los Angeles' },
      plaintiffContext: { attorneyStatus: 'no', acceptedSettlement: 'no' },
    })
  })

  it('removes identity keys nested inside allowed sections but keeps provider and carrier names', () => {
    const out = deidentifyAssessmentForOffer({
      facts: {
        incident: { parties: [{ role: 'other_driver', name: 'Pat Driver', phone: '555-111-2222' }] },
        insurance: { name: 'Acme Mutual', claim_number: 'CLM-1', policyNumber: 'P-9', policy_limit: 30000 },
        treatment: [{ type: 'er', name: 'County General', provider: 'County General' }],
      },
    })
    expect(out.facts.incident).toEqual({})
    expect(out.facts.insurance).toEqual({ name: 'Acme Mutual', policy_limit: 30000 })
    expect(out.facts.treatment).toEqual([{ type: 'er', name: 'County General', provider: 'County General' }])
  })

  it('drops any person-naming or contact key and scrubs street addresses from free text', () => {
    const out = deidentifyAssessmentForOffer({
      facts: {
        insurance: { carrierName: 'Acme Mutual', adjusterName: 'A. Adjuster', adjusterEmail: 'adj@example.test', insuredParty: 'Jose' },
        liability: { fault: 'other_driver', witnessName: 'Wit Ness', witnessPhone: '5551112222' },
        incident: { narrative: 'Hit outside 4417 Canary Lane on my way home.' },
      },
    })
    expect(out.facts.insurance).toEqual({ carrierName: 'Acme Mutual' })
    expect(out.facts.liability).toEqual({ fault: 'other_driver' })
    expect(out.facts.incident.narrative).toBe('Hit outside [address] on my way home.')
  })

  it('scrubs names, phone numbers and emails from free text', () => {
    const out = deidentifyAssessmentForOffer(assessment())
    const facts = JSON.parse(out.facts)
    expect(facts.incident.narrative).toBe(
      '[Client] [Client] was rear-ended. Call me at [phone] or [email]. [Client] was hurt.',
    )
    expect(facts.damages.pain_suffering_narrative).toBe('[Client] cannot sleep.')
    expect(out.caseName).toBe('[Client] v. Rideshare Co')
  })

  it('leaves case facts that are not identity untouched', () => {
    const facts = JSON.parse(deidentifyAssessmentForOffer(assessment()).facts)
    expect(facts.incident.date).toBe('2026-08-01')
    expect(facts.damages.med_charges).toBe(4200)
  })

  it('handles object facts and a missing user', () => {
    const out = deidentifyAssessmentForOffer({ facts: { plaintiffContext: { email: 'a@b.co' } }, user: null })
    expect(out.facts).toEqual({ plaintiffContext: {} })
    expect(out.user).toBeNull()
  })

  it('drops party names given as plain strings, the shape intake stores', () => {
    const out = deidentifyAssessmentForOffer({ facts: { incident: { date: '2026-08-01', parties: ['Pat Driver', 'Wit Ness'] } } })
    expect(out.facts.incident).toEqual({ date: '2026-08-01' })
  })

  it('redacts other people named on the case from the story, not just their fields', () => {
    const out = deidentifyAssessmentForOffer({
      facts: {
        incident: {
          narrative: 'Rear-ended at a light. Witness Partia Canaryfield saw it; Canaryfield will testify. Adjuster Ada Quill called.',
          parties: ['Partia Canaryfield'],
        },
        insurance: { carrierName: 'Acme Mutual', adjusterName: 'Ada Quill' },
        liability: { witnesses: [{ name: 'Will Park', phone: '5551112222' }], notes: 'Will Park parked nearby. I will park there.' },
      },
    })
    expect(out.facts.incident).toEqual({
      narrative: 'Rear-ended at a light. Witness [Name] saw it; [Name] will testify. Adjuster [Name] called.',
    })
    expect(out.facts.insurance).toEqual({ carrierName: 'Acme Mutual' })
    expect(out.facts.liability).toEqual({ notes: '[Name] parked nearby. I will park there.' })
  })

  it('does not treat provider, carrier or medication names as people', () => {
    const out = deidentifyAssessmentForOffer({
      facts: {
        treatment: [{ type: 'er', providerName: 'County General', medicationName: 'Ibuprofen' }],
        insurance: { carrierName: 'Acme Mutual' },
        incident: { narrative: 'Taken to County General, given Ibuprofen; Acme Mutual called.' },
      },
    })
    expect(out.facts.incident.narrative).toBe('Taken to County General, given Ibuprofen; Acme Mutual called.')
  })

  it('keeps only metadata of evidence and files: no text, summaries, locations or download paths', () => {
    const out: any = deidentifyAssessmentForOffer({
      ...assessment(),
      evidenceFiles: [{
        id: 'e1', category: 'police_report', mimetype: 'application/pdf', size: 10, processingStatus: 'completed',
        originalName: 'Canseco police report.pdf', filename: 'x.pdf', filePath: '/srv/uploads/x.pdf', fileUrl: '/uploads/evidence/x.pdf',
        ocrText: 'Driver Jose Canseco 555-201-3344', aiSummary: 'Canseco hit', aiHighlights: '["Canseco"]', exifData: '{"gps":1}',
        location: '34.1,-118.1', description: 'from Jose', extractedData: [{ patientName: 'Jose Canseco' }],
      }],
      files: [{ id: 'f1', originalName: 'Jose intake.pdf', path: '/srv/f1', extractedText: 'Jose', summary: 'Jose', status: 'UPLOADED' }],
    })
    expect(out.evidenceFiles).toEqual([{ id: 'e1', category: 'police_report', mimetype: 'application/pdf', size: 10, processingStatus: 'completed', originalName: '[Client] police report.pdf' }])
    expect(out.files).toEqual([{ id: 'f1', status: 'UPLOADED', originalName: '[Client] intake.pdf' }])
  })

  it('keeps the valuation but not the input snapshot, which copies the full facts', () => {
    const out: any = deidentifyAssessmentForOffer({
      ...assessment(),
      predictions: [{ id: 'p1', modelVersion: 'v3', viability: '{"overall":0.7}', bands: '{"median":40000}', inputHash: 'h', inputSnapshot: '{"facts":{"name":"Jose Canseco"}}', explain: 'Jose Canseco had surgery' }],
    })
    expect(out.predictions).toEqual([{ id: 'p1', modelVersion: 'v3', viability: '{"overall":0.7}', bands: '{"median":40000}', explain: '[Client] [Client] had surgery' }])
  })

  it('scrubs the claimant from the stored case analysis', () => {
    const out: any = deidentifyAssessmentForOffer({ ...assessment(), chatgptAnalysis: '{"summary":"Jose Canseco, jose@example.com, was rear-ended"}' })
    expect(out.chatgptAnalysis).toBe('{"summary":"[Client] [Client], [email], was rear-ended"}')
  })

  it('reveals identity only once the case is accepted', () => {
    expect(CONTACT_REVEALED_STATUSES.has('submitted')).toBe(false)
    expect(CONTACT_REVEALED_STATUSES.has('contacted')).toBe(true)
  })
})
