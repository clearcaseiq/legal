import { afterEach, describe, expect, it, vi } from 'vitest'
import { CASE_AI_CHAT_ENDPOINT, CASE_AI_CONSENT_TYPE, CASE_AI_POLICY_VERSION, createCaseAiGateway, isCaseAiProcessingAllowed } from './case-ai-gateway'

const now = Date.parse('2026-12-30T12:00:00Z')
const grant = {
  tenantId: 'private-tenant-A',
  project: 'proj_private_reviewed',
  purpose: 'rose_wording',
  policyVersion: CASE_AI_POLICY_VERSION,
  classification: 'minimized_case_facts',
  endpoint: CASE_AI_CHAT_ENDPOINT,
  models: ['gpt-4o-mini', 'gpt-6.1-terra'],
  approvalRef: 'private-approval-reference',
  retention: 'zero_data_retention',
  expiresAt: '2027-01-30T12:00:00Z',
}
const request = {
  assessmentId: 'private-case-A',
  tenantId: grant.tenantId,
  purpose: 'rose_wording',
  model: 'gpt-4o-mini',
  input: { actions: [{ ref: 'r0', action: 'records', priority: 'high' }] },
} as const

function setup(overrides: Partial<Parameters<typeof createCaseAiGateway>[0]> = {}) {
  const complete = vi.fn<Parameters<typeof createCaseAiGateway>[0]['complete']>()
    .mockResolvedValue({ text: '{"items":[{"ref":"r0","style":"standard"}]}' })
  const emit = vi.fn()
  const run = createCaseAiGateway({
    now: () => now,
    isCaseAuthorized: async () => true,
    project: () => grant.project,
    grantsJson: () => JSON.stringify([grant]),
    complete,
    emit,
    ...overrides,
  })
  return { run, complete, emit }
}

const roseRequest = () => ({ ...request, input: { actions: [...request.input.actions] } })

describe('purpose-bound case AI gateway', () => {
  afterEach(() => vi.unstubAllEnvs())
  it('sends only static instructions and approved structured codes; scopes the provider call separately', async () => {
    const { run, complete, emit } = setup()
    complete.mockResolvedValue({
      text: '{"items":[{"ref":"r0","style":"standard"}]}', model: 'gpt-4o-mini', finishCode: 'stop',
      usage: { prompt_tokens: 80, completion_tokens: 16, prompt_tokens_details: { cached_tokens: 10 } },
    })
    expect(await run(roseRequest())).toMatchObject({ ok: true })
    const [[, outbound]] = complete.mock.calls
    expect(JSON.parse(outbound.messages[1].content)).toEqual(request.input)
    expect(outbound).toMatchObject({ store: false, max_tokens: 350, response_format: { type: 'json_schema' } })
    expect(JSON.stringify(outbound)).not.toMatch(/private-case|private-tenant|private-approval|proj_private/)
    expect(emit.mock.calls[0][0]).toMatchObject({
      status: 'ok', returnedModel: 'gpt-4o-mini',
      usage: { inputTokens: 80, outputTokens: 16, cachedInputTokens: 10 },
    })
    expect(JSON.stringify(emit.mock.calls)).not.toMatch(/private-|standard|records/)
  })

  it('uses the modern registry parameters without switching configured models', async () => {
    const { run, complete } = setup()
    expect(await run({ ...roseRequest(), model: 'gpt-6.1-terra' })).toMatchObject({ ok: true })
    const [[, outbound]] = complete.mock.calls
    expect(outbound).toMatchObject({ model: 'gpt-6.1-terra', max_completion_tokens: 350, reasoning_effort: 'none' })
    expect(outbound).not.toHaveProperty('max_tokens')
  })

  it.each([
    'narrative', 'documentSummary', 'medicalFacility', 'defendant', 'claimNumber', 'adjuster',
    'insuranceLimits', 'exactDate', 'valuation', 'ocrText', 'diagnosis',
  ])('fails closed when a payload contains the prohibited %s field', async (field) => {
    const { run, complete } = setup()
    const input = { ...roseRequest().input, [field]: 'synthetic context marker' }
    expect(await run({ ...roseRequest(), input })).toEqual({ ok: false, reason: 'invalid_input' })
    expect(complete).not.toHaveBeenCalled()
  })

  it('accepts only request-local planning references and fixed evidence categories', async () => {
    const { run, complete } = setup({ grantsJson: () => JSON.stringify([{ ...grant, purpose: 'workflow_planning' }]) })
    const inputs = [
      { choices: [{ stepRef: 'S1', sourceRefs: ['missing_scene_photos'] as ['missing_scene_photos'] }] },
      { choices: [{ stepRef: 'private-workflow-id', sourceRefs: ['missing_scene_photos'] as ['missing_scene_photos'] }] },
    ]
    await run({ ...roseRequest(), purpose: 'workflow_planning', input: inputs[0] })
    expect(await run({ ...roseRequest(), purpose: 'workflow_planning', input: inputs[1] }))
      .toEqual({ ok: false, reason: 'invalid_input' })
    expect(complete).toHaveBeenCalledTimes(1)
    expect(JSON.parse(complete.mock.calls[0][1].messages[1].content)).toEqual(inputs[0])
  })

  it.each([
    [], [grant, grant], [{ ...grant, expiresAt: '2026-12-30T12:00:00Z' }],
    [{ ...grant, project: 'proj_other' }], [{ ...grant, tenantId: 'other-tenant' }],
    [{ ...grant, purpose: 'workflow_planning' }], [{ ...grant, models: ['gpt-4o'] }],
  ].map((grants) => [grants] as const))('denies a missing, mismatched, expired, or ambiguous processing grant %#', async (grants) => {
    const { run, complete } = setup({ grantsJson: () => JSON.stringify(grants) })
    expect(await run(roseRequest())).toEqual({ ok: false, reason: 'not_authorized' })
    expect(complete).not.toHaveBeenCalled()
  })

  it('denies egress on revoked or unavailable case authorization', async () => {
    for (const isCaseAuthorized of [async () => false, async () => { throw new Error('synthetic unavailable') }]) {
      const { run, complete } = setup({ isCaseAuthorized })
      expect(await run(roseRequest())).toEqual({ ok: false, reason: 'not_authorized' })
      expect(complete).not.toHaveBeenCalled()
    }
  })

  it('does not retry or log raw provider errors', async () => {
    const { run, complete, emit } = setup()
    complete.mockRejectedValue(new Error('synthetic sensitive provider text'))
    expect(await run(roseRequest())).toEqual({ ok: false, reason: 'unavailable' })
    expect(complete).toHaveBeenCalledTimes(1)
    expect(emit).toHaveBeenCalledTimes(1)
    expect(emit.mock.calls[0][0]).toMatchObject({ fallbackCode: 'provider_error' })
    expect(JSON.stringify(emit.mock.calls)).not.toContain('synthetic sensitive')
  })

  it('requires the newest dedicated case approval and refuses reuse after revocation', async () => {
    const expiresAt = new Date(Date.now() + 60_000)
    vi.stubEnv('CASE_AI_OPENAI_API_KEY', 'not-an-api-key-unit-test')
    vi.stubEnv('CASE_AI_OPENAI_PROJECT', grant.project)
    vi.stubEnv('CASE_AI_PROCESSING_GRANTS', JSON.stringify([{ ...grant, expiresAt: expiresAt.toISOString() }]))
    const approval = {
      version: CASE_AI_POLICY_VERSION, granted: true, grantedAt: new Date(Date.now() - 1000),
      revokedAt: null, expiresAt,
      metadata: JSON.stringify({ tenantId: grant.tenantId, project: grant.project, purposes: ['rose_wording'], approvalRef: grant.approvalRef }),
    }
    const findFirst = vi.fn().mockResolvedValueOnce(approval).mockResolvedValueOnce({ ...approval, revokedAt: new Date() })
    const db = {
      caseWorkflow: { findUnique: vi.fn().mockResolvedValue({ lawFirmId: grant.tenantId, status: 'active' }) },
      consent: { findFirst },
    } as unknown as Parameters<typeof isCaseAiProcessingAllowed>[0]
    expect(await isCaseAiProcessingAllowed(db, request)).toBe(true)
    expect(await isCaseAiProcessingAllowed(db, request)).toBe(false)
    expect(findFirst.mock.calls[0][0]).toMatchObject({
      where: { assessmentId: request.assessmentId, consentType: CASE_AI_CONSENT_TYPE },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    })
  })
})
