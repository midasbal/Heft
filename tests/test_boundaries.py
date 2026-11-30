"""The selection boundaries: the committed result, and what stops it being rewritten.

Every tampered export here is built at test time from the real committed one: a deliberate edit to a
throwaway copy, with the manifest re-sealed so that the file hashes cannot be what catches it. The same edits
are made in web/tests/boundaries.test.ts for the browser's checks."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from typing import Any

import pytest

from heft import verify_constants as K
from heft.config import data_paths
from heft.engine import boundaries, replica
from heft.export import _json
from heft.export_schema import Boundaries, BoundarySet

from .test_verifier_hardening import Edit, tampered
from .test_verify import COMMITTED_EXPORT, needs_export

CHECK = "methodology conformance"


def committed() -> Boundaries:
    return Boundaries.model_validate_json((COMMITTED_EXPORT / "boundaries.json").read_text())


def of(doc: Any, code: str, rule: str = "replica", variant: str = "pure") -> Any:
    return next(s for s in doc["sets"] if (s["index_code"], s["rule"], s["variant"]) == (code, rule, variant))


def test_the_band_is_a_tenth_of_the_index_and_both_copies_of_the_limits_agree() -> None:
    assert {c: w[0] for c, w in boundaries.BANDS.items()} == {c: n // 10 for c, n in K.INDEX_SIZE.items()}
    assert {c: list(w) for c, w in boundaries.BANDS.items()} == K.BOUNDARY_BANDS
    assert [list(s) for s in boundaries.SETS] == K.BOUNDARY_SETS
    assert (boundaries.SUPPORTED_SHARE, boundaries.PARTLY_SHARE) == (
        K.BOUNDARY_SUPPORTED_SHARE,
        K.BOUNDARY_PARTLY_SHARE,
    )


def test_distance_and_verdict_rules() -> None:
    assert [boundaries.distance(e, 20) for e in (11, 20, 21, 22)] == [10, 1, 1, 2]
    assert boundaries.verdict(0.9, 0.1) == "supported"
    assert boundaries.verdict(0.89, 0.1) == "partly_supported"
    assert boundaries.verdict(0.49, 0.1) == "not_supported"
    assert boundaries.verdict(0.95, 0.95) == "not_supported"  # no closer than chance


@needs_export
def test_unexplained_is_kept_for_names_with_no_known_pattern() -> None:
    assert {c: sorted(v) for c, v in replica.OBSERVED_EXCLUSIONS.items()} == K.OBSERVED_EXCLUDED_IDS
    replica_sets = [s for s in committed().sets if (s.rule, s.variant) == ("replica", "pure")]
    outside = {
        (s.index_code, reason): sorted(
            {m.symbol or "" for m in s.misses if not m.inside and m.reason == reason}
        )
        for s in replica_sets
        for reason in {m.reason for m in s.misses if not m.inside}
    }
    assert outside == {
        ("cmc100", "no_market_cap"): ["1000SATS"],
        ("cmc100", "unexplained"): ["BOME", "BTT", "FLOKI", "WTHETA"],
        ("cmc20", "observed_exclusion"): ["LEO", "XMR"],
        ("cmc20", "unexplained"): ["ETC", "HBAR"],
    }
    for s in committed().sets:  # the label goes with the index and the side, in or out of the band
        named = [
            m
            for m in s.misses
            if m.direction == "replica_only" and m.asset_id in K.OBSERVED_EXCLUDED_IDS[s.index_code]
        ]
        assert all(m.reason == "observed_exclusion" for m in named)
        assert sum(m.reason == "observed_exclusion" for m in s.misses) == len(named)


@needs_export
def test_the_committed_result() -> None:
    got = {
        (s.index_code, s.rule, s.variant): (
            s.summary.bands[0].within,
            s.summary.bands[0].misses,
            s.summary.verdict,
        )
        for s in committed().sets
    }
    assert got == {
        ("cmc100", "replica", "pure"): (37, 46, "partly_supported"),
        ("cmc20", "replica", "pure"): (55, 96, "partly_supported"),
        ("cmc20", "replica", "observed"): (5, 8, "partly_supported"),
        ("cmc100", "audit", "pure"): (34, 38, "partly_supported"),
        ("cmc20", "audit", "pure"): (55, 96, "partly_supported"),
    }


@needs_export
def test_the_local_database_gives_the_committed_file() -> None:
    """Rebuilding that database from the archived responses is `heft verify`'s own rebuild check."""
    paths = data_paths()
    if not paths.db.exists() or not paths.archive.exists():
        pytest.skip("no local archive")
    conn = sqlite3.connect(f"file:{paths.db.resolve()}?mode=ro", uri=True)
    try:
        assert (
            _json(boundaries.compute_boundaries(conn)) == (COMMITTED_EXPORT / "boundaries.json").read_text()
        )
    finally:
        conn.close()


def drop_every_outside_miss_and_resummarise(doc: Any) -> None:
    """The strongest rewrite of the result: remove what does not fit and rebuild the whole summary with the
    engine's own arithmetic, so that the file agrees with itself and reads 'supported'."""
    s = of(doc, "cmc100")
    s["misses"] = [m for m in s["misses"] if m["inside"]]
    held = BoundarySet.model_validate(s)
    events = json.loads((COMMITTED_EXPORT / "rebalances.json").read_text())["events"]
    monthly = {e["effective_date"] for e in events if e["index_code"] == "cmc100" and e["kind"] == "monthly"}
    s["summary"] = boundaries.summarise(
        "cmc100", held.misses, {d.date: d for d in held.dates}, monthly
    ).model_dump(mode="json")
    assert s["summary"]["verdict"] == "supported"


def pull_inside(doc: Any) -> None:
    m = next(m for m in of(doc, "cmc100")["misses"] if not m["inside"])
    m["distance"], m["inside"] = 1, True


def explain_away(doc: Any) -> None:
    next(m for m in of(doc, "cmc20")["misses"] if m["reason"] == "unexplained")["reason"] = "no_market_cap"


def relabel(symbol: str, was: str, now: str) -> Edit:
    def edit(doc: Any) -> None:
        m = next(m for m in of(doc, "cmc20")["misses"] if m["symbol"] == symbol and m["reason"] == was)
        m["reason"] = now

    return edit


def move_a_cutoff(doc: Any) -> None:
    of(doc, "cmc20")["dates"][4]["cutoff_position"] += 3


def resize_a_name(doc: Any) -> None:
    """A listing market cap moved to sit nearer the cutoff name's, with its ratio kept consistent."""
    s = of(doc, "cmc100")
    m = next(m for m in s["misses"] if not m["inside"] and m["listing_rank"] <= 100)
    m["market_cap"] *= 0.8
    m["cap_ratio"] *= 0.8


def flip_a_day_later_flag(doc: Any) -> None:
    m = of(doc, "cmc100", "audit")["misses"][0]
    m["also_a_miss_a_day_later"] = not m["also_a_miss_a_day_later"]


TAMPERS: list[tuple[Edit, str]] = [
    (drop_every_outside_miss_and_resummarise, "miss counts differ from replica.json's overlap"),
    (lambda d: of(d, "cmc100")["summary"].update(verdict="supported"), "the verdict is supported"),
    (lambda d: of(d, "cmc20")["summary"]["bands"][0].update(band=12), "shares within the bands"),
    (lambda d: of(d, "cmc100")["summary"]["histogram"][0].update(count=46), "distance histogram"),
    (pull_inside, "the distance or the inside flag does not recompute"),
    (explain_away, "does not follow from the files"),
    (relabel("LEO", "observed_exclusion", "unexplained"), "reason unexplained does not follow"),
    (relabel("ETC", "unexplained", "observed_exclusion"), "reason observed_exclusion does not follow"),
    (move_a_cutoff, "the cutoff, eligible or published count does not hold"),
    (resize_a_name, "market cap differs from alignment.json"),
    (flip_a_day_later_flag, "day-later flag differs"),
    (lambda d: of(d, "cmc100", "audit")["misses"].pop(), "misses differ from conformance.json's lists"),
    (lambda d: d["sets"].pop(1), "boundary sets"),
]


@needs_export
@pytest.mark.parametrize(("edit", "said"), TAMPERS, ids=[said for _, said in TAMPERS])
def test_a_rewritten_boundary_result_is_rejected(tmp_path: Path, edit: Edit, said: str) -> None:
    got = tampered(tmp_path, "boundaries.json", edit)
    assert got[CHECK].status == "fail" and said in got[CHECK].detail, got[CHECK].detail
    assert got["export files"].status == "pass"  # re-sealed: not what catches it
