"""Headline numbers, computed ONLY from the derived tables, each with its recorded inputs.

Nothing the interface shows as a headline is typed by hand: it is a field of headlines.json.
"""

from __future__ import annotations

import sqlite3
from datetime import date, timedelta

import numpy as np

from heft.engine import METHOD_VERSION
from heft.export_schema import (
    Decomposition,
    EventRef,
    EventSummary,
    Headlines,
    Inputs,
    RebalanceHeadline,
    ReconciliationHeadline,
    SupplyTailwind,
)

CODES = ("cmc100", "cmc20")
PRICE = "price_basis_published"
PRIMARY = "mcap_basis_published"
TOP_EVENTS = 10
# (index, day, CoinMarketCap asset id). By id, never by ticker: CoinMarketCap can rename an asset on every
# past date (11419 has been TON and GRAM), and a lookup by name would then drop the event without saying so.
FEATURED = [("cmc100", "2024-05-30", 11419)]


def _col(conn: sqlite3.Connection, code: str, method: str) -> tuple[list[str], np.ndarray]:
    rows = conn.execute(
        "SELECT as_of_date, reconstructed_return FROM reconciliation"
        " WHERE index_code=? AND method=? ORDER BY as_of_date",
        (code, method),
    ).fetchall()
    return [r[0] for r in rows], np.array([np.nan if r[1] is None else r[1] for r in rows])


def _value(conn: sqlite3.Connection, code: str, day: str) -> float:
    return float(
        conn.execute(
            "SELECT value FROM index_snapshot WHERE index_code=? AND as_of_date=?", (code, day)
        ).fetchone()[0]
    )


def windows(first: str, last: str) -> dict[str, tuple[str, str]]:
    end = date.fromisoformat(last)
    return {
        "full": (first, last),
        "last_12m": ((end - timedelta(days=365)).isoformat(), last),
        "2024": ("2024-01-01", "2024-12-31"),
        "2025": ("2024-12-31", "2025-12-31"),
        "ytd_2026": ("2025-12-31", last),
    }


def decompose(conn: sqlite3.Connection, code: str, window: str, start: str, end: str) -> Decomposition:
    dates, price = _col(conn, code, PRICE)
    _, plus = _col(conn, code, PRIMARY)
    idx = [i for i, d in enumerate(dates) if start < d <= end]
    p_chain = float(np.prod(1.0 + price[idx]) - 1.0)
    s_chain = float(np.prod(1.0 + plus[idx]) - 1.0)
    v0, v1 = _value(conn, code, start), _value(conn, code, end)
    published = v1 / v0 - 1.0
    supply_pts = 100.0 * (s_chain - p_chain)
    return Decomposition(
        index_code=code,
        window=window,
        start_date=start,
        end_date=end,
        start_value=v0,
        end_value=v1,
        published_return_pct=100.0 * published,
        price_only_return_pct=100.0 * p_chain,
        supply_points=supply_pts,
        residual_points=100.0 * published - 100.0 * p_chain - supply_pts,
        price_only_end_level=v0 * (1.0 + p_chain),
        inputs=Inputs(
            table="reconciliation",
            index_code=code,
            date_start=start,
            date_end=end,
            rows=len(idx),
            methods=[PRICE, PRIMARY],
            note="returns chained over (start, end]; values from index_snapshot",
        ),
    )


def _event_ref(r: sqlite3.Row) -> EventRef:
    return EventRef(
        index_code=r["index_code"],
        as_of_date=r["as_of_date"],
        asset_id=r["asset_id"],
        symbol=r["symbol"],
        prior_weight_pct=r["prior_weight"],
        supply_change_pct=100.0 * r["supply_change"],
        modelled_bp=r["modelled_bp"],
        observed_gap_bp=r["observed_gap_bp"],
        reverses_within_14d=bool(r["reverses_within_14d"]),
    )


def compute_headlines(conn: sqlite3.Connection) -> Headlines:
    conn.row_factory = sqlite3.Row
    first, last = conn.execute("SELECT MIN(as_of_date), MAX(as_of_date) FROM index_snapshot").fetchone()[:2]
    wins = windows(first, last)
    decomps, recs, tails, summaries, rebs = [], [], [], [], []
    for code in CODES:
        for name, (s, e) in wins.items():
            decomps.append(decompose(conn, code, name, s, e))
        dates, plus = _col(conn, code, PRIMARY)
        err = np.array(
            [
                r[0]
                for r in conn.execute(
                    "SELECT residual FROM reconciliation WHERE index_code=? AND method=? ORDER BY as_of_date",
                    (code, PRIMARY),
                )
            ]
        )
        pub = np.array(
            [
                r[0]
                for r in conn.execute(
                    "SELECT published_return FROM reconciliation WHERE index_code=? AND method=?"
                    " ORDER BY as_of_date",
                    (code, PRIMARY),
                )
            ]
        )
        cum = np.array(
            [
                r[0]
                for r in conn.execute(
                    "SELECT cumulative_level_residual FROM reconciliation WHERE index_code=?"
                    " AND method=? ORDER BY as_of_date",
                    (code, PRIMARY),
                )
            ]
        )
        price_final = conn.execute(
            "SELECT cumulative_level_residual FROM reconciliation WHERE index_code=? AND method=?"
            " ORDER BY as_of_date DESC LIMIT 1",
            (code, PRICE),
        ).fetchone()[0]
        recs.append(
            ReconciliationHeadline(
                index_code=code,
                days=len(err),
                mean_abs_daily_error_pp=float(100 * np.mean(np.abs(err))),
                median_abs_daily_error_pp=float(100 * np.median(np.abs(err))),
                p95_abs_daily_error_pp=float(100 * np.percentile(np.abs(err), 95)),
                max_abs_daily_error_pp=float(100 * np.max(np.abs(err))),
                correlation=float(np.corrcoef(plus, pub)[0, 1]),
                final_level_error_pct=float(100 * cum[-1]),
                price_only_final_level_error_pct=float(100 * price_final),
                cumulative_level_residual_min_pct=float(100 * np.min(cum)),
                cumulative_level_residual_max_pct=float(100 * np.max(cum)),
                inputs=Inputs(
                    table="reconciliation",
                    index_code=code,
                    date_start=dates[0],
                    date_end=dates[-1],
                    rows=len(err),
                    methods=[PRIMARY, PRICE],
                    note=None,
                ),
            )
        )
        eff = np.array(
            [
                r[0]
                for r in conn.execute(
                    "SELECT supply_effect FROM error_budget_day WHERE index_code=?"
                    " AND supply_effect IS NOT NULL ORDER BY as_of_date",
                    (code,),
                )
            ]
        )
        mean = float(np.mean(eff))
        tails.append(
            SupplyTailwind(
                index_code=code,
                mean_daily_bp=1e4 * mean,
                annualised_pct=100.0 * ((1.0 + mean) ** 365 - 1.0),
                inputs=Inputs(
                    table="error_budget_day",
                    index_code=code,
                    date_start=dates[0],
                    date_end=dates[-1],
                    rows=len(eff),
                    methods=[PRIMARY],
                    note="supply_effect = with-supply return minus price-only return, per day",
                ),
            )
        )
        n, nd, rev = conn.execute(
            "SELECT COUNT(*), COUNT(DISTINCT as_of_date), SUM(reverses_within_14d)"
            " FROM supply_event WHERE index_code=?",
            (code,),
        ).fetchone()
        by_asset = [
            [r[0] or str(r[3]), r[1], float(r[2])]
            for r in conn.execute(
                "SELECT symbol, COUNT(*), SUM(ABS(modelled_bp)), asset_id FROM supply_event"
                " WHERE index_code=? GROUP BY asset_id ORDER BY COUNT(*) DESC, 3 DESC LIMIT 6",
                (code,),
            )
        ]
        summaries.append(
            EventSummary(
                index_code=code,
                events=n,
                days=nd,
                reversing=int(rev or 0),
                by_asset=by_asset,
                inputs=Inputs(
                    table="supply_event",
                    index_code=code,
                    date_start=first,
                    date_end=last,
                    rows=n,
                    methods=[],
                    note="events: |prior weight x supply change| >= 5 bp",
                ),
            )
        )
        r = conn.execute(
            "SELECT COUNT(*), AVG(ABS(effect_bp)), MAX(ABS(effect_bp)), AVG(turnover_weight_pct)"
            " FROM rebalance_event WHERE index_code=? AND kind='monthly'",
            (code,),
        ).fetchone()
        effs = sorted(
            abs(x[0])
            for x in conn.execute(
                "SELECT effect_bp FROM rebalance_event WHERE index_code=? AND kind='monthly'",
                (code,),
            )
        )
        worst = conn.execute(
            "SELECT effective_date FROM rebalance_event WHERE index_code=? AND kind='monthly'"
            " ORDER BY ABS(effect_bp) DESC LIMIT 1",
            (code,),
        ).fetchone()[0]
        rebs.append(
            RebalanceHeadline(
                index_code=code,
                monthly_rebalances=r[0],
                mean_abs_effect_bp=r[1],
                median_abs_effect_bp=float(np.median(effs)),
                max_abs_effect_bp=r[2],
                max_effect_date=worst,
                mean_turnover_weight_pct=r[3],
                inputs=Inputs(
                    table="rebalance_event",
                    index_code=code,
                    date_start=first,
                    date_end=last,
                    rows=r[0],
                    methods=[],
                    note="frozen-membership counterfactual, exact weights",
                ),
            )
        )
    top = [
        _event_ref(r)
        for r in conn.execute(
            "SELECT * FROM supply_event ORDER BY ABS(modelled_bp) DESC LIMIT ?", (TOP_EVENTS,)
        )
    ]
    featured = []
    for code, day, asset_id in FEATURED:
        row = conn.execute(
            "SELECT * FROM supply_event WHERE index_code=? AND as_of_date=? AND asset_id=?",
            (code, day, asset_id),
        ).fetchone()
        if row is not None:
            featured.append(_event_ref(row))
    return Headlines(
        method_version=METHOD_VERSION,
        decompositions=decomps,
        reconciliation=recs,
        supply_tailwind=tails,
        top_supply_events=top,
        featured_events=featured,
        event_summaries=summaries,
        rebalance=rebs,
    )
