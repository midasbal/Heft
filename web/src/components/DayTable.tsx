import { useMemo, useState } from 'react'
import type { Unpriced } from '../generated/heft-export'
import { type DayModel, type DayRow, toBp } from '../lib/day'
import { bp, pct, plain } from '../lib/format'

type Key = 'relative' | 'contribution' | 'weight' | 'supply' | 'priceReturn'

const COLUMNS: { key: Key; label: string }[] = [
  { key: 'weight', label: 'Weight' },
  { key: 'priceReturn', label: 'Price move' },
  { key: 'contribution', label: 'Raw' },
  { key: 'relative', label: 'Relative' },
  { key: 'supply', label: 'of which supply' },
]

const value = (r: DayRow, k: Key): number => (k === 'priceReturn' ? (r.priceReturn ?? 0) : (r[k] ?? 0))

export function DayTable({
  model,
  recurring,
  selected,
  onSelect,
}: {
  model: DayModel
  recurring: Set<number>
  selected: number | null
  onSelect: (assetId: number) => void
}) {
  const [key, setKey] = useState<Key>('relative')
  const [all, setAll] = useState(false)
  const rows = useMemo(
    () =>
      [...model.rows].sort((a, b) =>
        key === 'weight' ? value(b, key) - value(a, key) : Math.abs(value(b, key)) - Math.abs(value(a, key)),
      ),
    [model.rows, key],
  )
  const shown = all ? rows : rows.slice(0, 14)
  const unpricedWeight = model.unpriced.reduce((s, u) => s + u.weight_pct, 0)
  return (
    <>
    <p className="scroll-hint small" aria-hidden="true">Swipe sideways to see every column.</p>
      <div className="day-table-wrap">
      <table className="day-table">
        <thead>
          <tr className="micro">
            <th scope="col">Name</th>
            {COLUMNS.map((c) => (
              <th key={c.key} scope="col" aria-sort={key === c.key ? 'descending' : 'none'}>
                <button onClick={() => setKey(c.key)} className={key === c.key ? 'on' : ''}>
                  {c.label}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {shown.map((r) => (
            <tr key={r.assetId} className={selected === r.assetId ? 'selected' : ''}>
              <td>
                <button className="link-button" onClick={() => onSelect(r.assetId)} title="Show the work">
                  {r.symbol}
                </button>
                {recurring.has(r.assetId) && <span className="tag">recurring story</span>}
              </td>
              <td>{plain(r.weight, 2)}%</td>
              <td className="c-price">{r.priceReturn == null ? 'n/a' : pct(r.priceReturn * 100, 2)}</td>
              <td>{bp(toBp(r.contribution), 1)}</td>
              <td className="strong">{bp(toBp(r.relative), 1)}</td>
              <td className="c-supply">
                {r.supply == null ? 'n/a' : Math.abs(toBp(r.supply)) < 0.05 ? '0.0 bp' : bp(toBp(r.supply), 1)}
                {r.supplyChange != null && Math.abs(r.supplyChange) > 0.0005 && (
                  <span className="sub-val"> ({pct(r.supplyChange * 100, 2)} supply)</span>
                )}
              </td>
            </tr>
          ))}
          <tr className="pool">
            <td>
              {model.tail.n} names below {plain(0.05, 2)}% weight
              <span className="sub-val"> pooled</span>
            </td>
            <td>{plain(model.tail.weight, 2)}%</td>
            <td />
            <td>{bp(toBp(model.tail.contribution), 1)}</td>
            <td>{bp(toBp(model.tail.relative), 1)}</td>
            <td className="c-supply">{bp(toBp(model.tail.supply_component), 1)}</td>
          </tr>
          {model.unpriced.map((u) => (
            <UnpricedRow key={u.asset_id} u={u} />
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td>All constituents</td>
            <td />
            <td />
            <td className="strong">{bp(toBp(model.sumContribution), 1)}</td>
            <td className="strong">{bp(toBp(model.sumRelative), 1)}</td>
            <td className="c-supply">{bp(toBp(model.supplyTotal), 1)}</td>
          </tr>
        </tfoot>
      </table>
      <div className="table-foot small">
        {rows.length > 14 && (
          <button className="link-button" onClick={() => setAll(!all)}>
            {all ? 'Show fewer' : `Show all ${rows.length} names above the weight threshold`}
          </button>
        )}
        <span>
          Raw contributions sum to the rebuilt index move ({bp(toBp(model.reconstructedReturn ?? 0), 1)}). Relative
          contributions sum to about zero by construction
          {unpricedWeight > 0 ? `, less the ${plain(unpricedWeight, 2)}% of weight that could not be priced` : ''}.
        </span>
      </div>
    </div>
    </>
  )
}

function UnpricedRow({ u }: { u: Unpriced }) {
  return (
    <tr className="unpriced">
      <td>
        {u.symbol ?? `Asset ${u.asset_id}`}
        <span className="tag">unpriced, excluded</span>
      </td>
      <td>{plain(u.weight_pct, 2)}%</td>
      <td colSpan={4} className="small">
        No price or market cap for this day{u.name ? '' : ' (and CoinMarketCap returns no name for it)'}. It is left out
        of every figure and never given a number.
      </td>
    </tr>
  )
}
