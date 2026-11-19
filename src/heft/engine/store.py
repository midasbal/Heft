"""Build the derived tables from the normalised ones. Deterministic and rebuildable."""

from __future__ import annotations

import json
import sqlite3
from typing import Any

import numpy as np

from heft.db import DERIVED_TABLES
from heft.engine import METHOD_VERSION
from heft.engine.attribution import attribute
from heft.engine.data import load_panel
from heft.engine.errorbudget import budget, cmc20_divisor, level_budget
from heft.engine.events import detect_supply_events
from heft.engine.rebalance import find_events, rebalance_effects
from heft.engine.reconstruct import reconstruct, summarize

METHODS = {
    "price_basis_published": ("price", "published"),
    "mcap_basis_published": ("mcap", "published"),  # primary
    "mcap_basis_exact": ("mcap", "exact"),
}
PRIMARY = "mcap_basis_published"


def _f(x: float) -> float | None:
    return None if not np.isfinite(x) else float(x)


def build_derived(conn: sqlite3.Connection) -> dict[str, Any]:
    panel = load_panel(conn)
    summary: dict[str, Any] = {"dates": (panel.dates[0], panel.dates[-1], len(panel.dates))}
    with conn:
        for table in DERIVED_TABLES:
            conn.execute(f"DELETE FROM {table}")
        for code in sorted(panel.index):
            summary[code] = {}
            primary = None
            for method, (basis, weights) in METHODS.items():
                rec = reconstruct(panel, code, basis, weights)  # type: ignore[arg-type]
                lvl = rec.level()
                rows = []
                for t in range(1, len(panel.dates)):
                    rows.append(
                        (
                            code,
                            panel.dates[t],
                            method,
                            _f(rec.published_value[t]),
                            _f(rec.published_return[t]),
                            _f(rec.reconstructed_return[t]),
                            _f(rec.residual[t]),
                            _f(lvl[t]),
                            _f(lvl[t] / rec.published_value[t] - 1.0),
                            _f(rec.priced_weight[t]),
                            _f(rec.unpriced_weight[t]),
                            int(rec.n_members[t - 1]),
                            METHOD_VERSION,
                        )
                    )
                conn.executemany(
                    "INSERT INTO reconciliation VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)", rows
                )
                summary[code][method] = summarize(rec)
                if method == PRIMARY:
                    primary = rec
            assert primary is not None
            att = attribute(panel, code, primary)
            arows = []
            for t, j in zip(*np.where(att.used), strict=True):
                arows.append(
                    (
                        code,
                        panel.dates[t],
                        panel.ids[j],
                        float(att.prior_weight[t, j]),
                        float(att.growth[t, j]),
                        float(att.contribution[t, j]),
                        float(att.relative[t, j]),
                        _f(att.price_return[t, j]),
                        _f(att.supply_change[t, j]),
                        _f(att.price_contribution[t, j]),
                        _f(att.supply_contribution[t, j]),
                        METHOD_VERSION,
                    )
                )
            conn.executemany("INSERT INTO attribution VALUES (?,?,?,?,?,?,?,?,?,?,?,?)", arows)
            b = budget(panel, code)
            conn.executemany(
                "INSERT INTO error_budget_day VALUES (?,?,?,?,?,?,?)",
                [
                    (
                        code,
                        panel.dates[t],
                        _f(b.supply_effect[t]),
                        _f(b.unpriced_effect[t]),
                        _f(b.rounding_effect[t]),
                        _f(b.unexplained[t]),
                        METHOD_VERSION,
                    )
                    for t in range(1, len(panel.dates))
                ],
            )
            summary[code]["level_budget"] = level_budget(b)
            events = find_events(panel, code)
            eff = {e.effective_date: e for e in rebalance_effects(panel, code)}
            conn.executemany(
                "INSERT INTO rebalance_event VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                [
                    (
                        e.index_code,
                        e.effective_date,
                        e.kind,
                        json.dumps(e.entries),
                        json.dumps(e.exits),
                        json.dumps(e.weights_before),
                        json.dumps(e.weights_after),
                        e.n_before,
                        e.n_after,
                        eff[e.effective_date].effect_bp if e.effective_date in eff else None,
                        eff[e.effective_date].max_abs_gap_bp if e.effective_date in eff else None,
                        eff[e.effective_date].turnover_weight_pct
                        if e.effective_date in eff
                        else None,
                        eff[e.effective_date].frozen_units_bp if e.effective_date in eff else None,
                        METHOD_VERSION,
                    )
                    for e in events
                ],
            )
            summary[code]["events"] = len(events)
            sev = detect_supply_events(panel, code)
            conn.executemany(
                "INSERT INTO supply_event VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                [
                    (
                        e.index_code,
                        e.as_of_date,
                        e.asset_id,
                        e.symbol,
                        e.prior_weight,
                        e.supply_change,
                        e.modelled_bp,
                        e.observed_gap_bp,
                        e.residual_bp,
                        e.events_same_day,
                        int(e.reverses_within_14d),
                        e.reversal_date,
                        METHOD_VERSION,
                    )
                    for e in sev
                ],
            )
            summary[code]["supply_events"] = len(sev)
        d = cmc20_divisor(panel)
        conn.executemany(
            "INSERT INTO cmc20_divisor VALUES (?,?,?,?,?)",
            [
                (
                    panel.dates[t],
                    _f(d["divisor"][t]),
                    _f(d["level_ours"][t]),
                    _f(d["rel_err"][t]),
                    METHOD_VERSION,
                )
                for t in range(len(panel.dates))
            ],
        )
    return summary
