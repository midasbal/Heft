"""Ingest orchestration: index history, then the constituent id union, then prices.

Every step is resumable: requests already answered successfully are served from the archive
without a network call, so re-running skips completed windows and adds no rows.
"""

from __future__ import annotations

import sqlite3
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any

from heft.archive import Archive
from heft.client import CMCClient
from heft.normalize import (
    INDEX_ENDPOINTS,
    LISTINGS_ENDPOINT,
    PRICES_ENDPOINT,
    NormalizeReport,
    normalize_all,
)
from heft.pairing import listing_dates_to_ingest

INDEX_PAGE_DAYS = 10  # the API returns at most 10 rows per call when a time range is given
PRICE_WINDOW_DAYS = 180
PRICE_IDS_PER_CALL = 50

ProgressFn = Callable[[str], None]


def _iso(d: date) -> str:
    return datetime(d.year, d.month, d.day, tzinfo=UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def today_utc() -> date:
    return datetime.now(UTC).date()


def index_windows(start: date, end: date) -> Iterator[tuple[date, date]]:
    """Non-overlapping 10-day windows covering [start, end]."""
    cur = start
    while cur <= end:
        yield cur, min(cur + timedelta(days=INDEX_PAGE_DAYS - 1), end)
        cur += timedelta(days=INDEX_PAGE_DAYS)


@dataclass
class StepStats:
    requests: int = 0
    cached: int = 0


async def ingest_index(
    client: CMCClient,
    archive: Archive,
    index_code: str,
    start: date,
    end: date,
    progress: ProgressFn = print,
) -> StepStats:
    endpoint = next(e for e, c in INDEX_ENDPOINTS.items() if c == index_code)
    stats = StepStats()
    windows = list(index_windows(start, end))
    for n, (w_start, w_end) in enumerate(windows, 1):
        # Index rows are stamped 00:00 UTC; a window [start, start+9d] yields 10 daily rows.
        params = {
            "time_start": _iso(w_start),
            "time_end": _iso(w_end),
            "interval": "daily",
            "count": INDEX_PAGE_DAYS,
        }
        result = await client.get(endpoint, params)
        stats.cached += int(result.cached)
        stats.requests += int(not result.cached)
        if n % 10 == 0 or n == len(windows):
            progress(
                f"[{index_code}] window {n}/{len(windows)} ({w_end}) "
                f"credits so far: {archive.total_credits()}"
            )
    return stats


def constituent_id_union(conn: sqlite3.Connection) -> list[int]:
    rows = conn.execute("SELECT DISTINCT asset_id FROM index_constituent ORDER BY asset_id")
    return [int(r[0]) for r in rows]


def price_windows(start: date, end: date) -> Iterator[tuple[date, date]]:
    cur = start
    while cur <= end:
        last = min(cur + timedelta(days=PRICE_WINDOW_DAYS - 1), end)
        yield cur, last
        cur = last + timedelta(days=1)


async def ingest_prices(
    client: CMCClient,
    archive: Archive,
    ids: list[int],
    start: date,
    end: date,
    progress: ProgressFn = print,
) -> StepStats:
    stats = StepStats()
    batches = [ids[i : i + PRICE_IDS_PER_CALL] for i in range(0, len(ids), PRICE_IDS_PER_CALL)]
    windows = list(price_windows(start, end))
    total = len(batches) * len(windows)
    done = 0
    for batch in batches:
        for w_start, w_end in windows:
            params = {
                "id": ",".join(str(i) for i in batch),
                "time_start": _iso(w_start),
                "time_end": _iso(w_end),
                "interval": "daily",
                "count": PRICE_WINDOW_DAYS + 5,
                "skip_invalid": "true",
            }
            result = await client.get(PRICES_ENDPOINT, params)
            stats.cached += int(result.cached)
            stats.requests += int(not result.cached)
            # Observed quirk: for daily history `time_start` is EXCLUSIVE, so the first day
            # of each window is missing. Fetch it with a one-day window starting the day before.
            first_day = {
                **params,
                "time_start": _iso(w_start - timedelta(days=1)),
                "time_end": _iso(w_start),
                "count": 2,
            }
            repair = await client.get(PRICES_ENDPOINT, first_day)
            stats.cached += int(repair.cached)
            stats.requests += int(not repair.cached)
            done += 1
            progress(
                f"[prices] {done}/{total} ids {batch[0]}..{batch[-1]} "
                f"{w_start}..{w_end} cached={result.cached}/{repair.cached} "
                f"credits so far: {archive.total_credits()}"
            )
    return stats


def month_starts(start: date, end: date) -> list[date]:
    """The 1st of every month in [start, end]: the monthly rebalance dates."""
    out: list[date] = []
    cur = date(start.year, start.month, 1)
    while cur <= end:
        if cur >= start:
            out.append(cur)
        cur = date(cur.year + (cur.month == 12), cur.month % 12 + 1, 1)
    return out


async def ingest_listings(
    client: CMCClient,
    archive: Archive,
    dates: list[date],
    progress: ProgressFn = print,
) -> StepStats:
    """Ranked listings (rank, tags) at each date.

    Dates within the last 12 months work keyless. Older dates need a key whose plan serves that history
    (developed on a Startup plan).
    """
    stats = StepStats()
    for n, day in enumerate(dates, 1):
        params = {"date": day.isoformat(), "limit": 200, "sort": "cmc_rank", "aux": "tags,cmc_rank"}
        result = await client.get(LISTINGS_ENDPOINT, params)
        stats.cached += int(result.cached)
        stats.requests += int(not result.cached)
        progress(
            f"[listings] {n}/{len(dates)} {day} cached={result.cached} "
            f"credits so far: {archive.total_credits()}"
        )
    return stats


async def run_all(
    client: CMCClient,
    conn: sqlite3.Connection,
    archive: Archive,
    start: date,
    end: date,
    progress: ProgressFn = print,
) -> NormalizeReport:
    for code in INDEX_ENDPOINTS.values():
        await ingest_index(client, archive, code, start, end, progress)
    normalize_all(conn, archive)  # populate index_constituent so the id union is available
    ids = constituent_id_union(conn)
    progress(f"constituent id union: {len(ids)} distinct ids")
    await ingest_prices(client, archive, ids, start, end, progress)
    await ingest_listings(client, archive, listing_dates_to_ingest(month_starts(start, end)), progress)
    return normalize_all(conn, archive)


INTRADAY_REBALANCES = ("2026-08-01", "2026-09-01", "2026-10-01", "2026-11-01")
INTRADAY_CONTROLS = ("2026-11-10",)  # an ordinary midnight, to show nothing changes there
INTRADAY_HALF_WINDOW_MIN = 20  # the route caps count at 10 rows


def intraday_requests(
    dates: tuple[str, ...] = INTRADAY_REBALANCES + INTRADAY_CONTROLS,
) -> list[tuple[str, str, str, dict[str, Any]]]:
    """(date, endpoint, index code, parameters) of the rebalance-timing check: one per date and index."""
    out: list[tuple[str, str, str, dict[str, Any]]] = []
    for day in dates:
        midnight = datetime.combine(date.fromisoformat(day), datetime.min.time(), tzinfo=UTC)
        half = timedelta(minutes=INTRADAY_HALF_WINDOW_MIN)
        for endpoint, code in INDEX_ENDPOINTS.items():
            params = {
                "time_start": (midnight - half).strftime("%Y-%m-%dT%H:%M:%SZ"),
                "time_end": (midnight + half).strftime("%Y-%m-%dT%H:%M:%SZ"),
                "interval": "5m",
                "count": 2 * INTRADAY_HALF_WINDOW_MIN // 5 + 1,
            }
            out.append((day, endpoint, code, params))
    return out


async def ingest_intraday(
    client: CMCClient,
    archive: Archive,
    dates: tuple[str, ...] = INTRADAY_REBALANCES + INTRADAY_CONTROLS,
    progress: ProgressFn = print,
) -> StepStats:
    """5-minute index rows (constituents included) for +/-20 minutes around 00:00 UTC on a few
    dates, both indices. Bounded: one request per (index, date). Intended for the keyless client:
    5-minute history reaches back about 200 days there."""
    stats = StepStats()
    for day, endpoint, code, params in intraday_requests(dates):
        result = await client.get(endpoint, params)
        stats.cached += int(result.cached)
        stats.requests += int(not result.cached)
        progress(f"[intraday] {code} {day} cached={result.cached}")
    return stats
