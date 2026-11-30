import type { Boundaries, ConformanceRow } from '../generated/heft-export'

/** Selectors and wording for the selection boundaries in section 04. Its figures are fields of
 *  boundaries.json, which both verifiers recalculate. */

type BoundarySet = Boundaries['sets'][number]
type Miss = BoundarySet['misses'][number]

export const boundarySet = (b: Boundaries, code: string, rule = 'replica', variant = 'pure'): BoundarySet => {
  const s = b.sets.find((x) => x.index_code === code && x.rule === rule && x.variant === variant)
  if (!s) throw new Error(`boundaries.json has no set ${code} ${rule} ${variant}`)
  return s
}

export const VERDICT_TEXT: Record<string, string> = { supported: 'supported', partly_supported: 'partly supported', not_supported: 'not supported' }
export const REASON_TEXT: Record<string, string> = {
  excluded_tag: 'carries an excluded tag',
  listing_gap: 'not in the stored listing',
  no_market_cap: 'no market cap in our data that day, so the replica passes over it',
  tag_change: 'its excluded-tag status changes between listings',
  short_published_basket: 'the published index is short of its full size',
  observed_exclusion: 'observed exclusion (section 06, with CMC20 selected); CoinMarketCap does not state why it leaves this name out',
  unexplained: 'unexplained',
}

/** The sentence conformance.json ends the CMC100 selection row with. The measurement does not bear it out as
 *  written, and the file keeps it: the code that writes it is left unedited under the unseen-data
 *  registration. The page shows the measured wording instead, and says so. */
export const EARLIER_CLAIM = '; the misses are boundary names near rank 100'

export const carriesEarlierClaim = (row: ConformanceRow): boolean => row.id === 'selection_cmc100' && row.observed.endsWith(EARLIER_CLAIM)

/** What a rule's row shows as observed. The CMC100 row is about the rule audit, so its figures are that rule's. */
export function observedText(row: ConformanceRow, b: Boundaries): string {
  if (!carriesEarlierClaim(row)) return row.observed
  const main = boundarySet(b, 'cmc100', 'audit').summary.bands[0]!
  const most = main.within * 2 > main.misses
  const head = most ? 'most misses of this row’s rule are near the cutoff, not all' : 'the misses of this row’s rule are not mainly near the cutoff'
  const own = boundarySet(b, 'cmc100').summary.bands[0]!
  return `${row.observed.slice(0, -EARLIER_CLAIM.length)}; ${head}: ${main.within} of ${main.misses} are within ${main.band} places of it (the replica measured below uses a different rule and has its own count, ${own.within} of ${own.misses})`
}

export interface OutsideGroup {
  assetId: number
  symbol: string
  direction: string
  reasons: string[]
  misses: Miss[]
}

/** The misses outside the deciding band, one row per name and direction, most frequent first. */
export function outsideGroups(s: BoundarySet): OutsideGroup[] {
  const groups = new Map<string, OutsideGroup>()
  for (const m of s.misses) {
    if (m.inside) continue
    const key = `${m.asset_id} ${m.direction}`
    const g = groups.get(key) ?? { assetId: m.asset_id, symbol: m.symbol ?? `asset ${m.asset_id}`, direction: m.direction, reasons: [], misses: [] }
    if (!g.reasons.includes(m.reason)) g.reasons.push(m.reason)
    g.misses.push(m)
    groups.set(key, g)
  }
  return [...groups.values()].sort((a, b) => b.misses.length - a.misses.length || a.symbol.localeCompare(b.symbol))
}

export const spread = (values: number[], show: (v: number) => string): string => {
  const lo = Math.min(...values)
  const hi = Math.max(...values)
  return lo === hi ? show(lo) : `${show(lo)} to ${show(hi)}`
}
