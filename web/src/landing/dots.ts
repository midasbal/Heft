// A dot-matrix field drawn on a canvas: discrete 2 px dots whose brightness is the sum of a faint base, the "lights"
// the caller supplies (the hanging tiles, for instance) and the pointer. Brightness eases: it rises quickly and falls
// slowly, so a pointer leaves a short trail. Nothing here is a gradient: each dot is one flat square at one level.
// Under reduced motion the field is drawn once, at rest, and never reacts.
import { reducedMotion, run } from '../shared/loop'

export interface Light {
  x: number
  y: number
  r: number
  k: number
}

interface Options {
  spacing: number
  lights: () => Light[]
  pointer?: boolean
  base?: number
}

const LEVELS = 16
const COLOURS = Array.from({ length: LEVELS + 1 }, (_, i) => {
  // from the muted grey-blue of the page, through the blue tint, to the text colour at full brightness
  const t = i / LEVELS
  const lerp = (a: number, b: number, u: number) => Math.round(a + (b - a) * u)
  const from = [143, 151, 168]
  const mid = [140, 168, 251]
  const to = [230, 234, 242]
  const c = t < 0.6 ? from.map((v, k) => lerp(v, mid[k], t / 0.6)) : mid.map((v, k) => lerp(v, to[k], (t - 0.6) / 0.4))
  return `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${(0.1 + 0.85 * t).toFixed(3)})`
})

export function createField(canvas: HTMLCanvasElement, o: Options) {
  const ctx = canvas.getContext('2d')
  const reduced = reducedMotion()
  const base = o.base ?? 0.1
  let W = 0
  let H = 0
  let cols = 0
  let rows = 0
  let dpr = 1
  let cur = new Float32Array(0)
  let px = -1e4
  let py = -1e4
  let pa = 0
  const buckets: number[][] = Array.from({ length: LEVELS + 1 }, () => [])

  const FALL = 2.2 // squared distance, in units of the light's radius, beyond which a light adds nothing
  /** One light's smooth falloff: (1 - d2 / FALL)^2, which is 1 at the centre and 0 at the cut-off. */
  const addLight = (out: Float32Array, lx: number, ly: number, r: number, k: number) => {
    const reach = r * Math.sqrt(FALL)
    const i0 = Math.max(0, Math.floor((lx - reach) / o.spacing))
    const i1 = Math.min(cols - 1, Math.ceil((lx + reach) / o.spacing))
    const j0 = Math.max(0, Math.floor((ly - reach) / o.spacing))
    const j1 = Math.min(rows - 1, Math.ceil((ly + reach) / o.spacing))
    const r2 = r * r
    for (let j = j0; j <= j1; j++) {
      const dy = j * o.spacing - ly
      for (let i = i0; i <= i1; i++) {
        const dx = i * o.spacing - lx
        const d2 = (dx * dx + dy * dy) / r2
        if (d2 < FALL) {
          const f = 1 - d2 / FALL
          out[j * cols + i] += k * f * f
        }
      }
    }
  }

  const targets = (out: Float32Array) => {
    out.fill(base)
    for (const l of o.lights()) addLight(out, l.x, l.y, l.r, l.k)
    if (pa > 0) addLight(out, px, py, 80, 0.85 * pa)
    for (let n = 0; n < out.length; n++) if (out[n] > 1) out[n] = 1
  }

  const draw = () => {
    if (!ctx) return
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    for (const b of buckets) b.length = 0
    for (let n = 0; n < cur.length; n++) buckets[Math.round(cur[n] * LEVELS)].push(n)
    const s = Math.max(1, Math.round(2 * dpr))
    for (let level = 1; level <= LEVELS; level++) {
      const list = buckets[level]
      if (list.length === 0) continue
      ctx.fillStyle = COLOURS[level]
      ctx.beginPath()
      for (const n of list) ctx.rect(Math.round((n % cols) * o.spacing * dpr), Math.round(Math.floor(n / cols) * o.spacing * dpr), s, s)
      ctx.fill()
    }
  }

  const tmp = { t: new Float32Array(0) }
  const step = (dt: number): boolean => {
    targets(tmp.t)
    let moving = false
    const up = 1 - Math.exp(-dt * 14)
    const down = 1 - Math.exp(-dt * 2.4)
    for (let n = 0; n < cur.length; n++) {
      const d = tmp.t[n] - cur[n]
      if (Math.abs(d) > 0.004) moving = true
      cur[n] += d * (d > 0 ? up : down)
    }
    if (!moving) cur.set(tmp.t) // at rest the field is exactly its resting picture, whatever the pointer did before
    return moving
  }

  // the dots need not run at the screen's full rate: about 30 updates a second reads as smooth
  let acc = 1
  const task = (dt: number) => {
    acc += dt
    if (acc < 1 / 30) return true
    const moving = step(acc)
    acc = 0
    draw()
    return moving
  }

  const layout = () => {
    const r = canvas.getBoundingClientRect()
    W = r.width
    H = r.height
    if (W === 0 || H === 0) return
    dpr = Math.min(2, window.devicePixelRatio || 1)
    canvas.width = Math.round(W * dpr)
    canvas.height = Math.round(H * dpr)
    cols = Math.floor(W / o.spacing) + 1
    rows = Math.floor(H / o.spacing) + 1
    cur = new Float32Array(cols * rows)
    tmp.t = new Float32Array(cols * rows)
    targets(cur)
    draw()
  }

  const api = {
    resize: layout,
    /** keep the field animating while something it depends on moves */
    kick: () => {
      if (!reduced) run(task)
    },
    /** redraw at rest, without easing */
    still: () => {
      targets(cur)
      draw()
    },
  }

  layout()
  if (o.pointer && !reduced) {
    const host = canvas.parentElement!
    host.addEventListener('pointermove', (e) => {
      const r = canvas.getBoundingClientRect()
      px = e.clientX - r.left
      py = e.clientY - r.top
      pa = 1
      api.kick()
    })
    host.addEventListener('pointerleave', () => {
      pa = 0
      api.kick()
    })
  }
  return api
}
