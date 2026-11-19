from __future__ import annotations

import sqlite3

import pytest

from heft.archive import Archive
from heft.client import CMCClient, CMCError, RetryableHTTPError

from .conftest import load_body, load_params
from .helpers import ReplayTransport, recorded

ENDPOINT = "/v3/index/cmc100-historical"
FAKE_KEY = "test-key-0123456789abcdef-NOT-REAL"
JSON = {"content-type": "application/json"}


def _real_429() -> tuple[int, dict[str, str], bytes]:
    rec = recorded("real_429.json")
    return rec["status"], rec["headers"], rec["body"].encode()


def _no_wait(_state: object) -> float:
    return 0.0


async def test_backoff_recovers_from_real_429(archive: Archive) -> None:
    ok_body = load_body("index_cmc100.json.gz")
    transport = ReplayTransport([_real_429(), (200, JSON, ok_body)])
    async with CMCClient(
        archive, key=FAKE_KEY, transport=transport, wait=_no_wait, min_interval=0
    ) as client:
        result = await client.get(ENDPOINT, load_params("index_cmc100.params.json"))
    assert client.requests_made == 2
    assert client.retries == 1
    assert not result.cached
    assert len(result.payload["data"]) == 10
    statuses = [
        r["http_status"] for r in archive.conn.execute("SELECT http_status FROM raw_response")
    ]
    assert sorted(statuses) == [200, 429]  # the 429 itself is archived too


async def test_gives_up_after_max_attempts(archive: Archive) -> None:
    transport = ReplayTransport([_real_429()], repeat=True)
    async with CMCClient(
        archive, key=FAKE_KEY, transport=transport, wait=_no_wait, max_attempts=3, min_interval=0
    ) as client:
        with pytest.raises(RetryableHTTPError):
            await client.get(ENDPOINT, {"a": "1"})
    assert client.requests_made == 3


async def test_plan_gate_raises_cmc_error_without_retry(archive: Archive) -> None:
    rec = recorded("real_1006.json")
    transport = ReplayTransport([(rec["status"], JSON, rec["body"].encode())])
    async with CMCClient(
        archive, key=FAKE_KEY, transport=transport, wait=_no_wait, min_interval=0
    ) as client:
        with pytest.raises(CMCError) as err:
            await client.get("/v5/real-world-assets/quotes/historical", {"rwa_id": "3"})
    assert err.value.code == "1006"
    assert client.requests_made == 1


async def test_second_get_is_served_from_archive(seeded: Archive) -> None:
    transport = ReplayTransport([])  # any network call fails the test
    async with CMCClient(
        seeded, key=FAKE_KEY, transport=transport, wait=_no_wait, min_interval=0
    ) as client:
        result = await client.get(ENDPOINT, load_params("index_cmc100.params.json"))
    assert result.cached
    assert transport.calls == []


async def test_api_key_never_reaches_archive_or_errors(
    archive: Archive, conn: sqlite3.Connection
) -> None:
    rec = recorded("real_1006.json")
    ok_body = load_body("index_cmc100.json.gz")
    transport = ReplayTransport(
        [_real_429(), (200, JSON, ok_body), (rec["status"], JSON, rec["body"].encode())]
    )
    async with CMCClient(
        archive, key=FAKE_KEY, transport=transport, wait=_no_wait, min_interval=0
    ) as client:
        await client.get(ENDPOINT, load_params("index_cmc100.params.json"))
        with pytest.raises(CMCError) as err:
            await client.get("/v5/gated", {"x": "1"})
    # the header was sent...
    assert all(call.headers["x-cmc_pro_api_key"] == FAKE_KEY for call in transport.calls)
    # ...but appears nowhere we persist or raise.
    assert FAKE_KEY not in str(err.value)
    dump = "\n".join(str(tuple(row)) for row in conn.execute("SELECT * FROM raw_response"))
    assert FAKE_KEY not in dump
    for path in archive.root.rglob("*"):
        if path.is_file():
            assert FAKE_KEY.encode() not in path.read_bytes()
