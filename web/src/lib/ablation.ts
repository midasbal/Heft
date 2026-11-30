import type {
  Ablation,
  AblationIndex,
  AblationReference,
  AblationRun,
  AblationStats,
  IndexSeries,
  MonthlySummary,
  Replica,
} from '../generated/heft-export'
import { plain } from './format'

/**
 * Selectors for section 07. Its figures are fields of ablation.json or replica.json, except the gap lines
 * (level / published - 1, from the exported levels) and the stablecoin share written out in the exclusions
 * footnote in views/Ablation.tsx. Words such as "closer" or "worse" are chosen from the
 * numbers, so a sentence cannot keep saying something the data stopped saying.
 */

export const indexOf = (a: Ablation, code: string): AblationIndex => {
  const ix = a.indices.find((i) => i.index_code === code)
  if (!ix) throw new Error(`ablation.json has no index ${code}`)
  return ix
}

export const runOf = (ix: AblationIndex, id: string): AblationRun => {
  const r = ix.runs.find((x) => x.id === id)
  if (!r) throw new Error(`ablation.json has no run ${id} for ${ix.index_code}`)
  return r
}

export const referenceOf = (ix: AblationIndex, id: string): AblationReference => {
  const r = ix.references.find((x) => x.id === id)
  if (!r) throw new Error(`ablation.json has no reference ${id} for ${ix.index_code}`)
  return r
}

export const statsOf = (ix: AblationIndex, id: string): AblationStats =>
  id === 'baseline' || id === 'pairing_k1' ? referenceOf(ix, id).stats : runOf(ix, id).stats

/** The two-by-two, in reading order: supply live then frozen (rows), monthly then never (columns). */
export const CELLS = [
  { id: 'baseline', supply: 'live', rebalancing: 'monthly', name: 'Full replica' },
  { id: 'no_rebalancing', supply: 'live', rebalancing: 'none', name: 'No rebalancing' },
  { id: 'freeze_supply', supply: 'frozen', rebalancing: 'monthly', name: 'Frozen supply' },
  { id: 'buy_and_hold', supply: 'frozen', rebalancing: 'none', name: 'Buy-and-hold' },
] as const

export const SUPPLY_LABEL: Record<string, string> = { live: 'Supply live', frozen: 'Supply frozen' }
export const REBALANCING_LABEL: Record<string, string> = { monthly: 'Rebalanced monthly', none: 'Never rebalanced' }

export interface Panel {
  id: string
  name: string
  supply: string
  rebalancing: string
  label: string
  stats: AblationStats
  /** 100 x (level / published - 1), per day */
  gap: number[]
}

/** The baseline's levels live in replica.json (ablation.json does not repeat them). */
export function panels(a: Ablation, rp: Replica, series: IndexSeries): Panel[] {
  const ix = indexOf(a, series.index_code)
  const shipped = rp.variants.find((v) => v.index_code === ix.index_code && v.variant === a.variant)
  if (!shipped) throw new Error(`replica.json has no ${a.variant} variant for ${ix.index_code}`)
  return CELLS.map((c) => {
    const level = c.id === 'baseline' ? shipped.level : runOf(ix, c.id).level
    const gap = level.map((l, i) => {
      const pub = series.published_value[i]
      if (pub == null) throw new Error(`no published level on ${series.dates[i]}`)
      return 100 * (l / pub - 1)
    })
    return {
      ...c,
      label: `${SUPPLY_LABEL[c.supply]} · ${REBALANCING_LABEL[c.rebalancing].toLowerCase()}`,
      stats: statsOf(ix, c.id),
      gap,
    }
  })
}

/** One linear vertical scale for all four panels: the extremes of all of them, with zero kept inside. */
export const sharedDomain = (ps: Panel[]): [number, number] => {
  const all = ps.flatMap((p) => p.gap)
  return [Math.min(0, ...all), Math.max(0, ...all)]
}

export const gapText = (v: number): string => `${plain(v, v < 0.1 ? 3 : 2)}%`
export const dailyText = (v: number): string => `${plain(v, 3)} pp`

const compare = (a: number, b: number, less: string, more: string): string => (a < b ? less : a > b ? more : 'the same as')

/** Both-frozen against frozen supply alone, on each measure, over the exported period. */
export function interaction(ix: AblationIndex) {
  const both = statsOf(ix, 'buy_and_hold')
  const alone = statsOf(ix, 'freeze_supply')
  return {
    gapWord: compare(both.mean_abs_level_gap_pct, alone.mean_abs_level_gap_pct, 'closer than', 'further off than'),
    dailyWord: compare(both.mean_abs_daily_error_pp, alone.mean_abs_daily_error_pp, 'better than', 'worse than'),
    both,
    alone,
  }
}

/** Frozen supply against no rebalancing, on each measure. */
export function supplyAgainstMembership(ix: AblationIndex) {
  const frozen = statsOf(ix, 'freeze_supply')
  const held = statsOf(ix, 'no_rebalancing')
  return {
    gapWord: compare(frozen.mean_abs_level_gap_pct, held.mean_abs_level_gap_pct, 'better than', 'worse than'),
    dailyWord: compare(frozen.mean_abs_daily_error_pp, held.mean_abs_daily_error_pp, 'better than', 'worse than'),
    frozen,
    held,
  }
}

/** Buy-and-hold with the ended series carried (the panel) and removed. */
export function endedSeries(a: Ablation, ix: AblationIndex) {
  const carried = runOf(ix, 'buy_and_hold')
  const removed = runOf(ix, 'buy_and_hold_ended_removed')
  const names = carried.ended_series.map((e) => a.assets[String(e.asset_id)] ?? e.symbol)
  const from = carried.stats.mean_abs_level_gap_pct
  const to = removed.stats.mean_abs_level_gap_pct
  const diff = Math.abs(to - from)
  // under a thousandth of a point, two decimals would print the same figure twice: state the bound
  const tiny = diff < 0.001
  const dp = tiny ? 3 : 2
  const from_ = `${plain(from, dp)}%`
  const to_ = `${plain(to, dp)}%`
  return {
    names,
    diff,
    change: tiny ? 'by less than 0.001 point' : `by about ${plain(diff, diff < 0.005 ? 3 : 2)} point`,
    figures: from_ === to_ ? `${from_} either way` : `${from_} to ${to_}`,
  }
}

/** Names that could not be priced in the starting basket, and the names held in their place. */
export function baseSubstitutes(a: Ablation, ix: AblationIndex) {
  const b = runOf(ix, 'buy_and_hold').baskets[0]
  return {
    unpriceable: b.unpriceable.map((u) => u.symbol),
    substitutes: b.substitute_ids.map((id) => a.assets[String(id)]),
  }
}

export function rankingNote(a: Ablation) {
  const rows = a.indices.map((ix) => {
    const d = ix.rank_key_difference.differing
    return {
      code: ix.index_code,
      differing: d.length,
      rebalances: ix.rank_key_difference.rebalances,
      mostNames: Math.max(0, ...d.map((x) => Math.max(x.only_in_run.length, x.only_in_baseline.length))),
    }
  })
  const ix = indexOf(a, 'cmc100')
  return {
    rows,
    mostNames: Math.max(...rows.map((r) => r.mostNames)),
    from: statsOf(ix, 'baseline').mean_abs_level_gap_pct,
    to: statsOf(ix, 'mcap_rank').mean_abs_level_gap_pct,
  }
}

export function pairingNote(a: Ablation, rp: Replica) {
  const ix = indexOf(a, 'cmc100')
  const base = statsOf(ix, 'baseline')
  const later = statsOf(ix, 'pairing_k1')
  const observed = rp.variants.find((v) => v.index_code === 'cmc20' && v.variant === 'observed')!
  const observedLater = rp.comparison.find((v) => v.index_code === 'cmc20' && v.variant === 'observed')!
  return {
    base,
    later,
    gapWord: compare(later.mean_abs_level_gap_pct, base.mean_abs_level_gap_pct, 'better', 'worse'),
    dailyWord: compare(later.mean_abs_daily_error_pp, base.mean_abs_daily_error_pp, 'better', 'worse'),
    observedFrom: observed.stats.mean_abs_level_gap_pct,
    observedTo: observedLater.stats.mean_abs_level_gap_pct,
    observedWord: compare(observedLater.stats.mean_abs_level_gap_pct, observed.stats.mean_abs_level_gap_pct, 'improves', 'worsens'),
  }
}

/** The latest calendar year in the monthly comparison, where CMC20's two misses are closest. */
export const latestYear = (ix: AblationIndex): MonthlySummary => ix.monthly.by_year[ix.monthly.by_year.length - 1]

const LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
/** "2024-01" -> "January 2024" */
export const monthName = (ym: string): string => `${LONG[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`

export const listNames = (xs: string[]): string =>
  xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`
