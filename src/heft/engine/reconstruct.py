"""Reconstruct an index's daily return from its published weights and CMC's own market data.

Method (see heft-notes 05/06): CMC's index is sum(price * circulating supply) / divisor
(CMC methodology section 3.4). The daily return of the basket held at the previous day's
published weights is therefore the market-cap-weighted growth of the constituents' market
caps, which includes circulating-supply changes. A price-only variant is kept for the
error budget.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

import numpy as np
from numpy.typing import NDArray

from heft.engine.data import Arr, IndexPanel, Panel

Basis = Literal["price", "mcap"]
WeightMode = Literal["published", "exact"]


@dataclass(frozen=True)
class Recon:
    code: str
    basis: str
    weights: str
    published_return: Arr  # (D,) NaN on day 0
    reconstructed_return: Arr  # (D,) priced constituents only, NaN on day 0
    priced_weight: Arr  # (D,) fraction of weight with usable data (published weights /100)
    unpriced_weight: Arr  # (D,) fraction excluded for missing data
    n_members: NDArray[np.int64]
    published_value: Arr

    @property
    def residual(self) -> Arr:
        return self.reconstructed_return - self.published_return

    def level(self) -> Arr:
        """Reconstructed level, chain-linked from the first published value."""
        out = np.full(len(self.published_value), np.nan)
        out[0] = self.published_value[0]
        for t in range(1, len(out)):
            r = self.reconstructed_return[t]
            out[t] = out[t - 1] * (1.0 + (0.0 if np.isnan(r) else r))
        return out


def growth_matrix(panel: Panel, basis: Basis) -> Arr:
    """Per-asset growth over (t-1 -> t). Row 0 is NaN."""
    src = panel.price if basis == "price" else panel.mcap
    g = np.full(src.shape, np.nan)
    with np.errstate(divide="ignore", invalid="ignore"):
        g[1:] = src[1:] / src[:-1] - 1.0
    g[~np.isfinite(g)] = np.nan
    return g


def published_return(ix: IndexPanel) -> Arr:
    out = np.full(len(ix.value), np.nan)
    with np.errstate(divide="ignore", invalid="ignore"):
        out[1:] = ix.value[1:] / ix.value[:-1] - 1.0
    return out


def reconstruct(
    panel: Panel,
    code: str,
    basis: Basis = "mcap",
    weights: WeightMode = "published",
    growth: Arr | None = None,
) -> Recon:
    ix = panel.index[code]
    g = growth if growth is not None else growth_matrix(panel, basis)
    n_d = len(panel.dates)
    rec = np.full(n_d, np.nan)
    priced = np.full(n_d, np.nan)
    unpriced = np.full(n_d, np.nan)
    n_members = ix.member.sum(axis=1).astype(np.int64)
    for t in range(1, n_d):
        member = ix.member[t - 1]
        ok = member & ~np.isnan(g[t]) & ~np.isnan(panel.mcap[t - 1])
        w_pub = np.nan_to_num(ix.weight[t - 1]) / 100.0
        priced[t] = w_pub[ok].sum()
        unpriced[t] = w_pub[member & ~ok].sum()
        if not ok.any():
            continue
        if weights == "published":
            w = w_pub[ok]
        else:
            cap = panel.mcap[t - 1][ok]
            w = cap / cap.sum()
        rec[t] = float(np.sum(w * g[t][ok]))
    return Recon(
        code=code,
        basis=basis,
        weights=weights,
        published_return=published_return(ix),
        reconstructed_return=rec,
        priced_weight=priced,
        unpriced_weight=unpriced,
        n_members=n_members,
        published_value=ix.value,
    )


def summarize(r: Recon) -> dict[str, float]:
    err = r.residual[1:]
    ok = ~np.isnan(err)
    lvl = r.level()
    return {
        "days": float(ok.sum()),
        "mean_abs_err_pp": float(100 * np.mean(np.abs(err[ok]))),
        "median_abs_err_pp": float(100 * np.median(np.abs(err[ok]))),
        "p95_abs_err_pp": float(100 * np.percentile(np.abs(err[ok]), 95)),
        "max_abs_err_pp": float(100 * np.max(np.abs(err[ok]))),
        "mean_signed_err_pp": float(100 * np.mean(err[ok])),
        "corr": float(
            np.corrcoef(r.reconstructed_return[1:][ok], r.published_return[1:][ok])[0, 1]
        ),
        "final_level_err_pct": float(100 * (lvl[-1] / r.published_value[-1] - 1.0)),
    }
