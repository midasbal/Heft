import type { RebalanceMarker, SupplyEventRow } from '../../../contract/heft-export'

/** An asset that produces so many events it is one recurring story, not a list of markers. */
export interface RecurringStory {
  assetId: number
  symbol: string
  count: number
  first: string
  last: string
  netBp: number
  meanAbsBp: number
  medianAbsSupplyPct: number
  events: SupplyEventRow[]
}

export interface SplitEvents {
  notable: SupplyEventRow[]
  recurring: RecurringStory[]
}

/** Assets with at least this many events in an index are treated as a recurring story. */
export const RECURRING_MIN_EVENTS = 10

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

/**
 * Split an index's supply events into one-off notable events and recurring stories.
 * Data-driven: nothing here names an asset.
 */
export function splitEvents(events: SupplyEventRow[], indexCode: string): SplitEvents {
  const mine = events.filter((e) => e.index_code === indexCode)
  const byAsset = new Map<number, SupplyEventRow[]>()
  for (const e of mine) byAsset.set(e.asset_id, [...(byAsset.get(e.asset_id) ?? []), e])
  const recurringIds = new Set<number>()
  const recurring: RecurringStory[] = []
  for (const [assetId, rows] of byAsset) {
    if (rows.length < RECURRING_MIN_EVENTS) continue
    recurringIds.add(assetId)
    const sorted = [...rows].sort((a, b) => a.as_of_date.localeCompare(b.as_of_date))
    recurring.push({
      assetId,
      symbol: sorted[0].symbol ?? String(assetId),
      count: rows.length,
      first: sorted[0].as_of_date,
      last: sorted[sorted.length - 1].as_of_date,
      netBp: rows.reduce((s, r) => s + r.modelled_bp, 0),
      meanAbsBp: rows.reduce((s, r) => s + Math.abs(r.modelled_bp), 0) / rows.length,
      medianAbsSupplyPct: median(rows.map((r) => Math.abs(r.supply_change_pct))),
      events: sorted,
    })
  }
  recurring.sort((a, b) => b.count - a.count)
  const notable = mine
    .filter((e) => !recurringIds.has(e.asset_id))
    .sort((a, b) => a.as_of_date.localeCompare(b.as_of_date))
  return { notable, recurring }
}

export const eventKey = (e: SupplyEventRow): string => `${e.index_code}:${e.as_of_date}:${e.asset_id}`
export const rebalanceKey = (r: RebalanceMarker): string => `${r.index_code}:${r.effective_date}`

export type Selection =
  | { type: 'event'; key: string }
  | { type: 'rebalance'; key: string }
  | { type: 'story'; assetId: number }
