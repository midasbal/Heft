"""Rebalance events (membership changes) and the rebalance-effect counterfactual."""

from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np

from heft.engine.data import Arr, Panel
from heft.engine.reconstruct import growth_matrix


@dataclass(frozen=True)
class RebalanceEvent:
    index_code: str
    effective_date: str
    kind: str  # 'monthly' (1st of month) or 'intraperiod'
    entries: list[int]
    exits: list[int]
    n_before: int
    n_after: int
    weights_before: dict[int, float] = field(default_factory=dict)  # continuing members, t-1
    weights_after: dict[int, float] = field(default_factory=dict)  # continuing members, t


def find_events(panel: Panel, code: str) -> list[RebalanceEvent]:
    ix = panel.index[code]
    mem = ix.member
    events: list[RebalanceEvent] = []
    for t in range(1, len(panel.dates)):
        if (mem[t] == mem[t - 1]).all():
            continue
        entries = [panel.ids[j] for j in np.where(mem[t] & ~mem[t - 1])[0]]
        exits = [panel.ids[j] for j in np.where(~mem[t] & mem[t - 1])[0]]
        keep = np.where(mem[t] & mem[t - 1])[0]
        events.append(
            RebalanceEvent(
                index_code=code,
                effective_date=panel.dates[t],
                kind="monthly" if panel.dates[t].endswith("-01") else "intraperiod",
                entries=entries,
                exits=exits,
                n_before=int(mem[t - 1].sum()),
                n_after=int(mem[t].sum()),
                weights_before={panel.ids[j]: float(ix.weight[t - 1, j]) for j in keep},
                weights_after={panel.ids[j]: float(ix.weight[t, j]) for j in keep},
            )
        )
    return events


def apply_diff(prior: set[int], entries: list[int], exits: list[int]) -> set[int]:
    return (prior - set(exits)) | set(entries)


def _chain(returns: Arr) -> Arr:
    return np.cumprod(1.0 + returns)


def _member_returns(
    panel: Panel, members: np.ndarray, g: Arr, t: int, exact: bool, w: Arr
) -> float:
    ok = members & ~np.isnan(g[t]) & ~np.isnan(panel.mcap[t - 1])
    if exact:
        cap = panel.mcap[t - 1][ok]
        return float(np.sum(cap / cap.sum() * g[t][ok]))
    return float(np.sum(w[ok] * g[t][ok]))


@dataclass(frozen=True)
class RebalanceEffect:
    effective_date: str
    next_event: str
    days: int
    entries: int
    exits: int
    turnover_weight_pct: float  # sum of exited weights (pre-rebalance) in percent
    effect_bp: float  # actual minus frozen-membership path, in bp, at the window end
    max_abs_gap_bp: float
    frozen_units_bp: float  # actual minus buy-and-hold of the pre-rebalance units (price basis)


def rebalance_effects(panel: Panel, code: str) -> list[RebalanceEffect]:
    """For each monthly rebalance R: compare the path over [R, next monthly rebalance] of

    * actual membership (new basket), against
    * the pre-rebalance membership held frozen (same market-cap rule),

    both on the market-cap-growth basis with exact (unrounded) weights so the difference is
    purely the membership change. A second figure compares against a buy-and-hold of the
    pre-rebalance basket's units (price basis).
    """
    ix = panel.index[code]
    mem = ix.member
    g = growth_matrix(panel, "mcap")
    gp = growth_matrix(panel, "price")
    events = [e for e in find_events(panel, code) if e.kind == "monthly"]
    out: list[RebalanceEffect] = []
    n_d = len(panel.dates)
    dates = panel.dates
    for k, ev in enumerate(events):
        r = dates.index(ev.effective_date)
        end = dates.index(events[k + 1].effective_date) if k + 1 < len(events) else n_d - 1
        if end <= r:
            continue
        old = mem[r - 1]
        act = np.array(
            [
                _member_returns(panel, mem[t - 1], g, t, True, np.zeros(1))
                for t in range(r + 1, end + 1)
            ]
        )
        frozen = np.array(
            [_member_returns(panel, old, g, t, True, np.zeros(1)) for t in range(r + 1, end + 1)]
        )
        a_c, f_c = _chain(act), _chain(frozen)
        gap = a_c / f_c - 1.0
        # buy-and-hold of the old basket's units from R (price basis)
        w_old = np.nan_to_num(ix.weight[r - 1]) / 100.0
        okb = old & ~np.isnan(panel.price[r]) & ~np.isnan(panel.price[end])
        path_bh = []
        for t in range(r + 1, end + 1):
            base = np.sum(w_old[okb] * panel.price[r][okb] / panel.price[r - 1][okb])
            path_bh.append(
                np.sum(w_old[okb] * panel.price[t][okb] / panel.price[r - 1][okb]) / base
            )
        bh = np.array(path_bh)
        # actual on the price basis, exact weights, same window
        act_p = np.array(
            [
                _member_returns(panel, mem[t - 1], gp, t, True, np.zeros(1))
                for t in range(r + 1, end + 1)
            ]
        )
        gap_bh = _chain(act_p) / bh - 1.0
        out.append(
            RebalanceEffect(
                effective_date=ev.effective_date,
                next_event=dates[end],
                days=end - r,
                entries=len(ev.entries),
                exits=len(ev.exits),
                turnover_weight_pct=float(sum(ix.weight[r - 1, panel.col(i)] for i in ev.exits)),
                effect_bp=float(1e4 * gap[-1]),
                max_abs_gap_bp=float(1e4 * np.max(np.abs(gap))),
                frozen_units_bp=float(1e4 * gap_bh[-1]),
            )
        )
    return out
