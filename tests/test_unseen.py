"""The pre-registered unseen-data test: the registration is intact and cannot be quietly changed, the
comparison does what the rules say, and the harness records without overwriting.

Tests on the committed export run on any checkout; those that measure real history need the local archive.
Where a test needs a "new" value or a changed rule, it edits a throwaway copy and says so."""

from __future__ import annotations

import asyncio
import copy
import json
import math
import shutil
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any

import httpx
import pytest

from heft import unseen
from heft.client import CMCError
from heft.config import data_paths
from heft.engine import METHOD_VERSION, replica
from heft.fingerprint import rebuilt_from_archive

from .test_verify import COMMITTED_EXPORT, needs_export

LOCAL = data_paths()
needs_local = pytest.mark.skipif(not LOCAL.db.exists(), reason="no local heft archive")
README = Path(__file__).resolve().parents[1] / "README.md"


@pytest.fixture(scope="module")
def reg() -> dict[str, Any]:
    return unseen.load_registration()


def by_id(registration: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {t["id"]: t for t in registration["tests"]}


# ---- the freeze: these fail if the method or a threshold moves ------------------------------------------


def test_the_registration_is_intact_with_the_code_as_it_is(reg: dict[str, Any]) -> None:
    """If this fails after a code change, the frozen method was altered. Do not regenerate the pin: a
    changed method needs a NEW registration, which can only judge later rebalances."""
    assert unseen.check_registration(reg) == []
    assert (reg["model"]["method_version"], METHOD_VERSION, reg["model"]["pairing_k"]) == ("m3.1", "m3.1", 0)
    assert reg["first_eligible_rebalance"] == "2026-12-01"
    assert "not to be changed in response to results" in reg["model"]["change_policy"]


@needs_export
def test_the_recorded_history_is_the_published_exports(reg: dict[str, Any]) -> None:
    problems, checked = unseen.check_against_export(reg, COMMITTED_EXPORT)
    assert problems == [] and len(checked) == 6


def test_every_bound_is_the_worst_of_its_history_and_every_rate_follows(reg: dict[str, Any]) -> None:
    tests = by_id(reg)
    assert len(tests) == 15
    bounds = {
        "selection_matched.cmc100": 98,
        "selection_matched.cmc20": 18,
        "alignment_median_gap": 0.000214,
        "alignment_separation": 75.46,
        "replica_mean_gap.cmc100": 0.1428,
        "replica_mean_gap.cmc20": 0.1460,
        "replica_daily_error.cmc100": 0.0621,
        "replica_daily_error.cmc20": 0.1005,
        "reconstruction_daily_error.cmc100": 0.0618,
        "reconstruction_daily_error.cmc20": 0.1027,
    }
    for tid, want in bounds.items():
        assert tests[tid]["bound"] == pytest.approx(want, rel=1e-3), tid
    rates = {
        "pairing_k0_at_least_k1.cmc100": (21, 35, 4),
        "pairing_k0_at_least_k1.cmc20": (32, 35, 2),
        "frozen_misses_more.cmc100": (31, 34, 2),
        "frozen_misses_more.cmc20": (25, 34, 3),
    }
    for tid, (yes, n, months) in rates.items():
        t = tests[tid]
        assert (t["yes"], t["n"], t["months_needed_to_reject"]) == (yes, n, months), tid
        assert t["p"] == (yes + 1) / (n + 2)
    assert reg["chance_of_some_failure_with_nothing_changed"]["upper_bound_if_exchangeable"] == 0.284


@needs_export
def test_a_loosened_bound_or_rewritten_history_is_caught(reg: dict[str, Any]) -> None:
    loose = copy.deepcopy(reg)
    by_id(loose)["selection_matched.cmc100"]["bound"] = 90
    assert any("not the worst value" in p for p in unseen.check_registration(loose))
    # the bound AND the history changed together, consistently: the published export still disagrees
    forged = copy.deepcopy(reg)
    t = by_id(forged)["selection_matched.cmc100"]
    t["history"][2][1] = t["bound"] = 90
    assert unseen.check_registration(forged) == []
    assert any(
        "differs from conformance.json" in p for p in unseen.check_against_export(forged, COMMITTED_EXPORT)[0]
    )
    for key in ("p", "months_needed_to_reject"):
        bent = copy.deepcopy(reg)
        by_id(bent)["frozen_misses_more.cmc100"][key] = 7
        assert unseen.check_registration(bent) != []
    wider = copy.deepcopy(reg)
    wider["data_limits"]["max_held_names_without_quote.cmc100"]["bound"] = 50
    assert unseen.check_registration(wider) != []


def test_a_change_to_frozen_logic_is_detected_and_refuses_to_score(
    reg: dict[str, Any], monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    def looser(tag: str) -> bool:  # a "small improvement" to the exclusion rule
        return "stablecoin" in tag

    looser.__name__ = "is_excluded_tag"
    monkeypatch.setattr(replica, "is_excluded_tag", looser)
    problems = unseen.check_registration(reg)
    assert any("FROZEN CODE CHANGED" in p and "is_excluded_tag" in p for p in problems)
    with pytest.raises(unseen.UnseenError, match="not intact, nothing was scored"):
        unseen.score(tmp_path, date(2026, 12, 1), results=tmp_path / "results")
    assert not (tmp_path / "results").exists()


def test_the_pin_ignores_comments_and_docstrings_but_not_logic() -> None:
    def a(x: int) -> int:
        return x + 1

    def b(x: int) -> int:
        """Another docstring."""
        # and a comment
        return x + 1

    def c(x: int) -> int:
        return x + 2

    b.__name__ = c.__name__ = "a"
    same = unseen._canonical_ast(__import__("ast").parse("def a(x):\n return x+1").body[0])
    assert same == unseen._canonical_ast(
        __import__("ast").parse('def a(x):\n """d"""\n return x + 1  # c').body[0]
    )
    assert same != unseen._canonical_ast(__import__("ast").parse("def a(x):\n return x+2").body[0])


# ---- the comparison rules ------------------------------------------------------------------------------


def test_equal_to_the_worst_passes_and_beyond_it_fails() -> None:
    assert unseen.level_passes(98, 98, "at_least") and not unseen.level_passes(97, 98, "at_least")
    assert unseen.level_passes(0.1, 0.1, "at_most")
    assert not unseen.level_passes(math.nextafter(0.1, 1), 0.1, "at_most")


def test_frequency_claims_cannot_be_rejected_before_there_are_enough_months() -> None:
    p = 32 / 36  # frozen supply, CMC100
    assert unseen.months_needed(p) == 2
    assert unseen.frequency_status(0, 1, p)[0] == "cannot reject yet"
    assert unseen.frequency_status(0, 2, p)[0] == "rejected"
    assert unseen.frequency_status(2, 2, p)[0] == "not rejected"
    assert unseen.binomial_cdf(2, 6, 0.75) == pytest.approx(0.0376, abs=1e-4)


def test_evaluate_marks_pass_fail_pending_and_thin_data(reg: dict[str, Any]) -> None:
    """Hand-made measurements fed to the comparison; no market data is invented or recorded."""
    values = {
        "selection_matched.cmc100": 97,
        "selection_matched.cmc20": 18,
        "alignment_closest_is_d_plus_1": False,
        "replica_mean_gap.cmc100": 0.05,
        "replica_mean_gap.cmc20": 0.05,
        "frozen_misses_more.cmc100": False,
    }
    earlier = {"frozen_misses_more.cmc100": [("2026-12-01", False)]}
    detail = {"max_held_names_without_quote.cmc20": 3, "min_alignment_names": 99}
    rows = {r["id"]: r for r in unseen.evaluate(reg, values, {}, detail, earlier, "2027-01-01")}
    assert rows["selection_matched.cmc100"]["result"] == "FAIL"
    assert rows["selection_matched.cmc20"]["result"] == "pass"
    assert rows["alignment_closest_is_d_plus_1"]["result"] == "FAIL"
    assert rows["replica_mean_gap.cmc100"]["result"] == "pass"
    assert rows["replica_mean_gap.cmc20"]["result"] == "not scorable"  # never a pass on thin data
    assert rows["frozen_misses_more.cmc100"]["result"] == "FAIL"  # two months, none held
    assert rows["frozen_misses_more.cmc20"]["result"] == "not scorable"  # every month test of that index
    assert rows["replica_daily_error.cmc100"]["result"] == "pending"  # simply not measured yet
    thin = unseen.evaluate(
        reg, {"alignment_median_gap": 1e-5}, {}, {"min_alignment_names": 40}, {}, "2027-01-01"
    )
    assert next(r for r in thin if r["id"] == "alignment_median_gap")["result"] == "not scorable"


def test_only_the_first_result_counts_and_skipped_months_are_listed(tmp_path: Path) -> None:
    def result(name: str, rebalance: str, at: str, value: bool) -> None:
        row = {"id": "frozen_misses_more.cmc100", "kind": "frequency", "value": value}
        (tmp_path / name).write_text(json.dumps({"rebalance": rebalance, "scored_at": at, "tests": [row]}))

    result("a.json", "2026-12-01", "2027-01-02T00:00:00Z", False)
    result("b.json", "2026-12-01", "2027-01-09T00:00:00Z", True)  # a later re-run cannot replace it
    result("c.json", "2027-02-01", "2027-03-02T00:00:00Z", True)
    earlier, gaps = unseen.earlier_results(tmp_path, "2027-03-01")
    assert earlier["frozen_misses_more.cmc100"] == [("2026-12-01", False), ("2027-02-01", True)]
    assert gaps == ["2027-01-01"]


def test_nothing_is_fetched_before_the_data_can_exist(tmp_path: Path) -> None:
    plan = unseen.window_plan(date(2026, 12, 1), "rebalance")
    assert [d.isoformat() for d in plan["listings"]] == ["2026-11-30", "2026-12-01"]
    assert plan["available_from"].isoformat() == "2026-12-03"
    month = unseen.window_plan(date(2026, 12, 1), "month")
    assert [d.isoformat() for d in month["listings"]] == ["2026-11-30", "2026-12-01", "2026-12-31"]
    assert month["available_from"].isoformat() == "2027-01-02"
    with pytest.raises(unseen.UnseenError, match="not complete before 2026-12-03"):
        asyncio.run(
            unseen.fetch_window(tmp_path / "w", date(2026, 12, 1), "rebalance", today=date(2026, 12, 2))
        )
    assert not (tmp_path / "w").exists()


def test_the_fetch_uses_the_public_routes_and_sends_no_key(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The fetch has never run live. This shows only how it would ask: the first request is captured and
    refused here, so nothing leaves the machine and no market data is involved."""
    monkeypatch.setenv("CMC_API_KEY", "must-not-be-sent")
    seen: list[httpx.Request] = []

    def refuse(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(
            400, content=b'{"status":{"error_code":"400","error_message":"refused by the test"}}'
        )

    with pytest.raises(CMCError):
        asyncio.run(
            unseen.fetch_window(
                tmp_path / "w", date(2026, 12, 1), "rebalance", today=date(2026, 12, 3),
                transport=httpx.MockTransport(refuse),
            )
        )  # fmt: skip
    (request,) = seen
    assert request.url.path.startswith("/public-api/v3/index/")
    assert "x-cmc_pro_api_key" not in request.headers and "must-not-be-sent" not in str(request.headers)


# ---- on the real history -------------------------------------------------------------------------------


@needs_local
def test_the_whole_recorded_history_recomputes(reg: dict[str, Any]) -> None:
    with rebuilt_from_archive(LOCAL.root) as conn:
        assert unseen.compare_history(reg, conn) == []


@needs_local
def test_a_dry_run_reproduces_history_records_nothing_and_ignores_the_pairing_override(
    reg: dict[str, Any], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("HEFT_RANK_STAMP_OFFSET", "1")  # must have no effect on the frozen test
    before = unseen.REGISTRATION.read_bytes()
    result = unseen.score(LOCAL.root, date(2026, 10, 1), dry_run=True, results=tmp_path / "results")
    history = {t["id"]: dict((u, v) for u, v in t["history"]) for t in reg["tests"]}
    measured = [r for r in result["tests"] if "value" in r]
    assert len(measured) == 15
    for row in measured:
        want = history[row["id"]]["2026-10-01"]
        assert row["value"] == (pytest.approx(want, rel=1e-12) if isinstance(want, float) else want), row[
            "id"
        ]
    assert "IN-SAMPLE DRY RUN" in unseen.render(result)
    assert not (tmp_path / "results").exists() and unseen.REGISTRATION.read_bytes() == before


@needs_local
def test_a_real_score_is_recorded_once_and_never_overwritten(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """To exercise the recording path before any unseen data exists, a COPY of the registration and the
    first eligible date are moved back to a past month. Nothing here is a result."""
    moved = copy.deepcopy(unseen.load_registration())
    moved["first_eligible_rebalance"] = "2026-10-01"
    path = tmp_path / "registration.json"
    path.write_text(json.dumps(moved))
    monkeypatch.setattr(unseen, "FIRST_ELIGIBLE", date(2026, 10, 1))
    now = datetime(2027, 1, 2, 12, 0, tzinfo=UTC)
    kwargs: dict[str, Any] = {"registration_path": path, "results": tmp_path / "results", "now": now}
    first = unseen.score(LOCAL.root, date(2026, 10, 1), **kwargs)
    written = Path(first["written_to"])
    kept = written.read_bytes()
    assert json.loads(kept)["eligible_rebalances_without_a_result"] == []
    with pytest.raises(FileExistsError):
        unseen.score(LOCAL.root, date(2026, 10, 1), **kwargs)
    assert written.read_bytes() == kept
    shutil.rmtree(tmp_path / "results")


def test_no_result_has_been_recorded_yet_and_the_readme_states_the_condition() -> None:
    if date.today() < date(2026, 12, 3):  # before any eligible data can exist
        assert not list(unseen.RESULTS.glob("*.json"))
    text = " ".join(README.read_text().split())
    assert "before 2026-12-01 00:00 UTC" in text
    assert "One rebalance is limited evidence" in text and "pass or fail" in text
