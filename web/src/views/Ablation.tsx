import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { More } from '../components/More'
import { PanelGap } from '../charts/AblationCharts'
import { type IndexCode, loadAblation, loadReplica, loadSeries } from '../data'
import type { Ablation as AblationData, IndexSeries, Replica } from '../generated/heft-export'
import {
  REBALANCING_LABEL,
  SUPPLY_LABEL,
  type Panel,
  baseSubstitutes,
  dailyText,
  endedSeries,
  gapText,
  indexOf,
  interaction,
  latestYear,
  listNames,
  monthName,
  pairingNote,
  panels,
  rankingNote,
  sharedDomain,
  supplyAgainstMembership,
} from '../lib/ablation'
import { dateShort, plain } from '../lib/format'
import { INDEX_LABEL } from '../lib/headline'
import { useElementWidth } from '../lib/hooks'

const INDEXES: IndexCode[] = ['cmc100', 'cmc20']
const miss = (v: number, d = 2) => `${plain(v, d)}%`
const CMC20_CAVEAT =
  'CMC20’s mean gap over short periods is not a reliable measure of how much an input contributes. That comes from shorter-window runs that are not part of this export.'

function GridPanel({ p, dates, domain }: { p: Panel; dates: string[]; domain: [number, number] }) {
  const [el, setEl] = useState<HTMLDivElement | null>(null)
  const width = useElementWidth(el)
  return (
    <div className="ab-panel" data-cell={p.id}>
      <h4 className="ab-name">
        {p.name}
        <span className="micro ab-settings">{p.label}</span>
      </h4>
      <dl className="ab-figures">
        <div>
          <dt className="micro">Mean level gap</dt>
          <dd data-figure="gap">{gapText(p.stats.mean_abs_level_gap_pct)}</dd>
        </div>
        <div>
          <dt className="micro">Daily error, mean</dt>
          <dd data-figure="daily">{dailyText(p.stats.mean_abs_daily_error_pp)}</dd>
        </div>
      </dl>
      <div ref={setEl}>
        {width > 0 && <PanelGap dates={dates} gap={p.gap} domain={domain} width={width} label={p.label} />}
      </div>
    </div>
  )
}

export function Ablation({ code, onCode }: { code: IndexCode; onCode: (c: IndexCode) => void }) {
  const [data, setData] = useState<{ ab: AblationData; rp: Replica } | null>(null)
  const [series, setSeries] = useState<IndexSeries | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [wanted, setWanted] = useState(false)
  const root = useRef<HTMLElement | null>(null)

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
    Promise.all([loadAblation(), loadReplica(), loadSeries(code)])
      .then(([ab, rp, s]) => {
        if (live) {
          setData({ ab, rp })
          setSeries(s)
        }
      })
      .catch((e: Error) => live && setError(e.message))
    return () => {
      live = false
    }
  }, [wanted, code])

  const ready = data != null && series != null && series.index_code === code
  const grid = useMemo(() => (ready ? panels(data.ab, data.rp, series) : null), [ready, data, series])
  const domain = useMemo(() => (grid ? sharedDomain(grid) : null), [grid])

  return (
    <section className="hero ablation" id="needs" aria-labelledby="needs-title" ref={root}>
      <div className="kicker micro">
        <span>07</span>
        <span id="needs-title">What it needs</span>
      </div>

      {error && <p className="small">{error}</p>}
      {!data ? (
        <div className="small" style={{ minHeight: 480 }}>
          {wanted && !error ? 'Loading the ablation…' : ' '}
        </div>
      ) : (
        <>
          <Headline ab={data.ab} />
          <div className="index-switch" role="group" aria-label="Index">
            {INDEXES.map((c) => (
              <button key={c} aria-pressed={c === code} onClick={() => onCode(c)}>
                {INDEX_LABEL[c]}
              </button>
            ))}
          </div>
          {grid && domain && series ? (
            <Body ab={data.ab} rp={data.rp} code={code} grid={grid} domain={domain} dates={series.dates} />
          ) : (
            <div className="small" style={{ minHeight: 900 }}>
              Loading {INDEX_LABEL[code]}&hellip;
            </div>
          )}
        </>
      )}
    </section>
  )
}

/** The headline does not follow the index switch: CMC100 leads, with CMC20 beside it. */
function Headline({ ab }: { ab: AblationData }) {
  const lead = indexOf(ab, 'cmc100').monthly
  const other = indexOf(ab, 'cmc20').monthly
  const late = latestYear(indexOf(ab, 'cmc20'))
  const o = lead.overall
  return (
    <>
      <div className="statement">
        <h2 className="display sm">
          With supply frozen within each month, the rebuild misses CMC100&rsquo;s monthly move by a median{' '}
          <span className="figure-large">{miss(o.median_frozen_miss_pct)}</span>.
        </h2>
        <p className="lead">
          With live supply the median miss is <strong>{miss(o.median_live_miss_pct)}</strong>. Frozen supply is further off
          in <strong>{o.frozen_farther_months} of {o.months} months</strong> ({monthName(lead.first_month)} to{' '}
          {monthName(lead.last_month)}). CMC20 shows the same direction, {other.overall.frozen_farther_months} of{' '}
          {other.overall.months} months and a median {miss(other.overall.median_frozen_miss_pct)} against{' '}
          {miss(other.overall.median_live_miss_pct)}, but <strong>its signal is weaker and nearly vanishes in {late.period}</strong>.
        </p>
      </div>

      <div className="day-table-wrap ab-table-wrap">
        <table className="figures ab-table" aria-label="Monthly miss against the published index, supply frozen and live">
          <thead>
            <tr className="micro">
              <th scope="col">Monthly miss against the published move</th>
              {INDEXES.map((c) => (
                <Fragment key={c}>
                  <th scope="col">{INDEX_LABEL[c]} frozen</th>
                  <th scope="col">live</th>
                  <th scope="col">frozen further off</th>
                </Fragment>
              ))}
            </tr>
          </thead>
          <tbody>
            {[null, ...lead.by_year.map((q) => q.period)].map((period) => (
              <tr key={period ?? 'all'} className={period ? 'ab-year' : 'ab-all'}>
                <td>
                  {period ?? 'All complete months'}
                  <span className="sub">median</span>
                </td>
                {[lead, other].map((m, i) => {
                  const q = period ? m.by_year.find((y) => y.period === period)! : m.overall
                  return (
                    <Fragment key={i}>
                      <td className="total">{miss(q.median_frozen_miss_pct, 3)}</td>
                      <td>{miss(q.median_live_miss_pct, 3)}</td>
                      <td>
                        {q.frozen_farther_months} of {q.months}
                      </td>
                    </Fragment>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="small variant-note">
        <strong>CMC20 is the weaker signal.</strong> In {late.period} its median miss is{' '}
        {miss(late.median_frozen_miss_pct, 3)} with supply frozen against {miss(late.median_live_miss_pct, 3)} with it live,
        further off in {late.frozen_farther_months} of {late.months} months. {CMC20_CAVEAT}
      </p>
      <p className="small variant-note ab-definition">
        A move is the change in a level from the 1st of one month to the 1st of the next (log change, percent); a miss is
        how far a rebuild&rsquo;s move is from the published index&rsquo;s. Live supply is section 06&rsquo;s replica under
        the documented rule. Complete months only
        {lead.excluded_partial_month ? `: ${monthName(lead.excluded_partial_month)} is left out because the data end inside it` : ''}.
      </p>
    </>
  )
}

function Body({
  ab,
  rp,
  code,
  grid,
  domain,
  dates,
}: {
  ab: AblationData
  rp: Replica
  code: IndexCode
  grid: Panel[]
  domain: [number, number]
  dates: string[]
}) {
  const ix = indexOf(ab, code)
  const label = INDEX_LABEL[code]
  const it = interaction(ix)
  const sm = supplyAgainstMembership(ix)
  const ended = endedSeries(ab, ix)
  const subs = baseSubstitutes(ab, ix)
  const rank = rankingNote(ab)
  const pairing = pairingNote(ab, rp)
  return (
    <>
      <h3 className="sub-head ab-first">Switch off supply, rebalancing, or both</h3>
      <p className="small variant-note">
        {label}, documented rule, {dateShort(ix.start_date)} to {dateShort(ix.end_date)}. Each line is the rebuild divided by
        the published level, minus one: below zero, the rebuild is under the published index.{' '}
        <strong>All four panels share one linear vertical scale</strong>, so{' '}
        {code === 'cmc100' ? 'the nearly flat first panel is the result' : 'a flatter line really is a smaller gap'}, not a
        different zoom. The panels are a grid, not a ranking: the two figures do not put them in the same order.
      </p>
      {code === 'cmc20' && <p className="small variant-note ab-cmc20">{CMC20_CAVEAT}</p>}

      <div className="ab-grid">
        <div className="ab-corner" />
        {(['monthly', 'none'] as const).map((r) => (
          <div key={r} className="micro ab-colhead">
            {REBALANCING_LABEL[r]}
          </div>
        ))}
        {(['live', 'frozen'] as const).map((s) => (
          <Fragment key={s}>
            <div className="micro ab-rowhead">{SUPPLY_LABEL[s]}</div>
            {grid
              .filter((p) => p.supply === s)
              .map((p) => (
                <GridPanel key={p.id} p={p} dates={dates} domain={domain} />
              ))}
          </Fragment>
        ))}
      </div>

      <More label="what four lines do not show, the footnotes, and what the checks can show">
      <h3 className="sub-head">What four lines do not show</h3>
      <div className="ab-reading">
        <p data-reading="interaction">
          <strong>These effects don&rsquo;t decompose</strong> into shares of the fit. Over this period, for {label}: on the
          level gap, freezing both lands {it.gapWord} freezing supply alone ({gapText(it.both.mean_abs_level_gap_pct)}{' '}
          against {gapText(it.alone.mean_abs_level_gap_pct)}), while on daily error freezing both is {it.dailyWord} freezing
          supply alone ({dailyText(it.both.mean_abs_daily_error_pp)} against {dailyText(it.alone.mean_abs_daily_error_pp)}).
          A level gap can narrow because two errors point in opposite directions, so the first comparison does not show
          that supply matters less when nothing is rebalanced.
        </p>
        <p data-reading="supply-membership">
          <strong>Whether supply matters more than membership depends on the measure.</strong> Over this period, frozen
          supply is {sm.gapWord} no rebalancing on mean level gap ({gapText(sm.frozen.mean_abs_level_gap_pct)} against{' '}
          {gapText(sm.held.mean_abs_level_gap_pct)}) and {sm.dailyWord} it on daily error (
          {dailyText(sm.frozen.mean_abs_daily_error_pp)} against {dailyText(sm.held.mean_abs_daily_error_pp)}).
        </p>
      </div>

      <div className="caveats">
        {ended.names.length > 0 && (
          <p data-caveat="ended">
            <strong>Buy-and-hold is robust to the ended price series.</strong> Daily quotes for {listNames(ended.names)} stop
            partway through; the panel carries the last quote forward. Removing {ended.names.length > 1 ? 'them' : 'it'}{' '}
            instead changes the mean gap {ended.change} ({ended.figures}). Why the quotes stop is not
            established, and the removal was run for buy-and-hold only.
          </p>
        )}
        {subs.substitutes.length > 0 && (
          <p data-caveat="substitute">
            <strong>{label}&rsquo;s starting basket.</strong> {listNames(subs.substitutes)} stands in for{' '}
            {listNames(subs.unpriceable)}, which cannot be priced. Buy-and-hold holds that basket throughout, and the other
            three panels start from it.
          </p>
        )}
      </div>

      <h3 className="sub-head">Footnotes</h3>
      <div className="caveats ab-footnotes">
        <p data-footnote="ranking">
          <strong>Ranking by market cap.</strong> Ordering names by market cap instead of CoinMarketCap&rsquo;s rank changes{' '}
          {rank.rows.map((r) => `${r.differing} of ${r.rebalances} ${INDEX_LABEL[r.code as IndexCode]} baskets`).join(' and ')}
          , by {rank.mostNames === 1 ? 'one name each' : `up to ${rank.mostNames} names`}. CMC100&rsquo;s mean gap goes from{' '}
          {miss(rank.from, 3)} to {miss(rank.to, 3)}. The ranking method barely changes the selection.
        </p>
        <p data-footnote="pairing">
          <strong>Pairing a day later (k=+1): mixed.</strong> For CMC100 the mean gap is {pairing.gapWord} (
          {miss(pairing.later.mean_abs_level_gap_pct, 3)} against {miss(pairing.base.mean_abs_level_gap_pct, 3)}) and the
          daily error slightly {pairing.dailyWord} ({plain(pairing.later.mean_abs_daily_error_pp, 4)} against{' '}
          {plain(pairing.base.mean_abs_daily_error_pp, 4)} pp). For CMC20 with LEO and XMR removed, an observation and not a
          stated rule, it {pairing.observedWord} the mean gap from {miss(pairing.observedFrom, 3)} to{' '}
          {miss(pairing.observedTo, 3)}. <a href="#pairing">Section 06&rsquo;s pairing table</a>.
        </p>
        <p data-footnote="exclusions">
          <strong>Exclusions were not ablated.</strong> At rebalances, stablecoins averaged 8.6% of the unfiltered top
          100&rsquo;s listed market cap. This is their size, not their effect on tracking. The wrapped-token filter never
          changes the selection in these listings.
        </p>
      </div>

      <aside className="limit" role="note" aria-label="What the checks can and cannot show">
        <div className="micro">What the checks can show</div>
        <p>
          <strong>Without a key</strong>, section 05 and <code>heft verify</code> recompute each run&rsquo;s statistics and
          every month&rsquo;s miss from the exported levels.{' '}
          <strong>They cannot prove those levels came from the stated ablation</strong> without the local archive of
          CoinMarketCap&rsquo;s responses, which is not in the repository: the same limit as the replica. The stablecoin
          share in the exclusions note is not in this export, so no check recomputes it.
        </p>
      </aside>
      </More>
    </>
  )
}
