import { describe, it, expect, vi, beforeEach } from 'vitest'

const { notificationFindUnique, notificationUpdate } = vi.hoisted(() => ({
  notificationFindUnique: vi.fn(),
  notificationUpdate: vi.fn(),
}))

vi.mock('../prisma', () => ({
  prisma: {
    signatureNotification: { findUnique: notificationFindUnique, update: notificationUpdate },
  },
}))

vi.mock('../logger', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}))

describe('requeueFailedSignatureNotification', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    notificationUpdate.mockResolvedValue({})
  })

  it('requeues failed notifications', async () => {
    notificationFindUnique.mockResolvedValue({ id: 'n1', status: 'failed', kind: 'signed_copy_ready' })
    const { requeueFailedSignatureNotification } = await import('./signature-notification-outbox')
    const result = await requeueFailedSignatureNotification('n1')
    expect(result).toEqual({ ok: true, id: 'n1', kind: 'signed_copy_ready' })
    expect(notificationUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'n1' },
        data: expect.objectContaining({ status: 'queued', attemptCount: 0 }),
      }),
    )
  })

  it('rejects requeue when notification is not failed', async () => {
    notificationFindUnique.mockResolvedValue({ id: 'n1', status: 'sent', kind: 'sent' })
    const { requeueFailedSignatureNotification } = await import('./signature-notification-outbox')
    await expect(requeueFailedSignatureNotification('n1')).rejects.toThrow(/Cannot requeue/)
  })
})
