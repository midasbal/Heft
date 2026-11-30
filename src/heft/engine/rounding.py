"""Rounding limits: how much of the daily residual can the rounding of CoinMarketCap's published values make?

The residual of one day is the rebuilt return minus the published one:

    sum of w_i(t-1)/100 * g_i(t)  -  (V(t)/V(t-1) - 1),        g_i = growth of constituent i's market cap

It rests on three published inputs. The index level V and each weight w are published to two decimals; market
caps carry at least 12 significant figures, so their rounding is ignored. If V and w are their unrounded
values rounded to the nearest 0.01:

  worst case  W + L: every weight off by 0.005 pp with all effects aligned (W = 0.00005 * sum |g_i|), and both
              levels off by 0.005 in the worst directions (L, computed exactly, not linearised)
  typical     the standard deviation if the errors are independent and uniform on those intervals

This bounds rounding of what is published, nothing else: not the timing of snapshots, not any difference
between the market caps CoinMarketCap used and the ones it serves, and not rounding inside its own
calculation. The residual and the constituents used are the engine's own (heft.engine.reconstruct).
"""

from __future__ import annotations

import sqlite3

import numpy as np

from heft.engine.attribution import DISPLAY_WEIGHT_THRESHOLD_PCT
from heft.engine.budget import LAUNCH
from heft.engine.data import Arr, Panel, load_panel
from heft.engine.reconstruct import growth_matrix, reconstruct
from heft.export_schema import (
    Rounding,
    RoundingDay,
    RoundingIndex,
    RoundingMeasures,
    RoundingPrecision,
)

CODES = ("cmc100", "cmc20")
METHOD, EXACT_METHOD = "mcap_basis_published", "mcap_basis_exact"
DECIMALS = 2  # of the index level and of a weight in percent, as written in every archived response
HALF_LEVEL = 0.005  # index points
HALF_WEIGHT_PP = 0.005
# the verdict rule, fixed before any bound was computed. S is the larger of the two shares below
EXPLAINS_SHARE = 0.64
EXPLAINS_WITHIN = 0.99
PARTLY_SHARE = 0.25
NORMAL_MEDIAN = 0.6745  # median |x| of a normal error, in standard deviations
OUTLIER_DAYS = ("2024-03-19", "2024-03-20")


def _r(x: float) -> float:
    return float(f"{x:.10g}")


def _published_to(values: Arr, what: str) -> int:
    """The number of values, after confirming none has more than two decimals."""
    held = values[~np.isnan(values)]
    if not np.allclose(held, np.round(held, DECIMALS), rtol=0, atol=1e-9):
        raise ValueError(
            f"a published {what} has more than {DECIMALS} decimals: "
            "the rounding bound no longer applies as written"
        )
    return int(held.size)


def level_bound(now: float, before: float) -> float:
    """The largest gap between the published daily return and one from any unrounded levels behind it."""
    published = now / before - 1
    highest = (now + HALF_LEVEL) / (before - HALF_LEVEL) - 1
    lowest = (now - HALF_LEVEL) / (before + HALF_LEVEL) - 1
    return max(highest - published, published - lowest)


def level_variance(now: float, before: float) -> float:
    return HALF_LEVEL**2 / 3 * (1 / before**2 + now**2 / before**4)


def verdict(share: float, within_share: float) -> str:
    if share >= EXPLAINS_SHARE and within_share >= EXPLAINS_WITHIN:
        return "explains"
    return "partly" if share >= PARTLY_SHARE else "does_not"


def measure(
    name: str,
    residual: Arr,
    weight_part: Arr,
    level_part: Arr,
    weight_var: Arr,
    level_var: Arr,
) -> RoundingMeasures:
    bound, variance = weight_part + level_part, weight_var + level_var
    size = np.abs(residual)
    mean_square, typical_square = float(np.mean(residual**2)), float(np.mean(variance))
    median_sigma, median_size = float(np.median(np.sqrt(variance))), float(np.median(size))
    rms_share = min(1.0, typical_square / mean_square)
    robust_share = min(1.0, (NORMAL_MEDIAN * median_sigma / median_size) ** 2)
    share, n = max(rms_share, robust_share), len(residual)
    within = int((size <= bound).sum())
    return RoundingMeasures(
        name=name,
        days=n,
        within=within,
        outside=n - within,
        rms_residual_bp=_r(1e4 * mean_square**0.5),
        rms_typical_bp=_r(1e4 * typical_square**0.5),
        rms_share=_r(rms_share),
        median_abs_residual_bp=_r(1e4 * median_size),
        median_typical_bp=_r(1e4 * median_sigma),
        robust_share=_r(robust_share),
        share=_r(share),
        guaranteed_unexplained=_r(float(np.maximum(0, size - bound).sum() / size.sum())),
        rms_left_bp=_r(1e4 * max(0.0, mean_square - typical_square) ** 0.5),
        bound_min_bp=_r(1e4 * float(bound.min())),
        bound_median_bp=_r(1e4 * float(np.median(bound))),
        bound_max_bp=_r(1e4 * float(bound.max())),
        level_bound_median_bp=_r(1e4 * float(np.median(level_part))),
        weight_bound_median_bp=_r(1e4 * float(np.median(weight_part))),
        lag1_residual=_r(float(np.corrcoef(residual[:-1], residual[1:])[0, 1])) if n > 2 else None,
        verdict=verdict(share, within / n),
    )


def compute_index(panel: Panel, code: str, growth: Arr) -> RoundingIndex:
    ix = panel.index[code]
    level = ix.value
    out: dict[str, tuple[list[str], Arr, Arr, Arr, Arr, Arr]] = {}
    tail_abs: list[float] = []
    tail_sq: list[float] = []
    for method, weights in ((METHOD, "published"), (EXACT_METHOD, "exact")):
        run = reconstruct(panel, code, "mcap", weights)  # type: ignore[arg-type]
        days: list[str] = []
        rows: list[tuple[float, float, float, float, float]] = []
        for t in range(1, len(panel.dates)):
            error = run.residual[t]
            if np.isnan(error):
                continue
            used = ix.member[t - 1] & ~np.isnan(growth[t]) & ~np.isnan(panel.mcap[t - 1])
            g = growth[t][used]
            published = weights == "published"  # computed weights carry no publication rounding
            half = HALF_WEIGHT_PP / 100
            days.append(panel.dates[t])
            rows.append(
                (
                    float(error),
                    half * float(np.abs(g).sum()) if published else 0.0,
                    level_bound(level[t], level[t - 1]),
                    half**2 / 3 * float((g**2).sum()) if published else 0.0,
                    level_variance(level[t], level[t - 1]),
                )
            )
            if published:  # the names the export pools: their sums are what a reader cannot rebuild
                pooled = growth[t][used & (np.nan_to_num(ix.weight[t - 1]) < DISPLAY_WEIGHT_THRESHOLD_PCT)]
                tail_abs.append(_r(float(np.abs(pooled).sum())))
                tail_sq.append(_r(float((pooled**2).sum())))
        columns = [np.array(c) for c in zip(*rows, strict=True)]
        out[method] = (days, columns[0], columns[1], columns[2], columns[3], columns[4])

    days, *main = out[METHOD]
    stamps = np.array(days)
    launch = LAUNCH[code]
    subsets = (
        ("all", np.ones(len(days), dtype=bool)),
        ("back_filled", stamps < launch),
        ("live", stamps >= launch),
        ("without_outlier_days", ~np.isin(stamps, OUTLIER_DAYS)),
    )
    residual, weight_part, level_part, weight_var, level_var = main
    bound = weight_part + level_part
    exact_days, *exact = out[EXACT_METHOD]
    return RoundingIndex(
        index_code=code,
        launch_date=launch,
        dates=days,
        bound_bp=[_r(1e4 * float(v)) for v in bound],
        typical_bp=[_r(1e4 * float(v)) for v in np.sqrt(weight_var + level_var)],
        tail_sum_abs_growth=tail_abs,
        tail_sum_sq_growth=tail_sq,
        measures=[measure(name, *(c[mask] for c in main)) for name, mask in subsets if bool(mask.any())],
        outside=[
            RoundingDay(
                date=days[i], residual_bp=_r(1e4 * float(residual[i])), bound_bp=_r(1e4 * float(bound[i]))
            )
            for i in np.flatnonzero(np.abs(residual) > bound)
        ],
        exact_weights=measure("all", *exact),
    )


def compute_rounding(conn: sqlite3.Connection) -> Rounding:
    panel = load_panel(conn)
    growth = growth_matrix(panel, "mcap")
    return Rounding(
        method=METHOD,
        exact_method=EXACT_METHOD,
        half_unit_level=HALF_LEVEL,
        half_unit_weight_pp=HALF_WEIGHT_PP,
        precision=RoundingPrecision(
            decimals=DECIMALS,
            level_values=sum(_published_to(panel.index[c].value, "index level") for c in CODES),
            weight_values=sum(_published_to(panel.index[c].weight, "weight") for c in CODES),
        ),
        indices=[compute_index(panel, code, growth) for code in CODES],
    )
