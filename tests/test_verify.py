"""`heft verify`: passes on the real data, and fails when anything is tampered with.

The archive-based tests work on a scratch copy of the real local archive and database and skip
when none exists. The keyless mode is covered with recorded real responses, never the network."""

from __future__ import annotations

import gzip
import hashlib
import json
import shutil
import sqlite3
from datetime import date
from pathlib import Path

import pytest

from heft import verify
from heft.archive import Archive
from heft.client import CMCClient
from heft.config import Paths, data_paths
from heft.db import connect
from heft.export_schema import Manifest

from .conftest import load_body, load_params
from .helpers import ReplayTransport

COMMITTED_EXPORT = verify.REPO / "web" / "public" / "data"
LOCAL = data_paths()
needs_local = pytest.mark.skipif(not LOCAL.db.exists(), reason="no local heft archive")
needs_export = pytest.mark.skipif(
    not (COMMITTED_EXPORT / "manifest.json").exists(), reason="no committed export in this checkout"
)


def statuses(checks: list[verify.Check]) -> dict[str, str]:
    return {c.name: c.status for c in checks}


def copy_export(tmp: Path) -> Path:
    dest = tmp / "export"
    shutil.copytree(COMMITTED_EXPORT, dest)
    return dest


def refresh_manifest(export: Path, name: str) -> None:
    """Re-seal one file in the manifest, as someone covering their tracks would."""
    m = json.loads((export / "manifest.json").read_text())
    data = (export / name).read_bytes()
    m["files"][name] = {"sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data)}
    (export / "manifest.json").write_text(json.dumps(m))


# ---- offline mode on what a fresh clone has --------------------------------------------------------


@needs_export
def test_offline_verify_passes_from_a_fresh_clone(tmp_path: Path) -> None:
    checks = verify.run_offline(Paths(tmp_path / "no-archive-here"), COMMITTED_EXPORT)
    got = statuses(checks)
    assert "fail" not in got.values(), verify.render(checks)
    assert got["export files"] == "pass"
    assert got["headline numbers"] == "pass"
    assert got["attribution by hand"] == "pass"
    assert got["error budget"] == "pass"
    assert got["methodology conformance"] == "pass"
    assert got["supply events and provenance"] == "pass"
    assert got["rebuild from the committed real-data excerpt"] == "pass"
    # honest about what it could not check: the archive is never committed
    assert got["archive integrity"] == "skip"
    assert got["rebuild from the archive"] == "skip"
    assert verify.exit_code(checks) == 0
    assert "RESULT: PASS" in verify.render(checks)


@needs_export
def test_a_changed_export_file_fails(tmp_path: Path) -> None:
    export = copy_export(tmp_path)
    series = json.loads((export / "series/cmc100.json").read_text())
    series["published_value"][500] += 1.0
    (export / "series/cmc100.json").write_text(json.dumps(series, separators=(",", ":")))
    assert verify.check_export_files(export).status == "fail"


@needs_export
def test_a_resealed_but_inconsistent_headline_fails(tmp_path: Path) -> None:
    export = copy_export(tmp_path)
    h = json.loads((export / "headlines.json").read_text())
    h["decompositions"][0]["supply_points"] += 0.5  # claim more supply than the series supports
    (export / "headlines.json").write_text(json.dumps(h, separators=(",", ":")))
    refresh_manifest(export, "headlines.json")
    assert verify.check_export_files(export).status == "pass"  # the seal is intact...
    bad = verify.check_headlines(export)
    assert bad.status == "fail"  # ...but the number no longer reproduces from the series
    assert "supply_points" in bad.detail


@needs_export
def test_a_resealed_but_inconsistent_attribution_fails(tmp_path: Path) -> None:
    export = copy_export(tmp_path)
    a = json.loads((export / "attribution/cmc100.json").read_text())
    day = sorted(a["days"])[300]
    a["days"][day]["contribution"][0] *= 1.5  # inflate one constituent's contribution
    (export / "attribution/cmc100.json").write_text(json.dumps(a, separators=(",", ":")))
    refresh_manifest(export, "attribution/cmc100.json")
    bad = verify.check_attribution(export)
    assert bad.status == "fail"
    assert day in bad.detail


@needs_export
def test_a_resealed_but_inconsistent_error_budget_fails(tmp_path: Path) -> None:
    export = copy_export(tmp_path)
    b = json.loads((export / "budget.json").read_text())
    b["shares"][0]["supply_share"] -= 0.05  # understate supply; the other shares no longer add up
    (export / "budget.json").write_text(json.dumps(b, separators=(",", ":")))
    refresh_manifest(export, "budget.json")
    assert verify.check_export_files(export).status == "pass"
    bad = verify.check_budget(export)
    assert bad.status == "fail"
    assert "supply_share" in bad.detail or "shares sum" in bad.detail


@needs_export
def test_a_changed_regime_split_fails(tmp_path: Path) -> None:
    export = copy_export(tmp_path)
    b = json.loads((export / "budget.json").read_text())
    b["regimes"][1]["live"]["mean_abs_daily_error_pp"] *= 0.5  # flatter the live accuracy
    (export / "budget.json").write_text(json.dumps(b, separators=(",", ":")))
    refresh_manifest(export, "budget.json")
    bad = verify.check_budget(export)
    assert bad.status == "fail"
    assert "mean_abs_daily_error_pp" in bad.detail or "ratio" in bad.detail


@needs_export
def test_a_broken_provenance_reference_fails(tmp_path: Path) -> None:
    export = copy_export(tmp_path)
    p = json.loads((export / "provenance.json").read_text())
    some = next(iter(p["dates"]["cmc100"]))
    p["dates"]["cmc100"][some][1].append(99999999)
    (export / "provenance.json").write_text(json.dumps(p, separators=(",", ":")))
    refresh_manifest(export, "provenance.json")
    assert verify.check_events_and_provenance(export).status == "fail"


def test_fixture_check_fails_on_a_wrong_digest(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    wrong = tmp_path / "digest"
    wrong.write_text("0" * 64 + "  nope\n")
    monkeypatch.setattr(verify, "FIXTURE_DIGEST", wrong)
    assert verify.check_fixture().status == "fail"
    assert verify.check_fixture.__name__ == "check_fixture"


def test_fixture_digest_is_stable_across_runs(tmp_path: Path) -> None:
    (tmp_path / "a").mkdir()
    (tmp_path / "b").mkdir()
    assert verify.fixture_digest(tmp_path / "a") == verify.fixture_digest(tmp_path / "b")


# ---- the archive layers, on the real local archive -----------------------------------------------


@needs_local
@needs_export
def test_offline_verify_passes_on_the_real_archive() -> None:
    checks = verify.run_offline(LOCAL, COMMITTED_EXPORT)
    assert statuses(checks)["archive integrity"] == "pass"
    assert statuses(checks)["rebuild from the archive"] == "pass", verify.render(checks)
    assert verify.exit_code(checks) == 0


@pytest.fixture
def scratch_copy(tmp_path: Path) -> Paths:
    """A private copy of the real archive and database that a test may damage."""
    dest = Paths(tmp_path / "data")
    dest.root.mkdir()
    shutil.copytree(LOCAL.archive, dest.archive)
    shutil.copy(LOCAL.db, dest.db)
    return dest


@needs_local
def test_a_tampered_stored_body_fails_archive_integrity(scratch_copy: Paths) -> None:
    conn = connect(scratch_copy.db)
    archive = Archive(scratch_copy.archive, conn)
    assert verify.check_archive_bodies(conn, archive).status == "pass"
    row = conn.execute("SELECT body_path FROM raw_response ORDER BY id LIMIT 1 OFFSET 5").fetchone()
    victim = scratch_copy.archive / row["body_path"]
    victim.write_bytes(gzip.compress(b'{"status":{"error_code":0},"data":"tampered"}'))
    result = verify.check_archive_bodies(conn, archive)
    assert result.status == "fail"
    assert "sha256 mismatch" in result.detail


@needs_local
@needs_export
def test_an_altered_derived_table_fails_the_rebuild(scratch_copy: Paths) -> None:
    manifest = Manifest.model_validate_json((COMMITTED_EXPORT / "manifest.json").read_text())
    clean = verify.check_rebuild(scratch_copy, COMMITTED_EXPORT, manifest)
    assert clean.status == "pass", clean.detail
    db = sqlite3.connect(scratch_copy.db)
    db.execute(
        "UPDATE reconciliation SET reconstructed_return = reconstructed_return + 0.01"
        " WHERE index_code='cmc100' AND as_of_date='2025-06-15' AND method='mcap_basis_published'"
    )
    db.commit()
    db.close()
    altered = verify.check_rebuild(scratch_copy, COMMITTED_EXPORT, manifest)
    assert altered.status == "fail"
    assert "local database" in altered.detail


# ---- keyless mode: recorded real responses only ---------------------------------------------------


async def test_keyless_client_sends_no_key_and_uses_the_public_prefix(tmp_path: Path) -> None:
    conn = connect(tmp_path / "k.sqlite")
    archive = Archive(tmp_path / "a", conn)
    body = load_body("index_cmc100.json.gz")
    transport = ReplayTransport([(200, {"content-type": "application/json"}, body)])
    async with CMCClient(archive, keyless=True, transport=transport, min_interval=0) as client:
        params = load_params("index_cmc100.params.json")
        result = await client.get("/v3/index/cmc100-historical", params)
    (request,) = transport.calls
    assert request.url.path == "/public-api/v3/index/cmc100-historical"
    assert "x-cmc_pro_api_key" not in {k.lower() for k in request.headers}
    assert len(result.payload["data"]) == 10
    # the archive keeps the logical endpoint so normalisation is identical to the keyed path
    assert archive.find_ok("/v3/index/cmc100-historical", params) is not None


def test_keyless_rederivation_logic_on_recorded_real_data(sample_conn: sqlite3.Connection) -> None:
    from heft.engine.store import build_derived

    build_derived(sample_conn)
    checks = verify.decomposition_checks(sample_conn)
    assert [c.name for c in checks] == [
        "CMC100 re-derived from keyless data",
        "CMC20 re-derived from keyless data",
    ]
    for c in checks:
        assert c.status == "pass", c.figures
        assert "published" in c.figures[0] and "rebuilt" in c.figures[0]


def test_window_fits_inside_the_keyless_twelve_month_cap() -> None:
    end = date(2026, 11, 21)
    assert (end - date.fromisoformat("2025-11-21")).days > verify.KEYLESS_WINDOW_DAYS


def _write_conformance(export: Path, c: dict) -> None:
    (export / "conformance.json").write_text(json.dumps(c, separators=(",", ":")))
    refresh_manifest(export, "conformance.json")


@needs_export
def test_a_resealed_row_that_overstates_its_result_fails(tmp_path: Path) -> None:
    export = copy_export(tmp_path)
    c = json.loads((export / "conformance.json").read_text())
    row = next(r for r in c["rows"] if r["id"] == "selection_cmc20")
    row["result"] = "pass"  # the number (18.7 of 20) does not earn it
    c["pass_count"] += 1
    c["partial_count"] -= 1
    _write_conformance(export, c)
    bad = verify.check_conformance(export)
    assert bad.status == "fail"
    assert "selection_cmc20" in bad.detail


@needs_export
def test_a_changed_evidence_value_fails(tmp_path: Path) -> None:
    export = copy_export(tmp_path)
    c = json.loads((export / "conformance.json").read_text())
    c["selection"][0]["dates"][3]["matched"] += 1  # evidence no longer follows from its own lists
    _write_conformance(export, c)
    assert verify.check_conformance(export).status == "fail"


@needs_export
def test_a_real_mismatch_is_reported_not_silently_passed(tmp_path: Path) -> None:
    """Make the stablecoin rule fail consistently (evidence, value and grade all agree): the check
    still passes because the matrix recomputes, but the mismatch is listed in plain words."""
    export = copy_export(tmp_path)
    c = json.loads((export / "conformance.json").read_text())
    sel = c["selection"][0]["dates"]
    for d in sel:  # two stablecoin-tagged members on every date: 70 of 4,198 slots, above the 1% line
        d["stablecoin_members"] += [{"asset_id": 825, "symbol": "USDT", "rank": 3}] * 2
    members = 2 * len(sel)
    checked = sum(d["n_published"] for s in c["selection"] for d in s["dates"])
    row = next(r for r in c["rows"] if r["id"] == "stablecoins_excluded")
    row.update(
        value=members / checked, numerator=float(members), denominator=float(checked), result="mismatch"
    )
    c["pass_count"] -= 1
    c["mismatch_count"] += 1
    _write_conformance(export, c)
    res = verify.check_conformance(export)
    assert res.status == "pass"
    assert any("MISMATCH" in line and "Stablecoins" in line for line in res.figures)
