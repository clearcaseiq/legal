import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./prisma', () => {
  const prisma: any = { $executeRaw: vi.fn(), $queryRaw: vi.fn() }
  prisma.$transaction = vi.fn((fn: any) => fn(prisma))
  return { prisma }
})
vi.mock('./demand-style', () => ({ firmIdForAssessment: vi.fn(async () => 'firm-a') }))

import { prisma } from './prisma'
import {
  DemandGenerationBusyError,
  DemandLeaseLostError,
  demandLockName,
  isAutoDraftCoolingDown,
  withDemandGenerationLock,
} from './demand-generation-lock'

const exec = prisma.$executeRaw as unknown as ReturnType<typeof vi.fn>
const query = prisma.$queryRaw as unknown as ReturnType<typeof vi.fn>
const sqlOf = (call: unknown[]) => (call[0] as TemplateStringsArray).join('?')

describe('withDemandGenerationLock', () => {
  beforeEach(() => {
    exec.mockReset()
    query.mockReset()
  })

  it('runs the work and deletes only its own lease afterwards', async () => {
    exec.mockResolvedValue(1)
    const result = await withDemandGenerationLock({ assessmentId: 'a1' }, async () => 'drafted')

    expect(result).toBe('drafted')
    const [claim, release] = exec.mock.calls
    expect(sqlOf(claim)).toContain('ON CONFLICT ("name") DO UPDATE')
    expect(sqlOf(claim)).toContain('scheduler_leases."expiresAt" < now()')
    expect(claim).toContain('demand-gen:firm-a:a1')
    expect(sqlOf(release)).toContain('DELETE FROM scheduler_leases')
    // Released with the same random token it was claimed with.
    expect(release[2]).toBe(claim[2])
  })

  it('refuses without running the work when another holder has the case', async () => {
    exec.mockResolvedValueOnce(0)
    const work = vi.fn()
    await expect(withDemandGenerationLock({ assessmentId: 'a1' }, work)).rejects.toBeInstanceOf(DemandGenerationBusyError)
    expect(work).not.toHaveBeenCalled()
    expect(exec).toHaveBeenCalledTimes(1)
  })

  it('releases the lease when generation fails', async () => {
    exec.mockResolvedValue(1)
    await expect(
      withDemandGenerationLock({ assessmentId: 'a1' }, async () => {
        throw new Error('model down')
      }),
    ).rejects.toThrow('model down')
    expect(sqlOf(exec.mock.calls[1])).toContain('DELETE FROM scheduler_leases')
  })

  it('renews the lease while a slow generation is still running', async () => {
    vi.useFakeTimers()
    try {
      exec.mockResolvedValue(1)
      let finish!: () => void
      const running = withDemandGenerationLock(
        { assessmentId: 'a1' },
        () => new Promise<void>((resolve) => (finish = resolve)),
      )
      await vi.advanceTimersByTimeAsync(65_000)
      const renewals = exec.mock.calls.filter((c) => sqlOf(c).includes('UPDATE scheduler_leases'))
      expect(renewals).toHaveLength(2)
      finish()
      await running
    } finally {
      vi.useRealTimers()
    }
  })

  it('persists only after re-checking its own unexpired lease in the same transaction', async () => {
    exec.mockResolvedValue(1)
    const write = vi.fn(async () => 'saved')
    await withDemandGenerationLock({ assessmentId: 'a1' }, (lease) => lease.persist(write))
    const [claim, check] = exec.mock.calls
    expect(sqlOf(check)).toContain('UPDATE scheduler_leases')
    expect(sqlOf(check)).toContain('"holder" = ?')
    expect(sqlOf(check)).toContain('"expiresAt" > now()')
    expect(check[3]).toBe(claim[2])
    expect(write).toHaveBeenCalledTimes(1)
  })

  it('writes nothing when the lease was lost before persisting', async () => {
    exec.mockResolvedValueOnce(1).mockResolvedValueOnce(0).mockResolvedValue(1)
    const write = vi.fn()
    await expect(withDemandGenerationLock({ assessmentId: 'a1' }, (lease) => lease.persist(write))).rejects.toBeInstanceOf(DemandLeaseLostError)
    expect(write).not.toHaveBeenCalled()
  })

  it('scopes lease names by tenant so firms never share a key', () => {
    expect(demandLockName('firm-a', 'case-1')).not.toBe(demandLockName('firm-b', 'case-1'))
    expect(demandLockName(null, 'case-1')).toBe('demand-gen:unassigned:case-1')
    expect(demandLockName('firm-a', 'case-1', 'autodraft-cooldown')).toBe('demand-autodraft-cooldown:firm-a:case-1')
  })

  it('reads the auto-draft cooldown from the shared table', async () => {
    query.mockResolvedValueOnce([{ holder: 'cooldown' }]).mockResolvedValueOnce([])
    expect(await isAutoDraftCoolingDown({ assessmentId: 'a1', tenantId: 'firm-a' })).toBe(true)
    expect(await isAutoDraftCoolingDown({ assessmentId: 'a1', tenantId: 'firm-a' })).toBe(false)
  })
})
