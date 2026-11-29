"""The verifiers do not take their rules from the file they check, and one check's failure stops no other.

Every tampered export here is built at test time from the real committed one: a deliberate edit to a
throwaway copy, with the manifest re-sealed so that the file hashes cannot be what catches it. The same edits
are made in web/tests/hardening.test.ts for the browser's checks."""

from __future__ import annotations

import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from heft import verify, verify_constants
from heft.config import Paths

from .test_verify import COMMITTED_EXPORT, copy_export, needs_export, refresh_manifest

Edit = Callable[[Any], object]
EXPORT_NAMES = [name for name, _ in verify.EXPORT_CHECKS]


def tampered(tmp: Path, file: str, edit: Edit) -> dict[str, verify.Check]:
    export = copy_export(tmp)
    doc = json.loads((export / file).read_text())
    edit(doc)
    (export / file).write_text(json.dumps(doc, separators=(",", ":"), ensure_ascii=False))
    refresh_manifest(export, file)
    checks = verify.run_offline(Paths(tmp / "no-archive"), export)
    assert verify.exit_code(checks) == 1, "a tampered export must make `heft verify` exit non-zero"
    return {c.name: c for c in checks}


def row(doc: Any, rule: str) -> Any:
    return next(r for r in doc["rows"] if r["id"] == rule)


def rewrite_a_verdict(doc: Any) -> None:
    """Lower one rule's own pass mark, call it a pass, and fix the counts so they still agree."""
    r = row(doc, "selection_cmc20")
    assert r["result"] == "partial"
    r["pass_at"], r["result"] = 0.9, "pass"
    doc["pass_count"] += 1
    doc["partial_count"] -= 1


@needs_export
def test_a_loosened_pass_mark_with_matching_verdict_and_counts_is_rejected(tmp_path: Path) -> None:
    bad = tampered(tmp_path, "conformance.json", rewrite_a_verdict)["methodology conformance"]
    assert bad.status == "fail"
    assert "stored grading limits differ" in bad.detail or "grades partial" in bad.detail


@needs_export
def test_a_verdict_rewritten_without_touching_the_limits_is_rejected_too(tmp_path: Path) -> None:
    def edit(doc: Any) -> None:
        row(doc, "selection_cmc20")["result"] = "pass"
        doc["pass_count"] += 1
        doc["partial_count"] -= 1

    bad = tampered(tmp_path, "conformance.json", edit)["methodology conformance"]
    assert bad.status == "fail" and "graded pass but the number grades partial" in bad.detail


@needs_export
def test_a_loosened_tail_size_is_rejected_where_it_is_stored_and_where_it_is_used(tmp_path: Path) -> None:
    def edit(doc: Any) -> None:  # the day after a rebalance: tail.n is the bound the ablation check used
        doc["days"]["2024-02-02"]["tail"]["n"] += 1

    got = tampered(tmp_path, "attribution/cmc20.json", edit)
    assert (
        got["attribution by hand"].status == "fail" and "the tail says" in got["attribution by hand"].detail
    )
    assert got["input ablation"].status == "fail"
    assert "tail size differs" in got["input ablation"].detail
    # the bound is not loosened by what the file says
    assert any(
        "CMC20: 35 baseline baskets agree" in f and "exactly" in f for f in got["input ablation"].figures
    )


@needs_export
@pytest.mark.parametrize(("field", "value"), [("max_median_gap", 0.011), ("min_separation", 1.0)])
def test_a_loosened_alignment_limit_is_rejected(tmp_path: Path, field: str, value: float) -> None:
    bad = tampered(tmp_path, "alignment.json", lambda d: d.update({field: value}))["listing alignment"]
    assert bad.status == "fail" and f"stored {field}" in bad.detail


def period(doc: Any) -> Any:
    return doc["pairing_comparison"]["periods"][0]


# every other value a verifier uses as a limit, boundary or sample definition: (file, edit, check that fails)
STORED_LIMITS: dict[str, tuple[str, Edit, str]] = {
    "partial_at": (
        "conformance.json",
        lambda d: row(d, "base_level").update(partial_at=9.0),
        "methodology conformance",
    ),
    "higher_is_better": (
        "conformance.json",
        lambda d: row(d, "base_level").update(higher_is_better=True),
        "methodology conformance",
    ),
    "an extra row": (
        "conformance.json",
        lambda d: d["rows"].append(dict(d["rows"][0], id="invented")),
        "methodology conformance",
    ),
    "a rule's stored numerator": (
        "conformance.json",
        lambda d: row(d, "member_count").update(numerator=1054.0),
        "methodology conformance",
    ),
    "a numerator where there is none": (
        "conformance.json",
        lambda d: row(d, "base_level").update(numerator=1.0),
        "methodology conformance",
    ),
    "the rule's basket size on a date": (
        "conformance.json",
        lambda d: d["selection"][0]["dates"][2].update(n_rule=99),
        "methodology conformance",
    ),
    "the comparison's exact-date count": (
        "conformance.json",
        lambda d: d["pairing_comparison"]["selection"][0].update(exact_dates=35),
        "methodology conformance",
    ),
    "a comparison recurring miss": (
        "conformance.json",
        lambda d: d["pairing_comparison"]["selection"][1]["recurring_misses"][0].update(dates_missing=1),
        "methodology conformance",
    ),
    "selection top_n": (
        "conformance.json",
        lambda d: d["selection"][1].update(top_n=19),
        "methodology conformance",
    ),
    "a dropped 5-minute window": (
        "conformance.json",
        lambda d: d["intraday"]["windows"].pop(),
        "methodology conformance",
    ),
    "a period's bound": (
        "conformance.json",
        lambda d: period(d).update(first_date="2023-01-01"),
        "methodology conformance",
    ),
    "event threshold, lowered": (
        "supply_events.json",
        lambda d: d.update(threshold_bp=1.0),
        "supply events and provenance",
    ),
    "weight threshold": (
        "attribution/cmc100.json",
        lambda d: d.update(weight_threshold_pct=1.0),
        "attribution by hand",
    ),
    "histogram edges": (
        "replica.json",
        lambda d: d["variants"][0]["hist"]["edges_bp"].__setitem__(1, 1.5),
        "first-principles replica",
    ),
    "published size": (
        "replica.json",
        lambda d: d["variants"][0]["windows"][3].update(published_n=999),
        "first-principles replica",
    ),
    "launch date": (
        "budget.json",
        lambda d: d["regimes"][0].update(launch_date="2025-03-01"),
        "error budget",
    ),
    "a dropped profile day": (
        "budget.json",
        lambda d: d["divisor"]["month_profile_bp"].pop(),
        "error budget",
    ),
    "a dropped alignment offset": (
        "alignment.json",
        lambda d: d["dates"][5]["stats"].pop(1),
        "listing alignment",
    ),
}


@needs_export
@pytest.mark.parametrize("case", list(STORED_LIMITS))
def test_no_stored_limit_boundary_or_sample_is_trusted(tmp_path: Path, case: str) -> None:
    file, edit, check = STORED_LIMITS[case]
    assert tampered(tmp_path, file, edit)[check].status == "fail", case


# ---- crash isolation ---------------------------------------------------------------------------------------


@needs_export
def test_a_tamper_that_crashes_a_check_fails_it_and_every_check_still_reports(tmp_path: Path) -> None:
    """This edit stopped the whole run before: an unknown index code in ablation.json."""
    got = tampered(tmp_path, "ablation.json", lambda d: d["indices"][0].update(index_code="cmc100x"))
    assert got["input ablation"].status == "fail"
    assert got["input ablation"].detail.startswith("check crashed: KeyError: ")
    assert [n for n in got][: len(EXPORT_NAMES)] == EXPORT_NAMES and len(got) == len(EXPORT_NAMES) + 4
    assert all(got[n].status == "pass" for n in EXPORT_NAMES if n != "input ablation")


@needs_export
def test_any_exception_is_a_failure_never_a_pass_or_a_skip(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    def boom(_export: Path) -> verify.Check:
        raise ZeroDivisionError("deliberate\nand on two lines")

    monkeypatch.setattr(verify, "check_budget", boom)
    checks = verify.run_offline(Paths(tmp_path / "none"), COMMITTED_EXPORT)
    got = {c.name: c for c in checks}
    assert got["error budget"].status == "fail"
    assert got["error budget"].detail == "check crashed: ZeroDivisionError: deliberate and on two lines"
    assert verify.exit_code(checks) == 1 and "RESULT: FAIL" in verify.render(checks)
    assert sum(c.status == "pass" for c in checks) == len(EXPORT_NAMES)  # ten export checks and the excerpt


@needs_export
def test_a_failed_file_check_does_not_hide_the_others(tmp_path: Path) -> None:
    export = copy_export(tmp_path)
    (export / "budget.json").write_text("{not json")
    got = {c.name: c for c in verify.run_offline(Paths(tmp_path / "none"), export)}
    assert [n for n in got][: len(EXPORT_NAMES)] == EXPORT_NAMES
    assert got["export files"].status == "fail" and got["error budget"].status == "fail"
    assert got["error budget"].detail.startswith("check crashed: ")
    assert got["headline numbers"].status == "pass"
    assert not any(got[n].status == "skip" for n in EXPORT_NAMES)


# ---- the two copies of the constants -----------------------------------------------------------------------


def test_the_snapshot_the_browser_is_held_to_is_the_python_constants() -> None:
    assert verify_constants.SNAPSHOT.read_text() == verify_constants.snapshot_text(), (
        "run `python -m heft.verify_constants` and update web/src/verify/constants.ts to match"
    )


@needs_export
def test_the_published_files_store_exactly_the_verifier_s_limits() -> None:
    read = lambda name: json.loads((COMMITTED_EXPORT / name).read_text())  # noqa: E731
    rows = {
        r["id"]: (r["pass_at"], r["partial_at"], r["higher_is_better"])
        for r in read("conformance.json")["rows"]
    }
    assert rows == verify_constants.RULES
    al = read("alignment.json")
    assert (al["max_median_gap"], al["min_separation"]) == (
        verify_constants.ALIGNMENT_MAX_MEDIAN_GAP,
        verify_constants.ALIGNMENT_MIN_SEPARATION,
    )
    assert read("supply_events.json")["threshold_bp"] == verify_constants.SUPPLY_EVENT_THRESHOLD_BP
