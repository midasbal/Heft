import type { DayAttribution, IndexAttribution, Unpriced } from '../generated/heft-export'

/** One constituent on one day, with its relative contribution split into price and supply. */
export interface DayRow {
  assetId: number
  symbol: string
  weight: number // percent, prior-day published weight
  priceReturn: number | null // fraction
  supplyChange: number | null // fraction
  contribution: number // fraction of index (weight x market-cap growth)
  relative: number // weight x (asset growth - index return)
  /** supply part of the contribution: weight x (market-cap growth - price return) */
  supply: number | null
  /** price part of the relative contribution: weight x (price return - index return) */
  price: number | null
  /** index in the day's column arrays, so a row can be traced back to its raw inputs */
  at: number
}

export interface DayModel {
  date: string
  publishedReturn: number | null
  reconstructedReturn: number | null
  rows: DayRow[]
  tail: DayAttribution['tail']
  unpriced: Unpriced[]
  /** sums over shown rows plus the pooled tail */
  sumContribution: number
  sumRelative: number
  priceTotal: number
  supplyTotal: number
  /** published minus reconstructed return, fraction */
  residual: number | null
  raw: DayAttribution
}

const BP = 1e4
export const toBp = (x: number): number => x * BP

export function dayModel(attr: IndexAttribution, date: string): DayModel | null {
  const d = attr.days[date]
  if (!d) return null
  const rows: DayRow[] = d.asset_id.map((assetId, at) => {
    const supply = d.supply_component[at]
    return {
      assetId,
      symbol: attr.assets[String(assetId)]?.symbol ?? String(assetId),
      weight: d.weight[at],
      priceReturn: d.price_return[at],
      supplyChange: d.supply_change[at],
      contribution: d.contribution[at],
      relative: d.relative[at],
      supply,
      price: supply == null ? null : d.relative[at] - supply,
      at,
    }
  })
  const sum = (f: (r: DayRow) => number | null): number => rows.reduce((s, r) => s + (f(r) ?? 0), 0)
  const priceComponentTotal = d.price_component.reduce<number>((s, v) => s + (v ?? 0), 0)
  const supplyComponentTotal = d.supply_component.reduce<number>((s, v) => s + (v ?? 0), 0)
  return {
    date,
    publishedReturn: d.published_return,
    reconstructedReturn: d.reconstructed_return,
    rows,
    tail: d.tail,
    unpriced: d.unpriced,
    sumContribution: sum((r) => r.contribution) + d.tail.contribution,
    sumRelative: sum((r) => r.relative) + d.tail.relative,
    priceTotal: priceComponentTotal + d.tail.price_component,
    supplyTotal: supplyComponentTotal + d.tail.supply_component,
    residual:
      d.published_return == null || d.reconstructed_return == null
        ? null
        : d.published_return - d.reconstructed_return,
    raw: d,
  }
}

/** Relative-contribution dispersion for a day: sum of |relative| over the shown names, in bp. */
export function dispersion(attr: IndexAttribution): { date: string; bp: number; lead: string }[] {
  return Object.keys(attr.days)
    .sort()
    .map((date) => {
      const d = attr.days[date]
      let total = 0
      let best = 0
      let lead = ''
      d.relative.forEach((v, i) => {
        total += Math.abs(v)
        if (Math.abs(v) > best) {
          best = Math.abs(v)
          lead = attr.assets[String(d.asset_id[i])]?.symbol ?? String(d.asset_id[i])
        }
      })
      return { date, bp: toBp(total), lead }
    })
}

export function topDays<T extends { bp: number }>(days: T[], n: number): T[] {
  return [...days].sort((a, b) => b.bp - a.bp).slice(0, n)
}

/** Rows to chart: the strongest pushers and draggers by relative contribution. */
export function movers(rows: DayRow[], each: number): { up: DayRow[]; down: DayRow[]; hidden: number } {
  const sorted = [...rows].sort((a, b) => b.relative - a.relative)
  const up = sorted.filter((r) => r.relative > 0).slice(0, each)
  // the most negative `each` names, kept in descending order so the list reads top to bottom
  const down = sorted.filter((r) => r.relative < 0).slice(-each)
  const shown = new Set([...up, ...down].map((r) => r.assetId))
  return { up, down, hidden: rows.filter((r) => !shown.has(r.assetId)).length }
}
