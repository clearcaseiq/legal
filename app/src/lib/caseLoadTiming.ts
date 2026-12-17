/**
 * Timing for opening a case workspace.
 *
 * Each step is a `performance.mark`, so it shows in the Chrome Performance
 * panel. `start` is taken when the page's load effect runs, so its offset from
 * navigation covers sign-in bootstrap, script download and parse, and the lazy
 * route chunk. The rest are measured from `start`.
 *
 * Add `?perf=1` to the URL (or set localStorage `cciq_perf` to `1`) to print a
 * summary. `window.__cciqCaseLoad` keeps the last run for scripted checks.
 */
type CaseLoadRun = { leadId: string; navToStartMs: number; steps: Record<string, number> }

let current: CaseLoadRun | null = null

function verbose(): boolean {
  try {
    return new URLSearchParams(window.location.search).get('perf') === '1' || localStorage.getItem('cciq_perf') === '1'
  } catch {
    return false
  }
}

export function markCaseLoad(leadId: string, step: string, finish = false): void {
  if (typeof window === 'undefined' || typeof performance === 'undefined') return
  const now = performance.now()
  if (step === 'start' || !current || current.leadId !== leadId) {
    current = { leadId, navToStartMs: Math.round(now), steps: {} }
  }
  const startedAt = current.navToStartMs
  if (current.steps[step] !== undefined) return
  current.steps[step] = Math.round(now - startedAt)
  try {
    performance.mark(`case-load:${step}`)
  } catch {
    /* marks are diagnostics only */
  }
  ;(window as any).__cciqCaseLoad = current
  if (finish && verbose()) {
    console.info('[case-load]', { navigationToStartMs: current.navToStartMs, ...current.steps })
  }
}
