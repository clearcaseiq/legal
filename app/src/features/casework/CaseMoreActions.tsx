/** The case header's secondary actions, kept out of the way of the case facts. */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Loader2, MoreHorizontal } from 'lucide-react'

export type MoreAction = {
  key: string
  label: string
  icon: ReactNode
  onSelect: () => void
  busy?: boolean
  busyLabel?: string
}

export default function CaseMoreActions({ actions }: { actions: MoreAction[] }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  if (!actions.length) return null
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm font-semibold text-slate-700 shadow-sm transition hover:bg-slate-50"
      >
        <MoreHorizontal className="h-4 w-4" />
        More actions
      </button>
      {open ? (
        <div role="menu" className="absolute right-0 z-20 mt-1 min-w-[12rem] rounded-xl border border-slate-200 bg-white p-1 shadow-lg">
          {actions.map((a) => (
            <button
              key={a.key}
              type="button"
              role="menuitem"
              disabled={a.busy}
              onClick={() => {
                a.onSelect()
                setOpen(false)
              }}
              className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-slate-700 hover:bg-slate-50 disabled:cursor-wait disabled:opacity-60"
            >
              {a.busy ? <Loader2 className="h-4 w-4 animate-spin" /> : a.icon}
              {a.busy && a.busyLabel ? a.busyLabel : a.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}
