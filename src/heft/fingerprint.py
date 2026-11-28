"""The value fingerprint: a timestamp-independent description of the data behind the published export.

It covers the VALUES heft normalises out of CoinMarketCap's responses, keyed by ids and dates, in three
sections that are hashed separately and then combined:

  core       numbers: index levels (and their update_time stamps), constituent weights, units and prices,
             asset prices, market caps and supplies, listing market caps, and the 5-minute rows
  selection  what decides membership besides those numbers: each listing's cmc_rank and tags
  names      symbols and names, which CoinMarketCap can restate for past dates; a rename moves only this

Left out: everything about a particular fetch (response ids, body hashes, request times and parameters,
status, credits) and everything calculated from the values (derived tables, and the asset and name-history
lookups, which are rebuilt from the constituent rows).

Canonical form: RFC 8785 JSON (numbers as ECMAScript writes them, so Python and TypeScript agree bit for
bit). A missing value is null, never 0. Values are compared exactly; nothing is rounded.

  partition hash = sha256(JCS([[key..., value...], ...]))           rows sorted by key
  section hash   = sha256(JCS({"section": name, "tables": ...}))    over the partition hashes and row counts
  overall        = sha256(JCS({"algorithm": ..., "scope": ..., "sections": {name: section hash}}))
"""

from __future__ import annotations

import hashlib
import json
import math
import sqlite3
import tempfile
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import Decimal
from pathlib import Path
from typing import Any

from heft.archive import NOT_CAPTURE_SQL, Archive
from heft.db import connect
from heft.export_schema import (
    Fingerprint,
    FingerprintPartition,
    FingerprintScope,
    FingerprintSection,
    FingerprintTable,
)
from heft.normalize import normalize_all

ALGORITHM = "heft-values-1"
NUMBER_FORMAT = "RFC 8785"
SECTIONS = ("core", "selection", "names")
MAX_SAFE_INTEGER = 2**53


# ---- RFC 8785 canonical JSON ----------------------------------------------------------------------


def es_number(x: float | int) -> str:
    """The number as ECMAScript's Number-to-String writes it, which is what RFC 8785 prescribes."""
    if isinstance(x, int):
        if abs(x) > MAX_SAFE_INTEGER:
            raise ValueError(f"integer {x} is not exactly representable as a JSON number")
        return str(x)
    if not math.isfinite(x):
        raise ValueError("NaN and infinity have no JSON form")
    if x == 0:
        return "0"
    text = repr(x)  # the shortest digits that round-trip, the same digits ECMAScript chooses
    if "e" not in text:  # Python writes positionally from 1e-4 to 1e16, where ECMAScript does too
        return text.removesuffix(".0")
    sign = "-" if x < 0 else ""
    parts = Decimal(repr(abs(x))).as_tuple()
    digits = "".join(map(str, parts.digits)).rstrip("0")
    point = len(parts.digits) + int(parts.exponent)  # value = 0.<digits> x 10^point
    k = len(digits)
    if k <= point <= 21:
        return sign + digits + "0" * (point - k)
    if 0 < point <= 21:
        return sign + digits[:point] + "." + digits[point:]
    if -6 < point <= 0:
        return sign + "0." + "0" * -point + digits
    e = point - 1
    mantissa = digits[0] + ("." + digits[1:] if k > 1 else "")
    return f"{sign}{mantissa}e{'+' if e >= 0 else '-'}{abs(e)}"


def es_string(s: str) -> str:
    # json.dumps without ASCII escaping writes exactly the escapes RFC 8785 asks for
    return json.dumps(s, ensure_ascii=False)


def jcs(value: Any) -> str:
    if value is None:
        return "null"
    if value is True:
        return "true"
    if value is False:
        return "false"
    if isinstance(value, str):
        return es_string(value)
    if isinstance(value, int | float):
        return es_number(value)
    if isinstance(value, list | tuple):
        return "[" + ",".join(jcs(v) for v in value) + "]"
    if isinstance(value, dict):  # keys in UTF-16 code unit order
        keys = sorted(value, key=lambda k: k.encode("utf-16-be"))
        return "{" + ",".join(es_string(k) + ":" + jcs(value[k]) for k in keys) + "}"
    raise TypeError(f"no canonical form for {type(value).__name__}")


def digest(value: Any) -> str:
    return hashlib.sha256(jcs(value).encode("utf-8")).hexdigest()


# ---- what is fingerprinted --------------------------------------------------------------------------


def _month(code: str, day: str) -> str:
    return f"{code}/{day[:7]}"


def window_date(update_time: str) -> str:
    """The midnight a 5-minute row belongs to: 23:40 the evening before and 00:20 after share it."""
    stamp = datetime.fromisoformat(update_time.replace("Z", "+00:00"))
    return (stamp + timedelta(hours=12)).date().isoformat()


def _tags(raw: str) -> list[str]:
    return sorted(json.loads(raw))  # membership matters to the rules, the order the API lists them in not


@dataclass(frozen=True)
class TableSpec:
    name: str
    columns: tuple[str, ...]  # the keys first, then the values
    keys: int  # how many of the columns are the key
    sql: str
    partitioned_by: str
    partition: Callable[[tuple[Any, ...]], str]
    row: Callable[[tuple[Any, ...]], list[Any]] = list


SPECS: dict[str, tuple[TableSpec, ...]] = {
    "core": (
        TableSpec(
            "index_level",
            ("index_code", "as_of_date", "value"),
            2,
            "SELECT index_code, as_of_date, value FROM index_snapshot",
            "index and month",
            lambda r: _month(r[0], r[1]),
        ),
        TableSpec(
            "index_update_time",
            ("index_code", "as_of_date", "published_update_time"),
            2,
            "SELECT index_code, as_of_date, published_update_time FROM index_snapshot",
            "index and month",
            lambda r: _month(r[0], r[1]),
        ),
        TableSpec(
            "index_constituent",
            ("index_code", "as_of_date", "asset_id", "weight", "units", "price_usd"),
            3,
            "SELECT index_code, as_of_date, asset_id, weight, units, price_usd FROM index_constituent",
            "index and month",
            lambda r: _month(r[0], r[1]),
        ),
        TableSpec(
            "asset_price",
            ("asset_id", "as_of_date", "price", "market_cap", "circulating_supply", "total_supply"),
            2,
            "SELECT asset_id, as_of_date, price, market_cap, circulating_supply, total_supply"
            " FROM asset_price",
            "asset id",
            lambda r: str(r[0]),
        ),
        TableSpec(
            "listing_market_cap",
            ("as_of_date", "asset_id", "market_cap"),
            2,
            "SELECT as_of_date, asset_id, market_cap FROM listing_snapshot",
            "listing date",
            lambda r: r[0],
        ),
        TableSpec(
            "intraday_level",
            ("index_code", "update_time", "value", "n_members"),
            2,
            "SELECT index_code, update_time, value, n_members FROM intraday_snapshot",
            "index and the window's midnight",
            lambda r: f"{r[0]}/{window_date(r[1])}",
        ),
        TableSpec(
            "intraday_constituent",
            ("index_code", "update_time", "asset_id", "weight", "units"),
            3,
            "SELECT index_code, update_time, asset_id, weight, units FROM intraday_constituent",
            "index and the window's midnight",
            lambda r: f"{r[0]}/{window_date(r[1])}",
        ),
    ),
    "selection": (
        TableSpec(
            "listing_selection",
            ("as_of_date", "asset_id", "cmc_rank", "tags"),
            2,
            "SELECT as_of_date, asset_id, cmc_rank, tags_json FROM listing_snapshot",
            "listing date",
            lambda r: r[0],
            lambda r: [r[0], r[1], r[2], _tags(r[3])],
        ),
    ),
    "names": (
        TableSpec(
            "constituent_names",
            ("asset_id", "index_code", "as_of_date", "symbol", "name"),
            3,
            "SELECT asset_id, index_code, as_of_date, symbol, name FROM index_constituent",
            "asset id",
            lambda r: str(r[0]),
        ),
        TableSpec(
            "listing_names",
            ("asset_id", "as_of_date", "symbol", "name"),
            2,
            "SELECT asset_id, as_of_date, symbol, name FROM listing_snapshot",
            "asset id",
            lambda r: str(r[0]),
        ),
    ),
}


def partitions(conn: sqlite3.Connection, spec: TableSpec) -> Iterator[tuple[str, list[list[Any]]]]:
    grouped: dict[str, list[list[Any]]] = {}
    for raw in conn.execute(spec.sql):
        values = tuple(raw)
        grouped.setdefault(spec.partition(values), []).append(spec.row(values))
    for name in sorted(grouped):
        yield name, sorted(grouped[name], key=lambda r: r[: spec.keys])


def table_of(conn: sqlite3.Connection, spec: TableSpec) -> FingerprintTable:
    parts = {
        name: FingerprintPartition(rows=len(rows), sha256=digest(rows))
        for name, rows in partitions(conn, spec)
    }
    return FingerprintTable(
        columns=list(spec.columns),
        partitioned_by=spec.partitioned_by,
        rows=sum(p.rows for p in parts.values()),
        partitions=parts,
    )


def section_hash(name: str, tables: dict[str, FingerprintTable]) -> str:
    return digest({"section": name, "tables": {t: v.model_dump(mode="json") for t, v in tables.items()}})


def overall_hash(algorithm: str, scope: FingerprintScope, sections: dict[str, str]) -> str:
    return digest({"algorithm": algorithm, "scope": scope.model_dump(mode="json"), "sections": sections})


def scope_of(conn: sqlite3.Connection) -> FingerprintScope:
    """What the values cover. Read from the values themselves, so a re-fetch derives its own."""
    from heft.engine import METHOD_VERSION

    def column(sql: str) -> list[Any]:
        return [r[0] for r in conn.execute(sql)]

    first, last = conn.execute("SELECT MIN(as_of_date), MAX(as_of_date) FROM index_snapshot").fetchone()
    return FingerprintScope(
        method_version=METHOD_VERSION,
        date_range=[first, last],
        asset_ids=column("SELECT DISTINCT asset_id FROM asset_price ORDER BY 1"),
        member_ids_without_price=column(
            "SELECT DISTINCT asset_id FROM index_constituent WHERE asset_id NOT IN"
            " (SELECT asset_id FROM asset_price) ORDER BY 1"
        ),
        listing_dates=column("SELECT DISTINCT as_of_date FROM listing_snapshot ORDER BY 1"),
        intraday_interval="5m",
        intraday_timestamps=column("SELECT DISTINCT update_time FROM intraday_snapshot ORDER BY 1"),
    )


def compute_fingerprint(conn: sqlite3.Connection) -> Fingerprint:
    scope = scope_of(conn)
    sections: dict[str, FingerprintSection] = {}
    for name in SECTIONS:
        tables = {spec.name: table_of(conn, spec) for spec in SPECS[name]}
        sections[name] = FingerprintSection(sha256=section_hash(name, tables), tables=tables)
    return Fingerprint(
        algorithm=ALGORITHM,
        number_format=NUMBER_FORMAT,
        scope=scope,
        sections=sections,
        overall=overall_hash(ALGORITHM, scope, {n: s.sha256 for n, s in sections.items()}),
    )


# ---- a fingerprint of an archive ----------------------------------------------------------------------


class ArchiveError(RuntimeError):
    """The directory to compare is not a heft data directory that can be read."""


@contextmanager
def rebuilt_from_archive(data_dir: Path) -> Iterator[sqlite3.Connection]:
    """The values normalised afresh from a data directory's archived responses, in a scratch database. The
    directory is only read: whatever its own tables hold is not trusted, and nothing in it is written."""
    db, blobs = (data_dir / "heft.sqlite").resolve(), data_dir / "archive"
    if not db.exists() or not blobs.is_dir():
        raise ArchiveError(f"{data_dir} has no heft.sqlite and archive/ (is it a heft data directory?)")
    wal = Path(f"{db}-wal")
    mode = "mode=ro" if wal.exists() and wal.stat().st_size else "mode=ro&immutable=1"
    source = sqlite3.connect(f"file:{db}?{mode}", uri=True)
    where = NOT_CAPTURE_SQL
    if source.execute("SELECT 1 FROM sqlite_master WHERE name='superseded_response'").fetchone():
        where += " AND id NOT IN (SELECT raw_response_id FROM superseded_response)"
    columns = (
        "id, endpoint, params_hash, params_json, fetched_at, http_status, api_error_code, credit_count,"
        " sha256, body_path, body_bytes"
    )
    rows = source.execute(f"SELECT {columns} FROM raw_response WHERE {where} ORDER BY id").fetchall()
    source.close()
    with tempfile.TemporaryDirectory(prefix="heft-fingerprint-") as tmp:
        conn = connect(Path(tmp) / "values.sqlite")
        conn.executemany(f"INSERT INTO raw_response ({columns}) VALUES ({','.join('?' * 11)})", rows)
        conn.commit()
        archive = Archive.__new__(Archive)  # reads bodies (checking their hashes), creates nothing
        archive.root, archive.conn = blobs, conn
        normalize_all(conn, archive)
        try:
            yield conn
        finally:
            conn.close()


# ---- comparing ------------------------------------------------------------------------------------------


@dataclass
class TableDiff:
    table: str
    partitioned_by: str
    changed: list[tuple[str, int, int]]  # partition, published rows, computed rows
    missing: list[tuple[str, int]]  # in the published fingerprint only
    extra: list[tuple[str, int]]  # in the computed one only


def diff_sections(published: Fingerprint, computed: Fingerprint, name: str) -> list[TableDiff]:
    out: list[TableDiff] = []
    a, b = published.sections[name].tables, computed.sections[name].tables
    for table in sorted(set(a) | set(b)):
        left = a[table].partitions if table in a else {}
        right = b[table].partitions if table in b else {}
        changed = [
            (p, left[p].rows, right[p].rows) for p in sorted(set(left) & set(right)) if left[p] != right[p]
        ]
        missing = [(p, left[p].rows) for p in sorted(set(left) - set(right))]
        extra = [(p, right[p].rows) for p in sorted(set(right) - set(left))]
        if changed or missing or extra:
            by = (a.get(table) or b[table]).partitioned_by
            out.append(TableDiff(table, by, changed, missing, extra))
    return out


def scope_differences(published: FingerprintScope, computed: FingerprintScope) -> list[str]:
    out: list[str] = []
    for field in ("method_version", "date_range", "intraday_interval"):
        a, b = getattr(published, field), getattr(computed, field)
        if a != b:
            out.append(f"{field}: published {a}, computed {b}")
    for field in ("asset_ids", "member_ids_without_price", "listing_dates", "intraday_timestamps"):
        a, b = set(getattr(published, field)), set(getattr(computed, field))
        for label, items in (("missing here", sorted(a - b)), ("only here", sorted(b - a))):
            if items:
                shown = ", ".join(map(str, items[:8])) + (", ..." if len(items) > 8 else "")
                out.append(f"{field}: {len(items)} {label}: {shown}")
    return out


def render_comparison(
    published: Fingerprint,
    computed: Fingerprint,
    labels: dict[str, str],
    limit: int | None = 12,
) -> tuple[str, bool]:
    """The report and whether everything matches. `labels` names asset-id partitions."""
    lines: list[str] = []
    if (published.algorithm, published.number_format) != (computed.algorithm, computed.number_format):
        lines.append(f"algorithms differ: published {published.algorithm}, this heft {computed.algorithm}")
    differing: list[str] = []
    for name in SECTIONS:
        a, b = published.sections[name].sha256, computed.sections[name].sha256
        # the whole section is compared, not just its hash: a published file whose partitions do not follow
        # its section hash must still be reported partition by partition
        alike = published.sections[name] == computed.sections[name]
        lines.append(f"{'MATCH ' if alike else 'DIFFER'}  {name:10s} published {a[:16]}  here {b[:16]}")
        if alike:
            continue
        differing.append(name)
        for d in diff_sections(published, computed, name):
            lines.append(
                f"        {d.table}, by {d.partitioned_by}: {len(d.changed)} changed, "
                f"{len(d.missing)} missing here, {len(d.extra)} only here"
            )
            items = [
                *(
                    f"changed       {p}{_label(d, p, labels)}: {x} rows published, {y} here"
                    for p, x, y in d.changed
                ),
                *(f"missing here  {p}{_label(d, p, labels)}: {n} rows" for p, n in d.missing),
                *(f"only here     {p}{_label(d, p, labels)}: {n} rows" for p, n in d.extra),
            ]
            shown = items if limit is None else items[:limit]
            lines.extend(f"          {x}" for x in shown)
            if len(items) > len(shown):
                lines.append(f"          ... and {len(items) - len(shown)} more (--all lists them)")
    for note in scope_differences(published.scope, computed.scope):
        lines.append(f"scope   {note}")
    same = published == computed
    lines.append(
        f"{'MATCH ' if published.overall == computed.overall else 'DIFFER'}  {'overall':10s} published "
        f"{published.overall[:16]}  here {computed.overall[:16]}"
    )
    if same:
        lines.append("RESULT: every section matches: the same values as the published dataset.")
    elif differing == ["names"] and not scope_differences(published.scope, computed.scope):
        lines.append(
            "RESULT: only names or symbols differ. The numbers and the selection fields are the same; "
            "CoinMarketCap can restate a name for past dates."
        )
    else:
        lines.append(
            f"RESULT: differs in {', '.join(differing) or 'the scope or header'}. The partitions above are\n"
            "the finest location a fingerprint can give; compare the two datasets there to find the rows."
        )
    return "\n".join(lines), same


def _label(d: TableDiff, partition: str, labels: dict[str, str]) -> str:
    return f" ({labels[partition]})" if d.partitioned_by == "asset id" and partition in labels else ""


def asset_labels(conn: sqlite3.Connection) -> dict[str, str]:
    out: dict[str, str] = {}
    for table in ("listing_snapshot", "index_constituent"):
        for asset, symbol in conn.execute(
            f"SELECT asset_id, symbol FROM {table} WHERE symbol IS NOT NULL ORDER BY as_of_date"
        ):
            out[str(asset)] = symbol  # the latest one seen
    return out


def load_published(path: Path) -> Fingerprint:
    return Fingerprint.model_validate_json(path.read_text(encoding="utf-8"))
