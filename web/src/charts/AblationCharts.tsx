import { usePlot } from './usePlot'

const STYLE = { background: 'transparent', overflow: 'visible', fontFamily: 'inherit', fontSize: '11px' }
const utc = (iso: string): Date => new Date(`${iso}T00:00:00Z`)
const minus = (v: number): string => (v < 0 ? '−' : '') + Math.abs(v)

/**
 * One panel of the two-by-two: replica / published - 1, percent, signed. All four panels are given the same
 * linear domain and the same colour, so only the line differs between them.
 */
export function PanelGap({
  dates,
  gap,
  domain,
  width,
  label,
}: {
  dates: string[]
  gap: number[]
  domain: [number, number]
  width: number
  label: string
}) {
  const height = 180
  const ref = usePlot(
    (Plot) => {
      if (width < 60) return null
      return Plot.plot({
        width,
        height,
        marginLeft: 36,
        marginRight: 8,
        marginTop: 8,
        marginBottom: 26,
        style: STYLE,
        x: { type: 'utc', label: null, ticks: 3, tickSize: 0, tickPadding: 8 },
        y: { type: 'linear', domain, nice: true, label: null, grid: true, ticks: 5, tickSize: 0, tickFormat: (v: number) => `${minus(v)}%` },
        marks: [
          Plot.ruleY([0], { stroke: 'var(--ink-3)' }),
          Plot.lineY(
            dates.map((d, i) => ({ date: utc(d), v: gap[i] })),
            { x: 'date', y: 'v', stroke: 'var(--price)', strokeWidth: 1.3 },
          ),
        ],
      }) as unknown as Element
    },
    [dates, gap, domain[0], domain[1], width],
  )
  return <div ref={ref} style={{ height }} role="img" aria-label={`Gap to the published level over time, percent: ${label}`} />
}
