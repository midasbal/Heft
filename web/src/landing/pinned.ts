// "How it works": four steps. With motion allowed the section is pinned (native position: sticky) and scroll
// progress drives which step shows and where the chart camera is: full history, one month, 30 May 2024, then that
// day's bars. Under reduced motion, or without script, the four frames simply stack as static blocks.
// The real series/cmc100.json is fetched only when the section is near.
import data from 'virtual:landing-data'
import { reducedMotion, run } from '../shared/loop'

const NS = 'http://www.w3.org/2000/svg'
const svgEl = <K extends keyof SVGElementTagNameMap>(name: K, attrs: Record<string, string | number> = {}) => {
  const e = document.createElementNS(NS, name)
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v))
  return e
}
const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v))
const smooth = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a))
  return t * t * (3 - 2 * t)
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const dshort = (iso: string) => {
  const [y, m, d] = iso.split('-')
  return `${Number(d)} ${MONTHS[Number(m) - 1]} ${y}`
}

interface Series {
  dates: string[]
  pub: number[]
  reb: number[]
}

function makeChart(svg: SVGSVGElement, s: Series, W: number, H: number) {
  const ML = 44
  const MR = 12
  const MT = 14
  const MB = 30
  const PW = W - ML - MR
  const PH = H - MT - MB
  const n = s.dates.length
  const iDay = s.dates.indexOf(data.day.date)
  svg.replaceChildren()
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`)
  svg.style.aspectRatio = `${W} / ${H}`
  const clip = svgEl('clipPath', { id: 'plot-clip' })
  clip.append(svgEl('rect', { x: ML, y: MT, width: PW, height: PH }))
  const grid = svgEl('g')
  const labels = svgEl('g')
  // the clip lives on an outer group: a clip-path is applied in the element's own (transformed) coordinates
  const clipG = svgEl('g', { 'clip-path': 'url(#plot-clip)' })
  const cam = svgEl('g')
  clipG.append(cam)
  const path = (v: number[]) => 'M' + v.map((y, i) => `${i},${y}`).join(' ')
  cam.append(svgEl('path', { class: 'ln-pub', d: path(s.pub) }), svgEl('path', { class: 'ln-reb', d: path(s.reb) }))
  const mark = svgEl('line', { class: 'mark', y1: MT, y2: MT + PH })
  const markT = svgEl('text', { class: 'mark-t', 'text-anchor': 'middle', y: MT + 12 })
  markT.textContent = data.day.label
  svg.append(clip, grid, clipG, mark, markT, labels)
  const ticks = Array.from({ length: 5 }, () => {
    const line = svgEl('line', { class: 'grid', x1: ML, x2: ML + PW })
    const text = svgEl('text', { x: ML - 8, 'text-anchor': 'end' })
    grid.append(line)
    labels.append(text)
    return { line, text }
  })
  const xl = svgEl('text', { x: ML, y: H - 10 })
  const xr = svgEl('text', { x: ML + PW, y: H - 10, 'text-anchor': 'end' })
  labels.append(xl, xr)

  /** Point the camera at the index window [lo, hi]. */
  return (lo: number, hi: number, dayOpacity: number): string => {
    const a = Math.max(0, Math.floor(lo))
    const b = Math.min(n - 1, Math.ceil(hi))
    let ymin = Infinity
    let ymax = -Infinity
    for (let i = a; i <= b; i++) {
      ymin = Math.min(ymin, s.pub[i], s.reb[i])
      ymax = Math.max(ymax, s.pub[i], s.reb[i])
    }
    const padY = (ymax - ymin) * 0.1 || 1
    ymin -= padY
    ymax += padY
    const sx = PW / (hi - lo)
    const sy = PH / (ymax - ymin)
    cam.setAttribute('transform', `matrix(${sx} 0 0 ${-sy} ${ML - lo * sx} ${MT + PH + ymin * sy})`)
    const step = niceStep((ymax - ymin) / 4)
    const first = Math.ceil(ymin / step) * step
    ticks.forEach((t, k) => {
      const v = first + k * step
      const y = MT + PH - (v - ymin) * sy
      const show = v <= ymax && y >= MT && y <= MT + PH
      t.line.setAttribute('y1', String(y))
      t.line.setAttribute('y2', String(y))
      t.line.style.display = show ? '' : 'none'
      t.text.setAttribute('y', String(y + 4))
      t.text.textContent = show ? (step < 1 ? v.toFixed(1) : v.toFixed(0)) : ''
    })
    const xDay = ML + (iDay - lo) * sx
    mark.setAttribute('x1', String(xDay))
    mark.setAttribute('x2', String(xDay))
    markT.setAttribute('x', String(clamp(xDay, ML + 40, ML + PW - 40)))
    mark.style.opacity = markT.style.opacity = String(dayOpacity)
    const d0 = s.dates[clamp(Math.round(lo), 0, n - 1)]
    const d1 = s.dates[clamp(Math.round(hi), 0, n - 1)]
    xl.textContent = dshort(d0)
    xr.textContent = dshort(d1)
    return `${dshort(d0)} to ${dshort(d1)}`
  }
}
const niceStep = (raw: number) => {
  const p = Math.pow(10, Math.floor(Math.log10(raw)))
  const f = raw / p
  return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * p
}

function makeBars(svg: SVGSVGElement, W: number) {
  const bars = data.day.bars
  const rowH = 26
  const top = 34
  const H = top + bars.length * rowH + 10
  svg.replaceChildren()
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`)
  svg.style.aspectRatio = `${W} / ${H}`
  const vmin = Math.min(...bars.map((b) => b.bp), 0)
  const vmax = Math.max(...bars.map((b) => b.bp), 0)
  const x0 = 62
  const x1 = W - 84
  const sx = (x1 - x0) / (vmax - vmin)
  const zero = x0 - vmin * sx
  const title = svgEl('text', { x: 8, y: 16 })
  title.textContent = `${data.day.label}: relative contribution, bp`
  svg.append(title, svgEl('line', { class: 'axis', x1: zero, x2: zero, y1: top - 6, y2: H - 6 }))
  const rects: { r: SVGRectElement; v: SVGTextElement; bp: number }[] = []
  bars.forEach((b, i) => {
    const y = top + i * rowH
    const hl = b.sym === 'GRAM'
    const lab = svgEl('text', { class: 'lab', x: 8, y: y + rowH * 0.66 })
    lab.textContent = b.sym
    const r = svgEl('rect', { class: 'bar' + (hl ? ' hl' : ''), x: zero, y: y + 3, width: 0, height: rowH - 7 })
    const v = svgEl('text', { class: 'val', x: W - 8, y: y + rowH * 0.66, 'text-anchor': 'end' })
    v.textContent = `${b.label} bp`
    svg.append(lab, r, v)
    rects.push({ r, v, bp: b.bp })
    if (hl) {
      const note = svgEl('text', { class: 'note', x: zero + 8, y: y + rowH * 0.66 })
      note.textContent = `supply ${data.day.gramSupply}`
      svg.append(note)
    }
  })
  return (f: number) => {
    for (const { r, v, bp } of rects) {
      const w = Math.abs(bp) * sx * f
      r.setAttribute('x', String(bp < 0 ? zero - w : zero))
      r.setAttribute('width', String(w))
      v.style.opacity = String(clamp(f * 1.4 - 0.2))
    }
  }
}

export function initPinned(): void {
  const root = document.getElementById('how')
  if (!root) return
  const track = root.querySelector<HTMLElement>('.pin-track')!
  const stage = root.querySelector<HTMLElement>('.pin-stage')!
  const texts = [...root.querySelectorAll<HTMLElement>('.step-text')]
  const frames = [...root.querySelectorAll<HTMLElement>('.step-frame')]
  const railBtns = [...root.querySelectorAll<HTMLButtonElement>('[data-goto]')]
  const chartSvg = root.querySelector<SVGSVGElement>('[data-chart]')!
  const barsSvg = root.querySelector<SVGSVGElement>('[data-bars]')!
  const cap = root.querySelector<HTMLElement>('[data-chart-cap]')
  const pinned = !reducedMotion()
  let drawBars = makeBars(barsSvg, Math.max(300, Math.round(barsSvg.getBoundingClientRect().width) || 640))
  let series: Series | null = null
  let camera: ((lo: number, hi: number, day: number) => string) | null = null
  let n = 0
  let iDay = 0
  let loading = false

  const ensureSeries = async () => {
    if (camera || loading) return
    loading = true
    try {
      const res = await fetch('/data/series/cmc100.json')
      if (!res.ok) throw new Error(String(res.status))
      const j = await res.json()
      series = { dates: j.dates, pub: j.published_value, reb: j.methods.mcap_basis_published.level }
      n = series.dates.length
      iDay = series.dates.indexOf(data.day.date)
      layout()
    } catch {
      if (cap) cap.textContent = 'the chart could not load its data'
    }
  }

  /** Size the two drawings to the room they have, so their text stays readable on a phone. */
  const layout = () => {
    const W = Math.max(300, Math.round(chartSvg.getBoundingClientRect().width) || 640)
    drawBars = makeBars(barsSvg, Math.max(300, Math.round(barsSvg.getBoundingClientRect().width) || W))
    if (series) camera = makeChart(chartSvg, series, W, clamp(Math.round(W * 0.6), 250, 400))
    update(shown)
  }
  let rt = 0
  addEventListener('resize', () => {
    clearTimeout(rt)
    rt = window.setTimeout(layout, 200)
  })

  const progress = () => {
    const top = track.getBoundingClientRect().top
    const range = track.offsetHeight - stage.offsetHeight
    return range <= 0 ? 0 : clamp(-top / range)
  }

  /** Draw the section at progress p (0 to 1). Each step's visual settles fully before the next step begins. */
  const update = (p: number) => {
    if (!pinned) {
      camera?.(0, n - 1, 0)
      drawBars(1)
      return
    }
    const step = p < 0.25 ? 0 : p < 0.5 ? 1 : p < 0.75 ? 2 : 3
    texts.forEach((t, i) => (t.dataset.active = String(i === step)))
    railBtns.forEach((b, i) => (i === step ? b.setAttribute('aria-current', 'step') : b.removeAttribute('aria-current')))
    root.querySelector<HTMLElement>('.pin-line span')?.style.setProperty('--p', p.toFixed(4))
    // step 1 [0, .25]: the archive cards hold. Step 2 [.25, .5]: the chart appears, holds at full history, zooms to a month.
    // Step 3 [.5, .75]: zoom to the day, hold, then the bars. Step 4 [.75, 1]: the checks. Every move ends before the next begins.
    const o0 = 1 - smooth(0.25, 0.3, p)
    const o1 = smooth(0.25, 0.3, p) * (1 - smooth(0.62, 0.67, p))
    const o2 = smooth(0.62, 0.67, p) * (1 - smooth(0.75, 0.8, p))
    const o3 = smooth(0.75, 0.8, p)
    ;[o0, o1, o2, o3].forEach((o, i) => {
      frames[i].style.opacity = o.toFixed(3)
      frames[i].dataset.live = String(o > 0.5)
    })
    if (camera) {
      const t1 = smooth(0.36, 0.46, p)
      const t2 = smooth(0.5, 0.58, p)
      let lo = 0
      let hi = n - 1
      lo += (iDay - 15 - lo) * t1
      hi += (iDay + 15 - hi) * t1
      lo += (iDay - 3 - lo) * t2
      hi += (iDay + 3 - hi) * t2
      const text = camera(lo, hi, smooth(0.54, 0.6, p))
      if (cap) cap.textContent = text
    }
    drawBars(smooth(0.665, 0.72, p))
  }

  // the scrub: the drawn progress eases toward the scroll position every frame, so nothing jumps
  let target = progress()
  let shown = target
  const follow = (dt: number) => {
    shown += (target - shown) * (1 - Math.exp(-dt * 7))
    if (Math.abs(target - shown) < 0.0004) shown = target
    update(shown)
    return shown !== target
  }
  const onScroll = () => {
    target = progress()
    run(follow)
  }

  if (pinned) {
    root.classList.add('pin-on')
    target = progress()
    shown = target
    addEventListener('scroll', onScroll, { passive: true })
    addEventListener('resize', onScroll)
    railBtns.forEach((b) =>
      b.addEventListener('click', () => {
        const i = Number(b.dataset.goto)
        const top = track.getBoundingClientRect().top + scrollY
        const range = track.offsetHeight - stage.offsetHeight
        scrollTo({ top: top + [0.05, 0.4, 0.6, 0.88][i] * range, behavior: 'smooth' })
      }),
    )
  }
  update(shown)

  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver(
      (es) => {
        if (es.some((e) => e.isIntersecting)) {
          void ensureSeries()
          io.disconnect()
        }
      },
      { rootMargin: '120% 0px' },
    )
    io.observe(root)
  } else void ensureSeries()
}
