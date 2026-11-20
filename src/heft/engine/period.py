"""Period attribution: link daily contributions into one period with Carino's method.

For daily published returns P_t, the log-linking coefficient is k_t = ln(1+P_t) / P_t (1 when
P_t = 0) and K = ln(1+R) / R for the period return R = prod(1+P_t) - 1. A daily contribution c is
carried into the period as (k_t / K) * c. Because every day's contributions (named assets, the
pooled tail and the open residual) add up to that day's published return P_t,

    sum over days of (k_t / K) * P_t = sum of ln(1+P_t) / K = ln(1+R) / K = R

so the linked contributions add up to the published period return exactly, not approximately.

Works on the exported attribution file only (the same numbers the explorer loads). The explorer's
`web/src/lib/period.ts` is the same arithmetic in TypeScript; the tests hold the two to each other.
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass, field

from heft.export_schema import DayAttribution


def log_factor(r: float) -> float:
    """ln(1+r) / r, with its limit 1 at r = 0."""
    return 1.0 if abs(r) < 1e-12 else math.log1p(r) / r


@dataclass
class Linked:
    days: int
    period_return: float
    contribution: dict[int, float] = field(default_factory=dict)  # linked, per named asset
    relative: dict[int, float] = field(default_factory=dict)
    supply: dict[int, float] = field(default_factory=dict)
    tail_contribution: float = 0.0
    price_total: float = 0.0  # linked price component, all names and the tail
    supply_total: float = 0.0
    residual: float = 0.0  # linked (published - sum of contributions)

    @property
    def sum_of_parts(self) -> float:
        return sum(self.contribution.values()) + self.tail_contribution + self.residual


def link_period(days: Sequence[DayAttribution]) -> Linked:
    published = [d.published_return for d in days]
    if any(p is None for p in published) or not days:
        raise ValueError("every day in a period needs a published return")
    returns = [float(p) for p in published if p is not None]
    period = math.prod(1.0 + p for p in returns) - 1.0
    big_k = log_factor(period)
    out = Linked(days=len(days), period_return=period)
    for d, p in zip(days, returns, strict=True):
        w = log_factor(p) / big_k
        named = 0.0
        for i, a in enumerate(d.asset_id):
            out.contribution[a] = out.contribution.get(a, 0.0) + w * d.contribution[i]
            out.relative[a] = out.relative.get(a, 0.0) + w * d.relative[i]
            sup = d.supply_component[i] or 0.0
            out.supply[a] = out.supply.get(a, 0.0) + w * sup
            out.price_total += w * (d.price_component[i] or 0.0)
            out.supply_total += w * sup
            named += d.contribution[i]
        out.tail_contribution += w * d.tail.contribution
        out.price_total += w * d.tail.price_component
        out.supply_total += w * d.tail.supply_component
        out.residual += w * (p - (named + d.tail.contribution))
    return out
