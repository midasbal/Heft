"""Selection boundaries: how far from the cutoff the names sit on which a rule and the published index differ.

At each rebalance a "miss" is a name in exactly one of the rule's selection and the published membership.
Its rank distance is counted in places from the cut in the eligible ranking (the listing in rank order
without excluded names): the last name taken and the first name beyond the cutoff are both 1 away. A miss is
a boundary miss if it is no more than a tenth of the index size away (10 for CMC100, 2 for CMC20).

"Closer than chance" is judged against every name that could have been a miss of the same direction: all
names the rule took (for a name it took and the index leaves out), or all eligible names it did not take (for
a published member it left out).

Two selection rules are measured: the replica's (`replica.build`, which also skips names with no market cap)
and the rule audit behind the conformance matrix (`conformance.selection`, which drops stablecoin tags only).
The replica's documented rule decides the verdict. No selection is changed: the engine's own code selects.
"""

from __future__ import annotations

import json
import sqlite3
from collections import Counter, defaultdict
from collections.abc import Callable
from statistics import mean, median

from heft.engine import replica
from heft.engine.conformance import is_stablecoin_tag, selection
from heft.export_schema import (
    Boundaries,
    BoundaryBand,
    BoundaryBin,
    BoundaryDate,
    BoundaryMiss,
    BoundarySet,
    BoundarySummary,
    SelectionDate,
)
from heft.pairing import listing_for_rebalance, rank_stamp_offset, rebalance_dates

CODES = ("cmc100", "cmc20")
# places from the cut: the deciding band (a tenth of the index size) first, then the two sensitivity bands
BANDS: dict[str, tuple[int, int, int]] = {"cmc100": (10, 5, 20), "cmc20": (2, 1, 4)}
SUPPORTED_SHARE = 0.9
PARTLY_SHARE = 0.5
SETS: tuple[tuple[str, str, str], ...] = (  # (index, rule, variant)
    ("cmc100", "replica", "pure"),
    ("cmc20", "replica", "pure"),
    ("cmc20", "replica", "observed"),
    ("cmc100", "audit", "pure"),
    ("cmc20", "audit", "pure"),
)
DIRECTIONS = ("published_only", "replica_only")  # in the published index only / in the rule's selection only


def _r(x: float | None) -> float | None:
    return None if x is None else float(f"{x:.10g}")


def distance(position: int, cutoff: int) -> int:
    return cutoff - position + 1 if position <= cutoff else position - cutoff


def pool(direction: str, cutoff: int, eligible: int, not_taken: list[int]) -> list[int]:
    """The distances of every name that could have been a miss of this direction at one rebalance."""
    skipped = set(not_taken)
    if direction == "replica_only":
        return [distance(e, cutoff) for e in range(1, cutoff + 1) if e not in skipped]
    return [distance(e, cutoff) for e in [*not_taken, *range(cutoff + 1, eligible + 1)]]


def bins(code: str) -> list[tuple[str, int, int | None]]:
    w = BANDS[code][0]
    return [
        (f"1 to {w}", 1, w),
        (f"{w + 1} to {2 * w}", w + 1, 2 * w),
        (f"{2 * w + 1} to {5 * w}", 2 * w + 1, 5 * w),
        (f"over {5 * w}", 5 * w + 1, None),
    ]


def verdict(share: float, chance: float) -> str:
    if share <= chance or share < PARTLY_SHARE:
        return "not_supported"
    return "supported" if share >= SUPPORTED_SHARE else "partly_supported"


def _band(code: str, w: int, misses: list[BoundaryMiss], dates: dict[str, BoundaryDate]) -> BoundaryBand:
    within = sum(m.distance is not None and m.distance <= w for m in misses)
    chances = []
    for m in misses:
        d = dates[m.date]
        names = pool(m.direction, d.cutoff_position, d.eligible, d.not_taken)
        chances.append(sum(x <= w for x in names) / len(names))
    n = len(misses)
    return BoundaryBand(
        band=w,
        misses=n,
        within=within,
        share=_r(within / n) if n else None,
        chance_share=_r(mean(chances)) if n else None,
    )


def summarise(
    code: str, misses: list[BoundaryMiss], dates: dict[str, BoundaryDate], monthly: set[str]
) -> BoundarySummary:
    w = BANDS[code][0]
    bands = [_band(code, b, misses, dates) for b in BANDS[code]]
    ranked = [m for m in misses if m.distance is not None]
    percentiles = []
    for m in ranked:
        d = dates[m.date]
        names = pool(m.direction, d.cutoff_position, d.eligible, d.not_taken)
        mine = m.distance or 0
        percentiles.append((sum(x < mine for x in names) + 0.5 * sum(x == mine for x in names)) / len(names))
    by_asset: dict[int, list[bool]] = defaultdict(list)
    for m in misses:
        by_asset[m.asset_id].append(m.inside)
    counts = Counter(m.asset_id for m in misses)
    top = min(counts, key=lambda a: (-counts[a], a)) if counts else None
    rest = [m for m in misses if m.asset_id != top]
    histogram = [
        BoundaryBin(
            label=label,
            low=lo,
            high=hi,
            count=sum(lo <= (m.distance or 0) and (hi is None or (m.distance or 0) <= hi) for m in ranked),
        )
        for label, lo, hi in bins(code)
    ]
    main = bands[0]
    return BoundarySummary(
        bands=bands,
        by_direction={d: _band(code, w, [m for m in misses if m.direction == d], dates) for d in DIRECTIONS},
        monthly_events=_band(code, w, [m for m in misses if m.date in monthly], dates),
        unranked=len(misses) - len(ranked),
        median_distance=_r(median(m.distance or 0 for m in ranked)) if ranked else None,
        max_distance=max((m.distance or 0 for m in ranked), default=None),
        median_percentile=_r(median(percentiles)) if percentiles else None,
        histogram=histogram,
        distinct_assets=len(by_asset),
        distinct_assets_all_inside=sum(all(v) for v in by_asset.values()),
        most_frequent_asset_id=top,
        without_most_frequent_misses=len(rest),
        without_most_frequent_within=sum(m.inside for m in rest),
        verdict=verdict(main.share or 0.0, main.chance_share or 0.0),
    )


def _excluding(rule: str) -> Callable[[str], bool]:
    return replica.is_excluded_tag if rule == "replica" else is_stablecoin_tag


def tag_changed_assets(conn: sqlite3.Connection) -> list[int]:
    """Assets whose excluded-tag status differs between stored listings."""
    status: dict[int, set[bool]] = defaultdict(set)
    for aid, tags in conn.execute("SELECT asset_id, tags_json FROM listing_snapshot"):
        status[aid].add(any(replica.is_excluded_tag(t) for t in json.loads(tags)))
    return sorted(a for a, s in status.items() if len(s) > 1)


def _one_date(
    conn: sqlite3.Connection,
    code: str,
    rule: str,
    day: str,
    k: int,
    taken: list[int],
    taken_later: list[int],
    unpriced: set[int],
    changed: set[int],
) -> tuple[BoundaryDate, list[BoundaryMiss]]:
    n = replica.TOP_N[code]
    listing = listing_for_rebalance(conn, day, k)
    by_id = {r["asset_id"]: r for r in listing}
    excluded = _excluding(rule)

    def barred(row: sqlite3.Row) -> bool:
        return any(excluded(t) for t in json.loads(row["tags_json"]))

    eligible = (
        [r["asset_id"] for r in replica.ranked_candidates(listing, "cmc_rank", set())]
        if rule == "replica"
        else [r["asset_id"] for r in listing if not barred(r)]
    )
    position = {a: i + 1 for i, a in enumerate(eligible)}
    chosen = set(taken)
    cut_asset = max(taken, key=lambda a: position[a])
    cutoff = position[cut_asset]
    cut_cap = by_id[cut_asset]["market_cap"]
    published = dict(
        conn.execute(
            "SELECT asset_id, symbol FROM index_constituent WHERE index_code=? AND as_of_date=?", (code, day)
        )
    )
    meta = BoundaryDate(
        date=day,
        n_published=len(published),
        eligible=len(eligible),
        cutoff_position=cutoff,
        cutoff_asset_id=cut_asset,
        cutoff_market_cap=_r(cut_cap),
        not_taken=[p for p in range(1, cutoff + 1) if eligible[p - 1] not in chosen],
    )
    out: list[BoundaryMiss] = []
    for direction, ids in (
        ("published_only", sorted(set(published) - chosen)),
        ("replica_only", [a for a in taken if a not in published]),
    ):
        for a in ids:
            row = by_id.get(a)
            e = position.get(a)
            d = None if e is None else distance(e, cutoff)
            cap = None if row is None else row["market_cap"]
            symbol = published.get(a) or (None if row is None else row["symbol"])
            if direction == "published_only" and row is not None and barred(row):
                reason = "excluded_tag"
            elif row is None:
                reason = "listing_gap"
            elif rule == "replica" and (
                (direction == "published_only" and a in unpriced)
                or (direction == "replica_only" and unpriced and (e or 0) > n)
            ):
                reason = "no_market_cap"
            elif a in changed:
                reason = "tag_change"
            elif direction == "replica_only" and len(published) < n:
                reason = "short_published_basket"
            elif direction == "replica_only" and a in replica.OBSERVED_EXCLUSIONS[code]:
                reason = "observed_exclusion"  # section 06: an observation, not a rule CoinMarketCap states
            else:
                reason = "unexplained"
            later = (
                (a in published and a not in set(taken_later))
                if direction == "published_only"
                else (a in set(taken_later) and a not in published)
            )
            out.append(
                BoundaryMiss(
                    date=day,
                    asset_id=a,
                    symbol=symbol,
                    direction=direction,
                    listing_rank=None if row is None else row["cmc_rank"],
                    position=e,
                    market_cap=_r(cap),
                    distance=d,
                    cap_ratio=None if cap is None or not cut_cap else _r(cap / cut_cap),
                    inside=d is not None and d <= BANDS[code][0],
                    reason=reason,
                    also_a_miss_a_day_later=later,
                )
            )
    return meta, out


def _audit_taken(by_date: SelectionDate, published: set[int], listing: list[sqlite3.Row]) -> list[int]:
    """The audit rule's selection, in rank order: the first names without a stablecoin tag."""
    names = [
        r["asset_id"] for r in listing if not any(is_stablecoin_tag(t) for t in json.loads(r["tags_json"]))
    ][: by_date.n_rule]
    assert {m.asset_id for m in by_date.missed} == set(names) - published
    return names


def compute_set(
    conn: sqlite3.Connection, code: str, rule: str, variant: str, changed: set[int], monthly: set[str]
) -> BoundarySet:
    conn.row_factory = sqlite3.Row
    k = rank_stamp_offset()
    later_k = 1 if k == 0 else 0
    days: list[str]
    taken: dict[str, list[int]] = {}
    taken_later: dict[str, list[int]] = {}
    unpriced: dict[str, set[int]] = defaultdict(set)
    if rule == "replica":
        run = replica.build(conn, code, variant, k)
        other = replica.build(conn, code, variant, later_k)
        days, taken, taken_later = run.rebalance_dates, run.baskets, other.baskets
        for day, _symbol, aid, _rank in run.dropped:
            unpriced[day].add(aid)
    else:
        days = rebalance_dates(conn, code)
        for target, offset in ((taken, k), (taken_later, later_k)):
            for by_date in selection(conn, code, offset).dates:
                published = {
                    r[0]
                    for r in conn.execute(
                        "SELECT asset_id FROM index_constituent WHERE index_code=? AND as_of_date=?",
                        (code, by_date.date),
                    )
                }
                target[by_date.date] = _audit_taken(
                    by_date, published, listing_for_rebalance(conn, by_date.date, offset)
                )
    dates: list[BoundaryDate] = []
    misses: list[BoundaryMiss] = []
    for day in days:
        meta, found = _one_date(
            conn, code, rule, day, k, taken[day], taken_later[day], unpriced[day], changed
        )
        dates.append(meta)
        misses.extend(found)
    return BoundarySet(
        index_code=code,
        rule=rule,
        variant=variant,
        dates=dates,
        misses=misses,
        summary=summarise(code, misses, {d.date: d for d in dates}, monthly),
    )


def compute_boundaries(conn: sqlite3.Connection) -> Boundaries:
    conn.row_factory = sqlite3.Row
    k = rank_stamp_offset()
    changed = tag_changed_assets(conn)
    monthly: dict[str, set[str]] = {
        code: {
            r[0]
            for r in conn.execute(
                "SELECT effective_date FROM rebalance_event WHERE index_code=? AND kind='monthly'", (code,)
            )
        }
        for code in CODES
    }
    return Boundaries(
        rank_stamp_offset=k,
        comparison_offset=1 if k == 0 else 0,
        tag_changed_asset_ids=changed,
        sets=[
            compute_set(conn, code, rule, variant, set(changed), monthly[code])
            for code, rule, variant in SETS
        ],
    )
