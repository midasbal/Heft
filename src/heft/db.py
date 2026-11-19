"""SQLite schema (see heft-notes/02-data-model.md)."""

from __future__ import annotations

import sqlite3
from pathlib import Path

SCHEMA = """
CREATE TABLE IF NOT EXISTS raw_response (
    id             INTEGER PRIMARY KEY,
    endpoint       TEXT    NOT NULL,
    params_hash    TEXT    NOT NULL,
    params_json    TEXT    NOT NULL,
    fetched_at     TEXT    NOT NULL,
    http_status    INTEGER NOT NULL,
    api_error_code TEXT,
    credit_count   INTEGER NOT NULL DEFAULT 0,
    sha256         TEXT    NOT NULL,
    body_path      TEXT    NOT NULL,
    body_bytes     INTEGER NOT NULL,
    UNIQUE (endpoint, params_hash, sha256)
);
CREATE INDEX IF NOT EXISTS ix_raw_lookup ON raw_response (endpoint, params_hash);

CREATE TABLE IF NOT EXISTS index_snapshot (
    index_code            TEXT NOT NULL,
    as_of_date            TEXT NOT NULL,
    value                 REAL NOT NULL,
    published_update_time TEXT NOT NULL,
    raw_response_id       INTEGER NOT NULL REFERENCES raw_response (id),
    PRIMARY KEY (index_code, as_of_date)
);

CREATE TABLE IF NOT EXISTS index_constituent (
    index_code      TEXT    NOT NULL,
    as_of_date      TEXT    NOT NULL,
    asset_id        INTEGER NOT NULL,
    weight          REAL    NOT NULL,
    units           REAL,
    price_usd       REAL,
    symbol          TEXT,
    name            TEXT,
    raw_response_id INTEGER NOT NULL REFERENCES raw_response (id),
    PRIMARY KEY (index_code, as_of_date, asset_id)
);

CREATE TABLE IF NOT EXISTS asset (
    id         INTEGER PRIMARY KEY,
    first_seen TEXT NOT NULL,
    last_seen  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS asset_name_history (
    asset_id   INTEGER NOT NULL REFERENCES asset (id),
    symbol     TEXT    NOT NULL,
    name       TEXT    NOT NULL,
    valid_from TEXT    NOT NULL,
    valid_to   TEXT    NOT NULL,
    PRIMARY KEY (asset_id, valid_from)
);

CREATE TABLE IF NOT EXISTS asset_price (
    asset_id           INTEGER NOT NULL,
    as_of_date         TEXT    NOT NULL,
    price              REAL,
    market_cap         REAL,
    circulating_supply REAL,
    total_supply       REAL,
    raw_response_id    INTEGER NOT NULL REFERENCES raw_response (id),
    PRIMARY KEY (asset_id, as_of_date)
);
"""

TABLES = (
    "raw_response",
    "index_snapshot",
    "index_constituent",
    "asset",
    "asset_name_history",
    "asset_price",
)


def connect(path: Path) -> sqlite3.Connection:
    """Open (and create if needed) the database."""
    if str(path) != ":memory:":
        path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path))
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA foreign_keys=ON")
    conn.executescript(SCHEMA)
    return conn


def row_counts(conn: sqlite3.Connection) -> dict[str, int]:
    return {t: int(conn.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0]) for t in TABLES}
