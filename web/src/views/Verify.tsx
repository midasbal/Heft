import { useEffect, useRef, useState } from 'react'
import type { Manifest } from '../generated/heft-export'
import { listNames } from '../lib/ablation'
import type { CheckResult } from '../verify/checks'
import { CHECK_PHRASES } from '../verify/list'
import type { FromWorker } from '../verify/worker'

interface Row {
  id: string
  title: string
  how: string
  state: 'running' | 'done'
  result?: CheckResult
  ms?: number
}

const ICON: Record<string, string> = { pass: '✓', fail: '✕', skip: '–' }

export function Verify({ manifest }: { manifest: Manifest }) {
  const megabytes = (Object.values(manifest.files).reduce((s, f) => s + (f?.bytes ?? 0), 0) / 1e6).toFixed(1)
  const [rows, setRows] = useState<Row[]>([])
  const [phase, setPhase] = useState<'idle' | 'downloading' | 'running' | 'done' | 'error'>('idle')
  const [download, setDownload] = useState<{ name: string; done: number; total: number } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [total, setTotal] = useState<number | null>(null)
  const [hashing, setHashing] = useState(true)
  const worker = useRef<Worker | null>(null)

  useEffect(() => () => worker.current?.terminate(), [])

  const run = () => {
    worker.current?.terminate()
    setRows([])
    setError(null)
    setTotal(null)
    setPhase('downloading')
    const w = new Worker(new URL('../verify/worker.ts', import.meta.url), { type: 'module' })
    worker.current = w
    w.onmessage = (e: MessageEvent<FromWorker>) => {
      const m = e.data
      if (m.type === 'download') setDownload({ name: m.name, done: m.done, total: m.total })
      else if (m.type === 'start') {
        setPhase('running')
        setRows((r) => [...r, { id: m.id, title: m.title, how: m.how, state: 'running' }])
      } else if (m.type === 'result') {
        setRows((r) => r.map((x) => (x.id === m.result.id ? { ...x, state: 'done', result: m.result, ms: m.ms } : x)))
      } else if (m.type === 'done') {
        setPhase('done')
        setTotal(m.ms)
        setHashing(m.hashing)
        w.terminate()
      } else if (m.type === 'error') {
        setPhase('error')
        setError(m.message)
        w.terminate()
      }
    }
    w.onerror = (e) => {
      setPhase('error')
      setError(e.message || 'The worker failed to start.')
    }
    w.postMessage({ type: 'run', dataBase: new URL(`${import.meta.env.BASE_URL}data/`, document.baseURI).href })
  }

  const busy = phase === 'downloading' || phase === 'running'
  const finished = rows.filter((r) => r.state === 'done')
  const passed = finished.filter((r) => r.result?.status === 'pass').length
  const failed = finished.filter((r) => r.result?.status === 'fail').length
  const skipped = finished.filter((r) => r.result?.status === 'skip').length
  const numbers = finished.reduce((s, r) => s + (r.result?.comparisons.length ?? 0), 0)

  return (
    <section className="hero verify" id="verify" aria-labelledby="verify-title">
      <div className="kicker micro">
        <span>05</span>
        <span id="verify-title">Check it yourself</span>
      </div>

      <div className="statement">
        <h2 className="display sm">Don&rsquo;t take the numbers on trust.</h2>
        <p className="lead">
          Press the button and your browser downloads the export and runs {CHECK_PHRASES.length} checks in a background
          thread, covering {listNames(CHECK_PHRASES.map((c) => c.phrase))}. Where a figure is recomputed, the stored
          number appears beside the new one.
        </p>
      </div>

      <aside className="limit" role="note" aria-label="What this check does and cannot show">
        <div className="micro">What this checks, and what it cannot show</div>
        <p>
          <strong>It checks that the export is internally consistent:</strong> its files agree with each other, and many
          of their figures are recalculated from other exported numbers, judged by limits the checks hold themselves.
          Some values are covered only by the file hashes. <strong>It cannot show that the exported levels were produced
          correctly from the raw inputs, and it is not independent verification.</strong> A browser cannot call
          CoinMarketCap&rsquo;s API (CORS blocks it, and a key could not be kept private on a public page), so nothing
          here is compared with CoinMarketCap itself. If the market data CoinMarketCap served had been wrong, every check
          on this page would still pass.
        </p>
        <p>
          Going further takes the inputs. In a fresh clone, <code>heft verify</code> rebuilds an 11-day real-data excerpt;
          with the local archive, which is not in the repository, it also rebuilds every table and exported file from the
          stored responses. <code>heft refetch</code> (with a key) fetches the inputs again and <code>heft compare</code> (no key)
          compares their values. <code>heft verify --keyless</code> re-fetches CoinMarketCap&rsquo;s public routes and
          re-derives both indices from fresh data, with no key. The CI badge on the repository&rsquo;s README shows the
          offline checks that need no archive passing on every push.
        </p>
      </aside>

      <div className="verify-controls">
        <button className="run-button" onClick={run} disabled={busy}>
          {phase === 'idle' ? 'Run the checks' : busy ? 'Running…' : 'Run them again'}
        </button>
        <span className="small">
          Downloads about {megabytes} MB from this site (your browser may already have most of it) and takes a few seconds.
          Nothing is sent anywhere.
        </span>
      </div>

      {phase === 'downloading' && download && (
        <p className="small verify-progress" aria-live="polite">
          Downloading {download.name} &middot; {download.done} of {download.total} files
        </p>
      )}
      {error && (
        <p className="small verify-error" role="alert">
          The checks could not run: {error}
        </p>
      )}

      <ol className="vchecks" aria-live="polite">
        {rows.map((r) => (
          <li key={r.id} className={`vcheck ${r.state === 'running' ? 'is-running' : `is-${r.result?.status}`}`}>
            <div className="vhead">
              <span className="vicon" aria-hidden="true">
                {r.state === 'running' ? <span className="spinner" /> : ICON[r.result?.status ?? 'skip']}
              </span>
              <span className="vtitle">{r.title}</span>
              <span className="vstatus micro">
                {r.state === 'running' ? 'running' : r.result?.status}
                {r.ms != null && r.state === 'done' && <span className="vms"> &middot; {r.ms < 10 ? '<10' : Math.round(r.ms)} ms</span>}
              </span>
            </div>
            <p className="small vsummary">{r.state === 'running' ? r.how : r.result?.summary}</p>
            {r.state === 'done' && r.result && r.result.comparisons.length > 0 && (
              <div className="vtable-wrap">
                <table className="vtable">
                  <thead>
                    <tr className="micro">
                      <th scope="col">What</th>
                      <th scope="col">Recomputed now</th>
                      <th scope="col">Stored in the export</th>
                      <th scope="col" aria-label="Match" />
                    </tr>
                  </thead>
                  <tbody>
                    {r.result.comparisons.map((c) => (
                      <tr key={c.label} className={c.match ? '' : 'mismatch'}>
                        <td>{c.label}</td>
                        <td className="num">{c.recomputed}</td>
                        <td className="num">{c.stored}</td>
                        <td className="num">{c.match ? '✓' : '✕'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {r.result && r.result.problems.length > 0 && (
              <ul className="small vproblems">
                {r.result.problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ol>

      {phase === 'done' && (
        <div className="verify-summary" role="status">
          <div className="value">
            {passed} of {finished.length} passed
            {failed > 0 && <span className="c-residual"> &middot; {failed} failed</span>}
            {skipped > 0 && <span> &middot; {skipped} skipped</span>}
          </div>
          <p className="small">
            Your browser recomputed these in {total == null ? 'a few' : (total / 1000).toFixed(1)} seconds, including{' '}
            {numbers} stored figures shown above.{!hashing && ' The file hashes were skipped: this page is not in a secure context.'}{' '}
            This is a check of the export against itself, not against CoinMarketCap: for that, run <code>heft verify</code>{' '}
            and <code>heft verify --keyless</code>.
          </p>
        </div>
      )}
    </section>
  )
}
