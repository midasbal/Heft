import { ticks as d3ticks } from 'd3'
import { signed } from '../lib/format'
import { usePlot } from './usePlot'

interface Props {
  times: number[]
  /** Level residual in percent (rebuilt / published - 1), same length as `times`. */
  values: (number | null)[]
  width: number
  height: number
  left: number
  right: number
}

/** The honesty layer: how far the rebuilt level sits from the published one, always visible. */
export function ResidualStrip({ times, values, width, height, left, right }: Props) {
  const ref = usePlot(
    (Plot) => {
      if (width < 50) return null
      const data = times
        .map((t, i) => ({ date: new Date(t), v: values[i] }))
        .filter((d): d is { date: Date; v: number } => d.v != null)
      const lo = Math.min(-0.25, ...data.map((d) => d.v))
      const hi = Math.max(0.25, ...data.map((d) => d.v))
      const pad = (hi - lo) * 0.12
      const domain: [number, number] = [lo - pad, hi + pad]
      const tickValues = d3ticks(lo, hi, 3).filter((t) => t !== 0)
      const first = data[0].date
      const last = data[data.length - 1]
      return Plot.plot({
        width,
        height,
        marginLeft: left,
        marginRight: right,
        marginTop: 4,
        marginBottom: 4,
        style: { background: 'transparent', overflow: 'visible', fontFamily: 'inherit', fontSize: '11px' },
        x: { type: 'utc', domain: [new Date(times[0]), new Date(times[times.length - 1])], axis: null },
        y: { domain, axis: null },
        marks: [
          Plot.ruleY(tickValues, { stroke: 'var(--rule-soft)' }),
          Plot.ruleY([0], { stroke: 'var(--rule)' }),
          Plot.text(tickValues, {
            x: first,
            y: (d: number) => d,
            text: (d: number) => signed(d, Math.abs(d) < 1 ? 1 : 0, '%'),
            textAnchor: 'start',
            dy: -6,
            fill: 'var(--ink-3)',
          }),
          Plot.areaY(data, { x: 'date', y1: 0, y2: 'v', fill: 'var(--residual)', fillOpacity: 0.2 }),
          Plot.lineY(data, { x: 'date', y: 'v', stroke: 'var(--residual)', strokeWidth: 1.3 }),
          Plot.text([last], {
            x: 'date',
            y: 'v',
            text: (d: { v: number }) => signed(d.v, 2, '%'),
            textAnchor: 'start',
            dx: 10,
            fill: 'var(--residual)',
            fontWeight: 600,
            fontSize: 12,
          }),
        ],
      }) as unknown as Element
    },
    [times, values, width, height, left, right],
  )
  return <div ref={ref} style={{ height }} />
}
