"""FROZEN legacy pairing, kept only to prove the Phase A refactor inert.

These two functions are verbatim copies of `conformance.selection` and `replica.build` as they were
before the ranking-snapshot offset became an explicit parameter: they take the rebalance dates from the
set of DISTINCT LISTING DATES present and read the listing dated R (that is, quote-stamp offset k=+1).
Under k=+1 the parameterised engine must reproduce them exactly (tests/test_phase_a_inert.py). They are
a reference for equivalence, not code to extend; delete them when the pairing correction (k=0) lands and
the legacy numbers are retired.
"""

from __future__ import annotations

import json
import sqlite3

import numpy as np

from heft.engine.conformance import TOP_N as CONF_TOP_N
from heft.engine.conformance import _selection_summary, is_stablecoin_tag
from heft.engine.replica import (
    OBSERVED_EXCLUSIONS,
    TOP_N,
    VARIANTS,
    ReplicaRun,
    is_excluded_tag,
)
from heft.export_schema import AssetRank, Selection, SelectionDate


def legacy_selection(conn: sqlite3.Connection, code: str) -> Selection:
    n = CONF_TOP_N[code]
    dates: list[SelectionDate] = []
    for (day,) in conn.execute("SELECT DISTINCT as_of_date FROM listing_snapshot ORDER BY 1").fetchall():
        listing = conn.execute(
            "SELECT asset_id, symbol, cmc_rank, tags_json FROM listing_snapshot"
            " WHERE as_of_date=? ORDER BY cmc_rank",
            (day,),
        ).fetchall()
        by_id = {r["asset_id"]: r for r in listing}
        stable = {
            r["asset_id"] for r in listing if any(is_stablecoin_tag(t) for t in json.loads(r["tags_json"]))
        }
        rule = [r["asset_id"] for r in listing if r["asset_id"] not in stable][:n]
        published = {
            r[0]
            for r in conn.execute(
                "SELECT asset_id FROM index_constituent WHERE index_code=? AND as_of_date=?", (code, day)
            )
        }
        rule_set = set(rule)
        symbols = dict(
            conn.execute(
                "SELECT asset_id, symbol FROM index_constituent WHERE index_code=? AND as_of_date=?",
                (code, day),
            )
        )

        def ref(
            a: int, symbols: dict[int, str | None] = symbols, by_id: dict[int, sqlite3.Row] = by_id
        ) -> AssetRank:
            r = by_id.get(a)
            return AssetRank(
                asset_id=a,
                symbol=symbols.get(a) or (None if r is None else r["symbol"]),
                rank=None if r is None else r["cmc_rank"],
            )

        dates.append(
            SelectionDate(
                date=day,
                n_published=len(published),
                n_rule=len(rule_set),
                matched=len(rule_set & published),
                missed=[ref(a) for a in rule if a not in published],
                extra=[ref(a) for a in sorted(published - rule_set)],
                stablecoin_members=[ref(a) for a in sorted(published & stable)],
            )
        )
    return _selection_summary(code, n, dates)


def legacy_build(conn: sqlite3.Connection, code: str, variant: str) -> ReplicaRun:
    assert variant in VARIANTS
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
    listing_dates = [
        r[0] for r in conn.execute("SELECT DISTINCT as_of_date FROM listing_snapshot ORDER BY 1")
    ]
    rebal = [d for d in listing_dates if d in di]
    banned = set(OBSERVED_EXCLUSIONS[code]) if variant == "observed" else set()

    out = ReplicaRun(code, variant, dates, np.full(len(dates), np.nan), published, rebal)
    level = 100.0
    level_base = level
    basket: list[int] = []
    s0 = 1.0
    last: dict[int, float] = {}
    for t, day in enumerate(dates):
        if basket:
            s_t = 0.0
            for a in basket:
                v = mcap.get(a, np.array([]))
                cur = v[t] if t < len(v) else np.nan
                if np.isnan(cur):
                    out.stale += 1
                    cur = last.get(a, np.nan)
                last[a] = cur
                s_t += cur
            level = level_base * s_t / s0
        out.level[t] = level
        if day in rebal:
            # new basket from the ranked listing at this date
            rows = conn.execute(
                "SELECT asset_id, symbol, tags_json, cmc_rank FROM listing_snapshot"
                " WHERE as_of_date=? ORDER BY cmc_rank",
                (day,),
            ).fetchall()
            chosen: list[int] = []
            for aid, sym, tags_json, rank in rows:
                if any(is_excluded_tag(tg) for tg in json.loads(tags_json)) or sym in banned:
                    continue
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
            last = dict(caps)
            out.baskets[day] = list(basket)
            out.weights[day] = {a: 100 * c / s0 for a, c in caps.items()}
    return out
