"""Per-constituent attribution of the reconstructed daily index return."""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from numpy.typing import NDArray

from heft.engine.data import Arr, Panel
from heft.engine.reconstruct import Recon, growth_matrix

# Published weights carry 2 decimals (percent), so every weight has a rounding error of up to
# +-0.005 percentage points. Below this weight that error exceeds 10% of the weight itself,
# so per-constituent attribution is shown only at or above it (the rest is pooled as "tail").
DISPLAY_WEIGHT_THRESHOLD_PCT = 0.05


@dataclass(frozen=True)
class Attribution:
    code: str
    used: NDArray[np.bool_]  # (D, A) constituent had a prior weight and usable growth
    prior_weight: Arr  # (D, A) percent at t-1
    growth: Arr  # (D, A) asset market-cap growth t-1 -> t
    contribution: Arr  # (D, A) prior_weight/100 * growth
    relative: Arr  # (D, A) prior_weight/100 * (growth - reconstructed return)
    price_return: Arr  # (D, A) price growth t-1 -> t
    supply_change: Arr  # (D, A) circulating-supply growth t-1 -> t
    price_contribution: Arr  # (D, A) prior_weight/100 * price_return
    supply_contribution: Arr  # (D, A) contribution - price_contribution


def attribute(panel: Panel, code: str, recon: Recon) -> Attribution:
    ix = panel.index[code]
    g = growth_matrix(panel, "mcap")
    n_d, n_a = g.shape
    prior_w = np.full((n_d, n_a), np.nan)
    prior_w[1:] = ix.weight[:-1]
    prior_mcap_ok = np.zeros((n_d, n_a), dtype=bool)
    prior_mcap_ok[1:] = ~np.isnan(panel.mcap[:-1])
    used = ~np.isnan(prior_w) & ~np.isnan(g) & prior_mcap_ok
    w = np.where(used, prior_w / 100.0, 0.0)
    gg = np.where(used, g, 0.0)
    contribution = np.where(used, w * gg, np.nan)
    r = np.nan_to_num(recon.reconstructed_return)[:, None]
    relative = np.where(used, w * (gg - r), np.nan)
    gp = growth_matrix(panel, "price")
    supply = np.full((n_d, n_a), np.nan)
    with np.errstate(divide="ignore", invalid="ignore"):
        supply[1:] = panel.supply[1:] / panel.supply[:-1] - 1.0
    supply[~np.isfinite(supply)] = np.nan
    price_contribution = np.where(used, (prior_w / 100.0) * gp, np.nan)
    supply_contribution = contribution - price_contribution
    return Attribution(
        code,
        used,
        prior_w,
        g,
        contribution,
        relative,
        gp,
        supply,
        price_contribution,
        supply_contribution,
    )
