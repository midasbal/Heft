import type { DayAttribution, IndexAttribution, IndexSeries } from '../generated/heft-export'
import type { DayRow } from './day'

/**
 * Period attribution by Carino linking. A daily contribution c is carried into the period as
 * (k_t / K) x c, with k_t = ln(1 + P_t) / P_t for the day's published return P_t and K the same
 * factor for the period return R = prod(1 + P_t) - 1. Each day's contributions (named assets, the
 * pooled tail and the open residual) add up to P_t, so the linked parts add up to R exactly.
 * The same arithmetic as src/heft/engine/period.py; the tests hold the two to each other.
 */

export const carinoFactor = (r: number): number => (Math.abs(r) < 1e-12 ? 1 : Math.log1p(r) / r)

export interface PeriodModel {
  from: string
  to: string
  dates: string[]
  periodReturn: number
  /** one row per named asset, in the day view's row shape (weight is the average over the days it is named) */
  rows: DayRow[]
  /** days each asset is named on (above the weight threshold) */
  daysNamed: Map<number, number>
  tail: { contribution: number; relative: number; supply: number; price: number }
  /** linked (published - sum of contributions) */
  residual: number
  priceTotal: number
  supplyTotal: number
  sumContribution: number // named + tail
  sumRelative: number
}

export function periodModel(attr: IndexAttribution, dates: string[]): PeriodModel | null {
  if (dates.length === 0) return null
  const days: DayAttribution[] = dates.map((d) => attr.days[d])
  if (days.some((d) => d == null || d.published_return == null)) return null
  const returns = days.map((d) => d.published_return as number)
  const periodReturn = returns.reduce((p, r) => p * (1 + r), 1) - 1
  const bigK = carinoFactor(periodReturn)

  const acc = new Map<number, { c: number; rel: number; sup: number; w: number; n: number; price: number }>()
  const tail = { contribution: 0, relative: 0, supply: 0, price: 0 }
  let priceTotal = 0
  let supplyTotal = 0
  let residual = 0
  days.forEach((d, t) => {
    const w = carinoFactor(returns[t]) / bigK
    let named = 0
    d.asset_id.forEach((id, i) => {
      const a = acc.get(id) ?? { c: 0, rel: 0, sup: 0, w: 0, n: 0, price: 0 }
      const sup = d.supply_component[i] ?? 0
      a.c += w * d.contribution[i]
      a.rel += w * d.relative[i]
      a.sup += w * sup
      a.price += w * (d.price_component[i] ?? 0)
      a.w += d.weight[i]
      a.n += 1
      acc.set(id, a)
      priceTotal += w * (d.price_component[i] ?? 0)
      supplyTotal += w * sup
      named += d.contribution[i]
    })
    tail.contribution += w * d.tail.contribution
    tail.relative += w * d.tail.relative
    tail.supply += w * d.tail.supply_component
    tail.price += w * d.tail.price_component
    priceTotal += w * d.tail.price_component
    supplyTotal += w * d.tail.supply_component
    residual += w * (returns[t] - (named + d.tail.contribution))
  })
  const rows: DayRow[] = [...acc.entries()].map(([assetId, a]) => ({
    assetId,
    symbol: attr.assets[String(assetId)]?.symbol ?? String(assetId),
    weight: a.w / a.n,
    priceReturn: null,
    supplyChange: null,
    contribution: a.c,
    relative: a.rel,
    supply: a.sup,
    price: a.rel - a.sup, // price part of the relative contribution, as in the day view
    at: -1,
  }))
  const sumContribution = rows.reduce((s, r) => s + r.contribution, 0) + tail.contribution
  const sumRelative = rows.reduce((s, r) => s + r.relative, 0) + tail.relative
  return {
    from: dates[0],
    to: dates[dates.length - 1],
    dates,
    periodReturn,
    rows,
    daysNamed: new Map([...acc.entries()].map(([id, a]) => [id, a.n])),
    tail,
    residual,
    priceTotal,
    supplyTotal,
    sumContribution,
    sumRelative,
  }
}

/** The days behind one name's linked figure, so the figure can be traced back to single days. */
export interface Trail {
  date: string
  weight: number
  contribution: number
  relative: number
  supply: number
  factor: number // k_t / K
  linked: number // factor x contribution
}

export function trail(attr: IndexAttribution, dates: string[], assetId: number): Trail[] {
  const days = dates.map((d) => attr.days[d])
  const returns = days.map((d) => d.published_return as number)
  const bigK = carinoFactor(returns.reduce((p, r) => p * (1 + r), 1) - 1)
  const out: Trail[] = []
  days.forEach((d, t) => {
    const i = d.asset_id.indexOf(assetId)
    if (i < 0) return
    const factor = carinoFactor(returns[t]) / bigK
    out.push({
      date: dates[t],
      weight: d.weight[i],
      contribution: d.contribution[i],
      relative: d.relative[i],
      supply: d.supply_component[i] ?? 0,
      factor,
      linked: factor * d.contribution[i],
    })
  })
  return out
}

/**
 * The other definition of the same split, the hero's: published weights held fixed, rebuild the
 * index with and without circulating supply and compare the two paths' ends. Ratios of the exported
 * series levels, as in headlines.json (and recomputed from them by `heft verify`).
 */
export interface Counterfactual {
  published: number // percent
  price: number // percentage points
  supply: number
  residual: number
}

export function counterfactual(s: IndexSeries, from: string, to: string): Counterfactual | null {
  const a = s.dates.indexOf(from) - 1 // the level at the close of the day before the first day
  const b = s.dates.indexOf(to)
  if (a < 0 || b <= a) return null
  const price = s.methods.price_basis_published.level
  const rebuilt = s.methods.mcap_basis_published.level
  const pub = s.published_value
  const [p0, p1, r0, r1, v0, v1] = [price[a], price[b], rebuilt[a], rebuilt[b], pub[a], pub[b]]
  if ([p0, p1, r0, r1, v0, v1].some((v) => v == null)) return null
  const po = (p1 as number) / (p0 as number) - 1
  const rb = (r1 as number) / (r0 as number) - 1
  const pb = (v1 as number) / (v0 as number) - 1
  return { published: 100 * pb, price: 100 * po, supply: 100 * (rb - po), residual: 100 * (pb - rb) }
}

/** Days from a start to an end date, inclusive, from the list of dates with attribution. */
export function datesBetween(all: string[], from: string, to: string): string[] {
  const [lo, hi] = from <= to ? [from, to] : [to, from]
  return all.filter((d) => d >= lo && d <= hi)
}
