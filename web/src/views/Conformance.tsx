import { useEffect, useRef, useState } from 'react'
import { ExclusionStrip, TimingStrip } from '../charts/ConformanceCharts'
import { loadConformance } from '../data'
import type { Conformance as ConformanceData } from '../generated/heft-export'
import { LABEL_TEXT, RESULT_GLYPH, RESULT_LABEL, missesBySymbol, rowById, selectionDates } from '../lib/conformance'
import { useElementWidth } from '../lib/hooks'

const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve']

export function Conformance() {
  const [c, setC] = useState<ConformanceData | null>(null)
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
    if (wanted) loadConformance().then(setC).catch((e: Error) => setError(e.message))
  }, [wanted])

  const total = c ? c.rows.length : 0
  const word = (n: number) => WORDS[n] ?? String(n)
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
  const exclusions = c ? missesBySymbol(c, 'cmc20', ['LEO', 'XMR']) : []
  const windows = c ? c.intraday.windows.filter((w) => w.kind === 'rebalance' || w.kind === 'control') : []

  return (
    <section className="hero conformance" id="conformance" aria-labelledby="conformance-title" ref={root}>
      <div className="kicker micro">
        <span>04</span>
        <span id="conformance-title">Does it follow its own rules</span>
      </div>

      {error && <p className="small">{error}</p>}
      {!c ? (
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
                    <span className={`pill p-${r.result}`}>
                      <span aria-hidden="true">{RESULT_GLYPH[r.result]}</span> {RESULT_LABEL[r.result]}
                    </span>
                  </td>
                  <td className="m-number">{r.value_text}</td>
                  <td className="m-obs">
                    <span>{r.observed}.</span>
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
                    </details>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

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
        </>
      )}
    </section>
  )
}
