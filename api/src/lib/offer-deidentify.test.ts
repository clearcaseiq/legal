import { describe, expect, it } from 'vitest'
import { CONTACT_REVEALED_STATUSES, deidentifyAssessmentForOffer, offerTextScrubber } from './offer-deidentify'

const assessment = () => ({
  id: 'a1',
  claimType: 'auto',
  venueState: 'CA',
  venueCounty: 'Los Angeles',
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

  it('withholds the narrative and every other typed answer instead of redacting it', () => {
    const facts = JSON.parse(deidentifyAssessmentForOffer(assessment()).facts)
    expect(facts.incident).toEqual({ date: '2026-08' })
    expect(facts.damages).toEqual({ med_charges: 4200 })
  })

  it('withholds names typed into structured sections, people and organisations alike', () => {
    const out = deidentifyAssessmentForOffer({
      facts: {
        incident: { parties: [{ role: 'other_driver', name: 'Pat Driver', phone: '555-111-2222' }] },
        insurance: { name: 'Acme Mutual', claim_number: 'CLM-1', policyNumber: 'P-9', policy_limit: 30000 },
        treatment: [{ type: 'er', name: 'County General', provider: 'County General' }],
        liability: { fault: 'other_driver', witnessName: 'Wit Ness', witnessPhone: '5551112222' },
      },
    })
    expect(out.facts.incident).toEqual({})
    expect(out.facts.insurance).toEqual({ policy_limit: 30000 })
    expect(out.facts.treatment).toEqual([{ type: 'er' }])
    expect(out.facts.liability).toEqual({ fault: 'other_driver' })
  })

  it('replaces the case name, which names the parties, with a description of the case', () => {
    expect(deidentifyAssessmentForOffer(assessment()).caseName).toBe('Auto · Los Angeles County, CA')
    expect(deidentifyAssessmentForOffer({ ...assessment(), caseName: null }).caseName).toBeNull()
  })

  it('handles object facts and a missing user', () => {
    const out = deidentifyAssessmentForOffer({ facts: { plaintiffContext: { email: 'a@b.co' } }, user: null })
    expect(out.facts).toEqual({ plaintiffContext: {} })
    expect(out.user).toBeNull()
  })

  it('drops party names given as plain strings, the shape intake stores', () => {
    const out = deidentifyAssessmentForOffer({ facts: { incident: { date: '2026-08-01', parties: ['Pat Driver', 'Wit Ness'] } } })
    expect(out.facts.incident).toEqual({ date: '2026-08' })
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
    expect(out.evidenceFiles).toEqual([{ id: 'e1', category: 'police_report', mimetype: 'application/pdf', size: 10, processingStatus: 'completed', originalName: 'police_report.pdf' }])
    expect(out.files).toEqual([{ id: 'f1', status: 'UPLOADED', originalName: 'document.pdf' }])
  })

  it('keeps the valuation but not the input snapshot, which copies the full facts', () => {
    const out: any = deidentifyAssessmentForOffer({
      ...assessment(),
      predictions: [{ id: 'p1', modelVersion: 'v3', viability: '{"overall":0.7}', bands: '{"median":40000}', inputHash: 'h', inputSnapshot: '{"facts":{"name":"Jose Canseco"}}', explain: 'Jose Canseco had surgery' }],
    })
    expect(out.predictions).toEqual([{ id: 'p1', modelVersion: 'v3', viability: '{"overall":0.7}', bands: '{"median":40000}', explain: '{}' }])
  })

  it('keeps only the numbers of the stored case analysis', () => {
    const out: any = deidentifyAssessmentForOffer({
      ...assessment(),
      chatgptAnalysis: '{"analysis":{"summary":"Jose Canseco, jose@example.com, was rear-ended","caseStrength":{"overall":61}}}',
    })
    expect(JSON.parse(out.chatgptAnalysis)).toEqual({ analysis: { caseStrength: { overall: 61 } } })
    expect(deidentifyAssessmentForOffer({ ...assessment(), chatgptAnalysis: 'not json' }).chatgptAnalysis).toBeNull()
  })

  it('attaches a summary built from the structured answers', () => {
    const out: any = deidentifyAssessmentForOffer(assessment())
    expect(out.prePurchaseSummary.headline).toBe('Auto · Los Angeles County, CA')
    expect(JSON.stringify(out.prePurchaseSummary)).not.toMatch(/canseco|jose|201-3344/i)
  })

  it('reveals identity only once the case is accepted', () => {
    expect(CONTACT_REVEALED_STATUSES.has('submitted')).toBe(false)
    expect(CONTACT_REVEALED_STATUSES.has('contacted')).toBe(true)
  })
})

describe('offerTextScrubber (second line of defence for any text that still reaches an offer)', () => {
  it('scrubs the claimant, contact details and street addresses', () => {
    const scrub = offerTextScrubber(assessment())
    expect(scrub('Jose Canseco was rear-ended. Call me at (555) 201-3344 or jose@example.com. JOSE was hurt.')).toBe(
      '[Client] [Client] was rear-ended. Call me at [phone] or [email]. [Client] was hurt.',
    )
    expect(scrub('Hit outside 4417 Canary Lane on my way home.')).toBe('Hit outside [address] on my way home.')
  })

  it('redacts other people recorded on the case, whole or by surname, only where capitalised', () => {
    const scrub = offerTextScrubber({
      facts: {
        incident: { parties: ['Partia Canaryfield'] },
        insurance: { adjusterName: 'Ada Quill' },
        liability: { witnesses: [{ name: 'Will Park' }] },
      },
    })
    expect(scrub('Witness Partia Canaryfield saw it; Canaryfield will testify. Adjuster Ada Quill called.')).toBe(
      'Witness [Name] saw it; [Name] will testify. Adjuster [Name] called.',
    )
    expect(scrub('Will Park parked nearby. I will park there.')).toBe('[Name] parked nearby. I will park there.')
  })

  it('does not treat provider, carrier or medication names as people', () => {
    const scrub = offerTextScrubber({
      facts: { treatment: [{ type: 'er', providerName: 'County General', medicationName: 'Ibuprofen' }], insurance: { carrierName: 'Acme Mutual' } },
    })
    expect(scrub('Taken to County General, given Ibuprofen; Acme Mutual called.')).toBe('Taken to County General, given Ibuprofen; Acme Mutual called.')
  })
})
