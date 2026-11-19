"""Small OHLCV sample used by the error budget to test the price-basis hypothesis.

Pulls daily candles for a handful of large constituents (archived like every response) and
compares quote prices at 00:00 UTC with candle opens and closes.

Uses the deprecated /v2/cryptocurrency/ohlcv/historical: the current /v5 endpoint returned
error 1006 for windows longer than about a month on this key (observed 2026-11-20), while the
v2 endpoint serves the whole range in one call.
"""

from __future__ import annotations

import json
from datetime import date
from typing import Any

from heft.archive import Archive
from heft.client import CMCClient

ENDPOINT = "/v2/cryptocurrency/ohlcv/historical"
SAMPLE_IDS = [1, 1027, 52, 1839, 5426, 74, 1958, 2010]  # BTC ETH XRP BNB SOL DOGE TRX ADA


def _iso(d: date) -> str:
    return f"{d.isoformat()}T00:00:00Z"


def sample_params(ids: list[int], start: date, end: date) -> dict[str, Any]:
    return {
        "id": ",".join(str(i) for i in ids),
        "time_period": "daily",
        "time_start": _iso(start),
        "time_end": _iso(end),
        "interval": "daily",
        "convert": "USD",
    }


async def ingest_ohlcv_sample(
    client: CMCClient, ids: list[int], start: date, end: date
) -> dict[str, Any]:
    result = await client.get(ENDPOINT, sample_params(ids, start, end))
    data: dict[str, Any] = result.payload["data"]
    return data


def candles(payload: dict[str, Any]) -> dict[int, dict[str, dict[str, float]]]:
    """{asset_id: {time_open_date: {open, high, low, close, volume}}}."""
    out: dict[int, dict[str, dict[str, float]]] = {}
    for key, entry in payload.items():
        entry = entry[0] if isinstance(entry, list) else entry
        days: dict[str, dict[str, float]] = {}
        for q in entry["quotes"]:
            usd = q["quote"]["USD"]
            days[q["time_open"][:10]] = {
                k: float(usd[k]) for k in ("open", "high", "low", "close", "volume")
            }
        out[int(key)] = days
    return out


def load_sample(archive: Archive, ids: list[int], start: date, end: date) -> dict[str, Any] | None:
    rec = archive.find_ok(ENDPOINT, sample_params(ids, start, end))
    if rec is None:
        return None
    payload: dict[str, Any] = json.loads(archive.read_body(rec))["data"]
    return payload
