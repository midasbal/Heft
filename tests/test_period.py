"""Period attribution: Carino-linked contributions add up to the published period return exactly.

Runs on the committed real export (no mocks); one test also rebuilds the sum from the database's own
tables by an independent path and skips when there is no local archive."""

from __future__ import annotations

import json
import math
import sqlite3
from pathlib import Path

import pytest

from heft import verify
from heft.config import data_paths
from heft.db import connect
from heft.engine.period import link_period, log_factor
from heft.export_schema import IndexAttribution, IndexSeries

from .test_verify import COMMITTED_EXPORT, copy_export, needs_export, refresh_manifest

LOCAL = data_paths()
needs_local = pytest.mark.skipif(not LOCAL.db.exists(), reason="no local heft archive")

RANGES = [
    ("2024-05-30", "2024-05-30"),  # one day: GRAM's supply cut
    ("2024-03-14", "2024-03-22"),  # a week around the 19-20 March outlier
    ("2025-06-02", "2025-08-29"),  # a quarter
    ("2024-01-02", "2026-11-19"),  # the full history
]


def load(code: str) -> tuple[IndexAttribution, IndexSeries]:
    a = IndexAttribution.model_validate_json((COMMITTED_EXPORT / "attribution" / f"{code}.json").read_text())
    s = IndexSeries.model_validate_json((COMMITTED_EXPORT / "series" / f"{code}.json").read_text())
    return a, s


@needs_export
@pytest.mark.parametrize("code", ["cmc100", "cmc20"])
@pytest.mark.parametrize(("start", "end"), RANGES)
def test_linked_parts_add_up_to_the_published_period_return(code: str, start: str, end: str) -> None:
    attr, series = load(code)
    days = [attr.days[d] for d in sorted(attr.days) if start <= d <= end]
    linked = link_period(days)
    # parts: named assets + pooled tail + open residual
    assert linked.sum_of_parts == pytest.approx(linked.period_return, abs=1e-12)
    # and the period return is the published level ratio over the same span
    i0 = series.dates.index(max(d for d in series.dates if d < start))
    i1 = series.dates.index(end)
    pub = series.published_value
    assert pub[i0] is not None and pub[i1] is not None
    assert linked.period_return == pytest.approx(pub[i1] / pub[i0] - 1, abs=1e-8)
    # price + supply + residual is the same total (to the export's rounding)
    assert linked.price_total + linked.supply_total + linked.residual == pytest.approx(
        linked.period_return, abs=1e-9
    )


@needs_export
def test_a_single_day_is_the_day_view_itself() -> None:
    attr, _ = load("cmc100")
    day = attr.days["2024-05-30"]
    linked = link_period([day])
    for i, a in enumerate(day.asset_id):
        assert linked.contribution[a] == pytest.approx(day.contribution[i], abs=1e-12)
        assert linked.relative[a] == pytest.approx(day.relative[i], abs=1e-12)
    assert linked.period_return == pytest.approx(day.published_return, abs=1e-12)


@needs_export
def test_relative_contributions_add_up_to_zero_across_the_index() -> None:
    attr, _ = load("cmc100")
    days = [attr.days[d] for d in sorted(attr.days) if "2025-06-02" <= d <= "2025-08-29"]
    linked = link_period(days)
    tail = 0.0
    k = 0.0
    p = math.prod(1 + d.published_return for d in days if d.published_return is not None) - 1
    for d in days:
        assert d.published_return is not None
        tail += log_factor(d.published_return) / log_factor(p) * d.tail.relative
        k += 1
    # named + pooled-tail relative contributions net to ~0 (unpriced weight, and rounding, aside)
    assert sum(linked.relative.values()) + tail == pytest.approx(0.0, abs=2e-4)


@needs_export
def test_the_two_supply_definitions_differ_but_share_a_total() -> None:
    """The risk the section guards against: 6.31 points (linked) against 6.79 (held-basket)."""
    attr, series = load("cmc100")
    linked = link_period([attr.days[d] for d in sorted(attr.days)])
    levels = series.methods["price_basis_published"].level
    primary = series.methods["mcap_basis_published"].level
    assert (
        levels[0] is not None
        and levels[-1] is not None
        and primary[0] is not None
        and primary[-1] is not None
    )
    counter_supply = 100 * (primary[-1] / primary[0] - levels[-1] / levels[0])
    assert 100 * linked.supply_total == pytest.approx(6.31, abs=0.005)
    assert counter_supply == pytest.approx(6.79, abs=0.005)
    assert abs(100 * linked.supply_total - counter_supply) > 0.4


@needs_local
@pytest.mark.parametrize("code", ["cmc100", "cmc20"])
def test_linked_sum_from_the_database_tables_by_an_independent_path(code: str) -> None:
    conn = connect(LOCAL.db)
    conn.row_factory = sqlite3.Row
    start, end = "2024-03-14", "2024-09-30"
    pub = {
        r["as_of_date"]: (r["published_return"], r["reconstructed_return"])
        for r in conn.execute(
            "SELECT as_of_date, published_return, reconstructed_return FROM reconciliation"
            " WHERE index_code=? AND method='mcap_basis_published' AND as_of_date BETWEEN ? AND ?",
            (code, start, end),
        )
    }
    period = math.prod(1 + p for p, _ in pub.values()) - 1
    kk = math.log1p(period) / period
    total = 0.0
    for day, (p, rec) in pub.items():
        w = (math.log1p(p) / p if p else 1.0) / kk  # k = 1 on a day with an unchanged level
        contrib = conn.execute(
            "SELECT SUM(contribution) FROM attribution WHERE index_code=? AND as_of_date=?", (code, day)
        ).fetchone()[0]
        assert contrib == pytest.approx(rec, abs=1e-9)  # every constituent's contribution is in the table
        total += w * contrib + w * (p - rec)  # linked contributions + linked residual
    assert total == pytest.approx(period, abs=1e-12)


@needs_export
def test_verify_fails_when_a_published_return_is_changed(tmp_path: Path) -> None:
    export = copy_export(tmp_path)
    f = export / "attribution" / "cmc100.json"
    a = json.loads(f.read_text())
    a["days"]["2025-03-03"]["published_return"] += 0.01  # no longer the published level ratio
    f.write_text(json.dumps(a, separators=(",", ":")))
    refresh_manifest(export, "attribution/cmc100.json")
    bad = verify.check_period_attribution(export)
    assert bad.status == "fail"
    assert "published level ratio" in bad.detail


@needs_export
def test_verify_passes_on_the_committed_export() -> None:
    ok = verify.check_period_attribution(COMMITTED_EXPORT)
    assert ok.status == "pass"
    assert any("two definitions" in line for line in ok.figures)
