"""The alignment invariant: a listing dated D is the snapshot stamped D+1.

For every ranked listing in the archive, compare the top-100 names' market caps with the
`quotes/historical` market caps at the stamps D-1, D, D+1 and D+2. The statement heft rests on is that
D+1 is the closest by a wide margin on every date. This module builds the per-date evidence (values and
statistics) that `heft verify` re-checks from the export alone.

It reads the normalised tables only (`listing_snapshot`, `asset_price`).
"""

from __future__ import annotations

import sqlite3
from datetime import date, timedelta
from statistics import median

from heft.export_schema import Alignment, AlignmentDate, OffsetStats
from heft.pairing import rank_stamp_offset

OFFSETS = (-1, 0, 1, 2)
MAX_RANK = 100
MAX_MEDIAN_GAP = 0.001  # the invariant at offset +1 (observed: at most 0.029% on any date)
MIN_SEPARATION = 10.0  # best other offset at least this many times worse (observed: at least 76x)
MIN_NAMES = 10  # an offset with fewer names than this does not take part in the comparison


def _sig(x: float) -> float:
    return float(f"{x:.10g}")


def offset_stats(listing: list[float], quotes: list[float | None], offset: int) -> OffsetStats:
    """Median gap and share within 0.1% over the names that have both values."""
    gaps = [abs(a / q - 1) for a, q in zip(listing, quotes, strict=True) if q is not None and q > 0]
    return OffsetStats(
        offset=offset,
        n=len(gaps),
        median_abs_gap=median(gaps) if gaps else 1.0,
        share_within_0p1pct=sum(1 for g in gaps if g < 1e-3) / len(gaps) if gaps else 0.0,
    )


def best_offset(stats: list[OffsetStats]) -> int:
    usable = [s for s in stats if s.n >= MIN_NAMES]
    return min(usable, key=lambda s: s.median_abs_gap).offset


def market_caps(conn: sqlite3.Connection) -> dict[tuple[int, str], float]:
    return {
        (a, d): m
        for a, d, m in conn.execute(
            "SELECT asset_id, as_of_date, market_cap FROM asset_price WHERE market_cap > 0"
        )
    }


def alignment_on(conn: sqlite3.Connection, day: str, quotes: dict[tuple[int, str], float]) -> AlignmentDate:
    """The evidence for ONE listing date: its market caps against the quotes at the four stamps around it."""
    rows = conn.execute(
        "SELECT asset_id, market_cap FROM listing_snapshot"
        " WHERE as_of_date=? AND cmc_rank<=? AND market_cap>0 ORDER BY cmc_rank",
        (day, MAX_RANK),
    ).fetchall()
    ids = [int(r[0]) for r in rows]
    lmc = [_sig(r[1]) for r in rows]
    cols: dict[int, list[float | None]] = {}
    for o in OFFSETS:
        stamp = (date.fromisoformat(day) + timedelta(days=o)).isoformat()
        cols[o] = [None if (a, stamp) not in quotes else _sig(quotes[(a, stamp)]) for a in ids]
    stats = [offset_stats(lmc, cols[o], o) for o in OFFSETS]
    return AlignmentDate(
        listing_date=day,
        stamp_date=(date.fromisoformat(day) + timedelta(days=1)).isoformat(),
        asset_id=ids,
        listing_mcap=lmc,
        quote_mcap_m1=cols[-1],
        quote_mcap_0=cols[0],
        quote_mcap_p1=cols[1],
        quote_mcap_p2=cols[2],
        stats=stats,
        best_offset=best_offset(stats),
    )


def compute_alignment(conn: sqlite3.Connection) -> Alignment:
    quotes = market_caps(conn)
    out = [
        alignment_on(conn, day, quotes)
        for (day,) in conn.execute("SELECT DISTINCT as_of_date FROM listing_snapshot ORDER BY 1").fetchall()
    ]
    return Alignment(
        rank_stamp_offset=rank_stamp_offset(),
        max_median_gap=MAX_MEDIAN_GAP,
        min_separation=MIN_SEPARATION,
        dates=out,
    )
