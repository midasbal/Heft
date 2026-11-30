import { useMemo, useState } from 'react'
import type { IndexAttribution, IndexSeries } from '../generated/heft-export'
import { DayChart } from './DayChart'
import { movers } from '../lib/day'
import { dateLong, dateShort, pct, plain, points } from '../lib/format'
import { useElementWidth } from '../lib/hooks'
import { counterfactual, periodModel, trail } from '../lib/period'

const pts = (v: number, d = 2): string => `${points(100 * v, d)} pts`

interface Props {
  attr: IndexAttribution
  series: IndexSeries
  label: string
  dates: string[] // the days in the period, in order
  recurring: Set<number>
  asset: number | null
  onAsset: (assetId: number | null) => void
  /** open one day in the single-day read, optionally with a name's work shown */
  onOpenDay: (date: string, assetId: number | null) => void
}

/** The day view over a range: the same read, with each day's contributions linked into one period. */
export function PeriodRead({ attr, series, label, dates, recurring, asset, onAsset, onOpenDay }: Props) {
  const model = useMemo(() => periodModel(attr, dates), [attr, dates])
  const other = useMemo(() => counterfactual(series, dates[0], dates[dates.length - 1]), [series, dates])
  const mv = useMemo(() => (model ? movers(model.rows, 9) : null), [model])
  const [chartEl, setChartEl] = useState<HTMLDivElement | null>(null)
  const chartWidth = useElementWidth(chartEl)
  const [all, setAll] = useState(false)
  if (!model || !mv) return <p className="small">Some days in this range have no published return, so it cannot be linked.</p>

  const n = dates.length
  const rows = [...model.rows].sort((a, b) => Math.abs(b.relative) - Math.abs(a.relative))
  const shown = all ? rows : rows.slice(0, 14)
  const traced = asset != null ? (model.rows.find((r) => r.assetId === asset) ?? null) : null
  const steps = traced ? trail(attr, dates, traced.assetId) : []
  const topDays = [...steps].sort((a, b) => Math.abs(b.linked) - Math.abs(a.linked)).slice(0, 8)
  const span = n === 1 ? dateLong(model.from) : `${dateLong(model.from)} to ${dateLong(model.to)}`
  const up = mv.up[0]
  const down = mv.down[mv.down.length - 1]

  return (
    <>
      <div className="statement day-statement">
        <h2 className="display sm">
          {n === 1 ? 'On' : 'From'} {span}
          {n > 1 && <span className="period-days"> ({n} days)</span>}, {label} moved{' '}
          <span className="figure-large">{pct(model.periodReturn * 100)}</span>.
        </h2>
        <p className="lead">
          Linking each day&rsquo;s contributions, price explains <strong className="c-price">{pts(model.priceTotal)}</strong>{' '}
          of that and circulating supply <strong className="c-supply">{pts(model.supplyTotal)}</strong>; the rebuild
          leaves <strong className="c-residual">{pts(model.residual)}</strong> unexplained.
          {up && down && (
            <>
              {' '}
              Against the index itself, {up.symbol} pushed hardest ({pts(up.relative)}) and {down.symbol} dragged hardest (
              {pts(down.relative)}).
            </>
          )}
        </p>
      </div>

      <table className="figures period-figures" aria-label="The period's split, by two definitions">
        <thead>
          <tr className="micro">
            <th scope="col">Split of the {pct(model.periodReturn * 100)}</th>
            <th scope="col" className="this-view">
              This view
              <span className="sub">linked daily contributions</span>
            </th>
            <th scope="col">
              Section 01
              <span className="sub">held-basket counterfactual</span>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Price</td>
            <td className="c-price this-view">{pts(model.priceTotal)}</td>
            <td className="c-price">{other ? `${points(other.price, 2)} pts` : 'n/a'}</td>
          </tr>
          <tr>
            <td>Circulating supply</td>
            <td className="c-supply this-view">{pts(model.supplyTotal)}</td>
            <td className="c-supply">{other ? `${points(other.supply, 2)} pts` : 'n/a'}</td>
          </tr>
          <tr>
            <td>Open residual</td>
            <td className="c-residual this-view">{pts(model.residual)}</td>
            <td className="c-residual">{other ? `${points(other.residual, 2)} pts` : 'n/a'}</td>
          </tr>
          <tr>
            <td>Published index move</td>
            <td className="total this-view">{pct(model.periodReturn * 100)}</td>
            <td className="total">{other ? pct(other.published) : 'n/a'}</td>
          </tr>
        </tbody>
      </table>
      <p className="small definitions-note">
        <strong>Two definitions, one total.</strong> This view asks what each day&rsquo;s price and supply moves
        contributed, linked across days so the names add up to the period return. Section 01 asks how far above a
        supply-frozen path the index ended, holding the published weights. Price and supply moves compound on each
        other, and the two share that cross-term out differently, so the split differs while the total does not.
        Neither is wrong.
      </p>

      <div className="chart-title">
        <div className="micro">
          Ranked by relative contribution &middot; weight &times; (asset move &minus; index move), linked across{' '}
          {n === 1 ? 'the day' : `${n} days`}
        </div>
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
            onSelect={(a) => onAsset(asset === a ? null : a)}
            unit="pts"
          />
        )}
      </div>

      {traced && (
        <section className="detail trace" aria-live="polite">
          <div className="detail-head">
            <div>
              <div className="micro">Show the work</div>
              <h3>
                {traced.symbol} &middot; {n === 1 ? dateShort(model.from) : `${dateShort(model.from)} to ${dateShort(model.to)}`}
              </h3>
            </div>
            <button className="link-button" onClick={() => onAsset(null)}>
              Close
            </button>
          </div>
          <p className="small">
            Named on {steps.length} of {n} days (above 0.05% weight), average weight {plain(traced.weight, 2)}%. Its linked
            contribution is <strong>{pts(traced.contribution)}</strong>: the sum, over those days, of the day&rsquo;s
            contribution (prior weight &times; the day&rsquo;s market-cap growth) &times; that day&rsquo;s linking factor.
            Of its relative contribution of {pts(traced.relative)}, {pts(traced.supply ?? 0)} is circulating supply.
            The {topDays.length === steps.length ? 'days' : `${topDays.length} largest days`} are below; open one to trace
            its inputs to the archived CoinMarketCap responses.
          </p>
          <div className="day-table-wrap">
            <table className="day-table period-table period-trace">
              <thead>
                <tr className="micro">
                  <th scope="col">Day</th>
                  <th scope="col">Weight</th>
                  <th scope="col">
                    <span className="long">Day contribution</span>
                    <span className="short">Day</span>
                  </th>
                  <th scope="col">Factor</th>
                  <th scope="col">Linked</th>
                  <th scope="col" />
                </tr>
              </thead>
              <tbody>
                {topDays.map((t) => (
                  <tr key={t.date}>
                    <td>{dateShort(t.date)}</td>
                    <td>{plain(t.weight, 2)}%</td>
                    <td>{`${plain(1e4 * t.contribution, 1)} bp`}</td>
                    <td>&times; {plain(t.factor, 4)}</td>
                    <td className="strong">{`${plain(1e4 * t.linked, 1)} bp`}</td>
                    <td>
                      <button className="link-button" onClick={() => onOpenDay(t.date, traced.assetId)}>
                        Open day
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td>All {steps.length} days</td>
                  <td />
                  <td />
                  <td />
                  <td className="strong">{`${plain(1e4 * steps.reduce((s, t) => s + t.linked, 0), 1)} bp`}</td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>
        </section>
      )}

      <div className="day-table-wrap">
        <table className="day-table period-table period-main">
          <thead>
            <tr className="micro">
              <th scope="col">Name</th>
              <th scope="col">Avg weight</th>
              <th scope="col">Days</th>
              <th scope="col">
                <span className="long">Linked contribution</span>
                <span className="short">Linked</span>
              </th>
              <th scope="col">Relative</th>
              <th scope="col">
                <span className="long">of which supply</span>
                <span className="short">Supply</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.assetId} className={asset === r.assetId ? 'selected' : ''}>
                <td>
                  <button className="link-button" onClick={() => onAsset(asset === r.assetId ? null : r.assetId)} title="Show the work">
                    {r.symbol}
                  </button>
                  {recurring.has(r.assetId) && <span className="tag">recurring story</span>}
                </td>
                <td>{plain(r.weight, 2)}%</td>
                <td>{model.daysNamed.get(r.assetId)}</td>
                <td>{pts(r.contribution)}</td>
                <td className="strong">{pts(r.relative)}</td>
                <td className="c-supply">{pts(r.supply ?? 0)}</td>
              </tr>
            ))}
            <tr className="pool">
              <td>
                Names below 0.05% weight<span className="sub-val"> pooled, each day</span>
              </td>
              <td />
              <td />
              <td>{pts(model.tail.contribution)}</td>
              <td>{pts(model.tail.relative)}</td>
              <td className="c-supply">{pts(model.tail.supply)}</td>
            </tr>
            <tr className="pool">
              <td>
                Open residual<span className="sub-val"> published minus rebuilt</span>
              </td>
              <td />
              <td />
              <td>{pts(model.residual)}</td>
              <td />
              <td />
            </tr>
          </tbody>
          <tfoot>
            <tr>
              <td>Published index move</td>
              <td />
              <td />
              <td className="strong">{pts(model.sumContribution + model.residual)}</td>
              <td className="strong">{pts(model.sumRelative)}</td>
              <td className="c-supply">{pts(model.supplyTotal)}</td>
            </tr>
          </tfoot>
        </table>
        <div className="table-foot small">
          {rows.length > 14 && (
            <button className="link-button" onClick={() => setAll(!all)}>
              {all ? 'Show fewer' : `Show all ${rows.length} names`}
            </button>
          )}
          <span>
            Names, the pooled tail and the open residual add up to the published index move of{' '}
            {pct(model.periodReturn * 100, 4)} exactly: the linking is built so they do. Relative contributions net to
            about zero.
          </span>
        </div>
      </div>
    </>
  )
}
