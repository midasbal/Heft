"""The quote-stamp offset is an explicit, recorded parameter; the default is the documented reference instant.

The basket for rebalance R is selected from the listing whose quote stamp is R+k. The default k=0 is the
listing dated R-1, stamped 00:00 UTC on R, the instant CMC's methodology gives for the rebalance. Rebalance
dates come from the index, so listings for other dates cannot change what a rebalance is, and a missing
listing is an error. (The Phase A equivalence tests against the frozen legacy code were retired when the
default moved to k=0.)

Local-data tests use the real archive and skip without it; the export tests use the committed export."""

from __future__ import annotations

import json
import sqlite3

import numpy as np
import pytest

from heft import pairing
from heft.config import data_paths
from heft.db import connect
from heft.engine.conformance import compute_conformance, selection
from heft.engine.replica import build
from heft.pairing import (
    MissingListingError,
    listing_date_for,
    listing_for_rebalance,
    rank_stamp_offset,
    rebalance_dates,
    stamp_of_listing,
)

from .test_verify import COMMITTED_EXPORT, needs_export

LOCAL = data_paths()
needs_local = pytest.mark.skipif(not LOCAL.db.exists(), reason="no local heft archive")


@pytest.fixture(scope="module")
def conn() -> sqlite3.Connection:
    return connect(LOCAL.db)


# ---- the arithmetic of the pairing -----------------------------------------------------------------


def test_the_pairing_arithmetic_and_the_default() -> None:
    assert pairing.DEFAULT_RANK_STAMP_OFFSET == 0  # the documented reference instant
    assert listing_date_for("2026-11-01", 0) == "2026-10-31"  # k=0: the listing dated R-1 (stamp R)
    assert listing_date_for("2026-11-01", 1) == "2026-11-01"  # k=+1: the listing dated R (stamp R+1)
    assert listing_date_for("2024-01-01", 0) == "2023-12-31"  # across a year boundary
    assert stamp_of_listing("2026-10-31") == "2026-11-01"
    for k in (-1, 0, 1, 2):
        assert stamp_of_listing(listing_date_for("2025-03-01", k)) == pairing._shift("2025-03-01", k)


def test_the_offset_comes_from_the_environment_with_a_safe_default(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(pairing.OFFSET_ENV, raising=False)
    assert rank_stamp_offset() == 0
    monkeypatch.setenv(pairing.OFFSET_ENV, "1")
    assert rank_stamp_offset() == 1
    monkeypatch.setenv(pairing.OFFSET_ENV, "")
    assert rank_stamp_offset() == 0
    for bad in ("x", "1.5", "7"):
        monkeypatch.setenv(pairing.OFFSET_ENV, bad)
        with pytest.raises(ValueError):
            rank_stamp_offset()


# ---- rebalance dates and the listings they read ----------------------------------------------------


@needs_local
def test_rebalance_dates_are_the_index_month_starts_not_the_listing_dates(conn: sqlite3.Connection) -> None:
    listing_dates = {r[0] for r in conn.execute("SELECT DISTINCT as_of_date FROM listing_snapshot")}
    assert len(listing_dates) == 70  # the listings dated R-1 and R
    for code in ("cmc100", "cmc20"):
        dates = rebalance_dates(conn, code)
        assert len(dates) == 35 and dates[0] == "2024-01-01" and dates[-1] == "2026-11-01"
        assert all(d == dates[0] or d.endswith("-01") for d in dates)
        # every rebalance resolves a listing at both pairings that are ingested
        for k in (0, 1):
            assert all(listing_for_rebalance(conn, d, k) for d in dates)


@needs_local
def test_a_missing_listing_is_an_error_not_a_fallback(conn: sqlite3.Connection) -> None:
    # k=-1 reads the listing dated R-2, which is not ingested
    with pytest.raises(MissingListingError, match=r"needs the listing dated 2023-12-30.*not been ingested"):
        listing_for_rebalance(conn, "2024-01-01", -1)
    with pytest.raises(MissingListingError):
        selection(conn, "cmc100", -1)
    with pytest.raises(MissingListingError):
        build(conn, "cmc20", "pure", -1)
    with pytest.raises(MissingListingError):
        pairing.listing_response_id(conn, "2025-05-01", -1)


@needs_local
def test_the_environment_offset_reaches_the_export_and_fails_loudly(
    conn: sqlite3.Connection, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(pairing.OFFSET_ENV, "-1")
    with pytest.raises(MissingListingError):
        compute_conformance(conn)


@needs_local
def test_listings_on_other_dates_cannot_change_what_a_rebalance_is(conn: sqlite3.Connection) -> None:
    """Copy the real database into memory, add real listing rows re-dated to the 15th of every month, and
    require identical results: only the listings the pairing names are read."""
    mem = sqlite3.connect(":memory:")
    conn.backup(mem)
    mem.row_factory = sqlite3.Row
    mem.execute(
        "INSERT OR IGNORE INTO listing_snapshot (as_of_date, asset_id, cmc_rank, symbol, name,"
        " market_cap, tags_json, raw_response_id)"
        " SELECT date(as_of_date, '+14 days'), asset_id, cmc_rank, symbol, name, market_cap, tags_json,"
        " raw_response_id FROM listing_snapshot"
    )
    mem.commit()
    assert mem.execute("SELECT COUNT(DISTINCT as_of_date) FROM listing_snapshot").fetchone()[0] > 100
    for code in ("cmc100", "cmc20"):
        for k in (0, 1):
            assert selection(mem, code, k).model_dump(mode="json") == selection(conn, code, k).model_dump(
                mode="json"
            )
        assert len(rebalance_dates(mem, code)) == 35
    a, b = build(mem, "cmc100", "pure"), build(conn, "cmc100", "pure")
    assert np.array_equal(a.level, b.level, equal_nan=True) and a.rebalance_dates == b.rebalance_dates


@needs_local
def test_the_default_is_the_reference_instant_and_both_pairings_resolve(conn: sqlite3.Connection) -> None:
    for code in ("cmc100", "cmc20"):
        assert selection(conn, code).model_dump(mode="json") == selection(conn, code, 0).model_dump(
            mode="json"
        )
        assert build(conn, code, "pure").rank_stamp_offset == 0
    # the measured figures behind the headline (see heft-notes): CMC100 99.429 against 99.343 a day later
    assert selection(conn, "cmc100", 0).mean_matched == pytest.approx(99.4286, abs=1e-3)
    assert selection(conn, "cmc100", 1).mean_matched == pytest.approx(99.3429, abs=1e-3)
    assert selection(conn, "cmc20", 0).mean_matched == pytest.approx(18.6286, abs=1e-3)
    assert selection(conn, "cmc20", 1).mean_matched == pytest.approx(18.7429, abs=1e-3)


# ---- the exports record the pairing ----------------------------------------------------------------


@needs_export
def test_the_chosen_offset_is_recorded_in_the_export_and_provenance() -> None:
    cf = json.loads((COMMITTED_EXPORT / "conformance.json").read_text())
    rp = json.loads((COMMITTED_EXPORT / "replica.json").read_text())
    pv = json.loads((COMMITTED_EXPORT / "provenance.json").read_text())
    al = json.loads((COMMITTED_EXPORT / "alignment.json").read_text())
    offsets = {
        cf["rank_stamp_offset"],
        rp["rank_stamp_offset"],
        pv["rank_stamp_offset"],
        al["rank_stamp_offset"],
    }
    assert offsets == {0}
    assert cf["pairing_comparison"]["comparison_offset"] == 1
    assert {c["rank_stamp_offset"] for c in rp["comparison"]} == {1}
    assert len(pv["listing_for_rebalance"]) == 35
    # k=0: every rebalance R maps to the listing dated the day before
    assert all(pairing._shift(r, -1) == listing for r, listing in pv["listing_for_rebalance"].items())
    assert set(pv["listing_for_rebalance"].values()) <= set(pv["listings"])
