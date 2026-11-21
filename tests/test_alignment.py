"""The alignment invariant: every ranked listing is the snapshot stamped D+1.

`heft verify` re-checks it from the export alone (alignment.json); these tests hold the export to an
independent SQL recomputation on the real archive and show the check failing when the evidence is changed."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path

import numpy as np
import pytest

from heft import verify
from heft.config import data_paths
from heft.db import connect
from heft.engine.alignment import MAX_MEDIAN_GAP, MIN_SEPARATION, compute_alignment
from heft.export_schema import Alignment

from .test_verify import COMMITTED_EXPORT, copy_export, needs_export, refresh_manifest

LOCAL = data_paths()
needs_local = pytest.mark.skipif(not LOCAL.db.exists(), reason="no local heft archive")


def load() -> Alignment:
    return Alignment.model_validate_json((COMMITTED_EXPORT / "alignment.json").read_text())


@needs_export
def test_the_committed_export_satisfies_the_invariant() -> None:
    al = load()
    assert (
        len(al.dates) == 70 and al.rank_stamp_offset == 0
    )  # the listings dated R-1 and R, for 35 rebalances
    for d in al.dates:
        by = {s.offset: s for s in d.stats}
        assert d.best_offset == 1 and d.stamp_date > d.listing_date
        assert by[1].n >= 50 and by[1].median_abs_gap <= MAX_MEDIAN_GAP
        others = [s.median_abs_gap for o, s in by.items() if o != 1 and s.n >= 10]
        assert min(others) / by[1].median_abs_gap >= MIN_SEPARATION


@needs_export
def test_verify_passes_on_the_committed_export() -> None:
    res = verify.check_alignment(COMMITTED_EXPORT)
    assert res.status == "pass", res.detail
    assert any(
        "closest of four stamps" in res.detail or "closest of four stamps" in f
        for f in [res.detail, *res.figures]
    )


@needs_local
def test_the_exported_statistics_equal_an_independent_sql_recomputation() -> None:
    conn: sqlite3.Connection = connect(LOCAL.db)
    al = load()
    for d in al.dates:
        for off in (1, 0, -1, 2):
            stamp = conn.execute("SELECT date(?, ?)", (d.listing_date, f"{off:+d} day")).fetchone()[0]
            rows = conn.execute(
                "SELECT l.market_cap, p.market_cap FROM listing_snapshot l JOIN asset_price p"
                " ON p.asset_id=l.asset_id AND p.as_of_date=? WHERE l.as_of_date=? AND l.cmc_rank<=100"
                " AND l.market_cap>0 AND p.market_cap>0",
                (stamp, d.listing_date),
            ).fetchall()
            gaps = [abs(a / b - 1) for a, b in rows]
            st = next(s for s in d.stats if s.offset == off)
            assert st.n == len(gaps)
            if gaps:
                assert st.median_abs_gap == pytest.approx(
                    float(np.median(gaps)), abs=2e-9
                )  # the export rounds to 10 digits
            else:  # the archive starts at 2024-01-01: no quote exists at these stamps, recorded as n=0
                assert (d.listing_date, off) in {("2023-12-31", -1), ("2023-12-31", 0), ("2024-01-01", -1)}
    # and the engine builds the same evidence the export holds
    fresh = compute_alignment(conn)
    assert [s.model_dump() for d in fresh.dates for s in d.stats] == [
        s.model_dump() for d in al.dates for s in d.stats
    ]


def _tampered(tmp_path: Path, change) -> Path:  # type: ignore[no-untyped-def]
    export = copy_export(tmp_path)
    data = json.loads((export / "alignment.json").read_text())
    change(data)
    (export / "alignment.json").write_text(json.dumps(data, separators=(",", ":")))
    refresh_manifest(export, "alignment.json")
    return export


@needs_export
def test_swapping_the_stamps_of_a_listing_is_caught(tmp_path: Path) -> None:
    """Make a listing look like the snapshot stamped D instead of D+1: the pairing mistake itself."""

    def swap(data: dict) -> None:  # type: ignore[type-arg]
        d = data["dates"][10]
        d["quote_mcap_p1"], d["quote_mcap_0"] = d["quote_mcap_0"], d["quote_mcap_p1"]

    res = verify.check_alignment(_tampered(tmp_path, swap))
    assert res.status == "fail"
    assert "do not recompute" in res.detail or "not the closest" in res.detail


@needs_export
def test_changed_values_and_a_recorded_offset_mismatch_are_caught(tmp_path: Path) -> None:
    def bump(data: dict) -> None:  # type: ignore[type-arg]
        data["dates"][3]["quote_mcap_p1"][5] *= 1.05  # one quote no longer matches the attribution inputs

    bad = verify.check_alignment(_tampered(tmp_path, bump))
    assert bad.status == "fail"

    export = copy_export(tmp_path / "second")
    prov = json.loads((export / "provenance.json").read_text())
    prov["listing_for_rebalance"]["2025-05-01"] = (
        "2025-05-01"  # a rebalance mapped to the listing a day later
    )
    (export / "provenance.json").write_text(json.dumps(prov, separators=(",", ":")))
    refresh_manifest(export, "provenance.json")
    bad = verify.check_alignment(export)
    assert bad.status == "fail" and "2025-05-01" in bad.detail

    export = copy_export(tmp_path / "third")
    cf = json.loads((export / "conformance.json").read_text())
    cf["rank_stamp_offset"] = 1  # the audit claims a different pairing than the evidence and provenance
    (export / "conformance.json").write_text(json.dumps(cf, separators=(",", ":")))
    refresh_manifest(export, "conformance.json")
    assert verify.check_alignment(export).status == "fail"
