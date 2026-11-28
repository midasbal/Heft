"""Input ablation: the from-scratch replica with one input switched off (two for buy-and-hold).

Every run is `heft.engine.replica.build` with a switch turned; there is no second replica loop. The
baseline and the k=+1 pairing already exist in replica.json: their levels are taken from there and are
never exported twice.

What this file does NOT compute, on purpose: any share of the fit, any interaction amount, any difference
between runs' statistics, any ordering of runs. The inputs' effects do not add up.

The monthly comparison is the one comparison between two runs that is made: for each complete calendar
month, how far the live-supply and the frozen-supply replica each miss the PUBLISHED index's move.
"""

from __future__ import annotations

import sqlite3

import numpy as np

from heft.engine.replica import LEVEL_DIGITS, TOP_N, ReplicaRun, build
from heft.export_schema import (
    Ablation,
    AblationBasket,
    AblationIndex,
    AblationName,
    AblationReference,
    AblationRun,
    AblationSettings,
    AblationStats,
    BasketDifference,
    EndedSeries,
    MonthlyComparison,
    MonthlyMiss,
    MonthlySummary,
    QuoteGap,
    RankKeyDifference,
    Replica,
)

VARIANT = "pure"  # the documented rule
CODES = ("cmc100", "cmc20")
# run id -> the switches that differ from the replica as published
RUNS: dict[str, dict[str, str]] = {
    "freeze_supply": {"supply": "frozen"},
    "no_rebalancing": {"rebalancing": "none"},
    "buy_and_hold": {"supply": "frozen", "rebalancing": "none"},
    "buy_and_hold_ended_removed": {"supply": "frozen", "rebalancing": "none", "ended_series": "removed"},
    "mcap_rank": {"rank_key": "market_cap"},
}
MONTHLY_DEFINITION = (
    "For each complete calendar month (the 1st to the next 1st), a move is 100 x ln(level at the end / level "
    "at the start). A replica's miss is |its move - the published index's move|. Live supply is the replica "
    "in replica.json; frozen supply is the freeze_supply run. frozen_minus_live_move compares the two "
    "replicas with each other and is not a miss against the published index."
)


def settings(k: int, **changed: str) -> AblationSettings:
    base = {"supply": "live", "rebalancing": "monthly", "rank_key": "cmc_rank", "ended_series": "carried"}
    return AblationSettings(rank_stamp_offset=k, **{**base, **changed})


def stats(dates: list[str], level: np.ndarray, published: np.ndarray) -> AblationStats:
    gap = 100 * (level / published - 1)
    err = (level[1:] / level[:-1] - 1) - (published[1:] / published[:-1] - 1)
    worst = int(np.argmax(np.abs(gap)))
    return AblationStats(
        mean_abs_level_gap_pct=float(np.mean(np.abs(gap))),
        p95_abs_level_gap_pct=float(np.percentile(np.abs(gap), 95)),
        mean_abs_daily_error_pp=100 * float(np.mean(np.abs(err))),
        final_level_error_pct=float(gap[-1]),
        largest_gap_pct=float(gap[worst]),
        largest_gap_date=dates[worst],
    )


def _summary(period: str, months: list[MonthlyMiss]) -> MonthlySummary:
    return MonthlySummary(
        period=period,
        first_month=months[0].month,
        last_month=months[-1].month,
        months=len(months),
        frozen_farther_months=sum(m.frozen_farther for m in months),
        median_live_miss_pct=float(np.median([m.live_miss_pct for m in months])),
        median_frozen_miss_pct=float(np.median([m.frozen_miss_pct for m in months])),
        frozen_behind_live_months=sum(m.frozen_minus_live_move_pct < 0 for m in months),
        median_frozen_minus_live_move_pct=float(np.median([m.frozen_minus_live_move_pct for m in months])),
    )


def monthly_comparison(
    dates: list[str], published: np.ndarray, live: np.ndarray, frozen: np.ndarray
) -> MonthlyComparison:
    firsts = [i for i, d in enumerate(dates) if d.endswith("-01")]  # consecutive firsts bound a whole month
    months: list[MonthlyMiss] = []
    for a, b in zip(firsts, firsts[1:], strict=False):
        pm, lm, fm = (100 * float(np.log(x[b] / x[a])) for x in (published, live, frozen))
        months.append(
            MonthlyMiss(
                month=dates[a][:7],
                start_date=dates[a],
                end_date=dates[b],
                published_move_pct=pm,
                live_miss_pct=abs(lm - pm),
                frozen_miss_pct=abs(fm - pm),
                frozen_farther=abs(fm - pm) > abs(lm - pm),
                frozen_minus_live_move_pct=fm - lm,
            )
        )
    years = sorted({m.month[:4] for m in months})
    return MonthlyComparison(
        definition=MONTHLY_DEFINITION,
        first_month=months[0].month,
        last_month=months[-1].month,
        excluded_partial_month=dates[-1][:7] if firsts[-1] != len(dates) - 1 else None,
        months=months,
        overall=_summary("all", months),
        by_year=[_summary(y, [m for m in months if m.month.startswith(y)]) for y in years],
    )


class _Names:
    def __init__(self, conn: sqlite3.Connection) -> None:
        self.symbol = {r[0]: r[1] for r in conn.execute("SELECT asset_id, symbol FROM listing_snapshot")}
        self.used: set[int] = set()

    def __call__(self, asset_id: int) -> str:
        self.used.add(asset_id)
        return str(self.symbol[asset_id])


def _baskets(r: ReplicaRun, names: _Names) -> list[AblationBasket]:
    out: list[AblationBasket] = []
    for day in r.rebalance_dates:
        held = r.baskets[day]
        skipped = [(sym, aid, rank) for d, sym, aid, rank in r.dropped if d == day]
        for a in held:
            names(a)
        for _, aid, _ in skipped:
            names(aid)
        out.append(
            AblationBasket(
                date=day,
                asset_ids=list(held),
                unpriceable=[AblationName(asset_id=a, symbol=s, cmc_rank=k) for s, a, k in skipped],
                # selection stops at the top N, so each name skipped above that lets one more in at the bottom
                substitute_ids=list(held[len(held) - len(skipped) :]) if skipped else [],
            )
        )
    return out


def _held_days(r: ReplicaRun) -> dict[int, list[int]]:
    """For each name, the day indices on which it was part of the level (the old basket carries a
    rebalance day; a removed name's last day is its last quoted one)."""
    gone = {a: r.dates.index(d) for d, a in r.removed}
    held: dict[int, list[int]] = {}
    basket: list[int] = []
    for t, day in enumerate(r.dates):
        for a in basket:
            if a not in gone or t <= gone[a]:
                held.setdefault(a, []).append(t)
        if day in r.baskets:
            basket = r.baskets[day]
    return held


def _quote_notes(r: ReplicaRun, names: _Names) -> tuple[list[EndedSeries], list[QuoteGap]]:
    ended: list[EndedSeries] = []
    gaps: list[QuoteGap] = []
    removed = {a: d for d, a in r.removed}
    for a in sorted(set(_held_days(r))):
        last = r.last_quote[a]
        carried = r.carried_days.get(a, [])
        interior = [t for t in carried if t < last]
        after = [t for t in carried if t > last]
        if interior:
            gaps.append(QuoteGap(asset_id=a, symbol=names(a), days=len(interior)))
        if after or a in removed:
            ended.append(
                EndedSeries(
                    asset_id=a,
                    symbol=names(a),
                    last_quote_date=r.dates[last],
                    days_carried=len(after),
                    removed_on=removed.get(a),
                )
            )
    return ended, gaps


def _index(conn: sqlite3.Connection, replica: Replica, code: str, names: _Names) -> AblationIndex:
    k = replica.rank_stamp_offset
    shipped = next(v for v in replica.variants if v.index_code == code and v.variant == VARIANT)
    comparison = next(c for c in replica.comparison if c.index_code == code and c.variant == VARIANT)
    # the baseline is re-run only to list its baskets and quote notes, and must reproduce the shipped levels
    base = build(conn, code, VARIANT, k)
    live = np.array(shipped.level)
    if not np.array_equal(np.round(base.level, LEVEL_DIGITS), live):
        raise RuntimeError(f"{code}: the baseline run does not reproduce replica.json")
    dates, published = base.dates, base.published
    span = {"start_date": dates[0], "end_date": dates[-1]}
    base_ended, base_gaps = _quote_notes(base, names)
    references = [
        AblationReference(
            id="baseline",
            settings=settings(k),
            source_file="replica.json",
            source_collection="variants",
            source_variant=VARIANT,
            stats=stats(dates, live, published),
            baskets=_baskets(base, names),
            ended_series=base_ended,
            quote_gaps=base_gaps,
            **span,
        ),
        AblationReference(
            id="pairing_k1",
            settings=settings(comparison.rank_stamp_offset),
            source_file="replica.json",
            source_collection="comparison",
            source_variant=VARIANT,
            stats=stats(dates, np.array(comparison.level), published),
            baskets=None,
            ended_series=None,
            quote_gaps=None,
            **span,
        ),
    ]
    runs: list[AblationRun] = []
    levels: dict[str, np.ndarray] = {}
    for run_id, changed in RUNS.items():
        r = build(conn, code, VARIANT, k, **changed)
        levels[run_id] = np.round(r.level, LEVEL_DIGITS)  # statistics come from the exported (rounded) levels
        assert all(len(b) == TOP_N[code] for b in r.baskets.values()), f"{code} {run_id}: short basket"
        ended, gaps = _quote_notes(r, names)
        runs.append(
            AblationRun(
                id=run_id,
                settings=settings(k, **changed),
                level=[float(v) for v in levels[run_id]],
                stats=stats(dates, levels[run_id], published),
                baskets=_baskets(r, names),
                ended_series=ended,
                quote_gaps=gaps,
                **span,
            )
        )
    ranked = next(x for x in runs if x.id == "mcap_rank")
    base_baskets = references[0].baskets
    assert base_baskets is not None
    differing = [
        BasketDifference(
            date=mine.date,
            only_in_run=sorted(set(mine.asset_ids) - set(ref.asset_ids)),
            only_in_baseline=sorted(set(ref.asset_ids) - set(mine.asset_ids)),
        )
        for mine, ref in zip(ranked.baskets, base_baskets, strict=True)
        if set(mine.asset_ids) != set(ref.asset_ids)
    ]
    return AblationIndex(
        index_code=code,
        dates=dates,
        references=references,
        runs=runs,
        rank_key_difference=RankKeyDifference(
            run_id="mcap_rank", rebalances=len(base_baskets), differing=differing
        ),
        monthly=monthly_comparison(dates, published, live, levels["freeze_supply"]),
        **span,
    )


def compute_ablation(conn: sqlite3.Connection, replica: Replica) -> Ablation:
    """`replica` is the object being exported as replica.json, so the references cannot drift from it."""
    from heft.engine import METHOD_VERSION

    conn.row_factory = sqlite3.Row
    names = _Names(conn)
    indices = [_index(conn, replica, code, names) for code in CODES]
    return Ablation(
        method_version=METHOD_VERSION,
        variant=VARIANT,
        start_date=min(i.start_date for i in indices),
        end_date=max(i.end_date for i in indices),
        assets={str(a): str(names.symbol[a]) for a in sorted(names.used)},
        indices=indices,
    )
