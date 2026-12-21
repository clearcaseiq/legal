import { beforeEach, describe, expect, it, vi } from 'vitest'

const llm = vi.hoisted(() => ({ responders: [] as Array<(prompt: string) => unknown>, prompts: [] as string[] }))

vi.mock('./llm-client', () => ({
  resolveLlmDemandCandidates: () => [{ provider: 'openai', model: 'test-model', client: {} }],
  llmChatCompleteWithFallback: async ({ run }: any) => {
    const client = {
      chat: {
        completions: {
          create: async (req: any) => {
            const prompt = req.messages[1].content as string
            llm.prompts.push(prompt)
            const next = llm.responders.shift()
            if (!next) throw new Error('upstream down')
            return { choices: [{ message: { content: JSON.stringify(next(prompt)) } }], usage: { prompt_tokens: 100, completion_tokens: 50 } }
          },
        },
      },
    }
    return { result: await run({ client, model: 'test-model' }), resolved: { model: 'test-model' }, attempted: [] }
  },
}))
vi.mock('./llm-subject', () => ({ loadLlmSubject: async () => ({}) }))
vi.mock('./ai-run', () => ({ recordAiRun: () => undefined }))

import { draftFromBrief, renderBriefCitations, type BriefDraftContext } from './demand-brief-draft'
import { EMPTY_BRIEF, type BriefFact, type EvidenceBrief } from './demand-evidence-brief'

const fact = (id: string, over: Partial<BriefFact>): BriefFact => ({
  id,
  kind: 'official_finding',
  assertionType: 'documented_observation',
  standing: 'official_record',
  attribution: 'Officer J. Placeholder',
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

const medicalFact = (id: string, over: Partial<BriefFact>) =>
  fact(id, { standing: 'treating_provider', assertionType: 'professional_opinion', fileId: 'f-er', category: 'medical_records', exhibit: 2, attribution: 'Riley Example, MD', ...over })

const brief: EvidenceBrief = {
  ...EMPTY_BRIEF,
  semanticCheck: 'ok',
  facts: [
    fact('F1', { text: 'The officer recorded that V2 struck the rear of V1 while V1 was stopped.', quote: 'V2 struck the rear of V1, which was stopped for the red signal' }),
    fact('F2', { kind: 'citation', text: 'Driver 2 was cited for following too closely.', quote: 'Citation issued to Driver 2 for VC 21703' }),
    medicalFact('F3', { kind: 'diagnosis', date: '2026-09-14', text: 'The emergency physician diagnosed a cervical strain.', quote: 'Assessment: cervical strain' }),
    medicalFact('F4', { kind: 'clinical_measure', date: '2026-09-14', text: 'Pain was recorded at 7/10.', quote: 'Pain 7/10' }),
    fact('F5', {
      kind: 'client_reported_impact',
      assertionType: 'allegation',
      standing: 'client_reported',
      text: 'The client recorded sleeping no more than four hours.',
      quote: 'Could not sleep more than four hours',
      fileId: 'f-journal',
      category: 'client_journal',
      exhibit: 3,
    }),
  ],
}

const ctx: BriefDraftContext = {
  assessmentId: 'a1',
  clientName: 'Avery Synthetic-Demo',
  defendantName: 'Driver 2',
  carrierName: 'Example Mutual',
  claimType: 'auto',
  incidentDate: '2026-09-14',
  caseFigures: [],
}

const LIABILITY =
  'The investigating officer recorded that the insured\u2019s vehicle struck the rear of our client\u2019s vehicle while it was stopped [F1]. The officer cited the insured for following too closely [F2]. A driver who strikes a stopped vehicle from behind has failed to keep a safe distance.'
const INVENTED = 'The insured had been drinking before the collision.'
const LEANING = 'This alone establishes fault.'
const SECTIONS = {
  facts: 'The investigating officer recorded that the insured\u2019s vehicle struck the rear of our client\u2019s vehicle while it was stopped [F1]. The officer cited the insured for following too closely [F2].',
  liability: `${LIABILITY} ${INVENTED} ${LEANING}`,
  medical: 'At the emergency department the treating physician diagnosed a cervical strain [F3] and recorded pain at 7/10 [F4]. The record documents the injury our client sustained that day [F3].',
  impact: 'Our client recorded in a journal being unable to sleep more than four hours a night after the collision [F5]. That disruption is part of the harm this claim compensates.',
  valuation: 'The officer\u2019s findings and the citation place fault on the insured [F1][F2]. The emergency physician diagnosed a cervical strain [F3]. These documented facts support full compensation for our client.',
}

/** The independent check, played by a reader who rejects any sentence containing one of `bad`. */
const checker = (bad: string[]) => (prompt: string) => ({
  results: [...prompt.matchAll(/<sentence id="(S\d+)"[^>]*>([^<]*)<\/sentence>/g)].map(([, id, s]) =>
    bad.some((b) => s.includes(b)) ? { id, verdict: 'unsupported', problem: 'unsupported_fact', reason: 'No fact says this.' } : { id, verdict: 'supported', problem: null, reason: 'ok' },
  ),
})

beforeEach(() => {
  llm.responders.length = 0
  llm.prompts.length = 0
})

describe('drafting from the brief, end to end', () => {
  it('sends a section the independent check rejects back once, then strikes what still fails and what leans on it', async () => {
    llm.responders.push(() => SECTIONS, checker(['drinking']), () => ({ liability: SECTIONS.liability }), checker(['drinking']))
    const { draft, metrics } = await draftFromBrief(brief, ctx)
    expect(metrics.calls).toBe(4)
    expect(metrics.stages?.map((s) => s.stage)).toEqual(['draft', 'verify', 'revise', 'verify_revision'])
    expect(llm.prompts[2]).toContain(`The sentence was: ${JSON.stringify(INVENTED)}`)
    expect(draft.status).toEqual({ facts: 'drafted', liability: 'partial', medical: 'drafted', impact: 'drafted', valuation: 'drafted' })
    expect(draft.sections.liability).toBe(renderBriefCitations(LIABILITY, brief))
    expect(draft.struck).toEqual([
      { section: 'liability', sentence: INVENTED, reason: 'unsupported fact: No fact says this.', by: 'verifier' },
      { section: 'liability', sentence: LEANING, reason: 'depends on a struck sentence', by: 'coherence' },
    ])
    expect(draft.omittedMaterial).toEqual([])
  })

  it('keeps a revision that passes both checks', async () => {
    llm.responders.push(() => SECTIONS, checker(['drinking']), () => ({ liability: LIABILITY }), checker([]))
    const { draft } = await draftFromBrief(brief, ctx)
    expect(draft.status?.liability).toBe('revised')
    expect(draft.revised).toEqual(['liability'])
    expect(draft.struck).toEqual([])
  })

  it('treats a sentence the check gave no verdict on as unverified', async () => {
    llm.responders.push(() => SECTIONS, () => ({ results: [] }), () => ({}), () => ({ results: [] }))
    const { draft } = await draftFromBrief(brief, ctx)
    expect(draft.status).toEqual({ facts: 'model_failure', liability: 'model_failure', medical: 'model_failure', impact: 'model_failure', valuation: 'model_failure' })
    expect(draft.sections).toEqual({})
    expect(draft.rejected.some((r) => r.reason === 'the independent check returned no verdict')).toBe(true)
  })

  it('never asks for a section with no evidence, and tells a gap in the file from a model failure', async () => {
    const noImpact: EvidenceBrief = { ...brief, facts: brief.facts.filter((f) => f.id !== 'F5') }
    const { draft, metrics } = await draftFromBrief(noImpact, ctx)
    expect(metrics.status).toBe('error')
    expect(draft.status).toEqual({ impact: 'insufficient_evidence', facts: 'model_failure', liability: 'model_failure', medical: 'model_failure', valuation: 'model_failure' })
    expect(llm.prompts).toHaveLength(1)
    expect(llm.prompts[0]).not.toContain('"impact": Human Impact')
    expect(draft.omittedMaterial?.map((f) => f.id)).toEqual(['F1', 'F2', 'F3'])
  })

  it('leaves liability to the attorney and does not ask the model for it', async () => {
    llm.responders.push(() => SECTIONS, checker([]))
    const { draft } = await draftFromBrief(brief, { ...ctx, attorneyLiabilityTheory: 'The insured followed too closely.' })
    expect(draft.status?.liability).toBe('attorney_theory')
    expect(llm.prompts[0]).not.toContain('"liability": "..."')
    expect(draft.sections.liability).toBeUndefined()
  })
})
