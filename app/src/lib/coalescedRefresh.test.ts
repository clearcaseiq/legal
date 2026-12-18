import { describe, expect, it, vi } from 'vitest'
import { createCoalescedRefresh } from './coalescedRefresh'

/** A fetcher whose calls are resolved by hand, recording the signal each one got. */
function controllableFetcher<T>() {
  const calls: Array<{ signal: AbortSignal; resolve: (v: T) => void; reject: (e: unknown) => void }> = []
  const fetcher = vi.fn((signal: AbortSignal) => {
    return new Promise<T>((resolve, reject) => {
      calls.push({ signal, resolve, reject })
      signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
    })
  })
  return { fetcher, calls }
}

const flush = () => new Promise((r) => setTimeout(r, 0))

describe('createCoalescedRefresh', () => {
  it('shares one request between a poll and a first load', async () => {
    const { fetcher, calls } = controllableFetcher<string>()
    const r = createCoalescedRefresh(fetcher)
    const a = r.request()
    const b = r.request()
    expect(fetcher).toHaveBeenCalledTimes(1)
    calls[0].resolve('v1')
    await expect(a).resolves.toBe('v1')
    await expect(b).resolves.toBe('v1')
  })

  it('a save during a poll gets a follow-up read, not the stale in-flight one', async () => {
    const { fetcher, calls } = controllableFetcher<string>()
    const r = createCoalescedRefresh(fetcher)
    const poll = r.request()
    const save = r.request({ fresh: true })
    expect(fetcher).toHaveBeenCalledTimes(1)

    calls[0].resolve('before-save')
    await expect(poll).resolves.toBe('before-save')
    await flush()
    expect(fetcher).toHaveBeenCalledTimes(2)
    calls[1].resolve('after-save')
    await expect(save).resolves.toBe('after-save')
  })

  it('folds simultaneous saves into a single follow-up', async () => {
    const { fetcher, calls } = controllableFetcher<string>()
    const r = createCoalescedRefresh(fetcher)
    r.request()
    const saves = [r.request({ fresh: true }), r.request({ fresh: true }), r.request({ fresh: true })]
    calls[0].resolve('old')
    await flush()
    expect(fetcher).toHaveBeenCalledTimes(2)
    calls[1].resolve('new')
    await expect(Promise.all(saves)).resolves.toEqual(['new', 'new', 'new'])
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('a save with nothing in flight starts its own read immediately', async () => {
    const { fetcher, calls } = controllableFetcher<string>()
    const r = createCoalescedRefresh(fetcher)
    const save = r.request({ fresh: true })
    expect(fetcher).toHaveBeenCalledTimes(1)
    calls[0].resolve('v')
    await expect(save).resolves.toBe('v')
  })

  it('a save made during the follow-up queues another follow-up', async () => {
    const { fetcher, calls } = controllableFetcher<string>()
    const r = createCoalescedRefresh(fetcher)
    r.request()
    const first = r.request({ fresh: true })
    calls[0].resolve('a')
    await flush()
    const second = r.request({ fresh: true })
    calls[1].resolve('b')
    await expect(first).resolves.toBe('b')
    await flush()
    expect(fetcher).toHaveBeenCalledTimes(3)
    calls[2].resolve('c')
    await expect(second).resolves.toBe('c')
  })

  it('cancelling one waiter leaves the shared request running for the others', async () => {
    const { fetcher, calls } = controllableFetcher<string>()
    const r = createCoalescedRefresh(fetcher)
    const poll = new AbortController()
    const polled = r.request({ signal: poll.signal })
    const loaded = r.request()
    poll.abort()
    await expect(polled).resolves.toBeUndefined()
    expect(calls[0].signal.aborted).toBe(false)
    calls[0].resolve('v')
    await expect(loaded).resolves.toBe('v')
  })

  it('aborts the network request once every waiter has cancelled', async () => {
    const { fetcher, calls } = controllableFetcher<string>()
    const r = createCoalescedRefresh(fetcher)
    const poll = new AbortController()
    const polled = r.request({ signal: poll.signal })
    poll.abort()
    await expect(polled).resolves.toBeUndefined()
    expect(calls[0].signal.aborted).toBe(true)
    // The next caller is not handed the aborted request.
    const next = r.request()
    expect(fetcher).toHaveBeenCalledTimes(2)
    calls[1].resolve('fresh')
    await expect(next).resolves.toBe('fresh')
  })

  it('does not start a follow-up nobody is waiting for any more', async () => {
    const { fetcher, calls } = controllableFetcher<string>()
    const r = createCoalescedRefresh(fetcher)
    r.request()
    const save = new AbortController()
    const saved = r.request({ fresh: true, signal: save.signal })
    save.abort()
    await expect(saved).resolves.toBeUndefined()
    calls[0].resolve('v')
    await flush()
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('an already-aborted signal never starts a request', async () => {
    const { fetcher } = controllableFetcher<string>()
    const r = createCoalescedRefresh(fetcher)
    const c = new AbortController()
    c.abort()
    await expect(r.request({ signal: c.signal })).resolves.toBeUndefined()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('a failed read rejects its waiters but still runs the queued follow-up', async () => {
    const { fetcher, calls } = controllableFetcher<string>()
    const r = createCoalescedRefresh(fetcher)
    const poll = r.request()
    const save = r.request({ fresh: true })
    calls[0].reject(new Error('503'))
    await expect(poll).rejects.toThrow('503')
    await flush()
    expect(fetcher).toHaveBeenCalledTimes(2)
    calls[1].resolve('recovered')
    await expect(save).resolves.toBe('recovered')
  })

  it('a failed read does not retry on its own, and the next call starts clean', async () => {
    const { fetcher, calls } = controllableFetcher<string>()
    const r = createCoalescedRefresh(fetcher)
    const first = r.request()
    calls[0].reject(new Error('500'))
    await expect(first).rejects.toThrow('500')
    await flush()
    expect(fetcher).toHaveBeenCalledTimes(1)
    const again = r.request()
    calls[1].resolve('ok')
    await expect(again).resolves.toBe('ok')
  })

  it('a fetcher that throws synchronously rejects instead of wedging the queue', async () => {
    let n = 0
    const r = createCoalescedRefresh(async () => {
      n += 1
      if (n === 1) throw new Error('boom')
      return 'ok'
    })
    await expect(r.request()).rejects.toThrow('boom')
    await expect(r.request()).resolves.toBe('ok')
  })

  it('case switch / unmount: dispose aborts in-flight work and settles every waiter empty', async () => {
    const { fetcher, calls } = controllableFetcher<string>()
    const r = createCoalescedRefresh(fetcher)
    const load = r.request()
    const save = r.request({ fresh: true })
    r.dispose()
    expect(calls[0].signal.aborted).toBe(true)
    await expect(load).resolves.toBeUndefined()
    await expect(save).resolves.toBeUndefined()
    await flush()
    expect(fetcher).toHaveBeenCalledTimes(1)
    await expect(r.request()).resolves.toBeUndefined()
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('a late response for a disposed case is never delivered', async () => {
    let release!: (v: string) => void
    const r = createCoalescedRefresh(() => new Promise<string>((res) => (release = res)))
    const load = r.request()
    r.dispose()
    release('previous-case')
    await expect(load).resolves.toBeUndefined()
  })
})
