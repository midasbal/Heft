"""`heft refetch`: fetch, from an EMPTY archive, everything the published export is built from.

`heft ingest` builds a working archive but not this one: it misses the second pairing's listings, the
5-minute rebalance check, and the quotes of names no index ever held. This command fetches, for a fixed
date range:

  1. both daily index histories;
  2. the ranked listings paired with every monthly rebalance under both pairings (k=0 and k=+1);
  3. daily quotes for every asset the engine needs, DERIVED from 1 and 2: every index member, plus every
     name any replica or ablation configuration selects, or looks past because it has no market cap, so
     that a substitute is needed. Whether a name has a market cap is only known once its quotes are in
     hand, so this repeats until a round asks for nothing new;
  4. the 5-minute rows of the rebalance-timing check, on the keyless public route.

`--replay-from ARCHIVE` runs exactly the same code with the network replaced by the responses recorded in
an existing archive: no key, no request leaves the machine, and a request that archive does not hold is an
error. That checks what the command asks for; it does not check what CoinMarketCap serves today.
"""

from __future__ import annotations

import json
import sqlite3
from collections import defaultdict
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path
from typing import Any

import httpx
from tenacity import wait_none

from heft.archive import NOT_CAPTURE_SQL, Archive, ArchiveRecord, canonical_params
from heft.client import CMCClient
from heft.config import HISTORY_START, KEYLESS_PREFIX
from heft.db import connect
from heft.engine import METHOD_VERSION
from heft.engine.replica import OBSERVED_EXCLUSIONS, TOP_N, VARIANTS, ranked_candidates
from heft.engine.store import build_derived
from heft.ingest import (
    constituent_id_union,
    ingest_index,
    ingest_intraday,
    ingest_listings,
    ingest_prices,
    intraday_requests,
    month_starts,
)
from heft.normalize import INDEX_ENDPOINTS, normalize_all
from heft.pairing import listing_dates_to_ingest, listing_for_rebalance, rebalance_dates

PUBLISHED_END = date(2026, 11, 19)  # the last date of the published export
PAIRINGS = (0, 1)  # the pairing in force and the disclosed comparison
RANK_KEYS = ("cmc_rank", "market_cap")  # the replica's column, and the ablation's
DEFAULT_CREDIT_CAP = 3500  # a full run recorded about 2,400 on 2026-11-28
MARKER = "REFETCH.json"

Progress = Callable[[str], None]


class RefetchError(RuntimeError):
    """The target is unsafe, the credit cap was reached, or the fetched data is incomplete."""


class ReplayGap(RuntimeError):
    """The command asked for something the replayed archive does not hold."""


# ---- what has to be fetched -----------------------------------------------------------------------


def configurations(code: str) -> Iterator[tuple[int, str, str]]:
    """Every (pairing, ranking column, variant) the replica or the ablation selects baskets under."""
    for k in PAIRINGS:
        for rank_key in RANK_KEYS:
            for variant in VARIANTS:
                if variant == "pure" or OBSERVED_EXCLUSIONS[code]:
                    yield k, rank_key, variant


def listing_dates(start: date, end: date) -> list[date]:
    return sorted({d for k in PAIRINGS for d in listing_dates_to_ingest(month_starts(start, end), k)})


def selectable_assets(conn: sqlite3.Connection, quoted: set[int], priced_on: dict[int, set[str]]) -> set[int]:
    """Every name some configuration takes or looks past. A name whose quotes are not yet fetched (`quoted`)
    is assumed priced, and so asked for; a fetched one with no market cap on the day cannot be held, so the
    walk goes on to the next name down, exactly as the replica does."""
    wanted: set[int] = set()
    for code in INDEX_ENDPOINTS.values():
        for day in rebalance_dates(conn, code):
            for k, rank_key, variant in configurations(code):
                banned = set(OBSERVED_EXCLUSIONS[code]) if variant == "observed" else set()
                held = 0
                for row in ranked_candidates(listing_for_rebalance(conn, day, k), rank_key, banned):
                    asset = row["asset_id"]
                    wanted.add(asset)
                    if asset in quoted and day not in priced_on.get(asset, set()):
                        continue
                    held += 1
                    if held == TOP_N[code]:
                        break
                else:
                    raise RefetchError(
                        f"the listing for {code} on {day} (k={k:+d}, {rank_key}) is too short for a basket"
                    )
    return wanted


def _priced_on(conn: sqlite3.Connection) -> dict[int, set[str]]:
    out: dict[int, set[str]] = defaultdict(set)
    for asset, day in conn.execute(
        "SELECT asset_id, as_of_date FROM asset_price WHERE market_cap IS NOT NULL"
    ):
        out[asset].add(day)
    return out


@dataclass
class Fetched:
    requested_ids: list[int]  # every id whose quotes were asked for
    unpriced_ids: list[int]  # of which the API returned no price at all
    rounds: list[int]  # new ids per derivation round
    gaps: list[str] = field(default_factory=list)  # anything the export needs that did not arrive


async def fetch_all(
    client: CMCClient,
    keyless: CMCClient,
    conn: sqlite3.Connection,
    archive: Archive,
    start: date,
    end: date,
    progress: Progress,
) -> Fetched:
    for code in INDEX_ENDPOINTS.values():
        await ingest_index(client, archive, code, start, end, progress)
    days = listing_dates(start, end)
    await ingest_listings(client, archive, days, lambda _m: None)
    progress(f"[listings] {len(days)} dates, {days[0]} to {days[-1]}")
    normalize_all(conn, archive)
    members = set(constituent_id_union(conn))
    quoted: set[int] = set()
    rounds: list[int] = []
    while need := sorted((members | selectable_assets(conn, quoted, _priced_on(conn))) - quoted):
        progress(f"[derive] round {len(rounds) + 1}: quotes for {len(need)} new assets")
        await ingest_prices(client, archive, need, start, end, lambda _m: None)
        quoted |= set(need)
        rounds.append(len(need))
        normalize_all(conn, archive)
    await ingest_intraday(keyless, archive, progress=lambda _m: None)
    report = normalize_all(conn, archive)
    build_derived(conn)
    priced = {r[0] for r in conn.execute("SELECT DISTINCT asset_id FROM asset_price")}
    result = Fetched(sorted(quoted), sorted(quoted - priced), rounds)
    result.gaps = completeness_gaps(conn, start, end)
    if report.conflicts:
        result.gaps.append(f"{report.conflicts} values differ between two responses of this run")
    return result


def completeness_gaps(conn: sqlite3.Connection, start: date, end: date) -> list[str]:
    """A route can answer successfully with no rows (the 5-minute history only reaches back some months),
    which would otherwise pass silently into the export."""
    gaps: list[str] = []
    expected = (end - start).days + 1
    for code in INDEX_ENDPOINTS.values():
        n = conn.execute("SELECT COUNT(*) FROM index_snapshot WHERE index_code=?", (code,)).fetchone()[0]
        if n != expected:
            gaps.append(f"{code}: {n} daily index rows, expected {expected}")
    have = {r[0] for r in conn.execute("SELECT DISTINCT as_of_date FROM listing_snapshot")}
    for d in listing_dates(start, end):
        if d.isoformat() not in have:
            gaps.append(f"ranked listing {d}: no rows")
    for day, _endpoint, code, params in intraday_requests():
        n = conn.execute(
            "SELECT COUNT(*) FROM intraday_snapshot WHERE index_code=? AND substr(update_time,1,19)"
            " BETWEEN ? AND ?",
            (code, params["time_start"][:19], params["time_end"][:19]),
        ).fetchone()[0]
        if n == 0:
            gaps.append(f"{code} 5-minute rows around {day}: none returned")
    return gaps


def scope(conn: sqlite3.Connection, requested_ids: list[int], start: date, end: date) -> dict[str, Any]:
    """The reproducible scope: what a run covers, in values that do not depend on when it ran."""
    priced = {r[0] for r in conn.execute("SELECT DISTINCT asset_id FROM asset_price")}
    return {
        "method_version": METHOD_VERSION,
        "date_range": [start.isoformat(), end.isoformat()],
        "requested_asset_ids": sorted(requested_ids),
        "asset_ids_without_data": sorted(set(requested_ids) - priced),
        "listing_dates": [d.isoformat() for d in listing_dates(start, end)],
        "intraday_windows": [
            [params["time_start"], params["time_end"]]
            for _d, endpoint, _c, params in intraday_requests()
            if endpoint == next(iter(INDEX_ENDPOINTS))
        ],
        "intraday_interval": "5m",
    }


# ---- the target ----------------------------------------------------------------------------------


def prepare_target(into: Path, start: date, end: date, *, resume: bool, source: Path | None) -> None:
    """Only an empty directory, or the unfinished run of the same range with --resume. A re-fetch must never
    mix into an archive something else built."""
    into = into.resolve()
    if source is not None:
        source = source.resolve()
        if into == source or source in into.parents or into in source.parents:
            raise RefetchError("--into and --replay-from must be separate directories")
    marker = into / MARKER
    run = {"start": start.isoformat(), "end": end.isoformat(), "replay": source is not None}
    if into.exists() and any(into.iterdir()):
        if not marker.exists():
            raise RefetchError(
                f"{into} is not empty and was not made by heft refetch; choose a new directory"
            )
        if not resume:
            raise RefetchError(f"{into} already holds a refetch; pass --resume to continue it")
        if json.loads(marker.read_text()) != run:
            raise RefetchError(f"{into} was started with other settings ({marker.read_text().strip()})")
    into.mkdir(parents=True, exist_ok=True)
    marker.write_text(json.dumps(run) + "\n")


# ---- replay --------------------------------------------------------------------------------------

RequestKey = tuple[str, str]  # (logical endpoint, canonical parameters as strings)


def request_key(endpoint: str, params: dict[str, Any]) -> RequestKey:
    return endpoint, canonical_params({k: str(v) for k, v in params.items()})


def recorded_responses(source: Path) -> dict[RequestKey, list[tuple[int, bytes]]]:
    """Every response of the source archive's published basis (or, for a plain refetch, all of it), per
    request, oldest first. Opened read-only."""
    db = (source / "heft.sqlite").resolve()
    wal = Path(f"{db}-wal")
    mode = "mode=ro" if wal.exists() and wal.stat().st_size else "mode=ro&immutable=1"
    conn = sqlite3.connect(f"file:{db}?{mode}", uri=True)
    where = NOT_CAPTURE_SQL
    if conn.execute("SELECT 1 FROM sqlite_master WHERE name='superseded_response'").fetchone():
        where += " AND id NOT IN (SELECT raw_response_id FROM superseded_response)"
    out: dict[RequestKey, list[tuple[int, bytes]]] = defaultdict(list)
    reader = Archive.__new__(Archive)  # read bodies (and check their hashes) without touching the source
    reader.root, reader.conn = source / "archive", conn
    conn.row_factory = sqlite3.Row
    for rid, endpoint, params, status in conn.execute(
        f"SELECT id, endpoint, params_json, http_status FROM raw_response WHERE {where} ORDER BY id"
    ).fetchall():
        out[request_key(endpoint, json.loads(params))].append((status, reader.read_body(rid)))
    conn.close()
    return dict(out)


class RecordedTransport(httpx.AsyncBaseTransport):
    """Answers each request with the next response recorded for it. Nothing reaches the network."""

    def __init__(self, recorded: dict[RequestKey, list[tuple[int, bytes]]]) -> None:
        self.recorded = recorded
        self.asked: dict[RequestKey, int] = defaultdict(int)
        self.keyless: set[RequestKey] = set()

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        endpoint = path.removeprefix(KEYLESS_PREFIX)
        key = request_key(endpoint, dict(request.url.params))
        if key not in self.recorded:
            raise ReplayGap(f"the replayed archive has no response for {endpoint} {key[1]}")
        if path != endpoint:
            self.keyless.add(key)
        answers = self.recorded[key]
        status, body = answers[min(self.asked[key], len(answers) - 1)]
        self.asked[key] += 1
        return httpx.Response(status, content=body, request=request)

    def never_asked(self) -> list[RequestKey]:
        return sorted(k for k in self.recorded if k not in self.asked)

    def unused_answers(self) -> int:
        """Recorded attempts (retries, repeats) beyond what this run consumed."""
        return sum(max(0, len(v) - self.asked[k]) for k, v in self.recorded.items() if k in self.asked)


# ---- the run -------------------------------------------------------------------------------------


class _Capped(CMCClient):
    def __init__(self, archive: Archive, *, cap: int, **kwargs: Any) -> None:
        super().__init__(archive, **kwargs)
        self.cap = cap

    async def _once(self, endpoint: str, params: dict[str, Any]) -> ArchiveRecord:
        if not self._keyless and self._archive.total_credits() >= self.cap:
            raise RefetchError(
                f"stopped: this run has recorded {self._archive.total_credits()} credits (cap {self.cap}); "
                "raise --max-credits and pass --resume to continue"
            )
        return await super()._once(endpoint, params)


@dataclass
class RunReport:
    fetched: Fetched
    requests: int
    retries: int
    keyless_requests: int
    credits: int
    responses: int
    transport: RecordedTransport | None


async def run(
    into: Path,
    *,
    end: date = PUBLISHED_END,
    resume: bool = False,
    replay_from: Path | None = None,
    max_credits: int = DEFAULT_CREDIT_CAP,
    progress: Progress = print,
) -> RunReport:
    start = date.fromisoformat(HISTORY_START)
    prepare_target(into, start, end, resume=resume, source=replay_from)
    transport = RecordedTransport(recorded_responses(replay_from)) if replay_from is not None else None
    extra: dict[str, Any] = {}
    if transport is not None:  # no key is read, nothing is rate limited, retries do not sleep
        extra = {"transport": transport, "min_interval": 0.0, "wait": wait_none()}
    conn = connect(into / "heft.sqlite")
    archive = Archive(into / "archive", conn)
    paid_extra = {**extra, "key": "replay-no-key"} if transport is not None else extra
    async with (
        _Capped(archive, cap=max_credits, **paid_extra) as client,
        CMCClient(archive, keyless=True, **extra) as keyless,
    ):
        fetched = await fetch_all(client, keyless, conn, archive, start, end, progress)
        report = RunReport(
            fetched,
            client.requests_made,
            client.retries,
            keyless.requests_made,
            archive.total_credits(),
            conn.execute("SELECT COUNT(*) FROM raw_response").fetchone()[0],
            transport,
        )
    conn.close()
    return report
