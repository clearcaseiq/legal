import { beforeEach, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => {
  process.env.DEMAND_AUDIT_AI_BUDGET_MS = '200'
  return {
    letter: null as any,
    audits: [] as any[],
    findings: [] as any[],
    resolutions: [] as any[],
    ctx: null as any,
    files: [] as any[],
    model: 'ok' as 'ok' | 'hang',
    modelCalls: 0,
    seq: 0,
    testDocuments: [] as any[],
  }
})

const pick = (row: any, select?: Record<string, boolean>) =>
  !select ? row : Object.fromEntries(Object.keys(select).map((k) => [k, row?.[k]]))
const matches = (row: any, where: any = {}) =>
  Object.entries(where).every(([k, v]: [string, any]) =>
    v instanceof Object && 'in' in v
      ? v.in.includes(row[k])
      : v instanceof Object && 'gt' in v
        ? row[k] > v.gt
        : v instanceof Object && 'not' in v
          ? row[k] !== v.not
          : row[k] === v,
  )

vi.mock('../medical-overview', () => ({ findTestDocuments: async () => db.testDocuments }))
vi.mock('../prisma', () => ({
  prisma: {
    $queryRaw: vi.fn(async () => []),
    $executeRaw: vi.fn(async () => 0),
    $transaction: vi.fn(async function (this: any, fn: any) {
      return fn(this)
    }),
    demandLetter: {
      findUnique: vi.fn(async ({ select }: any) => (db.letter ? pick(db.letter, select) : null)),
    },
    demandAudit: {
      create: vi.fn(async ({ data }: any) => {
        const row = { id: `a${++db.seq}`, status: 'running', startedAt: new Date(Date.now() + db.seq), completedAt: null, ...data }
        db.audits.push(row)
        return row
      }),
      update: vi.fn(async ({ where, data }: any) => Object.assign(db.audits.find((a) => a.id === where.id), data)),
      findFirst: vi.fn(async ({ where }: any) =>
        db.audits.filter((a) => matches(a, where)).sort((a, b) => b.startedAt - a.startedAt)[0] ?? null,
      ),
    },
    demandAuditFinding: {
      createMany: vi.fn(async ({ data }: any) => {
        for (const d of data) db.findings.push({ id: `f${++db.seq}`, ...d })
        return { count: data.length }
      }),
      findMany: vi.fn(async ({ where }: any) => db.findings.filter((f) => matches(f, where))),
      findFirst: vi.fn(async ({ where }: any) => {
        const f = db.findings.find((x) => matches(x, where))
        return f ? { ...f, audit: db.audits.find((a) => a.id === f.auditId) } : null
      }),
      update: vi.fn(async ({ where, data }: any) => Object.assign(db.findings.find((f) => f.id === where.id), data)),
    },
    demandAuditResolution: {
      findMany: vi.fn(async ({ where }: any) => db.resolutions.filter((r) => matches(r, where)).slice().reverse()),
      create: vi.fn(async ({ data }: any) => {
        const row = { id: `r${++db.seq}`, createdAt: new Date(), ...data }
        db.resolutions.push(row)
        return row
      }),
    },
  },
}))
vi.mock('../demand-drafting', () => ({
  loadDemandAuditContext: vi.fn(async () => ({
    ctx: db.ctx,
    assessment: { evidenceFiles: db.files, facts: JSON.stringify(db.ctx.facts), claimType: 'auto', venueState: 'CA', venueCounty: null, referenceCode: 'CCIQ-BPX79C' },
  })),
  parseAssessmentFacts: (raw: string) => JSON.parse(raw),
}))
vi.mock('../demand-docx', () => ({ enclosuresIn: () => [], planDemandExhibits: async () => [] }))
vi.mock('../evidence-processing', () => ({ resolveEvidencePath: (p: string) => p, readDocumentPages: async () => [] }))
vi.mock('../object-storage', () => ({ ensureLocalCopy: async () => false }))
vi.mock('../ai-run', () => ({ recordAiRun: async () => null }))
vi.mock('../llm-prompt-sanitize', () => ({ llmAllowPhi: () => true }))
vi.mock('../deadline-engine', () => ({ deriveSOLStatusFromFacts: () => ({ status: 'ok' }) }))
vi.mock('../llm-client', () => ({
  LLM_CHAT_MODEL: 'test-model',
  getLlmChatClient: () => ({
    chat: {
      completions: {
        create: async ({ messages }: any) => {
          if (db.model === 'hang') return new Promise(() => undefined)
          db.modelCalls += 1
          const user = messages[1].content as string
          const content = user.includes('Split the demand letter') ? { claims: [] } : user.includes('exhibits enclosed') ? { irrelevant: [] } : { results: [] }
          return { choices: [{ message: { content: JSON.stringify(content) } }] }
        },
      },
    },
  }),
}))

import {
  DemandAuditBusyError,
  approvalGateView,
  attestationRefusal,
  auditView,
  consolidateFindings,
  fingerprintOf,
  currentHashes,
  draftHashOf,
  latestAudit,
  releaseDecision,
  resolveFinding,
  startDemandAudit,
} from './service'
import { APPROVAL_GATE_ITEMS, updateApprovalGate } from '../super-demand'
import { CLEAN_LETTER, baseContext, baseFiles } from './fixtures'

const fileRows = () => baseFiles().map((f) => ({ ...f, filePath: f.id, mimetype: 'application/pdf', aiSummary: null }))

async function audit() {
  const row = await startDemandAudit('d1', { id: 'u1', name: 'Pat Attorney' }, { wait: true })
  return db.audits.find((a) => a.id === row!.id)
}

beforeEach(() => {
  db.audits = []
  db.findings = []
  db.resolutions = []
  db.seq = 0
  db.model = 'ok'
  db.modelCalls = 0
  db.testDocuments = []
  db.ctx = baseContext()
  db.files = fileRows()
  db.letter = {
    id: 'd1',
    assessmentId: 'as1',
    content: CLEAN_LETTER,
    targetAmount: 25000,
    currentVersion: 1,
    status: 'DRAFT',
    demandStyleId: null,
    approvedDemandAmount: 25000,
    approvedDraftHash: null,
    approvedSourceHash: null,
    template: 'standard',
    approvalChecklist: null,
    reviewStatus: null,
  }
})

describe('Demand Quality Audit release gate', () => {
  it('AT-030: a clean letter with a passing audit may be finalized, then sent once approved', async () => {
    const a = await audit()
    expect(a).toMatchObject({ status: 'complete', aiStatus: 'ok', draftHash: draftHashOf(CLEAN_LETTER) })
    const finalize = await releaseDecision('d1', 'finalize')
    expect(finalize).toMatchObject({ ok: true, reasons: [], auditId: a.id })

    expect((await releaseDecision('d1', 'send')).ok).toBe(false)
    Object.assign(db.letter, { status: 'FINAL', approvedDraftHash: finalize.draftHash, approvedSourceHash: finalize.sourceHash })
    expect((await releaseDecision('d1', 'send')).ok).toBe(true)
  })

  it('blocks release until an audit has run', async () => {
    expect((await releaseDecision('d1', 'finalize')).reasons).toEqual(['Run the Demand Quality Audit on this letter first.'])
  })

  it('AT-022: an edit after the audit invalidates it', async () => {
    await audit()
    Object.assign(db.letter, { content: `${CLEAN_LETTER}\nP.S.`, currentVersion: 2 })
    const decision = await releaseDecision('d1', 'finalize')
    expect(decision.ok).toBe(false)
    expect(decision.stale).toMatchObject({ draft: true, version: true })
  })

  it('AT-026: new evidence after the audit marks it stale', async () => {
    await audit()
    db.files.push({ ...fileRows()[1], id: 'f-new', originalName: 'New_Record.pdf', contentHash: 'h-new' })
    const decision = await releaseDecision('d1', 'finalize')
    expect(decision.stale.sources).toBe(true)
    expect(decision.reasons[0]).toMatch(/evidence or figures changed/)
  })

  it('AT-026: new evidence after approval blocks sending until re-approved', async () => {
    await audit()
    const finalize = await releaseDecision('d1', 'finalize')
    Object.assign(db.letter, { status: 'FINAL', approvedDraftHash: finalize.draftHash, approvedSourceHash: finalize.sourceHash })
    db.files.push({ ...fileRows()[1], id: 'f-new', originalName: 'New_Record.pdf', contentHash: 'h-new' })
    await audit()
    const send = await releaseDecision('d1', 'send')
    expect(send.ok).toBe(false)
    expect(send.reasons).toContain('The case changed after the attorney approved this letter. Rerun the audit and approve it again.')
  })

  it('AT-027: an older audit cannot release a newer draft', async () => {
    const first = await audit()
    Object.assign(db.letter, { content: CLEAN_LETTER.replace('30 days', '21 days'), currentVersion: 2 })
    await startDemandAudit('d1', { id: 'u1' })
    const running = await latestAudit('d1')
    expect(running?.id).not.toBe(first.id)
    const decision = await releaseDecision('d1', 'finalize')
    expect(decision.ok).toBe(false)
    expect(decision.auditId).toBe(running?.id)
  })

  it('AT-024: claim verification that times out fails closed until an attorney verifies manually', async () => {
    db.model = 'hang'
    const a = await audit()
    expect(a.aiStatus).toBe('timeout')
    const f = db.findings.find((x) => x.ruleId === 'DQA-900')
    expect(f).toMatchObject({ severity: 'high', status: 'open' })
    expect((await releaseDecision('d1', 'finalize')).ok).toBe(false)

    const refused = await resolveFinding({
      auditId: a.id,
      findingId: f.id,
      disposition: 'manual_verification',
      reason: 'Checked every claim against the records.',
      actor: { id: 'u2', name: 'Sam Paralegal', isAttorney: false },
    })
    expect(refused).toMatchObject({ status: 400, error: 'Only an attorney can resolve this finding.' })

    const ok = await resolveFinding({
      auditId: a.id,
      findingId: f.id,
      disposition: 'manual_verification',
      reason: 'Checked every claim in the letter against Exhibits 1 to 3 page by page.',
      actor: { id: 'u1', name: 'Pat Attorney', isAttorney: true },
    })
    expect(ok).toMatchObject({ ok: true })
    expect((await releaseDecision('d1', 'finalize')).ok).toBe(true)
  })

  it('AT-023: a documented resolution re-evaluates the finding and carries to the next audit', async () => {
    db.letter.content = CLEAN_LETTER.replace('Please respond', 'Smith v. Jones, 123 Cal. App. 4th 456 (2004). Please respond')
    const a = await audit()
    const f = db.findings.find((x) => x.auditId === a.id && x.ruleId === 'DQA-405')
    expect((await releaseDecision('d1', 'finalize')).openBySeverity.critical).toBe(1)

    await resolveFinding({
      auditId: a.id,
      findingId: f.id,
      disposition: 'verified_authority',
      reason: 'Pulled on Westlaw; good law, and it holds what the letter says.',
      actor: { id: 'u1', name: 'Pat Attorney', isAttorney: true },
    })
    expect(db.resolutions).toHaveLength(1)
    expect((await releaseDecision('d1', 'finalize')).ok).toBe(true)

    const b = await audit()
    expect(db.findings.find((x) => x.auditId === b.id && x.ruleId === 'DQA-405')).toMatchObject({ status: 'resolved', resolutionId: db.resolutions[0].id })
  })

  it('a resolution carries while its facts are unchanged, and lapses when they change', async () => {
    db.letter.content = CLEAN_LETTER.replace('Please respond', 'Smith v. Jones, 123 Cal. App. 4th 456 (2004). Please respond')
    const a = await audit()
    const f = db.findings.find((x) => x.auditId === a.id && x.ruleId === 'DQA-405')
    await resolveFinding({
      auditId: a.id,
      findingId: f.id,
      disposition: 'verified_authority',
      reason: 'Pulled on Westlaw; good law, and it holds what the letter says.',
      actor: { id: 'u1', name: 'Pat Attorney', isAttorney: true },
    })
    expect(db.resolutions[0].basis).toMatch(/^[0-9a-f]{64}$/)

    // Medical data is not what a legal-authority finding was judged against.
    db.ctx.caseRecord.medical = { ...db.ctx.caseRecord.medical, status: { ...(db.ctx.caseRecord.medical?.status ?? {}), futureTreatment: 'Home exercise' } }
    const b = await audit()
    expect(db.findings.find((x) => x.auditId === b.id && x.ruleId === 'DQA-405')).toMatchObject({ status: 'resolved' })

    // A replaced exhibit is.
    db.files = db.files.map((file, i) => (i === 0 ? { ...file, contentHash: 'replaced' } : file))
    const c = await audit()
    expect(db.findings.find((x) => x.auditId === c.id && x.ruleId === 'DQA-405')).toMatchObject({ status: 'open', resolutionId: null })
  })

  it('reuses claim verification for an unchanged letter and sources, unless a fresh run is asked for', async () => {
    const a = await audit()
    const calls = db.modelCalls
    expect(calls).toBeGreaterThan(0)

    const b = await audit()
    expect(db.modelCalls).toBe(calls)
    expect(JSON.parse(b.summary)).toMatchObject({ aiReusedFrom: a.id })
    expect(b.aiStatus).toBe('ok')

    await startDemandAudit('d1', { id: 'u1' }, { wait: true, fresh: true })
    expect(db.modelCalls).toBeGreaterThan(calls)

    db.letter.content = `${CLEAN_LETTER}\nA new closing line.`
    const d = await audit()
    expect(JSON.parse(d.summary).aiReusedFrom).toBeNull()
  })

  describe('claim verification is only reused for identical inputs', () => {
    const changes: Array<[string, () => void]> = [
      ['demand text', () => { db.letter.content = CLEAN_LETTER.replace('Please respond', 'Kindly respond') }],
      ['a supporting document', () => { db.files = db.files.map((f, i) => (i === 0 ? { ...f, contentHash: 'replaced' } : f)) }],
      ['extracted text of the same length', () => { db.files = db.files.map((f, i) => (i === 0 ? { ...f, ocrText: f.ocrText.replace('Jane Roe', 'Jane Doe') } : f)) }],
      ['an added document', () => { db.files = [...db.files, { ...db.files[0], id: 'f-new', contentHash: 'new' }] }],
      ['the medical record', () => { db.ctx.caseRecord.medical = { ...db.ctx.caseRecord.medical, mmiDate: '2026-12-01' } }],
      ['the financial record', () => { db.ctx.caseRecord.damageItems = [...db.ctx.caseRecord.damageItems, { ...db.ctx.caseRecord.damageItems[0], amount: 99 }] }],
      ['the billing ledger', () => { db.ctx.ledger = { ...db.ctx.ledger, entries: [{ provider: 'Clinic', amount: 10 }] } }],
      ['attorney-entered facts', () => { db.ctx.caseRecord.liability = { ...db.ctx.caseRecord.liability, witnessCount: 3 } }],
      ['case information', () => { db.ctx.caseRecord.clientName = 'Stephen W. Hawking' }],
      ['the approved demand amount', () => { db.letter.approvedDemandAmount = 30000 }],
      ['the audit rules', () => { for (const a of db.audits) a.ruleVersion = 'dqa-0.9.0' }],
      ['the prompt or verification code', () => { for (const a of db.audits) a.promptVersion = 'dqa-claims-3+000000000000' }],
      ['the model', () => { for (const a of db.audits) a.modelVersion = 'another-model' }],
    ]
    for (const [what, change] of changes) {
      it(`a change to ${what} forces a fresh verification`, async () => {
        await audit()
        const calls = db.modelCalls
        change()
        const b = await audit()
        expect(db.modelCalls).toBeGreaterThan(calls)
        expect(JSON.parse(b.summary).aiReusedFrom).toBeNull()
      })
    }

    it('records the verification code fingerprint, not only the version constant', async () => {
      const a = await audit()
      expect(a.promptVersion).toMatch(/^dqa-claims-\d+\+[0-9a-f]{12}$/)
    })

    it('never reuses a timed-out, failed or running audit', async () => {
      db.model = 'hang'
      const timedOut = await audit()
      expect(timedOut.aiStatus).toBe('timeout')
      db.model = 'ok'
      const b = await audit()
      expect(JSON.parse(b.summary).aiReusedFrom).toBeNull()

      for (const a of db.audits) Object.assign(a, { status: 'failed' })
      const calls = db.modelCalls
      const c = await audit()
      expect(db.modelCalls).toBeGreaterThan(calls)
      expect(JSON.parse(c.summary).aiReusedFrom).toBeNull()
    })

    it('never reuses another demand\u2019s verification or resolutions, even with identical text and sources', async () => {
      db.letter.content = CLEAN_LETTER.replace('Please respond', 'Smith v. Jones, 123 Cal. App. 4th 456 (2004). Please respond')
      const a = await audit()
      const f = db.findings.find((x) => x.auditId === a.id && x.ruleId === 'DQA-405')
      await resolveFinding({
        auditId: a.id,
        findingId: f.id,
        disposition: 'verified_authority',
        reason: 'Pulled on Westlaw; good law, and it holds what the letter says.',
        actor: { id: 'u1', name: 'Pat Attorney', isAttorney: true },
      })

      // Another firm's case holding a letter with the same text and the same documents.
      db.letter = { ...db.letter, id: 'd2', assessmentId: 'as2' }
      const calls = db.modelCalls
      const row = await startDemandAudit('d2', { id: 'u9', name: 'Other Firm' }, { wait: true })
      const other = db.audits.find((x) => x.id === row!.id)
      expect(db.modelCalls).toBeGreaterThan(calls)
      expect(JSON.parse(other.summary).aiReusedFrom).toBeNull()
      expect(db.findings.find((x) => x.auditId === other.id && x.ruleId === 'DQA-405')).toMatchObject({ status: 'open', resolutionId: null })
    })
  })

  it('reports the same open counts as the release gate, not double them', async () => {
    db.letter.content = CLEAN_LETTER.replace('Please respond', 'Smith v. Jones, 123 Cal. App. 4th 456 (2004). Please respond')
    const a = await audit()
    const view = await auditView(await latestAudit('d1'))
    const gate = await releaseDecision('d1', 'finalize')
    expect(gate.openBySeverity.critical).toBe(1)
    expect(view.audit.summary).toMatchObject({ ...gate.openBySeverity, open: db.findings.filter((f) => f.auditId === a.id && f.status === 'open').length })
  })

  it('refuses a resolution on a superseded audit', async () => {
    db.letter.approvedDemandAmount = null
    const a = await audit()
    await audit()
    const old = db.findings.find((x) => x.auditId === a.id)
    const result = await resolveFinding({
      auditId: a.id,
      findingId: old.id,
      disposition: 'attorney_judgment',
      reason: 'x'.repeat(30),
      actor: { isAttorney: true },
    })
    expect(result).toMatchObject({ status: 409 })
  })

  it('refuses a second audit while one is running', async () => {
    db.model = 'hang'
    await startDemandAudit('d1', { id: 'u1' })
    await expect(startDemandAudit('d1', { id: 'u1' })).rejects.toBeInstanceOf(DemandAuditBusyError)
    expect(db.audits).toHaveLength(1)
  })
})

describe('single release status', () => {
  const signAll = async () => {
    const hashes = await currentHashes('d1')
    const all = Object.fromEntries(APPROVAL_GATE_ITEMS.map((i) => [i.key, true]))
    db.letter.approvalChecklist = JSON.stringify(updateApprovalGate(db.letter.approvalChecklist, db.letter.currentVersion, all, 'Pat Attorney', hashes!.gateFingerprints))
  }

  beforeEach(() => {
    db.letter.template = 'super'
  })

  it('a passing audit alone does not clear a Super Demand: the approval gate is part of release', async () => {
    await audit()
    const before = await releaseDecision('d1')
    expect(before).toMatchObject({ ok: false, state: 'blocked', action: 'finalize' })
    expect(before.blockers.map((b) => b.code)).toEqual(['approval_gate'])

    await signAll()
    expect(await releaseDecision('d1')).toMatchObject({ ok: true, state: 'ready_to_finalize', blockers: [] })
  })

  it('never reports a cleared state while an AI draft awaits review, findings are open, or the case is test material', async () => {
    db.letter.reviewStatus = 'pending'
    db.letter.content = CLEAN_LETTER.replace('Please respond', 'Smith v. Jones, 123 Cal. App. 4th 456 (2004). Please respond')
    await audit()
    await signAll()
    const codes = (await releaseDecision('d1')).blockers.map((b) => b.code)
    expect(codes).toEqual(expect.arrayContaining(['ai_draft_unreviewed', 'open_findings']))

    db.letter.reviewStatus = 'approved'
    db.testDocuments = [{ fileId: 'f1' }]
    const f = db.findings.find((x) => x.ruleId === 'DQA-405')
    await resolveFinding({ auditId: f.auditId, findingId: f.id, disposition: 'verified_authority', reason: 'Checked on Westlaw; good law and on point.', actor: { isAttorney: true } })
    const finalize = await releaseDecision('d1', 'finalize')
    Object.assign(db.letter, { status: 'FINAL', approvedDraftHash: finalize.draftHash, approvedSourceHash: finalize.sourceHash })
    expect((await releaseDecision('d1')).blockers.map((b) => b.code)).toEqual(['test_documents'])
  })

  it('refuses an attestation while findings in its scope are open, and allows unrelated ones', async () => {
    db.letter.content = CLEAN_LETTER.replace('Please respond', 'Smith v. Jones, 123 Cal. App. 4th 456 (2004). Please respond')
    await audit()
    const refused = await attestationRefusal('d1', ['exhibits_verified'])
    expect(refused).toMatchObject({ status: 409, items: [{ key: 'exhibits_verified', openFindings: 1 }] })
    expect(await attestationRefusal('d1', ['medical_reviewed'])).toBeNull()

    const gate = await approvalGateView('d1')
    expect(gate?.items.find((i) => i.key === 'exhibits_verified')).toMatchObject({ signable: false, openFindings: 1 })
    expect(gate?.items.find((i) => i.key === 'medical_reviewed')).toMatchObject({ signable: true })
  })

  it('refuses every attestation until the current letter has been audited', async () => {
    expect(await attestationRefusal('d1', ['facts_reviewed'])).toMatchObject({ status: 409 })
    await audit()
    db.letter.content = `${CLEAN_LETTER}\nP.S.`
    expect(await attestationRefusal('d1', ['facts_reviewed'])).toMatchObject({ status: 409 })
  })

  it('invalidates only the attestations whose data changed', async () => {
    await audit()
    await signAll()
    db.ctx = { ...db.ctx, caseRecord: { ...db.ctx.caseRecord, medical: { ...db.ctx.caseRecord.medical, status: { treatmentStatus: 'treating' } } } }
    const gate = await approvalGateView('d1')
    const invalid = gate!.items.filter((i) => i.invalidated).map((i) => i.key)
    expect(invalid).toEqual(['medical_reviewed', 'confidence_reviewed'])
    expect(gate!.items.find((i) => i.key === 'exhibits_verified')?.checked).toBe(true)
    const decision = await releaseDecision('d1')
    expect(decision.ok).toBe(false)
    expect(decision.blockers.find((b) => b.code === 'approval_gate')?.message).toMatch(/2 approval-gate items were signed/)
  })
})

describe('finding identity and consolidation', () => {
  const ai = (ruleId: string, claim: string, title = claim) => ({ ruleId, key: `ai:claim:${claim.toLowerCase()}`, source: 'ai' as const, title, detail: '', claim })

  it('folds the model\u2019s MMI and earning-capacity findings into the deterministic ones', () => {
    const kept = consolidateFindings([
      { ruleId: 'DQA-214', key: 'mmi:2026-08-05', source: 'deterministic', title: 'MMI on August 5, 2026 conflicts with the medical record', detail: '' },
      { ruleId: 'DQA-311', key: 'capacity', source: 'deterministic', title: '$8,000 in lost earning capacity has no source', detail: '' },
      ai('DQA-205', 'Our client reached maximum medical improvement on August 5, 2026.'),
      ai('DQA-307', 'Our client\u2019s future earning capacity has been diminished by $8,000.'),
      ai('DQA-102', 'Two witnesses saw the collision.'),
    ])
    expect(kept.map((f) => f.ruleId)).toEqual(['DQA-214', 'DQA-311', 'DQA-102'])
  })

  it('keeps a claim-verification finding\u2019s fingerprint when a rerun files it under another rule', () => {
    expect(fingerprintOf(ai('DQA-102', 'Two witnesses saw it.'))).toBe(fingerprintOf(ai('DQA-107', 'Two witnesses saw it.')))
    const fixed = { key: 'gaps', source: 'deterministic' as const, title: 't', detail: '' }
    expect(fingerprintOf({ ...fixed, ruleId: 'DQA-209' })).not.toBe(fingerprintOf({ ...fixed, ruleId: 'DQA-210' }))
  })
})
