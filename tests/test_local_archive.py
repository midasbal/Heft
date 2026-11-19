"""Checks against the real local archive and database produced by `heft ingest`.

Skipped automatically when no local data exists (e.g. on a fresh clone), because the raw
archive and database are local artifacts that are never committed.
"""

from __future__ import annotations

import sqlite3

import pytest

from heft.archive import Archive
from heft.config import data_paths
from heft.db import connect

paths = data_paths()
pytestmark = pytest.mark.skipif(not paths.db.exists(), reason="no local heft data")


@pytest.fixture(scope="module")
def local() -> tuple[sqlite3.Connection, Archive]:
    conn = connect(paths.db)
    return conn, Archive(paths.archive, conn)


def test_every_archived_body_matches_its_sha256(local: tuple[sqlite3.Connection, Archive]) -> None:
    conn, archive = local
    ids = [r[0] for r in conn.execute("SELECT id FROM raw_response")]
    assert ids
    for rid in ids:
        archive.read_body(rid)  # raises on any sha256 mismatch


def test_weights_sum_to_about_100_for_every_snapshot(
    local: tuple[sqlite3.Connection, Archive],
) -> None:
    conn, _ = local
    rows = conn.execute(
        "SELECT index_code, as_of_date, SUM(weight) s FROM index_constituent"
        " GROUP BY index_code, as_of_date"
    ).fetchall()
    assert rows
    off = [(r["index_code"], r["as_of_date"], r["s"]) for r in rows if abs(r["s"] - 100) > 0.15]
    assert off == []


def test_index_history_has_no_date_gaps(local: tuple[sqlite3.Connection, Archive]) -> None:
    conn, _ = local
    for code in ("cmc100", "cmc20"):
        first, last, n = conn.execute(
            "SELECT MIN(as_of_date), MAX(as_of_date), COUNT(*) FROM index_snapshot"
            " WHERE index_code=?",
            (code,),
        ).fetchone()
        if n:
            from datetime import date

            span = (date.fromisoformat(last) - date.fromisoformat(first)).days + 1
            assert n == span, f"{code}: {n} snapshots over {span} days"
