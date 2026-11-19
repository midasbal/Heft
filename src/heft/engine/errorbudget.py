"""Error budget: decompose reconstruction residuals into candidate causes.

Ordered steps (all against the published daily return p):

  a0  price-basis return, published weights, priced constituents only   (baseline)
  a1  market-cap-basis return, published weights                        (+ supply growth)
  a1u a1 plus an estimate for constituents with no data                 (+ unpriced weight)
  a2  market-cap-basis return, exact (unrounded) market-cap weights     (+ weight rounding)
  p   published                                                          (unexplained = p - a2)

Each effect is a difference of consecutive steps, so effects sum to p - a0 exactly.
Level-drift shares are computed in log terms for the same reason.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from heft.engine.data import Arr, Panel
from heft.engine.reconstruct import growth_matrix, reconstruct


@dataclass(frozen=True)
class Budget:
    code: str
    published: Arr
    a0: Arr
    a1: Arr
    a1u: Arr
    a2: Arr
    unpriced_weight: Arr
    published_value: Arr

    @property
    def supply_effect(self) -> Arr:
        return self.a1 - self.a0

    @property
    def unpriced_effect(self) -> Arr:
        return self.a1u - self.a1

    @property
    def rounding_effect(self) -> Arr:
        return self.a2 - self.a1u

    @property
    def unexplained(self) -> Arr:
        return self.published - self.a2


def budget(panel: Panel, code: str) -> Budget:
    r0 = reconstruct(panel, code, "price", "published")
    r1 = reconstruct(panel, code, "mcap", "published")
    r2 = reconstruct(panel, code, "mcap", "exact")
    with np.errstate(divide="ignore", invalid="ignore"):
        est = np.where(
            r1.priced_weight > 0,
            r1.unpriced_weight * r1.reconstructed_return / r1.priced_weight,
            0.0,
        )
    a1u = r1.reconstructed_return + np.nan_to_num(est)
    return Budget(
        code=code,
        published=r1.published_return,
        a0=r0.reconstructed_return,
        a1=r1.reconstructed_return,
        a1u=a1u,
        a2=r2.reconstructed_return,
        unpriced_weight=r1.unpriced_weight,
        published_value=r1.published_value,
    )


def _chain_log(returns: Arr) -> float:
    return float(np.sum(np.log1p(np.nan_to_num(returns[1:]))))


def level_budget(b: Budget) -> dict[str, float]:
    """Decompose the log gap between the published level and the baseline reconstruction."""
    pub = _chain_log(b.published)
    l0, l1, l1u, l2 = (_chain_log(x) for x in (b.a0, b.a1, b.a1u, b.a2))
    total = pub - l0
    parts = {
        "supply_growth": l1 - l0,
        "unpriced_weight": l1u - l1,
        "weight_rounding": l2 - l1u,
        "unexplained": pub - l2,
    }
    out = {"total_log_gap": total, **{f"{k}_log": v for k, v in parts.items()}}
    for k, v in parts.items():
        out[f"{k}_share"] = v / total if total else float("nan")
    out["baseline_level_err_pct"] = 100 * (np.exp(l0 - pub) - 1)
    out["final_level_err_pct"] = 100 * (np.exp(l2 - pub) - 1)
    return out


def supply_neutralization_sweep(
    panel: Panel, code: str, thresholds: list[float]
) -> list[dict[str, float]]:
    """Hypothesis: the divisor neutralises *large* supply changes ("significant events").

    For each threshold, supply growth with |change| above it is excluded (treated as divisor-
    adjusted); smaller changes flow through into the index.
    """
    gp = growth_matrix(panel, "price")
    s = np.full(panel.supply.shape, np.nan)
    with np.errstate(divide="ignore", invalid="ignore"):
        s[1:] = panel.supply[1:] / panel.supply[:-1] - 1.0
    s[~np.isfinite(s)] = 0.0
    rows = []
    for th in thresholds:
        s_eff = np.where(np.abs(s) <= th, s, 0.0)
        g = (1.0 + gp) * (1.0 + s_eff) - 1.0
        r = reconstruct(panel, code, growth=g)
        err = r.residual[1:]
        ok = ~np.isnan(err)
        lvl = r.level()
        rows.append(
            {
                "threshold": th,
                "mean_abs_err_pp": float(100 * np.mean(np.abs(err[ok]))),
                "mean_signed_err_pp": float(100 * np.mean(err[ok])),
                "final_level_err_pct": float(100 * (lvl[-1] / r.published_value[-1] - 1)),
            }
        )
    return rows


def cmc20_price_basis(panel: Panel) -> dict[str, float]:
    """CMC20 publishes the price it used (priceUsd). Compare with our quote price (00:00 UTC)."""
    ix = panel.index["cmc20"]
    pu = ix.price_usd
    ok = ~np.isnan(pu) & ~np.isnan(panel.price)
    with np.errstate(divide="ignore", invalid="ignore"):
        rel = (panel.price[ok] - pu[ok]) / pu[ok]
    rel = rel[np.isfinite(rel)]
    bp = 1e4 * rel
    return {
        "pairs": float(len(bp)),
        "median_abs_bp": float(np.median(np.abs(bp))),
        "p95_abs_bp": float(np.percentile(np.abs(bp), 95)),
        "p99_abs_bp": float(np.percentile(np.abs(bp), 99)),
        "max_abs_bp": float(np.max(np.abs(bp))),
        "mean_signed_bp": float(np.mean(bp)),
        "share_within_1bp": float(np.mean(np.abs(bp) <= 1.0)),
    }


def cmc20_divisor(panel: Panel) -> dict[str, Arr]:
    """Solve D_t = sum(units * priceUsd) / value, and rebuild the level from OUR prices."""
    ix = panel.index["cmc20"]
    with np.errstate(invalid="ignore", divide="ignore"):
        num_pub = np.nansum(ix.units * ix.price_usd, axis=1)
        divisor = num_pub / ix.value
        num_ours = np.nansum(np.where(ix.member, ix.units * panel.price, np.nan), axis=1)
        level_ours = num_ours / divisor
        rel = level_ours / ix.value - 1.0
    return {"divisor": divisor, "level_ours": level_ours, "rel_err": rel}
