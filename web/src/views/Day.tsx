import { useEffect, useMemo, useRef, useState } from 'react'
import type { IndexAttribution, IndexSeries, Provenance, Rounding } from '../generated/heft-export'
import { DayChart } from '../components/DayChart'
import { DayPicker } from '../components/DayPicker'
import { DayTable } from '../components/DayTable'
import { PeriodRead } from '../components/PeriodRead'
import { DaySourcesPanel, TracePanel } from '../components/Provenance'
import { type Core, type IndexCode, loadAttribution, loadProvenance, loadRounding, loadSeries } from '../data'
import { dayModel, dispersion, movers, toBp, topDays } from '../lib/day'
import { splitEvents } from '../lib/events'
import { bp, dateLong, pct, plain } from '../lib/format'
import { useElementWidth } from '../lib/hooks'
import { datesBetween } from '../lib/period'
import { INDEX_LABEL } from '../lib/headline'
import { dayBound, dayRoundingText } from '../lib/rounding'

const INDEXES: IndexCode[] = ['cmc100', 'cmc20']

interface Props {
  core: Core
  code: IndexCode
  onCode: (c: IndexCode) => void
  /** a day requested from elsewhere on the page (e.g. an event in the hero) */
  request: { code: IndexCode; date: string; nonce: number } | null
}

export function Day({ core, code, onCode, request }: Props) {
  const [attr, setAttr] = useState<IndexAttribution | null>(null)
  const [prov, setProv] = useState<Provenance | null>(null)
  const [rounding, setRounding] = useState<Rounding | null>(null)
  const [dates, setDates] = useState<string[]>([])
  const [series, setSeries] = useState<IndexSeries | null>(null)
  // a brushed period (inclusive); null is the single-day read
  const [span, setSpan] = useState<[string, string] | null>(null)
  const pendingAsset = useRef<number | null>(null)
  const [date, setDate] = useState<string | null>(null)
  const [asset, setAsset] = useState<number | null>(null)
  const [showSources, setShowSources] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [wanted, setWanted] = useState(false)
  const root = useRef<HTMLElement | null>(null)
  const [chartEl, setChartEl] = useState<HTMLDivElement | null>(null)
  const chartWidth = useElementWidth(chartEl)

  // load the big files only when the section is near the viewport or a day is requested
  useEffect(() => {
    const el = root.current
    if (!el || wanted) return
    const io = new IntersectionObserver(
      (entries) => entries.some((e) => e.isIntersecting) && setWanted(true),
      { rootMargin: '900px 0px' },
    )
    io.observe(el)
    return () => io.disconnect()
  }, [wanted])
  useEffect(() => {
    if (request) setWanted(true)
  }, [request])

  useEffect(() => {
    if (!wanted) return
    let live = true
    setAttr(null)
    Promise.all([loadAttribution(code), loadProvenance(), loadSeries(code)])
      .then(([a, p, s]) => {
        if (!live) return
        setAttr(a)
        setProv(p)
        setSeries(s)
        setDates(s.dates.filter((d) => a.days[d]))
      })
      .catch((e: Error) => live && setError(e.message))
    return () => {
      live = false
    }
  }, [code, wanted])

  useEffect(() => {
    if (wanted) loadRounding().then(setRounding).catch((e: Error) => setError(e.message))
  }, [wanted])

  const disp = useMemo(() => (attr ? dispersion(attr) : []), [attr])
  const top = useMemo(() => topDays(disp, 8), [disp])
  const split = useMemo(() => splitEvents(core.events.events, code), [core.events, code])
  const recurring = useMemo(() => new Set(split.recurring.map((s) => s.assetId)), [split])

  // default to the strongest relative-move day once data arrives
  useEffect(() => {
    if (attr && dates.length && (date == null || !attr.days[date])) setDate(top[0]?.date ?? dates[dates.length - 1])
  }, [attr, dates, top, date])
  useEffect(() => {
    if (request && request.code === code && attr?.days[request.date]) {
      setSpan(null)
      setDate(request.date)
      setAsset(null)
    }
  }, [request, code, attr])
  useEffect(() => {
    setAsset(pendingAsset.current)
    pendingAsset.current = null
    setShowSources(false)
  }, [date, code])
  useEffect(() => setSpan(null), [code])
  const spanDates = useMemo(() => (span ? datesBetween(dates, span[0], span[1]) : []), [dates, span])
  // the headline windows, as ready-made periods: the first day after a window's start to its end
  const presets = useMemo(() => {
    const names: Record<string, string> = {
      full: 'Full history',
      last_12m: 'Last 12 months',
      '2024': '2024',
      '2025': '2025',
      ytd_2026: '2026 so far',
    }
    return core.headlines.decompositions
      .filter((d) => d.index_code === code && names[d.window])
      .map((d) => ({ label: names[d.window], from: dates.find((x) => x > d.start_date) ?? '', to: d.end_date }))
      .filter((p) => p.from && dates.includes(p.to))
  }, [core.headlines, code, dates])
  const pickDay = (d: string) => {
    setSpan(null)
    setDate(d)
  }
  const pickRange = (from: string, to: string) => {
    const [lo, hi] = from <= to ? [from, to] : [to, from]
    setSpan(lo === hi ? null : [lo, hi])
    setDate(lo)
    setAsset(null)
  }
  const openDay = (d: string, assetId: number | null) => {
    pendingAsset.current = assetId
    setSpan(null)
    if (d === date) {
      setAsset(assetId)
      pendingAsset.current = null
    }
    setDate(d)
  }

  const model = useMemo(() => (attr && date ? dayModel(attr, date) : null), [attr, date])
  const mv = useMemo(() => (model ? movers(model.rows, 9) : null), [model])
  const dayEvents = useMemo(
    () => core.events.events.filter((e) => e.index_code === code && e.as_of_date === date),
    [core.events, code, date],
  )
  const label = INDEX_LABEL[code]
  const tracedRow = model && asset != null ? (model.rows.find((r) => r.assetId === asset) ?? null) : null

  if (error) {
    return (
      <section className="hero day" id="day" ref={root}>
        <p className="lead">This view could not load its data.</p>
        <p className="small">{error}</p>
      </section>
    )
  }

  return (
    <section className="hero day" id="day" aria-labelledby="day-title" ref={root}>
      <div className="kicker micro">
        <span>02</span>
        <span id="day-title">What moved it, on a day or over a period</span>
      </div>

      <div className="index-switch" role="group" aria-label="Index">
        {INDEXES.map((c) => (
          <button key={c} aria-pressed={c === code} onClick={() => onCode(c)}>
            {INDEX_LABEL[c]}
          </button>
        ))}
      </div>

      {!attr || !model || !date || !mv ? (
        <div className="small" style={{ minHeight: 480 }}>
          {wanted ? `Loading ${label}…` : ' '}
        </div>
      ) : (
        <>
          <DayPicker
            dates={dates}
            selected={date}
            onSelect={pickDay}
            range={span}
            onRange={pickRange}
            presets={presets}
            dispersion={disp}
            topRelative={top}
            supplyEvents={split.notable}
            stories={split.recurring}
          />

          {span && series ? (
            <PeriodRead
              attr={attr}
              series={series}
              label={label}
              dates={spanDates}
              recurring={recurring}
              asset={asset}
              onAsset={setAsset}
              onOpenDay={openDay}
            />
          ) : (
            <>
          <div className="statement day-statement">
            <h2 className="display sm">
              On {dateLong(date)}, {label} moved{' '}
              <span className="figure-large">{model.publishedReturn == null ? 'n/a' : pct(model.publishedReturn * 100)}</span>.
            </h2>
            <p className="lead">
              Price explains <strong className="c-price">{bp(toBp(model.priceTotal), 1)}</strong> of that and circulating
              supply <strong className="c-supply">{bp(toBp(model.supplyTotal), 1)}</strong>; the rebuild leaves an open
              residual of{' '}
              <strong className="c-residual">{model.residual == null ? 'n/a' : bp(toBp(model.residual), 1)}</strong>.
              {(() => {
                const limit = rounding && date && model.residual != null ? dayBound(rounding, code, date) : null
                return limit == null ? null : <> {dayRoundingText(toBp(model.residual!), limit)}</>
              })()}
              {mv.up[0] && mv.down.length > 0 && (
                <>
                  {' '}
                  Against the index itself, {mv.up[0].symbol} pushed hardest ({bp(toBp(mv.up[0].relative), 1)}) and{' '}
                  {mv.down[mv.down.length - 1].symbol} dragged hardest ({bp(toBp(mv.down[mv.down.length - 1].relative), 1)}).
                </>
              )}
            </p>
            {dayEvents.length > 0 && (
              <p className="small events-line">
                Supply events today:{' '}
                {dayEvents.map((e, i) => (
                  <span key={e.asset_id}>
                    {i > 0 && ' · '}
                    <strong className="c-supply">{e.symbol}</strong>{' '}
                    {recurring.has(e.asset_id)
                      ? `(recurring flip-flop) ${bp(e.modelled_bp, 1)}`
                      : `supply ${pct(e.supply_change_pct, 1)}, ${bp(e.modelled_bp, 1)}`}
                  </span>
                ))}
              </p>
            )}
          </div>

          <div className="accuracy day-figures">
            <div>
              <div className="micro">Index move</div>
              <div className="value">{model.publishedReturn == null ? 'n/a' : pct(model.publishedReturn * 100)}</div>
              <div className="small">published</div>
            </div>
            <div>
              <div className="micro c-price">Price</div>
              <div className="value c-price">{bp(toBp(model.priceTotal), 1)}</div>
              <div className="small">all constituents</div>
            </div>
            <div>
              <div className="micro c-supply">Supply</div>
              <div className="value c-supply">{bp(toBp(model.supplyTotal), 1)}</div>
              <div className="small">circulating-supply changes</div>
            </div>
            <div>
              <div className="micro c-residual">Open residual</div>
              <div className="value c-residual">{model.residual == null ? 'n/a' : bp(toBp(model.residual), 1)}</div>
              <div className="small">published minus rebuilt</div>
            </div>
          </div>

          <div className="chart-title">
            <div className="micro">Ranked by relative contribution &middot; weight &times; (asset move &minus; index move)</div>
          </div>
          <div ref={setChartEl} className="day-chart">
            {chartWidth > 0 && (
              <DayChart
                up={mv.up}
                down={mv.down}
                hidden={mv.hidden}
                recurring={recurring}
                width={chartWidth}
                selected={asset}
                onSelect={(a) => setAsset(asset === a ? null : a)}
              />
            )}
          </div>

          {model.unpriced.length > 0 && (
            <p className="small unpriced-note">
              Excluded, unpriced: {model.unpriced.map((u) => u.symbol ?? `asset ${u.asset_id}`).join(', ')} (
              {plain(
                model.unpriced.reduce((s, u) => s + u.weight_pct, 0),
                2,
              )}
              % of the index&rsquo;s weight). It has no price or market cap for this day, so it is left out of every figure
              and never given a number.
            </p>
          )}

          {tracedRow && prov && (
            <TracePanel
              prov={prov}
              code={code}
              model={model}
              dates={dates}
              row={tracedRow}
              label={label}
              onClose={() => setAsset(null)}
            />
          )}

          <DayTable model={model} recurring={recurring} selected={asset} onSelect={(a) => setAsset(asset === a ? null : a)} />

          <div className="sources-toggle">
            <button className="link-button strong" aria-expanded={showSources} onClick={() => setShowSources(!showSources)}>
              {showSources ? 'Hide' : 'Show'} the sources for this day
            </button>
            <span className="small"> Select a name above to trace its inputs back to the archived responses.</span>
          </div>
          {showSources && prov && <DaySourcesPanel prov={prov} code={code} date={date} />}
            </>
          )}
        </>
      )}
    </section>
  )
}
