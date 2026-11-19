"""Large circulating-supply events and their modelled index impact.

An event is a constituent-day where `prior weight x supply change` moves the index by at
least THRESHOLD_BP basis points. No statistical model: a plain threshold on a product of two
published numbers. Impact is *modelled* (weight times supply change); the observed gap is the
whole day's published-minus-price-only return and is shared by every event on that day.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from heft.engine.data import Panel
from heft.engine.errorbudget import budget

THRESHOLD_BP = 5.0
REVERSAL_DAYS = 14
REVERSAL_TOLERANCE = 0.2  # supply back within 20% of the change counts as reversed


@dataclass(frozen=True)
class SupplyEvent:
    index_code: str
    as_of_date: str
    asset_id: int
    symbol: str | None
    prior_weight: float  # percent
    supply_change: float  # fraction
    modelled_bp: float
    observed_gap_bp: float | None
    residual_bp: float | None
    events_same_day: int
    reverses_within_14d: bool
    reversal_date: str | None


def detect_supply_events(panel: Panel, code: str) -> list[SupplyEvent]:
    ix = panel.index[code]
    b = budget(panel, code)
    supply = panel.supply
    n_d = len(panel.dates)
    raw: list[tuple[int, int, float, float, float]] = []
    for t in range(1, n_d):
        for j in np.where(ix.member[t - 1])[0]:
            s0, s1 = supply[t - 1, j], supply[t, j]
            if not (s0 > 0 and s1 > 0) or np.isnan(panel.mcap[t - 1, j]):
                continue
            change = s1 / s0 - 1.0
            weight = float(ix.weight[t - 1, j])
            bp = 1e4 * weight / 100.0 * change
            if abs(bp) >= THRESHOLD_BP:
                raw.append((t, int(j), weight, change, bp))
    per_day: dict[int, int] = {}
    for t, *_ in raw:
        per_day[t] = per_day.get(t, 0) + 1
    out: list[SupplyEvent] = []
    for t, j, weight, change, bp in raw:
        reversal_date = None
        for u in range(t + 1, min(t + REVERSAL_DAYS, n_d - 1) + 1):
            if supply[u, j] > 0 and abs(supply[u, j] / supply[t - 1, j] - 1.0) <= (
                REVERSAL_TOLERANCE * abs(change)
            ):
                reversal_date = panel.dates[u]
                break
        gap = b.published[t] - b.a0[t]
        resid = b.published[t] - b.a1[t]
        out.append(
            SupplyEvent(
                index_code=code,
                as_of_date=panel.dates[t],
                asset_id=panel.ids[j],
                symbol=panel.symbols.get(panel.ids[j]),
                prior_weight=weight,
                supply_change=float(change),
                modelled_bp=float(bp),
                observed_gap_bp=None if np.isnan(gap) else float(1e4 * gap),
                residual_bp=None if np.isnan(resid) else float(1e4 * resid),
                events_same_day=per_day[t],
                reverses_within_14d=reversal_date is not None,
                reversal_date=reversal_date,
            )
        )
    return out
