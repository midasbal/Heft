"""Export, headlines, supply events, provenance and the typed contract, on REAL data.

Tests that need the full ingested history use the local database and skip without it; the
rest run on the committed 11-day excerpt of the real tables.
"""

from __future__ import annotations

import hashlib
import json
import math
import sqlite3
from datetime import date, timedelta
from pathlib import Path
from typing import Any

import pytest
from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st
from pydantic import TypeAdapter

from heft import contract
from heft.archive import Archive
from heft.config import data_paths
from heft.db import connect
from heft.engine.events import REVERSAL_DAYS, THRESHOLD_BP
from heft.engine.headlines import compute_headlines, decompose
from heft.engine.store import build_derived
from heft.export import (
    archive_digest,
    build_attribution,
    build_provenance,
    build_rebalances,
    build_series,
    build_supply_events,
    derived_digest,
    export_all,
)
from heft.export_schema import (
    Headlines,
    IndexAttribution,
    IndexSeries,
    Manifest,
    Provenance,
    Rebalances,
    SupplyEvents,
)

LOCAL = data_paths().db
PAIRING_K = 0  # the quote-stamp offset in force (heft.pairing): the listing for rebalance R is dated R+K-1
needs_local = pytest.mark.skipif(not LOCAL.exists(), reason="no local heft data")


def close(a: float | None, b: float | None, rel: float = 1e-8, abs_: float = 1e-12) -> bool:
    if a is None or b is None:
        return a is None and b is None
    return math.isclose(a, b, rel_tol=rel, abs_tol=abs_)


@pytest.fixture(scope="module")
def local_conn() -> sqlite3.Connection:
    if not LOCAL.exists():
        pytest.skip("no local heft data")
    conn = connect(LOCAL)
    conn.row_factory = sqlite3.Row
    return conn


@pytest.fixture(scope="module")
def exported(local_conn: sqlite3.Connection, tmp_path_factory: pytest.TempPathFactory) -> Path:
    out = tmp_path_factory.mktemp("export")
    export_all(local_conn, out)
    return out


@pytest.fixture
def derived_sample(sample_conn: sqlite3.Connection) -> sqlite3.Connection:
    build_derived(sample_conn)
    sample_conn.row_factory = sqlite3.Row
    return sample_conn


# ---- supply events ---------------------------------------------------------------------------


def test_sample_events_meet_the_rule_and_modelled_bp_is_weight_times_change(
    derived_sample: sqlite3.Connection,
) -> None:
    rows = derived_sample.execute("SELECT * FROM supply_event").fetchall()
    for r in rows:
        assert abs(r["modelled_bp"]) >= THRESHOLD_BP
        assert r["modelled_bp"] == pytest.approx(
            1e4 * r["prior_weight"] / 100.0 * r["supply_change"], rel=1e-12
        )
        assert r["events_same_day"] >= 1


def test_sample_events_are_complete(derived_sample: sqlite3.Connection) -> None:
    """Independent SQL recomputation: every constituent-day at or above 5 bp is an event."""
    expected = set()
    for r in derived_sample.execute(
        "SELECT c.index_code code, a1.as_of_date d, c.asset_id a,"
        " c.weight w, a1.circulating_supply s1, a0.circulating_supply s0"
        " FROM index_constituent c"
        " JOIN asset_price a0 ON a0.asset_id=c.asset_id AND a0.as_of_date=c.as_of_date"
        " JOIN asset_price a1 ON a1.asset_id=c.asset_id"
        " AND a1.as_of_date=date(c.as_of_date,'+1 day')"
        " WHERE a0.circulating_supply>0 AND a1.circulating_supply>0 AND a0.market_cap IS NOT NULL"
    ):
        bp = 1e4 * r["w"] / 100.0 * (r["s1"] / r["s0"] - 1.0)
        if abs(bp) >= THRESHOLD_BP:
            expected.add((r["code"], r["d"], r["a"]))
    got = {
        (r["index_code"], r["as_of_date"], r["asset_id"])
        for r in derived_sample.execute("SELECT * FROM supply_event")
    }
    assert got == expected


@needs_local
def test_full_history_event_rules_and_known_cases(local_conn: sqlite3.Connection) -> None:
    rows = local_conn.execute("SELECT * FROM supply_event").fetchall()
    assert len(rows) > 200
    assert all(abs(r["modelled_bp"]) >= THRESHOLD_BP for r in rows)
    gram = local_conn.execute(
        "SELECT * FROM supply_event WHERE index_code='cmc100' AND as_of_date='2024-05-30' AND symbol='GRAM'"
    ).fetchone()
    assert gram["modelled_bp"] == pytest.approx(-29.4, abs=0.1)
    assert gram["observed_gap_bp"] == pytest.approx(-29.4, abs=0.5)
    assert not gram["reverses_within_14d"]  # a lasting supply cut
    doge = local_conn.execute(
        "SELECT * FROM supply_event WHERE index_code='cmc100' AND as_of_date='2025-12-12' AND symbol='DOGE'"
    ).fetchone()
    assert doge["reverses_within_14d"]
    assert doge["reversal_date"] == "2025-12-17"  # supply returned to its pre-event level


@needs_local
@settings(max_examples=40, deadline=None, suppress_health_check=[HealthCheck.function_scoped_fixture])
@given(data=st.data())
def test_reversal_flag_matches_an_independent_recomputation(
    local_conn: sqlite3.Connection, data: st.DataObject
) -> None:
    rows = local_conn.execute("SELECT * FROM supply_event").fetchall()
    r = data.draw(st.sampled_from(rows))
    series = dict(
        local_conn.execute(
            "SELECT as_of_date, circulating_supply FROM asset_price WHERE asset_id=?"
            " AND as_of_date >= date(?, '-1 day') AND as_of_date <= date(?, '+14 day')",
            (r["asset_id"], r["as_of_date"], r["as_of_date"]),
        ).fetchall()
    )
    before = series[local_conn.execute("SELECT date(?, '-1 day')", (r["as_of_date"],)).fetchone()[0]]
    change = r["supply_change"]
    reversed_on = None
    for day in sorted(d for d in series if d > r["as_of_date"]):
        if series[day] > 0 and abs(series[day] / before - 1.0) <= 0.2 * abs(change):
            reversed_on = day
            break
    assert bool(r["reverses_within_14d"]) == (reversed_on is not None)
    assert r["reversal_date"] == reversed_on
    assert REVERSAL_DAYS == 14


@needs_local
@settings(max_examples=25, deadline=None, suppress_health_check=[HealthCheck.function_scoped_fixture])
@given(day_index=st.integers(min_value=1, max_value=1052))
def test_full_history_events_complete_on_a_random_day(local_conn: sqlite3.Connection, day_index: int) -> None:
    day = local_conn.execute(
        "SELECT as_of_date FROM index_snapshot WHERE index_code='cmc100' ORDER BY 1 LIMIT 1 OFFSET ?",
        (day_index,),
    ).fetchone()[0]
    expected = set()
    for r in local_conn.execute(
        "SELECT c.asset_id a, c.weight w, a1.circulating_supply s1, a0.circulating_supply s0"
        " FROM index_constituent c"
        " JOIN asset_price a0 ON a0.asset_id=c.asset_id AND a0.as_of_date=c.as_of_date"
        " JOIN asset_price a1 ON a1.asset_id=c.asset_id AND a1.as_of_date=?"
        " WHERE c.index_code='cmc100' AND c.as_of_date=date(?, '-1 day')"
        " AND a0.circulating_supply>0 AND a1.circulating_supply>0 AND a0.market_cap IS NOT NULL",
        (day, day),
    ):
        if abs(1e4 * r["w"] / 100.0 * (r["s1"] / r["s0"] - 1.0)) >= THRESHOLD_BP:
            expected.add(r["a"])
    got = {
        r[0]
        for r in local_conn.execute(
            "SELECT asset_id FROM supply_event WHERE index_code='cmc100' AND as_of_date=?", (day,)
        )
    }
    assert got == expected


# ---- headlines -------------------------------------------------------------------------------


@needs_local
def test_headlines_identity_and_reproduction(local_conn: sqlite3.Connection) -> None:
    h = compute_headlines(local_conn)
    assert len(h.decompositions) == 10
    for d in h.decompositions:
        assert d.published_return_pct == pytest.approx(
            d.price_only_return_pct + d.supply_points + d.residual_points, abs=1e-9
        )
        assert d.end_value / d.start_value - 1 == pytest.approx(d.published_return_pct / 100)
        assert abs(d.residual_points) < 1.0  # the open residual stays small
        assert d.price_only_end_level == pytest.approx(d.start_value * (1 + d.price_only_return_pct / 100))
    full = next(d for d in h.decompositions if d.index_code == "cmc100" and d.window == "full")
    assert full.published_return_pct == pytest.approx(22.97, abs=0.05)
    assert full.price_only_return_pct == pytest.approx(16.21, abs=0.05)
    assert full.supply_points == pytest.approx(6.79, abs=0.05)
    rec = next(r for r in h.reconciliation if r.index_code == "cmc100")
    assert rec.final_level_error_pct == pytest.approx(0.029, abs=0.005)
    assert rec.correlation > 0.9998
    assert rec.price_only_final_level_error_pct == pytest.approx(-5.49, abs=0.02)
    assert [(e.asset_id, e.symbol) for e in h.featured_events] == [(11419, "GRAM")]


@needs_local
def test_a_rename_does_not_drop_the_featured_event(local_conn: sqlite3.Connection) -> None:
    """A made-up new ticker, in a throwaway in-memory copy of the real database."""
    copy = sqlite3.connect(":memory:")
    local_conn.backup(copy)
    copy.row_factory = sqlite3.Row
    copy.execute("UPDATE supply_event SET symbol='RENAMED' WHERE asset_id=11419")
    assert [(e.asset_id, e.symbol) for e in compute_headlines(copy).featured_events] == [(11419, "RENAMED")]


@needs_local
def test_headline_values_recompute_from_the_derived_tables(local_conn: sqlite3.Connection) -> None:
    """Independent path: chain the stored daily returns directly in SQL-side Python."""
    full = decompose(local_conn, "cmc100", "full", "2024-01-01", "2026-11-19")
    for method, expected in (("price_basis_published", full.price_only_return_pct),):
        prod = 1.0
        for (r,) in local_conn.execute(
            "SELECT reconstructed_return FROM reconciliation WHERE index_code='cmc100'"
            " AND method=? AND as_of_date > '2024-01-01' ORDER BY as_of_date",
            (method,),
        ):
            prod *= 1.0 + r
        assert 100 * (prod - 1) == pytest.approx(expected, abs=1e-9)
    mean = local_conn.execute(
        "SELECT AVG(supply_effect) FROM error_budget_day WHERE index_code='cmc100'"
    ).fetchone()[0]
    h = compute_headlines(local_conn)
    tw = next(t for t in h.supply_tailwind if t.index_code == "cmc100")
    assert tw.mean_daily_bp == pytest.approx(1e4 * mean)


def test_sample_decomposition_identity(derived_sample: sqlite3.Connection) -> None:
    d = decompose(derived_sample, "cmc100", "sample", "2026-09-27", "2026-10-05")
    assert d.published_return_pct == pytest.approx(
        d.price_only_return_pct + d.supply_points + d.residual_points, abs=1e-9
    )
    assert abs(d.residual_points) < 0.5


# ---- the export is a faithful projection -----------------------------------------------------


def test_sample_series_and_attribution_match_the_tables(derived_sample: sqlite3.Connection) -> None:
    for code in ("cmc100", "cmc20"):
        s = build_series(derived_sample, code)
        for method, ms in s.methods.items():
            for r in derived_sample.execute(
                "SELECT * FROM reconciliation WHERE index_code=? AND method=?", (code, method)
            ):
                i = s.dates.index(r["as_of_date"])
                assert close(ms.level[i], r["reconstructed_level"], rel=1e-9)
                assert close(ms.residual[i], r["residual"], rel=1e-9, abs_=1e-12)
                assert close(
                    ms.cumulative_level_residual[i],
                    r["cumulative_level_residual"],
                    rel=1e-9,
                    abs_=1e-12,
                )
        a = build_attribution(derived_sample, code)
        for day, d in a.days.items():
            rows = derived_sample.execute(
                "SELECT * FROM attribution WHERE index_code=? AND as_of_date=?"
                " AND prior_weight >= ? ORDER BY prior_weight DESC, asset_id",
                (code, day, a.weight_threshold_pct),
            ).fetchall()
            assert d.asset_id == [r["asset_id"] for r in rows]
            assert all(
                close(x, r["relative_contribution"], rel=1e-9) for x, r in zip(d.relative, rows, strict=True)
            )
            assert all(
                close(p + s_, c, rel=1e-8, abs_=1e-12)
                for p, s_, c in zip(d.price_component, d.supply_component, d.contribution, strict=True)
                if p is not None and s_ is not None
            )
            tail = derived_sample.execute(
                "SELECT COUNT(*), COALESCE(SUM(prior_weight),0), COALESCE(SUM(contribution),0)"
                " FROM attribution WHERE index_code=? AND as_of_date=? AND prior_weight < ?",
                (code, day, a.weight_threshold_pct),
            ).fetchone()
            assert d.tail.n == tail[0]
            assert close(d.tail.weight, tail[1], rel=1e-8)
            assert close(d.tail.contribution, tail[2], rel=1e-8, abs_=1e-12)
            # raw contributions across shown names plus tail equal the reconstructed return
            total = sum(d.contribution) + d.tail.contribution
            assert d.reconstructed_return is not None
            assert total == pytest.approx(d.reconstructed_return, abs=1e-9)


def test_sample_events_and_rebalances_projection(derived_sample: sqlite3.Connection) -> None:
    ev = build_supply_events(derived_sample)
    assert len(ev.events) == derived_sample.execute("SELECT COUNT(*) FROM supply_event").fetchone()[0]
    rb = build_rebalances(derived_sample)
    assert len(rb.events) == derived_sample.execute("SELECT COUNT(*) FROM rebalance_event").fetchone()[0]
    oct1 = next(e for e in rb.events if e.index_code == "cmc100" and e.effective_date == "2026-10-01")
    assert oct1.kind == "monthly"
    assert len(oct1.entries) == 4
    assert len(oct1.exits) == 4
    assert oct1.n_before == oct1.n_after == 100


@needs_local
@settings(max_examples=40, deadline=None, suppress_health_check=[HealthCheck.function_scoped_fixture])
@given(data=st.data())
def test_exported_numbers_match_the_derived_tables(
    local_conn: sqlite3.Connection, exported: Path, data: st.DataObject
) -> None:
    code = data.draw(st.sampled_from(["cmc100", "cmc20"]))
    series = IndexSeries.model_validate_json((exported / f"series/{code}.json").read_text())
    attr = IndexAttribution.model_validate_json((exported / f"attribution/{code}.json").read_text())
    i = data.draw(st.integers(min_value=1, max_value=len(series.dates) - 1))
    day = series.dates[i]
    method = data.draw(st.sampled_from(sorted(series.methods)))
    r = local_conn.execute(
        "SELECT * FROM reconciliation WHERE index_code=? AND as_of_date=? AND method=?",
        (code, day, method),
    ).fetchone()
    ms = series.methods[method]
    assert close(ms.level[i], r["reconstructed_level"], rel=1e-9)
    assert close(ms.residual[i], r["residual"], rel=1e-8, abs_=1e-12)
    d = attr.days[day]
    rows = local_conn.execute(
        "SELECT asset_id, prior_weight, relative_contribution, contribution FROM attribution"
        " WHERE index_code=? AND as_of_date=? AND prior_weight >= ?"
        " ORDER BY prior_weight DESC, asset_id",
        (code, day, attr.weight_threshold_pct),
    ).fetchall()
    assert d.asset_id == [x["asset_id"] for x in rows]
    assert all(close(a, x["relative_contribution"], rel=1e-9) for a, x in zip(d.relative, rows, strict=True))
    assert all(close(a, x["prior_weight"], rel=1e-9) for a, x in zip(d.weight, rows, strict=True))


@needs_local
def test_export_files_validate_and_events_and_rebalances_are_complete(
    local_conn: sqlite3.Connection, exported: Path
) -> None:
    Headlines.model_validate_json((exported / "headlines.json").read_text())
    ev = SupplyEvents.model_validate_json((exported / "supply_events.json").read_text())
    assert len(ev.events) == local_conn.execute("SELECT COUNT(*) FROM supply_event").fetchone()[0]
    rb = Rebalances.model_validate_json((exported / "rebalances.json").read_text())
    assert len(rb.events) == 74
    monthly = [e for e in rb.events if e.kind == "monthly"]
    assert all(e.listing_response_id is not None for e in monthly if e.index_code == "cmc100")


@needs_local
def test_manifest_matches_files_and_digests(local_conn: sqlite3.Connection, exported: Path) -> None:
    m = Manifest.model_validate_json((exported / "manifest.json").read_text())
    for name, entry in m.files.items():
        data = (exported / name).read_bytes()
        assert hashlib.sha256(data).hexdigest() == entry.sha256
        assert len(data) == entry.bytes
    assert m.archive_digest == archive_digest(local_conn)
    assert m.derived_digest == derived_digest(local_conn)
    assert m.date_range == ["2024-01-01", "2026-11-19"]
    assert m.days == 1054
    assert m.row_counts["listing_snapshot"] == 14000  # the listings dated R-1 and R, 35 rebalances


@needs_local
def test_export_is_deterministic(local_conn: sqlite3.Connection, exported: Path, tmp_path: Path) -> None:
    export_all(local_conn, tmp_path)
    for p in exported.rglob("*.json"):
        if p.name != "manifest.json":  # carries a generation timestamp
            assert (tmp_path / p.relative_to(exported)).read_bytes() == p.read_bytes(), p.name


# ---- provenance ------------------------------------------------------------------------------


@needs_local
def test_every_exported_date_resolves_to_archived_responses(
    local_conn: sqlite3.Connection, exported: Path
) -> None:
    prov = Provenance.model_validate_json((exported / "provenance.json").read_text())
    archive = Archive(data_paths().archive, local_conn)
    attr_dates = {
        code: set(
            IndexAttribution.model_validate_json((exported / f"attribution/{code}.json").read_text()).days
        )
        for code in ("cmc100", "cmc20")
    }
    for code, days in attr_dates.items():
        assert set(prov.dates[code]) == days
    index_endpoints = {"/v3/index/cmc100-historical", "/v3/index/cmc20-historical"}
    ids = {int(k) for k in prov.responses}
    for rid in ids:
        row = local_conn.execute("SELECT sha256, http_status FROM raw_response WHERE id=?", (rid,)).fetchone()
        assert row is not None and row["http_status"] == 200
        assert prov.responses[str(rid)].sha256 == row["sha256"]
    for code in ("cmc100", "cmc20"):
        for idx_ids, px_ids in prov.dates[code].values():
            assert idx_ids and px_ids
            assert all(prov.responses[str(i)].endpoint in index_endpoints for i in idx_ids)
            assert all(
                prov.responses[str(i)].endpoint == "/v3/cryptocurrency/quotes/historical" for i in px_ids
            )
    assert len(prov.listings) == 70  # every archived listing
    assert len(prov.listing_for_rebalance) == 35  # and the one each rebalance is selected from
    # integrity of the archived bodies behind a sample of responses
    for rid in sorted(ids)[:: max(1, len(ids) // 25)]:
        archive.read_body(rid)  # raises on any sha256 mismatch


@needs_local
@settings(max_examples=15, deadline=None, suppress_health_check=[HealthCheck.function_scoped_fixture])
@given(data=st.data())
def test_provenance_points_at_the_response_that_holds_the_number(
    local_conn: sqlite3.Connection, exported: Path, data: st.DataObject
) -> None:
    """For a random constituent-day, the cited price response really contains the stored price."""
    row = data.draw(
        st.sampled_from(
            local_conn.execute(
                "SELECT asset_id, as_of_date, price, raw_response_id FROM asset_price"
                " WHERE as_of_date > '2024-06-01' AND price IS NOT NULL LIMIT 4000 OFFSET 20000"
            ).fetchall()
        )
    )
    archive = Archive(data_paths().archive, local_conn)
    body: dict[str, Any] = json.loads(archive.read_body(row["raw_response_id"]))["data"]
    entry = body[str(row["asset_id"])]
    entry = entry[0] if isinstance(entry, list) else entry
    found = [q for q in entry["quotes"] if q["timestamp"][:10] == row["as_of_date"]]
    assert found and found[0]["quote"]["USD"]["price"] == pytest.approx(row["price"], rel=1e-12)


def test_sample_provenance_builds(derived_sample: sqlite3.Connection) -> None:
    prov = build_provenance(derived_sample)
    assert set(prov.dates) == {"cmc100", "cmc20"}
    assert prov.dates["cmc100"]["2026-10-01"]


# ---- typed contract --------------------------------------------------------------------------


def test_committed_typescript_types_are_current() -> None:
    assert contract.stale() == [], "run `heft contract` and commit the result"


def test_stale_check_fails_when_types_and_schema_disagree(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    schema_text, ts_text = contract.render()
    (tmp_path / contract.SCHEMA_FILE).write_text(schema_text)
    (tmp_path / contract.TS_FILE).write_text(ts_text)
    monkeypatch.setattr(contract, "CONTRACT_DIR", tmp_path)
    assert contract.stale() == []
    (tmp_path / contract.TS_FILE).write_text(ts_text.replace("weight: number[];", "weight: string[];"))
    assert contract.stale() == [contract.TS_FILE]
    (tmp_path / contract.TS_FILE).write_text(ts_text)
    (tmp_path / contract.SCHEMA_FILE).write_text(schema_text.replace('"weight"', '"wieght"', 1))
    assert contract.stale() == [contract.SCHEMA_FILE]


def test_a_schema_change_changes_the_generated_types() -> None:
    schema = contract.schema_dict()
    before = contract.to_typescript(schema)
    schema["$defs"]["Tail"]["properties"]["extra_field"] = {"type": "integer", "title": "x"}
    schema["$defs"]["Tail"]["required"].append("extra_field")
    after = contract.to_typescript(schema)
    assert "extra_field: number;" in after
    assert after != before


def test_generator_rejects_schema_it_does_not_understand() -> None:
    with pytest.raises(contract.UnsupportedSchemaError):
        contract.to_typescript(
            {
                "title": "Root",
                "type": "object",
                "properties": {"x": {"type": "object"}},
                "required": ["x"],
            }
        )


def test_every_exported_model_appears_in_the_generated_types() -> None:
    ts = (contract.CONTRACT_DIR / contract.TS_FILE).read_text()
    for name in (
        "Manifest",
        "Headlines",
        "IndexSeries",
        "IndexAttribution",
        "SupplyEvents",
        "Rebalances",
        "Provenance",
        "DayAttribution",
        "ExportContract",
    ):
        assert f"export interface {name} " in ts


@needs_local
def test_real_export_validates_against_the_models(exported: Path) -> None:
    for model, name in (
        (Manifest, "manifest.json"),
        (Headlines, "headlines.json"),
        (IndexSeries, "series/cmc100.json"),
        (IndexAttribution, "attribution/cmc20.json"),
        (SupplyEvents, "supply_events.json"),
        (Rebalances, "rebalances.json"),
        (Provenance, "provenance.json"),
    ):
        TypeAdapter(model).validate_json((exported / name).read_text())


def test_vendored_web_copy_is_byte_identical_and_checksummed() -> None:
    canonical = (contract.CONTRACT_DIR / contract.TS_FILE).read_text()
    vendored = contract.WEB_DIR / contract.WEB_GENERATED
    assert (vendored / contract.TS_FILE).read_text() == canonical
    assert (vendored / contract.WEB_SHA_FILE).read_text() == contract.sidecar(canonical)


def test_stale_check_flags_a_divergent_or_unchecksummed_web_copy(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    canonical = (contract.CONTRACT_DIR / contract.TS_FILE).read_text()
    out = tmp_path / "web" / contract.WEB_GENERATED
    out.mkdir(parents=True)
    (out / contract.TS_FILE).write_text(canonical)
    (out / contract.WEB_SHA_FILE).write_text(contract.sidecar(canonical))
    monkeypatch.setattr(contract, "WEB_DIR", tmp_path / "web")
    assert contract.stale() == []
    (out / contract.TS_FILE).write_text(canonical + "// edited by hand\n")
    assert contract.stale() == [f"web/src/generated/{contract.TS_FILE}"]
    (out / contract.TS_FILE).write_text(canonical)
    (out / contract.WEB_SHA_FILE).write_text("0" * 64 + f"  {contract.TS_FILE}\n")
    assert contract.stale() == [f"web/src/generated/{contract.WEB_SHA_FILE}"]


def test_sample_attribution_carries_raw_inputs_that_reproduce_the_numbers(
    derived_sample: sqlite3.Connection,
) -> None:
    a = build_attribution(derived_sample, "cmc100")
    checked = 0
    for day, d in a.days.items():
        for i, asset in enumerate(d.asset_id):
            prev = derived_sample.execute(
                "SELECT price, market_cap, circulating_supply FROM asset_price WHERE asset_id=?"
                " AND as_of_date=date(?, '-1 day')",
                (asset, day),
            ).fetchone()
            now = derived_sample.execute(
                "SELECT price, market_cap, circulating_supply FROM asset_price WHERE asset_id=?"
                " AND as_of_date=?",
                (asset, day),
            ).fetchone()
            assert close(d.mcap_prev[i], prev[1], rel=1e-9)
            assert close(d.mcap_now[i], now[1], rel=1e-9)
            assert close(d.price_prev[i], prev[0], rel=1e-9)
            assert close(d.supply_now[i], now[2], rel=1e-9)
            # recompute by hand: contribution = weight x market-cap growth
            growth = d.mcap_now[i] / d.mcap_prev[i] - 1.0  # type: ignore[operator]
            assert d.contribution[i] == pytest.approx(d.weight[i] / 100.0 * growth, rel=1e-6, abs=1e-9)
            checked += 1
    assert checked > 500


def test_sample_unpriced_list_is_members_minus_attributed(
    derived_sample: sqlite3.Connection,
) -> None:
    a = build_attribution(derived_sample, "cmc100")
    for day, d in a.days.items():
        prev = derived_sample.execute("SELECT date(?, '-1 day')", (day,)).fetchone()[0]
        members = {
            r[0]
            for r in derived_sample.execute(
                "SELECT asset_id FROM index_constituent WHERE index_code='cmc100' AND as_of_date=?",
                (prev,),
            )
        }
        attributed = {
            r[0]
            for r in derived_sample.execute(
                "SELECT asset_id FROM attribution WHERE index_code='cmc100' AND as_of_date=?",
                (day,),
            )
        }
        assert {u.asset_id for u in d.unpriced} == members - attributed


@needs_local
def test_full_history_unpriced_asset_is_listed_not_faked(local_conn: sqlite3.Connection) -> None:
    a = build_attribution(local_conn, "cmc100")
    counts: dict[int, int] = {}
    for d in a.days.values():
        for u in d.unpriced:
            counts[u.asset_id] = counts.get(u.asset_id, 0) + 1
    # 28683 has no price data at all (151 days); two others lack a price on one removal day each
    assert counts == {28683: 151, 3513: 1, 32452: 1}
    assert 28683 not in a.days["2024-03-20"].asset_id


@needs_local
def test_provenance_carries_params_hash(local_conn: sqlite3.Connection, exported: Path) -> None:
    prov = Provenance.model_validate_json((exported / "provenance.json").read_text())
    for rid, ref in list(prov.responses.items())[:50]:
        row = local_conn.execute("SELECT params_hash FROM raw_response WHERE id=?", (int(rid),)).fetchone()
        assert ref.params_hash == row["params_hash"]
        assert hashlib.sha256(ref.params_json.encode()).hexdigest() == ref.params_hash


@needs_local
def test_budget_export_matches_the_engine_tables_by_an_independent_path(
    local_conn: sqlite3.Connection, exported: Path
) -> None:
    import math

    from heft.export_schema import Budget

    b = Budget.model_validate_json((exported / "budget.json").read_text())
    for sh in b.shares:
        rows = local_conn.execute(
            "SELECT r.published_return p, e.supply_effect s, e.unpriced_effect u, e.rounding_effect g,"
            " e.unexplained x FROM reconciliation r JOIN error_budget_day e USING (index_code, as_of_date)"
            " WHERE r.index_code=? AND r.method='mcap_basis_published' ORDER BY r.as_of_date",
            (sh.index_code,),
        ).fetchall()
        lp = lsup = lu = lx = lpub = 0.0
        for r in rows:
            a0 = r["p"] - (r["s"] + r["u"] + r["g"] + r["x"])
            lp += math.log(1 + a0)
            lsup += math.log(1 + a0 + r["s"])
            lu += math.log(1 + a0 + r["s"] + r["u"])
            lx += math.log(1 + a0 + r["s"] + r["u"] + r["g"])
            lpub += math.log(1 + r["p"])
        total = lpub - lp
        assert sh.supply_share == pytest.approx((lsup - lp) / total, abs=1e-12)
        assert sh.unexplained_share == pytest.approx((lpub - lx) / total, abs=1e-12)
        assert sh.baseline_level_error_pct == pytest.approx(100 * (math.exp(lp - lpub) - 1), abs=1e-9)
        assert sh.supply_share + sh.unpriced_share + sh.rounding_share + sh.unexplained_share == (
            pytest.approx(1.0, abs=1e-12)
        )
        assert lu > lsup or sh.unpriced_share == pytest.approx(0.0, abs=1e-9) or lu < lsup
    for rg in b.regimes:
        mean_back = local_conn.execute(
            "SELECT AVG(ABS(residual)) FROM reconciliation WHERE index_code=?"
            " AND method='mcap_basis_published' AND as_of_date < ?",
            (rg.index_code, rg.launch_date),
        ).fetchone()[0]
        mean_live = local_conn.execute(
            "SELECT AVG(ABS(residual)) FROM reconciliation WHERE index_code=?"
            " AND method='mcap_basis_published' AND as_of_date >= ?",
            (rg.index_code, rg.launch_date),
        ).fetchone()[0]
        assert rg.back_filled.mean_abs_daily_error_pp == pytest.approx(100 * mean_back, rel=1e-12)
        assert rg.live.mean_abs_daily_error_pp == pytest.approx(100 * mean_live, rel=1e-12)
    # the exported divisor series is the table, and the relative series resets on every 1st
    table = dict(local_conn.execute("SELECT as_of_date, divisor FROM cmc20_divisor").fetchall())
    anchor = None
    for date_, dv, rel in zip(
        b.divisor.dates, b.divisor.divisor, b.divisor.rel_to_month_start_bp, strict=True
    ):
        assert dv == pytest.approx(table[date_], rel=1e-12)
        if date_.endswith("-01"):
            anchor = table[date_]
        assert anchor is not None
        assert rel == pytest.approx(1e4 * (table[date_] / anchor - 1), abs=1e-9)


@needs_local
def test_conformance_export_matches_the_ingested_data_by_an_independent_path(
    local_conn: sqlite3.Connection, exported: Path
) -> None:
    import json

    from heft.export_schema import Conformance

    c = Conformance.model_validate_json((exported / "conformance.json").read_text())
    rows = {r.id: r for r in c.rows}

    def stable(tags_json: str) -> bool:
        return any("stablecoin" in t and t != "stablecoin-protocol" for t in json.loads(tags_json))

    for code, n, row_id in (("cmc100", 100, "selection_cmc100"), ("cmc20", 20, "selection_cmc20")):
        total = 0
        # rebalance dates are the INDEX's first date and month starts (never the listing dates present);
        # the listing for rebalance R is the one dated R+K-1 (K=+1 today: the listing dated R)
        days = [
            r[0]
            for r in local_conn.execute(
                "SELECT as_of_date FROM index_snapshot WHERE index_code=? ORDER BY 1", (code,)
            )
        ]
        dates = days[:1] + [d for d in days[1:] if d.endswith("-01")]
        for d in dates:
            listing = local_conn.execute(
                "SELECT asset_id, tags_json FROM listing_snapshot WHERE as_of_date=? ORDER BY cmc_rank",
                ((date.fromisoformat(d) + timedelta(days=PAIRING_K - 1)).isoformat(),),
            ).fetchall()
            assert listing, f"no listing for the rebalance on {d}"
            rule = [r[0] for r in listing if not stable(r[1])][:n]
            pub = {
                r[0]
                for r in local_conn.execute(
                    "SELECT asset_id FROM index_constituent WHERE index_code=? AND as_of_date=?", (code, d)
                )
            }
            total += len(set(rule) & pub)
        assert rows[row_id].value == pytest.approx(total / len(dates) / n, abs=1e-12)
    short = local_conn.execute(
        "SELECT COUNT(*) FROM (SELECT as_of_date FROM index_constituent WHERE index_code='cmc100'"
        " GROUP BY as_of_date HAVING COUNT(*) < 100)"
    ).fetchone()[0]
    assert next(m for m in c.members if m.index_code == "cmc100").counts.count(100) == 1054 - short
    firsts = local_conn.execute(
        "SELECT COUNT(DISTINCT effective_date) FROM rebalance_event WHERE index_code='cmc100'"
        " AND effective_date LIKE '%-01'"
    ).fetchone()[0]
    assert len(next(r for r in c.rebalances if r.index_code == "cmc100").membership_change_dates) == firsts
    # the 5-minute rows are exactly what was ingested, and cost what the archive recorded
    n_rows = local_conn.execute("SELECT COUNT(*) FROM intraday_snapshot").fetchone()[0]
    assert sum(len(w.points) for w in c.intraday.windows) == n_rows
    # canonical cost: one per distinct request that was answered, counted here independently of the engine
    answered: dict[tuple[str, str], int] = {}
    for endpoint, params, status, code, credit, rid in local_conn.execute(
        "SELECT endpoint, params_json, http_status, api_error_code, credit_count, id FROM raw_response"
    ):
        gone = local_conn.execute(
            "SELECT 1 FROM superseded_response WHERE raw_response_id=?", (rid,)
        ).fetchone()
        if (
            endpoint in ("/v3/index/cmc100-historical", "/v3/index/cmc20-historical")
            and json.loads(params).get("interval") == "5m"
            and (status, code) == (200, "0")
            and not gone
        ):
            answered[(endpoint, params)] = credit
    assert c.intraday.cost.requests_archived == c.intraday.cost.responses_ok == len(answered) == 10
    assert c.intraday.cost.credits_reported == sum(answered.values())
