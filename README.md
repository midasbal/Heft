# Heft

Heft reconstructs and attributes CoinMarketCap's own indices, CMC100 and CMC20. For any day it
shows each constituent's contribution to the index move, how the basket rebalances, and a
reconciliation of the reconstruction against CMC's published value, with the residual shown
openly. It reconciles; it does not prove anything independent of CoinMarketCap's own data,
because it reproduces the index from CoinMarketCap's own market caps and prices.

Status: the API client, raw-response archive and backfill are built. The attribution engine,
explorer and MCP tool are not.

Data provided by CoinMarketCap.

## Run

Requires Python 3.12 and a CoinMarketCap API key.

    uv venv --python 3.12 && uv pip install -e ".[dev]"
    export CMC_API_KEY=...          # read from the environment only; never stored or logged

    .venv/bin/heft ingest           # index history, constituent ids, then prices
    .venv/bin/heft normalize        # rebuild the tables from the raw archive (offline)
    .venv/bin/heft status           # row counts and credits recorded

`heft ingest` is resumable and idempotent: requests already answered are served from the
archive, so a re-run makes no network calls and adds no rows.

Data is written to `./data` (override with `HEFT_DATA_DIR`): `heft.sqlite` and `archive/`,
a content-addressed store of gzip-compressed raw API responses. Both are local, git-ignored
artifacts. Price history must be ingested with a paid key: the keyless route only reaches
back 12 months.

## Test

    .venv/bin/pytest
    .venv/bin/ruff check . && .venv/bin/mypy

The tests replay real captured API responses (see `tests/fixtures/NOTICE`); nothing is
mocked or invented. `tests/test_local_archive.py` checks the real local archive and is
skipped when none exists.
