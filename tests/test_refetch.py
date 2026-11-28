"""`heft refetch`: what it asks for, what it refuses, and that the README's scope matches.

The full-plan test replays the real command against the local archive's real recorded responses (it needs
that archive and skips without it). Nothing here reaches the network and no key is read."""

from __future__ import annotations

import asyncio
import json
import re
from datetime import date
from pathlib import Path

import pytest

from heft import refetch
from heft.archive import PUBLISHED_RESPONSES_SQL, Archive
from heft.client import CMCClient
from heft.config import data_paths
from heft.db import connect
from heft.engine import METHOD_VERSION
from heft.export import export_all
from heft.ingest import intraday_requests

from .conftest import load_body
from .test_verify import COMMITTED_EXPORT, needs_export

LOCAL = data_paths()
needs_local = pytest.mark.skipif(not LOCAL.db.exists(), reason="no local heft archive")
README = Path(__file__).resolve().parents[1] / "README.md"
START = date(2024, 1, 1)
INDEX = "/v3/index/cmc100-historical"


def readme_block(title: str) -> list[str]:
    text = README.read_text()
    m = re.search(rf"<summary>{re.escape(title)}[^<]*</summary>\s*```text\n(.*?)```", text, re.S)
    assert m is not None, title
    return m.group(1).strip().split("\n")


def readme_ids() -> list[int]:
    return [int(x) for line in readme_block("Asset ids requested") for x in line.split()]


# ---- the documented scope, on any checkout -------------------------------------------------------


@needs_export
def test_the_documented_listing_dates_and_windows_are_the_codes_and_the_exports() -> None:
    dates = [x for line in readme_block("Ranked listing dates") for x in line.split()]
    assert dates == [d.isoformat() for d in refetch.listing_dates(START, refetch.PUBLISHED_END)]
    provenance = json.loads((COMMITTED_EXPORT / "provenance.json").read_text())
    assert dates == sorted(provenance["listings"]) and len(dates) == 70
    windows = [tuple(line.split(" to ")) for line in readme_block("5-minute windows")]
    code_windows = sorted({(p["time_start"], p["time_end"]) for _d, _e, _c, p in intraday_requests()})
    assert sorted(windows) == code_windows
    conformance = json.loads((COMMITTED_EXPORT / "conformance.json").read_text())
    assert sorted({w["date"] for w in conformance["intraday"]["windows"]}) == sorted(
        {end[:10] for _start, end in windows}
    )


@needs_export
def test_the_documented_assets_cover_every_asset_the_export_names() -> None:
    manifest = json.loads((COMMITTED_EXPORT / "manifest.json").read_text())
    assert manifest["date_range"] == [START.isoformat(), refetch.PUBLISHED_END.isoformat()]
    assert manifest["method_version"] == METHOD_VERSION
    assert f"| Method version | `{METHOD_VERSION}` |" in README.read_text()
    ids = readme_ids()
    assert ids == sorted(set(ids)) and len(ids) == 217 and 28683 in ids and 20314 not in ids
    named: set[int] = set()
    for code in ("cmc100", "cmc20"):
        named |= {
            int(a)
            for a in json.loads((COMMITTED_EXPORT / "attribution" / f"{code}.json").read_text())["assets"]
        }
    replica = json.loads((COMMITTED_EXPORT / "replica.json").read_text())
    named |= {n["asset_id"] for n in replica["ingested_for_replica"]}
    named |= {int(a) for a in json.loads((COMMITTED_EXPORT / "ablation.json").read_text())["assets"]}
    assert named <= set(ids)
    assert manifest["row_counts"]["raw_response"] == 359


# ---- safeguards ----------------------------------------------------------------------------------


def test_the_target_must_be_new_or_an_unfinished_run_of_the_same_settings(tmp_path: Path) -> None:
    end = refetch.PUBLISHED_END
    occupied = tmp_path / "someone-elses-data"
    occupied.mkdir()
    (occupied / "heft.sqlite").write_bytes(b"x")
    with pytest.raises(refetch.RefetchError, match="not made by heft refetch"):
        refetch.prepare_target(occupied, START, end, resume=True, source=None)
    assert (occupied / "heft.sqlite").read_bytes() == b"x"
    fresh = tmp_path / "fresh"
    refetch.prepare_target(fresh, START, end, resume=False, source=None)
    with pytest.raises(refetch.RefetchError, match="--resume"):
        refetch.prepare_target(fresh, START, end, resume=False, source=None)
    refetch.prepare_target(fresh, START, end, resume=True, source=None)
    with pytest.raises(refetch.RefetchError, match="other settings"):
        refetch.prepare_target(fresh, START, date(2025, 1, 1), resume=True, source=None)
    for into in (tmp_path / "src", tmp_path / "src" / "inside", tmp_path):
        with pytest.raises(refetch.RefetchError, match="separate"):
            refetch.prepare_target(into, START, end, resume=False, source=tmp_path / "src")


def test_replay_serves_recorded_attempts_in_order_and_fails_on_anything_unrecorded(tmp_path: Path) -> None:
    source = connect(tmp_path / "source" / "heft.sqlite")
    archive = Archive(tmp_path / "source" / "archive", source)
    params = {"time_start": "2026-07-31T23:40:00Z", "interval": "5m", "count": 9}
    limited = b'{"status":{"error_code":"1022","credit_count":0}}'
    body = load_body("index_cmc100.json.gz")
    archive.put(INDEX, params, 429, limited)
    archive.put(INDEX, params, 200, body)
    gone = archive.put(INDEX, {**params, "count": 8}, 200, body)
    archive.supersede([gone.id], "test")
    archive.put(INDEX + "#5m-capture", {**params, "count": 7}, 200, body)
    source.close()
    recorded = refetch.recorded_responses(tmp_path / "source")
    assert list(recorded) == [refetch.request_key(INDEX, params)]  # no superseded, no capture-only
    transport = refetch.RecordedTransport(recorded)
    out = connect(tmp_path / "out" / "heft.sqlite")
    target = Archive(tmp_path / "out" / "archive", out)

    async def go() -> int:
        async with CMCClient(
            target, keyless=True, transport=transport, min_interval=0, wait=lambda _s: 0
        ) as c:
            await c.get(INDEX, params)  # the recorded 429, then the recorded answer
            retries = c.retries
            with pytest.raises(refetch.ReplayGap):
                await c.get(INDEX, {**params, "count": 8})
            return retries

    assert asyncio.run(go()) == 1
    assert [r[0] for r in out.execute("SELECT http_status FROM raw_response ORDER BY id")] == [429, 200]
    assert transport.never_asked() == [] and transport.unused_answers() == 0


# ---- the whole plan against the real recorded responses -----------------------------------------


@needs_local
@needs_export
def test_replaying_the_command_reproduces_the_published_basis_exactly(tmp_path: Path) -> None:
    into = tmp_path / "refetch"
    report = asyncio.run(refetch.run(into, replay_from=LOCAL.root, progress=lambda _m: None))
    transport = report.transport
    assert transport is not None and transport.never_asked() == [] and report.fetched.gaps == []
    assert (len(transport.asked), report.responses, report.keyless_requests) == (352, 359, 17)
    assert len(transport.keyless) == 10  # only the 5-minute rows go through the keyless route
    assert report.fetched.requested_ids == readme_ids()
    assert report.fetched.unpriced_ids == [28683] and report.fetched.rounds == [217]

    def records(path: Path, where: str) -> list[tuple[object, ...]]:
        conn = connect(path)
        rows = conn.execute(
            f"SELECT endpoint, params_json, sha256, http_status FROM raw_response WHERE {where}"
            " ORDER BY 1, 2, 3, 4"
        ).fetchall()
        return [tuple(r) for r in rows]

    assert records(into / "heft.sqlite", "1") == records(LOCAL.db, PUBLISHED_RESPONSES_SQL)
    conn = connect(into / "heft.sqlite")
    manifest = export_all(conn, into / "export")
    committed = json.loads((COMMITTED_EXPORT / "manifest.json").read_text())
    assert manifest.archive_digest == committed["archive_digest"]
    assert manifest.derived_digest == committed["derived_digest"]
    differing = {
        f
        for f in committed["files"]
        if (into / "export" / f).read_bytes() != (COMMITTED_EXPORT / f).read_bytes()
    }
    assert differing == {"provenance.json", "rebalances.json"}  # response ids and fetch times only


@needs_local
def test_a_replay_source_missing_one_request_is_reported_as_a_gap(tmp_path: Path) -> None:
    recorded = refetch.recorded_responses(LOCAL.root)
    dropped = next(k for k in recorded if k[0].endswith("listings/historical"))
    del recorded[dropped]
    transport = refetch.RecordedTransport(recorded)
    conn = connect(tmp_path / "out" / "heft.sqlite")
    archive = Archive(tmp_path / "out" / "archive", conn)

    async def go() -> None:
        async with (
            CMCClient(archive, key="replay-no-key", transport=transport, min_interval=0) as client,
            CMCClient(archive, keyless=True, transport=transport, min_interval=0) as keyless,
        ):
            await refetch.fetch_all(
                client, keyless, conn, archive, START, refetch.PUBLISHED_END, lambda _m: None
            )

    with pytest.raises(refetch.ReplayGap, match="listings/historical"):
        asyncio.run(go())
