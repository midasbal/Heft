import { useEffect, useRef, useState } from 'react'
import { More } from '../components/More'
import { ExclusionStrip, TimingStrip } from '../charts/ConformanceCharts'
import { Boundaries } from '../components/Boundaries'
import { loadBoundaries, loadConformance } from '../data'
import type { Boundaries as BoundariesData, Conformance as ConformanceData } from '../generated/heft-export'
import { EARLIER_CLAIM, carriesEarlierClaim, observedText } from '../lib/boundaries'
import { LABEL_TEXT, RESULT_GLYPH, RESULT_LABEL, comparisonSelection, CMC20_OMISSIONS, missesById, periodsFor, rowById, selectionDates } from '../lib/conformance'
import { plain } from '../lib/format'
import { useElementWidth } from '../lib/hooks'

const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve']

export function Conformance() {
  const [loaded, setLoaded] = useState<[ConformanceData, BoundariesData] | null>(null)
  const [c, bounds] = loaded ?? [null, null]
  const [error, setError] = useState<string | null>(null)
  const [wanted, setWanted] = useState(false)
  const root = useRef<HTMLElement | null>(null)
  const [stripEl, setStripEl] = useState<HTMLDivElement | null>(null)
  const [timeEl, setTimeEl] = useState<HTMLDivElement | null>(null)
  const stripW = useElementWidth(stripEl)
  const timeW = useElementWidth(timeEl)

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
    if (wanted) Promise.all([loadConformance(), loadBoundaries()]).then(setLoaded).catch((e: Error) => setError(e.message))
  }, [wanted])

  const total = c ? c.rows.length : 0
  const word = (n: number) => WORDS[n] ?? String(n)
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
  const exclusions = c ? missesById(c, 'cmc20', CMC20_OMISSIONS) : []
  const windows = c ? c.intraday.windows.filter((w) => w.kind === 'rebalance' || w.kind === 'control') : []

  return (
    <section className="hero conformance" id="conformance" aria-labelledby="conformance-title" ref={root}>
      <div className="kicker micro">
        <span>04</span>
        <span id="conformance-title">Does it follow its own rules</span>
      </div>

      {error && <p className="small">{error}</p>}
      {!c || !bounds ? (
        <div className="small" style={{ minHeight: 420 }}>
          {wanted ? 'Loading the rule checks…' : ' '}
        </div>
      ) : (
        <>
          <div className="statement">
            <h2 className="display sm">
              {cap(word(c.pass_count))} of {word(total)} rules pass outright.
            </h2>
            <p className="lead">
              Each rule CoinMarketCap states about CMC100 and CMC20 is run as a check against its own data, and graded
              with the number behind it: <strong>{c.pass_count} pass</strong>,{' '}
              <strong className="c-price">{c.partial_count} partial</strong>,{' '}
              <strong className="c-residual">{c.mismatch_count} mismatch</strong>. A partial is a rule that holds with
              exceptions we can name; none is a contradiction. Where the data shows something no rule states, it is
              marked observed, never as a rule.
            </p>
          </div>

          <table className="matrix" aria-label="Methodology conformance matrix">
            <thead>
              <tr className="micro">
                <th scope="col">Rule</th>
                <th scope="col">Result</th>
                <th scope="col">The number</th>
                <th scope="col">What the data shows</th>
              </tr>
            </thead>
            <tbody>
              {c.rows.map((r) => (
                <tr key={r.id} className={`m-${r.result}`}>
                  <td className="m-rule">
                    <span className="m-name">{r.rule}</span>
                    <span className="m-doc">{r.documented}</span>
                    <span className={`m-tag t-${r.label}`}>{LABEL_TEXT[r.label] ?? r.label}</span>
                  </td>
                  <td className="m-result">
                    <span className={`chip p-${r.result}`}>
                      <span aria-hidden="true">{RESULT_GLYPH[r.result]}</span> {RESULT_LABEL[r.result]}
                    </span>
                  </td>
                  <td className="m-number">{r.value_text}</td>
                  <td className="m-obs">
                    <span>{observedText(r, bounds)}.</span>
                    <details>
                      <summary>Evidence and caveats</summary>
                      <p>
                        <strong>Evidence.</strong> {r.evidence}.
                      </p>
                      <p>
                        <strong>Graded</strong> {r.threshold}.
                      </p>
                      {r.notes.map((n) => (
                        <p key={n}>{n}</p>
                      ))}
                      {carriesEarlierClaim(r) && (
                        <p>
                          <strong>Wording.</strong> conformance.json ends this row with an earlier sentence,
                          &ldquo;{EARLIER_CLAIM.slice(2)}&rdquo;. The <a href="#boundaries">measurement below</a> bears it out
                          only in part, so this page shows the measured wording. The file is unchanged: the code that writes
                          the sentence is left unedited under the unseen-data registration.
                        </p>
                      )}
                    </details>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <More label="the names left out, which snapshot the ranking uses, and the 5-minute timing">
          <div className="chart-title">
            <div className="micro">
              CMC20 &middot; names in the rule's top 20 that the index leaves out, on each of {selectionDates(c, 'cmc20').length} rebalance dates
            </div>
          </div>
          <div ref={setStripEl}>
            {stripW > 0 && <ExclusionStrip all={selectionDates(c, 'cmc20')} rows={exclusions} width={stripW} />}
          </div>
          <p className="small budget-caption">
            {rowById(c, 'selection_cmc20').notes[0]} <strong>Observed, not a stated rule.</strong>
          </p>

          <Boundaries data={bounds} />

          <h3 className="sub-head">Which snapshot the ranking is taken from</h3>
          <div className="caveats">
            <p>
              The selection above ranks on the snapshot stamped 00:00 UTC on the rebalance date (the listing dated the day
              before). That is the reference instant of CoinMarketCap&rsquo;s methodology: the monthly rebalance is at 12:00 AM
              UTC on the first day of the month, and the month-end level uses data as of that instant. The methodology does
              not separately say which snapshot the ranking is taken from, so a snapshot one day later is shown here as a
              disclosed comparison, not a best-of. Over all {selectionDates(c, 'cmc100').length} rebalances CMC100 matches{' '}
              {plain(rowById(c, 'selection_cmc100').numerator ?? 0, 2)} of 100 names at the reference instant and{' '}
              {plain(comparisonSelection(c, 'cmc100').mean_matched, 2)} a day later; CMC20 matches{' '}
              {plain(rowById(c, 'selection_cmc20').numerator ?? 0, 2)} of 20 and{' '}
              {plain(comparisonSelection(c, 'cmc20').mean_matched, 2)}.
            </p>
            <p>
              By period, the day-later snapshot fits CMC100&rsquo;s early rebalances marginally better and the reference instant
              fits its recent ones better; for CMC20 the day-later snapshot is marginally better early and the two tie from
              mid-2025. <strong>This is reported, not resolved</strong>: it is not attributed to anything on
              CoinMarketCap&rsquo;s side, and the recent tighter fit coincides in time with the CMC20 launch (1 September
              2025) without any cause being asserted.
            </p>
          </div>
          <div className="day-table-wrap">
            <table className="day-table pairing-table" aria-label="Names matched by period under each pairing">
              <thead>
                <tr className="micro">
                  <th scope="col">Index and period</th>
                  <th scope="col">Rebalances</th>
                  <th scope="col">Reference instant</th>
                  <th scope="col">A day later</th>
                  <th scope="col">Better</th>
                </tr>
              </thead>
              <tbody>
                {(['cmc100', 'cmc20'] as const).flatMap((code) =>
                  periodsFor(c, code).map((p) => (
                    <tr key={`${code}-${p.label}`}>
                      <td>
                        {code === 'cmc100' ? 'CMC100' : 'CMC20'} &middot; {p.label}
                      </td>
                      <td>{p.n}</td>
                      <td className="strong">{plain(p.mean_primary, 2)}</td>
                      <td>{plain(p.mean_comparison, 2)}</td>
                      <td>
                        {p.primary_better} instant &middot; {p.comparison_better} later &middot; {p.equal} equal
                      </td>
                    </tr>
                  )),
                )}
              </tbody>
            </table>
          </div>

          <div className="chart-title">
            <div className="micro">
              The 5-minute rows around 00:00 UTC &middot; filled where the published constituents change
            </div>
          </div>
          <div ref={setTimeEl}>{timeW > 0 && <TimingStrip windows={windows} width={timeW} />}</div>
          <p className="small budget-caption">
            Fetched from CoinMarketCap&rsquo;s public routes with no key: {c.intraday.cost.responses_ok} responses,{' '}
            {c.intraday.cost.credits_reported} credits reported. The last four month starts and one ordinary midnight, both
            indices.
          </p>
          </More>
        </>
      )}
    </section>
  )
}
