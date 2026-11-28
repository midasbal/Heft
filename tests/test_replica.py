"""The first-principles replica: tracking numbers recompute from the export, the two CMC20 variants
reproduce, and an independent implementation of the method agrees with the engine.

The export tests run on the committed real export; the independent rebuild needs the local database
and skips without it. No mocks."""

from __future__ import annotations

import json
import math
import re
import sqlite3
from datetime import date, timedelta
from pathlib import Path

import numpy as np
import pytest

from heft import refetch, verify
from heft.config import data_paths
from heft.db import connect
from heft.engine.replica import OBSERVED_EXCLUSIONS, build
from heft.export_schema import IndexSeries, Replica

from .test_verify import COMMITTED_EXPORT, copy_export, needs_export, refresh_manifest

LOCAL = data_paths()
PAIRING_K = 0  # the quote-stamp offset in force (heft.pairing): the listing for rebalance R is dated R+K-1
#                (K=0: the listing dated R-1, stamped 00:00 UTC on R: the methodology instant)
needs_local = pytest.mark.skipif(not LOCAL.db.exists(), reason="no local heft archive")


def load() -> Replica:
    return Replica.model_validate_json((COMMITTED_EXPORT / "replica.json").read_text())


@needs_export
def test_tracking_numbers_recompute_from_the_exported_levels() -> None:
    rp = load()
    for v in rp.variants:
        s = IndexSeries.model_validate_json(
            (COMMITTED_EXPORT / "series" / f"{v.index_code}.json").read_text()
        )
        pub = np.array(s.published_value, dtype=float)
        lv = np.array(v.level)
        gap = np.log(lv / pub)
        assert v.stats.final_level_error_pct == pytest.approx(100 * (math.exp(gap[-1]) - 1), abs=1e-7)
        err = (lv[1:] / lv[:-1]) - (pub[1:] / pub[:-1])
        assert v.stats.mean_abs_daily_error_pp == pytest.approx(100 * np.mean(np.abs(err)), abs=1e-7)
        assert sum(v.hist.counts) == len(err)
        assert v.level[0] == pytest.approx(100.0)


@needs_export
def test_the_variants_reproduce_at_the_reference_instant_and_the_comparison_keeps_the_old_numbers() -> None:
    rp = load()
    by = {(v.index_code, v.variant): v for v in rp.variants}
    assert rp.rank_stamp_offset == 0
    assert by[("cmc20", "pure")].stats.final_level_error_pct == pytest.approx(0.628, abs=0.005)
    assert by[("cmc20", "observed")].stats.final_level_error_pct == pytest.approx(-0.149, abs=0.005)
    assert by[("cmc100", "pure")].stats.final_level_error_pct == pytest.approx(-0.071, abs=0.005)
    assert by[("cmc100", "pure")].stats.mean_abs_level_gap_pct == pytest.approx(0.048, abs=0.001)
    assert by[("cmc20", "observed")].exclusions == ["LEO", "XMR"]
    assert by[("cmc20", "pure")].exclusions == []
    assert all(abs(v.stats.final_level_error_pct) < 1.0 for v in rp.variants)  # inside the 1% gate
    # the comparison pairing (a snapshot a day later) is the pairing every earlier number was computed with
    cmp = {(c.index_code, c.variant): c for c in rp.comparison}
    assert all(c.rank_stamp_offset == 1 for c in cmp.values())
    assert cmp[("cmc100", "pure")].stats.final_level_error_pct == pytest.approx(0.200, abs=0.0005)
    assert cmp[("cmc100", "pure")].stats.mean_abs_level_gap_pct == pytest.approx(0.147, abs=0.001)
    assert cmp[("cmc20", "pure")].stats.final_level_error_pct == pytest.approx(0.829, abs=0.0005)
    assert cmp[("cmc20", "observed")].stats.final_level_error_pct == pytest.approx(0.100, abs=0.0005)
    # the documented-rule improvement for CMC100, and the disclosed exception for the CMC20 observed variant
    assert (
        by[("cmc100", "pure")].stats.mean_abs_level_gap_pct
        < cmp[("cmc100", "pure")].stats.mean_abs_level_gap_pct
    )
    assert (
        by[("cmc20", "observed")].stats.mean_abs_level_gap_pct
        > cmp[("cmc20", "observed")].stats.mean_abs_level_gap_pct
    )


@needs_export
def test_selection_gaps_are_the_named_ones() -> None:
    rp = load()
    # at the reference instant only 1000SATS, which the API never prices, cannot be held
    assert {g.symbol for g in rp.gaps} == {"1000SATS"}
    assert len(rp.gaps) == 6 and sum(1 for g in rp.gaps if g.in_published) == 5
    # the comparison pairing also skips EIGEN and WLFI (they launched after 00:00 on their rebalance day)
    cmp = next(c for c in rp.comparison if (c.index_code, c.variant) == ("cmc100", "pure"))
    assert {g.symbol for g in cmp.gaps} == {"1000SATS", "EIGEN", "WLFI"}
    assert {n.symbol for n in rp.ingested_for_replica} == {
        "MERL",
        "CVX",
        "AEVO",
        "GMX",
        "TRB",
        "WTHETA",
    }
    assert rp.not_modelled.cmc100_intraperiod_changes == 12
    assert rp.not_modelled.cmc100_short_member_days == 56


@needs_export
def test_verify_passes_and_fails_on_a_tampered_replica(tmp_path: Path) -> None:
    assert verify.check_replica(COMMITTED_EXPORT).status == "pass"
    export = copy_export(tmp_path)
    f = export / "replica.json"
    d = json.loads(f.read_text())
    d["variants"][2]["stats"]["final_level_error_pct"] = 0.0  # flatter the observed variant
    f.write_text(json.dumps(d, separators=(",", ":")))
    refresh_manifest(export, "replica.json")
    bad = verify.check_replica(export)
    assert bad.status == "fail"
    assert "final_level_error_pct" in bad.detail
    d = json.loads((COMMITTED_EXPORT / "replica.json").read_text())
    d["variants"][1]["level"][400] *= 1.01  # a level the stats no longer follow
    f.write_text(json.dumps(d, separators=(",", ":")))
    refresh_manifest(export, "replica.json")
    assert verify.check_replica(export).status == "fail"


def independent_replica(conn: sqlite3.Connection, code: str, banned: set[int]) -> float:
    """The method again, written separately: final level error against the published index."""
    n = 100 if code == "cmc100" else 20
    pub = {
        r[0]: r[1]
        for r in conn.execute("SELECT as_of_date, value FROM index_snapshot WHERE index_code=?", (code,))
    }
    days = sorted(pub)
    mc: dict[tuple[int, str], float] = {
        (a, d): m
        for a, d, m in conn.execute(
            "SELECT asset_id, as_of_date, market_cap FROM asset_price WHERE market_cap IS NOT NULL"
        )
    }
    # rebalances are the index's first date and month starts, not whatever listing dates exist
    rebal = {days[0]} | {d for d in days[1:] if d.endswith("-01")}
    level = base = 100.0
    basket: list[int] = []
    s0 = 1.0
    prev: dict[int, float] = {}
    for d in days:
        if basket:
            now = {a: mc.get((a, d), prev[a]) for a in basket}
            level = base * sum(now.values()) / s0
            prev = now
        if d in rebal:
            picks: list[int] = []
            listing_day = (date.fromisoformat(d) + timedelta(days=PAIRING_K - 1)).isoformat()
            for aid, tags, _rank in conn.execute(
                "SELECT asset_id, tags_json, cmc_rank FROM listing_snapshot"
                " WHERE as_of_date=? ORDER BY cmc_rank",
                (listing_day,),
            ):
                bad = any(
                    ("stablecoin" in t and t != "stablecoin-protocol") or t == "wrapped-tokens"
                    for t in json.loads(tags)
                )
                if bad or aid in banned or (aid, d) not in mc:
                    continue
                picks.append(aid)
                if len(picks) == n:
                    break
            basket, base = picks, level
            prev = {a: mc[(a, d)] for a in basket}
            s0 = sum(prev.values())
    return 100 * (level / pub[days[-1]] - 1)


@needs_local
def test_an_independent_implementation_agrees_with_the_exported_variants() -> None:
    conn = connect(LOCAL.db)
    by = {(v.index_code, v.variant): v for v in load().variants}
    cases = {("cmc100", "pure"): set(), ("cmc20", "pure"): set(), ("cmc20", "observed"): {3957, 328}}
    for (code, variant), banned in cases.items():
        got = independent_replica(conn, code, banned)
        assert got == pytest.approx(by[(code, variant)].stats.final_level_error_pct, abs=1e-4), (
            code,
            variant,
        )


@needs_local
@needs_export
def test_which_of_the_fetched_names_the_replica_actually_holds() -> None:
    """Section 06 states this and replica.json does not list every basket, so it is pinned here: rebuild
    every variant under both pairings. The page's not-held list must be exactly what is never held."""
    conn = connect(LOCAL.db)
    fetched = {n.asset_id: n.symbol for n in load().ingested_for_replica}
    held: set[int] = set()
    for code, variant in (("cmc100", "pure"), ("cmc20", "pure"), ("cmc20", "observed")):
        for k in (0, 1):
            for basket in build(conn, code, variant, k).baskets.values():
                held.update(basket)
    assert {s for a, s in fetched.items() if a in held} == {"AEVO", "CVX", "MERL", "TRB", "WTHETA"}
    not_held = {s for a, s in fetched.items() if a not in held}
    source = (Path(__file__).resolve().parents[1] / "web" / "src" / "lib" / "replica.ts").read_text()
    listed = re.search(r"FETCHED_NOT_HELD[^=]*= \[([^\]]*)\]", source)
    assert listed is not None
    assert set(re.findall(r"'(\w+)'", listed.group(1))) == not_held == {"GMX"}
    # and "only section 07's rebuild ranked by market cap picks it"
    ablation = json.loads((COMMITTED_EXPORT / "ablation.json").read_text())
    gmx = next(a for a, s in fetched.items() if s == "GMX")
    picks = {
        run["id"]
        for ix in ablation["indices"]
        for run in [*ix["runs"], *ix["references"]]
        for b in run["baskets"] or []
        if gmx in b["asset_ids"]
    }
    assert picks == {"mcap_rank"}
    # LUNA is no longer part of the published data
    assert conn.execute("SELECT COUNT(*) FROM asset_price WHERE asset_id=20314").fetchone()[0] == 0


@needs_export
def test_the_excluded_ids_are_the_assets_the_labels_name() -> None:
    selection = json.loads((COMMITTED_EXPORT / "conformance.json").read_text())["selection"]
    cmc20 = next(s for s in selection if s["index_code"] == "cmc20")
    named = {m["asset_id"]: m["symbol"] for m in cmc20["recurring_misses"]}
    assert OBSERVED_EXCLUSIONS["cmc20"] == {3957: "LEO", 328: "XMR"}
    assert {i: named[i] for i in OBSERVED_EXCLUSIONS["cmc20"]} == OBSERVED_EXCLUSIONS["cmc20"]


@needs_local
def test_renaming_or_reassigning_the_tickers_changes_no_basket_and_no_request(tmp_path: Path) -> None:
    """On a copy of the real database: LEO and XMR get other symbols, and their old symbols are handed to
    two assets at the top of the ranking. A rule that matched tickers would now exclude the wrong names."""
    source = sqlite3.connect(f"file:{LOCAL.db}?mode=ro", uri=True)
    copy = sqlite3.connect(tmp_path / "copy.sqlite")
    source.backup(copy)
    source.close()
    copy.close()
    conn = connect(tmp_path / "copy.sqlite")

    def view() -> tuple[object, ...]:
        runs = [build(conn, "cmc20", "observed", k) for k in (0, 1)]
        priced: dict[int, set[str]] = {}
        for a, d in conn.execute("SELECT asset_id, as_of_date FROM asset_price WHERE market_cap IS NOT NULL"):
            priced.setdefault(a, set()).add(d)
        everything = set(priced)
        return (
            [r.baskets for r in runs],
            [r.level.tolist() for r in runs],
            refetch.selectable_assets(conn, set(), {}),  # the first derivation round
            refetch.selectable_assets(conn, everything, priced),  # and the settled one
        )

    before = view()
    assert all({3957, 328}.isdisjoint(b) for run in before[0] for b in run.values())  # type: ignore[attr-defined]
    with conn:
        for old_id, new in ((3957, "LEO_RENAMED"), (328, "XMR_RENAMED")):
            conn.execute("UPDATE listing_snapshot SET symbol=? WHERE asset_id=?", (new, old_id))
        conn.execute("UPDATE listing_snapshot SET symbol='LEO' WHERE asset_id=1")  # Bitcoin
        conn.execute("UPDATE listing_snapshot SET symbol='XMR' WHERE asset_id=1027")  # Ethereum
    assert view() == before
    assert all({1, 1027} <= set(b) for run in before[0] for b in run.values())  # type: ignore[attr-defined]
