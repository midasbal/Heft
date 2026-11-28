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

-- Responses no longer in the published basis (see heft.archive). The responses themselves are untouched.
CREATE TABLE IF NOT EXISTS superseded_response (
    raw_response_id INTEGER PRIMARY KEY REFERENCES raw_response (id),
    reason          TEXT NOT NULL,
    recorded_at     TEXT NOT NULL
);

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

CREATE TABLE IF NOT EXISTS listing_snapshot (
    as_of_date      TEXT    NOT NULL,
    asset_id        INTEGER NOT NULL,
    cmc_rank        INTEGER,
    symbol          TEXT,
    name            TEXT,
    market_cap      REAL,
    tags_json       TEXT    NOT NULL,
    raw_response_id INTEGER NOT NULL REFERENCES raw_response (id),
    PRIMARY KEY (as_of_date, asset_id)
);

CREATE TABLE IF NOT EXISTS intraday_snapshot (
    index_code      TEXT    NOT NULL,
    update_time     TEXT    NOT NULL,
    value           REAL    NOT NULL,
    n_members       INTEGER NOT NULL,
    raw_response_id INTEGER NOT NULL REFERENCES raw_response (id),
    PRIMARY KEY (index_code, update_time)
);

CREATE TABLE IF NOT EXISTS intraday_constituent (
    index_code      TEXT    NOT NULL,
    update_time     TEXT    NOT NULL,
    asset_id        INTEGER NOT NULL,
    weight          REAL    NOT NULL,
    units           REAL,
    raw_response_id INTEGER NOT NULL REFERENCES raw_response (id),
    PRIMARY KEY (index_code, update_time, asset_id)
);

-- Derived tables. Always rebuildable from the normalised tables.
CREATE TABLE IF NOT EXISTS attribution (
    index_code            TEXT    NOT NULL,
    as_of_date            TEXT    NOT NULL,
    asset_id              INTEGER NOT NULL,
    prior_weight          REAL    NOT NULL,  -- percent, published at t-1
    asset_return          REAL    NOT NULL,  -- market-cap growth t-1 -> t (fraction)
    contribution          REAL    NOT NULL,  -- prior_weight/100 * asset_return
    relative_contribution REAL    NOT NULL,  -- prior_weight/100 * (asset_return - recon return)
    price_return          REAL,              -- price growth t-1 -> t (fraction)
    supply_change         REAL,              -- circulating-supply growth t-1 -> t (fraction)
    price_contribution    REAL,              -- prior_weight/100 * price_return
    supply_contribution   REAL,              -- contribution - price_contribution
    method_version        TEXT    NOT NULL,
    PRIMARY KEY (index_code, as_of_date, asset_id)
);

CREATE TABLE IF NOT EXISTS reconciliation (
    index_code               TEXT NOT NULL,
    as_of_date               TEXT NOT NULL,
    method                   TEXT NOT NULL,
    published_value          REAL,
    published_return         REAL,
    reconstructed_return     REAL,
    residual                 REAL,
    reconstructed_level      REAL,
    cumulative_level_residual REAL,  -- reconstructed_level / published_value - 1
    priced_weight            REAL,
    unpriced_weight          REAL,
    n_members                INTEGER,
    method_version           TEXT NOT NULL,
    PRIMARY KEY (index_code, as_of_date, method)
);

CREATE TABLE IF NOT EXISTS error_budget_day (
    index_code      TEXT NOT NULL,
    as_of_date      TEXT NOT NULL,
    supply_effect   REAL,
    unpriced_effect REAL,
    rounding_effect REAL,
    unexplained     REAL,
    method_version  TEXT NOT NULL,
    PRIMARY KEY (index_code, as_of_date)
);

CREATE TABLE IF NOT EXISTS rebalance_event (
    index_code          TEXT    NOT NULL,
    effective_date      TEXT    NOT NULL,
    kind                TEXT    NOT NULL,  -- monthly | intraperiod
    entries_json        TEXT    NOT NULL,
    exits_json          TEXT    NOT NULL,
    weights_before_json TEXT    NOT NULL,
    weights_after_json  TEXT    NOT NULL,
    n_before            INTEGER NOT NULL,
    n_after             INTEGER NOT NULL,
    effect_bp           REAL,     -- monthly only: actual path minus frozen membership, bp
    max_abs_gap_bp      REAL,
    turnover_weight_pct REAL,     -- monthly only: percent weight of the exiting members
    frozen_units_bp     REAL,
    method_version      TEXT    NOT NULL,
    PRIMARY KEY (index_code, effective_date)
);

CREATE TABLE IF NOT EXISTS supply_event (
    index_code         TEXT    NOT NULL,
    as_of_date         TEXT    NOT NULL,
    asset_id           INTEGER NOT NULL,
    symbol             TEXT,
    prior_weight       REAL    NOT NULL,  -- percent at t-1
    supply_change      REAL    NOT NULL,  -- fraction
    modelled_bp        REAL    NOT NULL,  -- 1e4 * prior_weight/100 * supply_change
    observed_gap_bp    REAL,              -- 1e4 * (published return - price-only return), whole day
    residual_bp        REAL,              -- 1e4 * (published return - reconstructed return)
    events_same_day    INTEGER NOT NULL,  -- events flagged on this index-day (gap is shared)
    reverses_within_14d INTEGER NOT NULL, -- supply back within 20% of the change inside 14 days
    reversal_date      TEXT,
    method_version     TEXT    NOT NULL,
    PRIMARY KEY (index_code, as_of_date, asset_id)
);

CREATE TABLE IF NOT EXISTS cmc20_divisor (
    as_of_date          TEXT PRIMARY KEY,
    divisor             REAL,
    level_from_our_prices REAL,
    rel_error           REAL,
    method_version      TEXT NOT NULL
);
"""

DERIVED_TABLES = (
    "attribution",
    "reconciliation",
    "error_budget_day",
    "rebalance_event",
    "cmc20_divisor",
    "supply_event",
)

TABLES = (
    "raw_response",
    "index_snapshot",
    "index_constituent",
    "asset",
    "asset_name_history",
    "asset_price",
    "listing_snapshot",
    "intraday_snapshot",
    "intraday_constituent",
    *DERIVED_TABLES,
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
    ensure_derived_schema(conn)
    return conn


def ensure_derived_schema(conn: sqlite3.Connection) -> None:
    """Derived tables are rebuildable, so if their definition changed, drop and recreate them."""
    fresh = sqlite3.connect(":memory:")
    fresh.executescript(SCHEMA)
    for table in DERIVED_TABLES:
        want = [r[1] for r in fresh.execute(f"PRAGMA table_info({table})")]
        have = [r[1] for r in conn.execute(f"PRAGMA table_info({table})")]
        if have != want:
            conn.execute(f"DROP TABLE IF EXISTS {table}")
    conn.executescript(SCHEMA)
    fresh.close()


def row_counts(conn: sqlite3.Connection) -> dict[str, int]:
    return {t: int(conn.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0]) for t in TABLES}
