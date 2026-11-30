import type { RoundingIndex } from '../lib/rounding'
import { plain } from '../lib/format'
import { usePlot } from './usePlot'

const STYLE = { background: 'transparent', overflow: 'visible', fontFamily: 'inherit', fontSize: '11px' }
const utc = (iso: string): Date => new Date(`${iso}T00:00:00Z`)

/** Each day's |residual| against what rounding could make that day: one axis, square-root scale, bp. */
export function RoundingChart({ ix, residualBp, width, label }: { ix: RoundingIndex; residualBp: number[]; width: number; label: string }) {
  const height = 210
  const ref = usePlot(
    (Plot) => {
      if (width < 60) return null
      const pts = ix.dates.map((date, i) => {
        const size = Math.abs(residualBp[i]!)
        return { date: utc(date), day: date, size, bound: ix.bound_bp[i]!, typical: ix.typical_bp[i]!, outside: size > ix.bound_bp[i]! }
      })
      const launch = utc(ix.launch_date)
      const first = pts[0]!.date
      const peak = Math.max(...pts.map((p) => p.size))
      const narrow = width < 520 // no room for both stage labels: the key explains the shading
      return Plot.plot({
        width,
        height,
        marginLeft: 44,
        marginRight: 8,
        marginTop: 22,
        marginBottom: 24,
        style: STYLE,
        x: { type: 'utc', label: null, domain: [first, pts[pts.length - 1]!.date], ticks: width < 520 ? 3 : 6, tickSize: 0, tickPadding: 6 },
        y: { type: 'sqrt', label: null, grid: true, ticks: [1, 5, 20, 50].filter((t) => t <= peak), tickFormat: (v: number) => `${v}`, tickSize: 0 },
        marks: [
          Plot.rectX([{ x1: first, x2: launch }], { x1: 'x1', x2: 'x2', fill: 'var(--paper-2)' }),
          Plot.ruleX([launch], { stroke: 'var(--ink-3)', strokeDasharray: '3 3' }),
          Plot.text([{ x: first, t: narrow ? label : `${label} · back-filled` }], { x: 'x', text: 't', frameAnchor: 'top', textAnchor: 'start', dx: 4, dy: -16, fill: 'var(--ink-2)', fontWeight: 600 }),
          Plot.text([{ x: launch, t: 'live' }], { x: 'x', text: 't', frameAnchor: 'top', textAnchor: 'start', dx: 6, dy: -16, fill: 'var(--ink-2)', fontWeight: 600 }),
          Plot.dot(pts.filter((p) => !p.outside), { x: 'date', y: 'size', r: 1.3, fill: 'var(--ink-3)', fillOpacity: 0.6 }),
          Plot.dot(pts.filter((p) => p.outside), { x: 'date', y: 'size', r: 1.6, fill: 'var(--residual)' }),
          Plot.lineY(pts, { x: 'date', y: 'bound', stroke: 'var(--ink)', strokeWidth: narrow ? 0.6 : 1.2 }),
          Plot.lineY(pts, { x: 'date', y: 'typical', stroke: 'var(--ink)', strokeWidth: narrow ? 0.6 : 1, strokeDasharray: '2 3' }),
          Plot.ruleX(pts, Plot.pointerX({ x: 'date', stroke: 'var(--ink-3)' })),
          Plot.tip(
            pts,
            Plot.pointerX({
              x: 'date',
              y: 'size',
              fill: 'var(--paper)',
              stroke: 'var(--rule)',
              title: (p: (typeof pts)[number]) => `${p.day}\nresidual ${plain(p.size, 2)} bp${p.outside ? ', outside' : ', within'}\nworst case ${plain(p.bound, 2)} bp\ntypical ${plain(p.typical, 2)} bp`,
            }),
          ),
        ],
      }) as unknown as Element
    },
    [ix, residualBp, width, label],
  )
  return <div ref={ref} style={{ height }} role="img" aria-label={`${label} daily residual size against the rounding bound`} />
}
