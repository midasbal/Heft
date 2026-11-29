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
