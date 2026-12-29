import { Info } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'

export default function IntakePrivacyDetails({ label, lines }: {
  label: string
  lines: readonly [string, string]
}) {
  const id = useId()
  const root = useRef<HTMLSpanElement>(null)
  const [hovered, setHovered] = useState(false)
  const [pinned, setPinned] = useState(false)
  const open = hovered || pinned

  const close = () => {
    setHovered(false)
    setPinned(false)
  }

  useEffect(() => {
    if (!open) return
    const dismissOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) close()
    }
    const dismissWithEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close()
    }
    document.addEventListener('pointerdown', dismissOutside)
    document.addEventListener('keydown', dismissWithEscape)
    return () => {
      document.removeEventListener('pointerdown', dismissOutside)
      document.removeEventListener('keydown', dismissWithEscape)
    }
  }, [open])

  return (
    <span ref={root} className="inline-flex shrink-0" onPointerLeave={() => setHovered(false)}>
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        aria-controls={id}
        aria-describedby={id}
        onPointerEnter={event => { if (event.pointerType === 'mouse') setHovered(true) }}
        onClick={() => { if (pinned) close(); else setPinned(true) }}
        onBlur={close}
        className="inline-flex !min-h-8 w-11 items-center rounded-full !p-0 !pl-1.5 text-brand-700 focus-visible:outline focus-visible:outline-2 dark:text-brand-200"
      >
        <Info className="h-[18px] w-[18px]" aria-hidden />
      </button>
      <span
        id={id}
        role="tooltip"
        hidden={!open}
        className="absolute bottom-full start-0 z-20 w-48 max-w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-left text-xs leading-5 text-slate-700 shadow-lg dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
      >
        <strong className="block">{lines[0]}</strong>
        <span className="block">{lines[1]}</span>
      </span>
    </span>
  )
}
