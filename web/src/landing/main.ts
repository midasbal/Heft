import { createField } from './dots'
import { initFaq } from './faq'
import { initHeader } from '../shared/header'
import { initHero } from './hero'
import { initPinned } from './pinned'
import { initReveal } from './reveal'
import { initRing } from './ring'
import { initStats } from './stats'
import { reducedMotion } from '../shared/loop'

// Entrance order. The first two seconds belong to the headline: the font, the words and three small reveals are all the
// page does. Everything heavier (building the tiles and lighting the dot stage, the pinned section, the ring, the
// canvases) waits until the headline has landed and the browser is idle, one piece at a time, because each of them
// forces a layout. If the visitor scrolls or presses something first, they all run at once so nothing is missing.
const root = document.documentElement
initReveal()
initHeader()

const patch = () => {
  const el = document.getElementById('card-dots') as HTMLCanvasElement | null
  if (!el) return
  const r = el.getBoundingClientRect()
  createField(el, { spacing: 12, base: 0.04, lights: () => [{ x: r.width, y: 0, r: r.width * 0.85, k: 0.7 }] }).still()
}
const steps = [initHero, initStats, initFaq, initPinned, initRing, patch]

const queue = [...steps]
let started = false
const finish = () => {
  root.dataset.init = 'done'
}
const runNext = () => {
  const step = queue.shift()
  if (!step) return finish()
  step()
  schedule()
}
const schedule = () => {
  if (queue.length === 0) return finish()
  if ('requestIdleCallback' in window) requestIdleCallback(runNext, { timeout: 400 })
  else setTimeout(runNext, 30)
}
/** Run whatever is left, now: the visitor has started to use the page. */
const flush = () => {
  started = true
  while (queue.length) queue.shift()!()
  finish()
}
const start = () => {
  if (started) return
  started = true
  schedule()
}
for (const ev of ['scroll', 'pointerdown', 'keydown', 'touchstart'] as const) addEventListener(ev, flush, { once: true, passive: true })

const begin = () => {
  if (reducedMotion()) {
    requestAnimationFrame(() => setTimeout(start, 0))
    return
  }
  // wait for the last headline word to land (or for 2.6 s at most), then for an idle moment
  const words = document.querySelectorAll('.display .w')
  const last = words[words.length - 1]
  let fired = false
  const go = () => {
    if (fired) return
    fired = true
    root.classList.add('landed')
    setTimeout(start, 1100) // a beat after the last word lands, so the first two seconds are the headline's alone
  }
  last?.addEventListener('animationend', go, { once: true })
  setTimeout(go, 2600)
}
if (document.readyState === 'complete') begin()
else addEventListener('load', begin, { once: true })
