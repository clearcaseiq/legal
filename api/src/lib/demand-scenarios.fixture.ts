/**
 * Fictional evidence briefs and source pages for the demand-quality regression
 * tests: a straightforward collision, disputed liability, a pre-existing
 * condition, a surgical case and a file with too little evidence. Names,
 * providers and wording differ from any real or demo case on purpose, so a fix
 * that only works for one case's wording fails here.
 */
import { EMPTY_BRIEF, type BriefFact, type BriefSourcePage, type EvidenceBrief } from './demand-evidence-brief'

export const fact = (id: string, over: Partial<BriefFact>): BriefFact => ({
  id,
  kind: 'official_finding',
  assertionType: 'documented_observation',
  standing: 'official_record',
  attribution: 'Officer K. Sample',
  date: null,
  text: '',
  quote: '',
  fileId: 'f-police',
  fileName: 'police.pdf',
  category: 'police_report',
  page: 1,
  exhibit: 1,
  verification: { quoteOnPage: true, numbersConsistent: true, polarityConsistent: true, semantic: 'supported' },
  status: 'verified',
  review: 'not_attorney_reviewed',
  conflicts: [],
  ...over,
})

const med = (id: string, fileId: string, exhibit: number, over: Partial<BriefFact>): BriefFact =>
  fact(id, { standing: 'treating_provider', category: 'medical_records', fileId, fileName: `${fileId}.pdf`, exhibit, attribution: 'treating provider record', ...over })

export const briefOf = (facts: BriefFact[], over: Partial<EvidenceBrief> = {}): EvidenceBrief => ({ ...EMPTY_BRIEF, semanticCheck: 'ok', facts, ...over })

export const page = (fileId: string, category: BriefSourcePage['category'], text: string, p: number | null = 1): BriefSourcePage => ({
  fileId,
  fileName: `${fileId}.pdf`,
  category,
  page: p,
  text,
})

// ---------------------------------------------------------------------------
// Straightforward: side-street driver runs a stop sign; carrier accepts.
// Two providers: a chiropractor who discharges first, an orthopedist who
// sees the client last and ends care.
// ---------------------------------------------------------------------------
export const straightforward = {
  visits: [
    { provider: 'Lakeside Urgent Care', date: '2026-04-02', visitType: 'er', sourceFileId: 'f-uc' },
    { provider: 'Northgate Chiropractic', date: '2026-04-06', visitType: 'initial_eval', sourceFileId: 'f-chiro' },
    { provider: 'Northgate Chiropractic', date: '2026-05-04', visitType: 'follow_up', sourceFileId: 'f-chiro' },
    { provider: 'Northgate Chiropractic', date: '2026-05-29', visitType: 'follow_up', sourceFileId: 'f-chiro' },
    { provider: 'Bayview Orthopedics', date: '2026-05-12', visitType: 'initial_eval', sourceFileId: 'f-ortho' },
    { provider: 'Bayview Orthopedics', date: '2026-06-16', visitType: 'follow_up', sourceFileId: 'f-ortho' },
  ],
  brief: briefOf([
    fact('F1', { text: 'The officer recorded that Unit 2 entered the intersection against the stop sign and struck the side of Unit 1.', quote: 'Unit 2 failed to stop at the posted stop sign and struck the left side of Unit 1', date: '2026-04-02', favors: 'claimant' }),
    fact('F2', { kind: 'citation', text: 'The officer cited Unit 2 for failing to stop at a stop sign.', quote: 'Citation: Unit 2, CVC 22450(a)', date: '2026-04-02', favors: 'claimant' }),
    fact('F3', { kind: 'defendant_admission', assertionType: 'admission', standing: 'admission', attribution: 'Unit 2', text: 'Unit 2 told the officer that the driver did not see the stop sign.', quote: 'Unit 2 stated: "I never saw the stop sign, the tree was in the way."', date: '2026-04-02', favors: 'claimant' }),
    fact('F4', { kind: 'witness_account', assertionType: 'witness_testimony', standing: 'independent_witness', attribution: 'W1 Pat Onlooker', text: 'Pat Onlooker stated that Unit 2 did not appear to slow down before the stop sign.', quote: 'W1 Pat Onlooker: Unit 2 did not appear to slow down before the stop sign', date: '2026-04-02', favors: 'claimant' }),
    fact('F5', { kind: 'carrier_position', assertionType: 'admission', standing: 'carrier_record', attribution: 'carrier correspondence', category: 'insurance_letters', fileId: 'f-carrier', exhibit: null, text: 'The carrier accepted liability for the collision.', quote: 'We have accepted liability on behalf of our insured.', date: '2026-04-30', favors: 'claimant' }),
    med('F6', 'f-uc', 3, { kind: 'diagnosis', assertionType: 'professional_opinion', text: 'Urgent care diagnosed a lumbar strain.', quote: 'Assessment: lumbar strain', date: '2026-04-02' }),
    med('F7', 'f-chiro', 4, { kind: 'clinical_measure', text: 'The client reported low back pain 6/10.', quote: 'Low back pain 6/10', date: '2026-04-06' }),
    med('F8', 'f-chiro', 4, { kind: 'clinical_measure', text: 'Lumbar flexion measured 40 degrees.', quote: 'Lumbar flexion 40 degrees (normal 60)', date: '2026-04-06' }),
    med('F9', 'f-chiro', 4, { kind: 'treatment', text: 'The chiropractor began a plan of care of spinal manipulation twice weekly.', quote: 'Plan of care: spinal manipulation twice weekly for 8 weeks', date: '2026-04-06' }),
    med('F10', 'f-ortho', 5, { kind: 'milestone', text: 'The client developed new numbness in the left foot.', quote: 'New intermittent numbness in the left foot over the past week', date: '2026-05-12' }),
    med('F11', 'f-ortho', 5, { kind: 'treatment', text: 'The orthopedist ordered a lumbar MRI.', quote: 'Plan: MRI lumbar spine without contrast', date: '2026-05-12' }),
    med('F12', 'f-chiro', 4, { kind: 'clinical_measure', text: 'Lumbar flexion measured 58 degrees.', quote: 'Lumbar flexion 58 degrees', date: '2026-05-29' }),
    med('F13', 'f-chiro', 4, { kind: 'discharge', text: 'The chiropractor discharged the client to a home program with goals met.', quote: 'Goals met. Discharged to home program.', date: '2026-05-29' }),
    med('F14', 'f-ortho', 5, { kind: 'milestone', text: 'The numbness had resolved by 06/01/2026.', quote: 'Numbness resolved by 06/01/2026.', date: '2026-06-01' }),
    med('F15', 'f-ortho', 5, { kind: 'discharge', text: 'The orthopedist discharged the client from care with no further treatment anticipated.', quote: 'Discharged from care; no further treatment anticipated.', date: '2026-06-16' }),
    med('F16', 'f-ortho', 5, { kind: 'causation_opinion', assertionType: 'professional_opinion', text: 'The orthopedist opined that the lumbar strain was caused by the collision.', quote: 'Within reasonable medical probability the lumbar strain was caused by the 04/02/2026 collision.', date: '2026-06-16' }),
    fact('F17', { kind: 'client_reported_impact', assertionType: 'allegation', standing: 'client_reported', category: 'client_journal', fileId: 'f-journal', exhibit: 7, attribution: 'reported by the client', text: 'The client recorded being unable to pick up a toddler.', quote: 'Could not pick up my daughter today.', date: '2026-04-08' }),
    fact('F18', { kind: 'wage_calculation', standing: 'employer_record', category: 'wage_verification', fileId: 'f-wages', exhibit: 8, attribution: 'employer record', text: 'The employer recorded 40 hours lost at $30.00 per hour, totaling $1,200.00.', quote: 'Total lost: 40 hours x $30.00 = $1,200.00', date: null }),
  ]),
  pages: [
    page(
      'f-police',
      'police_report',
      'Collision Report. Location: Elm Street at 5th Avenue. Unit 1: Sam Claimant-Test. Unit 2: Lee Defendant-Test. Narrative: Unit 2 failed to stop at the posted stop sign and struck the left side of Unit 1. Unit 2 stated: "I never saw the stop sign, the tree was in the way." Unit 1 stated: "He came out of nowhere." W1 Pat Onlooker: Unit 2 did not appear to slow down before the stop sign. Party at fault: Unit 2. Citation: Unit 2, CVC 22450(a)',
    ),
    page('f-carrier', 'insurance_letters', 'Re: Claim 55-TEST. We have accepted liability on behalf of our insured. Please forward the medical specials.'),
    page('f-chiro', 'medical_records', 'Initial evaluation 04/06/2026. Low back pain 6/10. Lumbar flexion 40 degrees (normal 60). Oswestry Disability Index 42%. Plan of care: spinal manipulation twice weekly for 8 weeks. Discharge 05/29/2026: Lumbar flexion 58 degrees. Oswestry Disability Index 12%. Goals met. Discharged to home program.'),
  ],
}

// ---------------------------------------------------------------------------
// Disputed liability: both drivers claim the green; carrier refuses.
// ---------------------------------------------------------------------------
export const disputed = {
  brief: briefOf([
    fact('F1', { text: 'The officer recorded that the signal phase could not be determined.', quote: 'Signal phase at the time of the collision could not be determined', favors: 'neutral' }),
    fact('F2', { kind: 'witness_account', assertionType: 'witness_testimony', standing: 'independent_witness', attribution: 'W1', text: 'W1 stated that the northbound light was green.', quote: 'W1 stated the northbound signal was green', favors: 'claimant' }),
    fact('F3', { kind: 'witness_account', assertionType: 'witness_testimony', standing: 'independent_witness', attribution: 'W2', text: 'W2 stated that Vehicle 2 may have had an arrow but was not sure.', quote: 'W2 stated Vehicle 2 may have had an arrow but was not sure', favors: 'defendant' }),
    fact('F4', { kind: 'carrier_position', assertionType: 'admission', standing: 'carrier_record', category: 'insurance_letters', fileId: 'f-carrier', exhibit: null, text: 'The carrier declined to accept liability.', quote: 'We are not in a position to accept liability at this time', date: '2026-06-02', favors: 'defendant' }),
  ]),
  pages: [
    page('f-police', 'police_report', 'Driver 1 stated: "My light was green." Driver 2 stated: "I had a green arrow." Signal phase at the time of the collision could not be determined. No citation issued. Party at fault: Undetermined.'),
    page('f-carrier', 'insurance_letters', 'Our insured reports a protected green arrow. We are not in a position to accept liability at this time.'),
  ],
}

// ---------------------------------------------------------------------------
// Pre-existing condition: prior degenerative disease, aggravation opinion.
// ---------------------------------------------------------------------------
export const preexisting = {
  brief: briefOf([
    med('F1', 'f-ortho', 2, { kind: 'incidental_finding', text: 'The MRI showed multilevel degenerative disc disease predating the collision.', quote: 'Multilevel degenerative disc disease, chronic in appearance', related: false, date: '2026-03-10' }),
    med('F2', 'f-ortho', 2, { kind: 'causation_opinion', assertionType: 'professional_opinion', text: 'The orthopedist opined that the collision aggravated the pre-existing degenerative condition.', quote: 'The collision more likely than not aggravated her pre-existing degenerative disc disease', date: '2026-03-10' }),
    med('F3', 'f-ortho', 2, { kind: 'prognosis', text: 'The orthopedist recommended a lumbar epidural steroid injection.', quote: 'Recommend L4-5 epidural steroid injection', date: '2026-04-20' }),
  ]),
  visits: [
    { provider: 'Harbor Spine Group', date: '2026-03-10', visitType: 'initial_eval', sourceFileId: 'f-ortho' },
    { provider: 'Harbor Spine Group', date: '2026-04-20', visitType: 'follow_up', sourceFileId: 'f-ortho' },
  ],
  pages: [page('f-ortho', 'medical_records', 'Prior treatment for low back pain in 2023. Multilevel degenerative disc disease, chronic in appearance. The collision more likely than not aggravated her pre-existing degenerative disc disease. Recommend L4-5 epidural steroid injection.')],
}

// ---------------------------------------------------------------------------
// Surgery: hospital discharge after ORIF is not the end of care; MMI later.
// ---------------------------------------------------------------------------
export const surgery = {
  visits: [
    { provider: 'Mercy General Hospital', date: '2026-02-01', visitType: 'er', sourceFileId: 'f-hosp' },
    { provider: 'Mercy General Hospital', date: '2026-02-02', visitType: 'surgery', sourceFileId: 'f-hosp' },
    { provider: 'Coastal Orthopaedics', date: '2026-02-16', visitType: 'follow_up', sourceFileId: 'f-ortho' },
    { provider: 'Coastal Orthopaedics', date: '2026-07-20', visitType: 'follow_up', sourceFileId: 'f-ortho' },
  ],
  brief: briefOf([
    med('F1', 'f-hosp', 2, { kind: 'treatment', text: 'The surgeon performed an open reduction and internal fixation of the right ankle.', quote: 'Procedure performed: ORIF right trimalleolar fracture', date: '2026-02-02' }),
    med('F2', 'f-hosp', 2, { kind: 'discharge', text: 'The client was discharged from the hospital to home.', quote: 'Discharged from hospital to home in stable condition', date: '2026-02-04' }),
    med('F3', 'f-ortho', 3, { kind: 'prognosis', text: 'The orthopedist found the client at maximum medical improvement.', quote: 'Patient has reached maximum medical improvement', date: '2026-07-20' }),
    med('F4', 'f-ortho', 3, { kind: 'prognosis', text: 'The orthopedist recommended future hardware removal.', quote: 'Recommend future removal of hardware', date: '2026-07-20' }),
  ]),
}

// ---------------------------------------------------------------------------
// Insufficient evidence: an urgent-care note and nothing else.
// ---------------------------------------------------------------------------
export const insufficient = {
  visits: [{ provider: 'Valley Urgent Care', date: '2026-08-03', visitType: 'er', sourceFileId: 'f-uc' }],
  brief: briefOf([med('F1', 'f-uc', 1, { kind: 'diagnosis', assertionType: 'professional_opinion', text: 'Urgent care diagnosed a neck strain.', quote: 'Dx: neck strain', date: '2026-08-03' })]),
  pages: [page('f-uc', 'medical_records', 'Valley Urgent Care 08/03/2026. Neck pain after a car accident. Dx: neck strain. Follow up as needed.')],
}
