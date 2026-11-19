import { area, extent, line, scaleLinear, scaleUtc, utcMonth, utcYear } from 'd3'
import { type PointerEvent, useMemo, useRef, useState } from 'react'
import type { IndexSeries, RebalanceMarker, SupplyEventRow } from '../../../contract/heft-export'
import {
  type RecurringStory,
  type Selection,
  eventKey,
  rebalanceKey,
} from '../lib/events'
import { bp, dateShort, level as fmtLevel, pct } from '../lib/format'
import { useTween, useWidth } from '../lib/hooks'
import { type Layer, methodOf, nearestIndex, toTime } from '../lib/series'
import { ResidualStrip } from './ResidualStrip'

const ML = 12
const STRIP_H = 96
const LANE_TOP_TICKS = 14
const LANE_GAP = 16
const LANE_H = 100
const AXIS_H = 26

interface Props {
  series: IndexSeries
  layer: Layer
  notable: SupplyEventRow[]
  recurring: RecurringStory[]
  rebalances: RebalanceMarker[]
  selection: Selection | null
  onSelect: (s: Selection | null) => void
  hover: number | null
  onHover: (i: number | null) => void
}

interface Tip {
  x: number
  y: number
  title: string
  detail: string
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** Quiet resolver: push two label positions apart to at least `gap` pixels. */
function separate(a: number, b: number, gap: number): [number, number] {
  const d = b - a
  if (Math.abs(d) >= gap) return [a, b]
  const push = (gap - Math.abs(d)) / 2
  return d >= 0 ? [a - push, b + push] : [a + push, b - push]
}

export function ChartStack(props: Props) {
  const { series, layer, notable, recurring, rebalances, selection, onSelect, hover, onHover } = props
  const wrap = useRef<HTMLDivElement | null>(null)
  const width = useWidth(wrap)
  const [tip, setTip] = useState<Tip | null>(null)

  const narrow = width < 700
  const MR = narrow ? 70 : 138
  const mainH = narrow ? 300 : 440
  const plotRight = Math.max(ML + 10, width - MR)

  const times = useMemo(() => series.dates.map(toTime), [series])
  const target = useMemo(() => methodOf(series, layer).level, [series, layer])
  const rebuilt = useTween(target)
  const residualTarget = useMemo(
    () => methodOf(series, layer).cumulative_level_residual.map((v) => (v == null ? null : v * 100)),
    [series, layer],
  )
  const residual = useTween(residualTarget)

  const x = useMemo(
    () => scaleUtc().domain([times[0], times[times.length - 1]]).range([ML, plotRight]),
    [times, plotRight],
  )
  const published = series.published_value
  const priceLevels = methodOf(series, 'price').level

  const yDomain = useMemo(() => {
    const all = [
      ...published,
      ...methodOf(series, 'price').level,
      ...methodOf(series, 'supply').level,
      ...methodOf(series, 'exact').level,
    ].filter((v): v is number => v != null)
    const [lo, hi] = extent(all) as [number, number]
    const pad = (hi - lo) * 0.05
    return [lo - pad, hi + pad] as [number, number]
  }, [series, published])
  const y = useMemo(() => scaleLinear().domain(yDomain).range([mainH - 6, 10]).nice(), [yDomain, mainH])

  const idx = useMemo(() => times.map((_, i) => i), [times])
  const mkLine = (vals: (number | null)[]) =>
    line<number>()
      .defined((i) => vals[i] != null)
      .x((i) => x(times[i]))
      .y((i) => y(vals[i] as number))(idx) ?? ''
  const pubPath = mkLine(published)
  const rebuiltPath = mkLine(rebuilt)
  const gapPath =
    area<number>()
      .defined((i) => published[i] != null && priceLevels[i] != null)
      .x((i) => x(times[i]))
      .y0((i) => y(published[i] as number))
      .y1((i) => y(priceLevels[i] as number))(idx) ?? ''

  const last = times.length - 1
  const pubEnd = published[last] as number
  const rebuiltEnd = (rebuilt[last] ?? target[last]) as number
  const [pubY, rebY] = separate(y(pubEnd), y(rebuiltEnd), 34)

  // ---- x axis ticks (shared by the lane) ----
  const xTicks = useMemo(() => {
    const interval = width < 520 ? utcYear.every(1) : width < 820 ? utcMonth.every(6) : utcMonth.every(3)
    return x.ticks(interval ?? utcYear.every(1)!)
  }, [x, width])

  // ---- lane ----
  const laneTop = LANE_TOP_TICKS + LANE_GAP
  const laneBottom = LANE_H - 4
  const maxAbs = Math.max(10, ...notable.map((e) => Math.abs(e.modelled_bp)))
  const impactY = scaleLinear().domain([-maxAbs, maxAbs]).range([laneBottom, laneTop])
  const center = impactY(0)

  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const px = e.clientX - rect.left
    if (px < ML - 6 || px > plotRight + 6) {
      onHover(null)
      return
    }
    onHover(nearestIndex(times, x.invert(Math.min(Math.max(px, ML), plotRight)).getTime()))
  }

  const showTip = (px: number, py: number, title: string, detail: string) =>
    setTip({ x: px, y: py, title, detail })
  const hideTip = () => setTip(null)

  const hx = hover != null ? x(times[hover]) : null
  const totalH = mainH + STRIP_H + 34 + LANE_H + AXIS_H

  const eventTip = (e: SupplyEventRow): [string, string] => [
    `${e.symbol ?? e.asset_id} \u00b7 ${dateShort(e.as_of_date)}`,
    `supply ${pct(e.supply_change_pct, 1)} \u00b7 ${bp(e.modelled_bp)}`,
  ]

  const key = (s: Selection | null) => (s ? (s.type === 'story' ? `story:${s.assetId}` : s.key) : '')
  const selKey = key(selection)

  const activate = (s: Selection) => (key(s) === selKey ? onSelect(null) : onSelect(s))
  const keyHandler = (s: Selection) => (ev: React.KeyboardEvent) => {
    if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault()
      activate(s)
    }
  }

  return (
    <div
      ref={wrap}
      className="chart"
      style={{ minHeight: totalH }}
      onPointerMove={onMove}
      onPointerLeave={() => {
        onHover(null)
        hideTip()
      }}
    >
      {width > 0 && (
        <>
          <svg
            width={width}
            height={mainH}
            role="img"
            aria-label={`Published index level and our rebuild, ${series.dates[0]} to ${series.dates[last]}`}
          >
            {y.ticks(5).map((t) => (
              <g key={t}>
                <line className="grid" x1={ML} x2={plotRight} y1={y(t)} y2={y(t)} />
                <text className="axis-label" x={ML} y={y(t) - 6}>
                  {t}
                </text>
              </g>
            ))}
            <path className={`gap-fill${layer === 'price' ? ' on' : ''}`} d={gapPath} />
            <path className="line published" d={pubPath} />
            <path className="line rebuilt" data-layer={layer} d={rebuiltPath} />
            <g transform={`translate(${plotRight + 12},0)`}>
              <text className="end-label published" y={pubY - 3}>
                <tspan className="axis-label" x={0} dy={0}>
                  Published
                </tspan>
                <tspan x={0} dy={15}>
                  {fmtLevel(pubEnd)}
                </tspan>
              </text>
              <text className="end-label rebuilt" data-layer={layer} y={rebY - 3}>
                <tspan className="axis-label" x={0} dy={0}>
                  Rebuilt
                </tspan>
                <tspan x={0} dy={15}>
                  {fmtLevel(rebuiltEnd)}
                </tspan>
              </text>
            </g>
            {hover != null && published[hover] != null && (
              <>
                <circle className="hover-dot published" cx={x(times[hover])} cy={y(published[hover] as number)} r={4.5} />
                {rebuilt[hover] != null && (
                  <circle
                    className="hover-dot rebuilt"
                    data-layer={layer}
                    cx={x(times[hover])}
                    cy={y(rebuilt[hover] as number)}
                    r={3.5}
                  />
                )}
              </>
            )}
          </svg>

          <div className="strip-caption">
            <span className="micro">Level residual · rebuilt against published</span>
          </div>
          <div style={{ position: 'relative' }}>
            <ResidualStrip times={times} values={residual} width={width} height={STRIP_H} left={ML} right={MR} />
          </div>

          <svg width={width} height={LANE_H + AXIS_H} className="lane" style={{ marginTop: 30 }} aria-label="Rebalances and supply events">
            <defs>
              <pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                <line x1="0" y1="0" x2="0" y2="6" stroke="var(--supply)" strokeWidth="1" opacity="0.28" />
              </pattern>
            </defs>
            {!narrow && (
              <text className="lane-title" x={plotRight + 12} y={LANE_TOP_TICKS - 2}>
                Rebalances
              </text>
            )}
            <line className="baseline" x1={ML} x2={plotRight} y1={center} y2={center} />
            <text className="lane-title" x={plotRight + 12} y={laneTop + 3}>
              +{Math.round(maxAbs)} bp
            </text>
            <text className="lane-title" x={plotRight + 12} y={laneBottom + 3}>
              {'−'}{Math.round(maxAbs)} bp
            </text>
            {!narrow && (
              <text className="lane-title" x={plotRight + 12} y={center + 4}>
                Supply events
              </text>
            )}

            {recurring.map((s) => {
              const x1 = x(toTime(s.first))
              const x2 = x(toTime(s.last))
              const sel = selection?.type === 'story' && selection.assetId === s.assetId
              const tipTitle = `${s.symbol} supply flip-flop`
              const tipDetail = `${s.count} events \u00b7 net ${bp(s.netBp, 0)}`
              return (
                <g
                  key={s.assetId}
                  role="button"
                  tabIndex={0}
                  aria-label={`${s.symbol} recurring supply events, ${s.count} events`}
                  onClick={() => activate({ type: 'story', assetId: s.assetId })}
                  onKeyDown={keyHandler({ type: 'story', assetId: s.assetId })}
                  onPointerEnter={() => showTip((x1 + x2) / 2, laneTop - 4, tipTitle, tipDetail)}
                  onPointerLeave={hideTip}
                  style={{ cursor: 'pointer' }}
                >
                  <rect className={`band${sel ? ' selected' : ''}`} x={x1} y={laneTop - 2} width={Math.max(2, x2 - x1)} height={laneBottom - laneTop + 6} />
                  <line className="band-edge" x1={x1} x2={x1} y1={laneTop - 2} y2={laneBottom + 4} />
                  <line className="band-edge" x1={x2} x2={x2} y1={laneTop - 2} y2={laneBottom + 4} />
                  <text className="band-label" x={x1 + 6} y={laneBottom - 2}>
                    {s.symbol} · {s.count}
                  </text>
                </g>
              )
            })}

            {rebalances.map((r) => {
              const rx = x(toTime(r.effective_date))
              const k = rebalanceKey(r)
              const sel = selKey === k
              const intra = r.kind !== 'monthly'
              const tipTitle = `${intra ? 'Membership change' : 'Rebalance'} \u00b7 ${dateShort(r.effective_date)}`
              const tipDetail = `${r.entries.length} in \u00b7 ${r.exits.length} out`
              return (
                <g
                  key={k}
                  role="button"
                  tabIndex={0}
                  aria-label={`${intra ? 'Membership change' : 'Rebalance'} on ${r.effective_date}`}
                  onClick={() => activate({ type: 'rebalance', key: k })}
                  onKeyDown={keyHandler({ type: 'rebalance', key: k })}
                  onPointerEnter={() => showTip(rx, 4, tipTitle, tipDetail)}
                  onPointerLeave={hideTip}
                >
                  <line className={`rebal${intra ? ' intra' : ''}${sel ? ' selected' : ''}`} x1={rx} x2={rx} y1={2} y2={LANE_TOP_TICKS} />
                  <rect className="hit" x={rx - 4} y={0} width={8} height={LANE_TOP_TICKS + 4} />
                </g>
              )
            })}

            {notable.map((e) => {
              const ex = x(toTime(e.as_of_date))
              const ey = impactY(e.modelled_bp)
              const r = 2.6 + 3.6 * Math.sqrt(Math.abs(e.modelled_bp) / maxAbs)
              const k = eventKey(e)
              const sel = selKey === k
              return (
                <g
                  key={k}
                  role="button"
                  tabIndex={0}
                  aria-label={`${e.symbol} supply event on ${e.as_of_date}, ${e.modelled_bp.toFixed(1)} basis points`}
                  onClick={() => activate({ type: 'event', key: k })}
                  onKeyDown={keyHandler({ type: 'event', key: k })}
                  onPointerEnter={() => {
                    const [t, d] = eventTip(e)
                    showTip(ex, ey - r - 6, t, d)
                  }}
                  onPointerLeave={hideTip}
                  style={{ cursor: 'pointer' }}
                >
                  <line className="stem" x1={ex} x2={ex} y1={center} y2={ey} />
                  <circle className="impact" cx={ex} cy={ey} r={r} />
                  {sel && <circle className="impact-ring" cx={ex} cy={ey} r={r + 4} />}
                  <circle className="hit" cx={ex} cy={ey} r={Math.max(r + 5, 10)} />
                </g>
              )
            })}

            <g transform={`translate(0,${LANE_H})`}>
              <line className="baseline" x1={ML} x2={plotRight} y1={0} y2={0} />
              {xTicks.map((t) => {
                const jan = t.getUTCMonth() === 0
                return (
                  <g key={t.getTime()} transform={`translate(${x(t)},0)`}>
                    <line className="baseline" y1={0} y2={5} />
                    <text className={`axis-label${jan ? ' year' : ''}`} y={19} textAnchor="middle">
                      {jan ? t.getUTCFullYear() : MONTHS[t.getUTCMonth()]}
                    </text>
                  </g>
                )
              })}
            </g>
          </svg>

          {hx != null && (
            <div
              className="crosshair"
              style={{ left: hx, height: mainH + STRIP_H + 34 }}
              aria-hidden="true"
            />
          )}
          {tip && (
            <div className="tip" style={{ left: tip.x, top: mainH + STRIP_H + 34 + 30 + tip.y }}>
              <b>{tip.title}</b>
              <br />
              {tip.detail}
            </div>
          )}
        </>
      )}
    </div>
  )
}
