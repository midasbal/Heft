"""Input ablation: the exported runs against a second, separately written implementation; the headline
figures; what the file is not allowed to say; and that `heft verify` rejects tampering.

Export tests run on the committed real export; rebuilds need the local database. No mocks."""

from __future__ import annotations

import json
import math
import sqlite3
from collections.abc import Callable
from datetime import date, timedelta
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from pydantic import ValidationError

from heft import verify
from heft.config import data_paths
from heft.db import connect
from heft.engine.replica import LEVEL_DIGITS, build
from heft.export_schema import Ablation, AblationRun, AblationStats, MonthlySummary, Replica

from .test_verify import COMMITTED_EXPORT, copy_export, needs_export, refresh_manifest

LOCAL = data_paths()
needs_local = pytest.mark.skipif(not LOCAL.db.exists(), reason="no local heft archive")
RUN_IDS = ["freeze_supply", "no_rebalancing", "buy_and_hold", "buy_and_hold_ended_removed", "mcap_rank"]


def load() -> Ablation:
    return Ablation.model_validate_json((COMMITTED_EXPORT / "ablation.json").read_text())


# ---- a second implementation -------------------------------------------------------------------


def _stable(tag: str) -> bool:
    return ("stablecoin" in tag and tag != "stablecoin-protocol") or tag == "wrapped-tokens"


def second_implementation(
    conn: sqlite3.Connection,
    code: str,
    *,
    frozen: bool,
    monthly: bool,
    by_mcap: bool = False,
    drop_ended: bool = False,
) -> np.ndarray:
    """Chain-linked daily: level_t = level_{t-1} x (value of the held names today / yesterday), where a
    name's value is units x price (frozen: units = supply on the selection day, and they never change until
    the next selection) or its market cap (live). Missing quotes repeat the previous one."""
    size = 100 if code == "cmc100" else 20
    days = [
        r[0]
        for r in conn.execute("SELECT as_of_date FROM index_snapshot WHERE index_code=? ORDER BY 1", (code,))
    ]
    quotes: dict[int, dict[str, tuple[float, float]]] = {}
    for a, d, p, m in conn.execute(
        "SELECT asset_id, as_of_date, price, market_cap FROM asset_price WHERE market_cap IS NOT NULL"
    ):
        quotes.setdefault(a, {})[d] = (p, m)
    last_day = {a: max(d for d in q if d <= days[-1]) for a, q in quotes.items() if min(q) <= days[-1]}

    def select(day: str) -> list[int]:
        listed = (date.fromisoformat(day) - timedelta(days=1)).isoformat()
        rows = conn.execute(
            "SELECT asset_id, tags_json, cmc_rank, market_cap FROM listing_snapshot WHERE as_of_date=?",
            (listed,),
        ).fetchall()
        key = (lambda r: (-(r[3] or 0), r[2])) if by_mcap else (lambda r: r[2])
        eligible = [
            r[0]
            for r in sorted(rows, key=key)
            if not any(_stable(t) for t in json.loads(r[1])) and day in quotes.get(r[0], {})
        ]
        return eligible[:size]

    level = [100.0]
    units: dict[int, float] = {}
    seen: dict[int, tuple[float, float]] = {}

    def start(day: str) -> None:
        units.clear()
        for a in select(day):
            price, mcap = quotes[a][day]
            units[a] = mcap / price if frozen else 1.0
            seen[a] = quotes[a][day]

    start(days[0])
    for prev, day in zip(days, days[1:], strict=False):
        if drop_ended:  # taken out after its last quoted day; nobody else's units move
            for a in [a for a in units if last_day[a] == prev]:
                del units[a]
        column = 0 if frozen else 1
        before = sum(units[a] * seen[a][column] for a in units)
        for a in units:
            seen[a] = quotes[a].get(day, seen[a])
        level.append(level[-1] * sum(units[a] * seen[a][column] for a in units) / before)
        if monthly and day.endswith("-01"):
            start(day)
    return np.array(level)


SECOND = {
    "freeze_supply": {"frozen": True, "monthly": True},
    "no_rebalancing": {"frozen": False, "monthly": False},
    "buy_and_hold": {"frozen": True, "monthly": False},
    "buy_and_hold_ended_removed": {"frozen": True, "monthly": False, "drop_ended": True},
    "mcap_rank": {"frozen": False, "monthly": True, "by_mcap": True},
}


@needs_local
@needs_export
@pytest.mark.parametrize("code", ["cmc100", "cmc20"])
def test_every_exported_run_matches_a_second_implementation(code: str) -> None:
    conn = connect(LOCAL.db)
    runs = {r.id: r for r in next(i for i in load().indices if i.index_code == code).runs}
    assert list(runs) == RUN_IDS
    for run_id, how in SECOND.items():
        mine = second_implementation(conn, code, **how)
        np.testing.assert_allclose(mine, runs[run_id].level, rtol=0, atol=2e-6, err_msg=run_id)


@needs_local
@needs_export
def test_removing_an_ended_series_leaves_the_other_frozen_supplies_alone() -> None:
    """A scratch prototype re-read every remaining name's supply on each removal day and reported 2.072%
    for CMC100. Kept-frozen supply gives 1.623%: on the first removal day the level must move with the
    OLD units, and the day after only the removed name may be missing."""
    conn = connect(LOCAL.db)
    held = build(conn, "cmc100", "pure", 0, supply="frozen", rebalancing="none")
    cut = build(conn, "cmc100", "pure", 0, supply="frozen", rebalancing="none", ended_series="removed")
    gone = {a: held.dates.index(d) for d, a in cut.removed}
    assert sorted(held.dates[t] for t in gone.values()) == ["2025-01-13", "2025-03-24"]
    t = min(gone.values())
    np.testing.assert_array_equal(held.level[: t + 1], cut.level[: t + 1])
    base = held.baskets[held.dates[0]]
    supply0 = {}
    prices: dict[int, dict[str, float]] = {}
    for a, d, p, m in conn.execute(
        "SELECT asset_id, as_of_date, price, market_cap FROM asset_price WHERE market_cap IS NOT NULL"
    ):
        prices.setdefault(a, {})[d] = p
        if d == held.dates[0]:
            supply0[a] = m / p
    rest = [a for a in base if gone.get(a) != t]
    ratio = sum(supply0[a] * prices[a][held.dates[t + 1]] for a in rest) / sum(
        supply0[a] * prices[a][held.dates[t]] for a in rest
    )
    assert cut.level[t + 1] / cut.level[t] == pytest.approx(ratio, rel=1e-12)


@needs_local
@needs_export
def test_switches_at_their_defaults_leave_the_replica_exactly_as_shipped() -> None:
    conn = connect(LOCAL.db)
    shipped = Replica.model_validate_json((COMMITTED_EXPORT / "replica.json").read_text())
    for v in shipped.variants:
        r = build(
            conn,
            v.index_code,
            v.variant,
            0,
            supply="live",
            rebalancing="monthly",
            rank_key="cmc_rank",
            ended_series="carried",
        )
        assert [float(x) for x in np.round(r.level, LEVEL_DIGITS)] == v.level
        assert r.removed == []


# ---- the figures the page will rest on ---------------------------------------------------------


@needs_export
def test_the_headline_monthly_figures() -> None:
    by = {i.index_code: i.monthly for i in load().indices}
    for code, farther, frozen, live in (("cmc100", 31, 0.159, 0.011), ("cmc20", 25, 0.109, 0.048)):
        m = by[code]
        assert (m.first_month, m.last_month, m.excluded_partial_month) == ("2024-01", "2026-10", "2026-11")
        assert (m.overall.months, m.overall.frozen_farther_months) == (34, farther)
        assert m.overall.median_frozen_miss_pct == pytest.approx(frozen, abs=0.0005)
        assert m.overall.median_live_miss_pct == pytest.approx(live, abs=0.0005)
        assert [q.period for q in m.by_year] == ["2024", "2025", "2026"]
        assert [q.months for q in m.by_year] == [12, 12, 10]
    years = by["cmc100"].by_year
    # two different by-year series: do not swap one for the other
    assert [round(q.median_frozen_miss_pct, 2) for q in years] == [0.19, 0.18, 0.11]
    assert [round(-q.median_frozen_minus_live_move_pct, 2) for q in years] == [0.20, 0.17, 0.09]


@needs_export
def test_run_statistics_and_the_two_metrics_that_disagree() -> None:
    ab = load()
    want = {  # mean level gap %, mean daily error pp
        "cmc100": {"freeze_supply": (3.076, 0.0271), "no_rebalancing": (0.574, 0.0365),
                   "buy_and_hold": (1.613, 0.0559), "buy_and_hold_ended_removed": (1.623, 0.0553),
                   "mcap_rank": (0.049, 0.0160)},
        "cmc20": {"freeze_supply": (1.639, 0.0328), "no_rebalancing": (0.442, 0.0392),
                  "buy_and_hold": (1.268, 0.0463), "buy_and_hold_ended_removed": (1.268, 0.0461),
                  "mcap_rank": (0.150, 0.0309)},
    }  # fmt: skip
    for ix in ab.indices:
        for r in ix.runs:
            gap, daily = want[ix.index_code][r.id]
            assert r.stats.mean_abs_level_gap_pct == pytest.approx(gap, abs=0.0005), r.id
            assert r.stats.mean_abs_daily_error_pp == pytest.approx(daily, abs=0.00005), r.id
        run = {r.id: r.stats for r in ix.runs}
        # the caveat, in the data, for this window: the order of these two flips between the metrics
        both, alone = run["buy_and_hold"], run["freeze_supply"]
        assert both.mean_abs_level_gap_pct < alone.mean_abs_level_gap_pct
        assert both.mean_abs_daily_error_pp > alone.mean_abs_daily_error_pp


@needs_export
def test_ended_series_substitute_and_ranking_footnote_are_marked() -> None:
    ab = load()
    ix = ab.indices[0]
    runs = {r.id: r for r in ix.runs}
    assert [(e.symbol, e.days_carried, e.removed_on) for e in runs["buy_and_hold"].ended_series] == [
        ("FTM", 675, None),
        ("MATIC", 605, None),
    ]
    assert [(e.symbol, e.removed_on) for e in runs["buy_and_hold_ended_removed"].ended_series] == [
        ("FTM", "2025-01-13"),
        ("MATIC", "2025-03-24"),
    ]
    base = runs["buy_and_hold"].baskets[0]
    assert [u.symbol for u in base.unpriceable] == ["1000SATS"]
    assert [ab.assets[str(a)] for a in base.substitute_ids] == ["RON"]
    assert [len(i.rank_key_difference.differing) for i in ab.indices] == [3, 1]
    assert [r.id for r in ix.references] == ["baseline", "pairing_k1"]
    for i in ab.indices:
        assert {(r.start_date, r.end_date) for r in [*i.runs, *i.references]} == {
            ("2024-01-01", "2026-11-19")
        }


# ---- what the file cannot say ------------------------------------------------------------------


def test_the_schema_has_no_place_for_shares_interactions_or_a_ranking_of_runs() -> None:
    assert list(AblationStats.model_fields) == [
        "mean_abs_level_gap_pct",
        "p95_abs_level_gap_pct",
        "mean_abs_daily_error_pp",
        "final_level_error_pct",
        "largest_gap_pct",
        "largest_gap_date",
    ]
    assert all(f.is_required() for f in AblationStats.model_fields.values())  # neither metric is optional
    schema = Ablation.model_json_schema()
    names = {k for d in [schema, *schema["$defs"].values()] for k in d.get("properties", {})}
    for banned in ("share", "interaction", "delta", "contribution", "effect", "order", "position", "score",
                   "worst", "best", "explained"):  # fmt: skip
        assert not [n for n in names if banned in n], banned
    assert "share" not in " ".join(MonthlySummary.model_fields)
    run = json.loads((COMMITTED_EXPORT / "ablation.json").read_text())["indices"][0]["runs"][0]
    for extra in ("share_of_fit", "interaction_pct", "rank_among_runs"):
        with pytest.raises(ValidationError):
            AblationRun.model_validate({**run, extra: 1.0})


@needs_export
def test_no_equal_weight_or_exclusion_run_and_no_repeated_reference_levels() -> None:
    raw = (COMMITTED_EXPORT / "ablation.json").read_text()
    assert "equal" not in raw.lower() and "exclusion" not in raw.lower()
    d = json.loads(raw)
    assert all("level" not in r for i in d["indices"] for r in i["references"])
    rp = json.loads((COMMITTED_EXPORT / "replica.json").read_text())
    shipped = [v["level"] for v in rp["variants"]] + [c["level"] for c in rp["comparison"]]
    assert all(r["level"] not in shipped for i in d["indices"] for r in i["runs"])


# ---- heft verify -------------------------------------------------------------------------------


def _drop_month(d: dict[str, Any]) -> None:
    d["indices"][1]["monthly"]["months"].pop()


TAMPER: list[tuple[str, Callable[[dict[str, Any]], object]]] = [
    ("daily error", lambda d: d["indices"][0]["runs"][0]["stats"].update(mean_abs_daily_error_pp=0.01)),
    ("reference gap",
     lambda d: d["indices"][1]["references"][0]["stats"].update(mean_abs_level_gap_pct=0.01)),
    ("largest gap date", lambda d: d["indices"][0]["runs"][2]["stats"].update(largest_gap_date="2025-01-01")),
    ("shared first month", lambda d: d["indices"][0]["runs"][1]["level"].__setitem__(10, 101.0)),
    ("later level", lambda d: d["indices"][0]["runs"][0]["level"].__setitem__(600, 100.0)),
    ("monthly miss", lambda d: d["indices"][0]["monthly"]["months"][3].update(frozen_miss_pct=0.5)),
    ("farther flag", lambda d: d["indices"][0]["monthly"]["months"][3].update(frozen_farther=False)),
    ("monthly count", lambda d: d["indices"][0]["monthly"]["overall"].update(frozen_farther_months=34)),
    ("year median", lambda d: d["indices"][0]["monthly"]["by_year"][2].update(median_frozen_miss_pct=0.2)),
    ("dropped month", _drop_month),
    ("relabelled setting", lambda d: d["indices"][0]["runs"][0]["settings"].update(supply="live")),
    ("basket under frozen supply",
     lambda d: d["indices"][0]["runs"][0]["baskets"][4]["asset_ids"].__setitem__(0, 999999)),
    ("hidden substitute",
     lambda d: d["indices"][0]["references"][0]["baskets"][0].update(substitute_ids=[])),
    ("ended days", lambda d: d["indices"][0]["runs"][2]["ended_series"][0].update(days_carried=1)),
    ("basket difference", lambda d: d["indices"][0]["rank_key_difference"]["differing"].pop()),
    ("added field", lambda d: d["indices"][0]["runs"][0].update(share_of_fit=0.6)),
]  # fmt: skip


@needs_export
def test_verify_passes_states_its_limit_and_rejects_each_tampering(tmp_path: Path) -> None:
    good = verify.check_ablation(COMMITTED_EXPORT)
    assert good.status == "pass", good.detail
    assert any(
        "cannot show that the exported levels came from the stated ablation" in f for f in good.figures
    )
    for what, edit in TAMPER:
        export = copy_export(tmp_path / what.replace(" ", "_"))
        d = json.loads((export / "ablation.json").read_text())
        edit(d)
        (export / "ablation.json").write_text(json.dumps(d, separators=(",", ":")))
        refresh_manifest(export, "ablation.json")
        if what == "added field":  # refused by the schema itself, before any arithmetic
            assert verify.check_export_files(export).status == "fail", what
        else:
            assert verify.check_ablation(export).status == "fail", what


@needs_export
def test_the_baseline_overlap_tie_actually_runs() -> None:
    """It once guarded on a field that is never null, and so checked nothing."""
    figures = verify.check_ablation(COMMITTED_EXPORT).figures
    tied = [f for f in figures if "baseline baskets agree with replica.json" in f]
    assert len(tied) == 2 and all(" 35 baseline baskets" in f for f in tied)
    assert tied[1].endswith("exactly") and "a bound" in tied[0]


def test_levels_are_finite_and_stats_are_numbers() -> None:
    for ix in load().indices:
        for r in ix.runs:
            assert all(math.isfinite(v) and v > 0 for v in r.level)
