"""The unseen-data test: the frozen method against rebalances that did not exist when it was registered.

Every choice in heft was made and judged on the same history. `prereg/unseen-rebalance-v1.json` records,
before the data exists, what the method (frozen at m3.1, pairing k=0, the documented rule) must achieve on
each new rebalance. This module only MEASURES and COMPARES: it contains no parameter that is fitted, and
nothing here updates a threshold.

One scoring unit is a rebalance R (the 1st of a month) with its month, to the next 1st R'. The same
`measure` function produced every historical value the thresholds come from, from a slice of the history
shaped exactly like a new month's data (`slice_window`), so a past month and a future one are measured
identically.

  heft unseen check                         the registration is intact (frozen code, bounds from history)
  heft unseen fetch --rebalance R ...       a new window's data, from the keyless public routes only
                                            (--resume continues the same rebalance and stage)
  heft unseen score DIR --rebalance R       measure, compare with the registration, record the result

THE FROZEN CODE IS PINNED. The registration stores a hash of the logic (comments and formatting aside) of
the functions a result depends on: the method, the measures, the comparison, how earlier months count, and
which data a window needs. Changing any of them makes `heft unseen check` and `score` fail: a changed
method needs a new registration, which can only judge rebalances after its own date. The request code
itself (heft.ingest, the client) is NOT pinned, so it can be repaired if the API changes; thin data is
caught by the data limits instead. The pin is a tripwire, not a lock: the evidence that nothing was moved
is the commit history of the registration and the code.
"""

from __future__ import annotations

import ast
import hashlib
import importlib
import inspect
import json
import math
import sqlite3
import textwrap
from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import numpy as np

from heft.archive import Archive
from heft.client import CMCClient
from heft.config import HISTORY_START
from heft.db import SCHEMA, connect
from heft.engine import METHOD_VERSION
from heft.engine.alignment import MIN_NAMES, OFFSETS, alignment_on, market_caps
from heft.engine.conformance import selection_on
from heft.engine.data import load_panel
from heft.engine.reconstruct import reconstruct
from heft.engine.replica import TOP_N, build, ranked_candidates
from heft.fingerprint import compute_fingerprint, rebuilt_from_archive
from heft.ingest import ingest_index, ingest_listings, ingest_prices
from heft.normalize import normalize_all
from heft.pairing import MissingListingError, listing_for_rebalance

CODES = ("cmc100", "cmc20")
PAIRING_K = 0
COMPARISON_K = 1
VARIANT = "pure"  # the documented rule
FIRST_ELIGIBLE = date(2026, 12, 1)
MIN_ALIGNMENT_NAMES = 50  # the engine's floor; observed coverage is far above it
ALPHA = 0.05
REPO = Path(__file__).resolve().parents[2]
REGISTRATION = REPO / "prereg" / "unseen-rebalance-v1.json"
RESULTS = REPO / "prereg" / "results"
KEYLESS_INTERVAL_S = 1.0
WINDOW_MARKER = "UNSEEN-WINDOW.json"
WINDOW_KIND = "heft-unseen-window"


class UnseenError(RuntimeError):
    """The registration is not intact, or the data cannot be scored."""


def next_month(r: date) -> date:
    return date(r.year + (r.month == 12), r.month % 12 + 1, 1)


def _days(first: date, last: date) -> list[str]:
    return [(first + timedelta(days=i)).isoformat() for i in range((last - first).days + 1)]


# ---- which data a window needs -----------------------------------------------------------------------


def _listing(conn: sqlite3.Connection, day: str, k: int) -> list[sqlite3.Row] | None:
    try:
        return listing_for_rebalance(conn, day, k)
    except MissingListingError:
        return None


def selectable(
    conn: sqlite3.Connection,
    pairs: list[tuple[str, int]],
    quoted: set[int],
    priced_on: dict[int, set[str]],
) -> set[int]:
    """Every name the documented rule takes or looks past at these (rebalance, pairing) points. A name not
    yet quoted is assumed priced, and asked for; the walk is the replica's own."""
    wanted: set[int] = set()
    for code in CODES:
        for day, k in pairs:
            listing = _listing(conn, day, k)
            if listing is None:
                continue
            held = 0
            for row in ranked_candidates(listing, "cmc_rank", set()):
                asset = row["asset_id"]
                wanted.add(asset)
                if asset in quoted and day not in priced_on.get(asset, set()):
                    continue
                held += 1
                if held == TOP_N[code]:
                    break
    return wanted


def members(conn: sqlite3.Connection, first: str, last: str) -> set[int]:
    return {
        r[0]
        for r in conn.execute(
            "SELECT DISTINCT asset_id FROM index_constituent WHERE as_of_date BETWEEN ? AND ?", (first, last)
        )
    }


def _priced_on(conn: sqlite3.Connection) -> dict[int, set[str]]:
    out: dict[int, set[str]] = {}
    for a, d in conn.execute("SELECT asset_id, as_of_date FROM asset_price WHERE market_cap IS NOT NULL"):
        out.setdefault(a, set()).add(d)
    return out


def rebalance_assets(
    conn: sqlite3.Connection, r: str, quoted: set[int], priced_on: dict[int, set[str]]
) -> set[int]:
    """What the checks at R use. The listing-alignment comparison is over these names whichever stage is
    scored, so its value cannot depend on how much else was fetched."""
    return members(conn, r, r) | selectable(conn, [(r, PAIRING_K), (r, COMPARISON_K)], quoted, priced_on)


def window_assets(
    conn: sqlite3.Connection, r: str, end: str, quoted: set[int], priced_on: dict[int, set[str]]
) -> set[int]:
    """Everything one month needs: the above, every member during the month, and the basket the replica
    would take up on the closing rebalance."""
    pairs = [(end, PAIRING_K)] if end.endswith("-01") and end != r else []
    return (
        rebalance_assets(conn, r, quoted, priced_on)
        | members(conn, r, end)
        | selectable(conn, pairs, quoted, priced_on)
    )


def slice_window(source: sqlite3.Connection, r: date) -> sqlite3.Connection:
    """A database holding only what a freshly fetched window for R would hold. Anything else in `source`
    cannot influence a measurement."""
    end = next_month(r)
    rs, es = r.isoformat(), end.isoformat()
    out = sqlite3.connect(":memory:")
    out.row_factory = sqlite3.Row
    out.executescript(SCHEMA)
    out.execute("PRAGMA foreign_keys=OFF")

    def copy(table: str, where: str, args: tuple[Any, ...]) -> None:
        rows = source.execute(f"SELECT * FROM {table} WHERE {where}", args).fetchall()
        if rows:
            marks = ",".join("?" * len(rows[0]))
            out.executemany(f"INSERT INTO {table} VALUES ({marks})", [tuple(x) for x in rows])

    copy("index_snapshot", "as_of_date BETWEEN ? AND ?", (rs, es))
    copy("index_constituent", "as_of_date BETWEEN ? AND ?", (rs, es))
    listing_days = [
        (r - timedelta(days=1)).isoformat(),
        rs,
        (end - timedelta(days=1)).isoformat(),
    ]
    copy("listing_snapshot", "as_of_date IN (?,?,?)", tuple(listing_days))
    priced = _priced_on(source)
    # `source` is complete for what it holds: a name without a price in it IS unpriceable, exactly as the
    # replica treats it, so every name counts as "already quoted" and the walk goes on past it
    known = {r[0] for r in source.execute("SELECT asset_id FROM listing_snapshot")} | set(priced)
    have_end = out.execute("SELECT 1 FROM index_snapshot WHERE as_of_date=?", (es,)).fetchone()
    ids = sorted(window_assets(out, rs, es if have_end else rs, known, priced))
    first = (r - timedelta(days=2)).isoformat()
    for asset in ids:
        copy("asset_price", "asset_id=? AND as_of_date BETWEEN ? AND ?", (asset, first, es))
    out.executemany(
        "INSERT INTO asset SELECT ?, ?, ?",
        [(a, rs, es) for a in sorted(members(out, rs, es))],
    )
    out.commit()
    return out


# ---- measuring ------------------------------------------------------------------------------------------


def _month_move(level: np.ndarray) -> float:
    return 100 * math.log(float(level[-1]) / float(level[0]))


def measure_rebalance(
    conn: sqlite3.Connection, r: date
) -> tuple[dict[str, Any], dict[str, str], dict[str, Any]]:
    """The checks that need only the rebalance itself. Returns (values by test id, pending reasons,
    data-quality figures)."""
    rs = r.isoformat()
    values: dict[str, Any] = {}
    pending: dict[str, str] = {}
    detail: dict[str, Any] = {}
    for code in CODES:
        published = conn.execute(
            "SELECT COUNT(*) FROM index_constituent WHERE index_code=? AND as_of_date=?", (code, rs)
        ).fetchone()[0]
        for test in (f"selection_matched.{code}", f"pairing_k0_at_least_k1.{code}"):
            k0, k1 = _listing(conn, rs, PAIRING_K), _listing(conn, rs, COMPARISON_K)
            if not published or k0 is None or (test.startswith("pairing") and k1 is None):
                pending[test] = "the published constituents at R, or a paired listing, are not there"
                continue
            matched = selection_on(conn, code, rs, PAIRING_K).matched
            if test.startswith("selection"):
                values[test] = matched
            else:
                values[test] = matched >= selection_on(conn, code, rs, COMPARISON_K).matched
    listing_day = (r - timedelta(days=1)).isoformat()
    tests = ("alignment_median_gap", "alignment_separation", "alignment_closest_is_d_plus_1")
    priced = _priced_on(conn)
    known = {x[0] for x in conn.execute("SELECT asset_id FROM listing_snapshot")} | set(priced)
    names = rebalance_assets(conn, rs, known, priced)
    quotes = {key: v for key, v in market_caps(conn).items() if key[0] in names}
    has_listing = conn.execute("SELECT 1 FROM listing_snapshot WHERE as_of_date=?", (listing_day,)).fetchone()
    evidence = alignment_on(conn, listing_day, quotes) if has_listing else None
    # every one of the four stamps must be there: an absent stamp would make D+1 "closest" by default
    if evidence is None or min(s.n for s in evidence.stats) < max(MIN_ALIGNMENT_NAMES, MIN_NAMES):
        for test in tests:
            pending[test] = f"the listing dated {listing_day} or quotes at all of D-1..D+2 are not there"
    else:
        by = {s.offset: s.median_abs_gap for s in evidence.stats}
        values["alignment_median_gap"] = by[1]
        values["alignment_separation"] = min(by[o] for o in OFFSETS if o != 1) / by[1]
        values["alignment_closest_is_d_plus_1"] = evidence.best_offset == 1
        detail["min_alignment_names"] = min(s.n for s in evidence.stats)
    return values, pending, detail


MONTH_TESTS = ("replica_mean_gap", "replica_daily_error", "reconstruction_daily_error", "frozen_misses_more")


def month_data(conn: sqlite3.Connection, r: date) -> dict[str, Any] | str:
    """The completeness figures of a month, or why it cannot be measured."""
    end = next_month(r)
    days = _days(r, end)
    for code in CODES:
        have = [
            x[0]
            for x in conn.execute(
                "SELECT as_of_date FROM index_snapshot WHERE index_code=? ORDER BY 1", (code,)
            )
        ]
        if have != days:
            return f"{code}: {len(have)} of {len(days)} daily index rows from {r} to {end}"
    for day, k in ((r, PAIRING_K), (end, PAIRING_K)):
        if _listing(conn, day.isoformat(), k) is None:
            return f"the listing paired with {day} is not there"
    return {"days": days}


def measure_month(conn: sqlite3.Connection, r: date) -> tuple[dict[str, Any], dict[str, str], dict[str, Any]]:
    """The checks over R's month. Returns (values, pending reasons, data-quality figures and detail)."""
    values: dict[str, Any] = {}
    detail: dict[str, Any] = {}
    ready = month_data(conn, r)
    if isinstance(ready, str):
        return {}, {f"{t}.{c}": ready for t in MONTH_TESTS for c in CODES}, {}
    panel = load_panel(conn)
    quoted = {
        (a, d)
        for a, d in conn.execute("SELECT asset_id, as_of_date FROM asset_price WHERE market_cap IS NOT NULL")
    }
    for code in CODES:
        live = build(conn, code, VARIANT, PAIRING_K)
        frozen = build(conn, code, VARIANT, PAIRING_K, supply="frozen")
        held = live.baskets[r.isoformat()]
        detail[f"max_held_names_without_quote.{code}"] = max(
            sum((a, d) not in quoted for a in held) for d in live.dates
        )
        pub = 100 * live.published / live.published[0]
        gap = np.abs(live.level / pub - 1)[1:]
        daily = np.abs(live.level[1:] / live.level[:-1] - pub[1:] / pub[:-1])
        values[f"replica_mean_gap.{code}"] = 100 * float(np.mean(gap))
        values[f"replica_daily_error.{code}"] = 100 * float(np.mean(daily))
        recon = reconstruct(panel, code)
        residual = recon.residual[1:]
        detail[f"max_unpriced_weight_pct.{code}"] = 100 * float(np.max(recon.unpriced_weight[1:]))
        values[f"reconstruction_daily_error.{code}"] = 100 * float(np.mean(np.abs(residual)))
        live_miss = abs(_month_move(live.level) - _month_move(pub))
        frozen_miss = abs(_month_move(frozen.level) - _month_move(pub))
        values[f"frozen_misses_more.{code}"] = frozen_miss > live_miss
        detail[f"monthly_miss_pct.{code}"] = {"live": live_miss, "frozen": frozen_miss}
        skipped = [s for d, s, _a, _k in live.dropped if d == r.isoformat()]
        detail[f"unpriceable_names.{code}"] = skipped
        # a thin fetch would make the replica substitute silently: the count is a data limit
        detail[f"max_unpriceable_at_rebalance.{code}"] = len(skipped)
    return values, {}, detail


def measure(conn: sqlite3.Connection, r: date) -> tuple[dict[str, Any], dict[str, str], dict[str, Any]]:
    values, pending, at_detail = measure_rebalance(conn, r)
    month, month_pending, detail = measure_month(conn, r)
    return {**values, **month}, {**pending, **month_pending}, {**at_detail, **detail}


# ---- comparing -------------------------------------------------------------------------------------------


def level_passes(value: Any, bound: Any, direction: str) -> bool:
    """Equal to the worst value of history passes."""
    return bool(value >= bound) if direction == "at_least" else bool(value <= bound)


def binomial_cdf(x: int, m: int, p: float) -> float:
    return float(sum(math.comb(m, i) * p**i * (1 - p) ** (m - i) for i in range(x + 1)))


def frequency_status(yes: int, months: int, p: float) -> tuple[str, float]:
    """'rejected', 'not rejected', or 'cannot reject yet' (while even no 'yes' at all would not reach it)."""
    tail = binomial_cdf(yes, months, p)
    if binomial_cdf(0, months, p) >= ALPHA:
        return "cannot reject yet", tail
    return ("rejected" if tail < ALPHA else "not rejected"), tail


def months_needed(p: float) -> int:
    """The fewest scored months at which a frequency claim could be rejected at all."""
    return math.floor(math.log(ALPHA) / math.log(1 - p)) + 1


ALIGNMENT_TESTS = ("alignment_median_gap", "alignment_separation", "alignment_closest_is_d_plus_1")


def not_scorable(registration: dict[str, Any], detail: dict[str, Any]) -> dict[str, str]:
    """Tests whose data is worse than history ever was: a thin fetch must not pass or fail quietly. A key
    starting "max_" gives the most allowed, "min_" the least."""
    out: dict[str, str] = {}
    for key, limit in registration["data_limits"].items():
        if key not in detail:
            continue
        least = key.startswith("min_")
        if (detail[key] < limit["bound"]) if least else (detail[key] > limit["bound"] + 1e-9):
            extreme = "fewest" if least else "most"
            what = f"{key} is {detail[key]:.4g}; the {extreme} in history is {limit['bound']:.4g}"
            if least:
                out.update(dict.fromkeys(ALIGNMENT_TESTS, what))
            else:
                code = key.rsplit(".", 1)[1]
                out.update({f"{test}.{code}": what for test in MONTH_TESTS})
    return out


def evaluate(
    registration: dict[str, Any],
    values: dict[str, Any],
    pending: dict[str, str],
    detail: dict[str, Any],
    earlier: dict[str, list[tuple[str, bool]]],
    r: str,
) -> list[dict[str, Any]]:
    blocked = not_scorable(registration, detail)
    out: list[dict[str, Any]] = []
    for test in registration["tests"]:
        tid = test["id"]
        row: dict[str, Any] = {"id": tid, "kind": test["kind"]}
        if tid in blocked:
            out.append({**row, "result": "not scorable", "reason": blocked[tid]})
            continue
        if tid not in values:
            out.append({**row, "result": "pending", "reason": pending.get(tid, "no data")})
            continue
        value = values[tid]
        row["value"] = value
        if test["kind"] == "frequency":
            history = [bool(v) for _d, v in earlier.get(tid, [])] + [bool(value)]
            status, tail = frequency_status(sum(history), len(history), test["p"])
            row.update(
                this_month="held" if value else "did not hold",
                scored_months=len(history),
                months_held=sum(history),
                historical_rate=test["p"],
                probability_of_this_few_or_fewer=tail,
                months_needed_to_reject=test["months_needed_to_reject"],
                result={"rejected": "FAIL", "not rejected": "pass", "cannot reject yet": "cannot reject yet"}[
                    status
                ],
            )
        else:
            bound = test["bound"]
            ok = (
                bool(value) is True
                if test["kind"] == "deterministic"
                else level_passes(value, bound, test["direction"])
            )
            row.update(bound=bound, direction=test.get("direction"), result="pass" if ok else "FAIL")
            if test["kind"] == "level":
                past = [v for _unit, v in test["history"]]
                higher_is_better = test["direction"] == "at_least"
                n_worse = sum((v < value) if higher_is_better else (v > value) for v in past)
                row["historical_units_worse_than_this"] = f"{n_worse} of {len(past)}"
        out.append(row)
    return out


# ---- the freeze ------------------------------------------------------------------------------------------

# every function and constant a result depends on: module -> names
FROZEN_FUNCTIONS: dict[str, tuple[str, ...]] = {
    "heft.engine.replica": ("is_excluded_tag", "ranked_candidates", "build"),
    "heft.engine.conformance": ("is_stablecoin_tag", "selection_on"),
    "heft.engine.alignment": ("_sig", "offset_stats", "best_offset", "market_caps", "alignment_on"),
    "heft.engine.reconstruct": ("growth_matrix", "published_return", "reconstruct"),
    "heft.engine.data": ("load_panel",),
    "heft.pairing": ("listing_date_for", "listing_for_rebalance", "rebalance_dates"),
    "heft.normalize": ("normalize_index", "normalize_prices", "normalize_listings", "rebuild_assets"),
    "heft.unseen": (
        "_priced_on",
        "_listing",
        "_days",
        "next_month",
        "measure",
        "selectable",
        "members",
        "rebalance_assets",
        "window_assets",
        "slice_window",
        "_month_move",
        "measure_rebalance",
        "month_data",
        "measure_month",
        "level_passes",
        "binomial_cdf",
        "frequency_status",
        "months_needed",
        "not_scorable",
        "evaluate",
        "earlier_results",
        "score",
        "failed",
        "window_plan",
    ),
}
FROZEN_CONSTANTS: dict[str, tuple[str, ...]] = {
    "heft.engine.replica": ("TOP_N",),
    "heft.engine.alignment": ("OFFSETS", "MAX_RANK", "MIN_NAMES"),
    "heft.unseen": (
        "PAIRING_K",
        "COMPARISON_K",
        "VARIANT",
        "MIN_ALIGNMENT_NAMES",
        "ALPHA",
        "MONTH_TESTS",
        "ALIGNMENT_TESTS",
    ),
}


def _canonical_ast(node: Any) -> Any:
    """The logic of a syntax tree, independent of comments, layout, docstrings and the Python version."""
    if isinstance(node, ast.AST):
        fields = {}
        for name in node._fields:
            value = getattr(node, name, None)
            if name == "body" and isinstance(node, ast.FunctionDef | ast.ClassDef) and value:
                first = value[0]
                if isinstance(first, ast.Expr) and isinstance(getattr(first, "value", None), ast.Constant):
                    value = value[1:]
            if value is not None and value != []:
                fields[name] = _canonical_ast(value)
        return [type(node).__name__, fields]
    if isinstance(node, list):
        return [_canonical_ast(x) for x in node]
    return node if isinstance(node, str | int | float | bool) else repr(node)


def logic_hash(function: Callable[..., Any]) -> str:
    tree = ast.parse(textwrap.dedent(inspect.getsource(function)))
    return hashlib.sha256(json.dumps(_canonical_ast(tree.body[0]), sort_keys=True).encode()).hexdigest()


def frozen_code() -> dict[str, str]:
    out: dict[str, str] = {}
    for module, names in FROZEN_FUNCTIONS.items():
        m = importlib.import_module(module)
        for name in names:
            out[f"{module}.{name}"] = logic_hash(getattr(m, name))
    for module, names in FROZEN_CONSTANTS.items():
        m = importlib.import_module(module)
        for name in names:
            value = json.dumps(getattr(m, name), sort_keys=True)
            out[f"{module}.{name}"] = hashlib.sha256(value.encode()).hexdigest()
    return out


# ---- the history the thresholds come from ------------------------------------------------------------------


def history_rebalances(conn: sqlite3.Connection) -> tuple[list[date], list[date]]:
    """(every rebalance in the data, those whose whole month is in the data)."""
    last = date.fromisoformat(conn.execute("SELECT MAX(as_of_date) FROM index_snapshot").fetchone()[0])
    out: list[date] = []
    r = date.fromisoformat(HISTORY_START)
    while r <= last:
        out.append(r)
        r = next_month(r)
    return out, [r for r in out if next_month(r) <= last]


def derive_history(conn: sqlite3.Connection) -> tuple[dict[str, list[list[Any]]], dict[str, list[list[Any]]]]:
    """Every test's value on every historical unit, and the data-quality figures, each measured on that
    unit's own slice by the same functions that will measure a new one."""
    rebalances, complete = history_rebalances(conn)
    values: dict[str, list[list[Any]]] = {}
    quality: dict[str, list[list[Any]]] = {}
    for r in rebalances:
        window = slice_window(conn, r)
        at, _pending, at_detail = measure_rebalance(window, r)
        for tid, v in at.items():
            values.setdefault(tid, []).append([r.isoformat(), v])
        for key, v in at_detail.items():
            quality.setdefault(key, []).append([r.isoformat(), v])
        if r in complete:
            month, _p, detail = measure_month(window, r)
            for tid, v in month.items():
                values.setdefault(tid, []).append([r.isoformat(), v])
            for key, v in detail.items():
                if key.startswith("max_"):
                    quality.setdefault(key, []).append([r.isoformat(), v])
        window.close()
    return values, quality


# ---- checking the registration -----------------------------------------------------------------------------


def load_registration(path: Path = REGISTRATION) -> dict[str, Any]:
    if not path.exists():
        raise UnseenError(f"no registration at {path}")
    out: dict[str, Any] = json.loads(path.read_text(encoding="utf-8"))
    return out


def check_registration(registration: dict[str, Any]) -> list[str]:
    """Problems, if any: the frozen code is unchanged and every bound follows from its recorded history."""
    problems: list[str] = []
    model = registration["model"]
    if (model["method_version"], model["pairing_k"], model["variant"]) != (
        METHOD_VERSION,
        PAIRING_K,
        VARIANT,
    ):
        problems.append("the method version, pairing or rule variant is not the registered one")
    if registration["first_eligible_rebalance"] != FIRST_ELIGIBLE.isoformat():
        problems.append("the first eligible rebalance differs")
    now = frozen_code()
    recorded = registration["frozen_code"]
    changed = sorted(k for k in set(now) | set(recorded) if now.get(k) != recorded.get(k))
    if changed:
        problems.append(f"FROZEN CODE CHANGED since registration: {', '.join(changed)}")
    for test in registration["tests"]:
        history = [v for _unit, v in test["history"]]
        if test["kind"] == "level":
            worst = min(history) if test["direction"] == "at_least" else max(history)
            if test["bound"] != worst:
                problems.append(f"{test['id']}: the bound is not the worst value of its recorded history")
        elif test["kind"] == "deterministic":
            if not all(history) or test["bound"] is not True:
                problems.append(f"{test['id']}: did not hold on every historical unit")
        else:
            yes, n = sum(map(bool, history)), len(history)
            p = (yes + 1) / (n + 2)
            if (test["yes"], test["n"], test["p"]) != (yes, n, p) or test[
                "months_needed_to_reject"
            ] != months_needed(p):
                problems.append(f"{test['id']}: the rate does not follow from its recorded history")
    for key, limit in registration["data_limits"].items():
        worst = (min if key.startswith("min_") else max)(v for _unit, v in limit["history"])
        if limit["bound"] != worst:
            problems.append(f"{key}: the data limit is not the worst value of its history")
    return problems


def compare_history(registration: dict[str, Any], conn: sqlite3.Connection) -> list[str]:
    """Recompute the whole recorded history from data; only meaningful on the in-sample dataset."""
    values, quality = derive_history(conn)
    problems: list[str] = []

    def differs(a: list[list[Any]], b: list[list[Any]]) -> bool:
        return len(a) != len(b) or any(
            x[0] != y[0]
            or (isinstance(x[1], float) and not math.isclose(x[1], y[1], rel_tol=1e-9, abs_tol=1e-12))
            or (not isinstance(x[1], float) and x[1] != y[1])
            for x, y in zip(a, b, strict=False)
        )

    for test in registration["tests"]:
        if differs(test["history"], values.get(test["id"], [])):
            problems.append(f"{test['id']}: the recorded history does not recompute")
    for key, limit in registration["data_limits"].items():
        if differs(limit["history"], quality.get(key, [])):
            problems.append(f"{key}: the recorded data limit history does not recompute")
    return problems


# The registration records its dataset as a heft-values-1 fingerprint. The published export now carries
# heft-values-2, which splits the tags into two sections, so the same values have other hashes there. These
# are the in-sample dataset's heft-values-2 section hashes. Not part of the registration and not frozen: it
# only recognises an export. A test computes both formats from the archive and ties this to the registered
# overall.
IN_SAMPLE_VALUES_2 = {
    "core": "8acc232f6f30a60151961c9fce65eb2ddc30c4d38b5c292755ba25b7898cc32f",
    "selection": "10e3108e2c00d0f032d3aab1e879278f4b03e6a2205470658d9afacd045f031d",
    "other_tags": "78b2a17f8d72680366c0415edc699e4b7841fdc87b9ef6f6f114263e69fc379b",
    "names": "3d5638b7d453829fa1368a72ceaaa3c40dea420c4b6c573a4c22489086b87d28",
}


def check_against_export(registration: dict[str, Any], export: Path) -> tuple[list[str], list[str]]:
    """Without the archive: the recorded history against the published export, for what the export holds.
    Only meaningful while the export is the in-sample dataset. Returns (problems, what was checked)."""
    fp = json.loads((export / "fingerprint.json").read_text())
    held = {name: section["sha256"] for name, section in fp["sections"].items()}
    registered = registration["in_sample"]["fingerprint_sections"]
    same = held == IN_SAMPLE_VALUES_2 and all(held[n] == registered[n] for n in ("core", "names"))
    if not same and fp["overall"] != registration["in_sample"]["fingerprint_overall"]:
        return [], ["the committed export is no longer the in-sample dataset: no export cross-check"]
    problems: list[str] = []
    checked: list[str] = []
    history = {t["id"]: t["history"] for t in registration["tests"]}
    tests = {t["id"]: t for t in registration["tests"]}
    conformance = json.loads((export / "conformance.json").read_text())
    for sel in conformance["selection"]:
        tid = f"selection_matched.{sel['index_code']}"
        if history[tid] != [[d["date"], d["matched"]] for d in sel["dates"]]:
            problems.append(f"{tid}: history differs from conformance.json")
        checked.append(tid)
    periods = conformance["pairing_comparison"]["periods"]
    for code in CODES:
        tid = f"pairing_k0_at_least_k1.{code}"
        mine = [p for p in periods if p["index_code"] == code]
        if tests[tid]["yes"] != sum(p["primary_better"] + p["equal"] for p in mine) or tests[tid]["n"] != sum(
            p["n"] for p in mine
        ):
            problems.append(f"{tid}: counts differ from conformance.json's pairing comparison")
        checked.append(f"{tid} (counts)")
    for ix in json.loads((export / "ablation.json").read_text())["indices"]:
        tid = f"frozen_misses_more.{ix['index_code']}"
        if history[tid] != [[m["start_date"], m["frozen_farther"]] for m in ix["monthly"]["months"]]:
            problems.append(f"{tid}: history differs from ablation.json")
        checked.append(tid)
    return problems, checked


# ---- fetching a new window (keyless) -----------------------------------------------------------------------


def window_plan(r: date, stage: str) -> dict[str, Any]:
    """What a fetch asks for, apart from the asset ids, which follow from the listings and index rows."""
    end = next_month(r)
    listings = [r - timedelta(days=1), r]
    if stage == "month":
        listings.append(end - timedelta(days=1))
    quote_end = end if stage == "month" else r + timedelta(days=1)
    return {
        "index": [r, end if stage == "month" else r + timedelta(days=1)],
        "listings": sorted(set(listings)),
        "quotes": [r - timedelta(days=2), quote_end],
        # every stamp and listing above exists from this day on
        "available_from": (end if stage == "month" else r + timedelta(days=1)) + timedelta(days=1),
    }


def prepare_window_dir(into: Path, r: date, stage: str, *, resume: bool) -> None:
    """A fetch goes into a new, empty folder, or, with `resume`, continues the folder that an unfinished
    fetch of the SAME rebalance and stage left. Anything else is refused before a request is sent, so two
    windows can never share an archive."""
    run = {"kind": WINDOW_KIND, "rebalance": r.isoformat(), "stage": stage}
    marker = into / WINDOW_MARKER
    occupied = into.exists() and any(into.iterdir())
    if not occupied:
        if resume:
            raise UnseenError(f"there is nothing to resume in {into}; run without --resume to start there")
        into.mkdir(parents=True, exist_ok=True)
        marker.write_text(json.dumps(run) + "\n")
        return
    if not marker.is_file():
        raise UnseenError(f"{into} is not empty and was not made by `heft unseen fetch`; choose a new folder")
    held = marker.read_text().strip()
    try:
        same = json.loads(held) == run
    except json.JSONDecodeError:
        same = False
    if not same:
        raise UnseenError(f"{into} holds another fetch ({held}); it cannot take {json.dumps(run)}")
    if not resume:
        raise UnseenError(f"{into} already holds this fetch; pass --resume to continue it")


async def fetch_window(
    into: Path,
    r: date,
    stage: str,
    *,
    resume: bool = False,
    today: date | None = None,
    progress: Callable[[str], None] = print,
    transport: httpx.AsyncBaseTransport | None = None,
    wait: Any = None,
) -> dict[str, Any]:
    """One window's data from CoinMarketCap's PUBLIC routes only: no key is read or sent. With `resume`,
    requests already answered in `into` are read from its archive instead of being sent again."""
    if stage not in ("rebalance", "month") or r.day != 1:
        raise UnseenError("--stage is rebalance or month, and --rebalance is the 1st of a month")
    plan = window_plan(r, stage)
    today = today or datetime.now(UTC).date()
    if today < plan["available_from"]:
        raise UnseenError(f"the {stage} data for {r} is not complete before {plan['available_from']}")
    prepare_window_dir(into, r, stage, resume=resume)
    conn = connect(into / "heft.sqlite")
    archive = Archive(into / "archive", conn)
    held = conn.execute(
        "SELECT COUNT(*) FROM raw_response WHERE http_status=200 AND api_error_code='0'"
    ).fetchone()[0]
    try:
        async with CMCClient(
            archive,
            keyless=True,
            min_interval=KEYLESS_INTERVAL_S,
            max_attempts=12,
            transport=transport,
            wait=wait,
        ) as client:
            for code in CODES:
                await ingest_index(client, archive, code, plan["index"][0], plan["index"][1], lambda _m: None)
            await ingest_listings(client, archive, plan["listings"], progress)
            normalize_all(conn, archive)
            quoted: set[int] = set()
            first, last = r.isoformat(), plan["index"][1].isoformat()
            while need := sorted(window_assets(conn, first, last, quoted, _priced_on(conn)) - quoted):
                progress(f"[derive] quotes for {len(need)} assets")
                await ingest_prices(
                    client, archive, need, plan["quotes"][0], plan["quotes"][1], lambda _m: None
                )
                quoted |= set(need)
                normalize_all(conn, archive)
            return {
                "requests": client.requests_made,
                "retries": client.retries,
                "assets": len(quoted),
                "already_held": held,
            }
    finally:
        conn.close()


# ---- scoring ------------------------------------------------------------------------------------------


def earlier_results(results: Path, before: str) -> tuple[dict[str, list[tuple[str, bool]]], list[str]]:
    """For each frequency test, the FIRST recorded value of every earlier rebalance; and the eligible
    rebalances before `before` that have no result at all."""
    first: dict[tuple[str, str], tuple[str, Any]] = {}
    scored: set[str] = set()
    for path in sorted(results.glob("*.json")) if results.exists() else []:
        doc = json.loads(path.read_text())
        scored.add(doc["rebalance"])
        for row in doc["tests"]:
            if row["kind"] == "frequency" and "value" in row and doc["rebalance"] < before:
                key = (row["id"], doc["rebalance"])
                if key not in first or doc["scored_at"] < first[key][0]:
                    first[key] = (doc["scored_at"], row["value"])
    out: dict[str, list[tuple[str, bool]]] = {}
    for (tid, rebalance), (_at, value) in sorted(first.items()):
        out.setdefault(tid, []).append((rebalance, bool(value)))
    gaps, r = [], FIRST_ELIGIBLE
    while r.isoformat() < before:
        if r.isoformat() not in scored:
            gaps.append(r.isoformat())
        r = next_month(r)
    return out, gaps


def score(
    data_dir: Path,
    r: date,
    *,
    registration_path: Path = REGISTRATION,
    results: Path = RESULTS,
    dry_run: bool = False,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Measure R's window from `data_dir` (only read) and compare with the registration. Unless this is an
    in-sample dry run, the result is written to `results` and never overwritten."""
    registration = load_registration(registration_path)
    problems = check_registration(registration)
    if problems:
        raise UnseenError("the registration is not intact, nothing was scored: " + "; ".join(problems))
    if r.day != 1:
        raise UnseenError("a rebalance is the 1st of a month")
    if r < FIRST_ELIGIBLE and not dry_run:
        raise UnseenError(
            f"{r} is not out of sample (the first eligible rebalance is {FIRST_ELIGIBLE}); "
            "--in-sample-dry-run measures it without recording a result"
        )
    with rebuilt_from_archive(data_dir) as source:
        window = slice_window(source, r)
    values, pending, detail = measure(window, r)
    earlier, gaps = ({}, []) if dry_run else earlier_results(results, r.isoformat())
    rows = evaluate(registration, values, pending, detail, earlier, r.isoformat())
    if not any("value" in row for row in rows):
        reasons = sorted({row["reason"] for row in rows if "reason" in row})
        raise UnseenError(
            f"nothing could be measured for {r} from {data_dir}, and nothing was recorded: "
            + "; ".join(reasons)
        )
    fp = compute_fingerprint(window)
    now = now or datetime.now(UTC)
    result = {
        "registration": registration["registration"],
        "registration_sha256": hashlib.sha256(registration_path.read_bytes()).hexdigest(),
        "in_sample_dry_run": dry_run,
        "rebalance": r.isoformat(),
        "scored_at": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "window_fingerprint": {n: s.sha256 for n, s in fp.sections.items()},
        "eligible_rebalances_without_a_result": gaps,
        "tests": rows,
        "detail": detail,
    }
    if not dry_run:
        results.mkdir(parents=True, exist_ok=True)
        path = results / f"{r.isoformat()}-{now.strftime('%Y%m%dT%H%M%SZ')}.json"
        with path.open("x", encoding="utf-8") as f:  # "x": an existing result is never overwritten
            f.write(json.dumps(result, indent=1) + "\n")
        result["written_to"] = str(path)
    return result


def render(result: dict[str, Any]) -> str:
    head = (
        "IN-SAMPLE DRY RUN (not a result; nothing recorded)"
        if result["in_sample_dry_run"]
        else "OUT-OF-SAMPLE RESULT"
    )
    lines = [f"{head}: rebalance {result['rebalance']}, registration {result['registration']}"]
    for t in result["tests"]:
        if "value" not in t:
            lines.append(f"  {t['result'].upper():18s} {t['id']}: {t['reason']}")
            continue
        shown = f"{t['value']:.6g}" if isinstance(t["value"], float) else str(t["value"])
        if t["kind"] == "frequency":
            extra = (
                f"this month {t['this_month']}; {t['months_held']} of {t['scored_months']} scored months, "
                f"historical rate {t['historical_rate']:.3f}; "
                f"can first reject at {t['months_needed_to_reject']} months"
            )
        elif t["kind"] == "deterministic":
            extra = "must be true"
        else:
            sign = ">=" if t["direction"] == "at_least" else "<="
            past = t["historical_units_worse_than_this"]
            extra = f"must be {sign} {t['bound']:.6g}; {past} past units did worse"
        lines.append(f"  {t['result']:18s} {t['id']} = {shown} ({extra})")
    if gaps := result["eligible_rebalances_without_a_result"]:
        lines.append(f"  eligible rebalances with NO result: {', '.join(gaps)}")
    return "\n".join(lines)


def failed(result: dict[str, Any]) -> bool:
    return any(t["result"] == "FAIL" for t in result["tests"])
