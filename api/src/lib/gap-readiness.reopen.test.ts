import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./prisma', () => ({
  prisma: {
    evidenceFile: { count: vi.fn() },
    caseTask: { findMany: vi.fn(), updateMany: vi.fn() },
  },
}))

import { prisma } from './prisma'
import { reopenTasksAfterEvidenceWithdrawn } from './gap-readiness'

const autoClosed = {
  id: 't1',
  title: 'Secure police report',
  checkpointType: 'police_report',
  notes: 'Case Coach: needed.\nAuto-completed — verified police report is on file.',
}

describe('reopenTasksAfterEvidenceWithdrawn', () => {
  beforeEach(() => {
    vi.mocked(prisma.caseTask.findMany).mockResolvedValue([autoClosed] as never)
    vi.mocked(prisma.caseTask.updateMany).mockResolvedValue({ count: 1 } as never)
  })

  it('reopens a task it closed when the only verified report is pulled back', async () => {
    vi.mocked(prisma.evidenceFile.count).mockResolvedValue(0 as never)
    await expect(reopenTasksAfterEvidenceWithdrawn('a1', 'police_report', 'report.pdf')).resolves.toBe(1)
    const call = vi.mocked(prisma.caseTask.updateMany).mock.calls[0]?.[0] as any
    expect(call.data.status).toBe('open')
    expect(call.data.notes).toContain('report.pdf was marked as needing follow-up')
  })

  it('leaves tasks done while another verified report remains', async () => {
    vi.mocked(prisma.evidenceFile.count).mockResolvedValue(1 as never)
    vi.mocked(prisma.caseTask.updateMany).mockClear()
    await expect(reopenTasksAfterEvidenceWithdrawn('a1', 'police_report', 'report.pdf')).resolves.toBe(0)
    expect(prisma.caseTask.updateMany).not.toHaveBeenCalled()
  })

  it('ignores categories no gap depends on', async () => {
    vi.mocked(prisma.evidenceFile.count).mockClear()
    await expect(reopenTasksAfterEvidenceWithdrawn('a1', 'correspondence', 'letter.pdf')).resolves.toBe(0)
    expect(prisma.evidenceFile.count).not.toHaveBeenCalled()
  })
})
