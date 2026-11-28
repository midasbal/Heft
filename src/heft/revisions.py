"""`heft revisions`: does CoinMarketCap revise its history?

heft assumes the history it archived never changes after the fact. This tests that assumption on a
small, bounded sample: it re-fetches a few historical windows through the keyless public routes (no key,
nothing archived into the main archive) and diffs the fresh values against what the local archive
holds, value by value, reporting any difference with its date and field.

A clean run is weak evidence on its own: a handful of windows covers a small part of the history, and
a revision could land later or outside the sample. Run it a few times, over a few days, before judging.
"""

from __future__ import annotations

import json
import math
import sqlite3
from dataclasses import dataclass, field
from datetime import date, timedelta
from typing import Any

from heft.archive import NOT_SUPERSEDED_SQL, Archive
from heft.client import CMCClient
from heft.ingest import INDEX_PAGE_DAYS
from heft.models import IndexRowModel, QuoteAssetModel
from heft.normalize import INDEX_ENDPOINTS, PRICES_ENDPOINT

# The keyless routes reach back about 12 months; stay inside that with margin.
KEYLESS_REACH_DAYS = 330
SAMPLE_PRICE_IDS = 5
PRICE_WINDOW_DAYS = 30
Key = tuple[Any, ...]


@dataclass(frozen=True)
class Revision:
    kind: str  # 'index' or 'price'
    subject: str  # index code, or asset id
    date: str
    field: str
    archived: float
    fresh: float


@dataclass
class WindowResult:
    label: str
    first_date: str
    last_date: str
    compared: int = 0
    revisions: list[Revision] = field(default_factory=list)
    only_archived: int = 0  # values the archive has for the window that the fresh response lacks
    only_fresh: int = 0
    credits: int = 0


@dataclass
class RevisionReport:
    windows: list[WindowResult] = field(default_factory=list)
    requests: int = 0
    retries: int = 0

    @property
    def compared(self) -> int:
        return sum(w.compared for w in self.windows)

    @property
    def revisions(self) -> list[Revision]:
        return [r for w in self.windows for r in w.revisions]

    @property
    def credits(self) -> int:
        return sum(w.credits for w in self.windows)


# ---- parsing a response into comparable values ---------------------------------------------------


def index_values(code: str, payload: dict[str, Any]) -> dict[Key, float]:
    out: dict[Key, float] = {}
    for raw in payload.get("data", []):
        row = IndexRowModel.model_validate(raw)
        day = row.update_time[:10]
        out[("index", code, day, "value", 0)] = row.value
        for c in row.constituents:
            out[("index", code, day, "weight", c.id)] = c.weight
            if c.units is not None:
                out[("index", code, day, "units", c.id)] = c.units
            if c.priceUsd is not None:
                out[("index", code, day, "priceUsd", c.id)] = c.priceUsd
    return out


def quote_values(payload: dict[str, Any]) -> dict[Key, float]:
    out: dict[Key, float] = {}
    data = payload.get("data")
    if not isinstance(data, dict):
        return out
    for value in data.values():
        for entry in value if isinstance(value, list) else [value]:
            asset = QuoteAssetModel.model_validate(entry)
            for point in asset.quotes:
                usd = point.quote.get("USD")
                if usd is None:
                    continue
                day = point.timestamp[:10]
                for name in ("price", "market_cap", "circulating_supply", "total_supply"):
                    v = getattr(usd, name)
                    if v is not None:
                        out[("price", str(asset.id), day, name, asset.id)] = v
    return out


# ---- the diff ------------------------------------------------------------------------------------


def _same(a: float, b: float) -> bool:
    return math.isclose(a, b, rel_tol=1e-12, abs_tol=1e-12)


def diff_values(archived: dict[Key, float], fresh: dict[Key, float], label: str) -> WindowResult:
    """Compare two sets of values keyed by (kind, subject, date, field, asset). Only keys present on both
    sides are compared; keys on one side only are counted separately (coverage, not a revision)."""
    dates = sorted({k[2] for k in archived} | {k[2] for k in fresh})
    res = WindowResult(label, dates[0] if dates else "", dates[-1] if dates else "")
    shared = archived.keys() & fresh.keys()
    res.compared = len(shared)
    res.only_archived = len(archived.keys() - fresh.keys())
    res.only_fresh = len(fresh.keys() - archived.keys())
    for key in sorted(shared, key=lambda k: (k[2], str(k[1]), k[3], k[4])):
        a, f = archived[key], fresh[key]
        if not _same(a, f):
            name = key[3] if key[0] == "price" or key[4] == 0 else f"{key[3]} of asset {key[4]}"
            res.revisions.append(Revision(key[0], str(key[1]), key[2], name, a, f))
    return res


# ---- sampling and fetching -----------------------------------------------------------------------


def _spread(items: list[Any], k: int) -> list[Any]:
    """k items spread evenly across a list (deterministic, so repeated runs are comparable)."""
    if k >= len(items):
        return list(items)
    return (
        [items[round(i * (len(items) - 1) / max(1, k - 1))] for i in range(k)]
        if k > 1
        else [items[len(items) // 2]]
    )


def plan_index_windows(
    conn: sqlite3.Connection, per_index: int, today: date
) -> list[tuple[str, str, dict[str, Any]]]:
    """Archived index-history requests (endpoint, code, params) from the keyless-reachable past."""
    cutoff = (today - timedelta(days=KEYLESS_REACH_DAYS)).isoformat()
    plan: list[tuple[str, str, dict[str, Any]]] = []
    for endpoint, code in INDEX_ENDPOINTS.items():
        rows = conn.execute(
            "SELECT params_json FROM raw_response WHERE endpoint=? AND http_status=200 AND api_error_code='0'"
            f" AND {NOT_SUPERSEDED_SQL} ORDER BY id",
            (endpoint,),
        ).fetchall()
        params = [json.loads(r[0]) for r in rows]
        # `daily` windows only, inside keyless reach, and complete (10 days) so every row is settled
        params = [
            p
            for p in params
            if p.get("interval") == "daily"
            and p["time_start"][:10] >= cutoff
            and date.fromisoformat(p["time_end"][:10]) < today - timedelta(days=3)
            and (date.fromisoformat(p["time_end"][:10]) - date.fromisoformat(p["time_start"][:10])).days
            >= INDEX_PAGE_DAYS - 1
        ]
        params.sort(key=lambda p: p["time_start"])
        plan += [(endpoint, code, p) for p in _spread(params, per_index)]
    return plan


def plan_price_windows(
    conn: sqlite3.Connection, windows: int, today: date
) -> tuple[list[int], list[tuple[date, date]]]:
    """A few assets (BTC, ETH and three more spread across the id list) and a few 30-day windows."""
    ids = [r[0] for r in conn.execute("SELECT DISTINCT asset_id FROM index_constituent ORDER BY 1")]
    chosen = sorted({1, 1027, *_spread([i for i in ids if i not in (1, 1027)], SAMPLE_PRICE_IDS - 2)})
    end_limit = today - timedelta(days=60)  # settled history, not the last few weeks
    start_limit = today - timedelta(days=KEYLESS_REACH_DAYS)
    span = (end_limit - start_limit).days - PRICE_WINDOW_DAYS
    starts = (
        [start_limit + timedelta(days=round(i * span / max(1, windows - 1))) for i in range(windows)]
        if windows > 1
        else [start_limit + timedelta(days=span // 2)]
    )
    return chosen, [(s, s + timedelta(days=PRICE_WINDOW_DAYS - 1)) for s in starts]


def _credits(archive: Archive, before: int) -> int:
    return archive.total_credits() - before


async def check_index_window(
    client: CMCClient, scratch: Archive, main: Archive, endpoint: str, code: str, params: dict[str, Any]
) -> WindowResult:
    """Re-fetch one archived index window and diff it against the archived response for the same request."""
    rid = main.find_ok(endpoint, params)
    if rid is None:
        raise KeyError(f"the archive holds no response for {endpoint} {params}")
    old = index_values(code, json.loads(main.read_body(rid)))
    before = scratch.total_credits()
    fetched = await client.get(endpoint, params)
    res = diff_values(
        old,
        index_values(code, fetched.payload),
        f"{code} {params['time_start'][:10]} to {params['time_end'][:10]}",
    )
    res.credits = _credits(scratch, before)
    return res


async def check_price_window(
    client: CMCClient,
    scratch: Archive,
    conn: sqlite3.Connection,
    ids: list[int],
    start: date,
    end: date,
) -> WindowResult:
    """Re-fetch daily quotes for a few assets and diff them against the archive's normalised rows."""
    params = {
        "id": ",".join(str(i) for i in ids),
        "time_start": start.isoformat() + "T00:00:00Z",
        "time_end": end.isoformat() + "T00:00:00Z",
        "interval": "daily",
        "count": PRICE_WINDOW_DAYS + 5,
        "skip_invalid": "true",
    }
    before = scratch.total_credits()
    fetched = await client.get(PRICES_ENDPOINT, params)
    fresh = quote_values(fetched.payload)
    days = sorted({k[2] for k in fresh})
    old: dict[Key, float] = {}
    for aid, day, price, mcap, circ, total in conn.execute(
        "SELECT asset_id, as_of_date, price, market_cap, circulating_supply, total_supply FROM asset_price"
        f" WHERE asset_id IN ({','.join('?' * len(ids))}) AND as_of_date BETWEEN ? AND ?",
        (*ids, days[0] if days else start.isoformat(), days[-1] if days else end.isoformat()),
    ):
        for name, v in (
            ("price", price),
            ("market_cap", mcap),
            ("circulating_supply", circ),
            ("total_supply", total),
        ):
            if v is not None:
                old[("price", str(aid), day, name, aid)] = v
    res = diff_values(old, fresh, f"quotes for {len(ids)} assets {start} to {end}")
    res.credits = _credits(scratch, before)
    return res


async def run_revisions(
    conn: sqlite3.Connection,
    main: Archive,
    scratch: Archive,
    client: CMCClient,
    today: date,
    index_windows: int = 3,
    price_windows: int = 2,
    progress: Any = None,
) -> RevisionReport:
    """Sample windows, re-fetch them (into `scratch`, never the main archive) and diff. Bounded:
    index_windows per index plus price_windows quote requests."""
    report = RevisionReport()
    say = progress or (lambda _s: None)
    for endpoint, code, params in plan_index_windows(conn, index_windows, today):
        say(f"re-fetching {code} {params['time_start'][:10]} to {params['time_end'][:10]}")
        report.windows.append(await check_index_window(client, scratch, main, endpoint, code, params))
    ids, spans = plan_price_windows(conn, price_windows, today)
    for start, end in spans:
        say(f"re-fetching quotes for {len(ids)} assets {start} to {end}")
        report.windows.append(await check_price_window(client, scratch, conn, ids, start, end))
    report.requests = client.requests_made
    report.retries = client.retries
    return report


def render(report: RevisionReport) -> str:
    out: list[str] = []
    first = min((w.first_date for w in report.windows if w.first_date), default="")
    last = max((w.last_date for w in report.windows if w.last_date), default="")
    out.append(
        f"Re-fetched {len(report.windows)} historical windows through the public routes (no key): "
        f"{report.requests} requests, {report.retries} retried after rate limits, "
        f"{report.credits} credits reported."
    )
    out.append(f"Compared {report.compared:,} values dated {first} to {last} against the local archive.")
    for w in report.windows:
        flag = f"{len(w.revisions)} differ" if w.revisions else "identical"
        extra = ""
        if w.only_archived or w.only_fresh:
            extra = f"  ({w.only_archived} only in the archive, {w.only_fresh} only in the fresh response)"
        out.append(f"  {w.label}: {w.compared:,} values, {flag}{extra}")
    out.append("")
    if report.revisions:
        out.append(f"REVISIONS FOUND: {len(report.revisions)}")
        for r in report.revisions[:50]:
            ch = r.fresh - r.archived
            out.append(
                f"  {r.date}  {r.kind} {r.subject}  {r.field}: archived {r.archived:.10g} "
                f"-> now {r.fresh:.10g}  ({ch:+.6g})"
            )
        if len(report.revisions) > 50:
            out.append(f"  ... and {len(report.revisions) - 50} more")
    else:
        out.append("No revisions found.")
    out.append("")
    out.append(
        "A clean run is weak evidence: this samples a few windows, and a revision could land later or "
        "outside the sample. Run it a few times, on different days, before judging."
    )
    return "\n".join(out)
