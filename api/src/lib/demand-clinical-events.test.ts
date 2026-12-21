import { describe, expect, it } from 'vitest'
import { classifyClinicalEvents, type ClinicalEventType } from './demand-clinical-events'
import { briefOf, fact, insufficient, preexisting, straightforward, surgery } from './demand-scenarios.fixture'

const types = (t: ReturnType<typeof classifyClinicalEvents>, type: ClinicalEventType) => t.events.filter((e) => e.type === type)

describe('classifyClinicalEvents', () => {
  it('tells a provider discharge from the final discharge from care', () => {
    const t = classifyClinicalEvents({ facts: straightforward.brief.facts, visits: straightforward.visits })
    expect(types(t, 'provider_discharge').map((e) => [e.factId, e.provider, e.date])).toEqual([['F13', 'Northgate Chiropractic', '2026-05-29']])
    expect(t.finalDischarge).toMatchObject({ factId: 'F15', provider: 'Bayview Orthopedics', date: '2026-06-16' })
    expect(t.lastDateOfService).toBe('2026-06-16')
  })

  it('dates a symptom resolution by the date the record gives, with its qualifier', () => {
    const t = classifyClinicalEvents({ facts: straightforward.brief.facts, visits: straightforward.visits })
    expect(types(t, 'symptom_onset').map((e) => e.factId)).toEqual(['F10'])
    expect(types(t, 'symptom_resolution')).toEqual([expect.objectContaining({ factId: 'F14', date: '2026-06-01', dateQualifier: 'by' })])
  })

  it('separates treatment initiation, imaging ordered and dates of service', () => {
    const t = classifyClinicalEvents({ facts: straightforward.brief.facts, visits: straightforward.visits })
    expect(types(t, 'treatment_initiation').map((e) => e.factId)).toContain('F9')
    expect(types(t, 'diagnostic_imaging')).toEqual([expect.objectContaining({ factId: 'F11', status: 'ordered' })])
    expect(types(t, 'date_of_service')).toHaveLength(straightforward.visits.length)
  })

  it('never calls a hospital discharge after surgery the end of care', () => {
    const t = classifyClinicalEvents({ facts: surgery.brief.facts, visits: surgery.visits })
    expect(t.finalDischarge).toBeNull()
    expect(types(t, 'provider_discharge').map((e) => e.factId)).toEqual(['F2'])
    expect(types(t, 'maximum_medical_improvement').map((e) => e.factId)).toEqual(['F3'])
    expect(types(t, 'future_treatment').map((e) => e.factId)).toEqual(['F4'])
    expect(types(t, 'treatment_completion').map((e) => e.factId)).not.toContain('F1')
  })

  it('reads recommended care as future treatment, not as care given', () => {
    const t = classifyClinicalEvents({ facts: preexisting.brief.facts, visits: preexisting.visits })
    expect(types(t, 'future_treatment')).toEqual([expect.objectContaining({ factId: 'F3', status: 'recommended' })])
    expect(t.finalDischarge).toBeNull()
  })

  it('does not treat "no further treatment anticipated" as future treatment', () => {
    const t = classifyClinicalEvents({ facts: straightforward.brief.facts, visits: straightforward.visits })
    expect(types(t, 'future_treatment')).toEqual([])
  })

  it('finds no discharge where the records document none', () => {
    const t = classifyClinicalEvents({ facts: insufficient.brief.facts, visits: insufficient.visits })
    expect(t.finalDischarge).toBeNull()
    expect(types(t, 'provider_discharge')).toEqual([])
    expect(types(t, 'date_of_service')).toHaveLength(1)
  })

  it('does not end care at a discharge another provider treats after', () => {
    const facts = [fact('F1', { kind: 'discharge', standing: 'treating_provider', category: 'medical_records', fileId: 'f-pt', exhibit: 2, text: 'Discharged from care.', quote: 'Discharged from care with home program', date: '2026-03-01' })]
    const t = classifyClinicalEvents({
      facts: briefOf(facts).facts,
      visits: [
        { provider: 'Pine PT', date: '2026-03-01', visitType: 'follow_up', sourceFileId: 'f-pt' },
        { provider: 'Pine Pain Clinic', date: '2026-04-15', visitType: 'follow_up', sourceFileId: 'f-pain' },
      ],
    })
    expect(t.finalDischarge).toBeNull()
    expect(types(t, 'provider_discharge')).toEqual([expect.objectContaining({ factId: 'F1', provider: 'Pine PT' })])
  })
})
