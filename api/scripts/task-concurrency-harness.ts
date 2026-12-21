/**
 * Race task creation, demand auto-drafting, evidence withdrawal and status
 * reconciliation across separate OS processes against a real Postgres, then
 * check the invariants the task workspace depends on.
 *
 * Each phase spawns worker processes that start on the same tick and call the
 * same library code the API uses (Prisma slot middleware, workflow reconcile,
 * the demand generation lease). Only the LLM narration is replaced by a fixed
 * draft. Writes go only to the database named in DATABASE_URL, which must be a
 * scratch database: the script refuses anything but localhost.
 *
 *   DATABASE_URL=postgresql://…@localhost:…/scratch npx tsx scripts/task-concurrency-harness.ts
 *
 * HARNESS_PRISMA_CLIENT optionally points `@prisma/client` at a client generated
 * from this branch's schema, for checkouts whose shared client is older.
 */
import Module from 'node:module'
import { spawn } from 'node:child_process'

const clientOverride = process.env.HARNESS_PRISMA_CLIENT
if (clientOverride) {
  const original = (Module as any)._resolveFilename
  ;(Module as any)._resolveFilename = function (request: string, ...rest: any[]) {
    if (request === '@prisma/client') return original.call(this, clientOverride, ...rest)
    return original.call(this, request, ...rest)
  }
}

const url = new URL(String(process.env.DATABASE_URL || ''))
if (!['localhost', '127.0.0.1'].includes(url.hostname)) {
  throw new Error('task-concurrency-harness only runs against a localhost scratch database')
}

/* eslint-disable @typescript-eslint/no-var-requires */
const { prisma } = require('../src/lib/prisma')
const reconcile = require('../src/lib/workflow-reconcile')
const gaps = require('../src/lib/gap-readiness')
const lock = require('../src/lib/demand-generation-lock')
const authority = require('../src/lib/data-authority')
const sol = require('../src/lib/sol-lifecycle')
const workSlots = require('../src/lib/task-work-slot')
/* eslint-enable @typescript-eslint/no-var-requires */
const RETAINER_TITLE = 'Send retainer to client'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const POLICE_TITLE = 'Request police / incident report'
const APPROVE_TITLE = 'Attorney review & approve demand'

type Ctx = { assessmentId: string; userId: string; fileId: string; items: Record<string, string> }

async function worker(role: string, ctx: Ctx, startAt: number, rounds: number) {
  await sleep(Math.max(0, startAt - Date.now()))
  const out: any = { role, pid: process.pid, ids: [] as string[], outcomes: [] as string[] }
  for (let i = 0; i < rounds; i++) {
    if (role === 'create') {
      const police = await prisma.caseTask.create({
        data: { assessmentId: ctx.assessmentId, title: POLICE_TITLE, status: 'open', sourceTemplateStepId: `wfitem:${ctx.items.police}` },
        select: { id: true },
      })
      const approve = await prisma.caseTask.create({
        data: { assessmentId: ctx.assessmentId, title: APPROVE_TITLE, status: 'open' },
        select: { id: true },
      })
      out.ids.push(police.id, approve.id)
    } else if (role === 'demand') {
      try {
        await lock.withDemandGenerationLock({ assessmentId: ctx.assessmentId, tenantId: null }, (lease: any) =>
          lease.persist((tx: any) =>
            tx.demandLetter.create({
              data: {
                assessmentId: ctx.assessmentId,
                autoDraftKey: ctx.assessmentId,
                targetAmount: 50000,
                recipient: '{}',
                content: 'Harness draft',
                status: 'DRAFT',
                origin: 'ai',
              },
            }),
          ),
        )
        out.outcomes.push('drafted')
        await authority.recordCaseChange({
          assessmentId: ctx.assessmentId,
          source: 'rose_ai',
          action: 'demand_generated',
          entityType: 'demand',
          summary: 'harness draft',
          actor: { type: 'ai', label: 'Rose' },
        })
      } catch (error: any) {
        out.outcomes.push(error?.name === 'DemandGenerationBusyError' ? 'busy' : error?.code === 'P2002' ? 'duplicate' : `error:${error?.message}`)
      }
    } else if (role === 'withdraw') {
      const flag = i % 2 === 0
      await prisma.evidenceFile.update({ where: { id: ctx.fileId }, data: { isVerified: false } })
      await prisma.evidenceAnnotation.create({
        data: { evidenceFileId: ctx.fileId, authorId: ctx.userId, content: 'harness', anchor: flag ? 'needs_follow_up' : 'reviewed' },
      })
      if (flag) await gaps.reopenTasksAfterEvidenceWithdrawn(ctx.assessmentId, 'police_report', 'report.pdf')
      await reconcile.reconcileWorkflowProgress(ctx.assessmentId)
      out.outcomes.push(flag ? 'flagged' : 'restored')
    } else if (role === 'reconcile') {
      await reconcile.reconcileWorkflowProgress(ctx.assessmentId)
      out.outcomes.push('reconciled')
    } else if (role.startsWith('sol-')) {
      // Each worker corrects to its own dates, so every correction is distinguishable.
      const n = Number(role.slice(4))
      const date = new Date(Date.UTC(2028, n, 1 + i))
      await sol.amendSolDate(ctx.assessmentId, {
        kind: 'corrected',
        solDate: date,
        reason: `harness worker ${n} round ${i}`,
        actorRole: 'attorney',
        actorName: `Attorney ${n}`,
      })
      if (i === 0) await sol.recordSolOutcome(ctx.assessmentId, { kind: 'filed', actorRole: 'staff', actorName: `Clerk ${n}` })
      out.outcomes.push('corrected')
    } else if (role === 'engines') {
      // The same once-per-case work from every engine and write path at once.
      const a = ctx.assessmentId
      await prisma.caseTask.create({ data: { assessmentId: a, title: RETAINER_TITLE, status: 'open', sourceTemplateStepId: `wfitem:${ctx.items.retainer}` } })
      await prisma.caseTask.create({ data: { assessmentId: a, title: 'Get the retainer signed', status: 'open', taskType: 'coach', notes: 'coachKey=send_retainer' } })
      await prisma.caseTask.create({ data: { assessmentId: a, title: 'Retainer', status: 'open', checkpointType: 'send_retainer' } })
      await prisma.caseTask.createMany({ data: [{ assessmentId: a, title: RETAINER_TITLE, status: 'open' }] })
      await prisma.$transaction(async (tx: any) => {
        await tx.caseTask.create({ data: { assessmentId: a, title: RETAINER_TITLE, status: 'open' } })
      })
      out.outcomes.push('raised')
    } else if (role === 'sweep') {
      const r = await workSlots.reconcileOpenWorkSlots(prisma, ctx.assessmentId)
      out.outcomes.push(`folded:${r.folded}`)
    }
  }
  await sleep(1500) // let fire-and-forget reconciles from recordCaseChange finish
  process.stdout.write(`RESULT ${JSON.stringify(out)}\n`)
  await prisma.$disconnect()
}

function runWorkers(roles: Array<[string, number]>, ctx: Ctx): Promise<any[]> {
  const startAt = Date.now() + 4000
  return Promise.all(
    roles.map(
      ([role, rounds]) =>
        new Promise<any>((resolve, reject) => {
          const child = spawn(process.execPath, [...process.execArgv, __filename, 'worker', role, JSON.stringify(ctx), String(startAt), String(rounds)], {
            env: process.env,
            stdio: ['ignore', 'pipe', 'inherit'],
          })
          let buf = ''
          child.stdout.on('data', (d) => (buf += d))
          child.on('exit', (code) => {
            const line = buf.split('\n').find((l) => l.startsWith('RESULT '))
            if (code !== 0 || !line) return reject(new Error(`${role} worker exited ${code}: ${buf.slice(-500)}`))
            resolve(JSON.parse(line.slice(7)))
          })
        }),
    ),
  )
}

const failures: string[] = []
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures.push(name)
}

async function setup(): Promise<Ctx> {
  const stamp = Date.now()
  const user = await prisma.user.create({ data: { email: `harness-${stamp}@example.test`, firstName: 'Harness', lastName: 'User' } })
  const assessment = await prisma.assessment.create({
    data: { userId: user.id, claimType: 'auto', venueState: 'CA', facts: '{}' },
  })
  const wf = await prisma.caseWorkflow.create({ data: { assessmentId: assessment.id, name: 'Harness workflow' } })
  const items: Record<string, string> = {}
  for (const [key, title] of [
    ['police', POLICE_TITLE],
    ['draft', 'Draft demand letter'],
    ['approve', APPROVE_TITLE],
    ['send', 'Send demand to carrier'],
    ['retainer', 'Send retainer to client'],
  ]) {
    const item = await prisma.caseWorkflowItem.create({
      data: { caseWorkflowId: wf.id, stageName: 'Demand', title, status: 'pending', stepType: 'task' },
    })
    items[key] = item.id
  }
  const file = await prisma.evidenceFile.create({
    data: {
      userId: user.id,
      assessmentId: assessment.id,
      originalName: 'report.pdf',
      filename: 'report.pdf',
      mimetype: 'application/pdf',
      size: 1,
      filePath: 'x',
      fileUrl: 'x',
      category: 'other',
      processingStatus: 'completed',
    },
  })
  return { assessmentId: assessment.id, userId: user.id, fileId: file.id, items }
}

async function main() {
  const ctx = await setup()
  const tasks = () => prisma.caseTask.findMany({ where: { assessmentId: ctx.assessmentId }, orderBy: { createdAt: 'asc' } })
  const item = (key: string) => prisma.caseWorkflowItem.findUnique({ where: { id: ctx.items[key] } })

  console.log('\n— Phase 1: 4 processes × 10 rounds create the same automated tasks')
  const created = await runWorkers([['create', 10], ['create', 10], ['create', 10], ['create', 10]], ctx)
  const all = await tasks()
  const openPolice = all.filter((t: any) => t.title === POLICE_TITLE && t.status === 'open')
  const openApprove = all.filter((t: any) => t.title === APPROVE_TITLE && t.status === 'open')
  check('one open police-report task', openPolice.length === 1, `${openPolice.length} open`)
  check('one open approve-demand task', openApprove.length === 1, `${openApprove.length} open`)
  const returned = new Set(created.flatMap((w) => w.ids))
  check('every losing insert returned the slot holder', returned.size === 2, `${returned.size} distinct ids from 80 creates`)

  console.log('\n— Phase 2: 4 processes auto-draft the demand while 2 reconcile')
  await prisma.caseTask.create({ data: { assessmentId: ctx.assessmentId, title: 'Draft demand letter', status: 'open', sourceTemplateStepId: `wfitem:${ctx.items.draft}` } })
  const drafted = await runWorkers([['demand', 3], ['demand', 3], ['demand', 3], ['demand', 3], ['reconcile', 6], ['reconcile', 6]], ctx)
  await reconcile.reconcileWorkflowProgress(ctx.assessmentId)
  const letters = await prisma.demandLetter.count({ where: { assessmentId: ctx.assessmentId } })
  const outcomes = drafted.flatMap((w) => w.outcomes).filter((o: string) => o !== 'reconciled')
  check('exactly one demand letter', letters === 1, `${letters} letters; outcomes ${JSON.stringify(countBy(outcomes))}`)
  check('no worker errored', !outcomes.some((o: string) => o.startsWith('error')))
  check('draft step done', (await item('draft'))?.status === 'done')
  check('approve step still pending (a draft is not approval)', (await item('approve'))?.status === 'pending')
  check('send step still pending', (await item('send'))?.status === 'pending')
  const draftTask = (await tasks()).find((t: any) => t.title === 'Draft demand letter')
  const closeNotes = String(draftTask?.notes || '').split('\n').filter((l) => l.startsWith('Auto-completed') || l.startsWith('Closed with')).length
  check('draft task closed exactly once', draftTask?.status === 'done' && closeNotes === 1, `status ${draftTask?.status}, ${closeNotes} close notes`)
  check('approve task still open', (await tasks()).filter((t: any) => t.title === APPROVE_TITLE && t.status === 'open').length === 1)

  console.log('\n— Phase 3: one process flags/restores the only police report while 3 reconcile')
  await prisma.evidenceFile.update({ where: { id: ctx.fileId }, data: { category: 'police_report' } })
  await reconcile.reconcileWorkflowProgress(ctx.assessmentId)
  check('received report completes the police step', (await item('police'))?.status === 'done')
  await runWorkers([['withdraw', 21], ['reconcile', 15], ['reconcile', 15], ['reconcile', 15]], ctx)
  await reconcile.reconcileWorkflowProgress(ctx.assessmentId)
  const policeTasks = (await tasks()).filter((t: any) => t.title === POLICE_TITLE)
  const policeOpen = policeTasks.filter((t: any) => t.status === 'open')
  check('ends flagged: police step reopened', (await item('police'))?.status === 'pending', String((await item('police'))?.status))
  check('ends flagged: exactly one police task open again', policeOpen.length === 1, `${policeOpen.length} open`)
  const notes = String(policeOpen[0]?.notes || '')
  const closes = (notes.match(/Auto-completed from case data/g) || []).length
  const reopens = (notes.match(/Reopened — /g) || []).length
  check('every close on that task was matched by one reopen', closes === reopens && closes > 0, `${closes} closes / ${reopens} reopens`)

  console.log('\n— Phase 4: report restored, then a final reconcile')
  await prisma.evidenceAnnotation.create({ data: { evidenceFileId: ctx.fileId, authorId: ctx.userId, content: 'harness', anchor: 'reviewed' } })
  await reconcile.reconcileWorkflowProgress(ctx.assessmentId)
  check('police step done again', (await item('police'))?.status === 'done')
  check('approve step still pending at the end', (await item('approve'))?.status === 'pending')

  const slots = await prisma.$queryRaw`SELECT "openWorkSlot", count(*)::int AS n FROM case_tasks WHERE "assessmentId" = ${ctx.assessmentId} AND "openWorkSlot" IS NOT NULL GROUP BY 1 HAVING count(*) > 1`
  check('no slot held twice', (slots as any[]).length === 0)

  console.log('\n— Phase 5: 4 attorneys (processes) × 6 rounds correct the same SOL date; staff report a filing')
  await prisma.caseTask.create({
    data: { assessmentId: ctx.assessmentId, title: 'Statute of limitations deadline', taskType: 'statute', deadlineType: 'sol', status: 'open', dueDate: new Date('2028-01-01') },
  })
  await sol.recordSolEvent(ctx.assessmentId, { kind: 'calculated', solDate: new Date('2028-01-01'), actorRole: 'system' })
  await runWorkers([['sol-0', 6], ['sol-1', 6], ['sol-2', 6], ['sol-3', 6]], ctx)
  const events = await sol.loadSolEvents(ctx.assessmentId)
  const corrections = events.filter((e: any) => e.kind === 'corrected')
  check('every correction recorded', corrections.length === 24, `${corrections.length} corrections`)
  // Each correction's "previous" date is exactly the date in force just before it: no lost updates.
  let chainBroken = 0
  for (let i = 0; i < events.length; i++) {
    if (events[i].kind !== 'corrected') continue
    const before = sol.foldSolEvents(events.slice(0, i)).effectiveDate
    if (String(before?.toISOString()) !== String(events[i].previousSolDate?.toISOString())) chainBroken += 1
  }
  check('correction history is a consistent chain', chainBroken === 0, `${chainBroken} corrections recorded a stale previous date`)
  const life = sol.foldSolEvents(events)
  const last = corrections[corrections.length - 1]
  check('effective date is the last correction', life.effectiveDate?.toISOString() === new Date(last.solDate).toISOString())
  const solTask = await prisma.caseTask.findFirst({ where: { assessmentId: ctx.assessmentId, deadlineType: 'sol' } })
  check(
    'SOL task due date matches the history',
    solTask?.dueDate?.toISOString() === life.effectiveDate?.toISOString(),
    `task ${solTask?.dueDate?.toISOString()} vs history ${life.effectiveDate?.toISOString()}`,
  )
  const reports = events.filter((e: any) => e.kind === 'filed')
  check('staff filing reports do not retire the deadline', life.filed === null && life.outcomeNeedsAttorney && solTask?.status === 'open')
  check('concurrent staff reports recorded once', reports.length === 1, `${reports.length} filed rows`)

  console.log('\n— Phase 6: 4 processes raise the same retainer work by every path (workflow, Rose, readiness, createMany, transaction) while 2 sweep')
  const manual = await prisma.caseTask.create({ data: { assessmentId: ctx.assessmentId, title: RETAINER_TITLE, status: 'open', createdById: ctx.userId } })
  await runWorkers([['engines', 5], ['engines', 5], ['engines', 5], ['engines', 5], ['sweep', 10], ['sweep', 10]], ctx)
  await workSlots.reconcileOpenWorkSlots(prisma, ctx.assessmentId)
  const retainer = (await tasks()).filter((t: any) => t.workKey === 'send_retainer')
  const openAuto = retainer.filter((t: any) => t.status === 'open' && !t.createdById)
  const merged = retainer.filter((t: any) => t.mergedIntoId)
  check('one open automated retainer task after the sweep', openAuto.length === 1, `${openAuto.length} open, ${merged.length} folded, ${retainer.length} rows`)
  check('it holds the canonical slot', openAuto[0]?.openWorkSlot === 'key:send_retainer')
  check('every folded task points at the survivor', merged.every((t: any) => t.mergedIntoId === openAuto[0]?.id))
  const mergeAudits = await prisma.auditLog.count({ where: { action: 'task_merged_away', entityId: { in: merged.map((t: any) => t.id) } } })
  check('every folded task has an audit row', mergeAudits >= merged.length, `${mergeAudits} audit rows for ${merged.length} folds`)
  const manualAfter = await prisma.caseTask.findUnique({ where: { id: manual.id } })
  check('the hand-made copy is untouched', manualAfter?.status === 'open' && !manualAfter?.mergedIntoId)
  const doubled = await prisma.$queryRaw`SELECT "openWorkSlot" FROM case_tasks WHERE "assessmentId" = ${ctx.assessmentId} AND "openWorkSlot" IS NOT NULL GROUP BY 1 HAVING count(*) > 1`
  check('no slot held twice after phase 6', (doubled as any[]).length === 0)

  console.log(failures.length ? `\n${failures.length} check(s) failed` : '\nAll checks passed')
  await prisma.$disconnect()
  process.exit(failures.length ? 1 : 0)
}

function countBy(values: string[]) {
  return values.reduce<Record<string, number>>((acc, v) => ((acc[v] = (acc[v] || 0) + 1), acc), {})
}

if (process.argv[2] === 'worker') {
  worker(process.argv[3]!, JSON.parse(process.argv[4]!), Number(process.argv[5]), Number(process.argv[6])).catch((e) => {
    console.error(e)
    process.exit(1)
  })
} else {
  main().catch((e) => {
    console.error(e)
    process.exit(1)
  })
}
