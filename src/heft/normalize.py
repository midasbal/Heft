"""Normalise archived raw responses into the relational tables.

Reads only from the archive, so the whole normalised layer can be rebuilt offline. Every
insert is `INSERT OR IGNORE` on the natural key, so re-running adds nothing. If a later
response carries a different value for an existing key, it is counted as a conflict
(a possible revision of history) instead of overwriting.
"""

from __future__ import annotations

import json
import sqlite3
from dataclasses import dataclass, field
from typing import Any

from heft.archive import NOT_SUPERSEDED_SQL, Archive
from heft.models import IndexRowModel, QuoteAssetModel

INDEX_ENDPOINTS = {
    "/v3/index/cmc100-historical": "cmc100",
    "/v3/index/cmc20-historical": "cmc20",
}
PRICES_ENDPOINT = "/v3/cryptocurrency/quotes/historical"
LISTINGS_ENDPOINT = "/v1/cryptocurrency/listings/historical"


@dataclass
class NormalizeReport:
    responses_read: int = 0
    inserted: dict[str, int] = field(default_factory=dict)
    conflicts: int = 0

    def bump(self, table: str, n: int) -> None:
        self.inserted[table] = self.inserted.get(table, 0) + n


def _ok_responses(conn: sqlite3.Connection, endpoint: str) -> list[sqlite3.Row]:
    return list(
        conn.execute(
            "SELECT id FROM raw_response WHERE endpoint=? AND http_status=200"
            f" AND api_error_code IN ('0') AND {NOT_SUPERSEDED_SQL} ORDER BY id",
            (endpoint,),
        )
    )


def _is_intraday(conn: sqlite3.Connection, record_id: int) -> bool:
    params = json.loads(
        conn.execute("SELECT params_json FROM raw_response WHERE id=?", (record_id,)).fetchone()[0]
    )
    return str(params.get("interval")) != "daily"


def _date_of(ts: str) -> str:
    return ts[:10]


def normalize_index(conn: sqlite3.Connection, archive: Archive, report: NormalizeReport) -> None:
    for endpoint, code in INDEX_ENDPOINTS.items():
        for row in _ok_responses(conn, endpoint):
            if _is_intraday(conn, row["id"]):
                continue  # 5-minute rows belong to the rebalance-timing check, not the daily series
            payload: dict[str, Any] = json.loads(archive.read_body(row["id"]))
            data = payload.get("data")
            if not isinstance(data, list):
                continue
            report.responses_read += 1
            for raw_row in data:
                parsed = IndexRowModel.model_validate(raw_row)
                day = _date_of(parsed.update_time)
                cur = conn.execute(
                    "INSERT OR IGNORE INTO index_snapshot VALUES (?,?,?,?,?)",
                    (code, day, parsed.value, parsed.update_time, row["id"]),
                )
                report.bump("index_snapshot", cur.rowcount)
                if cur.rowcount == 0:
                    old = conn.execute(
                        "SELECT value FROM index_snapshot WHERE index_code=? AND as_of_date=?",
                        (code, day),
                    ).fetchone()
                    if old is not None and old["value"] != parsed.value:
                        report.conflicts += 1
                for c in parsed.constituents:
                    cur = conn.execute(
                        "INSERT OR IGNORE INTO index_constituent"
                        " (index_code, as_of_date, asset_id, weight, units, price_usd,"
                        "  symbol, name, raw_response_id) VALUES (?,?,?,?,?,?,?,?,?)",
                        (
                            code,
                            day,
                            c.id,
                            c.weight,
                            c.units,
                            c.priceUsd,
                            c.symbol,
                            c.name,
                            row["id"],
                        ),
                    )
                    report.bump("index_constituent", cur.rowcount)
    conn.commit()


def rebuild_assets(
    conn: sqlite3.Connection,
    report: NormalizeReport,
    fallback_names: dict[int, tuple[str, str]] | None = None,
) -> None:
    """Derive `asset` and `asset_name_history` from the constituent rows.

    Constituent rows without a name or symbol are skipped for the history; an asset that
    never has one falls back to the name and symbol in its price response (one name for its
    whole life, flagged by being the only history row).

    These are small derived lookup tables: rebuilt wholesale each time inside one
    transaction, so the result is a pure function of `index_constituent`.
    """
    rows = conn.execute(
        "SELECT asset_id, as_of_date, symbol, name FROM index_constituent ORDER BY asset_id, as_of_date"
    ).fetchall()
    assets: dict[int, list[str]] = {}
    history: list[tuple[int, str, str, str, str]] = []
    cur_key: tuple[int, str, str] | None = None
    start = last = ""
    named: set[int] = set()
    for r in rows:
        assets.setdefault(r["asset_id"], []).append(r["as_of_date"])
        if r["symbol"] is None or r["name"] is None:
            continue
        named.add(r["asset_id"])
        key = (r["asset_id"], r["symbol"], r["name"])
        if key != cur_key:
            if cur_key is not None:
                history.append((cur_key[0], cur_key[1], cur_key[2], start, last))
            cur_key, start = key, r["as_of_date"]
        last = r["as_of_date"]
    if cur_key is not None:
        history.append((cur_key[0], cur_key[1], cur_key[2], start, last))
    for asset_id, days in sorted(assets.items()):
        if asset_id not in named and fallback_names and asset_id in fallback_names:
            sym, nm = fallback_names[asset_id]
            history.append((asset_id, sym, nm, min(days), max(days)))
    with conn:
        conn.execute("DELETE FROM asset_name_history")
        conn.execute("DELETE FROM asset")
        conn.executemany(
            "INSERT INTO asset VALUES (?,?,?)",
            [(i, min(d), max(d)) for i, d in sorted(assets.items())],
        )
        conn.executemany(
            "INSERT INTO asset_name_history (asset_id, symbol, name, valid_from, valid_to)"
            " VALUES (?,?,?,?,?)",
            history,
        )
    report.inserted["asset"] = len(assets)
    report.inserted["asset_name_history"] = len(history)


def normalize_prices(
    conn: sqlite3.Connection, archive: Archive, report: NormalizeReport
) -> dict[int, tuple[str, str]]:
    names: dict[int, tuple[str, str]] = {}
    for row in _ok_responses(conn, PRICES_ENDPOINT):
        payload: dict[str, Any] = json.loads(archive.read_body(row["id"]))
        data = payload.get("data")
        if not isinstance(data, dict):
            continue
        report.responses_read += 1
        for value in data.values():
            for entry in value if isinstance(value, list) else [value]:
                asset = QuoteAssetModel.model_validate(entry)
                names[asset.id] = (asset.symbol, asset.name)
                for point in asset.quotes:
                    usd = point.quote.get("USD")
                    if usd is None:
                        continue
                    day = _date_of(point.timestamp)
                    cur = conn.execute(
                        "INSERT OR IGNORE INTO asset_price (asset_id, as_of_date, price,"
                        " market_cap, circulating_supply, total_supply, raw_response_id)"
                        " VALUES (?,?,?,?,?,?,?)",
                        (
                            asset.id,
                            day,
                            usd.price,
                            usd.market_cap,
                            usd.circulating_supply,
                            usd.total_supply,
                            row["id"],
                        ),
                    )
                    report.bump("asset_price", cur.rowcount)
                    if cur.rowcount == 0:
                        old = conn.execute(
                            "SELECT price FROM asset_price WHERE asset_id=? AND as_of_date=?",
                            (asset.id, day),
                        ).fetchone()
                        if old is not None and old["price"] != usd.price:
                            report.conflicts += 1
    conn.commit()
    return names


def normalize_listings(conn: sqlite3.Connection, archive: Archive, report: NormalizeReport) -> None:
    """Ranked listings at the monthly rebalance dates (rank and tags kept for a later audit)."""
    for row in _ok_responses(conn, LISTINGS_ENDPOINT):
        params = json.loads(
            conn.execute("SELECT params_json FROM raw_response WHERE id=?", (row["id"],)).fetchone()[0]
        )
        day = str(params["date"])[:10]
        payload: dict[str, Any] = json.loads(archive.read_body(row["id"]))
        data = payload.get("data")
        if not isinstance(data, list):
            continue
        report.responses_read += 1
        for item in data:
            usd = (item.get("quote") or {}).get("USD") or {}
            cur = conn.execute(
                "INSERT OR IGNORE INTO listing_snapshot (as_of_date, asset_id, cmc_rank, symbol,"
                " name, market_cap, tags_json, raw_response_id) VALUES (?,?,?,?,?,?,?,?)",
                (
                    day,
                    int(item["id"]),
                    item.get("cmc_rank"),
                    item.get("symbol"),
                    item.get("name"),
                    usd.get("market_cap"),
                    json.dumps(item.get("tags") or []),
                    row["id"],
                ),
            )
            report.bump("listing_snapshot", cur.rowcount)
    conn.commit()


def normalize_intraday(conn: sqlite3.Connection, archive: Archive, report: NormalizeReport) -> None:
    """5-minute index rows (keyless route), kept apart from the daily series."""
    for endpoint, code in INDEX_ENDPOINTS.items():
        for row in _ok_responses(conn, endpoint):
            if not _is_intraday(conn, row["id"]):
                continue
            payload: dict[str, Any] = json.loads(archive.read_body(row["id"]))
            data = payload.get("data")
            if not isinstance(data, list):
                continue
            report.responses_read += 1
            for raw_row in data:
                parsed = IndexRowModel.model_validate(raw_row)
                cur = conn.execute(
                    "INSERT OR IGNORE INTO intraday_snapshot VALUES (?,?,?,?,?)",
                    (code, parsed.update_time, parsed.value, len(parsed.constituents), row["id"]),
                )
                report.bump("intraday_snapshot", cur.rowcount)
                for c in parsed.constituents:
                    cur = conn.execute(
                        "INSERT OR IGNORE INTO intraday_constituent VALUES (?,?,?,?,?,?)",
                        (code, parsed.update_time, c.id, c.weight, c.units, row["id"]),
                    )
                    report.bump("intraday_constituent", cur.rowcount)
    conn.commit()


def normalize_all(conn: sqlite3.Connection, archive: Archive) -> NormalizeReport:
    report = NormalizeReport()
    normalize_index(conn, archive, report)
    names = normalize_prices(conn, archive, report)
    rebuild_assets(conn, report, names)
    normalize_listings(conn, archive, report)
    normalize_intraday(conn, archive, report)
    return report
