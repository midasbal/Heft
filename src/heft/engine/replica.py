"""First-principles replica of CMC100 and CMC20 (PROTOTYPE, gated; see heft-notes/06).

Instead of decomposing CMC's published weights, build the index from scratch:
  * at each monthly rebalance R, select constituents from the ranked listing at R (top N by rank
    after dropping excluded assets);
  * weight by market cap at R, which fixes the units for the month;
  * between rebalances the level follows the basket's live market cap (circulating supply passes
    through) over a divisor fixed at R, so  L_t = L_R * S_t / S_R  with S the basket's market cap;
  * on a rebalance day the level is first carried by the OLD basket (the switch happens at 00:00),
    then the divisor is reset to keep the level continuous.
Nothing from the published index is used except its level on the first day (100.00) and, for
comparison only, its later levels.

Two variants, kept apart on purpose:
  pure      the rule as CMC states it: top N, excluding stablecoins and wrapped tokens
  observed  pure, plus names that the published indices omit although no stated rule says so
            (LEO and XMR for CMC20). That is an OBSERVATION used to see how much it matters, never
            presented as the method.
"""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Iterator
from dataclasses import dataclass, field

import numpy as np

from heft.export_schema import (
    IngestedName,
    NotModelled,
    ObservedExclusion,
    Replica,
    ReplicaComparison,
    ReplicaHist,
    ReplicaStats,
    ReplicaVariant,
    ReplicaWindow,
    SelectionGap,
)
from heft.pairing import listing_for_rebalance, rank_stamp_offset, rebalance_dates

TOP_N = {"cmc100": 100, "cmc20": 20}
# Matched by CoinMarketCap asset id, never by ticker: a symbol can be renamed or reassigned, and the exclusion
# (and with it the set `heft refetch` asks for) would silently change. The text is only the name we print.
LEO_ASSET_ID = 3957  # UNUS SED LEO
XMR_ASSET_ID = 328  # Monero
OBSERVED_EXCLUSIONS: dict[str, dict[int, str]] = {
    "cmc100": {},
    "cmc20": {LEO_ASSET_ID: "LEO", XMR_ASSET_ID: "XMR"},
}
VARIANTS = ("pure", "observed")
# The input switches (heft.engine.ablation turns one or two at a time). The first value of each is the replica
# as published; with all four at their defaults the arithmetic below is exactly the replica's.
SUPPLY_SETTINGS = ("live", "frozen")  # frozen: supply stays at its value on the last rebalance
REBALANCING_SETTINGS = ("monthly", "none")  # none: the base-date basket is held throughout
RANK_KEYS = ("cmc_rank", "market_cap")  # the listing column names are taken in order of
ENDED_SERIES_SETTINGS = ("carried", "removed")  # a held name whose daily quotes stop before the data does


def is_excluded_tag(tag: str) -> bool:
    return ("stablecoin" in tag and tag != "stablecoin-protocol") or tag == "wrapped-tokens"


def ranked_candidates(listing: list[sqlite3.Row], rank_key: str, banned: set[int]) -> Iterator[sqlite3.Row]:
    """The names of one ranked listing the rule may take, best first: ordered by the ranking column, without
    stablecoins, wrapped tokens and the variant's banned asset ids. Shared by the replica and by `heft
    refetch`, which must ask for exactly the names the replica can look at."""
    if rank_key == "market_cap":
        listing = sorted(listing, key=lambda r: (-(r["market_cap"] or 0), r["cmc_rank"]))
    for row in listing:
        if any(is_excluded_tag(tg) for tg in json.loads(row["tags_json"])) or row["asset_id"] in banned:
            continue
        yield row


@dataclass
class ReplicaRun:
    code: str
    variant: str
    dates: list[str]
    level: np.ndarray  # replica level, base 100
    published: np.ndarray
    rebalance_dates: list[str]
    baskets: dict[str, list[int]] = field(default_factory=dict)
    weights: dict[str, dict[int, float]] = field(default_factory=dict)  # at each rebalance, percent
    stale: int = 0  # member-days carried on a stale market cap
    dropped: list[tuple[str, str, int, int | None]] = field(default_factory=list)  # (date, symbol, id, rank)
    rank_stamp_offset: int = 1  # which listing each basket was selected from (heft.pairing)
    # for the held names: day indices carried on the last quote, and (date, id) removals under "removed"
    carried_days: dict[int, list[int]] = field(default_factory=dict)
    removed: list[tuple[str, int]] = field(default_factory=list)
    last_quote: dict[int, int] = field(default_factory=dict)  # asset id -> index of its last quoted day


def build(
    conn: sqlite3.Connection,
    code: str,
    variant: str,
    k: int | None = None,
    *,
    supply: str = "live",
    rebalancing: str = "monthly",
    rank_key: str = "cmc_rank",
    ended_series: str = "carried",
) -> ReplicaRun:
    """Rebuild the index from the ranked listings. Rebalance dates are the index's month starts; the basket
    for rebalance R comes from the listing with quote stamp R+k (heft.pairing).

    With supply frozen the basket holds, until the next rebalance, the units it had on the last one
    (market cap / price), and only prices move: L_t = L_R * sum(units_R * price_t) / S_R. Removing an ended
    series takes the name out after its last quoted day and carries the level on with the other names,
    WITHOUT touching their units, so a frozen supply stays frozen at the last rebalance."""
    k = rank_stamp_offset() if k is None else k
    assert variant in VARIANTS
    assert supply in SUPPLY_SETTINGS and rebalancing in REBALANCING_SETTINGS
    assert rank_key in RANK_KEYS and ended_series in ENDED_SERIES_SETTINGS
    dates = [
        r[0]
        for r in conn.execute("SELECT as_of_date FROM index_snapshot WHERE index_code=? ORDER BY 1", (code,))
    ]
    published = np.array(
        [
            r[0]
            for r in conn.execute(
                "SELECT value FROM index_snapshot WHERE index_code=? ORDER BY as_of_date", (code,)
            )
        ]
    )
    di = {d: i for i, d in enumerate(dates)}
    mcap: dict[int, np.ndarray] = {}
    for aid, day, m in conn.execute(
        "SELECT asset_id, as_of_date, market_cap FROM asset_price WHERE market_cap IS NOT NULL"
    ):
        if day in di:
            mcap.setdefault(aid, np.full(len(dates), np.nan))[di[day]] = m
    price: dict[int, np.ndarray] = {}
    if supply == "frozen":
        for aid, day, p in conn.execute(
            "SELECT asset_id, as_of_date, price FROM asset_price WHERE market_cap IS NOT NULL"
        ):
            if day in di and p is not None:
                price.setdefault(aid, np.full(len(dates), np.nan))[di[day]] = p
    moving = mcap if supply == "live" else price  # the daily quantity the level follows
    last_quote = {a: int(np.flatnonzero(~np.isnan(v))[-1]) for a, v in mcap.items()}
    rebal = [d for d in rebalance_dates(conn, code) if d in di]
    if rebalancing == "none":
        rebal = rebal[:1]
    banned = set(OBSERVED_EXCLUSIONS[code]) if variant == "observed" else set()

    out = ReplicaRun(code, variant, dates, np.full(len(dates), np.nan), published, rebal)
    out.rank_stamp_offset = k
    out.last_quote = last_quote
    level = 100.0
    level_base = level
    basket: list[int] = []
    s0 = 1.0
    last: dict[int, float] = {}
    units: dict[int, float] = {}  # per unit of the moving quantity: 1 for market cap, supply for price
    for t, day in enumerate(dates):
        if basket:
            s_t = 0.0
            for a in basket:
                v = moving.get(a, np.array([]))
                cur = v[t] if t < len(v) else np.nan
                if np.isnan(cur):
                    out.stale += 1
                    out.carried_days.setdefault(a, []).append(t)
                    cur = last.get(a, np.nan)
                last[a] = cur
                s_t += cur * units[a]
            level = level_base * s_t / s0
        out.level[t] = level
        if day in rebal:
            # new basket from the ranked listing paired with this rebalance (quote stamp R+k)
            chosen: list[int] = []
            listing = listing_for_rebalance(conn, day, k)
            for row in ranked_candidates(listing, rank_key, banned):
                aid, sym, rank = row["asset_id"], row["symbol"], row["cmc_rank"]
                series = mcap.get(aid)
                if series is None or np.isnan(series[t]):
                    out.dropped.append((day, sym, aid, rank))  # no market cap on the day: cannot be weighted
                    continue
                chosen.append(aid)
                if len(chosen) == TOP_N[code]:
                    break
            basket = chosen
            level_base = level
            caps = {a: float(mcap[a][t]) for a in basket}
            s0 = sum(caps.values())
            if supply == "frozen":
                assert all(price[a][t] > 0 for a in basket), f"no price to fix units with on {day}"
                units = {a: caps[a] / float(price[a][t]) for a in basket}
                last = {a: float(price[a][t]) for a in basket}
            else:
                units = dict.fromkeys(basket, 1.0)
                last = dict(caps)
            out.baskets[day] = list(basket)
            out.weights[day] = {a: 100 * c / s0 for a, c in caps.items()}
        if ended_series == "removed" and t < len(dates) - 1:
            gone = [a for a in basket if last_quote[a] == t]
            if gone:
                out.removed.extend((day, a) for a in gone)
                basket = [a for a in basket if a not in gone]
                level_base = level
                s0 = sum(last[a] * units[a] for a in basket)  # the remaining names keep their units
    return out


def tracking(r: ReplicaRun) -> dict[str, float | str]:
    """Final-level error, level-gap path and daily-return error distribution against the published index."""
    ok = ~np.isnan(r.level)
    lv, pub = r.level[ok], r.published[ok]
    gap = np.log(lv / pub)
    ret = lv[1:] / lv[:-1] - 1
    pret = pub[1:] / pub[:-1] - 1
    err = ret - pret
    worst = int(np.argmax(np.abs(gap)))
    dates = [d for d, k in zip(r.dates, ok, strict=True) if k]
    return {
        "final_level_error_pct": 100 * float(np.exp(gap[-1]) - 1),
        "max_abs_level_gap_pct": 100 * float(np.exp(abs(gap[worst])) - 1),
        "max_gap_date": dates[worst],
        "mean_abs_level_gap_pct": 100 * float(np.mean(np.abs(np.exp(gap) - 1))),
        "mean_abs_daily_error_pp": 100 * float(np.mean(np.abs(err))),
        "median_abs_daily_error_pp": 100 * float(np.median(np.abs(err))),
        "p95_abs_daily_error_pp": 100 * float(np.percentile(np.abs(err), 95)),
        "p99_abs_daily_error_pp": 100 * float(np.percentile(np.abs(err), 99)),
        "max_abs_daily_error_pp": 100 * float(np.max(np.abs(err))),
        "daily_correlation": float(np.corrcoef(ret, pret)[0, 1]),
    }


# ---- export --------------------------------------------------------------------------------------

HIST_EDGES_BP = [0.0, 1.0, 2.0, 3.0, 5.0, 8.0, 12.0, 20.0, 35.0, 60.0]
LEVEL_DIGITS = 6
VARIANT_LABEL = {
    "pure": "The documented rule: top N by rank, minus stablecoins and wrapped tokens",
    "observed": "The documented rule, with LEO and XMR also removed: an observation, not a stated rule",
}


def stats_from_levels(
    dates: list[str], level: np.ndarray, pub: np.ndarray
) -> tuple[ReplicaStats, ReplicaHist, list[float], list[float | None]]:
    gap = np.log(level / pub)
    ret = level[1:] / level[:-1] - 1
    pret = pub[1:] / pub[:-1] - 1
    err = ret - pret
    worst = int(np.argmax(np.abs(gap)))
    ab = np.abs(err)
    counts, _ = np.histogram(1e4 * ab, bins=[*HIST_EDGES_BP, np.inf])
    stats = ReplicaStats(
        final_level_error_pct=100 * float(np.exp(gap[-1]) - 1),
        max_abs_level_gap_pct=100 * float(np.exp(abs(gap[worst])) - 1),
        max_gap_date=dates[worst],
        mean_abs_level_gap_pct=100 * float(np.mean(np.abs(np.exp(gap) - 1))),
        mean_abs_daily_error_pp=100 * float(np.mean(ab)),
        median_abs_daily_error_pp=100 * float(np.median(ab)),
        p95_abs_daily_error_pp=100 * float(np.percentile(ab, 95)),
        p99_abs_daily_error_pp=100 * float(np.percentile(ab, 99)),
        max_abs_daily_error_pp=100 * float(np.max(ab)),
        daily_correlation=float(np.corrcoef(ret, pret)[0, 1]),
    )
    hist = ReplicaHist(edges_bp=HIST_EDGES_BP, counts=[int(c) for c in counts])
    return stats, hist, [100 * float(np.exp(g) - 1) for g in gap], [None, *[1e4 * float(e) for e in err]]


def window_rows(conn: sqlite3.Connection, r: ReplicaRun, level: np.ndarray) -> list[ReplicaWindow]:
    idx = {d: i for i, d in enumerate(r.dates)}
    ends = [idx[d] for d in r.rebalance_dates] + [len(r.dates) - 1]
    out: list[ReplicaWindow] = []
    for k, day in enumerate(r.rebalance_dates):
        a, b = ends[k], ends[k + 1]
        inc = np.log(level[b] / r.published[b]) - np.log(level[a] / r.published[a])
        pub_w = {
            row[0]: row[1]
            for row in conn.execute(
                "SELECT asset_id, weight FROM index_constituent WHERE index_code=? AND as_of_date=?",
                (r.code, day),
            )
        }
        rep_w = r.weights[day]
        ids = set(pub_w) | set(rep_w)
        out.append(
            ReplicaWindow(
                date=day,
                basket=len(rep_w),
                overlap=len(set(rep_w) & set(pub_w)),
                published_n=len(pub_w),
                weight_mismatch_pct=sum(abs(rep_w.get(i, 0.0) - pub_w.get(i, 0.0)) for i in ids) / 2,
                gap_increment_pct=100 * float(inc),
            )
        )
    return out


def skipped_names(conn: sqlite3.Connection, code: str, r: ReplicaRun) -> list[SelectionGap]:
    """Names the rule selected that the replica could not hold (no market cap at the rebalance)."""
    out: list[SelectionGap] = []
    for day, sym, aid, rank in r.dropped:
        w = conn.execute(
            "SELECT weight FROM index_constituent WHERE index_code=? AND as_of_date=? AND asset_id=?",
            (code, day, aid),
        ).fetchone()
        out.append(
            SelectionGap(
                index_code=code,
                date=day,
                symbol=sym,
                asset_id=aid,
                rank=rank,
                reason="no market cap on the day",
                in_published=w is not None,
                published_weight_pct=None if w is None else float(w[0]),
            )
        )
    return out


def compute_replica(conn: sqlite3.Connection) -> Replica:
    from heft.engine import METHOD_VERSION

    conn.row_factory = sqlite3.Row
    k = rank_stamp_offset()
    variants: list[ReplicaVariant] = []
    gaps: list[SelectionGap] = []
    for code, variant in (("cmc100", "pure"), ("cmc20", "pure"), ("cmc20", "observed")):
        r = build(conn, code, variant, k)
        level = np.round(r.level, LEVEL_DIGITS)  # statistics are computed from the exported (rounded) levels
        stats, hist, gap_pct, err_bp = stats_from_levels(r.dates, level, r.published)
        variants.append(
            ReplicaVariant(
                index_code=code,
                variant=variant,
                label=VARIANT_LABEL[variant],
                exclusions=list(OBSERVED_EXCLUSIONS[code].values()) if variant == "observed" else [],
                dates=r.dates,
                level=[float(v) for v in level],
                gap_pct=gap_pct,
                daily_error_bp=err_bp,
                hist=hist,
                stats=stats,
                windows=window_rows(conn, r, level),
            )
        )
        if variant == "pure":
            gaps.extend(skipped_names(conn, code, r))
    comparison: list[ReplicaComparison] = []
    kc = 1 if k == 0 else 0
    for code, variant in (("cmc100", "pure"), ("cmc20", "pure"), ("cmc20", "observed")):
        rc = build(conn, code, variant, kc)
        lvl = np.round(rc.level, LEVEL_DIGITS)
        st, _hist, _gap, _err = stats_from_levels(rc.dates, lvl, rc.published)
        comparison.append(
            ReplicaComparison(
                index_code=code,
                variant=variant,
                rank_stamp_offset=kc,
                level=[float(v) for v in lvl],
                stats=st,
                gaps=skipped_names(conn, code, rc) if variant == "pure" else [],
            )
        )
    ingested = [
        IngestedName(
            asset_id=row[0],
            symbol=row[1],
            rows=row[2],
            first_price_date=row[3],
            last_price_date=row[4],
        )
        for row in conn.execute(
            "SELECT p.asset_id, (SELECT symbol FROM listing_snapshot l WHERE l.asset_id=p.asset_id LIMIT 1),"
            " COUNT(*), MIN(p.as_of_date), MAX(p.as_of_date) FROM asset_price p"
            " WHERE p.asset_id NOT IN (SELECT DISTINCT asset_id FROM index_constituent)"
            " GROUP BY p.asset_id ORDER BY p.asset_id"
        )
    ]
    ref = {
        row[0]: 100 * float(row[1])
        for row in conn.execute(
            "SELECT index_code, cumulative_level_residual FROM reconciliation"
            " WHERE method='mcap_basis_published'"
            " AND as_of_date=(SELECT MAX(as_of_date) FROM reconciliation)"
        )
    }
    counts = [
        r[0]
        for r in conn.execute(
            "SELECT COUNT(*) FROM index_constituent WHERE index_code='cmc100' GROUP BY as_of_date"
        )
    ]
    intraperiod = conn.execute(
        "SELECT COUNT(*) FROM rebalance_event WHERE index_code='cmc100' AND kind='intraperiod'"
    ).fetchone()[0]
    from heft.engine.conformance import selection

    sel = selection(conn, "cmc20", k)
    observed = [
        ObservedExclusion(
            index_code="cmc20", symbol=name, dates_missing=m.dates_missing, dates_total=len(sel.dates)
        )
        for asset_id, name in OBSERVED_EXCLUSIONS["cmc20"].items()
        for m in sel.recurring_misses
        if m.asset_id == asset_id
    ]
    return Replica(
        method_version=METHOD_VERSION,
        variants=variants,
        gaps=gaps,
        ingested_for_replica=ingested,
        published_weights_final_error_pct=ref,
        observed_exclusions=observed,
        rank_stamp_offset=k,
        not_modelled=NotModelled(
            cmc100_intraperiod_changes=int(intraperiod),
            cmc100_short_member_days=sum(1 for n in counts if n < 100),
            cmc100_fewest_members=min(counts),
            days=len(counts),
        ),
        comparison=comparison,
    )
