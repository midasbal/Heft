"""Single-source export: every file the explorer consumes, written as plain JSON.

Everything is read from the database (derived tables, normalised tables and the archive
index); nothing is recomputed here beyond projecting rows into the shapes in
heft.export_schema. Floats are rounded to 10 significant digits.
"""

from __future__ import annotations

import hashlib
import json
import sqlite3
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from pydantic import BaseModel

from heft.archive import PUBLISHED_RESPONSES_SQL
from heft.db import DERIVED_TABLES, row_counts
from heft.engine import METHOD_VERSION
from heft.engine.ablation import compute_ablation
from heft.engine.alignment import compute_alignment
from heft.engine.attribution import DISPLAY_WEIGHT_THRESHOLD_PCT
from heft.engine.boundaries import compute_boundaries
from heft.engine.budget import compute_budget
from heft.engine.conformance import compute_conformance
from heft.engine.headlines import compute_headlines
from heft.engine.replica import compute_replica
from heft.engine.rounding import compute_rounding
from heft.export_schema import (
    AssetInfo,
    DayAttribution,
    FileEntry,
    IndexAttribution,
    IndexSeries,
    Manifest,
    Member,
    MethodSeries,
    Provenance,
    RebalanceMarker,
    Rebalances,
    ResponseRef,
    SupplyEventRow,
    SupplyEvents,
    Tail,
    Unpriced,
)
from heft.fingerprint import compute_fingerprint
from heft.pairing import (
    listing_date_for,
    listing_response_id,
    rank_stamp_offset,
    rebalance_dates,
)
from heft.unseen_export import build_unseen

SCHEMA_VERSION = 1
CODES = ("cmc100", "cmc20")
METHODS = ("price_basis_published", "mcap_basis_published", "mcap_basis_exact")
PRIMARY = "mcap_basis_published"


def _r(x: float | None) -> float | None:
    return None if x is None else float(f"{x:.10g}")


def dumps(obj: Any) -> str:
    return json.dumps(obj, separators=(",", ":"), allow_nan=False, ensure_ascii=False)


def _json(model: BaseModel) -> str:
    return dumps(model.model_dump(mode="json"))


# ---- digests -------------------------------------------------------------------------------


def published_row_counts(conn: sqlite3.Connection) -> dict[str, int]:
    """Table sizes for the manifest; the response count leaves capture-only responses out."""
    counts = row_counts(conn)
    counts["raw_response"] = int(
        conn.execute(f"SELECT COUNT(*) FROM raw_response WHERE {PUBLISHED_RESPONSES_SQL}").fetchone()[0]
    )
    return counts


def archive_digest(conn: sqlite3.Connection) -> str:
    """sha256 over every response the published export can derive from (capture-only ones are left out)."""
    h = hashlib.sha256()
    rows = conn.execute(
        f"SELECT endpoint, params_hash, sha256 FROM raw_response WHERE {PUBLISHED_RESPONSES_SQL}"
        " ORDER BY endpoint, params_hash, sha256"
    )
    for endpoint, params_hash, sha in rows:
        h.update(f"{endpoint}|{params_hash}|{sha}\n".encode())
    return h.hexdigest()


def _canon(value: Any) -> str:
    """Floats to 12 significant digits, so the digest does not depend on last-bit differences
    between numpy versions or platforms."""
    return f"{value:.12g}" if isinstance(value, float) else repr(value)


def derived_digest(conn: sqlite3.Connection) -> str:
    h = hashlib.sha256()
    for table in sorted(DERIVED_TABLES):
        h.update(f"#{table}\n".encode())
        for row in conn.execute(f"SELECT * FROM {table} ORDER BY 1, 2, 3"):
            h.update(("|".join(_canon(v) for v in tuple(row)) + "\n").encode())
    return h.hexdigest()


# ---- builders ------------------------------------------------------------------------------


def build_series(conn: sqlite3.Connection, code: str) -> IndexSeries:
    snap = conn.execute(
        "SELECT as_of_date, value FROM index_snapshot WHERE index_code=? ORDER BY as_of_date",
        (code,),
    ).fetchall()
    dates = [r[0] for r in snap]
    values = [_r(r[1]) for r in snap]
    pos = {d: i for i, d in enumerate(dates)}
    n = len(dates)
    methods: dict[str, MethodSeries] = {}
    primary_rows: dict[str, sqlite3.Row] = {}
    for method in METHODS:
        level: list[float | None] = [None] * n
        resid: list[float | None] = [None] * n
        cum: list[float | None] = [None] * n
        level[0], cum[0] = values[0], 0.0
        for r in conn.execute("SELECT * FROM reconciliation WHERE index_code=? AND method=?", (code, method)):
            i = pos[r["as_of_date"]]
            level[i] = _r(r["reconstructed_level"])
            resid[i] = _r(r["residual"])
            cum[i] = _r(r["cumulative_level_residual"])
            if method == PRIMARY:
                primary_rows[r["as_of_date"]] = r
        methods[method] = MethodSeries(level=level, residual=resid, cumulative_level_residual=cum)
    ret: list[float | None] = [None] * n
    members: list[int | None] = [None] * n
    unpriced: list[float | None] = [None] * n
    for d, r in primary_rows.items():
        i = pos[d]
        ret[i] = _r(r["published_return"])
        members[i] = r["n_members"]
        unpriced[i] = _r(r["unpriced_weight"])
    return IndexSeries(
        index_code=code,
        primary_method=PRIMARY,
        dates=dates,
        published_value=values,
        published_return=ret,
        n_members=members,
        unpriced_weight=unpriced,
        methods=methods,
    )


def _latest_names(conn: sqlite3.Connection) -> dict[int, tuple[str | None, str | None]]:
    out: dict[int, tuple[str | None, str | None]] = {}
    for r in conn.execute(
        "SELECT asset_id, symbol, name FROM asset_name_history ORDER BY asset_id, valid_from"
    ):
        out[r[0]] = (r[1], r[2])
    return out


COLS = (
    "asset_id",
    "weight",
    "price_return",
    "supply_change",
    "contribution",
    "relative",
    "price_component",
    "supply_component",
    "price_prev",
    "price_now",
    "mcap_prev",
    "mcap_now",
    "supply_prev",
    "supply_now",
)
EMPTY_TAIL = {
    "n": 0,
    "weight": 0.0,
    "contribution": 0.0,
    "relative": 0.0,
    "price_component": 0.0,
    "supply_component": 0.0,
}


def build_attribution(conn: sqlite3.Connection, code: str) -> IndexAttribution:
    names = _latest_names(conn)
    rec = {
        r["as_of_date"]: (r["published_return"], r["reconstructed_return"])
        for r in conn.execute(
            "SELECT as_of_date, published_return, reconstructed_return FROM reconciliation"
            " WHERE index_code=? AND method=?",
            (code, PRIMARY),
        )
    }
    # raw quote values (price, market cap, circulating supply) behind the growth numbers
    px = {
        (r[0], r[1]): (r[2], r[3], r[4])
        for r in conn.execute(
            "SELECT asset_id, as_of_date, price, market_cap, circulating_supply FROM asset_price"
        )
    }
    dates = [
        r[0]
        for r in conn.execute("SELECT as_of_date FROM index_snapshot WHERE index_code=? ORDER BY 1", (code,))
    ]
    prev_of = dict(zip(dates[1:], dates[:-1], strict=True))
    members: dict[str, dict[int, tuple[float, str | None, str | None]]] = {}
    for r in conn.execute(
        "SELECT as_of_date, asset_id, weight, symbol, name FROM index_constituent WHERE index_code=?",
        (code,),
    ):
        members.setdefault(r[0], {})[r[1]] = (r[2], r[3], r[4])

    cols: dict[str, dict[str, list[Any]]] = {}
    tails: dict[str, dict[str, float]] = {}
    attributed: dict[str, set[int]] = {}
    used_assets: set[int] = set()
    rows = conn.execute(
        "SELECT * FROM attribution WHERE index_code=? ORDER BY as_of_date, prior_weight DESC, asset_id",
        (code,),
    )
    for r in rows:
        d = r["as_of_date"]
        attributed.setdefault(d, set()).add(r["asset_id"])
        if r["prior_weight"] >= DISPLAY_WEIGHT_THRESHOLD_PCT:
            c = cols.setdefault(d, {k: [] for k in COLS})
            p0 = px.get((r["asset_id"], prev_of.get(d, "")), (None, None, None))
            p1 = px.get((r["asset_id"], d), (None, None, None))
            c["asset_id"].append(r["asset_id"])
            c["weight"].append(_r(r["prior_weight"]))
            c["price_return"].append(_r(r["price_return"]))
            c["supply_change"].append(_r(r["supply_change"]))
            c["contribution"].append(_r(r["contribution"]))
            c["relative"].append(_r(r["relative_contribution"]))
            c["price_component"].append(_r(r["price_contribution"]))
            c["supply_component"].append(_r(r["supply_contribution"]))
            c["price_prev"].append(_r(p0[0]))
            c["price_now"].append(_r(p1[0]))
            c["mcap_prev"].append(_r(p0[1]))
            c["mcap_now"].append(_r(p1[1]))
            c["supply_prev"].append(_r(p0[2]))
            c["supply_now"].append(_r(p1[2]))
            used_assets.add(r["asset_id"])
        else:
            t = tails.setdefault(d, dict(EMPTY_TAIL))
            t["n"] += 1
            t["weight"] += r["prior_weight"]
            t["contribution"] += r["contribution"]
            t["relative"] += r["relative_contribution"]
            t["price_component"] += r["price_contribution"] or 0.0
            t["supply_component"] += r["supply_contribution"] or 0.0
    days: dict[str, DayAttribution] = {}
    for d in sorted(set(cols) | set(tails)):
        c = cols.get(d) or {k: [] for k in COLS}
        t = tails.get(d, EMPTY_TAIL)
        pub, recon = rec.get(d, (None, None))
        # constituents the prior-day basket held that could not be priced: excluded, listed
        unpriced = [
            Unpriced(asset_id=a, weight_pct=_r(w) or 0.0, symbol=sym, name=nm)
            for a, (w, sym, nm) in sorted(members.get(prev_of.get(d, ""), {}).items())
            if a not in attributed.get(d, set())
        ]
        days[d] = DayAttribution(
            published_return=_r(pub),
            reconstructed_return=_r(recon),
            tail=Tail(
                n=int(t["n"]),
                weight=_r(t["weight"]) or 0.0,
                contribution=_r(t["contribution"]) or 0.0,
                relative=_r(t["relative"]) or 0.0,
                price_component=_r(t["price_component"]) or 0.0,
                supply_component=_r(t["supply_component"]) or 0.0,
            ),
            unpriced=unpriced,
            **c,
        )
    return IndexAttribution(
        index_code=code,
        weight_threshold_pct=DISPLAY_WEIGHT_THRESHOLD_PCT,
        assets={
            str(a): AssetInfo(symbol=names.get(a, (None, None))[0], name=names.get(a, (None, None))[1])
            for a in sorted(used_assets)
        },
        days=days,
    )


def build_supply_events(conn: sqlite3.Connection) -> SupplyEvents:
    from heft.engine.events import REVERSAL_DAYS, THRESHOLD_BP

    rows = [
        SupplyEventRow(
            index_code=r["index_code"],
            as_of_date=r["as_of_date"],
            asset_id=r["asset_id"],
            symbol=r["symbol"],
            prior_weight_pct=_r(r["prior_weight"]) or 0.0,
            supply_change_pct=_r(100.0 * r["supply_change"]) or 0.0,
            modelled_bp=_r(r["modelled_bp"]) or 0.0,
            observed_gap_bp=_r(r["observed_gap_bp"]),
            residual_bp=_r(r["residual_bp"]),
            events_same_day=r["events_same_day"],
            reverses_within_14d=bool(r["reverses_within_14d"]),
            reversal_date=r["reversal_date"],
        )
        for r in conn.execute("SELECT * FROM supply_event ORDER BY as_of_date, index_code, asset_id")
    ]
    return SupplyEvents(threshold_bp=THRESHOLD_BP, reversal_days=REVERSAL_DAYS, events=rows)


def build_rebalances(conn: sqlite3.Connection) -> Rebalances:
    names = _latest_names(conn)
    k = rank_stamp_offset()
    # A database with no listings at all (the 11-day excerpt) has nothing to reference. Once ANY listing
    # is present, a monthly rebalance whose listing is missing is an error, never a silent None.
    has_listings = conn.execute("SELECT 1 FROM listing_snapshot LIMIT 1").fetchone() is not None

    def members(code: str, day: str, ids: list[int]) -> list[Member]:
        out = []
        for a in ids:
            w = conn.execute(
                "SELECT weight FROM index_constituent WHERE index_code=? AND as_of_date=? AND asset_id=?",
                (code, day, a),
            ).fetchone()
            out.append(
                Member(
                    asset_id=a,
                    symbol=names.get(a, (None, None))[0],
                    weight_pct=_r(w[0] if w else 0.0) or 0.0,
                )
            )
        return sorted(out, key=lambda m: -m.weight_pct)

    events = []
    for r in conn.execute("SELECT * FROM rebalance_event ORDER BY effective_date, index_code"):
        prev = conn.execute(
            "SELECT MAX(as_of_date) FROM index_snapshot WHERE index_code=? AND as_of_date<?",
            (r["index_code"], r["effective_date"]),
        ).fetchone()[0]
        events.append(
            RebalanceMarker(
                index_code=r["index_code"],
                effective_date=r["effective_date"],
                kind=r["kind"],
                n_before=r["n_before"],
                n_after=r["n_after"],
                entries=members(r["index_code"], r["effective_date"], json.loads(r["entries_json"])),
                exits=members(r["index_code"], prev, json.loads(r["exits_json"])),
                effect_bp=_r(r["effect_bp"]),
                max_abs_gap_bp=_r(r["max_abs_gap_bp"]),
                turnover_weight_pct=_r(r["turnover_weight_pct"]),
                listing_response_id=(
                    listing_response_id(conn, r["effective_date"], k)
                    if r["kind"] == "monthly" and has_listings
                    else None
                ),
            )
        )
    return Rebalances(events=events)


def build_provenance(conn: sqlite3.Connection) -> Provenance:
    snap = {
        (r[0], r[1]): r[2]
        for r in conn.execute("SELECT index_code, as_of_date, raw_response_id FROM index_snapshot")
    }
    price_raw = {
        (r[0], r[1]): r[2]
        for r in conn.execute("SELECT asset_id, as_of_date, raw_response_id FROM asset_price")
    }
    prev_date: dict[str, dict[str, str]] = {}
    for code in CODES:
        ds = sorted(d for (c, d) in snap if c == code)
        prev_date[code] = {d: ds[i - 1] for i, d in enumerate(ds) if i}
    used: dict[tuple[str, str], set[int]] = {}
    for r in conn.execute("SELECT index_code, as_of_date, asset_id FROM attribution"):
        used.setdefault((r[0], r[1]), set()).add(r[2])
    dates: dict[str, dict[str, list[list[int]]]] = {c: {} for c in CODES}
    referenced: set[int] = set()
    for (code, day), assets in used.items():
        p = prev_date[code][day]
        idx_ids = sorted({snap[(code, p)], snap[(code, day)]})
        px_ids = sorted({price_raw[(a, d)] for a in assets for d in (p, day) if (a, d) in price_raw})
        dates[code][day] = [idx_ids, px_ids]
        referenced.update(idx_ids)
        referenced.update(px_ids)
    listings = {
        r[0]: r[1]
        for r in conn.execute("SELECT as_of_date, MIN(raw_response_id) FROM listing_snapshot GROUP BY 1")
    }
    referenced.update(listings.values())
    k = rank_stamp_offset()
    pairing = {day: listing_date_for(day, k) for code in CODES for day in rebalance_dates(conn, code)}
    pairing = dict(sorted(pairing.items()))
    responses: dict[str, ResponseRef] = {}
    for rid in sorted(referenced):
        r = conn.execute("SELECT * FROM raw_response WHERE id=?", (rid,)).fetchone()
        responses[str(rid)] = ResponseRef(
            endpoint=r["endpoint"],
            params_hash=r["params_hash"],
            params_json=r["params_json"],
            sha256=r["sha256"],
            fetched_at=r["fetched_at"],
            http_status=r["http_status"],
            credit_count=r["credit_count"],
        )
    return Provenance(
        responses=responses,
        dates=dates,
        listings=listings,
        rank_stamp_offset=k,
        listing_for_rebalance=pairing,
    )


# ---- orchestration -------------------------------------------------------------------------


def export_all(conn: sqlite3.Connection, out: Path) -> Manifest:
    conn.row_factory = sqlite3.Row
    out.mkdir(parents=True, exist_ok=True)
    for sub in ("series", "attribution"):
        (out / sub).mkdir(exist_ok=True)
    texts: dict[str, str] = {"headlines.json": _json(compute_headlines(conn))}
    for code in CODES:
        texts[f"series/{code}.json"] = _json(build_series(conn, code))
        texts[f"attribution/{code}.json"] = _json(build_attribution(conn, code))
    texts["supply_events.json"] = _json(build_supply_events(conn))
    texts["rebalances.json"] = _json(build_rebalances(conn))
    texts["provenance.json"] = _json(build_provenance(conn))
    texts["budget.json"] = _json(compute_budget(conn))
    texts["conformance.json"] = _json(compute_conformance(conn))
    replica = compute_replica(conn)
    texts["replica.json"] = _json(replica)
    texts["ablation.json"] = _json(compute_ablation(conn, replica))
    texts["alignment.json"] = _json(compute_alignment(conn))
    texts["boundaries.json"] = _json(compute_boundaries(conn))
    texts["rounding.json"] = _json(compute_rounding(conn))
    texts["unseen.json"] = _json(build_unseen())  # the registration and prereg/results/, not the database
    texts["fingerprint.json"] = _json(compute_fingerprint(conn))
    files: dict[str, FileEntry] = {}
    for name, text in sorted(texts.items()):
        data = text.encode()
        (out / name).write_bytes(data)
        files[name] = FileEntry(sha256=hashlib.sha256(data).hexdigest(), bytes=len(data))
    first, last, n = conn.execute(
        "SELECT MIN(as_of_date), MAX(as_of_date), COUNT(DISTINCT as_of_date) FROM index_snapshot"
    ).fetchone()
    manifest = Manifest(
        schema_version=SCHEMA_VERSION,
        method_version=METHOD_VERSION,
        generated_at=datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
        date_range=[first, last],
        days=n,
        archive_digest=archive_digest(conn),
        derived_digest=derived_digest(conn),
        row_counts=published_row_counts(conn),
        files=files,
    )
    (out / "manifest.json").write_text(_json(manifest))
    return manifest
