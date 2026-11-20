import { scaleLinear } from 'd3'
import type { DayRow } from '../lib/day'
import { bp, plain, toBpLabel } from '../lib/chartFormat'
import { points } from '../lib/format'

interface Props {
  up: DayRow[]
  down: DayRow[]
  hidden: number
  recurring: Set<number>
  width: number
  selected: number | null
  onSelect: (assetId: number) => void
  /** 'pts' draws percentage points of index return (a period); the default is basis points (a day) */
  unit?: 'bp' | 'pts'
}

const ROW = 30
const LABEL_W = 150
const VALUE_W = 84
const LABEL_W_NARROW = 104
const VALUE_W_NARROW = 66

/**
 * Diverging bars from zero, one row per name, ranked by relative contribution. Each bar is split
 * into the price part (umber) and the circulating-supply part (teal); the ink tick marks the total.
 */
export function DayChart({ up, down, hidden, recurring, width, selected, onSelect, unit = 'bp' }: Props) {
  const rows = [...up, ...down]
  const split = up.length
  const extra = hidden > 0 ? 1 : 0
  const height = (rows.length + extra) * ROW + 52
  const narrow = width < 520
  const labelW = narrow ? LABEL_W_NARROW : LABEL_W
  const valueW = narrow ? VALUE_W_NARROW : VALUE_W
  const plotL = labelW + 8
  const plotR = Math.max(plotL + 40, width - valueW)
  const scale = unit === 'pts' ? 100 : 1 // bp per displayed unit
  const bpv = (v: number) => (v * 1e4) / scale
  const reach = Math.max(
    5 / scale,
    ...rows.flatMap((r) => [Math.abs(bpv(r.relative)), Math.abs(bpv(r.price ?? r.relative)), Math.abs(bpv(r.supply ?? 0))]),
    ...rows.map((r) => {
      const p = bpv(r.price ?? r.relative)
      const s = bpv(r.supply ?? 0)
      return Math.max(Math.abs(Math.max(p, 0) + Math.max(s, 0)), Math.abs(Math.min(p, 0) + Math.min(s, 0)))
    }),
  )
  const x = scaleLinear().domain([-reach, reach]).range([plotL, plotR]).nice()
  const zero = x(0)
  const y0 = 38
  const rowY = (i: number) => y0 + i * ROW + (i >= split && extra ? ROW : 0)

  const seg = (from: number, to: number) => ({ x: x(Math.min(from, to)), w: Math.abs(x(to) - x(from)) })

  return (
    <svg width={width} height={height} role="img" aria-label="Constituents ranked by relative contribution, split into price and supply">
      <defs>
        <pattern id="hatch-story" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="5" height="5" fill="var(--supply)" opacity="0.35" />
          <line x1="0" y1="0" x2="0" y2="5" stroke="var(--paper)" strokeWidth="2" />
        </pattern>
      </defs>
      <g className="legend" transform="translate(0,12)">
        <circle cx={5} cy={0} r={4} fill="var(--price)" />
        <text className="axis-label" x={14} y={4}>{narrow ? 'Price' : 'Price, against the index'}</text>
        <circle cx={narrow ? 70 : 178} cy={0} r={4} fill="var(--supply)" />
        <text className="axis-label" x={narrow ? 79 : 187} y={4}>{narrow ? 'Supply' : 'Circulating supply'}</text>
        <line x1={narrow ? 142 : 318} x2={narrow ? 142 : 318} y1={-6} y2={6} stroke="var(--ink)" strokeWidth={2} />
        <text className="axis-label" x={narrow ? 150 : 326} y={4}>Total</text>
      </g>
      {x.ticks(narrow ? 4 : 6).map((t) => (
        <g key={t}>
          <line className="grid" x1={x(t)} x2={x(t)} y1={y0 - 8} y2={height - 14} />
          <text className="axis-label" x={x(t)} y={height - 2} textAnchor="middle">
            {t === 0 ? '0' : unit === 'pts' ? plain(t, Number.isInteger(t) ? 0 : 1) : bp(t, 0).replace(' bp', '')}
          </text>
        </g>
      ))}
      <line className="baseline" x1={zero} x2={zero} y1={y0 - 8} y2={height - 14} style={{ stroke: 'var(--ink-3)' }} />
      {rows.map((r, i) => {
        const yy = rowY(i)
        const p = bpv(r.price ?? r.relative)
        const s = bpv(r.supply ?? 0)
        let pos = 0
        let neg = 0
        const parts: { kind: string; a: number; b: number }[] = []
        for (const [kind, v] of [['price', p], ['supply', s]] as const) {
          if (v === 0) continue
          if (v > 0) {
            parts.push({ kind, a: pos, b: pos + v })
            pos += v
          } else {
            parts.push({ kind, a: neg + v, b: neg })
            neg += v
          }
        }
        const story = recurring.has(r.assetId)
        const tot = bpv(r.relative)
        return (
          <g
            key={r.assetId}
            role="button"
            tabIndex={0}
            aria-label={`${r.symbol}: relative contribution ${plain(tot, unit === 'pts' ? 2 : 1)} ${unit === 'pts' ? 'points' : 'basis points'}`}
            onClick={() => onSelect(r.assetId)}
            onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onSelect(r.assetId))}
            className={`dc-row${selected === r.assetId ? ' selected' : ''}`}
          >
            <rect className="dc-hit" x={0} y={yy - ROW / 2 + 3} width={width} height={ROW - 4} />
            <text className="dc-name" x={0} y={yy + 4}>{r.symbol}</text>
            <text className="dc-weight" x={LABEL_W - 4} y={yy + 4} textAnchor="end">
              {plain(r.weight, 2)}%{story ? ' · story' : ''}
            </text>
            {parts.map((pt) => {
              const g = seg(pt.a, pt.b)
              return (
                <rect
                  key={pt.kind}
                  x={g.x}
                  y={yy - 7}
                  width={Math.max(0.8, g.w)}
                  height={14}
                  fill={pt.kind === 'price' ? 'var(--price)' : story ? 'url(#hatch-story)' : 'var(--supply)'}
                  stroke={pt.kind === 'supply' && story ? 'var(--supply)' : 'none'}
                />
              )
            })}
            <line x1={x(tot)} x2={x(tot)} y1={yy - 10} y2={yy + 10} stroke="var(--ink)" strokeWidth={2} />
            <text className="dc-value" x={width} y={yy + 4} textAnchor="end">{unit === 'pts' ? `${points(tot, 2)} pts` : toBpLabel(tot)}</text>
          </g>
        )
      })}
      {extra === 1 && (
        <g>
          <line className="baseline" x1={plotL} x2={plotR} y1={rowY(split - 1) + ROW} y2={rowY(split - 1) + ROW} style={{ strokeDasharray: '2 4' }} />
          <text className="axis-label" x={zero} y={rowY(split - 1) + ROW + 4} textAnchor="middle">
            {hidden} more names between
          </text>
        </g>
      )}
    </svg>
  )
}
