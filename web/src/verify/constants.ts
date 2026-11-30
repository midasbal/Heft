// The thresholds, bounds, limits and expected samples the in-browser checks hold the export to. None of
// them is ever taken from the file being checked: where the export stores one for display, the stored
// copy must equal the value here, and every grade and count is worked out again from the value here.
//
// This is written out separately from Python's src/heft/verify_constants.py. A web test holds this file
// to tests/fixtures/verifier-constants.json, and a Python test holds that snapshot to the Python values.

/** conformance rule id -> [pass at, partial at, a higher number is better] */
export const RULES: Record<string, [number, number, boolean]> = {
  base_level: [0.005, 0.5, false],
  rebalance_on_first: [1.0, 0.9, true],
  weights_market_cap: [0.1, 1.0, false],
  stablecoins_excluded: [0.0, 0.01, false],
  selection_cmc100: [0.99, 0.9, true],
  selection_cmc20: [0.99, 0.9, true],
  member_count: [0.99, 0.9, true],
  refresh_frequency: [1.0, 0.3, true],
  rebalance_timing: [1.0, 0.75, true],
  rebalance_continuity: [1.0, 0.75, true],
  supply_passes_through: [0.25, 1.0, false],
}
export const INDEX_SIZE: Record<string, number> = { cmc100: 100, cmc20: 20 }
export const DOCUMENTED_REFRESH_SECONDS = [5, 1, 300]
export const UNITS_CHANGED_SHARE = 0.5
export const INTRADAY_WINDOW_TIMES = ['23:40:00', '23:45:00', '23:50:00', '23:55:00', '00:00:00', '00:05:00', '00:10:00', '00:15:00', '00:20:00']
/** [date, kind] of the 5-minute windows that must be there, for each index */
export const INTRADAY_WINDOWS: [string, string][] = [
  ['2026-08-01', 'rebalance'],
  ['2026-09-01', 'rebalance'],
  ['2026-10-01', 'rebalance'],
  ['2026-11-01', 'rebalance'],
  ['2026-11-10', 'control'],
]

export const RANK_STAMP_OFFSET = 0
export const COMPARISON_OFFSET = 1
export const ALIGNMENT_OFFSETS = [-1, 0, 1, 2]
export const ALIGNMENT_MAX_MEDIAN_GAP = 0.001
export const ALIGNMENT_MIN_SEPARATION = 10.0
export const ALIGNMENT_MIN_NAMES_TO_COMPARE = 10
export const ALIGNMENT_MIN_NAMES_PAIRED = 50
export const ALIGNMENT_NEAR_GAP = 0.001

export const SUPPLY_EVENT_THRESHOLD_BP = 5.0
export const ATTRIBUTION_WEIGHT_THRESHOLD_PCT = 0.05
export const REPLICA_HIST_EDGES_BP = [0, 1, 2, 3, 5, 8, 12, 20, 35, 60]
export const LAUNCH_DATES: Record<string, string> = { cmc100: '2024-12-09', cmc20: '2025-09-01' }
export const DIVISOR_PROFILE_DAYS = Array.from({ length: 28 }, (_, i) => i + 1)

// the unseen-data test: the registration is identified by its file's hash, held here and never read from the export
export const UNSEEN_REGISTRATION_SHA256 = '41747f0eec861761660a7f7d6fef51265dba19be9f48cde746f933576b856cdf'
export const UNSEEN_CHECKS = 15
/** the checks that need the whole month, by the part of their id before the first dot */
export const UNSEEN_MONTH_CHECKS = ['replica_mean_gap', 'replica_daily_error', 'reconstruction_daily_error', 'frozen_misses_more']
export const UNSEEN_REBALANCE_LAG_DAYS = 2
export const UNSEEN_MONTH_LAG_DAYS = 1
export const UNSEEN_ALPHA = 0.05
export const UNSEEN_STATUS: Record<string, string> = { pass: 'pass', FAIL: 'fail', 'not scorable': 'unscorable', 'cannot reject yet': 'cannot_reject_yet' }

// rounding limits; the verdict rule was fixed before any bound was computed
/** the primary residual, and the secondary */
export const ROUNDING_METHODS = ['mcap_basis_published', 'mcap_basis_exact']
export const ROUNDING_DECIMALS = 2
export const ROUNDING_HALF_LEVEL = 0.005
export const ROUNDING_HALF_WEIGHT_PP = 0.005
export const ROUNDING_EXPLAINS_SHARE = 0.64
export const ROUNDING_EXPLAINS_WITHIN = 0.99
export const ROUNDING_PARTLY_SHARE = 0.25
export const ROUNDING_NORMAL_MEDIAN = 0.6745
export const ROUNDING_OUTLIER_DAYS = ['2024-03-19', '2024-03-20']
export const TOL_ROUNDING = 1e-6

// selection boundaries, fixed before the misses were measured. Places from the cut: the deciding band (a tenth
// of the index size) first, then the two sensitivity bands.
export const BOUNDARY_BANDS: Record<string, number[]> = { cmc100: [10, 5, 20], cmc20: [2, 1, 4] }
export const BOUNDARY_SUPPORTED_SHARE = 0.9
export const BOUNDARY_PARTLY_SHARE = 0.5
/** [index, rule, variant] */
export const BOUNDARY_SETS: [string, string, string][] = [
  ['cmc100', 'replica', 'pure'],
  ['cmc20', 'replica', 'pure'],
  ['cmc20', 'replica', 'observed'],
  ['cmc100', 'audit', 'pure'],
  ['cmc20', 'audit', 'pure'],
]
export const LISTING_ROWS = 200
// XMR and LEO: the names the observed variant removes, from CMC20 only
export const OBSERVED_EXCLUDED_IDS: Record<string, number[]> = { cmc100: [], cmc20: [328, 3957] }

export const SUPPLY_REVERSAL_DAYS = 14
export const SUPPLY_REVERSAL_TOLERANCE = 0.2
export const TOP_EVENT_COUNT = 10
/** [index, day, CoinMarketCap asset id] */
export const FEATURED_EVENTS: [string, string, number][] = [['cmc100', '2024-05-30', 11419]]
export const SUMMARY_ASSETS = 6

// Rounding tolerances: the export keeps 10 significant digits (see verify_constants.py for what each covers).
export const TOL_RATIO = 5e-9
export const TOL_PRODUCT = 5e-9
export const TOL_MARKET_CAP_REL = 1e-8
export const TOL_SAME_VALUE_REL = 1e-12
export const TOL_WEIGHT_SUM = 1e-9
export const TOL_HEADLINE = 1e-6
export const TOL_REVERSAL = 1e-8

/** [window, start, end] of every decomposition the headlines must hold, for each index */
export function headline_windows(first: string, last: string): [string, string, string][] {
  const yearBefore = new Date(Date.parse(`${last}T00:00:00Z`) - 365 * 86_400_000).toISOString().slice(0, 10)
  return [
    ['full', first, last],
    ['last_12m', yearBefore, last],
    ['2024', '2024-01-01', '2024-12-31'],
    ['2025', '2024-12-31', '2025-12-31'],
    ['ytd_2026', '2025-12-31', last],
  ]
}

const num = (x: number): string => String(Number(x.toPrecision(12)))

/** The sentence each conformance row must show for its grading limits, numbers taken from RULES. */
export function threshold_texts(rebalances: number): Record<string, string> {
  const p = (id: string) => RULES[id]![0]
  const q = (id: string) => RULES[id]![1]
  const hundred = INDEX_SIZE.cmc100!
  const twenty = INDEX_SIZE.cmc20!
  return {
    base_level: `pass if both first published levels are 100.00 (within ${num(p('base_level'))}); partial within ${num(q('base_level'))}`,
    rebalance_on_first: `pass if every month start shows a rebalance signature; partial at ${num(100 * q('rebalance_on_first'))}% or more`,
    weights_market_cap: `pass if no published weight is more than ${num(p('weights_market_cap'))} pp from its market-cap share on any day (a cap or floor would show as a gap of a point or more); partial within ${num(q('weights_market_cap'))} pp`,
    stablecoins_excluded: `pass if no published member carries a stablecoin tag; partial under ${num(100 * q('stablecoins_excluded'))}%`,
    selection_cmc100: `pass at ${num(hundred * p('selection_cmc100'))} of ${hundred} or better on average over the ${rebalances} dates; partial at ${num(hundred * q('selection_cmc100'))}`,
    selection_cmc20: `pass at ${num(twenty * p('selection_cmc20'))} of ${twenty} or better on average; partial at ${num(twenty * q('selection_cmc20'))}`,
    member_count: `pass if at least ${num(100 * p('member_count'))}% of days have the stated count in both indices; partial at ${num(100 * q('member_count'))}%`,
    refresh_frequency: 'pass if every stated frequency matches the observed row spacing; partial if at least one does',
    rebalance_timing: 'pass if the constituents (or CMC20 units) change in the 00:00:00 row and no other row of a rebalance window, and change in no row of an ordinary midnight',
    rebalance_continuity: 'pass if the 23:55 to 00:00 move is no larger than the largest ordinary 5-minute move in that window',
    supply_passes_through: `pass if rebuilding with supply flowing through ends within ${num(p('supply_passes_through'))}% of the published level over the full history; partial within ${num(q('supply_passes_through'))}%`,
  }
}
