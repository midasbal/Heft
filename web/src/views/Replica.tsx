import { useEffect, useRef, useState } from 'react'
import { More } from '../components/More'
import { ErrorHist, GapChart, LevelOverlay, VARIANT_COLOR } from '../charts/ReplicaCharts'
import { type IndexCode, loadReplica, loadSeries } from '../data'
import type { IndexSeries, Replica as ReplicaData } from '../generated/heft-export'
import { dateShort, pct, plain } from '../lib/format'
import { useElementWidth } from '../lib/hooks'
import { listNames } from '../lib/ablation'
import { INDEX_LABEL } from '../lib/headline'
import { VARIANT_NAME, VARIANT_TAG, fetchedNames, gapsFor, variantsFor, worstWindows } from '../lib/replica'

const INDEXES: IndexCode[] = ['cmc100', 'cmc20']
const pp = (v: number, d = 4) => `${plain(v, d)} pp`

export function Replica({ code, onCode }: { code: IndexCode; onCode: (c: IndexCode) => void }) {
  const [rp, setRp] = useState<ReplicaData | null>(null)
  const [series, setSeries] = useState<IndexSeries | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [wanted, setWanted] = useState(false)
  const root = useRef<HTMLElement | null>(null)
  const [wideEl, setWideEl] = useState<HTMLDivElement | null>(null)
  const wide = useElementWidth(wideEl)

  useEffect(() => {
    const el = root.current
    if (!el || wanted) return
    const io = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && setWanted(true), { rootMargin: '900px 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [wanted])
  useEffect(() => {
    if (!wanted) return
    let live = true
    Promise.all([loadReplica(), loadSeries(code)])
      .then(([r, s]) => {
        if (live) {
          setRp(r)
          setSeries(s)
        }
      })
      .catch((e: Error) => live && setError(e.message))
    return () => {
      live = false
    }
  }, [wanted, code])

  const label = INDEX_LABEL[code]
  const vs = rp ? variantsFor(rp, code) : []
  const pure = vs.find((v) => v.variant === 'pure')
  const observed = vs.find((v) => v.variant === 'observed')
  const gaps = rp ? gapsFor(rp, code) : []
  const ref = rp?.published_weights_final_error_pct[code]

  return (
    <section className="hero replica" id="replica" aria-labelledby="replica-title" ref={root}>
      <div className="kicker micro">
        <span>06</span>
        <span id="replica-title">Rebuilt from scratch</span>
      </div>
      <div className="index-switch" role="group" aria-label="Index">
        {INDEXES.map((c) => (
          <button key={c} aria-pressed={c === code} onClick={() => onCode(c)}>
            {INDEX_LABEL[c]}
          </button>
        ))}
      </div>

      {error && <p className="small">{error}</p>}
      {!rp || !series || !pure || vs[0].index_code !== code || series.index_code !== code ? (
        <div className="small" style={{ minHeight: 480 }}>
          {wanted ? `Loading ${label}…` : ' '}
        </div>
      ) : (
        <>
          <div className="statement">
            <h2 className="display sm">
              Rebuilt from the listings, {label} ends{' '}
              <span className="figure-large">{pct(pure.stats.final_level_error_pct)}</span> from its published level.
            </h2>
            <p className="lead">
              Sections 01 to 04 decompose CoinMarketCap&rsquo;s own published weights. This one does not use them. At each
              monthly rebalance it takes the ranked listing stamped 00:00 UTC on that date, drops the names tagged as
              stablecoins or wrapped tokens (today&rsquo;s tags: see the note on tags), keeps the top {code === 'cmc100' ? 100 : 20}, weights by market cap, and lets circulating supply pass
              through to the level until the next rebalance. 00:00 UTC on the first of the month is the reference instant of
              CoinMarketCap&rsquo;s methodology. The only published number it is given is the starting level of 100.
              {observed && (
                <>
                  {' '}
                  Two names that the published {label} leaves out although no stated rule names them (LEO and XMR) are shown as
                  a second variant, on its own line, because it is an observation and not the method.
                </>
              )}
            </p>
          </div>

          <aside className="limit" role="note" aria-label="Not independent">
            <div className="micro">Not independent</div>
            <p>
              <strong>Every input is CoinMarketCap&rsquo;s own data</strong>: its ranked listings, its tags, its daily
              market caps. A rebuild that tracks the published level shows the published level is consistent with that
              data, and that the stated method explains it. If the data were wrong in a way the two share, this would
              still agree.
            </p>
          </aside>

          <aside className="limit" role="note" aria-label="Tags are not point-in-time">
            <div className="micro">Today&rsquo;s tags, not the tags of the day</div>
            <p>
              <strong>The listings route applies CoinMarketCap&rsquo;s current tags to past dates:</strong> the 31 December
              2023 listing already carries 2024 award and yearbook tags. Names and symbols on that route, by contrast,
              appear date-specific. So the historical selection uses today&rsquo;s classification, as served when the data
              was fetched. That is shown for those tags and inferred for the stablecoin tags.
            </p>
            <p>
              What supports the binding exclusions without the tags: of 412 tag-driven exclusions at the 35 rebalances
              (both indices), none was ever a published member, and all were priced as pegged assets at the time (401
              within 3% of $1; 11 are EURC at $1.12 to $1.18, consistent with a euro peg, which is inferred).{' '}
              <strong>Hindsight cannot be ruled out.</strong> No published result shows any sign of depending on it. These
              counts come from a one-off audit of the archive; the checks on this site do not recompute them.
            </p>
          </aside>

          <table className="figures replica-table" aria-label="Tracking against the published level">
            <thead>
              <tr className="micro">
                <th scope="col">Against the published level</th>
                <th scope="col">Final level</th>
                <th scope="col">Largest gap</th>
                <th scope="col">Mean gap</th>
                <th scope="col">Daily error, mean</th>
                <th scope="col">95th pct</th>
              </tr>
            </thead>
            <tbody>
              {vs.map((v) => (
                <tr key={v.variant} className={`variant-${v.variant}`}>
                  <td>
                    <span className="swatch" style={{ background: VARIANT_COLOR[v.variant] }} aria-hidden="true" />
                    {VARIANT_NAME[v.variant]}
                    <span className="sub">{VARIANT_TAG[v.variant]}</span>
                  </td>
                  <td className="total">{pct(v.stats.final_level_error_pct)}</td>
                  <td>
                    {plain(v.stats.max_abs_level_gap_pct, 2)}%<span className="sub">{dateShort(v.stats.max_gap_date)}</span>
                  </td>
                  <td>{plain(v.stats.mean_abs_level_gap_pct, 2)}%</td>
                  <td>{pp(v.stats.mean_abs_daily_error_pp)}</td>
                  <td>{pp(v.stats.p95_abs_daily_error_pp, 3)}</td>
                </tr>
              ))}
              {ref != null && (
                <tr className="ref-row">
                  <td>
                    From the published weights
                    <span className="sub">section 01&rsquo;s reconstruction</span>
                  </td>
                  <td>{pct(ref)}</td>
                  <td />
                  <td />
                  <td />
                  <td />
                </tr>
              )}
            </tbody>
          </table>
          {observed && (
            <p className="small variant-note">
              <strong>The second row is not the method.</strong> The documented rule is the first row. LEO is left out of{' '}
              {label} on {rp.observed_exclusions.find((o) => o.symbol === 'LEO')?.dates_missing} of the{' '}
              {rp.observed_exclusions[0]?.dates_total} rebalance dates where the rule selects it, and XMR on{' '}
              {rp.observed_exclusions.find((o) => o.symbol === 'XMR')?.dates_missing}, though no stated rule names LEO and
              the methodology mentions &ldquo;limited investability&rdquo; only in general terms. Removing them is an observation about the
              published index, applied here for the whole history to see how much it matters.
            </p>
          )}
          {observed && ref != null && (
            <p className="small variant-note">
              <strong>An observation, not a finding.</strong> With the two names removed, the replica ends{' '}
              {pct(observed.stats.final_level_error_pct)} from the published level; the reconstruction from the published
              weights ends {pct(ref)}. That does not make the replica more right. There is no settled explanation: published
              weights are rounded to two decimals and the published daily level carries day-to-day noise that rounding
              accounts for only in part (section 03), while the replica&rsquo;s weights drift smoothly through the month.
              Do not read it as a better method.
            </p>
          )}

          <More label="the pairing, the gap charts, where the gap comes from, and what the replica skipped">
          <h3 className="sub-head" id="pairing">The pairing: the reference instant, and a snapshot a day later</h3>
          <div className="day-table-wrap">
          <table className="figures replica-table pairing-table" aria-label="The replica under each pairing">
            <thead>
              <tr className="micro">
                <th scope="col">Rule</th>
                <th scope="col">Reference instant: final level</th>
                <th scope="col">mean gap</th>
                <th scope="col">A day later: final level</th>
                <th scope="col">mean gap</th>
              </tr>
            </thead>
            <tbody>
              {vs.map((v) => {
                const cmp = rp.comparison.find((x) => x.index_code === v.index_code && x.variant === v.variant)
                return (
                  <tr key={v.variant}>
                    <td>
                      {VARIANT_NAME[v.variant]}
                      <span className="sub">{VARIANT_TAG[v.variant]}</span>
                    </td>
                    <td className="total">{pct(v.stats.final_level_error_pct)}</td>
                    <td className="total">{plain(v.stats.mean_abs_level_gap_pct, 3)}%</td>
                    <td>{cmp ? pct(cmp.stats.final_level_error_pct) : 'n/a'}</td>
                    <td>{cmp ? `${plain(cmp.stats.mean_abs_level_gap_pct, 3)}%` : 'n/a'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          </div>
          <p className="small variant-note">
            The basket for each rebalance is selected from the listing stamped 00:00 UTC on the rebalance date, the reference
            instant of CoinMarketCap&rsquo;s methodology (a monthly rebalance at 12:00 AM UTC on the first day of the month,
            with the month-end level struck from data as of that instant).
            {(() => {
              const cmpPure = rp.comparison.find((x) => x.index_code === code && x.variant === 'pure')
              return cmpPure ? (
                <>
                  {' '}
                  For {label} under the documented rule, the mean gap to the published level is{' '}
                  <strong>{plain(cmpPure.stats.mean_abs_level_gap_pct, 3)}%</strong> with the snapshot a day later and{' '}
                  <strong>{plain(pure.stats.mean_abs_level_gap_pct, 3)}%</strong> at the reference instant.
                </>
              ) : null
            })()}
            {observed && (
              <>
                {' '}
                The variant with LEO and XMR removed fits better with the snapshot a day later, because the two pairings
                select different names at a few rebalances; its figures move with that choice.
              </>
            )}{' '}
            The methodology does not separately say which snapshot the ranking is taken from, so the day-later snapshot is a
            disclosed comparison, not a best-of. Section 04 shows how each pairing fits the baskets by period; it is reported,
            not resolved, and not attributed to anything on CoinMarketCap&rsquo;s side.
          </p>

          <div className="chart-title">
            <div className="micro">
              The published level (wide, pale) and the replica &middot; base 100 on {dateShort(pure.dates[0])}
            </div>
          </div>
          <div ref={setWideEl}>
            {wide > 0 && <LevelOverlay dates={series.dates} published={series.published_value} variants={vs} width={wide} />}
          </div>
          <div className="chart-title">
            <div className="micro">The gap &middot; replica level against the published level, percent</div>
          </div>
          <div>{wide > 0 && <GapChart variants={vs} width={wide} />}</div>
          <p className="small budget-caption">
            {pure.stats.max_gap_date >= '2024-03-19' && pure.stats.max_gap_date <= '2024-03-20'
              ? `The widest gap (${plain(pure.stats.max_abs_level_gap_pct, 2)}%, ${dateShort(pure.stats.max_gap_date)}) falls on the 19 to 20 March 2024 outlier in the published series itself, which section 01 also notes. `
              : pure.stats.max_gap_date === pure.dates[pure.dates.length - 1]
                ? `Under the documented rule the gap is widest on the last day: it builds up over the final months, when LEO or XMR is in the rule's top 20 but not in the index. `
                : ''}
            Window by window the gap moves by at most {plain(Math.max(...worstWindows(pure, 1).map((w) => Math.abs(w.gap_increment_pct))), 2)}% a
            month.
          </p>

          <div className="chart-title">
            <div className="micro">Days by size of daily error &middot; |replica move &minus; published move|, basis points, square-root scale</div>
          </div>
          <div>{wide > 0 && <ErrorHist variants={vs} width={wide} />}</div>
          <p className="small budget-caption">
            {vs.map((v, i) => (
              <span key={v.variant}>
                {i > 0 && ' '}
                {VARIANT_NAME[v.variant]}: mean {pp(v.stats.mean_abs_daily_error_pp)}, median {pp(v.stats.median_abs_daily_error_pp)},
                99th percentile {pp(v.stats.p99_abs_daily_error_pp, 3)}, largest {pp(v.stats.max_abs_daily_error_pp, 3)}, correlation{' '}
                {plain(v.stats.daily_correlation, 4)}.
              </span>
            ))}{' '}
            The daily error is similar in size to the day-to-day noise already found in the published series (section 03).
          </p>

          <h3 className="sub-head">Where the gap comes from</h3>
          <div className="day-table-wrap">
            <table className="day-table">
              <thead>
                <tr className="micro">
                  <th scope="col">Month starting</th>
                  <th scope="col">Same names</th>
                  <th scope="col">Weight that differs</th>
                  <th scope="col">Moved the gap</th>
                </tr>
              </thead>
              <tbody>
                {worstWindows(vs[0], 5).map((w) => (
                  <tr key={w.date}>
                    <td>{dateShort(w.date)}</td>
                    <td>
                      {w.overlap} of {w.basket}
                    </td>
                    <td>{plain(w.weight_mismatch_pct, 2)}%</td>
                    <td className="strong">{`${w.gap_increment_pct > 0 ? '+' : '−'}${plain(Math.abs(w.gap_increment_pct), 2)}%`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="table-foot small">
              <span>
                The five months that moved the gap most, for {VARIANT_NAME[vs[0].variant].toLowerCase()}. &ldquo;Weight that
                differs&rdquo; is half the summed gap between the replica&rsquo;s weights and the published ones at the
                rebalance.
              </span>
            </div>
          </div>

          <h3 className="sub-head">What the replica skipped, and what it could not see</h3>
          <div className="caveats">
            <p>
              <strong>Selection universe.</strong> The replica skips a selected name that has no market cap on the day,
              and price history exists mainly for names that were ever in a published index. That mildly biases the
              rebuild toward the published basket: a name that was never published has no data unless it was fetched for
              this check.
            </p>
            {rp.ingested_for_replica.length > 0 && (
              <p>
                <strong>Fetched for this check:</strong>{' '}
                {rp.ingested_for_replica.map((n, i) => (
                  <span key={n.asset_id}>
                    {i > 0 && ', '}
                    {n.symbol ?? `asset ${n.asset_id}`} ({n.rows} daily rows, {dateShort(n.first_price_date)} to{' '}
                    {dateShort(n.last_price_date)})
                  </span>
                ))}
                . None of them is in either published index, so they had no price history until fetched. The replica holds{' '}
                {listNames(fetchedNames(rp).held)} at some rebalance, under one pairing or the other. It holds{' '}
                {listNames(fetchedNames(rp).notHeld)} under neither: of everything shown here, only section 07&rsquo;s
                rebuild ranked by market cap picks it. LUNA was also fetched during development; the replica holds it under
                neither pairing, and it is no longer part of the published data.
              </p>
            )}
            {gaps.length > 0 ? (
              <>
                <p>
                  <strong>Skipped by the replica for {label}</strong> (selected by the rule, no market cap at 00:00 that day):
                </p>
                <ul className="gap-list">
                  {gaps.map((g) => (
                    <li key={`${g.date}-${g.asset_id}`}>
                      {dateShort(g.date)} &middot; <strong>{g.symbol}</strong>
                      {g.rank != null && <> (rank {g.rank})</>} &middot;{' '}
                      {g.in_published
                        ? `in the published index at ${plain(g.published_weight_pct ?? 0, 2)}% weight, which has no price and could not be weighted`
                        : 'not in the published index'}
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p>
                <strong>Skipped by the replica for {label}:</strong> nothing. Every name the rule selected had a market cap on the day.
              </p>
            )}
            <p>
              <strong>Not modelled.</strong> CMC100 changes membership {rp.not_modelled.cmc100_intraperiod_changes} times
              outside a month start, and shows between {rp.not_modelled.cmc100_fewest_members} and 99 members on{' '}
              {rp.not_modelled.cmc100_short_member_days} of {rp.not_modelled.days} days. The replica always holds the full
              basket for the month. {code === 'cmc20' ? 'CMC20 has neither.' : ''}
            </p>
          </div>
          </More>
        </>
      )}
    </section>
  )
}
