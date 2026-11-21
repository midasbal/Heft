import type { ReplicaVariant } from '../generated/heft-export'
import { binLabels } from '../lib/replica'
import { usePlot } from './usePlot'

const STYLE = { background: 'transparent', overflow: 'visible', fontFamily: 'inherit', fontSize: '11px' }
const utc = (iso: string): Date => new Date(`${iso}T00:00:00Z`)
export const VARIANT_COLOR: Record<string, string> = { pure: 'var(--price)', observed: 'var(--rebuilt)' }
const minus = (v: number): string => (v < 0 ? '−' : '') + Math.abs(v)

/** The published level (a wide pale line) with each replica variant drawn over it. */
export function LevelOverlay({
  dates,
  published,
  variants,
  width,
}: {
  dates: string[]
  published: (number | null)[]
  variants: ReplicaVariant[]
  width: number
}) {
  const height = 300
  const ref = usePlot(
    (Plot) => {
      if (width < 60) return null
      const pub = dates.map((d, i) => ({ date: utc(d), v: published[i] }))
      return Plot.plot({
        width,
        height,
        marginLeft: 44,
        marginRight: 8,
        marginTop: 10,
        marginBottom: 28,
        style: STYLE,
        x: { type: 'utc', label: null, ticks: width < 520 ? 3 : 6, tickSize: 0, tickPadding: 8 },
        y: { label: null, grid: true, ticks: 5, tickSize: 0 },
        marks: [
          Plot.lineY(pub, { x: 'date', y: 'v', stroke: 'var(--ink)', strokeWidth: 6, strokeOpacity: 0.3 }),
          ...variants.map((v) =>
            Plot.lineY(
              v.dates.map((d, i) => ({ date: utc(d), v: v.level[i] })),
              { x: 'date', y: 'v', stroke: VARIANT_COLOR[v.variant], strokeWidth: 1 },
            ),
          ),
        ],
      }) as unknown as Element
    },
    [dates, published, variants, width],
  )
  return <div ref={ref} style={{ height }} role="img" aria-label="Replica level over the published level" />
}

/** replica / published - 1, in percent, for each variant. */
export function GapChart({ variants, width }: { variants: ReplicaVariant[]; width: number }) {
  const height = 190
  const ref = usePlot(
    (Plot) => {
      if (width < 60) return null
      return Plot.plot({
        width,
        height,
        marginLeft: 44,
        marginRight: 8,
        marginTop: 10,
        marginBottom: 28,
        style: STYLE,
        x: { type: 'utc', label: null, ticks: width < 520 ? 3 : 6, tickSize: 0, tickPadding: 8 },
        y: { label: null, grid: true, ticks: 5, tickSize: 0, tickFormat: (v: number) => `${minus(v)}%` },
        marks: [
          Plot.ruleY([0], { stroke: 'var(--ink-3)' }),
          ...variants.map((v) =>
            Plot.lineY(
              v.dates.map((d, i) => ({ date: utc(d), v: v.gap_pct[i] })),
              { x: 'date', y: 'v', stroke: VARIANT_COLOR[v.variant], strokeWidth: 1.3 },
            ),
          ),
        ],
      }) as unknown as Element
    },
    [variants, width],
  )
  return <div ref={ref} style={{ height }} role="img" aria-label="Gap between the replica and the published level, percent" />
}

/** Days per size of daily error (basis points), one bar per variant in each bin. */
export function ErrorHist({ variants, width }: { variants: ReplicaVariant[]; width: number }) {
  const height = 220
  const ref = usePlot(
    (Plot) => {
      if (width < 60) return null
      const labels = binLabels(variants[0].hist.edges_bp)
      const data = variants.flatMap((v) => v.hist.counts.map((count, i) => ({ bin: labels[i], variant: v.variant, count })))
      return Plot.plot({
        width,
        height,
        marginLeft: 44,
        marginRight: 8,
        marginTop: 10,
        marginBottom: 34,
        style: STYLE,
        fx: { label: null, domain: labels, tickSize: 0, padding: 0.12, tickFormat: (d: string) => (width < 520 && labels.indexOf(d) % 2 === 1 ? '' : d) },
        x: { axis: null, domain: variants.map((v) => v.variant) },
        y: { label: null, grid: true, ticks: 4, tickSize: 0, type: 'sqrt' },
        marks: [
          Plot.barY(data, { fx: 'bin', x: 'variant', y: 'count', fill: (d: { variant: string }) => VARIANT_COLOR[d.variant] }),
          Plot.ruleY([0], { stroke: 'var(--ink-3)' }),
        ],
      }) as unknown as Element
    },
    [variants, width],
  )
  return <div ref={ref} style={{ height }} role="img" aria-label="Days by size of daily error in basis points" />
}
