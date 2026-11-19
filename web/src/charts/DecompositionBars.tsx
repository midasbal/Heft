import type { Decomposition } from '../../../contract/heft-export'
import { usePlot } from './usePlot'

interface Props {
  rows: { label: string; d: Decomposition }[]
  width: number
}

/**
 * How each published return is built: price from zero, then circulating supply, then the open
 * residual, ending at the published value. One shared scale so the two windows are comparable.
 */
export function DecompositionBars({ rows, width }: Props) {
  const height = 28 + rows.length * 44
  const ref = usePlot(
    (Plot) => {
      if (width < 50) return null
      const segs = rows.flatMap(({ label, d }) => {
        const p = d.price_only_return_pct
        const s = d.supply_points
        const r = d.residual_points
        return [
          { label, kind: 'price', x1: 0, x2: p },
          { label, kind: 'supply', x1: p, x2: p + s },
          { label, kind: 'residual', x1: p + s, x2: p + s + r },
        ]
      })
      const published = rows.map(({ label, d }) => ({ label, x: d.published_return_pct }))
      const all = segs.flatMap((s) => [s.x1, s.x2])
      const lo = Math.min(0, ...all)
      const hi = Math.max(0, ...all)
      const pad = (hi - lo) * 0.06
      const pick = (k: string) => segs.filter((s) => s.kind === k)
      return Plot.plot({
        width,
        height,
        marginLeft: 118,
        marginRight: 8,
        marginTop: 6,
        marginBottom: 22,
        style: { background: 'transparent', overflow: 'visible', fontFamily: 'inherit', fontSize: '11px' },
        x: { domain: [lo - pad, hi + pad], grid: false, label: null, tickFormat: (d: number) => `${d < 0 ? '\u2212' : ''}${Math.abs(d)}%`, ticks: 6, tickSize: 0, tickPadding: 8 },
        y: { domain: rows.map((r) => r.label), label: null, tickSize: 0, padding: 0.45 },
        marks: [
          Plot.ruleX([0], { stroke: 'var(--rule)' }),
          Plot.barX(pick('price'), { y: 'label', x1: 'x1', x2: 'x2', fill: 'var(--price)' }),
          Plot.barX(pick('supply'), { y: 'label', x1: 'x1', x2: 'x2', fill: 'var(--supply)' }),
          Plot.barX(pick('residual'), { y: 'label', x1: 'x1', x2: 'x2', fill: 'var(--residual)' }),
          Plot.tickX(published, { y: 'label', x: 'x', stroke: 'var(--ink)', strokeWidth: 2, insetTop: -5, insetBottom: -5 }),
        ],
      }) as unknown as Element
    },
    [rows, width, height],
  )
  return <div ref={ref} style={{ height }} aria-hidden="true" />
}
