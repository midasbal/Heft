import type { IndexSeries, MethodSeries } from '../generated/heft-export'

export type Layer = 'price' | 'supply' | 'exact'

export interface LayerInfo {
  id: Layer
  method: string
  label: string
  blurb: string
}

// Method keys are the engine's reconciliation method names (see heft-notes/06).
export const LAYERS: LayerInfo[] = [
  {
    id: 'price',
    method: 'price_basis_published',
    label: 'Price only',
    blurb: 'Constituent price returns on the published weights. Ignores circulating-supply changes.',
  },
  {
    id: 'supply',
    method: 'mcap_basis_published',
    label: '+ Supply',
    blurb: 'Market-cap growth on the published weights: price and circulating supply together.',
  },
  {
    id: 'exact',
    method: 'mcap_basis_exact',
    label: '+ Exact weights',
    blurb: 'As above, with weights computed from CoinMarketCap’s market caps instead of the published ones, which are rounded to two decimals and do not always match within that rounding.',
  },
]

export const layerInfo = (id: Layer): LayerInfo => LAYERS.find((l) => l.id === id)!

export function methodOf(series: IndexSeries, layer: Layer): MethodSeries {
  const m = series.methods[layerInfo(layer).method]
  if (!m) throw new Error(`series has no method ${layerInfo(layer).method}`)
  return m
}

/** Index of the date nearest to `ms` (UTC milliseconds), by binary search over sorted dates. */
export function nearestIndex(times: number[], ms: number): number {
  let lo = 0
  let hi = times.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (times[mid] < ms) lo = mid
    else hi = mid
  }
  return Math.abs(times[lo] - ms) <= Math.abs(times[hi] - ms) ? lo : hi
}

export const toTime = (iso: string): number => Date.parse(`${iso.slice(0, 10)}T00:00:00Z`)

/** Position of an ISO date in the series (exact match), or -1. */
export const indexOfDate = (series: IndexSeries, iso: string): number => series.dates.indexOf(iso)
