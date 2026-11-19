"""Capture REAL API responses as test fixtures (nothing here is synthetic).

Run once from the repo root with CMC_API_KEY set and a populated archive:

    .venv/bin/python scripts/make_fixtures.py

Writes small files into tests/fixtures/:
  * real_1006.json         a genuine plan-gate response (error 1006)
  * real_429.json          a genuine HTTP 429 from the keyless route (no key is sent)
  * index_cmc100.json.gz   one archived 10-day CMC100 history response
  * index_cmc20.json.gz    one archived 10-day CMC20 history response
  * prices.json.gz         a real quotes/historical response for 3 assets over ~10 days
"""

from __future__ import annotations

import asyncio
import gzip
import json
import tempfile
from pathlib import Path

import httpx

from heft.archive import Archive
from heft.client import CMCClient
from heft.config import data_paths
from heft.db import connect

OUT = Path(__file__).resolve().parent.parent / "tests" / "fixtures"


def capture_429() -> None:
    url = "https://pro-api.coinmarketcap.com/public-api/v3/cryptocurrency/quotes/latest"
    with httpx.Client(timeout=30) as http:
        for _ in range(80):
            r = http.get(url, params={"id": "1"})
            if r.status_code == 429:
                wanted = ("retry-after", "content-type")
                keep = {k: v for k, v in r.headers.items() if k.lower() in wanted}
                (OUT / "real_429.json").write_text(
                    json.dumps({"status": 429, "headers": keep, "body": r.text}, indent=2)
                )
                print("captured real 429; headers kept:", sorted(keep))
                return
    raise SystemExit("did not receive a 429 within 80 keyless requests")


def capture_gate() -> None:
    """A genuine plan-gate (error 1006) response, from an endpoint this key cannot use."""
    from heft.config import api_key

    r = httpx.get(
        "https://pro-api.coinmarketcap.com/v5/real-world-assets/quotes/historical",
        params={"rwa_id": "3", "interval": "1d", "count": "3"},
        headers={"X-CMC_PRO_API_KEY": api_key()},
        timeout=30,
    )
    (OUT / "real_1006.json").write_text(json.dumps({"status": r.status_code, "body": r.text}))
    print("captured gate response, HTTP", r.status_code)


def capture_index_windows() -> None:
    paths = data_paths()
    conn = connect(paths.db)
    archive = Archive(paths.archive, conn)
    for endpoint, name in (
        ("/v3/index/cmc100-historical", "index_cmc100.json.gz"),
        ("/v3/index/cmc20-historical", "index_cmc20.json.gz"),
    ):
        row = conn.execute(
            "SELECT id, params_json FROM raw_response WHERE endpoint=? AND http_status=200"
            " AND api_error_code='0' AND body_bytes > 5000 AND params_json LIKE '%2026-10-%'"
            " ORDER BY id LIMIT 1",
            (endpoint,),
        ).fetchone()
        if row is None:
            raise SystemExit(f"no archived window for {endpoint} yet")
        body = archive.read_body(row["id"])
        (OUT / name).write_bytes(gzip.compress(body, mtime=0))
        (OUT / name.replace(".json.gz", ".params.json")).write_text(row["params_json"])
        print(name, len(body), "bytes")


async def capture_prices() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        conn = connect(Path(tmp) / "t.sqlite")
        archive = Archive(Path(tmp) / "a", conn)
        async with CMCClient(archive) as client:
            result = await client.get(
                "/v3/cryptocurrency/quotes/historical",
                {
                    "id": "1,1027,825",
                    "time_start": "2026-11-01T00:00:00Z",
                    "time_end": "2026-11-10T00:00:00Z",
                    "interval": "daily",
                    "count": 10,
                },
            )
        body = archive.read_body(result.record_id)
        (OUT / "prices.json.gz").write_bytes(gzip.compress(body, mtime=0))
        row = conn.execute(
            "SELECT params_json FROM raw_response WHERE id=?", (result.record_id,)
        ).fetchone()
        (OUT / "prices.params.json").write_text(row["params_json"])
        print("prices.json.gz", len(body), "bytes")


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    capture_429()
    capture_gate()
    capture_index_windows()
    asyncio.run(capture_prices())
