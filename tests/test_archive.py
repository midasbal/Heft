from __future__ import annotations

import gzip
import sqlite3

import pytest
from hypothesis import HealthCheck, given, settings
from hypothesis import strategies as st

from heft.archive import Archive, params_hash, sha256_hex
from heft.db import connect

from .conftest import load_body, load_params

ENDPOINT = "/v3/index/cmc100-historical"


def test_roundtrip_real_body(archive: Archive) -> None:
    body = load_body("index_cmc100.json.gz")
    params = load_params("index_cmc100.params.json")
    rec = archive.put(ENDPOINT, params, 200, body)
    assert rec.inserted
    assert archive.read_body(rec.id) == body
    assert rec.sha256 == sha256_hex(body)
    stored = archive.conn.execute("SELECT * FROM raw_response WHERE id=?", (rec.id,)).fetchone()
    assert stored["sha256"] == sha256_hex(body)
    assert stored["credit_count"] == 1  # the real response reports status.credit_count = 1
    assert stored["api_error_code"] == "0"


def test_put_is_idempotent(archive: Archive) -> None:
    body = load_body("index_cmc100.json.gz")
    params = load_params("index_cmc100.params.json")
    first = archive.put(ENDPOINT, params, 200, body)
    second = archive.put(ENDPOINT, params, 200, body)
    assert first.id == second.id
    assert not second.inserted
    n = archive.conn.execute("SELECT COUNT(*) FROM raw_response").fetchone()[0]
    assert n == 1


def test_changed_body_is_appended_not_overwritten(archive: Archive) -> None:
    params = load_params("index_cmc100.params.json")
    a = archive.put(ENDPOINT, params, 200, b'{"status":{"error_code":0,"credit_count":1}}')
    b = archive.put(ENDPOINT, params, 200, b'{"status":{"error_code":0,"credit_count":2}}')
    assert a.id != b.id
    assert archive.read_body(a.id) != archive.read_body(b.id)


def test_corruption_is_detected(archive: Archive) -> None:
    body = load_body("index_cmc100.json.gz")
    rec = archive.put(ENDPOINT, load_params("index_cmc100.params.json"), 200, body)
    path = archive.root / rec.body_path
    path.write_bytes(gzip.compress(b"tampered"))
    with pytest.raises(ValueError, match="sha256 mismatch"):
        archive.read_body(rec.id)


def test_find_ok_ignores_failures(archive: Archive) -> None:
    params = {"a": "1"}
    archive.put(ENDPOINT, params, 429, b'{"status":{"error_code":"429"}}')
    archive.put(ENDPOINT, params, 403, b'{"status":{"error_code":1006,"credit_count":0}}')
    assert archive.find_ok(ENDPOINT, params) is None
    ok = archive.put(ENDPOINT, params, 200, b'{"status":{"error_code":0,"credit_count":1}}')
    assert archive.find_ok(ENDPOINT, params) == ok.id


@settings(max_examples=60, deadline=None, suppress_health_check=[HealthCheck.function_scoped_fixture])
@given(body=st.binary(min_size=0, max_size=4096))
def test_roundtrip_arbitrary_bytes(tmp_path_factory: pytest.TempPathFactory, body: bytes) -> None:
    root = tmp_path_factory.mktemp("arch")
    conn: sqlite3.Connection = connect(root / "t.sqlite")
    archive = Archive(root / "a", conn)
    rec = archive.put("/x", {"k": "v"}, 200, body)
    assert archive.read_body(rec.id) == body
    assert rec.sha256 == sha256_hex(body)


@given(st.dictionaries(st.text(min_size=1, max_size=5), st.integers(), max_size=6))
def test_params_hash_ignores_key_order(params: dict[str, int]) -> None:
    reordered = dict(reversed(list(params.items())))
    assert params_hash(params) == params_hash(reordered)
