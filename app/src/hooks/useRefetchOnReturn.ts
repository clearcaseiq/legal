import { useEffect, useRef } from 'react'

// `focus` and `visibilitychange` both fire on one alt-tab.
const MIN_GAP_MS = 5000

/**
 * Refetch when the user comes back to the tab, and only then. For data that
 * already arrives by push while the page is open, so nothing needs to tick.
 */
export function useRefetchOnReturn(callback: () => void) {
  const saved = useRef(callback)
  saved.current = callback
  useEffect(() => {
    let last = Date.now()
    const onReturn = () => {
      if (document.visibilityState !== 'visible' || Date.now() - last < MIN_GAP_MS) return
      last = Date.now()
      saved.current()
    }
    document.addEventListener('visibilitychange', onReturn)
    window.addEventListener('focus', onReturn)
    return () => {
      document.removeEventListener('visibilitychange', onReturn)
      window.removeEventListener('focus', onReturn)
    }
  }, [])
}
