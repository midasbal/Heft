from __future__ import annotations

import sqlite3
from datetime import date, timedelta

import pytest
from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st

from heft.archive import Archive
from heft.client import CMCClient
from heft.db import row_counts
from heft.ingest import index_windows, ingest_index, price_windows
from heft.normalize import normalize_all

from .conftest import load_body, load_params
from .helpers import ReplayTransport

JSON = {"content-type": "application/json"}
FAKE_KEY = "test-key-not-real"


def test_normalize_is_idempotent(seeded: Archive, conn: sqlite3.Connection) -> None:
    first = normalize_all(conn, seeded)
    counts = row_counts(conn)
    assert counts["index_snapshot"] == 20  # 10 daily rows from each index fixture
    assert counts["index_constituent"] == 10 * 100 + 10 * 20
    assert counts["asset_price"] > 0
    second = normalize_all(conn, seeded)
    assert row_counts(conn) == counts
    assert second.inserted.get("index_snapshot", 0) == 0
    assert second.inserted.get("index_constituent", 0) == 0
    assert second.inserted.get("asset_price", 0) == 0
    assert second.conflicts == 0
    assert first.inserted["index_snapshot"] == 20


def test_cmc20_rows_carry_units_and_price(seeded: Archive, conn: sqlite3.Connection) -> None:
    normalize_all(conn, seeded)
    bad = conn.execute(
        "SELECT COUNT(*) FROM index_constituent WHERE index_code='cmc20'"
        " AND (units IS NULL OR price_usd IS NULL)"
    ).fetchone()[0]
    assert bad == 0
    cmc100_units = conn.execute(
        "SELECT COUNT(*) FROM index_constituent WHERE index_code='cmc100' AND units IS NOT NULL"
    ).fetchone()[0]
    assert cmc100_units == 0


async def test_ingest_skips_fetched_windows(archive: Archive, conn: sqlite3.Connection) -> None:
    params = load_params("index_cmc100.params.json")
    start = date.fromisoformat(params["time_start"][:10])
    end = date.fromisoformat(params["time_end"][:10])
    transport = ReplayTransport([(200, JSON, load_body("index_cmc100.json.gz"))])
    async with CMCClient(archive, key=FAKE_KEY, transport=transport, min_interval=0) as client:
        first = await ingest_index(client, archive, "cmc100", start, end, progress=lambda _s: None)
        second = await ingest_index(client, archive, "cmc100", start, end, progress=lambda _s: None)
    assert (first.requests, first.cached) == (1, 0)
    assert (second.requests, second.cached) == (0, 1)
    assert len(transport.calls) == 1
    normalize_all(conn, archive)
    n = row_counts(conn)["index_snapshot"]
    normalize_all(conn, archive)
    assert row_counts(conn)["index_snapshot"] == n == 10


@given(
    start=st.dates(min_value=date(2024, 1, 1), max_value=date(2026, 1, 1)),
    span=st.integers(min_value=0, max_value=400),
)
def test_index_windows_tile_the_range_exactly(start: date, span: int) -> None:
    end = start + timedelta(days=span)
    days: list[date] = []
    for w_start, w_end in index_windows(start, end):
        assert (w_end - w_start).days <= 9
        days.extend(w_start + timedelta(days=i) for i in range((w_end - w_start).days + 1))
    assert days == [start + timedelta(days=i) for i in range(span + 1)]


@given(
    start=st.dates(min_value=date(2024, 1, 1), max_value=date(2026, 1, 1)),
    span=st.integers(min_value=0, max_value=900),
)
def test_price_windows_tile_the_range_exactly(start: date, span: int) -> None:
    end = start + timedelta(days=span)
    days: list[date] = []
    for w_start, w_end in price_windows(start, end):
        days.extend(w_start + timedelta(days=i) for i in range((w_end - w_start).days + 1))
    assert days == [start + timedelta(days=i) for i in range(span + 1)]


@settings(max_examples=40, suppress_health_check=[HealthCheck.function_scoped_fixture])
@given(data=st.data())
def test_weights_sum_to_about_100(
    seeded: Archive, conn: sqlite3.Connection, data: st.DataObject
) -> None:
    normalize_all(conn, seeded)
    keys = [
        (r["index_code"], r["as_of_date"])
        for r in conn.execute("SELECT DISTINCT index_code, as_of_date FROM index_constituent")
    ]
    assert keys
    code, day = data.draw(st.sampled_from(keys))
    total = conn.execute(
        "SELECT SUM(weight) FROM index_constituent WHERE index_code=? AND as_of_date=?",
        (code, day),
    ).fetchone()[0]
    assert total == pytest.approx(100.0, abs=0.15)
