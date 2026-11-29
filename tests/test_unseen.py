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

from heft import cli, unseen
from heft.client import CMCError, RetryableHTTPError
from heft.config import data_paths
from heft.engine import METHOD_VERSION, replica
from heft.fingerprint import compute_fingerprint, compute_registered_fingerprint, rebuilt_from_archive

from .conftest import load_body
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


@needs_export
def test_the_export_is_recognised_as_the_registered_dataset_only_if_every_section_is(
    reg: dict[str, Any], tmp_path: Path
) -> None:
    """The registration records heft-values-1; the export carries heft-values-2. A silent skip of the
    cross-check would leave `unseen check` saying "intact" while comparing nothing."""
    fp = json.loads((COMMITTED_EXPORT / "fingerprint.json").read_text())
    held = {n: s["sha256"] for n, s in fp["sections"].items()}
    assert held == unseen.IN_SAMPLE_VALUES_2
    registered = reg["in_sample"]["fingerprint_sections"]
    assert (held["core"], held["names"]) == (registered["core"], registered["names"])
    for section in held:
        other = tmp_path / section
        shutil.copytree(COMMITTED_EXPORT, other)
        changed = copy.deepcopy(fp)
        changed["sections"][section]["sha256"] = "0" * 64
        (other / "fingerprint.json").write_text(json.dumps(changed))
        problems, checked = unseen.check_against_export(reg, other)
        assert problems == [] and "no longer the in-sample dataset" in checked[0], section


@pytest.mark.skipif(not data_paths().db.exists(), reason="no local heft archive")
def test_one_archive_gives_the_registered_fingerprint_and_the_current_one(reg: dict[str, Any]) -> None:
    """What ties IN_SAMPLE_VALUES_2 to the registration: both formats from the same rebuilt values."""
    with rebuilt_from_archive(data_paths().root) as conn:
        earlier, current = compute_registered_fingerprint(conn), compute_fingerprint(conn)
    assert earlier.overall == reg["in_sample"]["fingerprint_overall"]
    assert {n: s.sha256 for n, s in earlier.sections.items()} == reg["in_sample"]["fingerprint_sections"]
    assert {n: s.sha256 for n, s in current.sections.items()} == unseen.IN_SAMPLE_VALUES_2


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


# ---- resuming a stopped fetch ---------------------------------------------------------------------------
# The stub transport below only decides what succeeds. The one body it ever returns is a real recorded index
# response (a committed fixture); the runs stop before anything is normalised, and no market data is made up.


class Scripted(httpx.AsyncBaseTransport):
    """Answers the first CMC100 index request with the fixture body; every later request gets `then`."""

    def __init__(self, then: int, first_ok: bool = True) -> None:
        self.then, self.first_ok, self.paths = then, first_ok, []  # type: ignore[var-annotated]

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        self.paths.append(str(request.url))  # the whole request: windows share a path
        if self.first_ok and len(self.paths) == 1:
            return httpx.Response(200, content=load_body("index_cmc100.json.gz"), request=request)
        body = b'{"status":{"error_code":"%d","error_message":"scripted","credit_count":0}}' % self.then
        return httpx.Response(self.then, content=body, request=request)


def fetch(into: Path, transport: httpx.AsyncBaseTransport, r: date, stage: str, **kw: Any) -> Any:
    return asyncio.run(
        unseen.fetch_window(
            into, r, stage, today=date(2027, 3, 1), transport=transport, wait=lambda _s: 0, **kw
        )
    )


def test_a_run_that_exhausts_its_retries_resumes_without_asking_again(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(unseen, "KEYLESS_INTERVAL_S", 0.0)
    into, r = tmp_path / "w", date(2026, 12, 1)
    first = Scripted(then=500)
    with pytest.raises(RetryableHTTPError):
        fetch(into, first, r, "month")
    assert len(first.paths) == 1 + 12  # one answered, then the second request failed all its attempts
    assert json.loads((into / unseen.WINDOW_MARKER).read_text()) == {
        "kind": "heft-unseen-window",
        "rebalance": "2026-12-01",
        "stage": "month",
    }
    second = Scripted(then=400, first_ok=False)  # refuse the first thing it asks for, to see what that is
    with pytest.raises(CMCError):
        fetch(into, second, r, "month", resume=True)
    assert len(second.paths) == 1 and first.paths[0] != second.paths[0] == first.paths[1]


def test_resume_never_mixes_rebalances_or_stages_and_refuses_before_asking(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(unseen, "KEYLESS_INTERVAL_S", 0.0)
    into, r = tmp_path / "w", date(2026, 12, 1)
    with pytest.raises(RetryableHTTPError):
        fetch(into, Scripted(then=500), r, "month")
    held = {p: p.read_bytes() for p in into.rglob("*.json*")}

    def untouched(match: str, where: Path, rebalance: date, stage: str, **kw: Any) -> None:
        transport = Scripted(then=500)
        with pytest.raises(unseen.UnseenError, match=match):
            fetch(where, transport, rebalance, stage, **kw)
        assert transport.paths == []  # refused before any request

    untouched("holds another fetch", into, date(2027, 1, 1), "month", resume=True)
    untouched("holds another fetch", into, r, "rebalance", resume=True)
    untouched("pass --resume", into, r, "month")
    untouched("holds another fetch", into, r, "rebalance")
    other = tmp_path / "someone-elses"  # e.g. a heft refetch, or a working data directory
    other.mkdir()
    (other / "REFETCH.json").write_text('{"start": "2024-01-01"}')
    untouched("was not made by", other, r, "month", resume=True)
    untouched("was not made by", other, r, "month")
    assert [p.name for p in other.iterdir()] == ["REFETCH.json"]
    untouched("nothing to resume", tmp_path / "empty-target", r, "month", resume=True)
    assert not (tmp_path / "empty-target").exists()
    assert {p: p.read_bytes() for p in into.rglob("*.json*")} == held


def test_the_command_says_how_to_continue_when_it_gives_up(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    async def gives_up(*_a: Any, **_k: Any) -> Any:
        raise RetryableHTTPError(500, None)

    monkeypatch.setattr(unseen, "fetch_window", gives_up)
    into = str(tmp_path / "w")
    code = cli.main(["unseen", "fetch", "--rebalance", "2026-12-01", "--stage", "month", "--into", into])
    err = capsys.readouterr().err
    assert code == 2 and f"--stage month --into {into} --resume" in err


def test_resume_is_outside_the_frozen_code() -> None:
    pinned = unseen.load_registration()["frozen_code"]
    assert "heft.unseen.window_plan" in pinned
    for name in ("fetch_window", "prepare_window_dir"):
        assert f"heft.unseen.{name}" not in pinned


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
