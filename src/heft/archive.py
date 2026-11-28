"""Append-only raw-response archive.

Bodies are stored gzip-compressed and content-addressed on disk; metadata lives in the
`raw_response` table. Nothing is ever updated or deleted. Request parameters are stored,
request headers (and therefore the API key) never are.
"""

from __future__ import annotations

import gzip
import hashlib
import json
import os
import sqlite3
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

# Which archived responses the published export derives from (the "published basis"). The archive is
# append-only, so a response leaves the basis by being marked, never by being deleted or rewritten:
#   CAPTURE-ONLY  kept for later study, which no published file derives from; marked by its endpoint
#                 label "<real endpoint>#<name>-capture" (the 5-minute capture is "...#5m-capture").
#                 (A real API path never contains "#".)
#   SUPERSEDED    listed in the superseded_response table: a response replaced as the basis by a later,
#                 complete fetch. It stays in the archive as the record of what was published before.
# Both stay integrity-checked with everything else. The published archive digest, the manifest's response
# count, normalisation, every exported figure, the rebuild check and the client's cache leave them out.
NOT_CAPTURE_SQL = "endpoint NOT LIKE '%#%-capture'"


def published_responses_sql(schema: str = "") -> str:
    """The WHERE condition on raw_response for the published basis. `schema` names an attached database
    ("src."): without it the subquery would read the superseded list of the wrong database."""
    return f"{NOT_CAPTURE_SQL} AND id NOT IN (SELECT raw_response_id FROM {schema}superseded_response)"


PUBLISHED_RESPONSES_SQL = published_responses_sql()
NOT_SUPERSEDED_SQL = "id NOT IN (SELECT raw_response_id FROM superseded_response)"


def is_capture_only(endpoint: str) -> bool:
    """The Python form of `not NOT_CAPTURE_SQL`."""
    _, marker, label = endpoint.partition("#")
    return bool(marker) and label.lower().endswith("-capture")


def canonical_params(params: dict[str, Any]) -> str:
    return json.dumps(params, sort_keys=True, separators=(",", ":"), default=str)


def params_hash(params: dict[str, Any]) -> str:
    return hashlib.sha256(canonical_params(params).encode()).hexdigest()


def sha256_hex(body: bytes) -> str:
    return hashlib.sha256(body).hexdigest()


def utc_now_iso() -> str:
    return datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


@dataclass(frozen=True)
class ArchiveRecord:
    id: int
    endpoint: str
    params_hash: str
    params_json: str
    fetched_at: str
    http_status: int
    api_error_code: str | None
    credit_count: int
    sha256: str
    body_path: str
    inserted: bool


def _error_code(body: bytes) -> str | None:
    """Extract status.error_code from an API envelope, if the body is one."""
    try:
        payload = json.loads(body)
    except (ValueError, UnicodeDecodeError):
        return None
    if not isinstance(payload, dict):
        return None
    status = payload.get("status")
    if not isinstance(status, dict):
        return None
    code = status.get("error_code")
    return None if code is None else str(code)


def credit_count_of(body: bytes) -> int:
    try:
        payload = json.loads(body)
        return int(payload["status"]["credit_count"])
    except (ValueError, KeyError, TypeError, UnicodeDecodeError):
        return 0


class Archive:
    def __init__(self, root: Path, conn: sqlite3.Connection) -> None:
        self.root = root
        self.conn = conn
        self.root.mkdir(parents=True, exist_ok=True)

    # ---- writing -------------------------------------------------------------------------

    def _blob_path(self, sha: str) -> Path:
        return self.root / sha[:2] / f"{sha}.json.gz"

    def put(
        self,
        endpoint: str,
        params: dict[str, Any],
        http_status: int,
        body: bytes,
        fetched_at: str | None = None,
    ) -> ArchiveRecord:
        """Archive one response. Idempotent: the same (endpoint, params, body) is stored once."""
        sha = sha256_hex(body)
        phash = params_hash(params)
        pjson = canonical_params(params)
        path = self._blob_path(sha)
        if not path.exists():
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp = path.with_suffix(f".tmp{os.getpid()}")
            # mtime=0 keeps the compressed bytes deterministic.
            tmp.write_bytes(gzip.compress(body, compresslevel=6, mtime=0))
            tmp.replace(path)
        rel = str(path.relative_to(self.root))
        credits = credit_count_of(body)
        cur = self.conn.execute(
            "INSERT OR IGNORE INTO raw_response (endpoint, params_hash, params_json, fetched_at,"
            " http_status, api_error_code, credit_count, sha256, body_path, body_bytes)"
            " VALUES (?,?,?,?,?,?,?,?,?,?)",
            (
                endpoint,
                phash,
                pjson,
                fetched_at or utc_now_iso(),
                http_status,
                _error_code(body),
                credits,
                sha,
                rel,
                len(body),
            ),
        )
        inserted = cur.rowcount == 1
        self.conn.commit()
        row = self.conn.execute(
            "SELECT * FROM raw_response WHERE endpoint=? AND params_hash=? AND sha256=?",
            (endpoint, phash, sha),
        ).fetchone()
        return ArchiveRecord(
            id=row["id"],
            endpoint=endpoint,
            params_hash=phash,
            params_json=pjson,
            fetched_at=row["fetched_at"],
            http_status=row["http_status"],
            api_error_code=row["api_error_code"],
            credit_count=row["credit_count"],
            sha256=sha,
            body_path=rel,
            inserted=inserted,
        )

    # ---- reading -------------------------------------------------------------------------

    def read_body(self, record_id: int) -> bytes:
        row = self.conn.execute(
            "SELECT body_path, sha256 FROM raw_response WHERE id=?", (record_id,)
        ).fetchone()
        if row is None:
            raise KeyError(record_id)
        body = gzip.decompress((self.root / row["body_path"]).read_bytes())
        if sha256_hex(body) != row["sha256"]:
            raise ValueError(f"archive corruption: sha256 mismatch for response {record_id}")
        return body

    def find_ok(self, endpoint: str, params: dict[str, Any]) -> int | None:
        """Id of the earliest successful archived response for this request, if any. Superseded responses
        do not count: normalisation ignores them, so serving one as "already fetched" would lose the data."""
        row = self.conn.execute(
            "SELECT id FROM raw_response WHERE endpoint=? AND params_hash=?"
            " AND http_status=200 AND api_error_code IN ('0')"
            f" AND {NOT_SUPERSEDED_SQL}"
            " ORDER BY id LIMIT 1",
            (endpoint, params_hash(params)),
        ).fetchone()
        return None if row is None else int(row["id"])

    def supersede(self, record_ids: list[int], reason: str) -> None:
        """Take responses out of the published basis. They stay in the archive, unchanged."""
        with self.conn:
            self.conn.executemany(
                "INSERT INTO superseded_response (raw_response_id, reason, recorded_at) VALUES (?,?,?)",
                [(i, reason, utc_now_iso()) for i in record_ids],
            )

    def total_credits(self) -> int:
        row = self.conn.execute("SELECT COALESCE(SUM(credit_count),0) FROM raw_response").fetchone()
        return int(row[0])
