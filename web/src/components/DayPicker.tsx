import { scaleSqrt, scaleUtc, utcMonth } from 'd3'
import { useMemo, useRef, useState } from 'react'
import type { SupplyEventRow } from '../generated/heft-export'
import { type RecurringStory, eventKey } from '../lib/events'
import { bp, dateShort, plain } from '../lib/format'
import { useWidth } from '../lib/hooks'
import { nearestIndex, toTime } from '../lib/series'

interface Props {
  dates: string[]
  selected: string
  onSelect: (date: string) => void
  /** relative-contribution dispersion per day, in bp */
  dispersion: { date: string; bp: number; lead: string }[]
  topRelative: { date: string; bp: number; lead: string }[]
  supplyEvents: SupplyEventRow[]
  stories: RecurringStory[]
}

const H = 64
const ML = 2
const MR = 2

/** A way to reach the few days worth opening: a heartbeat of every day, plus two short lists. */
export function DayPicker({ dates, selected, onSelect, dispersion, topRelative, supplyEvents, stories }: Props) {
  const ref = useRef<HTMLDivElement | null>(null)
  const width = useWidth(ref)
  const [hover, setHover] = useState<number | null>(null)
  const idx = dates.indexOf(selected)
  const times = useMemo(() => dates.map(toTime), [dates])
  const x = useMemo(
    () => scaleUtc().domain([times[0], times[times.length - 1]]).range([ML, Math.max(ML + 10, width - MR)]),
    [times, width],
  )
  const max = Math.max(...dispersion.map((d) => d.bp))
  const y = scaleSqrt().domain([0, max]).range([0, H - 8])
  const topSet = useMemo(() => new Set(topRelative.map((d) => d.date)), [topRelative])
  const eventDays = useMemo(() => new Set(supplyEvents.map((e) => e.as_of_date)), [supplyEvents])
  const yearTicks = useMemo(() => x.ticks(utcMonth.every(width < 520 ? 12 : 6)!), [x, width])
  const sortedEvents = useMemo(
    () => [...supplyEvents].sort((a, b) => Math.abs(b.modelled_bp) - Math.abs(a.modelled_bp)),
    [supplyEvents],
  )

  const step = (n: number) => {
    const j = Math.min(dates.length - 1, Math.max(0, idx + n))
    onSelect(dates[j])
  }
  const bar = Math.max(0.6, (width - ML - MR) / dates.length - 0.3)

  return (
    <div className="picker">
      <div className="picker-nav">
        <label className="micro" htmlFor="day-input">
          Pick a day
        </label>
        <div className="nav-controls">
          <button className="link-button" onClick={() => step(-1)} aria-label="Previous day" disabled={idx <= 0}>
            &larr;
          </button>
          <input
            id="day-input"
            type="date"
            value={selected}
            min={dates[0]}
            max={dates[dates.length - 1]}
            onChange={(e) => dates.includes(e.target.value) && onSelect(e.target.value)}
          />
          <button className="link-button" onClick={() => step(1)} aria-label="Next day" disabled={idx >= dates.length - 1}>
            &rarr;
          </button>
          <button className="link-button" onClick={() => onSelect(dates[dates.length - 1])}>
            Latest
          </button>
        </div>
      </div>

      <div className="heartbeat">
        <div ref={ref} style={{ height: H + 34 }}>
        {width > 0 && (
          <svg
            width={width}
            height={H + 34}
            role="img"
            aria-label="Relative-contribution activity for every day; click a day to open it"
            onPointerMove={(e) => {
              const rect = e.currentTarget.getBoundingClientRect()
              setHover(nearestIndex(times, x.invert(e.clientX - rect.left).getTime()))
            }}
            onPointerLeave={() => setHover(null)}
            onClick={() => hover != null && onSelect(dates[hover])}
            style={{ cursor: 'pointer' }}
          >
            <line className="baseline" x1={ML} x2={width - MR} y1={H} y2={H} />
            {dispersion.map((d, i) => (
              <line
                key={d.date}
                className={`hb-bar${topSet.has(d.date) ? ' top' : ''}`}
                x1={x(times[i])}
                x2={x(times[i])}
                y1={H}
                y2={H - y(d.bp)}
                strokeWidth={bar}
              />
            ))}
            {dates.map((d, i) =>
              eventDays.has(d) ? <circle key={d} className="hb-event" cx={x(times[i])} cy={H + 8} r={2.4} /> : null,
            )}
            {yearTicks.map((t) => (
              <text
                key={t.getTime()}
                className={`axis-label${t.getUTCMonth() === 0 ? ' year' : ''}`}
                x={x(t)}
                y={H + 28}
                textAnchor={x(t) < 24 ? 'start' : 'middle'}
              >
                {t.getUTCMonth() === 0 ? t.getUTCFullYear() : 'Jul'}
              </text>
            ))}
            {idx >= 0 && (
              <>
                <line className="hb-selected" x1={x(times[idx])} x2={x(times[idx])} y1={0} y2={H + 14} />
                <circle className="hb-selected-dot" cx={x(times[idx])} cy={H + 8} r={4} />
              </>
            )}
            {hover != null && (
              <text className="hb-tip" x={Math.min(Math.max(x(times[hover]), 70), width - 70)} y={10} textAnchor="middle">
                {dateShort(dates[hover])} &middot; {plain(dispersion[hover].bp, 0)} bp
              </text>
            )}
          </svg>
        )}
        </div>
        <div className="micro hb-caption">Bars: how far names moved from the index, each day (bp, square-root scale). Dots: supply events.</div>
      </div>

      <div className="lists">
        <div>
          <div className="micro">Largest relative moves</div>
          <ol className="day-list">
            {topRelative.map((d) => (
              <li key={d.date}>
                <button className={d.date === selected ? 'on' : ''} onClick={() => onSelect(d.date)}>
                  <span>{dateShort(d.date)}</span>
                  <span className="small">{d.lead} led &middot; {plain(d.bp, 0)} bp</span>
                </button>
              </li>
            ))}
          </ol>
        </div>
        <div>
          <div className="micro">Supply-event days</div>
          <ol className="day-list">
            {sortedEvents.slice(0, 8).map((e) => (
              <li key={eventKey(e)}>
                <button className={e.as_of_date === selected ? 'on' : ''} onClick={() => onSelect(e.as_of_date)}>
                  <span>{dateShort(e.as_of_date)}</span>
                  <span className="small c-supply">{e.symbol} {bp(e.modelled_bp)}</span>
                </button>
              </li>
            ))}
          </ol>
          {stories.map((s) => (
            <StoryJump key={s.assetId} story={s} selected={selected} onSelect={onSelect} />
          ))}
        </div>
      </div>
    </div>
  )
}

function StoryJump({ story, selected, onSelect }: { story: RecurringStory; selected: string; onSelect: (d: string) => void }) {
  const days = story.events.map((e) => e.as_of_date)
  const next = () => {
    const after = days.find((d) => d > selected)
    onSelect(after ?? days[0])
  }
  return (
    <p className="small story-jump">
      <strong>{story.symbol}</strong> is one recurring story ({story.count} flip-flop days since{' '}
      {dateShort(story.first)}), so its days are not listed one by one.{' '}
      <button className="link-button" onClick={next}>
        Jump to the next {story.symbol} day
      </button>
    </p>
  )
}
