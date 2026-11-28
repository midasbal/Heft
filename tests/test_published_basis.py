"""The published basis: which archived responses the export derives from. Superseded responses stay in the
append-only archive but must not reach anything published, and the 5-minute check's cost is canonical.

Real recorded response bodies only; no mocks."""

from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest

from heft.archive import Archive, published_responses_sql
from heft.config import data_paths
from heft.db import connect, row_counts
from heft.engine.conformance import intraday
from heft.export import archive_digest, published_row_counts
from heft.normalize import normalize_all

from .conftest import load_body, load_params

LOCAL = data_paths()
needs_local = pytest.mark.skipif(not LOCAL.db.exists(), reason="no local heft archive")
INDEX = "/v3/index/cmc100-historical"
NORMALISED = ("index_snapshot", "index_constituent", "asset_price", "listing_snapshot")


def published_view(conn: sqlite3.Connection) -> tuple[str, int, dict[str, int]]:
    return (
        archive_digest(conn),
        published_row_counts(conn)["raw_response"],
        {t: row_counts(conn)[t] for t in NORMALISED},
    )


def test_a_superseded_response_stays_in_the_archive_and_reaches_nothing_published(seeded: Archive) -> None:
    conn = seeded.conn
    normalize_all(conn, seeded)
    before = published_view(conn)
    params = {**load_params("index_cmc100.params.json"), "count": 9}
    old = seeded.put(INDEX, params, 200, load_body("index_cmc100.json.gz"))
    assert published_view(conn)[:2] != before[:2]  # in the basis until it is superseded
    assert seeded.find_ok(INDEX, params) == old.id
    seeded.supersede([old.id], "test: replaced by a later fetch")
    assert published_view(conn) == before
    assert seeded.find_ok(INDEX, params) is None  # or ingest would skip a request normalisation never sees
    assert seeded.read_body(old.id)  # still there, and still integrity-checked
    with pytest.raises(sqlite3.IntegrityError):
        seeded.supersede([old.id], "twice")


def test_normalisation_takes_values_and_names_from_the_basis_only(seeded: Archive) -> None:
    """The normaliser keeps the first value it sees, so an older response must really be ignored."""
    conn = seeded.conn
    first = conn.execute("SELECT id FROM raw_response WHERE endpoint=? ORDER BY id", (INDEX,)).fetchone()[0]
    seeded.supersede([first], "test")
    normalize_all(conn, seeded)
    used = {
        r[0]
        for r in conn.execute("SELECT DISTINCT raw_response_id FROM index_snapshot WHERE index_code='cmc100'")
    }
    assert first not in used


def test_the_five_minute_cost_counts_distinct_answered_requests_only(seeded: Archive) -> None:
    conn = seeded.conn
    base = intraday(conn).cost
    five = {**load_params("index_cmc100.params.json"), "interval": "5m"}
    body = load_body("index_cmc100.json.gz")
    limited = b'{"status":{"error_code":"1022","credit_count":0}}'
    for status, content in ((429, limited), (500, b'{"status":{"error_code":"500","credit_count":0}}')):
        seeded.put(INDEX, five, status, content)  # retries before the answer
    assert intraday(conn).cost == base
    seeded.put(INDEX, five, 200, body)
    once = intraday(conn).cost
    assert once.requests_archived == once.responses_ok == base.requests_archived + 1
    seeded.put(INDEX, five, 200, body.replace(b'"error_message"', b'"error_message" ', 1))  # a repeat
    assert intraday(conn).cost == once


def test_the_rebuild_filter_reads_the_source_databases_superseded_list(tmp_path: Path) -> None:
    """Unqualified, the subquery would read the scratch database's empty list and copy everything."""
    src = connect(tmp_path / "src.sqlite")
    archive = Archive(tmp_path / "archive", src)
    ids = [archive.put(INDEX, {"n": n}, 200, load_body("index_cmc100.json.gz")).id for n in range(3)]
    archive.supersede(ids[:2], "test")
    src.close()
    work = connect(tmp_path / "work.sqlite")
    work.execute("ATTACH DATABASE ? AS src", (str(tmp_path / "src.sqlite"),))
    work.execute(
        f"INSERT INTO raw_response SELECT * FROM src.raw_response WHERE {published_responses_sql('src.')}"
    )
    assert [r[0] for r in work.execute("SELECT id FROM raw_response")] == ids[2:]


@needs_local
def test_the_local_archive_publishes_the_clean_fetch_and_keeps_the_rest() -> None:
    conn = connect(LOCAL.db)
    one = lambda q: conn.execute(q).fetchone()[0]  # noqa: E731
    if not one("SELECT COUNT(*) FROM superseded_response"):
        pytest.skip("this local archive was never re-based")
    assert one(f"SELECT COUNT(*) FROM raw_response WHERE {published_responses_sql()}") == 359
    assert one("SELECT COUNT(*) FROM superseded_response") == 430
    assert one("SELECT COUNT(*) FROM raw_response WHERE endpoint LIKE '%#5m-capture'") == 1963
    assert one("SELECT COUNT(DISTINCT asset_id) FROM asset_price") == 216
    assert (
        one(
            "SELECT COUNT(*) FROM superseded_response s JOIN raw_response r ON r.id=s.raw_response_id"
            " WHERE r.endpoint LIKE '%#%'"
        )
        == 0
    )
