import { useEffect, useMemo, useRef, useState } from 'react'
import type { IndexSeries } from '../generated/heft-export'
import { ChartStack } from '../charts/ChartStack'
import { DecompositionBars } from '../charts/DecompositionBars'
import { EventDetail } from '../components/EventDetail'
import { type Core, type IndexCode, loadSeries } from '../data'
import { type Selection, splitEvents } from '../lib/events'
import { dateLong, dateShort, integer, level, plain, pct, points } from '../lib/format'
import { headlineFor, INDEX_LABEL } from '../lib/headline'
import { useWidth } from '../lib/hooks'
import { LAYERS, type Layer, layerInfo, methodOf } from '../lib/series'

const INDEXES: IndexCode[] = ['cmc100', 'cmc20']

function Dot({ tone }: { tone: string }) {
  return <span className={`dot ${tone}`} />
}

export function Hero({
  core,
  code,
  onCode,
  onOpenDay,
}: {
  core: Core
  code: IndexCode
  onCode: (c: IndexCode) => void
  onOpenDay: (code: IndexCode, date: string) => void
}) {
  const [layer, setLayer] = useState<Layer>('supply')
  const [series, setSeries] = useState<IndexSeries | null>(null)
  const [selection, setSelection] = useState<Selection | null>(null)
  const [hover, setHover] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const barsRef = useRef<HTMLDivElement | null>(null)
  const barsWidth = useWidth(barsRef)

  useEffect(() => {
    let live = true
    setSeries(null)
    setSelection(null)
    setHover(null)
    loadSeries(code)
      .then((s) => live && setSeries(s))
      .catch((e: Error) => live && setError(e.message))
    return () => {
      live = false
    }
  }, [code])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setSelection(null)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const h = useMemo(() => headlineFor(core.headlines, code), [core.headlines, code])
  const split = useMemo(() => splitEvents(core.events.events, code), [core.events, code])
  const rebalances = useMemo(
    () => core.rebalances.events.filter((r) => r.index_code === code),
    [core.rebalances, code],
  )

  if (error) {
    return (
      <div className="state">
        <p className="lead">The data did not load.</p>
        <p className="small">{error}</p>
      </div>
    )
  }

  const label = INDEX_LABEL[code]
  const { full, last12, rec, tailwind } = h
  const i = series ? (hover ?? series.dates.length - 1) : 0
  const exactFinal = series
    ? (methodOf(series, 'exact').cumulative_level_residual.at(-1) ?? 0) * 100
    : 0

  const cur = series ? methodOf(series, layer) : null
  const pub = series?.published_value[i] ?? null
  const reb = cur?.level[i] ?? null
  const res = cur?.cumulative_level_residual[i] ?? null

  return (
    <section className="hero" id="rebuild" aria-labelledby="hero-title">
      <div className="kicker micro">
        <span>01</span>
        <span id="hero-title">Rebuild the index</span>
      </div>

      <div className="index-switch" role="group" aria-label="Index">
        {INDEXES.map((c) => (
          <button key={c} aria-pressed={c === code} onClick={() => onCode(c)}>
            {INDEX_LABEL[c]}
          </button>
        ))}
      </div>

      <div className="statement">
        <h1 className="display">
          {label} is <span className="figure-large">{pct(full.published_return_pct)}</span> since{' '}
          {dateLong(full.start_date)}.
        </h1>
        <p className="lead">
          Price alone accounts for <strong className="c-price">{pct(full.price_only_return_pct)}</strong>. The other{' '}
          <strong className="c-supply">{points(full.supply_points)} points</strong> are circulating supply flowing through
          the index, day by day. Rebuilt from CoinMarketCap&rsquo;s own market caps and prices, the open residual is{' '}
          <strong className="c-residual">{points(full.residual_points)} points</strong>.
        </p>

        <div>
          <table className="figures">
            <thead>
              <tr className="micro">
                <th scope="col">Window</th>
                <th scope="col">Published</th>
                <th scope="col">
                  <Dot tone="c-price" />
                  Price
                </th>
                <th scope="col">
                  <Dot tone="c-supply" />
                  Supply
                </th>
                <th scope="col">
                  <Dot tone="c-residual" />
                  Open residual
                </th>
              </tr>
            </thead>
            <tbody>
              {[
                { name: `Since ${dateShort(full.start_date)}`, d: full },
                { name: 'Last 12 months', d: last12 },
              ].map(({ name, d }) => (
                <tr key={name}>
                  <td>
                    {name}
                    <span className="sub">
                      {dateShort(d.start_date)} to {dateShort(d.end_date)}
                    </span>
                  </td>
                  <td className="total">{pct(d.published_return_pct)}</td>
                  <td className="c-price">{pct(d.price_only_return_pct)}</td>
                  <td className="c-supply">{points(d.supply_points)} pts</td>
                  <td className="c-residual">{points(d.residual_points)} pts</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div ref={barsRef} style={{ marginTop: 14 }}>
            <DecompositionBars
              width={barsWidth}
              rows={[
                { label: `Since ${dateShort(full.start_date)}`, d: full },
                { label: 'Last 12 months', d: last12 },
              ]}
            />
          </div>
        </div>
      </div>

      <div className="controls">
        <span className="micro" id="layer-label">
          Rebuild with
        </span>
        <div className="layer-group" role="group" aria-labelledby="layer-label">
          {LAYERS.map((l) => (
            <button
              key={l.id}
              className="layer-btn"
              data-layer={l.id}
              aria-pressed={layer === l.id}
              onClick={() => setLayer(l.id)}
            >
              {l.label}
            </button>
          ))}
        </div>
        <p className="small layer-blurb">{layerInfo(layer).blurb}</p>
      </div>

      <div className="chart-block">
      <div className="readout" aria-live="off">
        <div className="date">
          <div className="micro">{hover == null ? 'Latest' : 'On'}</div>
          {series ? dateLong(series.dates[i]) : ' '}
        </div>
        <div className="cell">
          <span className="micro">Published</span>
          <b>{pub == null ? '—' : level(pub)}</b>
        </div>
        <div className="cell">
          <span className="micro c-rebuilt" style={{ color: layer === 'price' ? 'var(--price)' : 'var(--rebuilt)' }}>
            Rebuilt
          </span>
          <b>{reb == null ? '—' : level(reb)}</b>
        </div>
        <div className="cell">
          <span className="micro c-residual" style={{ color: 'var(--residual)' }}>
            Residual
          </span>
          <b>{res == null ? '—' : pct(res * 100)}</b>
        </div>
      </div>

      {series ? (
        <ChartStack
          series={series}
          layer={layer}
          notable={split.notable}
          recurring={split.recurring}
          rebalances={rebalances}
          selection={selection}
          onSelect={setSelection}
          hover={hover}
          onHover={setHover}
        />
      ) : (
        <div style={{ minHeight: 640 }} className="small">
          Loading {label}&hellip;
        </div>
      )}
      </div>

      {selection && (
        <EventDetail
          selection={selection}
          indexCode={code}
          notable={split.notable}
          recurring={split.recurring}
          rebalances={rebalances}
          headlines={core.headlines}
          reversalDays={core.events.reversal_days}
          onOpenDay={(d) => onOpenDay(code, d)}
          onClose={() => setSelection(null)}
        />
      )}

      <div className="accuracy">
        <div>
          <div className="micro">Level error after {integer(rec.days)} days</div>
          <div className="value">{pct(rec.final_level_error_pct, 2)}</div>
          <div className="small">
            Price only <span className="c-price">{pct(rec.price_only_final_level_error_pct, 2)}</span>
            {series && (
              <>
                {' '}
                &middot; exact weights <span className="c-rebuilt">{pct(exactFinal, 2)}</span>
              </>
            )}
          </div>
        </div>
        <div>
          <div className="micro">Mean daily error</div>
          <div className="value">{plain(rec.mean_abs_daily_error_pp, 3)} pts</div>
          <div className="small">
            median {plain(rec.median_abs_daily_error_pp, 3)} &middot; 95th percentile {plain(rec.p95_abs_daily_error_pp, 3)}
          </div>
        </div>
        <div>
          <div className="micro">Correlation with published</div>
          <div className="value">{plain(rec.correlation, 4)}</div>
          <div className="small">daily returns, {integer(rec.days)} days</div>
        </div>
        <div>
          <div className="micro">Supply tailwind</div>
          <div className="value">{plain(tailwind.mean_daily_bp, 2)} bp/day</div>
          <div className="small">about {plain(tailwind.annualised_pct, 1)}% a year, on top of price</div>
        </div>
      </div>

      <p className="small honesty">
        Our line is rebuilt from CoinMarketCap&rsquo;s own market caps and prices, so agreement shows that the published
        index is internally consistent. It is not independent verification. The residual is what remains unexplained.
        Rounding of the published values accounts for only part of the daily residual; <a href="#budget">section 03
        bounds how much</a>.
      </p>
    </section>
  )
}
