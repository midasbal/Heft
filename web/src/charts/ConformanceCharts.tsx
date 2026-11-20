import type { IntradayWindow } from '../generated/heft-export'
import { changeTimes, minutesFromMidnight } from '../lib/conformance'
import { usePlot } from './usePlot'

const STYLE = { background: 'transparent', overflow: 'visible', fontFamily: 'inherit', fontSize: '11px' }
const utc = (iso: string): Date => new Date(`${iso}T00:00:00Z`)

/** One dot per rebalance date for each named asset the rule would select but the index leaves out. */
export function ExclusionStrip({
  all,
  rows,
  width,
}: {
  all: string[]
  rows: { symbol: string; dates: string[]; total: number }[]
  width: number
}) {
  const height = 28 + rows.length * 26
  const ref = usePlot(
    (Plot) => {
      if (width < 60) return null
      const miss = rows.flatMap((r) => r.dates.map((d) => ({ date: utc(d), name: `${r.symbol} (${r.total})` })))
      const first = utc(all[0])
      const last = utc(all[all.length - 1])
      return Plot.plot({
        width,
        height,
        marginLeft: 70,
        marginRight: 8,
        marginTop: 6,
        marginBottom: 22,
        style: STYLE,
        x: { type: 'utc', label: null, domain: [first, last], ticks: width < 520 ? 3 : 6, tickSize: 0, tickPadding: 8 },
        y: { label: null, domain: rows.map((r) => `${r.symbol} (${r.total})`), tickSize: 0 },
        marks: [
          Plot.ruleY(rows.map((r) => `${r.symbol} (${r.total})`), { stroke: 'var(--rule-soft)' }),
          Plot.dot(all.map((d) => ({ date: utc(d) })), { x: 'date', y: () => `${rows[0].symbol} (${rows[0].total})`, r: 1.6, fill: 'var(--rule)' }),
          Plot.dot(miss, { x: 'date', y: 'name', r: 4.5, fill: 'var(--residual)' }),
        ],
      }) as unknown as Element
    },
    [all, rows, width],
  )
  return <div ref={ref} style={{ height }} role="img" aria-label="CMC20 dates on which the selection rule's names are left out" />
}

/** Each 5-minute row of each window as a dot; the rows where constituents change are filled. */
export function TimingStrip({ windows, width }: { windows: IntradayWindow[]; width: number }) {
  const labels = windows.map((w) => `${w.index_code === 'cmc100' ? 'CMC100' : 'CMC20'} · ${w.date.slice(5)}`)
  const height = 30 + windows.length * 20
  const ref = usePlot(
    (Plot) => {
      if (width < 60) return null
      const pts = windows.flatMap((w, i) => {
        const changed = new Set(changeTimes(w))
        return w.points.map((p) => ({ x: minutesFromMidnight(p.time), y: labels[i], changed: changed.has(p.time) }))
      })
      return Plot.plot({
        width,
        height,
        marginLeft: 108,
        marginRight: 10,
        marginTop: 6,
        marginBottom: 26,
        style: STYLE,
        x: { label: null, domain: [-22, 22], ticks: [-20, -10, 0, 10, 20], tickFormat: (m: number) => (m === 0 ? '00:00' : `${m > 0 ? '+' : '−'}${Math.abs(m)} min`), tickSize: 0, tickPadding: 8 },
        y: { label: null, domain: labels, tickSize: 0 },
        marks: [
          Plot.ruleX([0], { stroke: 'var(--ink-3)', strokeDasharray: '3 3' }),
          Plot.dot(pts.filter((p) => !p.changed), { x: 'x', y: 'y', r: 2.4, fill: 'var(--rule)' }),
          Plot.dot(pts.filter((p) => p.changed), { x: 'x', y: 'y', r: 5, fill: 'var(--residual)' }),
        ],
      }) as unknown as Element
    },
    [windows, width],
  )
  return <div ref={ref} style={{ height }} role="img" aria-label="Rows at which the published constituents change around 00:00 UTC" />
}
