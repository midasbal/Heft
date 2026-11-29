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
from heft.engine.events import THRESHOLD_BP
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
    }


def snapshot_text() -> str:
    return json.dumps(snapshot(), indent=1, sort_keys=True) + "\n"


if __name__ == "__main__":
    SNAPSHOT.write_text(snapshot_text(), encoding="utf-8")
    print(f"wrote {SNAPSHOT}")
