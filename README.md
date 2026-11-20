# Heft

Heft reconstructs and attributes CoinMarketCap's own indices, CMC100 and CMC20. For any day it
shows each constituent's contribution to the index move, how the basket rebalances, and a
reconciliation of the reconstruction against CMC's published value, with the residual shown
openly. It reconciles; it does not prove anything independent of CoinMarketCap's own data,
because it reproduces the index from CoinMarketCap's own market caps and prices.

Status: API client, raw-response archive, backfill, reconciliation and attribution engine, and
the explorer data export are built. The explorer and MCP tool are not.

Data provided by CoinMarketCap.

## Run

Requires Python 3.12 and a CoinMarketCap API key.

    uv venv --python 3.12 && uv pip install -e ".[dev]"
    export CMC_API_KEY=...          # read from the environment only; never stored or logged

    .venv/bin/heft ingest           # index history, constituent ids, then prices
    .venv/bin/heft ingest-listings  # ranked listings at each monthly rebalance (needs a paid key)
    .venv/bin/heft normalize        # rebuild the tables from the raw archive (offline)
    .venv/bin/heft analyze          # reconciliation, attribution, supply events, rebalances
    .venv/bin/heft export           # write the explorer's JSON files to data/export
    .venv/bin/heft contract --check # fail if the generated TypeScript types are stale
    .venv/bin/heft status           # row counts and credits recorded

`heft ingest` is resumable and idempotent: requests already answered are served from the
archive, so a re-run makes no network calls and adds no rows.

Data is written to `./data` (override with `HEFT_DATA_DIR`): `heft.sqlite` and `archive/`,
a content-addressed store of gzip-compressed raw API responses. Both are local, git-ignored
artifacts. Price history must be ingested with a paid key: the keyless route only reaches
back 12 months.

## Explorer

A static Vite + React + TypeScript app in `web/`. It is self-contained: it carries its own data
(`web/public/data`) and a verified copy of the export types (`web/src/generated`), so it deploys
as a plain Vite project with Root Directory `web`. Charts are drawn with Observable Plot and d3.
To refresh the data and types after changing the engine:

    .venv/bin/heft analyze && .venv/bin/heft export
    .venv/bin/heft contract            # rewrites contract/ and web/src/generated
    cd web && npm install
    npm run dev          # refreshes public/data from data/export if present, then serves
    npm run build        # verifies the types, type-checks, then builds to web/dist
    npm test             # logic tests on the real export

## Test

    .venv/bin/pytest
    .venv/bin/ruff check . && .venv/bin/mypy

The tests replay real captured API responses (see `tests/fixtures/NOTICE`); nothing is
mocked or invented. `tests/test_local_archive.py` checks the real local archive and is
skipped when none exists.
