"""Shared fixtures. Everything loaded here is a REAL API response captured by
scripts/make_fixtures.py; nothing is synthetic."""

from __future__ import annotations

import gzip
import json
import sqlite3
from pathlib import Path
from typing import Any

import pytest

from heft.archive import Archive
from heft.db import connect
from heft.verify import load_panel_fixture

FIXTURES = Path(__file__).parent / "fixtures"


def load_body(name: str) -> bytes:
    return gzip.decompress((FIXTURES / name).read_bytes())


def load_params(name: str) -> dict[str, Any]:
    params: dict[str, Any] = json.loads((FIXTURES / name).read_text())
    return params


@pytest.fixture
def conn(tmp_path: Path) -> sqlite3.Connection:
    return connect(tmp_path / "test.sqlite")


@pytest.fixture
def archive(tmp_path: Path, conn: sqlite3.Connection) -> Archive:
    return Archive(tmp_path / "archive", conn)


@pytest.fixture
def seeded(archive: Archive) -> Archive:
    """An archive holding the real index and price fixtures."""
    for body_name, endpoint, params_name in (
        ("index_cmc100.json.gz", "/v3/index/cmc100-historical", "index_cmc100.params.json"),
        ("index_cmc20.json.gz", "/v3/index/cmc20-historical", "index_cmc20.params.json"),
        ("prices.json.gz", "/v3/cryptocurrency/quotes/historical", "prices.params.json"),
    ):
        archive.put(endpoint, load_params(params_name), 200, load_body(body_name))
    return archive


@pytest.fixture
def sample_conn(tmp_path: Path) -> sqlite3.Connection:
    """A database holding the real panel excerpt (2026-09-26..2026-10-06, both indices)."""
    c = connect(tmp_path / "panel.sqlite")
    load_panel_fixture(c, FIXTURES / "panel_sample.json.gz")
    return c
