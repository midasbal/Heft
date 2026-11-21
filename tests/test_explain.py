"""`heft verify --explain INDEX DATE`: the worked arithmetic reproduces the export's numbers.

Runs on the committed real export; no key, no network."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from heft import cli
from heft.explain import ExplainError, explain
from heft.export_schema import IndexAttribution

from .test_verify import COMMITTED_EXPORT, copy_export, needs_export


@needs_export
def test_a_known_day_is_reproduced_line_by_line() -> None:
    """GRAM's supply cut on 2024-05-30: the README's worked reconciliation, recomputed from raw inputs."""
    text, ok = explain(COMMITTED_EXPORT, "cmc100", "2024-05-30", top=0)
    assert ok and "MISMATCH" not in text
    attr = IndexAttribution.model_validate_json(
        (COMMITTED_EXPORT / "attribution" / "cmc100.json").read_text()
    )
    day = attr.days["2024-05-30"]
    k = day.asset_id.index(11419)
    # the market caps, the growth, and both numbers the README quotes
    assert "market cap 2.245952373e+10 -> 1.565579041e+10: growth -30.2933%" in text
    assert "contribution = 0.0096 x -30.2933% = -29.08 bp   stored -29.08 bp   ok" in text
    assert "relative = 0.0096 x (-30.2933% - -1.6081%) = -27.54 bp   stored -27.54 bp   ok" in text
    assert "price part +0.44 bp + supply part -29.52 bp = -29.08 bp" in text
    assert day.contribution[k] == pytest.approx(-29.08e-4, abs=5e-7)
    # the reconciliation and the sources
    assert "sum of contributions (named + pooled tail) = -160.81 bp   rebuilt return -160.81 bp   ok" in text
    assert "published return = 155.15 / 157.69 - 1 = -1.6108%   stored -1.6108%   ok" in text
    assert "SOURCES" in text and "/v3/index/cmc100-historical" in text
    # every constituent was recomputed: 80 names x 3 lines + 4 reconciliation + 2 index + sources
    assert "246 lines recomputed, 0 do not match the export." in text


@needs_export
def test_cmc20_and_the_default_top_limit() -> None:
    text, ok = explain(COMMITTED_EXPORT, "cmc20", "2026-11-19", top=2)
    assert ok
    assert text.count("prior-day weight") == 2  # two worked in full, the rest summarised
    assert "18 more constituents recomputed the same way: all match." in text


@needs_export
def test_a_changed_number_is_reported_as_a_mismatch(tmp_path: Path) -> None:
    export = copy_export(tmp_path)
    f = export / "attribution" / "cmc100.json"
    data = json.loads(f.read_text())
    day = data["days"]["2024-05-30"]
    day["contribution"][day["asset_id"].index(11419)] += 1e-4  # one basis point off
    f.write_text(json.dumps(data, separators=(",", ":")))
    text, ok = explain(export, "cmc100", "2024-05-30", top=1)
    assert not ok
    assert "MISMATCH" in text and "GRAM" in text  # a mismatching name is always printed, even outside --top
    assert "do not match the export.  First: GRAM: contribution" in text


@needs_export
def test_bad_input_is_a_clear_error() -> None:
    with pytest.raises(ExplainError, match="unknown index"):
        explain(COMMITTED_EXPORT, "btc", "2024-05-30")
    with pytest.raises(ExplainError, match="no data for cmc100 on 2023-01-01; the export covers 2024-01-02"):
        explain(COMMITTED_EXPORT, "cmc100", "2023-01-01")


@needs_export
def test_the_cli_command_prints_and_exits_zero(capsys: pytest.CaptureFixture[str]) -> None:
    code = cli.main(
        ["verify", "--explain", "CMC100", "2024-05-30", "--top", "1", "--export", str(COMMITTED_EXPORT)]
    )
    out = capsys.readouterr().out
    assert code == 0
    assert out.startswith("CMC100 on 2024-05-30: the worked arithmetic")
    assert cli.main(["verify", "--explain", "cmc100", "1999-01-01", "--export", str(COMMITTED_EXPORT)]) == 2
