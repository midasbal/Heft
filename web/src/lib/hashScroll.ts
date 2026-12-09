/**
 * After the data has loaded and the sections exist, scroll to the one named in the address (for example /app/#verify).
 * The browser's own fragment scroll runs before the sections are drawn, so a deep link used to land at the top.
 * Lazy sections change height as they load, so the scroll is repeated a few times, and stops at once if the reader
 * scrolls or presses a key.
 */
export function scrollToHash(): void {
  const id = decodeURIComponent(location.hash.slice(1))
  if (!id) return
  let stopped = false
  const stop = () => {
    stopped = true
  }
  for (const ev of ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const) addEventListener(ev, stop, { once: true, passive: true })
  const go = () => {
    if (!stopped) document.getElementById(id)?.scrollIntoView({ block: 'start' })
  }
  requestAnimationFrame(go)
  for (const ms of [300, 900, 2000]) setTimeout(go, ms)
}
