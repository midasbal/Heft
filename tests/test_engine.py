"""Engine tests on REAL data: a committed 11-day excerpt (always runs) plus the full local
history (skipped when no local database exists). No mocks, no synthetic data."""

from __future__ import annotations

import sqlite3

import numpy as np
import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from heft.config import data_paths
from heft.db import connect, row_counts
from heft.engine.attribution import attribute
from heft.engine.data import Panel, load_panel
from heft.engine.errorbudget import budget, cmc20_divisor, level_budget
from heft.engine.rebalance import apply_diff, find_events, rebalance_effects
from heft.engine.reconstruct import reconstruct, summarize
from heft.engine.store import build_derived

CODES = ("cmc100", "cmc20")
LOCAL = data_paths().db


@pytest.fixture
def sample(sample_conn: sqlite3.Connection) -> Panel:
    return load_panel(sample_conn)


@pytest.fixture(scope="module")
def full() -> Panel:
    if not LOCAL.exists():
        pytest.skip("no local heft data")
    return load_panel(connect(LOCAL))


# ---- attribution identities ------------------------------------------------------------------


@pytest.mark.parametrize("code", CODES)
def test_raw_contributions_sum_to_reconstructed_return(sample: Panel, code: str) -> None:
    rec = reconstruct(sample, code)
    att = attribute(sample, code, rec)
    for t in range(1, len(sample.dates)):
        total = np.nansum(att.contribution[t])
        assert total == pytest.approx(rec.reconstructed_return[t], abs=1e-12)


@pytest.mark.parametrize("code", CODES)
def test_relative_contributions_sum_to_zero_up_to_weight_gap(sample: Panel, code: str) -> None:
    """sum w_i (g_i - r) = r * (sum w_i - 1)... exactly r * (priced weight - sum w_i)."""
    rec = reconstruct(sample, code)
    att = attribute(sample, code, rec)
    for t in range(1, len(sample.dates)):
        used_w = np.nansum(np.where(att.used[t], att.prior_weight[t], 0.0)) / 100.0
        expected = rec.reconstructed_return[t] * (1.0 - used_w)
        assert np.nansum(att.relative[t]) == pytest.approx(expected, abs=1e-12)
        # and the published weights sum to ~100%, so the whole thing is ~0
        assert abs(np.nansum(att.relative[t])) < 5e-4 * max(abs(rec.reconstructed_return[t]), 1e-3)


# ---- CMC20 divisor ---------------------------------------------------------------------------


def test_cmc20_level_from_our_prices_within_tenth_of_a_percent(sample: Panel) -> None:
    d = cmc20_divisor(sample)
    assert np.nanmax(np.abs(d["rel_err"])) < 0.001
    assert np.all(np.abs(d["divisor"] - 1.0) < 0.01)  # divisor stays near 1 (observed)


def test_cmc20_divisor_full_history(full: Panel) -> None:
    rel = np.abs(cmc20_divisor(full)["rel_err"][1:])
    assert np.mean(rel) < 0.001
    assert np.mean(rel <= 0.001) > 0.95  # observed 97.9% of days within 0.1%


# ---- residual accounting ---------------------------------------------------------------------


@pytest.mark.parametrize("code", CODES)
def test_residual_accounting_balances(sample: Panel, code: str) -> None:
    b = budget(sample, code)
    total = b.a0 + b.supply_effect + b.unpriced_effect + b.rounding_effect + b.unexplained
    ok = ~np.isnan(b.published)
    assert np.allclose(total[ok], b.published[ok], atol=1e-12)
    lb = level_budget(b)
    shares = sum(
        lb[f"{k}_share"]
        for k in ("supply_growth", "unpriced_weight", "weight_rounding", "unexplained")
    )
    assert shares == pytest.approx(1.0, abs=1e-9)


@pytest.mark.parametrize("code", CODES)
def test_residual_accounting_balances_full_history(full: Panel, code: str) -> None:
    b = budget(full, code)
    total = b.a0 + b.supply_effect + b.unpriced_effect + b.rounding_effect + b.unexplained
    ok = ~np.isnan(b.published)
    assert np.allclose(total[ok], b.published[ok], atol=1e-12)


# ---- regression thresholds -------------------------------------------------------------------


def test_sample_reconciliation_error_threshold(sample: Panel) -> None:
    s = summarize(reconstruct(sample, "cmc100"))
    assert s["mean_abs_err_pp"] < 0.05  # observed far lower on this window


@pytest.mark.parametrize(
    ("code", "max_mean_abs_pp", "max_level_err_pct"), [("cmc100", 0.02, 0.5), ("cmc20", 0.03, 1.0)]
)
def test_full_history_reconciliation_regression(
    full: Panel, code: str, max_mean_abs_pp: float, max_level_err_pct: float
) -> None:
    s = summarize(reconstruct(full, code))
    assert s["days"] >= 1000
    assert s["mean_abs_err_pp"] < max_mean_abs_pp  # observed 0.0158 / 0.0253
    assert abs(s["final_level_err_pct"]) < max_level_err_pct  # observed +0.03 / +0.48
    assert s["corr"] > 0.999


def test_price_only_basis_drifts_and_supply_growth_explains_it(full: Panel) -> None:
    """The error-budget headline: the price-only reconstruction loses ~5.5% over the history."""
    price_only = summarize(reconstruct(full, "cmc100", basis="price"))
    assert price_only["final_level_err_pct"] < -4.0
    lb = level_budget(budget(full, "cmc100"))
    assert lb["supply_growth_share"] > 0.9


# ---- unpriced weight -------------------------------------------------------------------------


def test_unpriced_weight_is_recorded_not_dropped(full: Panel) -> None:
    rec = reconstruct(full, "cmc100")
    assert np.nanmax(rec.unpriced_weight) == pytest.approx(0.0011, abs=1e-4)
    assert np.nansum(rec.unpriced_weight > 0) > 100  # asset 28683 (no price data), 2024
    assert np.nanmax(reconstruct(full, "cmc20").unpriced_weight) == 0.0
    # sub-100 days use their real membership
    assert rec.n_members.min() < 100


# ---- rebalance differ ------------------------------------------------------------------------


def _membership(panel: Panel, code: str, t: int) -> set[int]:
    ix = panel.index[code]
    return {panel.ids[j] for j in np.where(ix.member[t])[0]}


@pytest.mark.parametrize("code", CODES)
def test_sample_diff_yields_next_basket(sample: Panel, code: str) -> None:
    events = find_events(sample, code)
    assert [e.effective_date for e in events if e.kind == "monthly"] == ["2026-10-01"]
    for e in events:
        t = sample.dates.index(e.effective_date)
        assert apply_diff(_membership(sample, code, t - 1), e.entries, e.exits) == _membership(
            sample, code, t
        )


@settings(max_examples=60, deadline=None)
@given(data=st.data())
def test_any_event_diff_yields_next_basket_full_history(full: Panel, data: st.DataObject) -> None:
    code = data.draw(st.sampled_from(CODES))
    events = find_events(full, code)
    assert len(events) > 20
    e = data.draw(st.sampled_from(events))
    t = full.dates.index(e.effective_date)
    assert apply_diff(_membership(full, code, t - 1), e.entries, e.exits) == _membership(
        full, code, t
    )
    assert e.n_after == len(_membership(full, code, t))


def test_monthly_rebalances_happen_on_the_first(full: Panel) -> None:
    monthly = [e for e in find_events(full, "cmc100") if e.kind == "monthly"]
    assert len(monthly) >= 30
    assert all(e.effective_date.endswith("-01") for e in monthly)


def test_rebalance_effect_is_small(full: Panel) -> None:
    eff = rebalance_effects(full, "cmc100")
    assert len(eff) >= 30
    assert np.mean([abs(e.effect_bp) for e in eff]) < 10.0  # observed 4.15 bp mean |effect|


# ---- derived tables --------------------------------------------------------------------------


def test_build_derived_is_idempotent(sample_conn: sqlite3.Connection) -> None:
    build_derived(sample_conn)
    counts = row_counts(sample_conn)
    build_derived(sample_conn)
    assert row_counts(sample_conn) == counts
    assert counts["reconciliation"] == 3 * 10 * 2  # 3 methods x 10 days x 2 indices
    assert counts["rebalance_event"] >= 2
    assert counts["attribution"] > 1000
