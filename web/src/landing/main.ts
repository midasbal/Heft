import { createField } from './dots'
import { initFaq } from './faq'
import { initHero } from './hero'
import { initPinned } from './pinned'
import { initReveal } from './reveal'
import { initRing } from './ring'
import { initStats } from './stats'

initReveal()
initHero()
initStats()
initPinned()
initFaq()
initRing()

// a small static patch of dots in the corner of the stats card, tying it to the hero (drawn once, never animated)
const patch = document.getElementById('card-dots') as HTMLCanvasElement | null
if (patch) {
  const r = patch.getBoundingClientRect()
  createField(patch, { spacing: 12, base: 0.04, lights: () => [{ x: r.width, y: 0, r: r.width * 0.85, k: 0.7 }] }).still()
}
