"""The command line says what is missing instead of failing with a traceback, and commands that only read
create nothing. Everything runs against an empty temporary data folder: no network, no key."""

from __future__ import annotations

from pathlib import Path

import pytest

from heft import cli
from heft.client import RetryableHTTPError
from heft.config import DATA_DIR_ENV, KEY_ENV


@pytest.fixture
def empty_data(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    root = tmp_path / "data"
    monkeypatch.setenv(DATA_DIR_ENV, str(root))
    monkeypatch.delenv(KEY_ENV, raising=False)
    return root


@pytest.mark.parametrize("command", ["export", "analyze", "normalize"])
def test_commands_on_an_empty_archive_say_no_data_and_exit_2(
    command: str, empty_data: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    assert cli.main([command]) == 2
    assert "no data yet: run heft ingest or heft refetch first" in capsys.readouterr().err
    assert not empty_data.exists()  # nothing was created, so a fresh clone's tests still skip


def test_status_without_an_archive_reports_it_and_creates_nothing(
    empty_data: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    assert cli.main(["status"]) == 0
    assert "no data yet" in capsys.readouterr().out
    assert not empty_data.exists()


def test_an_empty_database_file_is_also_no_data(empty_data: Path, capsys: pytest.CaptureFixture[str]) -> None:
    from heft.db import connect

    connect(empty_data / "heft.sqlite").close()  # what an earlier version of status used to leave behind
    assert cli.main(["export"]) == 2
    assert "no data yet" in capsys.readouterr().err


@pytest.mark.parametrize("command", ["ingest", "ingest-listings"])
def test_ingest_without_a_key_stops_before_creating_the_data_folder(
    command: str, empty_data: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    assert cli.main([command]) == 2
    assert KEY_ENV in capsys.readouterr().err
    assert not empty_data.exists()


def test_refetch_without_a_key_leaves_the_target_folder_uncreated(
    empty_data: Path, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    into = tmp_path / "fresh"
    assert cli.main(["refetch", "--into", str(into)]) == 2
    assert KEY_ENV in capsys.readouterr().err
    assert not into.exists()
    assert cli.main(["refetch", "--into", str(into)]) == 2  # the same command is not refused the second time


def test_revisions_without_an_archive_exits_2_before_any_request(
    empty_data: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    assert cli.main(["revisions"]) == 2
    assert "no data yet" in capsys.readouterr().err
    assert not empty_data.exists()


def test_a_network_failure_that_gives_up_is_a_message_not_a_traceback(
    empty_data: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    async def fail(index_windows: int, price_windows: int) -> int:
        raise RetryableHTTPError(0, None)

    monkeypatch.setattr(cli, "_revisions", fail)
    assert cli.main(["revisions"]) == 1
    assert "gave up after repeated failures" in capsys.readouterr().err
