Which commands need what. The key is read from the environment (`CMC_API_KEY`), never stored or logged.

## Needs nothing

No key, no network: `heft verify` (and `--explain`), `heft contract`, `heft unseen check`, `heft compare` and `heft refetch --replay-from`. `heft normalize`, `heft analyze`, `heft export` and `heft status` also need no key, but they read the local archive: without one they say "no data yet: run heft ingest or heft refetch first" (exit 2; `status` just reports it and exits 0) and create nothing.

## Keyless, within 12 months

CoinMarketCap's public routes, which reach back about 12 months and are rate limited: `heft verify --keyless`, `heft unseen fetch`, `heft ingest-intraday`, and `heft revisions` (which also needs the local archive, to diff against).

## A key with longer history

`heft ingest`, `heft ingest-listings` and `heft refetch` need a key whose plan serves history older than 12 months. It was developed on a Startup plan. A free Basic key reaches back 12 months only, so it cannot run these over the full history (inferred from that limit, not tested). A run without a key stops with a message before it creates anything.

## The list

```
heft ingest                       # index history, constituents, daily prices (resumable, idempotent)
heft ingest-listings              # ranked listings paired with each monthly rebalance
heft ingest-intraday              # 5-minute rows around 00:00 UTC on a few dates (keyless)
heft refetch --into DIR           # the full published dataset from nothing
heft compare DIR                  # that dataset's value fingerprint against the published one (no key)
heft normalize                    # rebuild the tables from the raw archive (offline)
heft analyze                      # reconciliation, attribution, error budget, supply events, rebalances
heft export                       # explorer data -> data/export
heft contract                     # TypeScript types from the Pydantic schema
heft contract --check             # fails if any generated file is stale
heft unseen check                 # the registered out-of-sample test
heft verify                       # offline checks; --keyless adds the re-derivation
heft verify --explain cmc100 2024-05-30   # worked arithmetic for one day, from the export
heft revisions                    # re-fetch a few windows (keyless) and diff them against the archive
heft status                       # table row counts and credits recorded
```

{{cards:reproduce,verify}}
