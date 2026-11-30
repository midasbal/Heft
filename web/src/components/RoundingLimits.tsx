import { useEffect, useMemo, useState } from 'react'
import { RoundingChart } from '../charts/RoundingChart'
import { type IndexCode, loadSeries } from '../data'
import type { IndexSeries, Rounding } from '../generated/heft-export'
import { dateShort, integer, plain, signed } from '../lib/format'
import { useElementWidth } from '../lib/hooks'
import { INDEX_LABEL } from '../lib/headline'
import { SET_TEXT, VERDICT_TEXT, type RoundingIndex, generousText, launchText, measuresFor, percent, pooledPart, ratioText, restsOnMedian, robustText, roundingFor, verdictLabels } from '../lib/rounding'

const CODES: IndexCode[] = ['cmc100', 'cmc20']

function Outside({ ix }: { ix: RoundingIndex }) {
  const [open, setOpen] = useState(false)
  const all = ix.outside
  const largest = [...all].sort((a, b) => Math.abs(b.residual_bp) - Math.abs(a.residual_bp)).slice(0, 3)
  return (
    <div className="rounding-outside">
      <p className="small variant-note">
        <strong>
          {INDEX_LABEL[ix.index_code as IndexCode]}: {integer(all.length)} days outside the worst-case bound.
        </strong>{' '}
        The largest: {largest.map((d) => `${dateShort(d.date)} (${signed(d.residual_bp, 1, ' bp')} against ${plain(d.bound_bp, 1)})`).join(', ')}.
      </p>
      <details onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
        <summary className="small">
          All {integer(all.length)} {INDEX_LABEL[ix.index_code as IndexCode]} days outside
        </summary>
        {open && (
          <div className="day-table-wrap rounding-list">
            <table className="day-table boundary-table" aria-label={`${INDEX_LABEL[ix.index_code as IndexCode]} days outside the rounding bound`}>
              <thead>
                <tr className="micro">
                  <th scope="col">Day</th>
                  <th scope="col">Residual, rebuilt minus published (bound), bp</th>
                </tr>
              </thead>
              <tbody>
                {all.map((d) => (
                  <tr key={d.date}>
                    <td>{dateShort(d.date)}</td>
                    <td>
                      <span className="strong">{signed(d.residual_bp, 2, '')}</span> ({plain(d.bound_bp, 2)})
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </details>
    </div>
  )
}

export function RoundingLimits({ data }: { data: Rounding }) {
  const [series, setSeries] = useState<IndexSeries[] | null>(null)
  const [wideEl, setWideEl] = useState<HTMLDivElement | null>(null)
  const width = useElementWidth(wideEl)
  useEffect(() => {
    let live = true
    Promise.all(CODES.map(loadSeries)).then((s) => live && setSeries(s)).catch(() => live && setSeries(null))
    return () => {
      live = false
    }
  }, [])
  const residuals = useMemo(
    () =>
      series?.map((s) => {
        const held = s.methods[data.method]!.residual
        return roundingFor(data, s.index_code).dates.map((d) => 1e4 * held[s.dates.indexOf(d)]!)
      }) ?? null,
    [series, data],
  )
  const both = CODES.map((c) => ({ code: c, ix: roundingFor(data, c), all: measuresFor(roundingFor(data, c)) }))
  const row = (label: string, show: (x: (typeof both)[number]) => string, className = '') => (
    <tr>
      <td>{label}</td>
      {both.map((x) => (
        <td key={x.code} className={className}>
          {show(x)}
        </td>
      ))}
    </tr>
  )
  const narrow = both.filter((x) => restsOnMedian(x.all))
  const pooled = pooledPart(data, both[0]!.ix)
  return (
    <div className="rounding-limits" id="rounding">
      <h3 className="sub-head">How much of the daily residual can rounding explain?</h3>
      <p className="variant-note rounding-verdict">
        <strong>{robustText(data)}</strong> {ratioText(data)}
      </p>
      <p className="small variant-note">
        As labels under the verdict rule: <strong>{verdictLabels(data)}</strong> {generousText(data)}
      </p>
      <p className="small variant-note">
        CMC100&rsquo;s rounding bounds, and the figures drawn from them, depend on two daily sums for pooled small names
        that only a rebuild from the archive confirms (<a href="#rounding-pooled">why</a>).
      </p>
      <p className="small variant-note">
        <strong>Before and after launch, an observation.</strong> {launchText(data)}
      </p>
      <p className="small variant-note">
        Index levels and weights are published to two decimals. This bounds what that rounding can do to one day&rsquo;s
        rebuilt return minus the published one, assuming each is its unrounded value rounded to the nearest 0.01. The{' '}
        <strong>worst case</strong> lines every error up; the <strong>typical</strong> spread is one standard deviation
        if the errors are independent. The rule for the verdict was fixed before any bound was computed, though the size
        of the residual was already known.
      </p>
      <table className="figures budget-table" aria-label="Rounding bounds against the daily residual">
        <thead>
          <tr className="micro">
            <th scope="col">Per day, in basis points</th>
            {both.map((x) => (
              <th key={x.code} scope="col">
                {INDEX_LABEL[x.code]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {row('Residual: median size', (x) => plain(x.all.median_abs_residual_bp, 2), 'total')}
          {row('Worst-case bound: median', (x) => plain(x.all.bound_median_bp, 2))}
          {row('Typical spread: median', (x) => plain(x.all.median_typical_bp, 2))}
          {row('Residual: root mean square', (x) => plain(x.all.rms_residual_bp, 2), 'total')}
          {row('Typical spread: root mean square', (x) => plain(x.all.rms_typical_bp, 2))}
          {row('Days within the worst-case bound', (x) => `${integer(x.all.within)} of ${integer(x.all.days)}`)}
          {row('Share rounding accounts for, by mean square', (x) => percent(x.all.rms_share, 1))}
          {row('Share rounding accounts for, by median', (x) => percent(x.all.robust_share))}
        </tbody>
      </table>
      {narrow.map((x) => (
        <p className="small variant-note" key={x.code}>
          <strong>{INDEX_LABEL[x.code]}&rsquo;s verdict is close to the line.</strong> The rule reads the larger of the two
          shares, {percent(x.all.robust_share)} by median, against a mark of 25%. By mean square, which a few large days
          dominate, rounding accounts for {percent(x.all.rms_share, 1)} (
          {percent(measuresFor(x.ix, 'without_outlier_days').rms_share, 1)} without 19 and 20 March 2024).
        </p>
      ))}
      <div className="day-table-wrap">
        <table className="day-table boundary-table" aria-label="Rounding verdict before and after each launch">
          <thead>
            <tr className="micro">
              <th scope="col">Index and days</th>
              <th scope="col">Within the bound</th>
            </tr>
          </thead>
          <tbody>
            {both.flatMap((x) =>
              x.ix.measures
                .filter((m) => m.name === 'back_filled' || m.name === 'live')
                .map((m) => (
                  <tr key={`${x.code}-${m.name}`}>
                    <td>
                      {INDEX_LABEL[x.code]} &middot; {SET_TEXT[m.name]}
                      <div className="small">Rounding {VERDICT_TEXT[m.verdict]}.</div>
                    </td>
                    <td className="strong">
                      {integer(m.within)} of {integer(m.days)}
                    </td>
                  </tr>
                )),
            )}
          </tbody>
        </table>
      </div>
      <div className="chart-title">
        <div className="micro">Each day&rsquo;s |residual| against what rounding could make, bp, square-root scale</div>
        <div className="small rounding-key">
          <span><i className="key-dot key-outside" aria-hidden="true" /> residual outside the bound</span>
          <span><i className="key-dot key-within" aria-hidden="true" /> residual within it</span>
          <span><i className="key-line" aria-hidden="true" /> worst-case bound</span>
          <span><i className="key-line key-dashed" aria-hidden="true" /> typical spread</span>
          <span><i className="key-shade" aria-hidden="true" /> before launch (back-filled)</span>
        </div>
      </div>
      <div ref={setWideEl} className="regime-charts">
        {width > 0 && residuals && both.map((x, i) => <RoundingChart key={x.code} ix={x.ix} residualBp={residuals[i]!} width={width} label={INDEX_LABEL[x.code]} />)}
      </div>
      {both.map((x) => (
        <Outside key={x.code} ix={x.ix} />
      ))}
      <p className="small variant-note">
        <strong>What this does not cover.</strong> Only the rounding of what CoinMarketCap publishes: not when its
        snapshots are taken, not any difference between the market caps it used and those it serves, and not rounding
        inside its own calculation. It says nothing about the level gap or the headline residual, which add days up.
        What makes the rest is not identified here. That the published levels are rounded to the nearest value cannot
        be tested.
      </p>
      <p className="small budget-caption" id="rounding-pooled">
        The export pools CMC100&rsquo;s smallest names; they carry about {percent(pooled)} of its worst-case
        bound on a median day, and the checks on this site can only constrain their two daily sums, not rebuild them.{' '}
        <strong>So CMC100&rsquo;s result here cannot be checked from the export alone:</strong> in a test, inflating those
        sums turned its verdict into &ldquo;explains it&rdquo; and every other figure still checked out. Only the file
        hash and a rebuild from the archive catch that. CMC20 has a pooled name on very few days.
      </p>
    </div>
  )
}
