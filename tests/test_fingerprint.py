"""The value fingerprint: the canonical form, what moves which section, the compare command and the checks.

All data is real. Where a test needs a difference, it makes a deliberate edit to a THROWAWAY copy of real
rows and says so; nothing published is touched."""

from __future__ import annotations

import json
import math
import sqlite3
import struct
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from heft import cli, unseen, verify
from heft.config import Paths, data_paths
from heft.engine.replica import is_excluded_tag
from heft.export_schema import Fingerprint
from heft.fingerprint import (
    SECTIONS,
    _split_tags,
    compute_fingerprint,
    compute_registered_fingerprint,
    diff_sections,
    es_number,
    es_string,
    jcs,
    load_published,
    overall_hash,
    rebuilt_from_archive,
    render_comparison,
)

from .test_verify import COMMITTED_EXPORT, copy_export, needs_export, refresh_manifest

LOCAL = data_paths()
needs_local = pytest.mark.skipif(not LOCAL.db.exists(), reason="no local heft archive")
FIXTURES = Path(__file__).parent / "fixtures"
PUBLISHED = COMMITTED_EXPORT / "fingerprint.json"


# ---- the canonical form ----------------------------------------------------------------------------


def test_numbers_and_strings_are_written_as_ecmascript_writes_them() -> None:
    """Ground truth is Node's own String() and JSON.stringify (RFC 8785 prescribes them): 3,000 numbers
    including the RFC's sample values. The web tests check the TypeScript side on a copy of the same file."""
    vectors = json.loads((FIXTURES / "jcs_vectors.json").read_text())
    assert len(vectors["numbers"]) == 3000
    for bits, want in vectors["numbers"]:
        assert es_number(struct.unpack(">d", bytes.fromhex(bits))[0]) == want, bits
    for text, want in vectors["strings"]:
        assert es_string(text) == want
    copy = FIXTURES.parents[1] / "web" / "tests" / "fixtures" / "jcs_vectors.json"
    assert copy.read_bytes() == (FIXTURES / "jcs_vectors.json").read_bytes()


def test_missing_is_not_zero_nothing_is_rounded_and_layout_is_fixed() -> None:
    assert jcs([None]) != jcs([0]) and jcs([None]) == "[null]"
    assert jcs([100, 100.0, -0.0]) == "[100,100,0]"
    price = 82940.14196764314
    assert jcs([price]) != jcs([math.nextafter(price, math.inf)])  # one unit in the last place
    assert jcs({"b": 1, "a": [True, False], "é": "x"}) == '{"a":[true,false],"b":1,"é":"x"}'
    for bad in (math.nan, math.inf, 2**53 + 2):
        with pytest.raises(ValueError):
            jcs(bad)


# ---- what moves which section (real excerpt, on any checkout) ---------------------------------------


def moved(a: Fingerprint, b: Fingerprint) -> list[str]:
    return [s for s in SECTIONS if a.sections[s].sha256 != b.sections[s].sha256]


def test_a_rename_moves_only_names_and_a_number_only_core(sample_conn: sqlite3.Connection) -> None:
    """Deliberate edits to the test's own copy of the real excerpt."""
    before = compute_fingerprint(sample_conn)
    assert compute_fingerprint(sample_conn) == before
    sample_conn.execute("UPDATE index_constituent SET name='Renamed', symbol='RNM' WHERE asset_id=1")
    renamed = compute_fingerprint(sample_conn)
    assert moved(before, renamed) == ["names"] and renamed.overall != before.overall
    (diff,) = diff_sections(before, renamed, "names")
    assert [p for p, _a, _b in diff.changed] == ["1"] and not diff.missing and not diff.extra
    price = sample_conn.execute(
        "SELECT price, as_of_date FROM asset_price WHERE asset_id=1 ORDER BY as_of_date LIMIT 1"
    ).fetchone()
    sample_conn.execute(
        "UPDATE asset_price SET price=? WHERE asset_id=1 AND as_of_date=?",
        (math.nextafter(price[0], math.inf), price[1]),
    )
    nudged = compute_fingerprint(sample_conn)
    assert moved(renamed, nudged) == ["core"]
    (diff,) = diff_sections(renamed, nudged, "core")
    assert diff.table == "asset_price" and [p for p, _a, _b in diff.changed] == ["1"]


def test_null_and_zero_differ_and_fetch_details_never_count(sample_conn: sqlite3.Connection) -> None:
    sample_conn.execute("UPDATE asset_price SET total_supply=NULL WHERE asset_id=1")
    as_null = compute_fingerprint(sample_conn)
    sample_conn.execute("UPDATE asset_price SET total_supply=0 WHERE asset_id=1")
    assert moved(as_null, compute_fingerprint(sample_conn)) == ["core"]
    before = compute_fingerprint(sample_conn)
    sample_conn.commit()  # the pragma below is ignored inside a transaction
    sample_conn.execute("PRAGMA foreign_keys=OFF")
    for table in ("index_snapshot", "index_constituent", "asset_price"):
        sample_conn.execute(f"UPDATE {table} SET raw_response_id = raw_response_id + 100000")
    sample_conn.execute("UPDATE raw_response SET fetched_at='2030-01-01T00:00:00Z', credit_count=99")
    assert compute_fingerprint(sample_conn) == before  # ids, fetch times and credits are not values
    text = before.model_dump_json()
    assert not any(word in text for word in ("response_id", "fetched_at", "credit", "params", "status"))


# ---- the published fingerprint and the compare command ------------------------------------------------


@needs_export
def test_the_published_file_has_the_stated_scope() -> None:
    fp = load_published(PUBLISHED)
    assert (fp.algorithm, fp.number_format) == ("heft-values-2", "RFC 8785")
    assert fp.scope.method_version == "m3.1" and fp.scope.date_range == ["2024-01-01", "2026-11-19"]
    assert (len(fp.scope.asset_ids), fp.scope.member_ids_without_price) == (216, [28683])
    assert (len(fp.scope.listing_dates), len(fp.scope.intraday_timestamps)) == (70, 45)
    assert list(fp.sections) == list(SECTIONS)


@needs_local
@needs_export
def test_the_local_archive_gives_the_published_fingerprint_and_compare_says_so(
    capsys: pytest.CaptureFixture[str],
) -> None:
    before = (LOCAL.db.stat().st_mtime_ns, LOCAL.db.stat().st_size)
    assert cli.main(["compare", str(LOCAL.root), "--published", str(PUBLISHED)]) == 0
    out = capsys.readouterr().out
    assert out.count("MATCH ") == 6 and "DIFFER" not in out and "every section matches" in out
    registered = json.loads(unseen.REGISTRATION.read_text())["in_sample"]["fingerprint_overall"]
    assert f"published {registered}" in out and f"here      {registered}" in out  # printed in full
    assert (LOCAL.db.stat().st_mtime_ns, LOCAL.db.stat().st_size) == before  # only read


@needs_local
@needs_export
def test_compare_locates_differences_and_keeps_the_sections_apart() -> None:
    """Deliberate edits to a scratch normalisation of the real archive: a rename, a tag, then a number."""
    published = load_published(PUBLISHED)
    with rebuilt_from_archive(LOCAL.root) as conn:
        assert compute_fingerprint(conn) == published

        def report() -> tuple[str, list[str]]:
            mine = compute_fingerprint(conn)
            text, same = render_comparison(published, mine, {"7186": "CAKE"})
            assert not same
            return text, moved(published, mine)

        conn.execute("UPDATE index_constituent SET name='Renamed Again' WHERE asset_id=7186")
        text, sections = report()
        assert sections == ["names"] and "changed       7186 (CAKE)" in text
        assert "only names or symbols differ" in text
        where = "FROM listing_snapshot WHERE as_of_date='2025-05-31' AND asset_id=1"
        tags = conn.execute(f"SELECT tags_json {where}")
        conn.execute(
            "UPDATE listing_snapshot SET tags_json=? WHERE as_of_date='2025-05-31' AND asset_id=1",
            (json.dumps([*json.loads(tags.fetchone()[0]), "stablecoin"]),),
        )
        text, sections = report()
        assert sections == ["selection", "names"] and "changed       2025-05-31" in text
        assert "selection differs" in text
        conn.execute("DELETE FROM asset_price WHERE asset_id=9903 AND as_of_date < '2025-11-25'")
        text, sections = report()
        assert sections == ["core", "selection", "names"] and "9903: 1054 rows published, 360 here" in text


@needs_local
@needs_export
def test_only_a_tag_the_engine_excludes_for_moves_the_selection_section() -> None:
    """Deliberate, undone-after-each edits to a scratch normalisation of the real archive. The tags added here
    are made up for the test; they are not data."""
    published = load_published(PUBLISHED)
    day = "2025-05-31"

    with rebuilt_from_archive(LOCAL.root) as conn:
        conn.commit()

        def after(asset_id: int, change: Callable[[list[str]], list[str]]) -> tuple[list[str], str]:
            where = "as_of_date=? AND asset_id=?"
            (raw,) = conn.execute(
                f"SELECT tags_json FROM listing_snapshot WHERE {where}", (day, asset_id)
            ).fetchone()
            conn.execute(
                f"UPDATE listing_snapshot SET tags_json=? WHERE {where}",
                (json.dumps(change(json.loads(raw))), day, asset_id),
            )
            mine = compute_fingerprint(conn)
            conn.rollback()
            return moved(published, mine), render_comparison(published, mine, {})[0]

        bitcoin, tether = 1, 825
        for tag in ("a-new-marketing-tag", "stablecoin-protocol", "tokenized-gold"):
            sections, text = after(bitcoin, lambda t, tag=tag: [*t, tag])
            assert sections == ["other_tags"], tag
            assert "only tags heft does not exclude names for differ" in text
            assert "selection differs" not in text and "MATCH   selection" in text
        sections, _ = after(bitcoin, lambda t: [x for x in t if x != "mineable"])
        assert sections == ["other_tags"]
        for tag in (
            "wrapped-tokens",
            "stablecoin",
            "a-new-stablecoin-tag",
        ):  # all exclude, by the engine's rule
            sections, text = after(bitcoin, lambda t, tag=tag: [*t, tag])
            assert sections == ["selection"], tag
            assert "selection differs" in text and "MATCH   other_tags" in text
        sections, _ = after(tether, lambda t: [x for x in t if "stablecoin" not in x])  # declassified
        assert sections == ["selection"]
        sections, _ = after(tether, lambda t: list(reversed(t)))  # order is not membership
        assert sections == []

        conn.execute("UPDATE listing_snapshot SET cmc_rank=999 WHERE as_of_date=? AND asset_id=1", (day,))
        assert moved(published, compute_fingerprint(conn)) == ["selection"]
        conn.rollback()
        assert compute_fingerprint(conn) == published


@needs_local
def test_every_tag_is_in_exactly_one_of_the_two_tag_sections() -> None:
    with rebuilt_from_archive(LOCAL.root) as conn:
        rows = [r[0] for r in conn.execute("SELECT tags_json FROM listing_snapshot")]
    for raw in rows:
        assert sorted(_split_tags(raw, True) + _split_tags(raw, False)) == sorted(json.loads(raw))
        assert all(is_excluded_tag(t) for t in _split_tags(raw, True))
        assert not any(is_excluded_tag(t) for t in _split_tags(raw, False))
    assert len(rows) == 14000


@needs_export
def test_compare_says_so_when_the_published_file_is_in_the_earlier_format() -> None:
    """A heft-values-1 file has no other_tags section: reported as not comparable, not a crash."""
    now = load_published(PUBLISHED)
    earlier = now.model_copy(deep=True)
    earlier.algorithm = "heft-values-1"
    del earlier.sections["other_tags"]
    earlier.legacy_format = None
    text, same = render_comparison(earlier, now, {})
    assert not same and "algorithms differ" in text and "not comparable" in text


@needs_export
def test_the_published_file_carries_the_registered_fingerprint_in_its_legacy_record() -> None:
    """What a reader without the archive sees: the registration's hashes, in the published file."""
    fp = load_published(PUBLISHED)
    registered = json.loads(unseen.REGISTRATION.read_text())["in_sample"]
    old = fp.legacy_format
    assert old is not None and old.algorithm == "heft-values-1"
    assert (
        old.overall == registered["fingerprint_overall"]
        and old.sections == registered["fingerprint_sections"]
    )
    assert overall_hash(old.algorithm, fp.scope, old.sections) == old.overall
    assert old.overall != fp.overall
    assert "registration recorded" in old.label and "same values" in old.note


@needs_export
def test_verify_checks_the_legacy_record_without_the_archive(tmp_path: Path) -> None:
    """Deliberate edits to copies of the export."""
    good = verify.check_fingerprint(COMMITTED_EXPORT)
    assert good.status == "pass" and any("legacy overall 1a9da5c6" in line for line in good.figures)

    def broken(name: str, change: Callable[[dict[str, Any]], object]) -> str:
        export = copy_export(tmp_path / name)
        d = json.loads((export / "fingerprint.json").read_text())
        change(d)
        (export / "fingerprint.json").write_text(json.dumps(d, separators=(",", ":")))
        refresh_manifest(export, "fingerprint.json")
        result = verify.check_fingerprint(export)
        assert result.status == "fail", name
        return result.detail

    assert "legacy overall does not follow" in broken(
        "overall", lambda d: d["legacy_format"].update(overall="0" * 64)
    )
    assert "legacy format: core" in broken(
        "core", lambda d: d["legacy_format"]["sections"].update(core="0" * 64)
    )
    assert "does not follow" in broken(
        "selection", lambda d: d["legacy_format"]["sections"].update(selection="0" * 64)
    )
    assert "missing" in broken("gone", lambda d: d.pop("legacy_format"))


@needs_local
@needs_export
def test_compare_reports_a_wrong_legacy_record_and_computes_it_from_the_folder() -> None:
    published = load_published(PUBLISHED)
    with rebuilt_from_archive(LOCAL.root) as conn:
        computed = compute_fingerprint(conn)
        assert computed.legacy_format is not None
        assert computed.legacy_format.overall == compute_registered_fingerprint(conn).overall
    wrong = published.model_copy(deep=True)
    assert wrong.legacy_format is not None
    wrong.legacy_format.overall = "0" * 64
    text, same = render_comparison(wrong, computed, {})
    assert not same and "DIFFER  legacy overall" in text and "legacy-format record is not what" in text
    assert f"here      {computed.legacy_format.overall}" in text


def test_compare_refuses_a_directory_that_is_not_an_archive(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    if not PUBLISHED.exists():
        pytest.skip("no committed export in this checkout")
    assert cli.main(["compare", str(tmp_path), "--published", str(PUBLISHED)]) == 2
    assert "no heft.sqlite" in capsys.readouterr().err
    assert list(tmp_path.iterdir()) == []  # nothing was created in it


# ---- heft verify -------------------------------------------------------------------------------------


@needs_export
def test_the_key_free_check_passes_and_says_what_it_could_not_recompute() -> None:
    check = verify.check_fingerprint(COMMITTED_EXPORT)
    assert check.status == "pass", check.detail
    assert "2,198 rows in 2 of 7 core tables" in check.detail
    limit = " ".join(check.figures)
    unchecked = ("index_update_time", "index_constituent", "asset_price", "listing_market_cap")
    for table in (*unchecked, "intraday_constituent"):
        assert table in limit
    assert "all of selection, other_tags and names" in limit and "rounded" in limit


def _first_partition(d: dict[str, Any], table: str) -> dict[str, Any]:
    parts = d["sections"]["core"]["tables"][table]["partitions"]
    return parts[sorted(parts)[0]]  # type: ignore[no-any-return]


TAMPER: list[tuple[str, Callable[[dict[str, Any]], object]]] = [
    ("overall", lambda d: d.update(overall="0" * 64)),
    ("section hash", lambda d: d["sections"]["names"].update(sha256="0" * 64)),
    ("unchecked partition", lambda d: _first_partition(d, "asset_price").update(sha256="0" * 64)),
    ("level partition", lambda d: _first_partition(d, "index_level").update(sha256="0" * 64)),
    ("row count", lambda d: _first_partition(d, "listing_market_cap").update(rows=1)),
    ("dropped table", lambda d: d["sections"]["core"]["tables"].pop("intraday_constituent")),
    ("dropped column", lambda d: d["sections"]["core"]["tables"]["asset_price"]["columns"].pop()),
    ("dropped section", lambda d: d["sections"].pop("names")),
    ("scope asset", lambda d: d["scope"]["asset_ids"].pop()),
    ("scope date", lambda d: d["scope"].update(date_range=["2024-01-01", "2026-11-18"])),
    ("scope stamp", lambda d: d["scope"]["intraday_timestamps"].pop()),
]


@needs_export
def test_verify_rejects_each_tampering(tmp_path: Path) -> None:
    for what, edit in TAMPER:
        export = copy_export(tmp_path / what.replace(" ", "_"))
        d = json.loads((export / "fingerprint.json").read_text())
        edit(d)
        (export / "fingerprint.json").write_text(json.dumps(d, separators=(",", ":")))
        refresh_manifest(export, "fingerprint.json")
        assert verify.check_fingerprint(export).status == "fail", what


@needs_export
def test_verify_catches_a_changed_published_level(tmp_path: Path) -> None:
    export = copy_export(tmp_path)
    s = json.loads((export / "series" / "cmc20.json").read_text())
    s["published_value"][500] += 0.01
    (export / "series" / "cmc20.json").write_text(json.dumps(s, separators=(",", ":")))
    refresh_manifest(export, "series/cmc20.json")
    bad = verify.check_fingerprint(export)
    assert bad.status == "fail" and "index_level cmc20/" in bad.detail


@needs_local
@needs_export
def test_the_archive_check_recomputes_everything_and_fails_if_a_section_is_wrong(tmp_path: Path) -> None:
    assert verify.check_fingerprint_archive(LOCAL, COMMITTED_EXPORT).status == "pass"
    export = copy_export(tmp_path)
    d = json.loads((export / "fingerprint.json").read_text())
    d["sections"]["selection"]["tables"]["listing_selection"]["partitions"]["2025-05-31"]["sha256"] = "0" * 64
    (export / "fingerprint.json").write_text(json.dumps(d, separators=(",", ":")))
    bad = verify.check_fingerprint_archive(LOCAL, export)
    assert bad.status == "fail" and any("2025-05-31" in line for line in bad.figures)


def test_a_fresh_checkout_skips_the_archive_check(tmp_path: Path) -> None:
    checks = {c.name: c.status for c in verify.run_offline(Paths(tmp_path / "none"), None)}
    assert checks["value fingerprint from the archive"] == "skip"
