"""Capture-only responses (endpoint labelled "#<name>-capture") live in the archive for later study but
must not reach anything published: not the archive digest, not the manifest's response count, not an
exported figure, not the rebuild check, and not the normalised tables.

Uses real recorded responses; the capture rows here are real bodies archived under the capture label."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path

import pytest

from heft import verify
from heft.archive import NOT_CAPTURE_SQL, PUBLISHED_RESPONSES_SQL, Archive, is_capture_only
from heft.config import data_paths
from heft.db import connect, row_counts
from heft.engine.conformance import intraday
from heft.export import archive_digest, published_row_counts
from heft.export_schema import Manifest
from heft.normalize import normalize_all

from .conftest import load_body, load_params
from .test_verify import COMMITTED_EXPORT, needs_export

LOCAL = data_paths()
needs_local = pytest.mark.skipif(not LOCAL.db.exists(), reason="no local heft archive")

INDEX = "/v3/index/cmc100-historical"
PRICES = "/v3/cryptocurrency/quotes/historical"
NORMALISED = (
    "index_snapshot",
    "index_constituent",
    "asset_price",
    "listing_snapshot",
    "intraday_snapshot",
    "intraday_constituent",
)


def add_captures(archive: Archive) -> None:
    """The three shapes the 5-minute capture stored, using real response bodies. The index one asks for
    5-minute rows, which is exactly what an endpoint pattern would mistake for the rebalance-timing check."""
    five = {**load_params("index_cmc100.params.json"), "interval": "5m"}
    archive.put(INDEX + "#5m-capture", five, 200, load_body("index_cmc100.json.gz"))
    archive.put("/v3/index/cmc20-historical#5m-capture", five, 200, load_body("index_cmc20.json.gz"))
    quotes = {**load_params("prices.params.json"), "interval": "5m"}
    archive.put(PRICES + "#5m-capture", quotes, 200, load_body("prices.json.gz"))


def published_view(conn: sqlite3.Connection) -> tuple[str, int, dict[str, int], dict[str, int]]:
    return (
        archive_digest(conn),
        published_row_counts(conn)["raw_response"],
        intraday(conn).cost.model_dump(),
        {t: row_counts(conn)[t] for t in NORMALISED},
    )


def test_the_label_rule_in_python_and_in_sql_agree() -> None:
    cases = {
        INDEX: False,
        PRICES: False,
        "/v1/cryptocurrency/listings/historical": False,
        INDEX + "#5m-capture": True,
        PRICES + "#5m-capture": True,
        INDEX + "#hourly-capture": True,  # any other clearly capture-only label
        INDEX + "#5M-CAPTURE": True,
        INDEX + "#note": False,  # a label that does not say capture is not silently dropped
        "/v3/capture": False,  # the word alone, without the label marker
    }
    mem = sqlite3.connect(":memory:")
    mem.execute("CREATE TABLE t (endpoint TEXT)")
    mem.executemany("INSERT INTO t VALUES (?)", [(e,) for e in cases])
    kept = {r[0] for r in mem.execute(f"SELECT endpoint FROM t WHERE {NOT_CAPTURE_SQL}")}
    for endpoint, capture in cases.items():
        assert is_capture_only(endpoint) is capture, endpoint
        assert (endpoint not in kept) is capture, endpoint


def test_capture_rows_change_nothing_that_is_published(seeded: Archive) -> None:
    conn = seeded.conn
    normalize_all(conn, seeded)
    before = published_view(conn)
    total_before = row_counts(conn)["raw_response"]
    add_captures(seeded)
    assert row_counts(conn)["raw_response"] == total_before + 3  # they ARE archived
    normalize_all(conn, seeded)  # and a re-normalise must not pick them up
    assert published_view(conn) == before


def test_an_ordinary_response_still_changes_the_digest_and_the_count(seeded: Archive) -> None:
    """The guard the other way round: excluding captures must not make the digest blind."""
    conn = seeded.conn
    digest, count = archive_digest(conn), published_row_counts(conn)["raw_response"]
    seeded.put(
        INDEX, {**load_params("index_cmc100.params.json"), "count": 9}, 200, load_body("index_cmc100.json.gz")
    )
    assert archive_digest(conn) != digest
    assert published_row_counts(conn)["raw_response"] == count + 1


def test_an_unlabelled_five_minute_response_still_counts_towards_the_timing_cost(seeded: Archive) -> None:
    conn = seeded.conn
    n = intraday(conn).cost.requests_archived
    seeded.put(
        INDEX,
        {**load_params("index_cmc100.params.json"), "interval": "5m"},
        200,
        load_body("index_cmc100.json.gz"),
    )
    assert intraday(conn).cost.requests_archived == n + 1


@needs_local
@needs_export
def test_the_real_archive_reproduces_the_committed_digest_count_and_cost() -> None:
    """Whatever capture-only responses the local archive holds, the published view is the committed one."""
    conn = connect(LOCAL.db)
    manifest = json.loads((COMMITTED_EXPORT / "manifest.json").read_text())
    cf = json.loads((COMMITTED_EXPORT / "conformance.json").read_text())
    assert archive_digest(conn) == manifest["archive_digest"]
    assert published_row_counts(conn) == manifest["row_counts"]
    assert intraday(conn).cost.model_dump() == cf["intraday"]["cost"]


@needs_local
@needs_export
def test_the_rebuild_check_works_from_published_responses_only(monkeypatch: pytest.MonkeyPatch) -> None:
    """Run the real rebuild and look inside its scratch database at the moment it re-exports."""
    seen: dict[str, int] = {}
    real_export = verify.export_all

    def spy(conn: sqlite3.Connection, out: Path):  # type: ignore[no-untyped-def]
        seen["capture"] = conn.execute(
            f"SELECT COUNT(*) FROM raw_response WHERE NOT ({PUBLISHED_RESPONSES_SQL})"
        ).fetchone()[0]
        seen["all"] = conn.execute("SELECT COUNT(*) FROM raw_response").fetchone()[0]
        return real_export(conn, out)

    monkeypatch.setattr(verify, "export_all", spy)
    manifest = Manifest.model_validate_json((COMMITTED_EXPORT / "manifest.json").read_text())
    result = verify.check_rebuild(LOCAL, COMMITTED_EXPORT, manifest)
    assert result.status == "pass", result.detail
    assert seen == {"capture": 0, "all": manifest.row_counts["raw_response"]}
