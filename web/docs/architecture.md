Heft is a Python package, `heft`, that archives CoinMarketCap's responses and rebuilds the indices from them, plus a standalone Vite app in `web/` that shows the result.

## The pipeline

{{visual:architecture}}

Every response is archived, content-addressed, with its sha256 and a hash of its request parameters. Normalising is idempotent and reads only the archive. The derived tables can be rebuilt from the archive and are stamped with a digest. The export is deterministic JSON plus a manifest and a provenance map, and the TypeScript types are generated from the Pydantic schema.

## The parts

- **Client.** A rate-limited async client with backoff on 429 and 5xx; every response is archived.
- **Archive.** Gzip bodies, local, never committed.
- **Database.** SQLite tables `index_snapshot`, `index_constituent`, `asset_price` and `listing_snapshot`.
- **Engine.** Reconstruct, attribute, error budget, supply events, rebalances.
- **Export.** `web/public/data`, with a manifest of {{fact:export.files}} files.
- **Explorer.** Vite, React, Observable Plot and d3, deployed as a standalone app.

## Repository layout

| Path | What |
|---|---|
| `src/heft/` | client, archive, ingest, normalisation, engine, export, contract, verify |
| `tests/` | pytest; `tests/fixtures/` holds small real CMC responses and an 11-day real-data excerpt |
| `contract/` | the export types, generated from the Pydantic schema |
| `prereg/` | the advance registration of the unseen-data test, and every result once there are any |
| `web/` | the explorer, self-contained, with its own copy of the data and types |
| `.github/workflows/ci.yml` | ruff, mypy, pytest, offline verify, web build and tests |

{{cards:install,export}}
