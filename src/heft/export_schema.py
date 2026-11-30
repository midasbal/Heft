"""Pydantic models for every exported file. The TypeScript types are generated from these
(see heft.contract); nothing about the export shape is defined anywhere else.

All fields are required (no defaults) so generated TypeScript types have no optional keys;
missing values are explicit nulls.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict


class _Model(BaseModel):
    model_config = ConfigDict(extra="forbid")


# ---- manifest -----------------------------------------------------------------------------


class FileEntry(_Model):
    sha256: str
    bytes: int


class Manifest(_Model):
    schema_version: int
    method_version: str
    generated_at: str
    date_range: list[str]  # [first, last]
    days: int
    archive_digest: str  # sha256 over every archived response (see heft.export.archive_digest)
    derived_digest: str  # sha256 over the derived tables
    row_counts: dict[str, int]
    files: dict[str, FileEntry]


# ---- headlines ----------------------------------------------------------------------------


class Inputs(_Model):
    """Where a headline value came from, so it can be recomputed."""

    table: str
    index_code: str
    date_start: str
    date_end: str
    rows: int
    methods: list[str]
    note: str | None


class Decomposition(_Model):
    index_code: str
    window: str  # full | last_12m | 2024 | 2025 | ytd_2026
    start_date: str
    end_date: str
    start_value: float
    end_value: float
    published_return_pct: float
    price_only_return_pct: float
    supply_points: float  # percentage points: with-supply chain minus price-only chain
    residual_points: float  # published - price_only - supply_points (shown openly)
    price_only_end_level: float  # start_value * (1 + price-only return)
    inputs: Inputs


class ReconciliationHeadline(_Model):
    index_code: str
    days: int
    mean_abs_daily_error_pp: float
    median_abs_daily_error_pp: float
    p95_abs_daily_error_pp: float
    max_abs_daily_error_pp: float
    correlation: float
    final_level_error_pct: float
    price_only_final_level_error_pct: float
    cumulative_level_residual_min_pct: float
    cumulative_level_residual_max_pct: float
    inputs: Inputs


class SupplyTailwind(_Model):
    index_code: str
    mean_daily_bp: float
    annualised_pct: float
    inputs: Inputs


class EventRef(_Model):
    index_code: str
    as_of_date: str
    asset_id: int
    symbol: str | None
    prior_weight_pct: float
    supply_change_pct: float
    modelled_bp: float
    observed_gap_bp: float | None
    reverses_within_14d: bool


class EventSummary(_Model):
    index_code: str
    events: int
    days: int
    reversing: int
    by_asset: list[list[str | int | float]]  # [symbol, events, sum of |modelled bp|]
    inputs: Inputs


class RebalanceHeadline(_Model):
    index_code: str
    monthly_rebalances: int
    mean_abs_effect_bp: float
    median_abs_effect_bp: float
    max_abs_effect_bp: float
    max_effect_date: str
    mean_turnover_weight_pct: float
    inputs: Inputs


class Headlines(_Model):
    method_version: str
    decompositions: list[Decomposition]
    reconciliation: list[ReconciliationHeadline]
    supply_tailwind: list[SupplyTailwind]
    top_supply_events: list[EventRef]
    featured_events: list[EventRef]  # the GRAM case and other named examples
    event_summaries: list[EventSummary]
    rebalance: list[RebalanceHeadline]


# ---- index series -------------------------------------------------------------------------


class MethodSeries(_Model):
    level: list[float | None]
    residual: list[float | None]
    cumulative_level_residual: list[float | None]


class IndexSeries(_Model):
    index_code: str
    primary_method: str
    dates: list[str]
    published_value: list[float | None]
    published_return: list[float | None]
    n_members: list[int | None]
    unpriced_weight: list[float | None]
    methods: dict[str, MethodSeries]


# ---- attribution --------------------------------------------------------------------------


class AssetInfo(_Model):
    symbol: str | None
    name: str | None


class Tail(_Model):
    n: int
    weight: float
    contribution: float
    relative: float
    price_component: float
    supply_component: float


class Unpriced(_Model):
    """A constituent with no usable price or market cap that day: excluded, never faked."""

    asset_id: int
    weight_pct: float  # prior-day published weight
    symbol: str | None
    name: str | None


class DayAttribution(_Model):
    """Column arrays: element i of every list describes the same constituent.

    The six `*_prev` / `*_now` columns are the raw inputs (quote values at t-1 and t) the
    growth and contribution numbers were computed from, so a reader can recompute them.
    """

    published_return: float | None
    reconstructed_return: float | None
    asset_id: list[int]
    weight: list[float]  # percent, prior-day published weight
    price_return: list[float | None]
    supply_change: list[float | None]
    contribution: list[float]
    relative: list[float]
    price_component: list[float | None]
    supply_component: list[float | None]
    price_prev: list[float | None]
    price_now: list[float | None]
    mcap_prev: list[float | None]
    mcap_now: list[float | None]
    supply_prev: list[float | None]
    supply_now: list[float | None]
    tail: Tail
    unpriced: list[Unpriced]


class IndexAttribution(_Model):
    index_code: str
    weight_threshold_pct: float
    assets: dict[str, AssetInfo]
    days: dict[str, DayAttribution]


# ---- events, rebalances, provenance -------------------------------------------------------


class SupplyEventRow(_Model):
    index_code: str
    as_of_date: str
    asset_id: int
    symbol: str | None
    prior_weight_pct: float
    supply_change_pct: float
    modelled_bp: float
    observed_gap_bp: float | None
    residual_bp: float | None
    events_same_day: int
    reverses_within_14d: bool
    reversal_date: str | None


class SupplyEvents(_Model):
    threshold_bp: float
    reversal_days: int
    events: list[SupplyEventRow]


class Member(_Model):
    asset_id: int
    symbol: str | None
    weight_pct: float


class RebalanceMarker(_Model):
    index_code: str
    effective_date: str
    kind: str
    n_before: int
    n_after: int
    entries: list[Member]  # weight after the rebalance
    exits: list[Member]  # weight before the rebalance
    effect_bp: float | None
    max_abs_gap_bp: float | None
    turnover_weight_pct: float | None
    listing_response_id: int | None


class Rebalances(_Model):
    events: list[RebalanceMarker]


class ResponseRef(_Model):
    endpoint: str
    params_hash: str  # sha256 of params_json
    params_json: str
    sha256: str
    fetched_at: str
    http_status: int
    credit_count: int


class Provenance(_Model):
    responses: dict[str, ResponseRef]
    # index_code -> date -> [index response ids, price response ids]
    dates: dict[str, dict[str, list[list[int]]]]
    listings: dict[str, int]  # date -> raw_response id of the ranked listing
    rank_stamp_offset: int  # k: the basket for rebalance R is selected from the listing with quote stamp R+k
    listing_for_rebalance: dict[str, str]  # rebalance date R -> the date of the listing it is selected from


class BudgetShares(_Model):
    """Where the price-only reconstruction's drift comes from, as shares of the log gap between
    the published level and the price-only one. The four shares sum to 1."""

    index_code: str
    total_log_gap: float
    supply_share: float  # circulating-supply changes passing through the index
    unpriced_share: float  # weight of constituents with no price
    rounding_share: float  # two-decimal published weights
    unexplained_share: float  # what is left
    baseline_level_error_pct: float  # price-only reconstruction, final level error
    level_error_exact_weights_pct: float  # after every step above (unrounded weights)
    inputs: Inputs


class RegimeStats(_Model):
    regime: str  # back-filled | live
    start_date: str
    end_date: str
    days: int
    mean_abs_daily_error_pp: float
    median_abs_daily_error_pp: float
    p95_abs_daily_error_pp: float


class RegimeSplit(_Model):
    """Reconstruction accuracy before and after the index's launch (earlier levels are back-filled)."""

    index_code: str
    launch_date: str  # from CMC's methodology document
    back_filled: RegimeStats
    live: RegimeStats
    live_over_backfilled: float  # live mean abs error divided by back-filled mean abs error
    residual_lag1_autocorrelation: float
    residual_std_bp: float
    dates: list[str]
    residual_bp: list[float | None]  # rebuilt minus published daily return, in bp
    inputs: Inputs


class DivisorBudget(_Model):
    """CMC20's divisor solved from its published units, prices and level, day by day."""

    dates: list[str]
    divisor: list[float | None]
    month_start: list[bool]  # true on the 1st of each month (the rebalance day)
    rel_to_month_start_bp: list[float | None]  # divisor against its value on the latest 1st
    mean_daily_change_bp_on_first: float
    mean_daily_change_bp_other_days: float
    sum_change_pct_on_first: float
    sum_change_pct_other_days: float
    units_changed_share_on_first: float  # share of members whose published units change
    units_changed_share_other_days: float
    month_profile_bp: list[list[float]]  # [day of month, mean divisor vs the 1st, bp]
    inputs: Inputs


class Budget(_Model):
    method_version: str
    shares: list[BudgetShares]
    regimes: list[RegimeSplit]
    divisor: DivisorBudget


# ---- methodology conformance --------------------------------------------------------------


class AssetRank(_Model):
    asset_id: int
    symbol: str | None
    rank: int | None  # CMC rank in the listing at that date (null if not in the top 200)


class SelectionDate(_Model):
    date: str
    n_published: int
    n_rule: int
    matched: int
    missed: list[AssetRank]  # in the rule's selection, not in the published index
    extra: list[AssetRank]  # in the published index, not in the rule's selection
    stablecoin_members: list[AssetRank]  # published members carrying a stablecoin tag


class RecurringMiss(_Model):
    asset_id: int
    symbol: str | None
    dates_missing: int
    rank_min: int | None
    rank_max: int | None


class Selection(_Model):
    index_code: str
    top_n: int
    dates: list[SelectionDate]
    mean_matched: float
    exact_dates: int
    min_matched: int
    min_matched_date: str
    recurring_misses: list[RecurringMiss]


class WeightCheck(_Model):
    index_code: str
    dates: list[str]
    max_abs_dev_pp: list[float | None]  # per day: largest |published weight - market-cap share|
    max_weight_pct: list[float | None]  # per day: largest published weight


class MemberCounts(_Model):
    index_code: str
    dates: list[str]
    counts: list[int]  # published constituents on each date


class RebalanceDates(_Model):
    index_code: str
    month_starts: list[str]  # first of each month after the first date
    membership_change_dates: list[str]  # membership changes on a month start
    other_membership_change_dates: list[str]  # membership changes on any other day
    units_change_dates: list[str]  # CMC20 only: published units change on a month start
    other_units_change_dates: list[str]


class IntradayPoint(_Model):
    time: str  # HH:MM:SS, UTC
    value: float
    n_members: int
    entered: list[int]
    exited: list[int]
    max_abs_weight_change_pp: float | None
    units_changed_share: float | None  # CMC20 only
    gap_seconds: int | None


class IntradayWindow(_Model):
    index_code: str
    date: str
    kind: str  # 'rebalance' (a month start) or 'control' (an ordinary midnight)
    points: list[IntradayPoint]


class IntradayCost(_Model):
    # canonical: distinct requests that were answered (retries and failures are not counted)
    requests_archived: int
    responses_ok: int
    credits_reported: int


class Intraday(_Model):
    windows: list[IntradayWindow]
    cost: IntradayCost


class ConformanceRow(_Model):
    id: str
    rule: str
    documented: str  # what the methodology or docs say, quoted or closely paraphrased
    source: str  # where it is stated
    label: str  # 'documented' | 'observed' | 'inferred': what kind of statement the result is
    result: str  # 'pass' | 'partial' | 'mismatch'
    value: float
    value_text: str
    numerator: float | None
    denominator: float | None
    higher_is_better: bool
    pass_at: float
    partial_at: float
    threshold: str  # the grading rule in words (a judgement, stated)
    observed: str
    evidence: str
    notes: list[str]


class PeriodComparison(_Model):
    """How the two pairings fit the published baskets over one period of rebalances."""

    index_code: str
    label: str  # e.g. '2025 H2'
    first_date: str
    last_date: str
    n: int  # rebalances in the period
    mean_primary: float  # mean names matched under the pairing in force (the documented instant)
    mean_comparison: float  # and under the comparison pairing (the snapshot a day later)
    primary_better: int
    comparison_better: int
    equal: int


class PairingComparison(_Model):
    """The selection audit under the comparison pairing, disclosed beside the one in force."""

    comparison_offset: int
    selection: list[Selection]
    periods: list[PeriodComparison]


class Conformance(_Model):
    method_version: str
    rows: list[ConformanceRow]
    pass_count: int
    partial_count: int
    mismatch_count: int
    selection: list[Selection]
    weights: list[WeightCheck]
    members: list[MemberCounts]
    rebalances: list[RebalanceDates]
    intraday: Intraday
    rank_stamp_offset: int  # the basket for rebalance R was selected from the listing with quote stamp R+k
    pairing_comparison: PairingComparison


# ---- the unseen-data test ----------------------------------------------------------------------
# The registration and whatever has been recorded under prereg/results/. See heft.unseen_export.


class UnseenRegistration(_Model):
    file: str
    sha256: str  # of the file's exact bytes
    text: str  # those bytes, so a reader can hash them
    name: str
    written_utc: str  # the file's own date, which proves nothing by itself
    condition: str
    method_version: str
    pairing_k: int
    variant: str
    method_description: str
    change_policy: str
    first_eligible_rebalance: str
    in_sample_data: str
    in_sample_fingerprint: str  # the dataset's value fingerprint, in the format of the time


class UnseenOutcome(_Model):
    rebalance: str
    scored_at: str
    file: str  # the result file it is copied from
    result: str  # 'pass' | 'fail' | 'unscorable' | 'cannot_reject_yet' (never a pass)
    counts: bool  # the first outcome of this check for this rebalance
    value: bool | float | None
    reason: str | None
    this_month: str | None
    months_held: int | None
    scored_months: int | None
    probability: float | None


class UnseenCheck(_Model):
    id: str
    kind: str  # 'level' | 'deterministic' | 'frequency'
    stage: str  # 'rebalance' | 'month'
    claim: str
    metric: str
    direction: str | None
    bound: bool | float | None
    history_units: int
    held_in_history: int | None
    historical_rate: float | None
    months_needed_to_reject: int | None
    scorable_from: str  # for the first eligible rebalance
    status: str  # 'pending', or the outcome that counts for the latest rebalance recorded
    outcomes: list[UnseenOutcome]


class UnseenResultFile(_Model):
    file: str
    sha256: str
    text: str
    rebalance: str
    scored_at: str
    in_sample_dry_run: Literal[False]  # a dry run cannot be written into an export
    eligible_rebalances_without_a_result: list[str]


class UnseenData(_Model):
    registration: UnseenRegistration
    checks: list[UnseenCheck]
    results: list[UnseenResultFile]


# ---- rounding limits -------------------------------------------------------------------------
# How much of the daily residual the rounding of the published index levels and weights could make.
# See heft.engine.rounding.


class RoundingPrecision(_Model):
    decimals: int  # of every index level and weight (percent) the residual uses
    level_values: int
    weight_values: int


class RoundingMeasures(_Model):
    name: str  # 'all' | 'back_filled' | 'live' | 'without_outlier_days'
    days: int
    within: int  # days with |residual| no larger than that day's worst-case bound
    outside: int
    rms_residual_bp: float
    rms_typical_bp: float
    rms_share: float  # typical mean square over the residual's, at most 1
    median_abs_residual_bp: float
    median_typical_bp: float
    robust_share: float  # (0.6745 * median typical spread / median |residual|) squared, at most 1
    share: float  # the larger of the two: what the verdict is read from
    guaranteed_unexplained: float  # of summed |residual|: beyond the bound even at its worst
    rms_left_bp: float  # RMS left after the typical rounding
    bound_min_bp: float
    bound_median_bp: float
    bound_max_bp: float
    level_bound_median_bp: float
    weight_bound_median_bp: float
    lag1_residual: float | None
    verdict: str  # 'explains' | 'partly' | 'does_not'


class RoundingDay(_Model):
    date: str
    residual_bp: float
    bound_bp: float


class RoundingIndex(_Model):
    index_code: str
    launch_date: str
    dates: list[str]  # the days with a residual
    bound_bp: list[float]  # worst case, per day
    typical_bp: list[float]  # one standard deviation, per day
    # for the names pooled in attribution/<index>.json, whose growth the export does not hold one by one
    tail_sum_abs_growth: list[float]
    tail_sum_sq_growth: list[float]
    measures: list[RoundingMeasures]
    outside: list[RoundingDay]
    exact_weights: RoundingMeasures  # the same under weights computed from market caps: level rounding only


class Rounding(_Model):
    method: str
    exact_method: str
    half_unit_level: float
    half_unit_weight_pp: float
    precision: RoundingPrecision
    indices: list[RoundingIndex]


# ---- selection boundaries ------------------------------------------------------------------
# At each rebalance, the names on which a selection rule and the published membership differ, and how far
# from the cutoff each one sits. See heft.engine.boundaries.


class BoundaryDate(_Model):
    date: str
    n_published: int
    eligible: int  # names of the stored listing the rule may rank (not excluded)
    cutoff_position: int  # eligible position of the last name the rule takes
    cutoff_asset_id: int
    cutoff_market_cap: float | None  # in the ranked listing
    not_taken: list[int]  # eligible positions above the cut that the rule passes over


class BoundaryMiss(_Model):
    date: str
    asset_id: int
    symbol: str | None
    direction: str  # 'published_only' | 'replica_only' (the rule takes it, the index does not hold it)
    listing_rank: int | None
    position: int | None  # in the eligible ranking
    market_cap: float | None  # in the ranked listing
    distance: int | None  # places from the cut; 1 is the last name in or the first beyond the cutoff
    cap_ratio: float | None  # market cap / the cutoff name's
    inside: bool  # within the deciding band; a name with no rank counts as outside
    reason: str  # 'observed_exclusion' names a pattern section 06 documents, not a cause CoinMarketCap states
    also_a_miss_a_day_later: bool  # under the day-later pairing: an observation, not an explanation


class BoundaryBand(_Model):
    band: int
    misses: int
    within: int
    share: float | None
    chance_share: float | None  # share expected if each miss were any name that could have been it


class BoundaryBin(_Model):
    label: str
    low: int
    high: int | None
    count: int


class BoundarySummary(_Model):
    bands: list[BoundaryBand]  # the deciding band first, then the two sensitivity bands
    by_direction: dict[str, BoundaryBand]
    monthly_events: BoundaryBand  # only the dates on which published membership changed
    unranked: int
    median_distance: float | None
    max_distance: int | None
    median_percentile: float | None  # of each miss within the names that could have been it; chance is 0.5
    histogram: list[BoundaryBin]  # ranked misses
    distinct_assets: int
    distinct_assets_all_inside: int
    most_frequent_asset_id: int | None
    without_most_frequent_misses: int
    without_most_frequent_within: int
    verdict: str  # 'supported' | 'partly_supported' | 'not_supported'


class BoundarySet(_Model):
    index_code: str
    rule: str  # 'replica' | 'audit' (the rule audit behind the conformance matrix)
    variant: str  # 'pure' | 'observed'
    dates: list[BoundaryDate]
    misses: list[BoundaryMiss]
    summary: BoundarySummary


class Boundaries(_Model):
    rank_stamp_offset: int
    comparison_offset: int
    tag_changed_asset_ids: list[int]  # excluded-tag status differs between stored listings
    sets: list[BoundarySet]


# ---- first-principles replica -------------------------------------------------------------


class ReplicaStats(_Model):
    final_level_error_pct: float
    max_abs_level_gap_pct: float
    max_gap_date: str
    mean_abs_level_gap_pct: float
    mean_abs_daily_error_pp: float
    median_abs_daily_error_pp: float
    p95_abs_daily_error_pp: float
    p99_abs_daily_error_pp: float
    max_abs_daily_error_pp: float
    daily_correlation: float


class ReplicaHist(_Model):
    edges_bp: list[float]  # bin edges of |daily error| in basis points; the last bin is open-ended
    counts: list[int]


class ReplicaWindow(_Model):
    date: str  # a rebalance date; the window runs to the next one
    basket: int  # names in the replica's basket
    overlap: int  # of which also in the published basket
    published_n: int
    weight_mismatch_pct: float  # half the summed |replica weight - published weight|, percent of the index
    gap_increment_pct: float  # change in the log level gap over the window, percent


class ReplicaVariant(_Model):
    index_code: str
    variant: str  # 'pure' or 'observed'
    label: str
    exclusions: list[str]  # names removed beyond the documented rule (empty for 'pure')
    dates: list[str]
    level: list[float]
    gap_pct: list[float]  # 100 x (replica level / published level - 1), per day
    daily_error_bp: list[float | None]  # replica daily return minus published daily return
    hist: ReplicaHist
    stats: ReplicaStats
    windows: list[ReplicaWindow]


class SelectionGap(_Model):
    index_code: str
    date: str
    symbol: str
    asset_id: int
    rank: int | None
    reason: str  # 'no market cap on the day'
    in_published: bool
    published_weight_pct: float | None


class IngestedName(_Model):
    asset_id: int
    symbol: str | None
    rows: int
    first_price_date: str
    last_price_date: str


class ObservedExclusion(_Model):
    index_code: str
    symbol: str
    dates_missing: int  # rebalance dates on which the rule selects it and the published index does not
    dates_total: int


class NotModelled(_Model):
    cmc100_intraperiod_changes: int
    cmc100_short_member_days: int
    cmc100_fewest_members: int
    days: int


class ReplicaComparison(_Model):
    """A replica variant rebuilt under the comparison pairing, kept to what the check needs."""

    index_code: str
    variant: str
    rank_stamp_offset: int
    level: list[float]
    stats: ReplicaStats
    gaps: list[SelectionGap]


class Replica(_Model):
    method_version: str
    variants: list[ReplicaVariant]
    gaps: list[SelectionGap]
    # priced names that were never in either published index: fetched because some replica or ablation
    # configuration selects them (not necessarily one that this file's variants hold)
    ingested_for_replica: list[IngestedName]
    published_weights_final_error_pct: dict[str, float]  # section 01's reconstruction, for reference
    observed_exclusions: list[ObservedExclusion]
    not_modelled: NotModelled
    rank_stamp_offset: int
    comparison: list[ReplicaComparison]


# ---- input ablation ------------------------------------------------------------------------
# One switch (two for buy-and-hold) turned on the from-scratch replica. Deliberately absent, and refused
# by extra="forbid": shares, interaction amounts, differences between runs, and any ordering of runs. The
# inputs' effects do not add up, and level gap and daily error can order the runs differently, so every
# run carries both.


class AblationSettings(_Model):
    supply: str  # 'live' | 'frozen' (units held from the last rebalance)
    rebalancing: str  # 'monthly' | 'none' (the base-date basket held throughout)
    rank_key: str  # 'cmc_rank' | 'market_cap' (the listing column names are taken in order of)
    rank_stamp_offset: int  # the listing pairing (heft.pairing)
    ended_series: str  # 'carried' (last quote carried) | 'removed' (taken out after its last quote)


class AblationStats(_Model):
    """Against the published level, over start_date..end_date of the entry that holds it. Every field is
    required: a level-gap figure never travels without the daily error."""

    mean_abs_level_gap_pct: float  # mean of |100 x (level / published - 1)|
    p95_abs_level_gap_pct: float  # 95th percentile of the same
    mean_abs_daily_error_pp: float  # mean |daily return - published daily return|
    final_level_error_pct: float  # signed, on end_date
    largest_gap_pct: float  # the signed level gap that is largest in size
    largest_gap_date: str


class AblationName(_Model):
    asset_id: int
    symbol: str
    cmc_rank: int | None


class AblationBasket(_Model):
    date: str  # the rebalance date (the base date for a run that never rebalances)
    asset_ids: list[int]  # held from this date, in the order they were selected
    unpriceable: list[AblationName]  # selected by the rule, no market cap that day, so not held
    substitute_ids: list[int]  # held only because of those: the next names down, one each


class EndedSeries(_Model):
    """A held name whose daily quotes stop before the data ends. Why they stop is not established."""

    asset_id: int
    symbol: str
    last_quote_date: str
    days_carried: int  # held days after the last quote, valued at that quote
    removed_on: str | None  # taken out after this date's level (ended_series 'removed')


class QuoteGap(_Model):
    """Held days with no quote on a name whose quotes later resume (valued at the previous quote)."""

    asset_id: int
    symbol: str
    days: int


class AblationRun(_Model):
    id: str  # freeze_supply | no_rebalancing | buy_and_hold | buy_and_hold_ended_removed | mcap_rank
    settings: AblationSettings
    start_date: str
    end_date: str
    level: list[float]  # one per entry of the index's dates, base 100
    stats: AblationStats
    baskets: list[AblationBasket]
    ended_series: list[EndedSeries]
    quote_gaps: list[QuoteGap]


class AblationReference(_Model):
    """A run that already exists in replica.json. Its levels are NOT repeated here; its statistics are
    this file's definitions applied to those levels."""

    id: str  # baseline | pairing_k1
    settings: AblationSettings
    start_date: str
    end_date: str
    source_file: str  # 'replica.json'
    source_collection: str  # 'variants' | 'comparison'
    source_variant: str  # 'pure': the documented rule
    stats: AblationStats
    baskets: list[AblationBasket] | None  # the baseline's (replica.json lists none); null for pairing_k1
    ended_series: list[EndedSeries] | None  # likewise
    quote_gaps: list[QuoteGap] | None


class BasketDifference(_Model):
    date: str
    only_in_run: list[int]
    only_in_baseline: list[int]


class RankKeyDifference(_Model):
    """Where ordering by market cap picks different names from ordering by cmc_rank."""

    run_id: str
    rebalances: int
    differing: list[BasketDifference]


class MonthlyMiss(_Model):
    """One complete calendar month, start_date (the 1st) to end_date (the next 1st). A move is
    100 x ln(level on end_date / level on start_date)."""

    month: str  # YYYY-MM
    start_date: str
    end_date: str
    published_move_pct: float
    live_miss_pct: float  # |replica move - published move|, supply live (replica.json's baseline)
    frozen_miss_pct: float  # the same with supply frozen (the freeze_supply run)
    frozen_farther: bool  # frozen_miss_pct > live_miss_pct
    frozen_minus_live_move_pct: float  # frozen replica move - live replica move: NOT a miss against published


class MonthlySummary(_Model):
    period: str  # 'all' or a calendar year (complete months only)
    first_month: str
    last_month: str
    months: int
    # against the PUBLISHED monthly move
    frozen_farther_months: int
    median_live_miss_pct: float
    median_frozen_miss_pct: float
    # against the LIVE-SUPPLY REPLICA (a different question; do not present it as a miss)
    frozen_behind_live_months: int
    median_frozen_minus_live_move_pct: float


class MonthlyComparison(_Model):
    definition: str
    first_month: str
    last_month: str
    excluded_partial_month: str | None  # the month the data ends inside
    months: list[MonthlyMiss]
    overall: MonthlySummary
    by_year: list[MonthlySummary]


class AblationIndex(_Model):
    index_code: str
    start_date: str
    end_date: str
    dates: list[str]
    references: list[AblationReference]
    runs: list[AblationRun]
    rank_key_difference: RankKeyDifference
    monthly: MonthlyComparison  # frozen against live supply, month by month


class Ablation(_Model):
    method_version: str
    variant: str  # 'pure': every run starts from the documented rule
    start_date: str
    end_date: str
    assets: dict[str, str]  # asset id -> symbol, for every id named in this file
    indices: list[AblationIndex]


# ---- value fingerprint ---------------------------------------------------------------------
# A description of the VALUES the export is built from, independent of any one fetch (heft.fingerprint).


class FingerprintPartition(_Model):
    rows: int
    sha256: str  # over the canonical (RFC 8785) rows of this partition, sorted by key


class FingerprintTable(_Model):
    columns: list[str]  # the order of the values in each hashed row, keys first
    partitioned_by: str
    rows: int
    partitions: dict[str, FingerprintPartition]


class FingerprintSection(_Model):
    sha256: str  # over this section's tables (their columns, row counts and partition hashes)
    tables: dict[str, FingerprintTable]


class FingerprintScope(_Model):
    method_version: str
    date_range: list[str]
    asset_ids: list[int]  # every asset with daily price rows
    member_ids_without_price: list[int]  # index members CoinMarketCap returns no quotes for
    listing_dates: list[str]
    intraday_interval: str
    intraday_timestamps: list[str]  # the update_time of every 5-minute index row covered


class FingerprintLegacyFormat(_Model):
    algorithm: str  # 'heft-values-1': the format the unseen-data registration recorded
    label: str
    note: str
    sections: dict[str, str]  # core, selection (every tag), names -> section hash
    overall: str  # over that algorithm, the same scope and those three section hashes


class Fingerprint(_Model):
    algorithm: str
    number_format: str  # 'RFC 8785'; a missing value is null, never 0; nothing is rounded
    scope: FingerprintScope
    sections: dict[str, FingerprintSection]  # core, selection, other_tags, names
    overall: str  # over the algorithm, the scope and the section hashes
    # The same values in the earlier format. Not part of `overall` above. Absent only in a heft-values-1 file.
    legacy_format: FingerprintLegacyFormat | None = None


# ---- listing alignment (the pairing invariant) ---------------------------------------------


class OffsetStats(_Model):
    offset: int  # the quote stamp compared with a listing dated D is D + offset
    n: int
    median_abs_gap: float  # median |listing market cap / quote market cap - 1|
    share_within_0p1pct: float


class AlignmentDate(_Model):
    listing_date: str  # D
    stamp_date: str  # D + 1: the quote stamp this listing corresponds to
    asset_id: list[int]  # top-100 names of the listing with a market cap
    listing_mcap: list[float]
    quote_mcap_m1: list[float | None]  # quote market cap at stamp D-1 (null where there is none)
    quote_mcap_0: list[float | None]
    quote_mcap_p1: list[float | None]
    quote_mcap_p2: list[float | None]
    stats: list[OffsetStats]  # offsets -1, 0, +1, +2
    best_offset: int  # the offset with the smallest median gap


class Alignment(_Model):
    """Evidence that a listing dated D is the snapshot stamped D+1, so the pairing can be re-checked."""

    rank_stamp_offset: int
    max_median_gap: float  # the invariant: at offset +1 the median gap must not exceed this
    min_separation: float  # and the best other offset's median gap must be at least this many times larger
    dates: list[AlignmentDate]


class ExportContract(_Model):
    """Root type: one schema describing every exported file."""

    manifest: Manifest
    headlines: Headlines
    series: IndexSeries
    attribution: IndexAttribution
    supply_events: SupplyEvents
    rebalances: Rebalances
    provenance: Provenance
    budget: Budget
    conformance: Conformance
    replica: Replica
    alignment: Alignment
    ablation: Ablation
    boundaries: Boundaries
    rounding: Rounding
    unseen: UnseenData
    fingerprint: Fingerprint
