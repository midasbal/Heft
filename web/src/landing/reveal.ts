// Text and blocks ease in as they scroll into view: transform and opacity only (see landing.css). Under reduced
// motion, or without IntersectionObserver, everything is simply shown.
import { reducedMotion } from '../shared/loop'

export function initReveal(): void {
  const els = [...document.querySelectorAll<HTMLElement>('[data-reveal]')]
  if (reducedMotion() || !('IntersectionObserver' in window)) {
    els.forEach((e) => e.classList.add('in'))
    return
  }
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (e.isIntersecting) {
          e.target.classList.add('in')
          io.unobserve(e.target)
        }
      }
    },
    { threshold: 0.12, rootMargin: '0px 0px -6% 0px' },
  )
  els.forEach((e) => io.observe(e))
}
