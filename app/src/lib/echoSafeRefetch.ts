/**
 * Collapse a burst of "please refetch" signals into one request, plus at most
 * one follow-up.
 *
 * The tasks list used to write a row while it was being read. That write pushed
 * `tasks:updated`, sometimes after the HTTP response had already arrived. The
 * page fetched again, and the next fetch wrote again. Calls during the fetch
 * and for `cooldownMs` after it count as that echo. They schedule one follow-up.
 * Anything that arrives during the follow-up is dropped, so the chain stops.
 */
export function createEchoSafeRefetch(run: () => Promise<void>, cooldownMs = 1000): () => Promise<void> {
  let quiet = false
  let sawEcho = false
  let tail: Promise<void> = Promise.resolve()

  return function request(): Promise<void> {
    if (quiet) {
      sawEcho = true
      return tail
    }

    quiet = true
    sawEcho = false
    tail = (async () => {
      try {
        await run()
      } catch {
        /* The page records the failure. A rejected refetch must not retry itself. */
      }
      await new Promise((resolve) => setTimeout(resolve, cooldownMs))
      if (sawEcho) {
        sawEcho = false
        try {
          await run()
        } catch {
          /* same as above */
        }
        await new Promise((resolve) => setTimeout(resolve, cooldownMs))
      }
      // An echo of the follow-up is not another cycle.
      sawEcho = false
      quiet = false
    })()

    return tail
  }
}
