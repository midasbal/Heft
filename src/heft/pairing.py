"""How a rebalance is paired with the ranked listing its basket is selected from.

`listings/historical?date=D` is an END-OF-DAY snapshot: its market caps equal the `quotes/historical`
value stamped D+1 00:00 (median gap 0.007%, 35 of 35 rebalance dates; see the alignment invariant in
`heft verify`). So every listing has a quote STAMP, one day after its date.

The pairing is one explicit, recorded parameter: the quote-stamp offset `k`. The basket for the rebalance
on date R (effective 00:00 UTC on R) is selected from the listing whose stamp is R+k, which is the listing
dated R+k-1.

  k =  0  the listing dated R-1: a snapshot at 00:00 UTC on R, the instant CMC's methodology gives for the
          rebalance (a monthly rebalance at 12:00 AM UTC on the first day of the month, the month-end level
          struck from data as of that instant). This is the default.
  k = +1  the listing dated R: a snapshot at 00:00 on R+1, a day later. Kept as a disclosed comparison. The
          methodology does not separately say which snapshot the ranking is taken from; the day-later
          snapshot fits the early rebalances marginally better and the reference instant the recent ones.

Rebalance dates come from the INDEX (its first date and every month start after it), never from the set
of listing dates present, so ingesting listings for other dates cannot change what counts as a rebalance.
A listing that is required and absent is an error, never a silent fallback.
"""

from __future__ import annotations

import os
import sqlite3
from datetime import date, timedelta

DEFAULT_RANK_STAMP_OFFSET = 0  # the documented reference instant
OFFSET_ENV = "HEFT_RANK_STAMP_OFFSET"
ALLOWED_OFFSETS = (-1, 0, 1, 2)  # the offsets the alignment invariant measures


class MissingListingError(RuntimeError):
    """The listing a rebalance needs has not been ingested (and nothing else is used in its place)."""


def rank_stamp_offset() -> int:
    """The offset in force: `HEFT_RANK_STAMP_OFFSET` if set, else the default (+1)."""
    raw = os.environ.get(OFFSET_ENV)
    if raw is None or raw.strip() == "":
        return DEFAULT_RANK_STAMP_OFFSET
    try:
        k = int(raw)
    except ValueError:
        raise ValueError(f"{OFFSET_ENV} must be an integer, got {raw!r}") from None
    if k not in ALLOWED_OFFSETS:
        raise ValueError(f"{OFFSET_ENV}={k} is outside the offsets heft can check {ALLOWED_OFFSETS}")
    return k


def _shift(day: str, days: int) -> str:
    return (date.fromisoformat(day) + timedelta(days=days)).isoformat()


def listing_date_for(rebalance: str, k: int) -> str:
    """The date of the listing whose quote stamp is R+k: the listing dated R+k-1."""
    return _shift(rebalance, k - 1)


def stamp_of_listing(listing_date: str) -> str:
    """The quote stamp a listing dated D corresponds to: D+1."""
    return _shift(listing_date, 1)


def rebalance_dates(conn: sqlite3.Connection, code: str) -> list[str]:
    """The index's first date (its base) and every month start after it: the dates a basket is set."""
    days = [
        r[0]
        for r in conn.execute("SELECT as_of_date FROM index_snapshot WHERE index_code=? ORDER BY 1", (code,))
    ]
    return days[:1] + [d for d in days[1:] if d.endswith("-01")]


def listing_for_rebalance(
    conn: sqlite3.Connection, rebalance: str, k: int | None = None
) -> list[sqlite3.Row]:
    """The ranked listing (best rank first) the basket for `rebalance` is selected from.

    Raises MissingListingError if that listing has not been ingested."""
    k = rank_stamp_offset() if k is None else k
    day = listing_date_for(rebalance, k)
    cur = conn.cursor()
    cur.row_factory = sqlite3.Row
    rows = cur.execute(
        "SELECT asset_id, symbol, cmc_rank, market_cap, tags_json FROM listing_snapshot"
        " WHERE as_of_date=? ORDER BY cmc_rank",
        (day,),
    ).fetchall()
    if not rows:
        raise MissingListingError(
            f"the rebalance on {rebalance} with quote-stamp offset k={k:+d} needs the listing dated {day} "
            f"(quote stamp {stamp_of_listing(day)}), which has not been ingested; run `heft ingest-listings` "
            f"for that date. No other listing is substituted."
        )
    return rows


def listing_response_id(conn: sqlite3.Connection, rebalance: str, k: int | None = None) -> int:
    """The archived response the listing for `rebalance` came from (raises if it is missing)."""
    k = rank_stamp_offset() if k is None else k
    day = listing_date_for(rebalance, k)
    row = conn.execute(
        "SELECT MIN(raw_response_id) FROM listing_snapshot WHERE as_of_date=?", (day,)
    ).fetchone()
    if row is None or row[0] is None:
        raise MissingListingError(
            f"no archived listing dated {day} for the rebalance on {rebalance} (k={k:+d})"
        )
    return int(row[0])


def listing_dates_to_ingest(rebalances: list[date], k: int | None = None) -> list[date]:
    """The listing dates a set of rebalances needs, for `heft ingest-listings`."""
    k = rank_stamp_offset() if k is None else k
    return [d + timedelta(days=k - 1) for d in rebalances]
