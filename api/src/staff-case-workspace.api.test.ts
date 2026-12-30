/**
 * Non-attorney firm staff open the same case workspace a firm admin does.
 *
 * Staff have a User + FirmMember but no Attorney row. They read the case under
 * the same case-team rule as attorney colleagues, and every write they make is
 * held to their firm role's permissions.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'

vi.mock('./lib/prisma', () => import('./test/universalPrismaMock'))
vi.mock('./lib/case-coach-task-sync', () => ({ scheduleCoachTaskSync: vi.fn() }))
vi.mock('./lib/case-coach', async (importOriginal) => ({
  ...await importOriginal<typeof import('./lib/case-coach')>(),
  buildCaseCoach: vi.fn(),
}))

import { buildApp } from './build-app'
import { prisma } from './lib/prisma'
import { resetUniversalPrismaMock } from './test/universalPrismaMock'
import { generateToken } from './lib/auth'
import { buildCaseCoach } from './lib/case-coach'
import { scheduleCoachTaskSync } from './lib/case-coach-task-sync'

const app = buildApp()
const user = { id: 'staff-1', email: 'kia.intake@test.local', role: 'staff', isActive: true }
const auth = { Authorization: `Bearer ${generateToken(user.id)}` }

const asMember = (role: string) => {
  vi.mocked((prisma as any).firmMember.findFirst).mockResolvedValue({
    id: 'fm-1',
    userId: user.id,
    lawFirmId: 'firm-1',
    role,
    permissions: null,
    status: 'active',
    lawFirm: { rolePermissions: null },
  } as any)
}

const lead = (overrides: Record<string, unknown> = {}) =>
  vi.mocked((prisma as any).leadSubmission.findUnique).mockResolvedValue({
    id: 'lead-1',
    assessmentId: 'asm-1',
    assignedAttorneyId: 'att-main',
    assignmentType: 'exclusive',
    status: 'retained',
    routingLocked: true,
    ...overrides,
  } as any)

/** A case team exists and the caller is (or is not) on it. */
const staffed = (onTeam: boolean) =>
  vi.mocked((prisma as any).firmCaseAssignment.findFirst).mockImplementation(async (args: any) => {
    if (args?.where?.role === 'lead_attorney') return null
    return args?.where?.OR ? (onTeam ? ({ id: 'fca-me' } as any) : null) : ({ id: 'fca-other' } as any)
  })

beforeEach(() => {
  resetUniversalPrismaMock()
  vi.mocked(scheduleCoachTaskSync).mockReset().mockResolvedValue(true)
  vi.mocked(buildCaseCoach).mockReset().mockResolvedValue(null)
  vi.mocked(prisma.user.findUnique).mockResolvedValue(user as any)
  vi.mocked((prisma as any).attorney.findFirst).mockResolvedValue(null)
  vi.mocked((prisma as any).caseWorkflow.findUnique).mockResolvedValue({ lawFirmId: 'firm-1', items: [] } as any)
  lead()
})

describe('coach task admission', () => {
  const coachPath = '/v1/attorney-dashboard/leads/lead-1/coach'

  beforeEach(() => {
    vi.mocked(buildCaseCoach).mockResolvedValue({
      assessmentId: 'asm-1', generatedAt: '2027-01-01', modelVersion: 'deterministic',
      headline: 'Review the case', insights: [],
    })
  })

  it('serves repeated coach reads without admitting work or writing tasks', async () => {
    asMember('intake_specialist')
    for (let i = 0; i < 2; i++) {
      const res = await request(app).get(coachPath).set(auth)
      expect(res.status).toBe(200)
    }
    expect(scheduleCoachTaskSync).not.toHaveBeenCalled()
    expect(prisma.caseTask.create).not.toHaveBeenCalled()
    expect(buildCaseCoach).toHaveBeenLastCalledWith('asm-1', { readOnly: true })
  })

  it('refuses to queue work for read-only staff', async () => {
    asMember('intake_specialist')
    const res = await request(app).post(`${coachPath}/run`).set(auth)
    expect(res.status).toBe(403)
    expect(scheduleCoachTaskSync).not.toHaveBeenCalled()
  })

  it('admits authorized work without writing tasks inline', async () => {
    asMember('case_manager')
    const res = await request(app).post(`${coachPath}/run`).set(auth)
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ queued: true, coach: { assessmentId: 'asm-1' } })
    expect(scheduleCoachTaskSync).toHaveBeenCalledTimes(1)
    expect(scheduleCoachTaskSync).toHaveBeenCalledWith('asm-1', 'manual')
    expect(prisma.caseTask.create).not.toHaveBeenCalled()
  })

  it('does not report success when explicit queue admission fails', async () => {
    asMember('case_manager')
    vi.mocked(scheduleCoachTaskSync).mockResolvedValue(false)
    const res = await request(app).post(`${coachPath}/run`).set(auth)
    expect(res.status).toBe(503)
    expect(res.body.queued).toBeUndefined()
  })
})

describe('staff reading a firm case', () => {
  const reads = ['command-center', 'tasks', 'evidence', 'insurance', 'workflow', 'intelligence', 'damages']

  it.each(reads)('lets an intake specialist read %s on an unstaffed case', async (path) => {
    asMember('intake_specialist')

    const res = await request(app).get(`/v1/attorney-dashboard/leads/lead-1/${path}`).set(auth)

    expect(res.status).not.toBe(401)
    expect(res.status).not.toBe(403)
  })

  it('refuses staff once the case is staffed with other people', async () => {
    asMember('intake_specialist')
    staffed(false)

    const res = await request(app).get('/v1/attorney-dashboard/leads/lead-1/command-center').set(auth)

    expect(res.status).toBe(403)
  })

  it('lets staff on the case team read a staffed case', async () => {
    asMember('paralegal')
    staffed(true)

    const res = await request(app).get('/v1/attorney-dashboard/leads/lead-1/command-center').set(auth)

    expect(res.status).not.toBe(403)
  })

  it('refuses staff from another firm', async () => {
    asMember('intake_specialist')
    vi.mocked((prisma as any).caseWorkflow.findUnique).mockResolvedValue({ lawFirmId: 'firm-2', items: [] } as any)

    const res = await request(app).get('/v1/attorney-dashboard/leads/lead-1/command-center').set(auth)

    expect(res.status).toBe(403)
  })
})

describe('staff writes', () => {
  it('lets a case manager create a task', async () => {
    asMember('case_manager')
    vi.mocked((prisma as any).caseTask.create).mockResolvedValue({ id: 't-1', title: 'x', assessmentId: 'asm-1' } as any)

    const res = await request(app).post('/v1/attorney-dashboard/leads/lead-1/tasks').set(auth).send({ title: 'x' })

    expect(res.status).toBe(200)
    expect((prisma as any).caseTask.create).toHaveBeenCalled()
  })

  it('refuses task creation to a role without manage_assigned_cases', async () => {
    asMember('intake_specialist')

    const res = await request(app).post('/v1/attorney-dashboard/leads/lead-1/tasks').set(auth).send({ title: 'x' })

    expect(res.status).toBe(403)
    expect(res.body.error).toMatch(/firm role/i)
    expect((prisma as any).caseTask.create).not.toHaveBeenCalled()
  })

  describe('tasks are view-only without manage_assigned_cases', () => {
    const task = (assignedUserId: string | null) =>
      vi.mocked((prisma as any).caseTask.findUnique).mockResolvedValue({
        id: 't-1',
        assessmentId: 'asm-1',
        title: 'Collect records',
        status: 'open',
        assignedUserId,
      } as any)

    it('refuses completing even a task assigned to them', async () => {
      asMember('legal_assistant')
      task(user.id)

      const res = await request(app).patch('/v1/attorney-dashboard/leads/lead-1/tasks/t-1').set(auth).send({ status: 'done' })

      expect(res.status).toBe(403)
      expect((prisma as any).caseTask.update).not.toHaveBeenCalled()
    })

    it('refuses commenting on a task', async () => {
      asMember('legal_assistant')
      task(user.id)

      const res = await request(app)
        .post('/v1/attorney-dashboard/leads/lead-1/tasks/t-1/comments')
        .set(auth)
        .send({ message: 'Done?' })

      expect(res.status).toBe(403)
      expect((prisma as any).caseTaskComment?.create ?? vi.fn()).not.toHaveBeenCalled()
    })

    it('still lets them read the task list', async () => {
      asMember('legal_assistant')

      const res = await request(app).get('/v1/attorney-dashboard/leads/lead-1/tasks').set(auth)

      expect(res.status).not.toBe(403)
    })

    it('lets a role with manage_assigned_cases complete a task', async () => {
      asMember('paralegal')
      task('someone-else')

      const res = await request(app).patch('/v1/attorney-dashboard/leads/lead-1/tasks/t-1').set(auth).send({ status: 'done' })

      expect(res.status).not.toBe(403)
      expect((prisma as any).caseTask.update).toHaveBeenCalled()
    })
  })

  describe('attorney milestones', () => {
    const milestone = (title: string) =>
      vi.mocked((prisma as any).caseTask.findUnique).mockResolvedValue({
        id: 't-1',
        assessmentId: 'asm-1',
        title,
        status: 'open',
        assignedUserId: user.id,
      } as any)

    it.each(['Attorney review & approve demand', 'Statute of limitations deadline'])(
      'staff with manage rights cannot complete "%s"',
      async (title) => {
        asMember('paralegal')
        milestone(title)
        vi.mocked((prisma as any).demandLetter.count).mockResolvedValue(1)

        const res = await request(app).patch('/v1/attorney-dashboard/leads/lead-1/tasks/t-1').set(auth).send({ status: 'done' })

        expect(res.status).toBe(403)
        expect(res.body.code).toBe('PROTECTED_MILESTONE_ATTORNEY_ONLY')
        expect((prisma as any).caseTask.update).not.toHaveBeenCalled()
      },
    )

    it('staff cannot delete demand approval', async () => {
      asMember('paralegal')
      milestone('Attorney review & approve demand')

      const res = await request(app).delete('/v1/attorney-dashboard/leads/lead-1/tasks/t-1').set(auth)

      expect(res.status).toBe(403)
      expect((prisma as any).caseTask.update).not.toHaveBeenCalled()
    })

    describe('no alternate route around the milestone', () => {
      const patch = (body: Record<string, unknown>) =>
        request(app).patch('/v1/attorney-dashboard/leads/lead-1/tasks/t-1').set(auth).send(body)

      it.each(['skipped', 'cancelled', 'deleted', 'completed'])('closing it as "%s" is still completing it', async (status) => {
        asMember('paralegal')
        milestone('Attorney review & approve demand')

        const res = await patch({ status })

        expect(res.status).toBe(403)
        expect(res.body.code).toBe('PROTECTED_MILESTONE_ATTORNEY_ONLY')
        expect((prisma as any).caseTask.update).not.toHaveBeenCalled()
      })

      it('renaming it into ordinary work, then completing it', async () => {
        asMember('paralegal')
        milestone('Attorney review & approve demand')

        const res = await patch({ title: 'Review demand draft' })

        expect(res.status).toBe(403)
        expect(res.body.code).toBe('PROTECTED_MILESTONE_IDENTITY')
        expect((prisma as any).caseTask.update).not.toHaveBeenCalled()
      })

      it('a SOL task is protected by its deadline type, whatever its title', async () => {
        asMember('paralegal')
        vi.mocked((prisma as any).caseTask.findUnique).mockResolvedValue({
          id: 't-1',
          assessmentId: 'asm-1',
          title: 'Calendar deadline',
          deadlineType: 'sol',
          status: 'open',
          dueDate: new Date('2028-03-10'),
        } as any)

        const done = await patch({ status: 'done' })
        expect(done.status).toBe(403)

        const retype = await patch({ deadlineType: 'other' })
        expect(retype.body.code).toBe('PROTECTED_MILESTONE_IDENTITY')

        const moved = await patch({ dueDate: '2029-03-10' })
        expect(moved.status).toBe(409)
        expect(moved.body.code).toBe('PROTECTED_MILESTONE_SOL_DATE')
        expect((prisma as any).caseTask.update).not.toHaveBeenCalled()
      })

      it('creating it already done', async () => {
        asMember('paralegal')

        const res = await request(app)
          .post('/v1/attorney-dashboard/leads/lead-1/tasks')
          .set(auth)
          .send({ title: 'Approve demand', status: 'done' })

        expect(res.status).toBe(403)
        expect((prisma as any).caseTask.create).not.toHaveBeenCalled()
      })

      it('merging it away into other work', async () => {
        asMember('paralegal')
        vi.mocked((prisma as any).caseTask.findMany).mockResolvedValue([
          { id: 'keep', assessmentId: 'asm-1', title: 'Draft demand letter', status: 'open', subtasks: null },
          { id: 't-1', assessmentId: 'asm-1', title: 'Attorney review & approve demand', status: 'open', subtasks: null },
        ] as any)

        const res = await request(app)
          .post('/v1/attorney-dashboard/leads/lead-1/tasks/merge')
          .set(auth)
          .send({ survivorId: 'keep', mergedIds: ['t-1'] })

        expect(res.status).toBe(403)
        expect(res.body.code).toBe('protected_milestone')
        expect((prisma as any).caseTask.update).not.toHaveBeenCalled()
        expect((prisma as any).caseTask.updateMany).not.toHaveBeenCalled()
      })

      describe('through the workflow', () => {
        beforeEach(() => {
          vi.mocked((prisma as any).caseWorkflow.findUnique).mockResolvedValue({ id: 'cw-1', lawFirmId: 'firm-1', items: [] } as any)
        })

        it('marking the approval step done or skipped', async () => {
          asMember('paralegal')
          vi.mocked((prisma as any).caseWorkflowItem.findFirst).mockResolvedValue({
            id: 'wi-1',
            title: 'Attorney review & approve demand',
            stepType: 'task',
            status: 'pending',
          } as any)

          for (const status of ['done', 'skipped']) {
            const res = await request(app)
              .patch('/v1/attorney-dashboard/leads/lead-1/workflow/items/wi-1')
              .set(auth)
              .send({ status })
            expect(res.status).toBe(403)
          }
          expect((prisma as any).caseWorkflowItem.update).not.toHaveBeenCalled()
        })

        it('marking done an innocently named step whose task is the approval', async () => {
          asMember('paralegal')
          vi.mocked((prisma as any).caseWorkflowItem.findFirst).mockResolvedValue({
            id: 'wi-1',
            title: 'Final review',
            stepType: 'task',
            status: 'pending',
          } as any)
          vi.mocked((prisma as any).caseTask.findMany).mockResolvedValue([
            { id: 't-1', title: 'Attorney review & approve demand', status: 'open', sourceTemplateStepId: 'wfitem:wi-1' },
          ] as any)

          const res = await request(app).patch('/v1/attorney-dashboard/leads/lead-1/workflow/items/wi-1').set(auth).send({ status: 'done' })

          expect(res.status).toBe(403)
          expect((prisma as any).caseWorkflowItem.update).not.toHaveBeenCalled()
        })

        it('deleting the step', async () => {
          asMember('paralegal')
          vi.mocked((prisma as any).caseWorkflowItem.findFirst).mockResolvedValue({ id: 'wi-1', custom: true, title: 'Approve demand' } as any)

          const res = await request(app).delete('/v1/attorney-dashboard/leads/lead-1/workflow/items/wi-1').set(auth)

          expect(res.status).toBe(403)
          expect((prisma as any).caseWorkflowItem.delete).not.toHaveBeenCalled()
        })

        it('detaching the whole workflow while the milestone is open', async () => {
          asMember('paralegal')
          vi.mocked((prisma as any).caseWorkflowItem.findMany).mockResolvedValue([{ title: 'Statute of limitations deadline' }] as any)

          const res = await request(app).delete('/v1/attorney-dashboard/leads/lead-1/workflow').set(auth)

          expect(res.status).toBe(403)
          expect((prisma as any).caseWorkflow.deleteMany).not.toHaveBeenCalled()
        })
      })

      it('importing a demand as already sent', async () => {
        asMember('case_manager')

        const res = await request(app)
          .post('/v1/attorney-dashboard/leads/lead-1/demand-letters/import')
          .set(auth)
          .send({ content: 'Dear adjuster…', markSent: true })

        expect(res.status).toBe(403)
        expect((prisma as any).demandLetter.create).not.toHaveBeenCalled()
      })

      it('finalizing (approving) the letter itself', async () => {
        asMember('case_manager')
        vi.mocked((prisma as any).demandLetter.findFirst).mockResolvedValue({ id: 'dl-1', status: 'DRAFT', reviewStatus: null } as any)

        const res = await request(app).post('/v1/attorney-dashboard/leads/lead-1/demand-letters/dl-1/finalize').set(auth).send({})

        expect(res.status).toBe(403)
        expect((prisma as any).demandLetter.update).not.toHaveBeenCalled()
      })

      it.each([
        ['verify', {}],
        ['correct', { solDate: '2029-01-01', reason: 'tolling' }],
        ['resolve', { outcome: 'resolved', reason: 'settled' }],
      ])('the SOL %s action', async (action, body) => {
        asMember('paralegal')

        const res = await request(app).post(`/v1/attorney-dashboard/leads/lead-1/sol/${action}`).set(auth).send(body)

        expect(res.status).toBe(403)
        expect(res.body.code).toBe('PROTECTED_MILESTONE_ATTORNEY_ONLY')
        expect((prisma as any).caseSolEvent?.create ?? vi.fn()).not.toHaveBeenCalled()
      })
    })

    it('staff can still edit the milestone without completing it', async () => {
      asMember('paralegal')
      milestone('Attorney review & approve demand')

      const res = await request(app).patch('/v1/attorney-dashboard/leads/lead-1/tasks/t-1').set(auth).send({ notes: 'Draft ready' })

      expect(res.status).not.toBe(403)
    })
  })

  describe('as the assigned attorney', () => {
    const asAttorney = () => {
      vi.mocked((prisma as any).attorney.findFirst).mockResolvedValue({ id: 'att-main', email: user.email, lawFirmId: null } as any)
      vi.mocked((prisma as any).attorney.findUnique).mockResolvedValue({ id: 'att-main', email: user.email, lawFirmId: null } as any)
    }
    const patch = (body: Record<string, unknown>) =>
      request(app).patch('/v1/attorney-dashboard/leads/lead-1/tasks/t-1').set(auth).send(body)

    it('ticking the SOL task does not retire the deadline: it needs a recorded filing or resolution', async () => {
      asAttorney()
      vi.mocked((prisma as any).caseTask.findUnique).mockResolvedValue({
        id: 't-1',
        assessmentId: 'asm-1',
        title: 'Statute of limitations deadline',
        deadlineType: 'sol',
        taskType: 'statute',
        status: 'open',
      } as any)
      vi.mocked((prisma as any).caseSolEvent.findMany).mockResolvedValue([
        { kind: 'verified', solDate: new Date('2028-03-10'), actorRole: 'attorney', createdAt: new Date('2026-01-01') },
      ] as any)

      const res = await patch({ status: 'done' })

      expect(res.status).toBe(409)
      expect(res.body.code).toBe('SOL_OUTCOME_REQUIRED')
      expect((prisma as any).caseTask.update).not.toHaveBeenCalled()
      expect((prisma as any).caseSolEvent.create).not.toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ kind: 'resolved' }) }),
      )
    })

    describe('demand approval', () => {
      beforeEach(() => {
        asAttorney()
        vi.mocked((prisma as any).caseTask.findUnique).mockResolvedValue({
          id: 't-1',
          assessmentId: 'asm-1',
          title: 'Attorney review & approve demand',
          status: 'open',
          notes: null,
        } as any)
        vi.mocked((prisma as any).demandLetter.findMany).mockResolvedValue([
          { id: 'imp-1', status: 'SENT', origin: 'imported', importedFilePath: 'uploads/demand-imports/x.docx', approvedById: null, currentVersion: 1, createdAt: new Date() },
        ] as any)
        vi.mocked((prisma as any).caseTask.update).mockResolvedValue({ id: 't-1', title: 'Attorney review & approve demand', status: 'done' } as any)
      })

      it('an imported demand does not satisfy approval silently', async () => {
        const res = await patch({ status: 'done' })

        expect(res.status).toBe(409)
        expect(res.body.code).toBe('PROTECTED_MILESTONE_ATTESTATION')
        expect((prisma as any).caseTask.update).not.toHaveBeenCalled()
      })

      const attestation = (over: Record<string, unknown> = {}) => ({
        statementAccepted: true,
        reason: 'Reviewed the letter as sent on 12/01 and approve it.',
        demandRef: 'demand:imp-1@v1',
        ...over,
      })

      it('an attorney attestation completes it, bound to that demand, and is audited with identity and time', async () => {
        const res = await patch({ status: 'done', approvalAttestation: attestation() })

        expect(res.status).toBe(200)
        const data = vi.mocked((prisma as any).caseTask.update).mock.calls[0]![0].data
        expect(data.workRef).toBe('demand:imp-1@v1')
        expect(data.notes).toMatch(/Approval attested by .* for demand:imp-1@v1 \(not audited by the Super Demand quality audit\)\. Reason: Reviewed the letter/)
        const audit = vi.mocked((prisma as any).auditLog.create).mock.calls.find((c: any) => c[0].data.action === 'demand_approval_attested')
        expect(audit).toBeTruthy()
        const meta = JSON.parse(audit![0].data.metadata)
        expect(meta.attestation).toMatchObject({
          statementAccepted: true,
          reason: 'Reviewed the letter as sent on 12/01 and approve it.',
          qualityAudit: 'not_performed',
        })
        expect(meta.attestation.attestedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
        expect(meta.attestation.statement).toMatch(/did not run its Super Demand quality audit/)
      })

      it('refuses an attestation without the statement, without a reason, or for another version', async () => {
        for (const [over, code] of [
          [{ statementAccepted: false }, 'PROTECTED_MILESTONE_ATTESTATION'],
          [{ reason: 'ok' }, 'PROTECTED_MILESTONE_ATTESTATION'],
          [{ demandRef: 'demand:imp-1@v0' }, 'PROTECTED_MILESTONE_ATTESTATION_STALE'],
        ] as const) {
          const res = await patch({ status: 'done', approvalAttestation: attestation(over) })
          expect(res.status).toBe(409)
          expect(res.body.code).toBe(code)
        }
        expect((prisma as any).caseTask.update).not.toHaveBeenCalled()
      })

      it('staff cannot attest', async () => {
        vi.mocked((prisma as any).attorney.findFirst).mockResolvedValue(null)
        vi.mocked((prisma as any).attorney.findUnique).mockResolvedValue(null)
        asMember('case_manager')
        staffed(true)
        const res = await patch({ status: 'done', approvalAttestation: attestation() })
        expect(res.status).toBe(403)
        expect((prisma as any).caseTask.update).not.toHaveBeenCalled()
      })

      it('an older approved, sent demand does not cover a newer unapproved draft', async () => {
        vi.mocked((prisma as any).demandLetter.findMany).mockResolvedValue([
          { id: 'dl-1', status: 'SENT', approvedById: 'att-main', approvedDraftHash: 'h', currentVersion: 1, createdAt: new Date('2026-10-01') },
          { id: 'dl-2', status: 'DRAFT', approvedById: null, currentVersion: 2, createdAt: new Date('2026-12-01') },
        ] as any)

        const res = await patch({
          status: 'done',
          approvalAttestation: { statementAccepted: true, reason: 'Trying to attest a draft instead of the gate.', demandRef: 'demand:dl-2@v2' },
        })

        expect(res.status).toBe(409)
        expect(res.body.code).toBe('PROTECTED_MILESTONE_GATE')
      })
    })
  })

  it('holds case-data edits to manage_assigned_cases', async () => {
    asMember('intake_specialist')

    const res = await request(app).post('/v1/attorney-dashboard/leads/lead-1/damages').set(auth).send({ category: 'medical', amount: 100 })

    expect(res.status).toBe(403)
  })

  it('lets a case manager record damages', async () => {
    asMember('case_manager')

    const res = await request(app).post('/v1/attorney-dashboard/leads/lead-1/damages').set(auth).send({ category: 'medical', amount: 100 })

    expect(res.status).not.toBe(403)
  })

  it('opens invoices to billing roles only', async () => {
    asMember('paralegal')
    const refused = await request(app).post('/v1/attorney-dashboard/leads/lead-1/invoices').set(auth).send({ amount: 100 })
    expect(refused.status).toBe(403)

    asMember('billing_admin')
    const allowed = await request(app).post('/v1/attorney-dashboard/leads/lead-1/invoices').set(auth).send({ amount: 100 })
    expect(allowed.status).not.toBe(403)
  })

  it('signs a staff note with the staff member rather than an attorney', async () => {
    asMember('intake_specialist')
    vi.mocked((prisma as any).caseNote.create).mockResolvedValue({ id: 'n-1' } as any)

    const res = await request(app).post('/v1/attorney-dashboard/leads/lead-1/notes').set(auth).send({ message: 'Called client' })

    expect(res.status).toBe(200)
    expect((prisma as any).caseNote.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ authorId: user.id, authorEmail: user.email }) }),
    )
  })

  describe('client messaging', () => {
    const room = () => {
      vi.mocked((prisma as any).chatRoom.findUnique).mockResolvedValue({ attorneyId: 'att-main', assessmentId: 'asm-1' } as any)
      vi.mocked((prisma as any).chatRoom.findFirst).mockResolvedValue({ id: 'room-1', userId: 'plaintiff-1' } as any)
      vi.mocked((prisma as any).leadSubmission.findMany).mockResolvedValue([{ id: 'lead-1' }] as any)
      vi.mocked((prisma as any).attorney.findUnique).mockResolvedValue({ id: 'att-main', lawFirmId: 'firm-1', name: 'Ann Lead' } as any)
      vi.mocked((prisma as any).message.create).mockResolvedValue({ id: 'm-1', content: 'Hi', senderType: 'attorney' } as any)
    }

    it("sends a case manager's message in the lead attorney's room, signed by the staff member", async () => {
      asMember('case_manager')
      room()

      const res = await request(app).post('/v1/attorney-dashboard/messaging/send').set(auth).send({ chatRoomId: 'room-1', content: 'Hi' })

      expect(res.status).toBe(201)
      expect((prisma as any).chatRoom.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'room-1', attorneyId: 'att-main' } }),
      )
      const data = vi.mocked((prisma as any).message.create).mock.calls[0][0].data
      expect(data.senderId).toBe(user.id)
      expect(JSON.parse(data.metadata)).toMatchObject({ sentByUserId: user.id, onBehalfOfAttorneyId: 'att-main' })
    })

    it('refuses a role without message_plaintiffs', async () => {
      asMember('paralegal')
      room()

      const res = await request(app).post('/v1/attorney-dashboard/messaging/send').set(auth).send({ chatRoomId: 'room-1', content: 'Hi' })

      expect(res.status).toBe(403)
      expect((prisma as any).message.create).not.toHaveBeenCalled()
    })

    it("does not let staff into a room that is not the case's lead-attorney room", async () => {
      asMember('case_manager')
      room()
      vi.mocked((prisma as any).chatRoom.findUnique).mockResolvedValue({ attorneyId: 'att-other', assessmentId: 'asm-1' } as any)

      const res = await request(app).get('/v1/attorney-dashboard/messaging/chat-room/room-1/messages').set(auth)

      expect(res.status).toBe(404)
    })
  })

  it('refuses closing a case to a role without manage_assigned_cases', async () => {
    asMember('intake_specialist')

    const res = await request(app).post('/v1/attorney-dashboard/leads/lead-1/close').set(auth).send({})

    expect(res.status).toBe(403)
    expect(res.body.code).toBe('FIRM_PERMISSION_DENIED')
  })

  it('refuses renaming a case to a role without manage_assigned_cases', async () => {
    asMember('legal_assistant')

    const res = await request(app).patch('/v1/attorney-dashboard/leads/lead-1/case-name').set(auth).send({ caseName: 'x' })

    expect(res.body.code).toBe('FIRM_PERMISSION_DENIED')
  })

  it('refuses a record request to a role without Documents & records', async () => {
    asMember('billing_admin')

    const res = await request(app)
      .post('/v1/attorney-dashboard/leads/lead-1/document-request')
      .set(auth)
      .send({ requestedDocs: ['medical_records'] })

    expect(res.body.code).toBe('FIRM_PERMISSION_DENIED')
  })

  it("schedules an intake specialist's consult on behalf of the lead attorney", async () => {
    asMember('intake_specialist')
    vi.mocked((prisma as any).attorney.findUnique).mockResolvedValue({ id: 'att-main', lawFirmId: 'firm-1' } as any)
    vi.mocked((prisma as any).assessment.findUnique).mockResolvedValue({ userId: null } as any)

    const res = await request(app)
      .post('/v1/attorney-dashboard/leads/lead-1/schedule-consult')
      .set(auth)
      .send({ date: '2099-01-01', time: '2:00 PM', meetingType: 'phone' })

    // Past auth, the permission gate and the acting-attorney lookup; stops on the mock's missing plaintiff.
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/Plaintiff user not found/)
  })

  it('asks for a lead attorney when the case has none', async () => {
    asMember('intake_specialist')
    lead({ assignedAttorneyId: null })

    const res = await request(app)
      .post('/v1/attorney-dashboard/leads/lead-1/schedule-consult')
      .set(auth)
      .send({ date: '2099-01-01', time: '2:00 PM' })

    expect(res.status).toBe(409)
  })

  it("never acts on behalf of another firm's attorney", async () => {
    asMember('intake_specialist')
    vi.mocked((prisma as any).attorney.findUnique).mockResolvedValue({ id: 'att-main', lawFirmId: 'firm-2' } as any)

    const res = await request(app)
      .post('/v1/attorney-dashboard/leads/lead-1/document-request')
      .set(auth)
      .send({ requestedDocs: ['medical_records'] })

    expect(res.status).toBe(409)
  })
})

describe('GET /v1/attorney-dashboard/access', () => {
  it('reports the manage action', async () => {
    asMember('intake_specialist')

    const res = await request(app).get('/v1/attorney-dashboard/access').set(auth)

    expect(res.body.actions).toMatchObject({ manage: false, schedule: true, request: true, billing: false })
  })
})
