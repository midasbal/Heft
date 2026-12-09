import { useEffect, useRef, useState } from 'react'
import { More } from '../components/More'
import { MonthProfile, RegimeChart, SawtoothChart } from '../charts/BudgetCharts'
import type { Budget as BudgetData, Rounding } from '../generated/heft-export'
import { RoundingLimits } from '../components/RoundingLimits'
import { type Core, loadBudget, loadRounding } from '../data'
import { monthEnd, regimeFor, sharePct, sharesFor } from '../lib/budget'
import { dateShort, integer, pct, plain, signed } from '../lib/format'
import { INDEX_LABEL } from '../lib/headline'
import { useElementWidth } from '../lib/hooks'

const CODES = ['cmc100', 'cmc20'] as const

export function Budget({ core }: { core: Core }) {
  const [b, setB] = useState<BudgetData | null>(null)
  const [rounding, setRounding] = useState<Rounding | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [wanted, setWanted] = useState(false)
  const root = useRef<HTMLElement | null>(null)
  const [wideEl, setWideEl] = useState<HTMLDivElement | null>(null)
  const [narrowEl, setNarrowEl] = useState<HTMLDivElement | null>(null)
  const [regimeEl, setRegimeEl] = useState<HTMLDivElement | null>(null)
  const wide = useElementWidth(wideEl)
  const narrow = useElementWidth(narrowEl)
  const regimeW = useElementWidth(regimeEl)

  useEffect(() => {
    const el = root.current
    if (!el || wanted) return
    const io = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && setWanted(true), {
      rootMargin: '900px 0px',
    })
    io.observe(el)
    return () => io.disconnect()
  }, [wanted])
  useEffect(() => {
    if (wanted) {
      loadBudget().then(setB).catch((e: Error) => setError(e.message))
      loadRounding().then(setRounding).catch((e: Error) => setError(e.message))
    }
  }, [wanted])
  void core

  const first = b ? sharesFor(b, 'cmc100') : null
  const rg100 = b ? regimeFor(b, 'cmc100') : null

  return (
    <section className="hero budget" id="budget" aria-labelledby="budget-title" ref={root}>
      <div className="kicker micro">
        <span>03</span>
        <span id="budget-title">How close, and why</span>
      </div>

      {error && <p className="small">{error}</p>}
      {!b || !first || !rg100 ? (
        <div className="small" style={{ minHeight: 420 }}>
          {wanted ? 'Loading the error budget…' : ' '}
        </div>
      ) : (
        <>
          <div className="statement">
            <h2 className="display sm">
              Supply growth is <span className="figure-large">{sharePct(first.supply_share)}</span> of the drift.
            </h2>
            <p className="lead">
              Rebuild {INDEX_LABEL.cmc100} from price changes alone and it ends{' '}
              <strong className="c-price">{pct(first.baseline_level_error_pct)}</strong> from the published level
              after {integer(first.inputs.rows)} days. Let circulating supply flow through and the gap closes to{' '}
              <strong className="c-rebuilt">{pct(first.level_error_exact_weights_pct, 3)}</strong>. That is how a
              market-cap index behaves, not a CoinMarketCap error: the index is price times circulating supply, so when
              supply changes, the level moves.
            </p>
          </div>

          <table className="figures budget-table">
            <thead>
              <tr className="micro">
                <th scope="col">Share of the price-only drift</th>
                {CODES.map((c) => (
                  <th key={c} scope="col">
                    {INDEX_LABEL[c]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(
                [
                  ['Circulating supply passing through', 'supply_share', 'c-supply'],
                  ['Constituents with no price', 'unpriced_share', ''],
                  ['Published weights swapped for computed ones', 'rounding_share', ''],
                  ['Unexplained remainder', 'unexplained_share', 'c-residual'],
                ] as const
              ).map(([label, key, tone]) => (
                <tr key={key}>
                  <td>{label}</td>
                  {CODES.map((c) => (
                    <td key={c} className={tone}>
                      {sharePct(sharesFor(b, c)[key])}
                    </td>
                  ))}
                </tr>
              ))}
              <tr>
                <td>Level error: price only, then after every step</td>
                {CODES.map((c) => {
                  const s = sharesFor(b, c)
                  return (
                    <td key={c} className="total">
                      {pct(s.baseline_level_error_pct, 2)} <span className="sub">to {pct(s.level_error_exact_weights_pct, 3)}</span>
                    </td>
                  )
                })}
              </tr>
            </tbody>
          </table>

          <More label="the CMC20 divisor, the daily error before and after launch, and the rounding bound">
          <div className="chart-title">
            <div className="micro">CMC20 &middot; the divisor, against its value on the 1st of the month (bp)</div>
          </div>
          <div className="budget-grid">
            <div ref={setWideEl}>{wide > 0 && <SawtoothChart d={b.divisor} width={wide} />}</div>
            <div ref={setNarrowEl}>{narrow > 0 && <MonthProfile d={b.divisor} width={narrow} />}</div>
          </div>
          <p className="small budget-caption">
            CMC20 publishes units for every constituent. They change on the 1st for{' '}
            {plain(b.divisor.units_changed_share_on_first * 100, 0)}% of members and on no other day (
            {plain(b.divisor.units_changed_share_other_days * 100, 0)}%): a monthly snapshot. Yet the published level keeps
            absorbing supply changes all month, so the divisor solved from the published fields drifts{' '}
            {signed(b.divisor.mean_daily_change_bp_other_days, 2)} bp a day (about {signed(monthEnd(b).bp, 1)} bp by day{' '}
            {monthEnd(b).day}) and jumps {signed(b.divisor.mean_daily_change_bp_on_first, 2)} bp on the 1st. Across{' '}
            {b.divisor.month_start.filter(Boolean).length} months the drifts ({signed(b.divisor.sum_change_pct_other_days, 2)}%)
            and the jumps ({signed(b.divisor.sum_change_pct_on_first, 2)}%) cancel.{' '}
            <strong>Inferred, not documented:</strong> the level uses live circulating supply and the published units are
            a monthly snapshot.
          </p>

          <div className="chart-title">
            <div className="micro">Daily reconstruction error &middot; |rebuilt &minus; published| in bp, square-root scale</div>
          </div>
          <div ref={setRegimeEl} className="regime-charts">
            {regimeW > 0 &&
              CODES.map((c) => (
                <RegimeChart key={c} r={regimeFor(b, c)} width={regimeW} label={INDEX_LABEL[c]} />
              ))}
          </div>
          <p className="small budget-caption">
            {CODES.map((c, i) => {
              const r = regimeFor(b, c)
              return (
                <span key={c}>
                  {i > 0 && ' '}
                  {INDEX_LABEL[c]}: {plain(r.back_filled.mean_abs_daily_error_pp, 4)} pp a day before its{' '}
                  {dateShort(r.launch_date)} launch, {plain(r.live.mean_abs_daily_error_pp, 4)} pp after (
                  {plain(r.live_over_backfilled, 1)}&times;).
                </span>
              )
            })}{' '}
            Levels before launch are back-filled by CoinMarketCap from its own data under the same methodology, and
            they reproduce almost exactly, so the formula is right. The live values carry more noise, and day-to-day
            residuals are strongly negatively correlated ({plain(regimeFor(b, 'cmc100').residual_lag1_autocorrelation, 2)}{' '}
            and {plain(regimeFor(b, 'cmc20').residual_lag1_autocorrelation, 2)}): the signature of independent per-day
            level noise, as from a continuously computed value sampled near midnight.{' '}
            <strong>Inferred, a signature and not a measurement.</strong> Rounding the two-decimal levels would leave the
            same signature, but is too small to make most of this noise: see below.
          </p>
          {rounding && <RoundingLimits data={rounding} />}
          </More>
        </>
      )}
    </section>
  )
}
