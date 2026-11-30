"""The unseen-data test as the explorer shows it: built from the registration and `prereg/results/`, and from
nothing else. It measures nothing and judges nothing: every outcome is copied from a result file.

A DRY RUN CANNOT BE EXPORTED. `heft unseen score --in-sample-dry-run` writes no file and marks what it
returns with `in_sample_dry_run: true`. Two things stop such a record all the same. The export's type for a
result file only admits the literal `false`. And `read_record` refuses any file whose marker is not exactly
`false`, along with one that is scored against another registration, for a rebalance that is not eligible,
under a name the scorer would not have given it, or with an outcome dated before the data for it could exist.
A refused file stops the whole export. It is never skipped, because skipping could drop a failure without a
word.

Every outcome of every file is kept. The registration counts the first scored result of a rebalance and
stage, so for one check and one rebalance the FIRST outcome that is not "pending" counts, "not scorable"
included, and any later one is shown beside it. (The frozen tally of yes/no months, `unseen.earlier_results`,
takes the first record that has a VALUE; the two differ only if a first scoring was not scorable and a later
one was not.)
"""

from __future__ import annotations

import hashlib
import json
from datetime import date
from pathlib import Path
from typing import Any

from heft import unseen
from heft.export_schema import (
    UnseenCheck,
    UnseenData,
    UnseenOutcome,
    UnseenRegistration,
    UnseenResultFile,
)

# a result file's word -> the status shown. "pending" is not an outcome.
STATUS = {
    "pass": "pass",
    "FAIL": "fail",
    "not scorable": "unscorable",
    "cannot reject yet": "cannot_reject_yet",
}


class UnseenExportError(ValueError):
    """A file in the results folder must not be published as a result."""


def stage_of(test_id: str) -> str:
    return "month" if test_id.split(".")[0] in unseen.MONTH_TESTS else "rebalance"


def scorable_from(rebalance: date, stage: str) -> date:
    """The first day on which every value the stage needs exists: the scorer's own rule."""
    day: date = unseen.window_plan(rebalance, stage)["available_from"]
    return day


def read_record(
    path: Path, registration: dict[str, Any], registration_sha256: str
) -> tuple[str, dict[str, Any]]:
    """(the file's exact text, its record), or UnseenExportError saying why it cannot be published."""

    def refuse(why: str) -> UnseenExportError:
        return UnseenExportError(f"{path.name}: {why}; nothing was exported")

    try:
        text = path.read_bytes().decode("utf-8")
        record = json.loads(text)
        if not isinstance(record, dict):
            raise ValueError("not an object")
    except (OSError, ValueError) as exc:
        raise refuse(f"unreadable ({exc})") from exc
    if record.get("in_sample_dry_run") is not False:
        raise refuse(
            "not marked as a real result (in_sample_dry_run is not false): a dry run is never exported"
        )
    if (record.get("registration"), record.get("registration_sha256")) != (
        registration["registration"],
        registration_sha256,
    ):
        raise refuse("it was not scored against this registration")
    rebalance = date.fromisoformat(record["rebalance"])
    if rebalance.day != 1 or rebalance < date.fromisoformat(registration["first_eligible_rebalance"]):
        raise refuse(f"{rebalance} is not an eligible rebalance")
    scored_at = record["scored_at"]
    expected = f"{record['rebalance']}-{scored_at.replace('-', '').replace(':', '')}.json"
    if path.name != expected:
        raise refuse(f"the scorer would have named it {expected}")
    kinds = {t["id"]: t["kind"] for t in registration["tests"]}
    ids = [row["id"] for row in record["tests"]]
    if len(ids) != len(set(ids)) or any(kinds.get(row["id"]) != row["kind"] for row in record["tests"]):
        raise refuse("its checks are not the registered ones, each once")
    for row in record["tests"]:
        if row["result"] == "pending":
            continue
        if row["result"] not in STATUS:
            raise refuse(f"unknown result {row['result']!r} for {row['id']}")
        first = scorable_from(rebalance, stage_of(row["id"]))
        if date.fromisoformat(scored_at[:10]) < first:
            raise refuse(f"{row['id']} has a result scored {scored_at[:10]}, before it could be on {first}")
    return text, record


def outcomes(test_id: str, records: list[tuple[str, dict[str, Any]]]) -> list[dict[str, Any]]:
    """Every outcome recorded for one check, by rebalance and then by when it was scored."""
    out: list[dict[str, Any]] = []
    counted: set[str] = set()
    for name, record in sorted(records, key=lambda r: (r[1]["rebalance"], r[1]["scored_at"], r[0])):
        for row in record["tests"]:
            if row["id"] != test_id or row["result"] == "pending":
                continue
            out.append(
                {
                    "rebalance": record["rebalance"],
                    "scored_at": record["scored_at"],
                    "file": name,
                    "result": STATUS[row["result"]],
                    "counts": record["rebalance"] not in counted,
                    "value": row.get("value"),
                    "reason": row.get("reason"),
                    "this_month": row.get("this_month"),
                    "months_held": row.get("months_held"),
                    "scored_months": row.get("scored_months"),
                    "probability": row.get("probability_of_this_few_or_fewer"),
                }
            )
            counted.add(record["rebalance"])
    return out


def derive_checks(
    registration: dict[str, Any], records: list[tuple[str, dict[str, Any]]]
) -> list[dict[str, Any]]:
    """The registered checks with what the records say about each. Judging a record is `read_record`'s job."""
    first = date.fromisoformat(registration["first_eligible_rebalance"])
    out: list[dict[str, Any]] = []
    for test in registration["tests"]:
        found = outcomes(test["id"], records)
        counting = [o for o in found if o["counts"]]
        stage = stage_of(test["id"])
        out.append(
            {
                "id": test["id"],
                "kind": test["kind"],
                "stage": stage,
                "claim": test["claim"],
                "metric": test["metric"],
                "direction": test.get("direction"),
                "bound": test.get("bound"),
                "history_units": test["history_units"],
                "held_in_history": test.get("yes"),
                "historical_rate": test.get("p"),
                "months_needed_to_reject": test.get("months_needed_to_reject"),
                "scorable_from": scorable_from(first, stage).isoformat(),
                "status": counting[-1]["result"] if counting else "pending",
                "outcomes": found,
            }
        )
    return out


def registration_block(registration: dict[str, Any], text: str) -> dict[str, Any]:
    model = registration["model"]
    return {
        "file": "prereg/unseen-rebalance-v1.json",
        "sha256": hashlib.sha256(text.encode()).hexdigest(),
        "text": text,
        "name": registration["registration"],
        "written_utc": registration["written_utc"],
        "condition": registration["valid_as_a_pre_registration_only_if"],
        "method_version": model["method_version"],
        "pairing_k": model["pairing_k"],
        "variant": model["variant"],
        "method_description": model["description"],
        "change_policy": model["change_policy"],
        "first_eligible_rebalance": registration["first_eligible_rebalance"],
        "in_sample_data": registration["in_sample"]["data"],
        "in_sample_fingerprint": registration["in_sample"]["fingerprint_overall"],
    }


def build_unseen(registration_path: Path | None = None, results: Path | None = None) -> UnseenData:
    registration_path = registration_path or unseen.REGISTRATION
    results = results or unseen.RESULTS
    text = registration_path.read_bytes().decode("utf-8")
    registration = json.loads(text)
    sha = hashlib.sha256(text.encode()).hexdigest()
    read = [
        (path.name, *read_record(path, registration, sha))
        for path in (sorted(results.glob("*.json")) if results.exists() else [])
    ]
    records = [(name, record) for name, _text, record in read]
    files = [
        UnseenResultFile(
            file=name,
            sha256=hashlib.sha256(body.encode()).hexdigest(),
            text=body,
            rebalance=record["rebalance"],
            scored_at=record["scored_at"],
            in_sample_dry_run=record["in_sample_dry_run"],  # the type admits only the literal false
            eligible_rebalances_without_a_result=record["eligible_rebalances_without_a_result"],
        )
        for name, body, record in sorted(read, key=lambda r: (r[2]["rebalance"], r[2]["scored_at"], r[0]))
    ]
    return UnseenData(
        registration=UnseenRegistration(**registration_block(registration, text)),
        checks=[
            UnseenCheck(**{**c, "outcomes": [UnseenOutcome(**o) for o in c["outcomes"]]})
            for c in derive_checks(registration, records)
        ],
        results=files,
    )
