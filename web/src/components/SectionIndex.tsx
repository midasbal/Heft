import { useEffect, useRef, useState } from 'react'
import { run } from '../shared/loop'

/** The eight chapters, in page order, with the short names the header uses. */
export const CHAPTERS: [id: string, no: string, name: string][] = [
  ['rebuild', '01', 'Rebuild'],
  ['day', '02', 'Day'],
  ['budget', '03', 'Accuracy'],
  ['conformance', '04', 'Rules'],
  ['verify', '05', 'Verify'],
  ['replica', '06', 'Replica'],
  ['needs', '07', 'Inputs'],
  ['unseen', '08', 'New data'],
]

/**
 * Where you are in the page. On a wide screen it is a sticky list at the left; on a narrow one a strip under the header that
 * opens the same list. The links are plain in-page anchors, so the shared header script scrolls to them smoothly and the
 * sections' scroll-margin keeps their headings clear of the header. The current chapter and how far through it you are
 * are written straight onto the elements (aria-current, a custom property read by a transform), not through React state,
 * so scrolling never re-renders anything.
 */
export function SectionIndex() {
  const root = useRef<HTMLElement>(null)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    const el = root.current
    if (!el) return
    const links = [...el.querySelectorAll<HTMLAnchorElement>('a[data-chapter]')]
    const num = el.querySelector<HTMLElement>('[data-cur-no]')
    const name = el.querySelector<HTMLElement>('[data-cur-name]')
    const bar = el.querySelector<HTMLElement>('.cs-bar i')
    let current = ''
    let lastP = -1
    const frame = () => {
      const line = innerHeight * 0.35
      let idx = -1
      let p = 0
      CHAPTERS.forEach(([id], i) => {
        const s = document.getElementById(id)
        if (!s) return
        const r = s.getBoundingClientRect()
        if (r.top <= line) {
          idx = i
          p = Math.min(1, Math.max(0, (line - r.top) / Math.max(1, r.height - 0.2 * innerHeight)))
        }
      })
      const id = idx >= 0 ? CHAPTERS[idx][0] : ''
      if (id !== current) {
        current = id
        links.forEach((a, i) => {
          if (i === idx) a.setAttribute('aria-current', 'true')
          else a.removeAttribute('aria-current')
          a.dataset.state = i < idx ? 'done' : i === idx ? 'active' : 'todo'
          if (i !== idx) a.style.setProperty('--p', i < idx ? '1' : '0')
        })
        if (idx >= 0) {
          if (num) num.textContent = CHAPTERS[idx][1]
          if (name) name.textContent = CHAPTERS[idx][2]
        }
      }
      if (idx >= 0 && Math.abs(p - lastP) > 0.002) {
        lastP = p
        links[idx].style.setProperty('--p', p.toFixed(3))
        bar?.style.setProperty('--p', p.toFixed(3))
      }
    }
    const tick = () => run(() => (frame(), false))
    addEventListener('scroll', tick, { passive: true })
    addEventListener('resize', tick)
    // the sections are drawn after the data arrives and change height as lazy ones load: look again now and then at first
    const early = setInterval(tick, 400)
    const stopEarly = setTimeout(() => clearInterval(early), 8000)
    tick()
    return () => {
      removeEventListener('scroll', tick)
      removeEventListener('resize', tick)
      clearInterval(early)
      clearTimeout(stopEarly)
    }
  }, [])

  // the narrow list: closes on a choice, on Escape (focus goes back to the strip) and on a press outside it
  useEffect(() => {
    if (!open) return
    const el = root.current!
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false)
        el.querySelector<HTMLElement>('.chapters-strip')?.focus()
      }
    }
    const onDown = (e: PointerEvent) => {
      if (!el.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('pointerdown', onDown)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('pointerdown', onDown)
    }
  }, [open])

  return (
    <aside ref={root} className="chapters" aria-label="On this page" data-open={open}>
      <button type="button" className="chapters-strip" aria-expanded={open} aria-controls="chapters-list" onClick={() => setOpen(!open)}>
        <span className="cs-no" data-cur-no>
          01
        </span>
        <span className="cs-name" data-cur-name>
          Rebuild
        </span>
        <span className="cs-bar" aria-hidden="true">
          <i />
        </span>
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" focusable="false">
          <path d="M3 5.2 7 9l4-3.8" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <nav id="chapters-list" className="chapters-list" aria-label="Chapters">
        <ol>
          {CHAPTERS.map(([id, no, name]) => (
            <li key={id}>
              <a href={`#${id}`} data-chapter={id} data-state="todo" onClick={() => setOpen(false)}>
                <span className="ch-no">{no}</span>
                <span className="ch-name">{name}</span>
              </a>
            </li>
          ))}
        </ol>
      </nav>
    </aside>
  )
}
