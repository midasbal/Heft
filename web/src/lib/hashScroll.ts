/**
 * After the data has loaded and the sections exist, scroll to the one named in the address (for example /app/#verify).
 * The browser's own fragment scroll runs before the sections are drawn, so a deep link used to land at the top.
 * Lazy sections change height as they load, so the position is checked every quarter second for six seconds and
 * corrected if it has drifted, and it stops at once if the reader scrolls or presses a key.
 */
import { openAround } from './openMore'

/** Anchors that live inside a section which loads when it is near the screen: the section that holds each. */
const INSIDE: Record<string, string> = { pairing: 'replica', boundaries: 'conformance', 'rounding-pooled': 'budget' }

export function scrollToHash(): void {
  const id = decodeURIComponent(location.hash.slice(1))
  if (!id) return
  let stopped = false
  const stop = () => {
    stopped = true
  }
  for (const ev of ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const) addEventListener(ev, stop, { once: true, passive: true })
  // keep the section in place while the page settles (lazy sections change height as they load): re-scroll only when it has drifted
  let tries = 0
  const go = () => {
    if (stopped) return
    const el = document.getElementById(id)
    openAround(el) // a target inside a folded block: open it first (nothing to do once it is open)
    if (!el) {
      // something inside a lazy section that has not been drawn yet: go to its section, which is what makes it load
      const host = INSIDE[id] ? document.getElementById(INSIDE[id]) : null
      if (host && tries % 4 === 0) host.scrollIntoView({ block: 'start' })
    } else if (tries === 0 || Math.abs(el.getBoundingClientRect().top - parseFloat(getComputedStyle(el).scrollMarginTop || '0')) > 8) el.scrollIntoView({ block: 'start' })
    if (++tries < 24) setTimeout(go, 250)
  }
  requestAnimationFrame(go)
}
