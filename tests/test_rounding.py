"""The rounding limits: the committed result, and what stops it being rewritten.

Every tampered export here is built at test time from the real committed one: a deliberate edit to a
throwaway copy, with the manifest re-sealed so that the file hashes cannot be what catches it. The same edits
are made in web/tests/rounding.test.ts for the browser's checks.

One thing these checks do NOT stop, stated in the README: the two sums for the names the export pools can only
be constrained, so inflating them (with everything derived from them recalculated) passes."""

from __future__ import annotations

import sqlite3
from typing import Any

import numpy as np
import pytest

from heft import verify_constants as K
from heft.config import data_paths
from heft.engine import rounding
from heft.export import _json
from heft.export_schema import Rounding

from .test_verifier_hardening import Edit, tampered
from .test_verify import COMMITTED_EXPORT, needs_export

CHECK = "error budget"


def committed() -> Rounding:
    return Rounding.model_validate_json((COMMITTED_EXPORT / "rounding.json").read_text())


def of(doc: Any, code: str) -> Any:
    return next(i for i in doc["indices"] if i["index_code"] == code)


def test_both_copies_of_the_rule_agree() -> None:
    assert [rounding.METHOD, rounding.EXACT_METHOD] == K.ROUNDING_METHODS
    assert (rounding.DECIMALS, rounding.HALF_LEVEL, rounding.HALF_WEIGHT_PP) == (
        K.ROUNDING_DECIMALS,
        K.ROUNDING_HALF_LEVEL,
        K.ROUNDING_HALF_WEIGHT_PP,
    )
    assert (rounding.EXPLAINS_SHARE, rounding.EXPLAINS_WITHIN, rounding.PARTLY_SHARE) == (
        K.ROUNDING_EXPLAINS_SHARE,
        K.ROUNDING_EXPLAINS_WITHIN,
        K.ROUNDING_PARTLY_SHARE,
    )
    assert rounding.NORMAL_MEDIAN == K.ROUNDING_NORMAL_MEDIAN
    assert list(rounding.OUTLIER_DAYS) == K.ROUNDING_OUTLIER_DAYS


def test_the_level_bound_holds_at_every_corner_of_the_rounding_intervals() -> None:
    """The return from any unrounded pair of levels is within the bound, and a corner reaches it."""
    now, before = 101.37, 99.84
    published = now / before - 1
    gaps = [
        abs(published - ((now + a) / (before + b) - 1))
        for a in np.linspace(-0.005, 0.005, 21)
        for b in np.linspace(-0.005, 0.005, 21)
    ]
    assert max(gaps) == pytest.approx(rounding.level_bound(now, before), rel=1e-12)


def test_the_verdict_rule() -> None:
    assert rounding.verdict(0.64, 0.99) == "explains"
    assert rounding.verdict(0.99, 0.98) == "partly"  # not nearly all days within the bound
    assert rounding.verdict(0.25, 0.10) == "partly"
    assert rounding.verdict(0.2499, 1.0) == "does_not"


def test_a_third_decimal_stops_the_export() -> None:
    with pytest.raises(ValueError, match="more than 2 decimals"):
        rounding._published_to(np.array([100.0, 100.125]), "index level")


@needs_export
def test_the_committed_result() -> None:
    r = committed()
    got = {
        i.index_code: (
            i.measures[0].verdict,
            i.measures[0].within,
            i.measures[0].days,
            len(i.outside),
            round(i.measures[0].share, 3),
            round(i.measures[0].guaranteed_unexplained, 3),
        )
        for i in r.indices
    }
    assert got == {
        "cmc100": ("partly", 842, 1053, 211, 0.273, 0.461),
        "cmc20": ("does_not", 645, 1053, 408, 0.182, 0.808),
    }
    assert (r.precision.level_values, r.precision.weight_values) == (2108, 126414)


@needs_export
def test_the_local_database_gives_the_committed_file() -> None:
    """Rebuilding that database from the archived responses is `heft verify`'s own rebuild check."""
    paths = data_paths()
    if not paths.db.exists():
        pytest.skip("no local database")
    conn = sqlite3.connect(f"file:{paths.db.resolve()}?mode=ro", uri=True)
    try:
        assert _json(rounding.compute_rounding(conn)) == (COMMITTED_EXPORT / "rounding.json").read_text()
    finally:
        conn.close()


def set_measure(code: str, key: str, value: Any) -> Edit:
    return lambda d: of(d, code)["measures"][0].update({key: value})


def widen_a_day(doc: Any) -> None:
    of(doc, "cmc20")["bound_bp"][600] *= 3


def shrink_a_pool(doc: Any) -> None:
    """Too small a sum for what the pooled names contributed that day."""
    ix = of(doc, "cmc100")
    ix["tail_sum_abs_growth"][300], ix["tail_sum_sq_growth"][300] = 1e-9, 1e-19


def break_a_pool(doc: Any) -> None:
    """More squares than any set of numbers with that sum can have."""
    ix = of(doc, "cmc100")
    ix["tail_sum_sq_growth"][300] = 2 * ix["tail_sum_abs_growth"][300] ** 2


def fill_an_empty_pool(doc: Any) -> None:
    of(doc, "cmc20")["tail_sum_abs_growth"][600] = 5.0


TAMPERS: list[tuple[Edit, str]] = [
    (set_measure("cmc20", "verdict", "explains"), "verdict does not recompute"),
    (set_measure("cmc100", "share", 0.9), "share does not recompute"),
    (set_measure("cmc20", "within", 1050), "within does not recompute"),
    (set_measure("cmc100", "guaranteed_unexplained", 0.01), "guaranteed_unexplained does not recompute"),
    (widen_a_day, "the worst-case bound does not recompute"),
    (lambda d: of(d, "cmc100")["typical_bp"].__setitem__(10, 9.0), "the typical spread does not recompute"),
    (lambda d: of(d, "cmc20")["outside"].pop(), "the days outside the bound do not recompute"),
    (shrink_a_pool, "the pooled names' sums cannot be right"),
    (break_a_pool, "the pooled names' sums cannot be right"),
    (fill_an_empty_pool, "the pooled names' sums cannot be right"),
    (lambda d: d.update(half_unit_level=0.5), "the half units are not the verifier's"),
    (lambda d: d["precision"].update(weight_values=1), "the published precision does not hold"),
    (lambda d: of(d, "cmc20").update(launch_date="2024-01-02"), "the launch date is not the verifier's"),
    (lambda d: of(d, "cmc100")["measures"].pop(2), "the sets of days measured"),
    (lambda d: of(d, "cmc100")["exact_weights"].update(verdict="explains"), "computed weights"),
]


@needs_export
@pytest.mark.parametrize(("edit", "said"), TAMPERS, ids=[f"{i}-{s}" for i, (_, s) in enumerate(TAMPERS)])
def test_a_rewritten_rounding_result_is_rejected(tmp_path: Any, edit: Edit, said: str) -> None:
    got = tampered(tmp_path, "rounding.json", edit)
    assert got[CHECK].status == "fail" and said in got[CHECK].detail, got[CHECK].detail
    assert got["export files"].status == "pass"  # re-sealed: not what catches it
