import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Prisma } from '@prisma/client'

vi.mock('./prisma', () => ({
  prisma: {
    evidenceFile: { findMany: vi.fn() },
    caseTask: { findMany: vi.fn(), updateMany: vi.fn() },
  },
}))

import { prisma } from './prisma'
import { closeTasksAnsweredByVerifiedEvidence, reopenTasksAfterEvidenceWithdrawn } from './gap-readiness'

const autoClosed = {
  id: 't1',
  title: 'Secure police report',
  checkpointType: 'police_report',
  notes: 'Case Coach: needed.\nAuto-completed — received police report is on file.',
}
const flagged = { category: 'police_report', isVerified: false, annotations: [{ anchor: 'needs_follow_up' }] }

describe('reopenTasksAfterEvidenceWithdrawn', () => {
  beforeEach(() => {
    vi.mocked(prisma.caseTask.findMany).mockResolvedValue([autoClosed] as never)
    vi.mocked(prisma.caseTask.updateMany).mockClear().mockResolvedValue({ count: 1 } as never)
  })

  it('reopens a task it closed when the only report is flagged for follow-up', async () => {
    vi.mocked(prisma.evidenceFile.findMany).mockResolvedValue([flagged] as never)
    await expect(reopenTasksAfterEvidenceWithdrawn('a1', 'police_report', 'report.pdf')).resolves.toBe(1)
    const call = vi.mocked(prisma.caseTask.updateMany).mock.calls[0]?.[0] as any
    expect(call.data.status).toBe('open')
    expect(call.data.notes).toContain('report.pdf was marked as needing follow-up')
    expect(call.data.notes).toContain('Auto-completed — received police report is on file.')
  })

  it('leaves tasks done while another usable report remains', async () => {
    vi.mocked(prisma.evidenceFile.findMany).mockResolvedValue([flagged, { category: 'police_report', isVerified: false }] as never)
    await expect(reopenTasksAfterEvidenceWithdrawn('a1', 'police_report', 'report.pdf')).resolves.toBe(0)
    expect(prisma.caseTask.updateMany).not.toHaveBeenCalled()
  })

  it('ignores categories no gap depends on', async () => {
    vi.mocked(prisma.evidenceFile.findMany).mockClear()
    await expect(reopenTasksAfterEvidenceWithdrawn('a1', 'correspondence', 'letter.pdf')).resolves.toBe(0)
    expect(prisma.evidenceFile.findMany).not.toHaveBeenCalled()
  })
})

describe('closeTasksAnsweredByVerifiedEvidence tiers', () => {
  const coach = (id: string, title: string) => ({ id, title, checkpointType: 'police_report', notes: null, taskType: 'coach' })

  beforeEach(() => {
    vi.mocked(prisma.caseTask.updateMany).mockClear().mockResolvedValue({ count: 1 } as never)
  })

  it('a received report closes the collection task but not the review task', async () => {
    vi.mocked(prisma.caseTask.findMany).mockResolvedValue([coach('c', 'Secure police report'), coach('r', 'Review police report')] as never)
    vi.mocked(prisma.evidenceFile.findMany).mockResolvedValue([{ category: 'police_report', isVerified: false }] as never)
    await closeTasksAnsweredByVerifiedEvidence('a1')
    const ids = vi.mocked(prisma.caseTask.updateMany).mock.calls.map((c: any) => c[0].where.id)
    expect(ids).toEqual(['c'])
  })

  it('a verified report closes both', async () => {
    vi.mocked(prisma.caseTask.findMany).mockResolvedValue([coach('c', 'Secure police report'), coach('r', 'Review police report')] as never)
    vi.mocked(prisma.evidenceFile.findMany).mockResolvedValue([{ category: 'police_report', isVerified: true }] as never)
    await closeTasksAnsweredByVerifiedEvidence('a1')
    const calls = vi.mocked(prisma.caseTask.updateMany).mock.calls.map((c: any) => [c[0].where.id, c[0].data.notes])
    expect(calls.map((c) => c[0]).sort()).toEqual(['c', 'r'])
    expect(calls.find((c) => c[0] === 'r')![1]).toContain('Auto-completed — verified police report')
  })

  it('releases the task slot in the worker transaction and propagates write failures', async () => {
    const tx = {
      evidenceFile: { findMany: vi.fn().mockResolvedValue([{ category: 'police_report', isVerified: true }]) },
      caseTask: {
        findMany: vi.fn().mockImplementation(async () => [coach('r', 'Review police report')]),
        updateMany: vi.fn().mockResolvedValueOnce({ count: 1 }).mockRejectedValueOnce(new Error('synthetic write failure')),
      },
    }
    const db = tx as unknown as Prisma.TransactionClient
    await expect(closeTasksAnsweredByVerifiedEvidence('a1', db)).resolves.toBe(1)
    expect(tx.caseTask.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'done', openWorkSlot: null }),
    }))
    expect(prisma.caseTask.updateMany).not.toHaveBeenCalled()
    await expect(closeTasksAnsweredByVerifiedEvidence('a1', db)).rejects.toThrow('synthetic write failure')
  })
})
