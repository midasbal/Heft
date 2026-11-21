"""`heft revisions`: the diff logic, exercised with RECORDED real responses and no network.

The recorded response is served back as the "fresh" fetch: once unchanged (the archive and the fresh
response are identical) and once with two values edited (there is no real revised response to record, so
the edit is the only synthetic part, and it is marked in the test)."""

from __future__ import annotations

import json
import sqlite3
from datetime import date
from pathlib import Path
from typing import Any

import pytest

from heft import revisions
from heft.archive import Archive
from heft.client import CMCClient
from heft.db import connect
from heft.normalize import normalize_all

from .conftest import load_body, load_params
from .helpers import ReplayTransport

JSON_HEADERS = {"content-type": "application/json"}
ENDPOINT = "/v3/index/cmc100-historical"
PRICES = "/v3/cryptocurrency/quotes/historical"


def scratch_archive(tmp_path: Path) -> Archive:
    return Archive(tmp_path / "scratch-archive", connect(tmp_path / "scratch.sqlite"))


def client_for(scratch: Archive, body: bytes) -> CMCClient:
    return CMCClient(
        scratch, keyless=True, transport=ReplayTransport([(200, JSON_HEADERS, body)]), min_interval=0
    )


def edited(body: bytes) -> tuple[bytes, str, str]:
    """The recorded body with two values changed: a day's level, and one constituent's weight."""
    payload = json.loads(body)
    payload["data"][2]["value"] += 0.37
    row = payload["data"][5]
    row["constituents"][7]["weight"] += 0.01
    return json.dumps(payload).encode(), payload["data"][2]["update_time"][:10], row["update_time"][:10]


async def test_an_identical_response_has_no_revisions(seeded: Archive, tmp_path: Path) -> None:
    params = load_params("index_cmc100.params.json")
    scratch = scratch_archive(tmp_path)
    async with client_for(scratch, load_body("index_cmc100.json.gz")) as client:
        res = await revisions.check_index_window(client, scratch, seeded, ENDPOINT, "cmc100", params)
    assert res.revisions == []
    assert res.compared == 1010  # 10 days x (1 level + 100 weights)
    assert res.only_archived == res.only_fresh == 0
    assert (res.first_date, res.last_date) == ("2026-09-27", "2026-10-06")


async def test_a_changed_response_reports_each_difference_with_date_and_field(
    seeded: Archive, tmp_path: Path
) -> None:
    params = load_params("index_cmc100.params.json")
    body, level_day, weight_day = edited(load_body("index_cmc100.json.gz"))
    scratch = scratch_archive(tmp_path)
    async with client_for(scratch, body) as client:
        res = await revisions.check_index_window(client, scratch, seeded, ENDPOINT, "cmc100", params)
    assert len(res.revisions) == 2
    by_field = {r.field.split(" ")[0]: r for r in res.revisions}
    level = by_field["value"]
    assert (level.date, level.kind, level.subject) == (level_day, "index", "cmc100")
    assert level.fresh - level.archived == pytest.approx(0.37)
    weight = by_field["weight"]
    assert weight.date == weight_day and weight.fresh - weight.archived == pytest.approx(0.01)
    assert "of asset" in weight.field  # which constituent, too


async def test_a_coverage_difference_is_not_a_revision(seeded: Archive, tmp_path: Path) -> None:
    params = load_params("index_cmc100.params.json")
    payload = json.loads(load_body("index_cmc100.json.gz"))
    payload["data"] = payload["data"][:8]  # the fresh response is two days short
    scratch = scratch_archive(tmp_path)
    async with client_for(scratch, json.dumps(payload).encode()) as client:
        res = await revisions.check_index_window(client, scratch, seeded, ENDPOINT, "cmc100", params)
    assert res.revisions == []
    assert res.only_archived == 202 and res.only_fresh == 0


async def test_prices_are_diffed_against_the_normalised_archive(seeded: Archive, tmp_path: Path) -> None:
    normalize_all(seeded.conn, seeded)
    params = load_params("prices.params.json")
    ids = [int(i) for i in params["id"].split(",")][:3]
    start = date.fromisoformat(params["time_start"][:10])
    end = date.fromisoformat(params["time_end"][:10])
    body = load_body("prices.json.gz")
    scratch = scratch_archive(tmp_path)
    async with client_for(scratch, body) as client:
        same = await revisions.check_price_window(client, scratch, seeded.conn, ids, start, end)
    assert same.revisions == [] and same.compared > 0
    payload = json.loads(body)
    first = next(iter(payload["data"].values()))
    entry = first[0] if isinstance(first, list) else first
    point = entry["quotes"][3]
    point["quote"]["USD"]["price"] *= 1.001  # the one synthetic edit
    scratch2 = scratch_archive(tmp_path / "second")
    async with client_for(scratch2, json.dumps(payload).encode()) as client:
        changed = await revisions.check_price_window(client, scratch2, seeded.conn, [entry["id"]], start, end)
    assert [r.field for r in changed.revisions] == ["price"]
    assert changed.revisions[0].date == point["timestamp"][:10]
    assert changed.revisions[0].subject == str(entry["id"])


async def test_the_main_archive_is_never_written(seeded: Archive, tmp_path: Path) -> None:
    before = seeded.conn.execute("SELECT COUNT(*) FROM raw_response").fetchone()[0]
    scratch = scratch_archive(tmp_path)
    params = load_params("index_cmc100.params.json")
    async with client_for(scratch, load_body("index_cmc100.json.gz")) as client:
        await revisions.check_index_window(client, scratch, seeded, ENDPOINT, "cmc100", params)
    assert seeded.conn.execute("SELECT COUNT(*) FROM raw_response").fetchone()[0] == before
    assert scratch.conn.execute("SELECT COUNT(*) FROM raw_response").fetchone()[0] == 1


def test_the_plan_is_bounded_and_deterministic(seeded: Archive) -> None:
    plan = revisions.plan_index_windows(seeded.conn, 3, date(2026, 11, 21))
    assert [(c, p["time_start"][:10]) for _, c, p in plan] == [
        ("cmc100", "2026-09-27"),
        ("cmc20", "2026-09-27"),
    ]
    assert revisions.plan_index_windows(seeded.conn, 3, date(2026, 11, 21)) == plan
    # outside keyless reach (or too recent to be settled) nothing is planned
    assert revisions.plan_index_windows(seeded.conn, 3, date(2028, 1, 1)) == []
    assert revisions.plan_index_windows(seeded.conn, 3, date(2026, 10, 7)) == []


def test_the_report_reads_cleanly_both_ways() -> None:
    clean = revisions.RevisionReport(
        windows=[
            revisions.WindowResult(
                "cmc100 2026-09-27 to 2026-10-06", "2026-09-27", "2026-10-06", compared=1010
            )
        ],
        requests=1,
    )
    text = revisions.render(clean)
    assert "No revisions found." in text and "REVISIONS FOUND" not in text
    assert "Run it a few times" in text
    rev = revisions.Revision("index", "cmc100", "2026-09-29", "value", 150.0, 150.37)
    dirty = revisions.RevisionReport(
        windows=[
            revisions.WindowResult("w", "2026-09-27", "2026-10-06", compared=5, revisions=[rev]),
        ]
    )
    text = revisions.render(dirty)
    assert (
        "REVISIONS FOUND: 1" in text and "2026-09-29  index cmc100  value: archived 150 -> now 150.37" in text
    )
    assert "No revisions found." not in text


def test_diff_values_ignores_float_noise_but_not_real_changes() -> None:
    a: dict[tuple[Any, ...], float] = {("price", "1", "2026-01-01", "price", 1): 100.0}
    same = revisions.diff_values(a, {("price", "1", "2026-01-01", "price", 1): 100.0 * (1 + 1e-14)}, "x")
    assert same.revisions == []
    moved = revisions.diff_values(a, {("price", "1", "2026-01-01", "price", 1): 100.01}, "x")
    assert len(moved.revisions) == 1


def test_the_connection_used_for_planning_is_read_only_in_effect(seeded: Archive) -> None:
    conn: sqlite3.Connection = seeded.conn
    before = conn.total_changes
    revisions.plan_index_windows(conn, 3, date(2026, 11, 21))
    assert conn.total_changes == before
