import { useState } from 'react'
import type { DayAttribution, Provenance as Prov } from '../generated/heft-export'
import type { DayModel, DayRow } from '../lib/day'
import { bp as fmtBp, dateLong, pct, plain } from '../lib/format'
import {
  type DaySources,
  type Ref,
  daySources,
  indexFieldPath,
  indexResponseFor,
  previousDate,
  priceFieldPath,
  priceResponseFor,
  shortHash,
} from '../lib/provenance'

/** One archived CMC response, by reference only: no body is published anywhere. */
export function RefCard({ r, role }: { r: Ref; role?: string }) {
  const { ref } = r
  const params = JSON.parse(ref.params_json) as Record<string, unknown>
  return (
    <div className="ref-card">
      <div className="ref-head">
        <span className="micro">{role ?? 'Archived response'}</span>
        <span className="ref-id">#{r.id}</span>
      </div>
      <div className="ref-endpoint">{ref.endpoint}</div>
      <dl className="ref-grid">
        <dt>Params hash</dt>
        <dd className="mono" title={ref.params_hash}>{ref.params_hash}</dd>
        <dt>Body sha256</dt>
        <dd className="mono" title={ref.sha256}>{ref.sha256}</dd>
        <dt>Fetched</dt>
        <dd>{ref.fetched_at.replace('T', ' ').slice(0, 19)} UTC</dd>
        <dt>HTTP status</dt>
        <dd>{ref.http_status}</dd>
        <dt>Credits</dt>
        <dd>{ref.credit_count}</dd>
      </dl>
      <details>
        <summary className="small">Request params</summary>
        <pre className="params">{JSON.stringify(params, null, 2)}</pre>
      </details>
    </div>
  )
}

/** All the archived responses behind one day. */
export function DaySourcesPanel({ prov, code, date }: { prov: Prov; code: string; date: string }) {
  const src = daySources(prov, code, date)
  if (!src) return <p className="small">No provenance entry for this day.</p>
  return (
    <div className="sources">
      <p className="small">
        This day&rsquo;s inputs come from {src.index.length + src.prices.length} archived CoinMarketCap responses:
        the index history (weights and levels for the day before and the day itself) and the daily quote history
        for its constituents. Shown are references and extracted fields only. The response bodies are not
        published; the sha256 is of the body as it was received. The day&rsquo;s other figures are calculated from the
        inputs.
      </p>
      <div className="ref-columns">
        <div>
          <div className="micro">Index history</div>
          {src.index.map((r) => (
            <RefCard key={r.id} r={r} role="Weights and levels" />
          ))}
        </div>
        <div>
          <div className="micro">Constituent quotes</div>
          {src.prices.map((r) => (
            <RefCard key={r.id} r={r} role="Prices, market caps, supply" />
          ))}
        </div>
      </div>
    </div>
  )
}

interface Step {
  label: string
  value: string
  path: string
  source: Ref | null
}

function stepsFor(
  raw: DayAttribution,
  row: DayRow,
  date: string,
  prev: string,
  src: DaySources,
): Step[] {
  const i = row.at
  const a = row.assetId
  const px = (d: string, field: string, value: number | null, fmt: (v: number) => string): Step => ({
    label: `${field.replace('_', ' ')} on ${d}`,
    value: value == null ? 'missing' : fmt(value),
    path: priceFieldPath(a, d, field),
    source: priceResponseFor(src, a, d),
  })
  const num = (v: number) => v.toLocaleString('en-GB', { maximumSignificantDigits: 10 })
  return [
    {
      label: `weight on ${prev}`,
      value: `${plain(row.weight, 2)}%`,
      path: indexFieldPath(prev, a, 'weight'),
      source: indexResponseFor(src, prev),
    },
    px(prev, 'market_cap', raw.mcap_prev[i], num),
    px(date, 'market_cap', raw.mcap_now[i], num),
    px(prev, 'price', raw.price_prev[i], num),
    px(date, 'price', raw.price_now[i], num),
    px(prev, 'circulating_supply', raw.supply_prev[i], num),
    px(date, 'circulating_supply', raw.supply_now[i], num),
  ]
}

/** Show-your-work for one constituent: input fields, where each came from, and the recomputation. */
export function TracePanel({
  prov,
  code,
  model,
  dates,
  row,
  label,
  onClose,
}: {
  prov: Prov
  code: string
  model: DayModel
  dates: string[]
  row: DayRow
  label: string
  onClose: () => void
}) {
  const [open, setOpen] = useState<string | null>(null)
  const prev = previousDate(dates, model.date)
  const src = daySources(prov, code, model.date)
  if (!prev || !src) return null
  const i = row.at
  const raw = model.raw
  const mc0 = raw.mcap_prev[i]
  const mc1 = raw.mcap_now[i]
  const growth = mc0 != null && mc1 != null ? mc1 / mc0 - 1 : null
  const idxRet = model.reconstructedReturn
  const contribution = growth == null ? null : (row.weight / 100) * growth
  const relative = growth == null || idxRet == null ? null : (row.weight / 100) * (growth - idxRet)
  const steps = stepsFor(raw, row, model.date, prev, src)
  const bpv = (v: number | null) => (v == null ? 'n/a' : fmtBp(v * 1e4, 2))
  return (
    <section className="detail trace" aria-live="polite">
      <div className="detail-head">
        <div>
          <div className="micro">Show the work</div>
          <h3>
            {row.symbol} &middot; {dateLong(model.date)}
          </h3>
        </div>
        <button className="link-button" onClick={onClose}>
          Close
        </button>
      </div>
      <p>
        Each input in the table below is read from an archived CoinMarketCap response: select a source to see which one.
        The figures under &ldquo;Recomputed by hand&rdquo; are calculated from the inputs, not read from a response.
      </p>
      <table className="trace-table">
        <thead>
          <tr className="micro">
            <th scope="col">Input</th>
            <th scope="col">Value</th>
            <th scope="col">Field in the response</th>
            <th scope="col">Response</th>
          </tr>
        </thead>
        <tbody>
          {steps.map((s) => (
            <tr key={s.label}>
              <td>{s.label}</td>
              <td className="num">{s.value}</td>
              <td className="mono small">{s.path}</td>
              <td>
                {s.source ? (
                  <button className="link-button" onClick={() => setOpen(open === s.label ? null : s.label)}>
                    #{s.source.id} &middot; {shortHash(s.source.ref.sha256)}
                  </button>
                ) : (
                  <span className="small">not resolved</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {steps.map((s) =>
        open === s.label && s.source ? <RefCard key={s.label} r={s.source} role={s.label} /> : null,
      )}
      <div className="recompute">
        <div className="micro">Recomputed by hand</div>
        <table className="trace-table">
          <tbody>
            <tr>
              <td>Market-cap growth = market_cap(t) / market_cap(t&minus;1) &minus; 1</td>
              <td className="num">{growth == null ? 'n/a' : pct(growth * 100, 3)}</td>
              <td className="small">published as {row.priceReturn == null ? 'n/a' : `price ${pct(row.priceReturn * 100, 3)}`}, supply {row.supplyChange == null ? 'n/a' : pct(row.supplyChange * 100, 3)}</td>
            </tr>
            <tr>
              <td>Contribution = weight &times; growth</td>
              <td className="num">{bpv(contribution)}</td>
              <td className="small">exported {bpv(row.contribution)} {check(contribution, row.contribution)}</td>
            </tr>
            <tr>
              <td>Relative = weight &times; (growth &minus; rebuilt index return)</td>
              <td className="num">{bpv(relative)}</td>
              <td className="small">exported {bpv(row.relative)} {check(relative, row.relative)}</td>
            </tr>
          </tbody>
        </table>
        <p className="small">
          {label} &middot; the rebuilt index return for {dateLong(model.date)} is {idxRet == null ? 'n/a' : pct(idxRet * 100, 3)} (sum of every
          constituent&rsquo;s contribution).
        </p>
      </div>
    </section>
  )
}

function check(a: number | null, b: number): string {
  if (a == null) return ''
  return Math.abs(a - b) <= 1e-9 + 1e-6 * Math.abs(b) ? '✓ matches' : '✗ differs'
}
