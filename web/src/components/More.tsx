import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'

/**
 * A "Show more" disclosure for secondary detail. Everything inside stays in the page (so every anchor and id in it still
 * exists); it is only folded away, with a smooth height change. A link or a deep link that points inside a folded block
 * asks it to open first (see lib/openMore.ts), without the animation, so the scroll that follows lands in the right place.
 */
export function More({ label, children }: { label: string; children: ReactNode }) {
  const id = useId()
  const root = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [settled, setSettled] = useState(false)

  useEffect(() => {
    const el = root.current
    if (!el) return
    const onOpen = () => {
      el.dataset.instant = 'true'
      flushSync(() => {
        setOpen(true)
        setSettled(true)
      })
      setTimeout(() => delete el.dataset.instant, 120)
    }
    el.addEventListener('heft:open', onOpen)
    return () => el.removeEventListener('heft:open', onOpen)
  }, [])

  return (
    <div ref={root} className="more" data-open={open} data-settled={settled}>
      <button
        type="button"
        className="more-btn"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => {
          setSettled(false)
          setOpen(!open)
        }}
      >
        <span>{open ? 'Show less' : `Show more: ${label}`}</span>
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" focusable="false">
          <path d="M3 5.2 7 9l4-3.8" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <div
        className="more-body"
        id={id}
        onTransitionEnd={(e) => {
          if (e.target === e.currentTarget && open) setSettled(true)
        }}
      >
        <div className="more-inner">{children}</div>
      </div>
    </div>
  )
}
