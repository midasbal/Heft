// The 404 page: the shared header, the quiet reveal, and one dot-matrix patch behind the number, drawn once and never animated.
import { createField } from '../landing/dots'
import { initReveal } from '../landing/reveal'
import { initHeader } from '../shared/header'
import './notfound.css'

initReveal()
initHeader()

const canvas = document.getElementById('nf-dots') as HTMLCanvasElement | null
if (canvas) {
  const draw = () => {
    const r = canvas.getBoundingClientRect()
    createField(canvas, { spacing: 12, base: 0.035, lights: () => [{ x: r.width / 2, y: r.height / 2, r: r.width * 0.42, k: 0.6 }] }).still()
  }
  draw()
  addEventListener('resize', draw)
}
