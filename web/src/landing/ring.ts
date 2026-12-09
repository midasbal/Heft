// The closing ring: one tick for each CMC100 name the export gives an individual weight (52 on the data date),
// and one labelled arc for the names it pools (48 below 0.05%). Tick length is the same compressed scale as the
// hero. Drag sideways and the ticks swing round and spring back; heavy names lag more. "Enter the app" is a real
// link in the centre, outside the moving part.
import data from 'virtual:landing-data'
import { createField } from './dots'
import { reducedMotion, run } from '../shared/loop'

const NS = 'http://www.w3.org/2000/svg'
const el = <K extends keyof SVGElementTagNameMap>(name: K, attrs: Record<string, string | number> = {}) => {
  const e = document.createElementNS(NS, name)
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v))
  return e
}

interface Tick {
  line: SVGLineElement
  w: number
  phi: number
  vel: number
}

export function initRing(): void {
  const svg = document.getElementById('ring')
  if (!svg) return
  const reduced = reducedMotion()
  const named = data.ring.named
  const total = data.ring.total
  const slot = 360 / total
  const R0 = 150
  const s = named.map((t) => Math.pow(t.weight, 0.3))
  const smin = Math.min(...s)
  const smax = Math.max(...s)
  const pos = (deg: number, r: number) => [Math.sin((deg * Math.PI) / 180) * r, -Math.cos((deg * Math.PI) / 180) * r]

  const ticks: Tick[] = []
  named.forEach((_, r) => {
    const u = (s[r] - smin) / (smax - smin)
    const k = r === 0 ? 0 : r % 2 === 1 ? (r + 1) / 2 : -r / 2
    const deg = k * slot
    const [x1, y1] = pos(deg, R0)
    const [x2, y2] = pos(deg, R0 + 10 + 84 * u)
    const line = el('line', { class: 'tick' + (r === 0 ? ' top' : ''), x1, y1, x2, y2 })
    line.style.setProperty('--i', String(r))
    ticks.push({ line, w: 10.5 - 4.5 * u, phi: 0, vel: 0 })
  })
  // the pooled arc fills the rest of the circle, from just after the last named slot round to just before the first
  const maxK = Math.ceil((named.length - 1) / 2)
  const minK = -Math.floor((named.length - 1) / 2)
  const a1 = (maxK + 0.5) * slot
  const a2 = 360 + (minK - 0.5) * slot
  const Ra = R0 - 16
  const [sx, sy] = pos(a1, Ra)
  const [ex, ey] = pos(a2, Ra)
  const arc = el('path', { class: 'arc', d: `M${sx},${sy} A${Ra},${Ra} 0 0 1 ${ex},${ey}` })
  // the label runs left to right along the bottom
  const Rt = R0 - 34
  const [lx, ly] = pos(a2, Rt)
  const [rx, ry] = pos(a1, Rt)
  const defs = el('path', { id: 'ring-label-path', d: `M${lx},${ly} A${Rt},${Rt} 0 0 0 ${rx},${ry}`, fill: 'none' })
  const text = el('text', { 'text-anchor': 'middle' })
  const tp = el('textPath', { href: '#ring-label-path', startOffset: '50%' })
  tp.textContent = `${data.ring.pooled.n} names, each below 0.05%: ${data.ring.pooled.label} together`
  text.append(tp)
  svg.append(arc, defs, text, ...ticks.map((t) => t.line))

  // physics: each tick chases the drag angle with its own spring
  let target = 0
  let dragging = false
  const zeta = reduced ? 1 : 0.42
  const SUB = 1 / 240
  let acc = 0
  const go = () =>
    run((dt) => {
      acc += dt
      let moving = dragging
      while (acc >= SUB) {
        acc -= SUB
        for (const t of ticks) {
          const w = t.w
          const a = -w * w * (t.phi - target) - 2 * zeta * w * t.vel
          t.vel += a * SUB
          t.phi += t.vel * SUB
        }
      }
      for (const t of ticks) {
        if (!dragging && Math.abs(t.phi) < 0.0015 && Math.abs(t.vel) < 0.01) {
          t.phi = 0
          t.vel = 0
          t.line.removeAttribute('transform')
        } else {
          moving = true
          t.line.setAttribute('transform', `rotate(${(t.phi * 180) / Math.PI})`)
        }
      }
      return moving
    })

  // the dot-matrix stage behind the ring: lit around the ring, answering the pointer
  const dots = document.getElementById('ring-dots') as HTMLCanvasElement | null
  if (dots) {
    const field = createField(dots, {
      spacing: 14,
      pointer: true,
      lights: () => {
        const r = dots.getBoundingClientRect()
        const s = Math.min(r.width, r.height) / 2
        return [{ x: r.width / 2, y: r.height / 2, r: s * 0.95, k: 0.42 }]
      },
    })
    if (reduced) field.still()
    addEventListener('resize', () => (reduced ? (field.resize(), field.still()) : field.resize()))
  }

  let x0 = 0
  svg.addEventListener('pointerdown', (e) => {
    svg.setPointerCapture(e.pointerId)
    x0 = e.clientX
    dragging = true
    svg.classList.add('grab')
    go()
  })
  svg.addEventListener('pointermove', (e) => {
    if (!dragging) return
    const R = svg.getBoundingClientRect().width / 2
    target = Math.max(-1.1, Math.min(1.1, (e.clientX - x0) / R))
  })
  const end = () => {
    if (!dragging) return
    dragging = false
    target = 0
    svg.classList.remove('grab')
    go()
  }
  svg.addEventListener('pointerup', end)
  svg.addEventListener('pointercancel', end)
}
