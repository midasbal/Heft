"""The thresholds, bounds, limits and expected samples the verifiers hold the export to.

`heft verify` never takes one of these from the file it is checking. Where the export stores one for display,
the stored copy must equal the value here, and every grade and count is worked out again from the value here.
A file therefore cannot pass by loosening the rule it is graded by.

Where the engine names a constant it is imported. The conformance matrix's grading boundaries are literals
inside the engine's rule rows, so they are written out here.

The browser's copy is written out separately in web/src/verify/constants.ts. Both are held to one snapshot,
web/tests/fixtures/verifier-constants.json: a Python test checks the snapshot against this module and a web
test checks the TypeScript against the snapshot. `python -m heft.verify_constants` rewrites the snapshot.
"""

from __future__ import annotations

import json
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

from heft.engine.alignment import MAX_MEDIAN_GAP, MIN_NAMES, MIN_SEPARATION, OFFSETS
from heft.engine.attribution import DISPLAY_WEIGHT_THRESHOLD_PCT
from heft.engine.budget import LAUNCH, PROFILE_DAYS
from heft.engine.events import REVERSAL_DAYS, REVERSAL_TOLERANCE, THRESHOLD_BP
from heft.engine.headlines import FEATURED, TOP_EVENTS, windows
from heft.engine.replica import HIST_EDGES_BP, TOP_N
from heft.ingest import INTRADAY_CONTROLS, INTRADAY_HALF_WINDOW_MIN, INTRADAY_REBALANCES
from heft.pairing import DEFAULT_RANK_STAMP_OFFSET

# ---- conformance matrix: rule id -> (pass at, partial at, a higher number is better) ----------------------
RULES: dict[str, tuple[float, float, bool]] = {
    "base_level": (0.005, 0.5, False),
    "rebalance_on_first": (1.0, 0.9, True),
    "weights_market_cap": (0.1, 1.0, False),
    "stablecoins_excluded": (0.0, 0.01, False),
    "selection_cmc100": (0.99, 0.9, True),
    "selection_cmc20": (0.99, 0.9, True),
    "member_count": (0.99, 0.9, True),
    "refresh_frequency": (1.0, 0.3, True),
    "rebalance_timing": (1.0, 0.75, True),
    "rebalance_continuity": (1.0, 0.75, True),
    "supply_passes_through": (0.25, 1.0, False),
}
INDEX_SIZE: dict[str, int] = dict(TOP_N)
DOCUMENTED_REFRESH_SECONDS = (5, 1, 300)  # the three published statements of the refresh interval
UNITS_CHANGED_SHARE = 0.5  # more than this share of members changing units marks a rebalance in a window
INTRADAY_STEP_MIN = 5


def _window_times() -> list[str]:
    """The 5-minute stamps of one window, 20 minutes either side of midnight."""
    midnight = datetime(2000, 1, 2)
    n = 2 * INTRADAY_HALF_WINDOW_MIN // INTRADAY_STEP_MIN + 1
    first = midnight - timedelta(minutes=INTRADAY_HALF_WINDOW_MIN)
    return [(first + timedelta(minutes=INTRADAY_STEP_MIN * i)).strftime("%H:%M:%S") for i in range(n)]


INTRADAY_WINDOW_TIMES = _window_times()
# (date, kind) of the windows that must be there, for each index
INTRADAY_WINDOWS: list[tuple[str, str]] = sorted(
    [(d, "rebalance") for d in INTRADAY_REBALANCES] + [(d, "control") for d in INTRADAY_CONTROLS]
)

# ---- pairing and listing alignment ------------------------------------------------------------------------
RANK_STAMP_OFFSET = DEFAULT_RANK_STAMP_OFFSET
COMPARISON_OFFSET = 1  # the disclosed comparison: a snapshot a day later
ALIGNMENT_OFFSETS = list(OFFSETS)
ALIGNMENT_MAX_MEDIAN_GAP = MAX_MEDIAN_GAP
ALIGNMENT_MIN_SEPARATION = MIN_SEPARATION
ALIGNMENT_MIN_NAMES_TO_COMPARE = MIN_NAMES  # an offset with fewer names takes no part in the comparison
ALIGNMENT_MIN_NAMES_PAIRED = 50  # at the paired offset (observed: at least 87 of the top 100)
ALIGNMENT_NEAR_GAP = 1e-3  # "within 0.1%"

# ---- supply events, attribution, replica, error budget ----------------------------------------------------
SUPPLY_EVENT_THRESHOLD_BP = THRESHOLD_BP
ATTRIBUTION_WEIGHT_THRESHOLD_PCT = DISPLAY_WEIGHT_THRESHOLD_PCT  # smaller weights are pooled in the tail
REPLICA_HIST_EDGES_BP = list(HIST_EDGES_BP)
LAUNCH_DATES: dict[str, str] = dict(LAUNCH)  # splits back-filled from live days
DIVISOR_PROFILE_DAYS = list(range(1, PROFILE_DAYS + 1))

# ---- the unseen-data test ---------------------------------------------------------------------------------
# The registration is identified by the hash of its file, held here and never read from the export.
UNSEEN_REGISTRATION_SHA256 = "41747f0eec861761660a7f7d6fef51265dba19be9f48cde746f933576b856cdf"
UNSEEN_CHECKS = 15
# the checks that need the whole month, by the part of their id before the first dot; the others need only R
UNSEEN_MONTH_CHECKS = [
    "replica_mean_gap",
    "replica_daily_error",
    "reconstruction_daily_error",
    "frozen_misses_more",
]
UNSEEN_REBALANCE_LAG_DAYS = 2  # the rebalance's values all exist from R + 2 days
UNSEEN_MONTH_LAG_DAYS = 1  # the month's from this many days after the next 1st
UNSEEN_ALPHA = 0.05  # a yes/no rate is rejected below this probability
UNSEEN_STATUS = {  # a result file's word -> the status shown
    "pass": "pass",
    "FAIL": "fail",
    "not scorable": "unscorable",
    "cannot reject yet": "cannot_reject_yet",
}

# ---- rounding limits (the verdict rule was fixed before any bound was computed) -------------------------
# Written out here, not imported: the file under check is made by the engine's copy.
ROUNDING_METHODS = ["mcap_basis_published", "mcap_basis_exact"]  # the primary residual, and the secondary
ROUNDING_DECIMALS = 2  # of every published index level and weight
ROUNDING_HALF_LEVEL = 0.005  # index points
ROUNDING_HALF_WEIGHT_PP = 0.005
ROUNDING_EXPLAINS_SHARE = 0.64
ROUNDING_EXPLAINS_WITHIN = 0.99
ROUNDING_PARTLY_SHARE = 0.25
ROUNDING_NORMAL_MEDIAN = 0.6745
ROUNDING_OUTLIER_DAYS = ["2024-03-19", "2024-03-20"]
TOL_ROUNDING = 1e-6  # a bound, in bp, or a share recomputed from rounded inputs

# ---- selection boundaries (fixed before the misses were measured) ----------------------------------------
# places from the cut: the deciding band (a tenth of the index size) first, then the two sensitivity bands.
# Written out here, not imported: the file under check is made by the engine's copy.
BOUNDARY_BANDS: dict[str, list[int]] = {"cmc100": [10, 5, 20], "cmc20": [2, 1, 4]}
BOUNDARY_SUPPORTED_SHARE = 0.9  # at least this share inside the deciding band: supported
BOUNDARY_PARTLY_SHARE = 0.5  # at least this share, and more than chance: partly supported
BOUNDARY_SETS = [  # [index, rule, variant]
    ["cmc100", "replica", "pure"],
    ["cmc20", "replica", "pure"],
    ["cmc20", "replica", "observed"],
    ["cmc100", "audit", "pure"],
    ["cmc20", "audit", "pure"],
]
LISTING_ROWS = 200  # names in each stored ranked listing
# XMR and LEO: the names the observed variant removes, from CMC20 only
OBSERVED_EXCLUDED_IDS: dict[str, list[int]] = {"cmc100": [], "cmc20": [328, 3957]}

# ---- headline selections --------------------------------------------------------------------------------
SUPPLY_REVERSAL_DAYS = REVERSAL_DAYS
SUPPLY_REVERSAL_TOLERANCE = REVERSAL_TOLERANCE  # back within this share of the change counts as reversed
TOP_EVENT_COUNT = TOP_EVENTS
FEATURED_EVENTS = [list(f) for f in FEATURED]  # (index, day, asset id)
SUMMARY_ASSETS = 6  # assets listed in each event summary


def headline_windows(first: str, last: str) -> list[tuple[str, str, str]]:
    """(window, start, end) of every decomposition the headlines must hold, for each index."""
    return [(name, start, end) for name, (start, end) in windows(first, last).items()]


# ---- rounding tolerances ----------------------------------------------------------------------------------
# The export keeps 10 significant digits. Each tolerance is several times the largest difference rounding
# leaves on the published data (in brackets), and far below any difference that would matter.
TOL_RATIO = 5e-9  # a return from two exported values, times (1 + |return|) [9.4e-10]
TOL_PRODUCT = 5e-9  # a component from a weight and a return [5.0e-10]
TOL_MARKET_CAP_REL = 1e-8  # market cap against price x circulating supply, relative [1.2e-9]
TOL_SAME_VALUE_REL = 1e-12  # one value stored twice [0]
TOL_WEIGHT_SUM = 1e-9  # a sum of exported weights [6e-17]
TOL_HEADLINE = 1e-6  # a headline figure recomputed from rounded series [4.9e-9, in bp]
TOL_REVERSAL = 1e-8  # slack on the reversal boundary, for the rounded supplies


# ---- the sentence each conformance row shows for its grading limits ----------------------------------------
def _n(x: float) -> str:
    return f"{float(f'{x:.12g}'):g}"


def threshold_texts(rebalances: int) -> dict[str, str]:
    """The sentence each rule must show, with its numbers taken from RULES. The page shows the stored text;
    the verifiers reject any text that is not this one, so it cannot describe a limit that is not enforced.
    Words such as "every" stand for a pass mark of 1; a test holds RULES to what the words say."""
    p = {k: v[0] for k, v in RULES.items()}
    q = {k: v[1] for k, v in RULES.items()}
    twenty = INDEX_SIZE["cmc20"]
    hundred = INDEX_SIZE["cmc100"]
    return {
        "base_level": f"pass if both first published levels are 100.00 (within {_n(p['base_level'])}); "
        f"partial within {_n(q['base_level'])}",
        "rebalance_on_first": "pass if every month start shows a rebalance signature; partial at "
        f"{_n(100 * q['rebalance_on_first'])}% or more",
        "weights_market_cap": "pass if no published weight is more than "
        f"{_n(p['weights_market_cap'])} pp from its market-cap share on any day (a cap or floor would show "
        "as a gap of a point or more); partial "
        f"within {_n(q['weights_market_cap'])} pp",
        "stablecoins_excluded": "pass if no published member carries a stablecoin tag; partial under "
        f"{_n(100 * q['stablecoins_excluded'])}%",
        "selection_cmc100": f"pass at {_n(hundred * p['selection_cmc100'])} of {hundred} or better on "
        f"average over the {rebalances} dates; partial at {_n(hundred * q['selection_cmc100'])}",
        "selection_cmc20": f"pass at {_n(twenty * p['selection_cmc20'])} of {twenty} or better on average; "
        f"partial at {_n(twenty * q['selection_cmc20'])}",
        "member_count": f"pass if at least {_n(100 * p['member_count'])}% of days have the stated count in "
        f"both indices; partial at {_n(100 * q['member_count'])}%",
        "refresh_frequency": "pass if every stated frequency matches the observed row spacing; partial if at "
        "least one does",
        "rebalance_timing": "pass if the constituents (or CMC20 units) change in the 00:00:00 row and no "
        "other row of a rebalance window, and change in no row of an ordinary midnight",
        "rebalance_continuity": "pass if the 23:55 to 00:00 move is no larger than the largest ordinary "
        "5-minute move in that window",
        "supply_passes_through": "pass if rebuilding with supply flowing through ends within "
        f"{_n(p['supply_passes_through'])}% of the published level over the full history; partial within "
        f"{_n(q['supply_passes_through'])}%",
    }


SNAPSHOT = Path(__file__).resolve().parents[2] / "web" / "tests" / "fixtures" / "verifier-constants.json"


def snapshot() -> dict[str, Any]:
    """Every constant above, in the shape the browser's module has."""
    return {
        "RULES": {k: list(v) for k, v in RULES.items()},
        "INDEX_SIZE": INDEX_SIZE,
        "DOCUMENTED_REFRESH_SECONDS": list(DOCUMENTED_REFRESH_SECONDS),
        "UNITS_CHANGED_SHARE": UNITS_CHANGED_SHARE,
        "INTRADAY_WINDOW_TIMES": INTRADAY_WINDOW_TIMES,
        "INTRADAY_WINDOWS": [list(w) for w in INTRADAY_WINDOWS],
        "RANK_STAMP_OFFSET": RANK_STAMP_OFFSET,
        "COMPARISON_OFFSET": COMPARISON_OFFSET,
        "ALIGNMENT_OFFSETS": ALIGNMENT_OFFSETS,
        "ALIGNMENT_MAX_MEDIAN_GAP": ALIGNMENT_MAX_MEDIAN_GAP,
        "ALIGNMENT_MIN_SEPARATION": ALIGNMENT_MIN_SEPARATION,
        "ALIGNMENT_MIN_NAMES_TO_COMPARE": ALIGNMENT_MIN_NAMES_TO_COMPARE,
        "ALIGNMENT_MIN_NAMES_PAIRED": ALIGNMENT_MIN_NAMES_PAIRED,
        "ALIGNMENT_NEAR_GAP": ALIGNMENT_NEAR_GAP,
        "SUPPLY_EVENT_THRESHOLD_BP": SUPPLY_EVENT_THRESHOLD_BP,
        "ATTRIBUTION_WEIGHT_THRESHOLD_PCT": ATTRIBUTION_WEIGHT_THRESHOLD_PCT,
        "REPLICA_HIST_EDGES_BP": REPLICA_HIST_EDGES_BP,
        "LAUNCH_DATES": LAUNCH_DATES,
        "DIVISOR_PROFILE_DAYS": DIVISOR_PROFILE_DAYS,
        **{
            name: globals()[name]
            for name in (
                "ROUNDING_METHODS",
                "ROUNDING_DECIMALS",
                "ROUNDING_HALF_LEVEL",
                "ROUNDING_HALF_WEIGHT_PP",
                "ROUNDING_EXPLAINS_SHARE",
                "ROUNDING_EXPLAINS_WITHIN",
                "ROUNDING_PARTLY_SHARE",
                "ROUNDING_NORMAL_MEDIAN",
                "ROUNDING_OUTLIER_DAYS",
                "TOL_ROUNDING",
            )
        },
        "UNSEEN_REGISTRATION_SHA256": UNSEEN_REGISTRATION_SHA256,
        "UNSEEN_CHECKS": UNSEEN_CHECKS,
        "UNSEEN_MONTH_CHECKS": UNSEEN_MONTH_CHECKS,
        "UNSEEN_REBALANCE_LAG_DAYS": UNSEEN_REBALANCE_LAG_DAYS,
        "UNSEEN_MONTH_LAG_DAYS": UNSEEN_MONTH_LAG_DAYS,
        "UNSEEN_ALPHA": UNSEEN_ALPHA,
        "UNSEEN_STATUS": UNSEEN_STATUS,
        "BOUNDARY_BANDS": BOUNDARY_BANDS,
        "BOUNDARY_SUPPORTED_SHARE": BOUNDARY_SUPPORTED_SHARE,
        "BOUNDARY_PARTLY_SHARE": BOUNDARY_PARTLY_SHARE,
        "BOUNDARY_SETS": BOUNDARY_SETS,
        "LISTING_ROWS": LISTING_ROWS,
        "OBSERVED_EXCLUDED_IDS": OBSERVED_EXCLUDED_IDS,
        "SUPPLY_REVERSAL_DAYS": SUPPLY_REVERSAL_DAYS,
        "SUPPLY_REVERSAL_TOLERANCE": SUPPLY_REVERSAL_TOLERANCE,
        "TOP_EVENT_COUNT": TOP_EVENT_COUNT,
        "FEATURED_EVENTS": FEATURED_EVENTS,
        "SUMMARY_ASSETS": SUMMARY_ASSETS,
        "TOL_RATIO": TOL_RATIO,
        "TOL_PRODUCT": TOL_PRODUCT,
        "TOL_MARKET_CAP_REL": TOL_MARKET_CAP_REL,
        "TOL_SAME_VALUE_REL": TOL_SAME_VALUE_REL,
        "TOL_WEIGHT_SUM": TOL_WEIGHT_SUM,
        "TOL_HEADLINE": TOL_HEADLINE,
        "TOL_REVERSAL": TOL_REVERSAL,
    }


def samples() -> dict[str, Any]:
    """What the two rule-making functions give for one fixed input, to hold their TypeScript twins to."""
    return {
        "threshold_texts(35)": threshold_texts(35),
        "headline_windows(2024-01-01, 2026-11-19)": [
            list(w) for w in headline_windows("2024-01-01", "2026-11-19")
        ],
    }


def snapshot_text() -> str:
    return json.dumps({"constants": snapshot(), "samples": samples()}, indent=1, sort_keys=True) + "\n"


if __name__ == "__main__":
    SNAPSHOT.write_text(snapshot_text(), encoding="utf-8")
    print(f"wrote {SNAPSHOT}")
