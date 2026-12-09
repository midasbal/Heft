"""The unseen-data view: what can be exported, and what stops it being rewritten.

The records here come from ONE REAL IN-SAMPLE DRY RUN (October 2026, `unseen.score(..., dry_run=True)`),
held in web/tests/fixtures/unseen-dry-run.json. It is not a result of the registered test.

DISCLOSED SYNTHETIC EDITS. No eligible rebalance exists yet, so to test what a real result goes through, some
tests take that dry run's measured rows and relabel them as a scoring of 1 December 2026 (`as_if_real`). Those
records exist only in temporary folders and temporary copies of the export. Nothing here is a result, and
nothing is written to prereg/results/. The verifier tampers are made in web/tests/unseen.test.ts too."""

from __future__ import annotations

import copy
import hashlib
import json
from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError

from heft import unseen, verify
from heft import verify_constants as K
from heft.config import data_paths
from heft.db import connect
from heft.export import export_all
from heft.export_schema import UnseenResultFile
from heft.unseen_export import (
    STATUS,
    UnseenExportError,
    build_unseen,
    derive_checks,
    registration_block,
    stage_of,
)

from .test_verifier_hardening import Edit, tampered
from .test_verify import COMMITTED_EXPORT, needs_export

CHECK = "value fingerprint"
FIXTURE = Path(__file__).resolve().parents[1] / "web" / "tests" / "fixtures" / "unseen-dry-run.json"
REGISTRATION_TEXT = unseen.REGISTRATION.read_bytes().decode()
REG = json.loads(REGISTRATION_TEXT)


def dry_run() -> dict[str, Any]:
    out: dict[str, Any] = json.loads(json.loads(FIXTURE.read_text())["results"][0]["text"])
    return out


def as_if_real(stage: str = "month", scored_at: str | None = None) -> dict[str, Any]:
    """SYNTHETIC: the dry run's rows relabelled as a scoring of the first eligible rebalance."""
    record = dry_run()
    record.update(in_sample_dry_run=False, rebalance="2026-12-01")
    record["scored_at"] = scored_at or (
        "2026-12-03T09:00:00Z" if stage == "rebalance" else "2027-01-02T09:00:00Z"
    )
    record["SYNTHETIC"] = "relabelled in-sample dry run, used by tests only"
    if stage == "rebalance":
        record["tests"] = [
            row
            if stage_of(row["id"]) == "rebalance"
            else {
                "id": row["id"],
                "kind": row["kind"],
                "result": "pending",
                "reason": "the month is not complete",
            }
            for row in record["tests"]
        ]
    return record


def name_of(record: dict[str, Any]) -> str:
    return f"{record['rebalance']}-{record['scored_at'].replace('-', '').replace(':', '')}.json"


def put(folder: Path, record: dict[str, Any], name: str | None = None) -> Path:
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / (name or name_of(record))
    path.write_text(json.dumps(record, indent=1) + "\n")
    return path


def test_the_constants_the_verifiers_hold_are_the_frozen_ones_and_the_registrations() -> None:
    assert hashlib.sha256(unseen.REGISTRATION.read_bytes()).hexdigest() == K.UNSEEN_REGISTRATION_SHA256
    assert list(unseen.MONTH_TESTS) == K.UNSEEN_MONTH_CHECKS
    assert unseen.ALPHA == K.UNSEEN_ALPHA and len(REG["tests"]) == K.UNSEEN_CHECKS
    assert STATUS == K.UNSEEN_STATUS
    for stage in ("rebalance", "month"):
        got = {c["scorable_from"] for c in derive_checks(REG, []) if c["stage"] == stage}
        assert got == {REG["scorable_from"][f"{stage}_stage_for_2026-12-01"]}


def test_the_view_fixture_is_a_dry_run_shaped_from_the_current_registration() -> None:
    fixture = json.loads(FIXTURE.read_text())
    entry = fixture["results"][0]
    assert entry["in_sample_dry_run"] is True and dry_run()["in_sample_dry_run"] is True
    assert entry["file"].startswith("DRY-RUN")
    assert fixture["registration"] == registration_block(REG, REGISTRATION_TEXT)
    assert fixture["checks"] == derive_checks(REG, [(entry["file"], dry_run())])


@needs_export
def test_the_committed_file_is_what_the_registration_and_results_folder_give() -> None:
    held = json.loads((COMMITTED_EXPORT / "unseen.json").read_text())
    assert held == json.loads(build_unseen().model_dump_json())


def test_the_readme_quotes_the_registrations_caveat_word_for_word_and_links_its_commit() -> None:
    readme = (unseen.REPO / "README.md").read_text()
    (caveat,) = [d for d in REG["disclosures"] if "daily-error bounds" in d]
    quoted = " ".join(line[2:] for line in readme.splitlines() if line.startswith("> "))
    assert caveat in " ".join(quoted.split())
    text = " ".join(readme.split())
    assert "https://github.com/midasbal/Heft/commit/e43750a4d83ccac58f15e12bc9908c919001df62" in text
    assert (
        "The commit is signed, but its date is the author's own: "
        "it is not independent proof of when the test was written"
    ) in text
    assert (
        "The repository was private until this project was submitted, so this condition was not met"
    ) in text
    assert "check the commit history" not in text


# ---- a dry run cannot be exported --------------------------------------------------------------------------


@pytest.mark.parametrize(
    "marker", [True, "false", 0, None, "absent"], ids=["true", "string", "zero", "null", "absent"]
)
def test_only_a_marker_that_is_exactly_false_gets_past_the_loader(tmp_path: Path, marker: object) -> None:
    """Everything else about the record is made to look real, so the marker is all that can stop it."""
    record = as_if_real()
    if marker == "absent":
        del record["in_sample_dry_run"]
    else:
        record["in_sample_dry_run"] = marker
    put(tmp_path, record)
    with pytest.raises(UnseenExportError, match="a dry run is never exported"):
        build_unseen(results=tmp_path)


def test_real_dry_run_output_dropped_into_the_results_folder_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The dry run exactly as the scorer returned it, under the name the scorer would have given it."""
    put(tmp_path / "results", dry_run())
    monkeypatch.setattr(unseen, "RESULTS", tmp_path / "results")
    with pytest.raises(UnseenExportError, match="a dry run is never exported"):
        build_unseen()


def test_and_it_stops_the_whole_export(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    paths = data_paths()
    if not paths.db.exists():
        pytest.skip("no local database")
    put(tmp_path / "results", dry_run())
    monkeypatch.setattr(unseen, "RESULTS", tmp_path / "results")
    conn = connect(paths.db)
    out = tmp_path / "export"
    try:
        with pytest.raises(UnseenExportError, match="a dry run is never exported"):
            export_all(conn, out)
    finally:
        conn.close()
    assert not (out / "unseen.json").exists() and not (out / "manifest.json").exists()


def test_the_export_type_cannot_hold_a_dry_run() -> None:
    fields = dict(
        file="x.json",
        sha256="0",
        text="{}",
        rebalance="2026-12-01",
        scored_at="x",
        eligible_rebalances_without_a_result=[],
    )
    UnseenResultFile(**fields, in_sample_dry_run=False)
    with pytest.raises(ValidationError):
        UnseenResultFile(**fields, in_sample_dry_run=True)


REFUSALS: list[tuple[str, dict[str, Any], str | None, str]] = [
    ("another registration", {"registration_sha256": "0" * 64}, None, "not scored against this registration"),
    ("an ineligible rebalance", {"rebalance": "2026-10-01"}, None, "not an eligible rebalance"),
    ("a name the scorer would not give", {}, "december.json", "the scorer would have named it"),
    (
        "a result dated too early",
        {"scored_at": "2027-01-01T23:59:59Z"},
        None,
        "before it could be on 2027-01-02",
    ),
]


@pytest.mark.parametrize(("_what", "change", "name", "said"), REFUSALS, ids=[r[0] for r in REFUSALS])
def test_other_files_that_must_not_be_published_are_refused(
    tmp_path: Path, _what: str, change: dict[str, Any], name: str | None, said: str
) -> None:
    record = {**as_if_real(), **change}
    put(tmp_path, record, name)
    with pytest.raises(UnseenExportError, match=said):
        build_unseen(results=tmp_path)


# ---- what real results become (synthetic records, disclosed above) -----------------------------------------


def test_a_rebalance_stage_result_fills_its_checks_and_leaves_the_month_pending(tmp_path: Path) -> None:
    put(tmp_path, as_if_real("rebalance"))
    view = build_unseen(results=tmp_path)
    assert {c.status for c in view.checks if c.stage == "month"} == {"pending"}
    assert "pending" not in {c.status for c in view.checks if c.stage == "rebalance"}


def test_both_scorings_are_kept_and_the_first_one_counts(tmp_path: Path) -> None:
    put(tmp_path, as_if_real("rebalance"))
    later = as_if_real("month")
    first_row = next(r for r in later["tests"] if r["id"] == "selection_matched.cmc100")
    first_row.update(value=97, result="FAIL")  # a later scoring that disagrees must not replace the first
    put(tmp_path, later)
    view = build_unseen(results=tmp_path)
    check = next(c for c in view.checks if c.id == "selection_matched.cmc100")
    assert [(o.result, o.counts) for o in check.outcomes] == [("pass", True), ("fail", False)]
    assert check.status == "pass"
    month = next(c for c in view.checks if c.id == "replica_mean_gap.cmc100")
    assert [(o.result, o.counts) for o in month.outcomes] == [("pass", True)]


# ---- the verifiers (the same edits as web/tests/unseen.test.ts) --------------------------------------------


def with_records(doc: Any, *records: dict[str, Any], keep_marker: bool = True) -> None:
    """Put records into an export copy consistently, so only the thing under test is wrong."""
    named = [(name_of(r), r) for r in records]
    doc["results"] = [
        {
            "file": name,
            "sha256": hashlib.sha256((json.dumps(r) + "\n").encode()).hexdigest(),
            "text": json.dumps(r) + "\n",
            "rebalance": r["rebalance"],
            "scored_at": r["scored_at"],
            "in_sample_dry_run": r["in_sample_dry_run"],
            "eligible_rebalances_without_a_result": r["eligible_rebalances_without_a_result"],
        }
        for name, r in named
    ]
    doc["checks"] = derive_checks(REG, named)


def first_check(doc: Any) -> Any:
    return doc["checks"][0]


def change_a_threshold(doc: Any) -> None:
    first_check(doc)["bound"] = 97


def change_a_date(doc: Any) -> None:
    first_check(doc)["scorable_from"] = "2026-12-01"


def change_the_registration(doc: Any) -> None:
    """The threshold loosened in the registration text AND in what is shown, with the stored hash updated."""
    text = doc["registration"]["text"].replace('"bound": 98,', '"bound": 90,', 1)
    assert text != doc["registration"]["text"]
    doc["registration"].update(text=text, sha256=hashlib.sha256(text.encode()).hexdigest())
    first_check(doc)["bound"] = 90


def flip_pending_to_pass(doc: Any) -> None:
    with_records(doc)  # nothing recorded, whatever the committed file holds by now
    first_check(doc)["status"] = "pass"


def invent_an_outcome(doc: Any) -> None:
    with_records(doc)
    c = first_check(doc)
    c["status"] = "pass"
    c["outcomes"] = [
        dict(
            rebalance="2026-12-01",
            scored_at="2026-12-03T09:00:00Z",
            file="x.json",
            result="pass",
            counts=True,
            value=99,
            reason=None,
            this_month=None,
            months_held=None,
            scored_months=None,
            probability=None,
        )
    ]


def date_a_result_early(doc: Any) -> None:
    with_records(doc, as_if_real("rebalance", scored_at="2026-12-02T23:00:00Z"))


def insert_a_dry_run(doc: Any) -> None:
    fixture = json.loads(FIXTURE.read_text())
    doc["results"], doc["checks"] = fixture["results"], fixture["checks"]


def hide_a_dry_run_marker(doc: Any) -> None:
    """The entry says it is real; the record inside it says it is a dry run."""
    insert_a_dry_run(doc)
    doc["results"][0]["in_sample_dry_run"] = False


def pass_a_failing_value(doc: Any) -> None:
    record = as_if_real()
    next(r for r in record["tests"] if r["id"] == "selection_matched.cmc100")["value"] = 97
    with_records(doc, record)


def alter_a_shown_value(doc: Any) -> None:
    with_records(doc, as_if_real())
    first_check(doc)["outcomes"][0]["value"] -= 1


TAMPERS: list[tuple[str, Edit, str]] = [
    ("a changed threshold", change_a_threshold, "a threshold or description is not the registration's"),
    ("a changed scorable-from date", change_a_date, "scorable-from date is not the registration's"),
    (
        "the registration itself changed",
        change_the_registration,
        "does not hash to the registered fingerprint",
    ),
    (
        "a pending check flipped to pass",
        flip_pending_to_pass,
        "shown as pass, which no recorded result gives",
    ),
    ("an outcome with no result file", invent_an_outcome, "outcomes shown are not the ones"),
    (
        "a result before its date",
        date_a_result_early,
        "shows a result before its scorable-from date 2026-12-03",
    ),
    ("a dry run", insert_a_dry_run, "is a dry run"),
    ("a dry run marked real outside", hide_a_dry_run_marker, "is a dry run"),
    ("a pass its value does not give", pass_a_failing_value, "which its own figures do not give"),
    ("a shown value changed", alter_a_shown_value, "outcomes shown are not the ones"),
]


@needs_export
@pytest.mark.parametrize(("_what", "edit", "said"), TAMPERS, ids=[t[0] for t in TAMPERS])
def test_a_rewritten_unseen_view_is_rejected(tmp_path: Path, _what: str, edit: Edit, said: str) -> None:
    got = tampered(tmp_path, "unseen.json", edit)
    assert got[CHECK].status == "fail" and said in got[CHECK].detail, got[CHECK].detail
    assert got["export files"].status == "pass" or "dry run" in said  # a dry run also fails the schema


# ---- what only `heft verify` in a checkout can see: the folder itself --------------------------------------


def folder_with(tmp: Path, *records: dict[str, Any]) -> Path:
    prereg = tmp / "prereg"
    (prereg / "results").mkdir(parents=True)
    (prereg / "unseen-rebalance-v1.json").write_bytes(unseen.REGISTRATION.read_bytes())
    for r in records:
        (prereg / "results" / name_of(r)).write_bytes((json.dumps(r) + "\n").encode())
    return prereg


def problems_for(tmp: Path, edit: Edit, prereg: Path, monkeypatch: pytest.MonkeyPatch) -> str:
    monkeypatch.setattr(verify, "PREREG", prereg)
    export = tmp / "export"
    export.mkdir()
    doc = json.loads((COMMITTED_EXPORT / "unseen.json").read_text())
    edit(doc)
    (export / "unseen.json").write_text(json.dumps(doc))
    problems, lines = verify._check_unseen(export)
    return "; ".join(problems) or "; ".join(lines)


@needs_export
def test_a_result_made_up_with_matching_figures_is_not_in_the_folder(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    said = problems_for(tmp_path, lambda d: with_records(d, as_if_real()), folder_with(tmp_path), monkeypatch)
    assert "shown, but there is no such file in prereg/results/" in said


@needs_export
def test_a_result_left_out_of_the_export_is_found(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    prereg = folder_with(tmp_path, as_if_real())
    said = problems_for(tmp_path, lambda d: with_records(d), prereg, monkeypatch)
    assert "a result in prereg/results/ is not shown" in said


@needs_export
def test_a_result_that_differs_from_its_file_is_found(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    prereg = folder_with(tmp_path, as_if_real())
    changed = copy.deepcopy(as_if_real())
    changed["detail"]["edited"] = 1
    said = problems_for(tmp_path, lambda d: with_records(d, changed), prereg, monkeypatch)
    assert "differs from its file in prereg/results/" in said


@needs_export
def test_matching_results_pass_and_without_a_folder_the_line_says_so(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    record = as_if_real()
    (tmp_path / "a").mkdir()
    prereg = folder_with(tmp_path / "a", record)
    said = problems_for(tmp_path / "a", lambda d: with_records(d, record), prereg, monkeypatch)
    assert "compared with prereg/results/ (1 files)" in said and "1 result files, 0 checks pending" in said
    (tmp_path / "b").mkdir()
    said = problems_for(tmp_path / "b", lambda d: with_records(d, record), tmp_path / "nowhere", monkeypatch)
    assert "were not compared with the folder" in said
