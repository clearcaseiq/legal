import { afterEach, describe, expect, it, vi } from 'vitest'
import { createEchoSafeRefetch } from './echoSafeRefetch'

describe('createEchoSafeRefetch', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('runs once for a burst, then one follow-up, and stops even if that follow-up echoes', async () => {
    vi.useFakeTimers()
    const pending: Array<() => void> = []
    let calls = 0
    const refetch = createEchoSafeRefetch(
      () => {
        calls += 1
        return new Promise<void>((resolve) => {
          pending.push(resolve)
        })
      },
      1000,
    )

    const burst = refetch()
    void refetch()
    void refetch()
    void refetch()
    expect(calls).toBe(1)

    pending[0]()
    await vi.advanceTimersByTimeAsync(1000)
    expect(calls).toBe(2)

    // The follow-up is in flight, and the quiet window is still open.
    // More echoes must not schedule a third fetch.
    void refetch()
    void refetch()
    pending[1]()
    await vi.advanceTimersByTimeAsync(1000)
    await burst
    expect(calls).toBe(2)
  })

  it('allows a later refetch after the burst has gone quiet', async () => {
    let calls = 0
    const refetch = createEchoSafeRefetch(async () => {
      calls += 1
    }, 0)

    await refetch()
    await refetch()
    expect(calls).toBe(2)
  })
})
