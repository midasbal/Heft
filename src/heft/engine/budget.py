"""Error-budget export: where the reconstruction's drift and residual come from.

Reads ONLY the derived tables (`reconciliation`, `error_budget_day`, `cmc20_divisor`) plus the
published CMC20 units, so the explorer never recomputes anything.
"""

from __future__ import annotations

import math
import sqlite3

import numpy as np

from heft.engine import METHOD_VERSION
from heft.export_schema import (
    Budget,
    BudgetShares,
    DivisorBudget,
    Inputs,
    RegimeSplit,
    RegimeStats,
)

PRIMARY = "mcap_basis_published"
CODES = ("cmc100", "cmc20")
# Launch dates from CMC's index methodology documents; earlier levels are back-filled "using
# CoinMarketCap data following the Index Methodology".
LAUNCH = {"cmc100": "2024-12-09", "cmc20": "2025-09-01"}
PROFILE_DAYS = 28


def _rows(conn: sqlite3.Connection, code: str) -> list[sqlite3.Row]:
    return conn.execute(
        "SELECT r.as_of_date d, r.published_return p, r.residual res, e.supply_effect s,"
        " e.unpriced_effect u, e.rounding_effect g, e.unexplained x"
        " FROM reconciliation r JOIN error_budget_day e"
        " ON e.index_code=r.index_code AND e.as_of_date=r.as_of_date"
        " WHERE r.index_code=? AND r.method=? ORDER BY r.as_of_date",
        (code, PRIMARY),
    ).fetchall()


def _log_level(returns: np.ndarray) -> float:
    """Log of the chained level for a series of daily returns."""
    return float(np.sum(np.log1p(returns)))


def shares(conn: sqlite3.Connection, code: str) -> BudgetShares:
    rows = _rows(conn, code)
    p = np.array([r["p"] for r in rows])
    s, u, g, x = (np.array([r[k] for r in rows]) for k in ("s", "u", "g", "x"))
    a0 = p - (s + u + g + x)  # price-only return: published minus every accounted effect
    l_price, l_supply = _log_level(a0), _log_level(a0 + s)
    l_unpriced, l_exact = _log_level(a0 + s + u), _log_level(a0 + s + u + g)
    l_pub = _log_level(p)
    total = l_pub - l_price
    return BudgetShares(
        index_code=code,
        total_log_gap=total,
        supply_share=(l_supply - l_price) / total,
        unpriced_share=(l_unpriced - l_supply) / total,
        rounding_share=(l_exact - l_unpriced) / total,
        unexplained_share=(l_pub - l_exact) / total,
        baseline_level_error_pct=100 * (math.exp(l_price - l_pub) - 1),
        level_error_exact_weights_pct=100 * (math.exp(l_exact - l_pub) - 1),
        inputs=Inputs(
            table="error_budget_day",
            index_code=code,
            date_start=rows[0]["d"],
            date_end=rows[-1]["d"],
            rows=len(rows),
            methods=[PRIMARY],
            note="log-level shares; price-only return = published minus the four daily effects",
        ),
    )


def _stats(regime: str, dates: list[str], resid: np.ndarray) -> RegimeStats:
    a = np.abs(resid) * 100
    return RegimeStats(
        regime=regime,
        start_date=dates[0],
        end_date=dates[-1],
        days=len(a),
        mean_abs_daily_error_pp=float(a.mean()),
        median_abs_daily_error_pp=float(np.median(a)),
        p95_abs_daily_error_pp=float(np.percentile(a, 95)),
    )


def regime(conn: sqlite3.Connection, code: str) -> RegimeSplit:
    rows = _rows(conn, code)
    dates = [r["d"] for r in rows]
    resid = np.array([r["res"] for r in rows])
    cut = next(i for i, d in enumerate(dates) if d >= LAUNCH[code])
    back, live = _stats("back-filled", dates[:cut], resid[:cut]), _stats("live", dates[cut:], resid[cut:])
    return RegimeSplit(
        index_code=code,
        launch_date=LAUNCH[code],
        back_filled=back,
        live=live,
        live_over_backfilled=live.mean_abs_daily_error_pp / back.mean_abs_daily_error_pp,
        residual_lag1_autocorrelation=float(np.corrcoef(resid[:-1], resid[1:])[0, 1]),
        residual_std_bp=float(1e4 * resid.std()),
        dates=dates,
        residual_bp=[float(1e4 * v) for v in resid],
        inputs=Inputs(
            table="reconciliation",
            index_code=code,
            date_start=dates[0],
            date_end=dates[-1],
            rows=len(dates),
            methods=[PRIMARY],
            note="residual = rebuilt minus published daily return; split at the launch date",
        ),
    )


def divisor(conn: sqlite3.Connection) -> DivisorBudget:
    rows = conn.execute("SELECT as_of_date d, divisor FROM cmc20_divisor ORDER BY as_of_date").fetchall()
    dates = [r["d"] for r in rows]
    dv = np.array([r["divisor"] for r in rows], dtype=float)
    first = np.array([d.endswith("-01") for d in dates])
    rel = np.full(len(dv), np.nan)
    anchor = dv[0]
    for i in range(len(dates)):
        if first[i]:
            anchor = dv[i]
        rel[i] = 1e4 * (dv[i] / anchor - 1.0)
    step = np.diff(np.log(dv))  # change into day i+1
    f = first[1:]
    by_day: dict[int, list[float]] = {}
    for i, d in enumerate(dates):
        by_day.setdefault(int(d[8:10]), []).append(float(rel[i]))
    changed = conn.execute(
        "SELECT b.as_of_date d, AVG(CASE WHEN ABS(b.units / a.units - 1) > 1e-9 THEN 1.0 ELSE 0.0 END)"
        " FROM index_constituent b JOIN index_constituent a ON a.index_code=b.index_code"
        " AND a.asset_id=b.asset_id AND a.as_of_date=date(b.as_of_date, '-1 day')"
        " WHERE b.index_code='cmc20' AND b.units IS NOT NULL AND a.units IS NOT NULL"
        " GROUP BY b.as_of_date"
    ).fetchall()
    share_first = float(np.mean([r[1] for r in changed if r[0].endswith("-01")]))
    share_other = float(np.mean([r[1] for r in changed if not r[0].endswith("-01")]))
    return DivisorBudget(
        dates=dates,
        divisor=[float(v) for v in dv],
        month_start=[bool(v) for v in first],
        rel_to_month_start_bp=[float(v) for v in rel],
        mean_daily_change_bp_on_first=float(1e4 * step[f].mean()),
        mean_daily_change_bp_other_days=float(1e4 * step[~f].mean()),
        sum_change_pct_on_first=float(100 * step[f].sum()),
        sum_change_pct_other_days=float(100 * step[~f].sum()),
        units_changed_share_on_first=share_first,
        units_changed_share_other_days=share_other,
        month_profile_bp=[
            [float(k), float(np.mean(v))] for k, v in sorted(by_day.items()) if k <= PROFILE_DAYS
        ],
        inputs=Inputs(
            table="cmc20_divisor",
            index_code="cmc20",
            date_start=dates[0],
            date_end=dates[-1],
            rows=len(dates),
            methods=[],
            note="divisor = sum(units x priceUsd) / published level; units from index_constituent",
        ),
    )


def compute_budget(conn: sqlite3.Connection) -> Budget:
    conn.row_factory = sqlite3.Row
    return Budget(
        method_version=METHOD_VERSION,
        shares=[shares(conn, c) for c in CODES],
        regimes=[regime(conn, c) for c in CODES],
        divisor=divisor(conn),
    )
