"""The quote-stamp offset is an explicit, recorded parameter, and the refactor that introduced it is inert.

Phase A of the alignment correction. Under k=+1 (the listing dated R, today's pairing) the engine must
reproduce the frozen legacy behaviour (tests/legacy_pairing.py) and the pre-change exports exactly; the
rebalance dates must come from the index, so listings for other dates cannot change what a rebalance is.

Local-data tests use the real archive and skip without it; the export tests use the committed export."""

from __future__ import annotations

import hashlib
import json
import sqlite3
from pathlib import Path

import numpy as np
import pytest

from heft import pairing
from heft.config import data_paths
from heft.db import connect
from heft.engine.conformance import compute_conformance, selection
from heft.engine.replica import build
from heft.export import dumps
from heft.pairing import (
    MissingListingError,
    listing_date_for,
    listing_for_rebalance,
    rank_stamp_offset,
    rebalance_dates,
    stamp_of_listing,
)

from .legacy_pairing import legacy_build, legacy_selection
from .test_verify import COMMITTED_EXPORT, needs_export

LOCAL = data_paths()
needs_local = pytest.mark.skipif(not LOCAL.db.exists(), reason="no local heft archive")
FIXTURES = Path(__file__).parent / "fixtures"


@pytest.fixture(scope="module")
def conn() -> sqlite3.Connection:
    return connect(LOCAL.db)


# ---- the arithmetic of the pairing -----------------------------------------------------------------


def test_the_pairing_arithmetic_and_the_default() -> None:
    assert pairing.DEFAULT_RANK_STAMP_OFFSET == 1
    assert listing_date_for("2026-11-01", 1) == "2026-11-01"  # k=+1: the listing dated R (stamp R+1)
    assert listing_date_for("2026-11-01", 0) == "2026-10-31"  # k=0: the listing dated R-1 (stamp R)
    assert listing_date_for("2024-01-01", 0) == "2023-12-31"  # across a year boundary
    assert stamp_of_listing("2026-10-31") == "2026-11-01"
    for k in (-1, 0, 1, 2):
        assert stamp_of_listing(listing_date_for("2025-03-01", k)) == pairing._shift("2025-03-01", k)


def test_the_offset_comes_from_the_environment_with_a_safe_default(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(pairing.OFFSET_ENV, raising=False)
    assert rank_stamp_offset() == 1
    monkeypatch.setenv(pairing.OFFSET_ENV, "0")
    assert rank_stamp_offset() == 0
    monkeypatch.setenv(pairing.OFFSET_ENV, "")
    assert rank_stamp_offset() == 1
    for bad in ("x", "1.5", "7"):
        monkeypatch.setenv(pairing.OFFSET_ENV, bad)
        with pytest.raises(ValueError):
            rank_stamp_offset()


# ---- the engine under k=+1 equals the frozen legacy code -------------------------------------------


@needs_local
def test_rebalance_dates_are_the_index_month_starts_and_equal_todays_listing_dates(
    conn: sqlite3.Connection,
) -> None:
    listing_dates = [
        r[0] for r in conn.execute("SELECT DISTINCT as_of_date FROM listing_snapshot ORDER BY 1")
    ]
    for code in ("cmc100", "cmc20"):
        dates = rebalance_dates(conn, code)
        assert dates == listing_dates  # inert on today's data: the only listings are the month-start ones
        assert len(dates) == 35 and dates[0] == "2024-01-01" and dates[-1] == "2026-11-01"


@needs_local
@pytest.mark.parametrize("code", ["cmc100", "cmc20"])
def test_selection_under_k1_equals_the_frozen_legacy_selection(conn: sqlite3.Connection, code: str) -> None:
    new = selection(conn, code, 1).model_dump(mode="json")
    old = legacy_selection(conn, code).model_dump(mode="json")
    assert new == old
    assert selection(conn, code).model_dump(mode="json") == old  # and k=+1 is the default


@needs_local
@pytest.mark.parametrize(("code", "variant"), [("cmc100", "pure"), ("cmc20", "pure"), ("cmc20", "observed")])
def test_replica_under_k1_equals_the_frozen_legacy_replica(
    conn: sqlite3.Connection, code: str, variant: str
) -> None:
    new, old = build(conn, code, variant, 1), legacy_build(conn, code, variant)
    assert np.array_equal(new.level, old.level, equal_nan=True)
    assert np.array_equal(new.published, old.published)
    assert new.dates == old.dates and new.rebalance_dates == old.rebalance_dates
    assert new.baskets == old.baskets and new.weights == old.weights
    assert new.dropped == old.dropped and new.stale == old.stale
    assert new.rank_stamp_offset == 1


# ---- loud failure, and immunity to listings on other dates -----------------------------------------


@needs_local
def test_a_missing_listing_is_an_error_not_a_fallback(conn: sqlite3.Connection) -> None:
    with pytest.raises(MissingListingError, match=r"needs the listing dated 2023-12-31.*not been ingested"):
        listing_for_rebalance(conn, "2024-01-01", 0)
    with pytest.raises(MissingListingError):
        selection(conn, "cmc100", 0)  # k=0 needs the R-1 listings, which are not ingested yet
    with pytest.raises(MissingListingError):
        build(conn, "cmc20", "pure", 0)
    with pytest.raises(MissingListingError):
        pairing.listing_response_id(conn, "2025-05-01", 0)


@needs_local
def test_the_environment_offset_reaches_the_export_and_fails_loudly(
    conn: sqlite3.Connection, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(pairing.OFFSET_ENV, "0")
    with pytest.raises(MissingListingError):
        compute_conformance(conn)


@needs_local
def test_listings_on_other_dates_cannot_change_what_a_rebalance_is(conn: sqlite3.Connection) -> None:
    """The hazard this refactor removes, shown on the real archive: copy the database into memory, add
    real listing rows re-dated to R-1 and to the 15th of every month, and require identical results."""
    mem = sqlite3.connect(":memory:")
    conn.backup(mem)
    mem.row_factory = sqlite3.Row
    for shift in ("-1 day", "+14 days"):
        mem.execute(
            "INSERT OR IGNORE INTO listing_snapshot (as_of_date, asset_id, cmc_rank, symbol, name,"
            " market_cap, tags_json, raw_response_id)"
            " SELECT date(as_of_date, ?), asset_id, cmc_rank, symbol, name, market_cap, tags_json,"
            " raw_response_id FROM listing_snapshot WHERE as_of_date IN"
            " (SELECT DISTINCT as_of_date FROM listing_snapshot)",
            (shift,),
        )
    mem.commit()
    assert mem.execute("SELECT COUNT(DISTINCT as_of_date) FROM listing_snapshot").fetchone()[0] > 100
    for code in ("cmc100", "cmc20"):
        assert selection(mem, code, 1).model_dump(mode="json") == selection(conn, code, 1).model_dump(
            mode="json"
        )
        assert len(rebalance_dates(mem, code)) == 35
    a, b = build(mem, "cmc100", "pure", 1), build(conn, "cmc100", "pure", 1)
    assert np.array_equal(a.level, b.level, equal_nan=True) and a.rebalance_dates == b.rebalance_dates
    # the frozen legacy code takes its rebalances from the listing dates present, so it is NOT immune
    assert len(legacy_selection(mem, "cmc100").dates) > 100
    # with the R-1 listings present, k=0 now resolves (the content is a copy of the k=+1 listing, so the
    # selection is identical here, which also shows the helper reads the date it says it reads)
    assert selection(mem, "cmc100", 0).model_dump(mode="json") == selection(conn, "cmc100", 1).model_dump(
        mode="json"
    )


# ---- the exports: only the additions moved ---------------------------------------------------------

ADDITIONS = {
    "conformance.json": ["rank_stamp_offset"],
    "replica.json": ["rank_stamp_offset"],
    "provenance.json": ["rank_stamp_offset", "listing_for_rebalance"],
}


@needs_export
def test_exports_minus_the_additions_are_byte_identical_to_before_the_parameterisation() -> None:
    base = json.loads((FIXTURES / "phase_a_baseline.json").read_text())["files"]
    for name, entry in base.items():
        raw = (COMMITTED_EXPORT / name).read_bytes()
        if name in ADDITIONS:
            data = json.loads(raw)
            for key in ADDITIONS[name]:
                data.pop(key)  # the permitted additions
            raw = dumps(data).encode()
        assert hashlib.sha256(raw).hexdigest() == entry["sha256"], name
        assert len(raw) == entry["bytes"], name


@needs_export
def test_the_chosen_offset_is_recorded_in_the_export_and_provenance() -> None:
    cf = json.loads((COMMITTED_EXPORT / "conformance.json").read_text())
    rp = json.loads((COMMITTED_EXPORT / "replica.json").read_text())
    pv = json.loads((COMMITTED_EXPORT / "provenance.json").read_text())
    al = json.loads((COMMITTED_EXPORT / "alignment.json").read_text())
    assert (
        cf["rank_stamp_offset"]
        == rp["rank_stamp_offset"]
        == pv["rank_stamp_offset"]
        == al["rank_stamp_offset"]
        == 1
    )
    assert len(pv["listing_for_rebalance"]) == 35
    assert all(
        r == listing for r, listing in pv["listing_for_rebalance"].items()
    )  # k=+1: the listing dated R
    assert set(pv["listing_for_rebalance"].values()) <= set(pv["listings"])
