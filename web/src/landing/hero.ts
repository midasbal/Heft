// The hanging tiles: one per CMC20 constituent (the top names and one pooled tile), each a damped pendulum on an
// elastic string. Size, string length and mass come from the real share of the index, on a compressed scale
// (share to the power 0.3) that the page says out loud. Drag a tile down and let go: it springs back.
// A heavy tile follows the pointer slowly (that is the point of the page); a light one is quick.
import data from 'virtual:landing-data'
import { reducedMotion, run } from './loop'

const G = 900 // gravity, px/s^2
const W0 = 7.7 // string stretch frequency, rad/s (spring constant per unit mass is W0^2)
const DAMP = 1.5 // 1/s
const SUB = 1 / 240
const SAG = G / (W0 * W0)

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
  const readout = document.getElementById('readout')
  if (!host) return
  const reduced = reducedMotion()
  let bodies: Body[] = []
  let builtFor = ''
  let lastW = 0
  let acc = 0

  const build = (intro: boolean) => {
    host.replaceChildren()
    bodies = []
    const W = host.clientWidth
    if (W === 0) return
    const compact = W < 420
    const k = Math.min(1.08, Math.max(0.8, W / 560))
    const nNamed = compact ? 6 : 9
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
    // slots: the heaviest in the middle, the next on alternating sides
    const n = items.length
    const slotOf: number[] = new Array(n)
    const c = Math.floor(n / 2)
    items.forEach((_, r) => {
      slotOf[r] = c + (r % 2 === 1 ? (r + 1) / 2 : -r / 2)
    })
    const pad = 14
    const span = W - 2 * pad
    items.forEach((it, r) => {
      const u = smax === smin ? 1 : (s[r] - smin) / (smax - smin)
      const size = (40 + 56 * u) * k
      const mass = 1 + 2.4 * u
      const tier = slotOf[r] % 2 === 0 ? 0 : 1
      const L = ((50 + 40 * u) + tier * 105) * k
      const ax = pad + ((slotOf[r] + 0.5) * span) / n
      const el = document.createElement('div')
      el.className = 'tile' + (it.sym.startsWith('+') ? ' pooled' : '')
      el.style.width = el.style.height = `${size}px`
      el.style.setProperty('--s', String(size))
      el.innerHTML = `<span class="sym">${it.sym}</span><span class="wt">${it.label}</span>`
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
        const th = (r % 2 ? 1 : -1) * (0.42 + 0.07 * (r % 3))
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
    run((dt) => {
      acc += dt
      let awake = false
      while (acc >= SUB) {
        acc -= SUB
        for (const b of bodies) if (!b.asleep) step(b)
      }
      for (const b of bodies) {
        if (!b.asleep || b.drag) {
          draw(b)
          awake = true
        } else draw(b)
      }
      return awake || bodies.some((b) => !b.asleep)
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
  let timer = 0
  addEventListener('resize', () => {
    clearTimeout(timer)
    timer = window.setTimeout(() => {
      const compact = host.clientWidth < 420
      if (`${compact}` !== builtFor || bodies.length === 0 || Math.abs(host.clientWidth - lastW) > 30) build(false)
    }, 200)
  })
}
