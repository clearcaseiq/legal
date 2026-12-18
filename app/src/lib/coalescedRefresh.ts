/**
 * Share one in-flight read between every caller that wants the same data, and
 * still guarantee that a caller who needs data newer than what is in flight
 * gets it.
 *
 * A poll or a first load joins the request already running. A save (or a
 * server push saying something changed) asks for `fresh` data: the running
 * request may have been read before the write, so one more request is queued
 * behind it. However many fresh asks pile up while it runs, they share that
 * single follow-up, so a burst of saves costs at most two requests.
 *
 * Each caller can cancel its own wait with a signal; the underlying request is
 * aborted only once nobody is waiting on it. `dispose` (case switch, unmount)
 * aborts everything and settles every waiter with `undefined`, so a response
 * for the previous case is never handed to the next one.
 */
export type CoalescedRefreshOptions = {
  /** The caller needs data read after this call, not a read already running. */
  fresh?: boolean
  signal?: AbortSignal
}

export type CoalescedRefresh<T> = {
  /** Resolves with the data, or `undefined` if this wait was cancelled or disposed. Rejects when the request fails. */
  request: (opts?: CoalescedRefreshOptions) => Promise<T | undefined>
  dispose: () => void
}

type Run<T> = {
  controller: AbortController
  waiters: number
  settled: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
}

export function createCoalescedRefresh<T>(fetcher: (signal: AbortSignal) => Promise<T>): CoalescedRefresh<T> {
  let current: Run<T> | null = null
  let trailing: Run<T> | null = null
  let disposed = false

  const newRun = (): Run<T> => {
    let resolve!: (value: T) => void
    let reject!: (error: unknown) => void
    const settled = new Promise<T>((res, rej) => {
      resolve = res
      reject = rej
    })
    // Waiters attach their own handlers; this keeps a run nobody waits on from
    // surfacing as an unhandled rejection.
    settled.catch(() => {})
    return { controller: new AbortController(), waiters: 0, settled, resolve, reject }
  }

  const launch = (run: Run<T>) => {
    current = run
    let pending: Promise<T>
    try {
      pending = fetcher(run.controller.signal)
    } catch (error) {
      pending = Promise.reject(error)
    }
    pending.then(run.resolve, run.reject).finally(() => {
      if (current === run) advance()
    })
  }

  const advance = () => {
    current = null
    const next = trailing
    trailing = null
    if (next && !disposed && next.waiters > 0) launch(next)
  }

  const wait = (run: Run<T>, signal?: AbortSignal): Promise<T | undefined> => {
    run.waiters += 1
    return new Promise<T | undefined>((resolve, reject) => {
      let done = false
      const leave = () => {
        run.waiters -= 1
        signal?.removeEventListener('abort', onAbort)
      }
      const onAbort = () => {
        if (done) return
        done = true
        leave()
        if (run.waiters === 0) {
          run.controller.abort()
          if (current === run) advance()
          else if (trailing === run) trailing = null
        }
        resolve(undefined)
      }
      if (signal?.aborted) {
        onAbort()
        return
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      run.settled.then(
        (value) => {
          if (done) return
          done = true
          leave()
          resolve(disposed || run.controller.signal.aborted ? undefined : value)
        },
        (error) => {
          if (done) return
          done = true
          leave()
          if (disposed || run.controller.signal.aborted) resolve(undefined)
          else reject(error)
        },
      )
    })
  }

  return {
    request(opts = {}) {
      if (disposed) return Promise.resolve(undefined)
      if (!current) {
        const run = newRun()
        const waiting = wait(run, opts.signal)
        if (!run.controller.signal.aborted) launch(run)
        return waiting
      }
      if (!opts.fresh) return wait(current, opts.signal)
      if (!trailing) trailing = newRun()
      return wait(trailing, opts.signal)
    },
    dispose() {
      disposed = true
      const runs = [current, trailing]
      current = null
      trailing = null
      for (const run of runs) {
        if (!run) continue
        run.controller.abort()
        run.reject(new DOMException('Refresh disposed', 'AbortError'))
      }
    },
  }
}
