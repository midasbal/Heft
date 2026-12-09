// The hanging tiles: BTC at the centre and the other names ranked outward on both sides, each a damped pendulum on
// an elastic string. Tile size follows the real share of CMC20 on a compressed scale (share to the power 0.3, which
// the page says); strings step down by rank in a regular rhythm; mass follows size. Drag a tile down and let go:
// it springs back. A heavy tile follows the pointer slowly (that is the point of the page); a light one is quick.
// Behind the tiles a dot-matrix stage is lit around them and answers the pointer (see dots.ts).
import data from 'virtual:landing-data'
import { createField, type Light } from './dots'
import { reducedMotion, run } from '../shared/loop'

const G = 900 // gravity, px/s^2
const W0 = 7.7 // string stretch frequency, rad/s (spring constant per unit mass is W0^2)
const DAMP = 1.5 // 1/s
const SUB = 1 / 240
const SAG = G / (W0 * W0)
const GAP = 9

interface Body {
  el: HTMLElement
  str: HTMLElement
  label: string
  size: number
  mass: number
  ax: number
  L: number
  rx: number
  ry: number
  x: number
  y: number
  vx: number
  vy: number
  asleep: boolean
  drag: { px: number; py: number } | null
}

const compress = (w: number) => Math.pow(w, 0.3)

export function initHero(): void {
  const host = document.getElementById('tiles')
  const stage = document.getElementById('stage')
  const canvas = document.getElementById('dots') as HTMLCanvasElement | null
  const readout = document.getElementById('readout')
  if (!host || !stage || !canvas) return
  const reduced = reducedMotion()
  let bodies: Body[] = []
  let builtFor = ''
  let lastW = 0
  let acc = 0

  const field = createField(canvas, {
    spacing: 14,
    pointer: true,
    lights: (): Light[] => bodies.map((b) => ({ x: b.x, y: b.y + b.size / 2 + 18, r: b.size * 1.5 + 44, k: 0.62 })),
  })

  const build = (intro: boolean) => {
    host.replaceChildren()
    bodies = []
    const W = host.clientWidth
    const H = host.clientHeight
    if (W === 0) return
    const compact = W < 420
    const nNamed = compact ? 6 : 8
    const named = data.tiles.slice(0, nNamed)
    const rest = data.tiles.slice(nNamed)
    const restWeight = rest.reduce((s, t) => s + t.weight, 0)
    const items = [
      ...named.map((t) => ({ sym: t.sym, label: t.label, weight: t.weight, say: `${t.sym} ${t.label} of CMC20, ${data.dateLabel}` })),
      { sym: `+${rest.length}`, label: `${restWeight.toFixed(2)}%`, weight: restWeight, say: `${rest.length} other names, ${restWeight.toFixed(2)}% of CMC20 together, ${data.dateLabel}` },
    ].sort((a, b) => b.weight - a.weight)
    const s = items.map((i) => compress(i.weight))
    const smin = Math.min(...s)
    const smax = Math.max(...s)
    const u = s.map((v) => (smax === smin ? 1 : (v - smin) / (smax - smin)))

    // widths on the compressed scale, then scaled so the whole row fits side by side without overlap
    const base = items.map((_, r) => 42 + 46 * u[r])
    // rank 0 in the middle; ranks 1, 3, 5... to the right and 2, 4, 6... to the left, heaviest nearest the middle
    const reach = (side: number) => items.reduce((sum, _, r) => (r > 0 && r % 2 === side ? sum + GAP + base[r] : sum), base[0] / 2)
    const half = Math.max(reach(1), reach(0))
    const k = Math.min(1.25, (W / 2 - 14) / half)
    const sizes = base.map((b) => b * k)
    const cx = W / 2
    const pos: number[] = new Array(items.length)
    pos[0] = cx
    let right = cx + sizes[0] / 2
    let left = cx - sizes[0] / 2
    items.forEach((_, r) => {
      if (r === 0) return
      if (r % 2 === 1) {
        pos[r] = right + GAP + sizes[r] / 2
        right = pos[r] + sizes[r] / 2
      } else {
        pos[r] = left - GAP - sizes[r] / 2
        left = pos[r] - sizes[r] / 2
      }
    })
    // strings step down by rank pair: BTC hangs lowest, the outer pairs are shortest
    const P = Math.ceil((items.length - 1) / 2)
    const Lmax = Math.min(H * 0.6, 280)
    const Lmin = Math.max(46, H * 0.16)

    items.forEach((it, r) => {
      const size = sizes[r]
      const mass = 1 + 2.4 * u[r]
      const p = Math.ceil(r / 2)
      const L = Lmax - ((Lmax - Lmin) * p) / P
      const ax = pos[r]
      const el = document.createElement('div')
      el.className = 'tile' + (it.sym.startsWith('+') ? ' pooled' : '')
      el.style.width = el.style.height = `${size}px`
      el.style.setProperty('--s', String(size))
      // long symbols get a smaller face so the name always sits inside its tile
      const fs = Math.max(9, Math.min(size * 0.26, (size - 8) / (it.sym.length * 0.82)))
      el.innerHTML = `<span class="sym" style="font-size:${fs.toFixed(1)}px">${it.sym}</span><span class="wt">${it.label}</span>`
      const str = document.createElement('div')
      str.className = 'string'
      const dot = document.createElement('div')
      dot.className = 'pin-dot'
      dot.style.left = `${ax}px`
      host.append(str, dot, el)
      const rx = ax
      const ry = L + (reduced ? 0 : SAG)
      let x = rx
      let y = ry
      if (intro && !reduced) {
        const th = (r % 2 ? 1 : -1) * (0.3 + 0.05 * p)
        x = ax + (L + SAG) * Math.sin(th)
        y = (L + SAG) * Math.cos(th)
      }
      const b: Body = { el, str, label: it.say, size, mass, ax, L, rx, ry, x, y, vx: 0, vy: 0, asleep: !intro || reduced, drag: null }
      bodies.push(b)
      bind(b)
      draw(b)
    })
    builtFor = `${compact}`
    lastW = W
    field.resize()
    stage.classList.add('live')
    if (intro && !reduced) go()
  }

  const draw = (b: Body) => {
    const dx = b.x - b.ax
    const dy = b.y
    const len = Math.hypot(dx, dy)
    const a = Math.atan2(dx, dy) // angle from vertical, positive to the right
    const deg = (-a * 180) / Math.PI
    b.el.style.transform = `translate(${b.x - b.size / 2}px, ${b.y}px) rotate(${deg}deg)`
    b.str.style.transform = `translate(${b.ax}px, 0px) rotate(${deg}deg) scale(1, ${len})`
  }

  const step = (b: Body) => {
    const dx = b.x - b.ax
    const dy = b.y
    let ax = 0
    let ay = 0
    if (reduced) {
      // no pendulum: a critically damped return, so nothing overshoots or swings
      const w = 10
      ax = -w * w * (b.x - b.rx) - 2 * w * b.vx
      ay = -w * w * (b.y - b.ry) - 2 * w * b.vy
    } else {
      const len = Math.hypot(dx, dy) || 1
      const stretch = len - b.L
      ax = (-W0 * W0 * stretch * dx) / len - DAMP * b.vx
      ay = (-W0 * W0 * stretch * dy) / len + G - DAMP * b.vy
    }
    if (b.drag) {
      const kd = 140 / (b.mass * b.mass) // a heavy tile follows the pointer slowly
      const w = Math.sqrt(kd)
      ax += kd * (b.drag.px - b.x) - 1.4 * w * b.vx
      ay += kd * (b.drag.py - b.y) - 1.4 * w * b.vy
    }
    b.vx += ax * SUB
    b.vy += ay * SUB
    b.x += b.vx * SUB
    b.y += b.vy * SUB
    const nx = b.x - b.ax
    const nlen = Math.hypot(nx, b.y)
    const max = b.L + 230
    if (nlen > max) {
      b.x = b.ax + (nx / nlen) * max
      b.y = (b.y / nlen) * max
      b.vx *= 0.5
      b.vy *= 0.5
    }
    if (!b.drag && Math.abs(b.x - b.rx) < 0.25 && Math.abs(b.y - b.ry) < 0.25 && Math.hypot(b.vx, b.vy) < 3) {
      b.x = b.rx
      b.y = b.ry
      b.vx = b.vy = 0
      b.asleep = true
    }
  }

  const go = () => {
    field.kick()
    run((dt) => {
      acc += dt
      while (acc >= SUB) {
        acc -= SUB
        for (const b of bodies) if (!b.asleep) step(b)
      }
      for (const b of bodies) draw(b)
      const awake = bodies.some((b) => !b.asleep)
      field.kick() // once more after the tiles rest, so the field is lit from their exact resting places
      return awake
    })
  }

  const bind = (b: Body) => {
    const pos = (e: PointerEvent) => {
      const r = host.getBoundingClientRect()
      return { x: e.clientX - r.left, y: e.clientY - r.top }
    }
    let off = { x: 0, y: 0 }
    const say = () => {
      if (readout) readout.textContent = b.label
    }
    b.el.addEventListener('pointerenter', (e) => e.pointerType === 'mouse' && say())
    b.el.addEventListener('pointerdown', (e) => {
      b.el.setPointerCapture(e.pointerId)
      const p = pos(e)
      off = { x: b.x - p.x, y: b.y - p.y }
      b.drag = { px: b.x, py: b.y }
      b.asleep = false
      b.el.classList.add('grab')
      b.el.style.zIndex = '5'
      say()
      go()
    })
    b.el.addEventListener('pointermove', (e) => {
      if (!b.drag) return
      const p = pos(e)
      b.drag.px = Math.max(-10, Math.min(host.clientWidth + 10, p.x + off.x))
      b.drag.py = Math.max(0, Math.min(host.clientHeight + 40, p.y + off.y))
    })
    const release = () => {
      if (!b.drag) return
      b.drag = null
      b.el.classList.remove('grab')
      b.el.style.zIndex = ''
      go()
    }
    b.el.addEventListener('pointerup', release)
    b.el.addEventListener('pointercancel', release)
  }

  build(true)
  if (reduced) field.still()
  let timer = 0
  addEventListener('resize', () => {
    clearTimeout(timer)
    timer = window.setTimeout(() => {
      if (host.clientWidth !== lastW || `${host.clientWidth < 420}` !== builtFor) build(false)
      else field.resize()
      if (reduced) field.still()
    }, 200)
  })
}
