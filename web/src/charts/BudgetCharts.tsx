import type { DivisorBudget, RegimeSplit } from '../generated/heft-export'
import { bp as fmtBp, plain } from '../lib/format'
import { usePlot } from './usePlot'

const STYLE = { background: 'transparent', overflow: 'visible', fontFamily: 'inherit', fontSize: '11px' }
const minus = (v: number): string => (v < 0 ? '−' : '') + Math.abs(v)
const utc = (iso: string): Date => new Date(`${iso}T00:00:00Z`)

/** CMC20's solved divisor against its value on the latest 1st: a sawtooth that resets monthly. */
export function SawtoothChart({ d, width }: { d: DivisorBudget; width: number }) {
  const height = 270
  const ref = usePlot(
    (Plot) => {
      if (width < 60) return null
      const pts = d.dates.map((date, i) => ({ date: utc(date), v: d.rel_to_month_start_bp[i], first: d.month_start[i] }))
      const firsts = pts.filter((p) => p.first)
      return Plot.plot({
        width,
        height,
        marginLeft: 44,
        marginRight: 8,
        marginTop: 10,
        marginBottom: 28,
        style: STYLE,
        x: { type: 'utc', label: null, ticks: width < 520 ? 3 : 6, tickSize: 0, tickPadding: 8 },
        y: { label: null, grid: true, tickFormat: (v: number) => minus(v), tickSize: 0, ticks: 5 },
        marks: [
          Plot.ruleX(firsts, { x: 'date', stroke: 'var(--rule-soft)' }),
          Plot.ruleY([0], { stroke: 'var(--rule)' }),
          Plot.lineY(pts, { x: 'date', y: 'v', stroke: 'var(--supply)', strokeWidth: 1.3 }),
          Plot.dot(firsts, { x: 'date', y: 'v', r: 2.2, fill: 'var(--ink)' }),
        ],
      }) as unknown as Element
    },
    [d, width],
  )
  return <div ref={ref} style={{ height }} role="img" aria-label="CMC20 divisor against its value on the 1st of the month" />
}

/** The average month: the divisor against the 1st, by day of month. */
export function MonthProfile({ d, width }: { d: DivisorBudget; width: number }) {
  const height = 270
  const ref = usePlot(
    (Plot) => {
      if (width < 60) return null
      const pts = d.month_profile_bp.map(([day, v]) => ({ day, v }))
      return Plot.plot({
        width,
        height,
        marginLeft: 40,
        marginRight: 10,
        marginTop: 10,
        marginBottom: 28,
        style: STYLE,
        x: { label: null, ticks: 5, tickSize: 0, tickPadding: 8 },
        y: { label: null, grid: true, tickFormat: (v: number) => minus(v), tickSize: 0, ticks: 5 },
        marks: [
          Plot.ruleY([0], { stroke: 'var(--rule)' }),
          Plot.lineY(pts, { x: 'day', y: 'v', stroke: 'var(--supply)', strokeWidth: 2 }),
          Plot.dot(pts, { x: 'day', y: 'v', r: 2, fill: 'var(--supply)' }),
        ],
      }) as unknown as Element
    },
    [d, width],
  )
  return <div ref={ref} style={{ height }} role="img" aria-label="Average divisor drift within a month" />
}

/** Daily |residual| with the back-filled period shaded, and each regime's mean marked. */
export function RegimeChart({ r, width, label }: { r: RegimeSplit; width: number; label: string }) {
  const height = 170
  const ref = usePlot(
    (Plot) => {
      if (width < 60) return null
      const pts = r.dates.map((date, i) => ({ date: utc(date), v: Math.abs(r.residual_bp[i] ?? 0) }))
      const first = utc(r.dates[0])
      const launch = utc(r.launch_date)
      const last = utc(r.dates[r.dates.length - 1])
      const mean = (pp: number): number => pp * 100 // exported pp -> bp for the same axis
      const peak = Math.max(...pts.map((p) => p.v))
      const meanLabel = (pp: number): string => `${plain(pp, 4)} pp a day`
      return Plot.plot({
        width,
        height,
        marginLeft: 44,
        marginRight: 8,
        marginTop: 22,
        marginBottom: 24,
        style: STYLE,
        x: { type: 'utc', label: null, domain: [first, last], ticks: width < 520 ? 3 : 6, tickSize: 0, tickPadding: 6 },
        y: { type: 'sqrt', label: null, grid: true, ticks: [5, 20, 50].filter((t) => t <= peak), tickFormat: (v: number) => `${v}`, tickSize: 0 },
        marks: [
          Plot.rectX([{ x1: first, x2: launch }], { x1: 'x1', x2: 'x2', fill: 'var(--paper-2)' }),
          Plot.ruleX([launch], { stroke: 'var(--ink-3)', strokeDasharray: '3 3' }),
          Plot.text([{ x: first, t: `${label} · back-filled` }], { x: 'x', text: 't', frameAnchor: 'top', textAnchor: 'start', dx: 4, dy: -16, fill: 'var(--ink-2)', fontWeight: 600 }),
          Plot.text([{ x: launch, t: 'live' }], { x: 'x', text: 't', frameAnchor: 'top', textAnchor: 'start', dx: 6, dy: -16, fill: 'var(--ink-2)', fontWeight: 600 }),
          Plot.lineY(pts, { x: 'date', y: 'v', stroke: 'var(--residual)', strokeWidth: 0.9, strokeOpacity: 0.85 }),
          Plot.text([{ date: launch, v: mean(r.back_filled.mean_abs_daily_error_pp), t: meanLabel(r.back_filled.mean_abs_daily_error_pp) }], { x: 'date', y: 'v', text: 't', textAnchor: 'end', dx: -6, dy: -8, fill: 'var(--ink)', fontWeight: 600, fontSize: 11 }),
          Plot.text([{ date: last, v: mean(r.live.mean_abs_daily_error_pp), t: meanLabel(r.live.mean_abs_daily_error_pp) }], { x: 'date', y: 'v', text: 't', textAnchor: 'end', dx: -4, dy: -10, fill: 'var(--ink)', fontWeight: 600, fontSize: 11, stroke: 'var(--paper)', strokeWidth: 4, paintOrder: 'stroke' }),
          Plot.lineY([{ date: first, v: mean(r.back_filled.mean_abs_daily_error_pp) }, { date: launch, v: mean(r.back_filled.mean_abs_daily_error_pp) }], { x: 'date', y: 'v', stroke: 'var(--ink)', strokeWidth: 2 }),
          Plot.lineY([{ date: launch, v: mean(r.live.mean_abs_daily_error_pp) }, { date: last, v: mean(r.live.mean_abs_daily_error_pp) }], { x: 'date', y: 'v', stroke: 'var(--ink)', strokeWidth: 2 }),
        ],
      }) as unknown as Element
    },
    [r, width, label],
  )
  return <div ref={ref} style={{ height }} role="img" aria-label={`${label} daily reconstruction error, back-filled versus live`} />
}

export const fmt = { bp: fmtBp, plain }
