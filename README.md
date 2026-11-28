# Heft

[![CI](../../actions/workflows/ci.yml/badge.svg)](../../actions/workflows/ci.yml)

Heft rebuilds CoinMarketCap's own indices, **CMC100** and **CMC20**, from CoinMarketCap's own market
caps and prices. For any day it shows what moved the index and whether it was price or circulating
supply, with every figure traceable to the archived API response it came from. The residual between
our rebuild and CMC's published number is shown openly, never hidden.

Data provided by CoinMarketCap.

## Prove it: one command, no API key

```
python -m pip install -e ".[dev]"
heft verify
```

`heft verify` needs no key and no network. It recomputes the claims instead of repeating them:

```
[PASS] export files
       13 files, 17.8 MB: every sha256 matches the manifest and every file validates against the schema
       - method m3.1, 2024-01-01 to 2026-11-19, 1054 days
[PASS] headline numbers
       every decomposition and accuracy figure in headlines.json recomputed from the exported series
       - CMC100 full (2024-01-01 to 2026-11-19): published +22.97% = price +16.21% + supply +6.79 pts + open residual -0.04 pts
       - CMC100 last 12m (2025-11-19 to 2026-11-19): published -34.86% = price -35.87% + supply +1.00 pts + open residual -0.00 pts
       - CMC20 full (2024-01-01 to 2026-11-19): published +28.20% = price +24.26% + supply +4.55 pts + open residual -0.62 pts
       - CMC20 last 12m (2025-11-19 to 2026-11-19): published -35.20% = price -35.80% + supply +0.88 pts + open residual -0.28 pts
       - CMC100 rebuilt level ends +0.029% from the published one (price-only -5.49%); mean daily error 0.0158 pp over 1053 days, correlation 0.9999
       - CMC20 rebuilt level ends +0.480% from the published one (price-only -3.07%); mean daily error 0.0253 pp over 1053 days, correlation 0.9998
[PASS] attribution by hand
       83,659 constituent-days over 2,106 index-days recomputed from their raw market caps
       - contribution = weight x (market cap now / market cap before - 1); contributions sum to the rebuilt return; relative contributions sum to about zero; price + supply = contribution
[PASS] error budget
       supply share, accuracy by regime and the CMC20 divisor sawtooth recomputed from budget.json and the exported series
       - CMC100: supply growth is 100.5% of the price-only drift (-5.49% level error); after every step +0.038%
       - CMC20: supply growth is 115.4% of the price-only drift (-3.07% level error); after every step +0.120%
       - CMC100 mean daily error 0.0071 pp back-filled (342 days) vs 0.0201 pp live (711 days); residual lag-1 autocorrelation -0.50
       - CMC20 mean daily error 0.0027 pp back-filled (608 days) vs 0.0563 pp live (445 days); residual lag-1 autocorrelation -0.47
       - CMC20 divisor: -0.30 bp a day inside a month (-3.04% in total), +8.93 bp on the 1st (+3.04%); units change for 100% of members on the 1st and 0% on other days (unit shares come from the archive-built tables)
[PASS] methodology conformance
       11 rules regraded from their evidence: 8 pass, 3 partial, 0 mismatch (anything short of a pass is listed below, never hidden)
       - PARTIAL  CMC20 is the top 20 by rank after dropping stablecoins, minus limited-investability names: 18.6 of 20 on average (observed)
       - PARTIAL  CMC100 has 100 members and CMC20 has 20: 56 CMC100 days below 100 (documented)
       - PARTIAL  Levels refresh at the stated frequency: 1 of 3 statements consistent (observed)
       - 5-minute check: 10 responses on the keyless route, 10 credits reported
[PASS] period attribution
       every headline window's linked contributions add up to the published period return
       - CMC100 full history, published +22.97%: linked daily contributions give price +16.71 + supply +6.31 + residual -0.05 pts; the held-basket counterfactual in headlines.json gives price +16.21 + supply +6.79 + residual -0.04 pts (same total, two definitions)
       - CMC20 full history, published +28.20%: linked daily contributions give price +24.71 + supply +4.08 + residual -0.59 pts; the held-basket counterfactual in headlines.json gives price +24.26 + supply +4.55 + residual -0.62 pts (same total, two definitions)
[PASS] first-principles replica
       tracking error, daily-error histogram, gap series and window increments recomputed from the exported replica levels and the published index levels
       - CMC100 pure: final level -0.07% from the published one, largest gap 0.58% (2024-03-19), daily error 0.0160 pp mean / 0.064 pp p95
       - CMC20 pure: final level +0.63% from the published one, largest gap 0.63% (2026-11-19), daily error 0.0307 pp mean / 0.116 pp p95
       - CMC20 observed: final level -0.15% from the published one, largest gap 0.58% (2026-06-04), daily error 0.0262 pp mean / 0.113 pp p95
       - comparison, listing dated R: CMC100 pure final +0.20%, mean gap 0.147%
       - comparison, listing dated R: CMC20 pure final +0.83%, mean gap 0.159%
       - comparison, listing dated R: CMC20 observed final +0.10%, mean gap 0.020%
       - an index rebuilt from CMC's own listings and quotes: consistent with its published level, not independent of it
[PASS] input ablation
       366 statistics, the monthly counts and every per-month miss recomputed from the exported levels and the published levels; runs sharing a supply setting match to the first rebalance
       - CMC100: 35 baseline baskets agree with replica.json's overlap with the published members within the pooled small names (up to 56 a day: a bound)
       - CMC100, 2024-01 to 2026-10: with supply frozen the rebuild misses the published monthly move by more in 31 of 34 months; median miss 0.159% frozen vs 0.011% live
       - CMC100 baseline, 2024-01-01 to 2026-11-19: mean level gap 0.048%, mean daily error 0.0160 pp
       - CMC100 freeze_supply, 2024-01-01 to 2026-11-19: mean level gap 3.076%, mean daily error 0.0271 pp
       - CMC100 no_rebalancing, 2024-01-01 to 2026-11-19: mean level gap 0.574%, mean daily error 0.0365 pp
       - CMC100 buy_and_hold, 2024-01-01 to 2026-11-19: mean level gap 1.613%, mean daily error 0.0559 pp
       - CMC20: 35 baseline baskets agree with replica.json's overlap with the published members exactly
       - CMC20, 2024-01 to 2026-10: with supply frozen the rebuild misses the published monthly move by more in 25 of 34 months; median miss 0.109% frozen vs 0.048% live
       - CMC20 baseline, 2024-01-01 to 2026-11-19: mean level gap 0.148%, mean daily error 0.0307 pp
       - CMC20 freeze_supply, 2024-01-01 to 2026-11-19: mean level gap 1.639%, mean daily error 0.0328 pp
       - CMC20 no_rebalancing, 2024-01-01 to 2026-11-19: mean level gap 0.442%, mean daily error 0.0392 pp
       - CMC20 buy_and_hold, 2024-01-01 to 2026-11-19: mean level gap 1.268%, mean daily error 0.0463 pp
       - limit: these key-free checks confirm the export is internally consistent; they cannot show that the exported levels came from the stated ablation. That needs the local archive (rebuild from the archive)
[PASS] listing alignment
       70 listings: each is the snapshot stamped D+1 (closest of four stamps on every date), recomputed from the exported market caps
       - median gap at stamp D+1: 0.003% to 0.029% (limit 0.1%); the next-best stamp is at least 75x worse (required 10x)
       - 16,785 quote market caps agree with the attribution file's own inputs
       - pairing recorded in four files: the basket for rebalance R is selected from the listing with quote stamp R+0 (the listing dated R-1); 35 rebalances, one listing each
[PASS] supply events and provenance
       272 events recompute from weight x supply change; 11,137 provenance references resolve across 334 archived responses
       - each response is listed with its endpoint, params hash, body sha256, fetch time, status and credit cost (references only; no response bodies are published)
[PASS] rebuild from the committed real-data excerpt
       11 real days of both indices rebuilt into every derived table (reconciliation, attribution, error budget, supply events, rebalances, CMC20 divisor); digest matches the committed one
       - derived digest 52ce3f20c86756a2
[SKIP] archive integrity
       no local archive at /mnt/heft/data (it is never committed; `heft ingest` with an API key builds it, so these checks run only where it exists)
[SKIP] rebuild from the archive
       no local archive at /mnt/heft/data (it is never committed; `heft ingest` with an API key builds it, so these checks run only where it exists)

RESULT: PASS  (11 passed, 0 failed, 2 skipped)
```

What each check does, and what a SKIP means:

| Check | What it proves | Needs |
|---|---|---|
| export files | every data file matches the sha256 in the manifest and validates against the Pydantic schema | the committed export |
| headline numbers | every number in `headlines.json` is recomputed from the exported index series alone | the committed export |
| attribution by hand | each constituent's contribution is recomputed from its raw market caps: weight x (market cap now / before - 1) | the committed export |
| error budget | the supply share of the drift, accuracy before and after each index's launch, and the CMC20 divisor sawtooth recompute from `budget.json` and the series | the committed export |
| methodology conformance | each documented index rule (base level, monthly rebalance, weights, exclusions, selection, member count, refresh, 00:00 timing) is regraded pass / partial / mismatch from the evidence in `conformance.json` and the other exported files; anything short of a pass is listed | the committed export |
| period attribution | each headline window is linked with Carino's method from the exported attribution; names + tail + residual must equal the published period return, which must equal the published level ratio | the committed export |
| first-principles replica | the index rebuilt from the ranked listings and market caps (not from CMC's published weights), at the methodology's reference instant, with the snapshot a day later kept as a comparison: tracking error, error histogram, gap series, window increments and the comparison all recompute from the exported levels and the published levels | the committed export |
| input ablation | the replica with one input switched off (supply frozen between rebalances; no rebalancing; both, also with the two ended price series removed; names ordered by market cap), in `ablation.json`: every run's level gap and daily error, each complete month's miss against the published move with supply live and frozen, the counts and medians all recompute from exported levels; runs sharing a supply setting must match through the first rebalance. It cannot show the exported levels came from the stated ablation: that needs the local archive (rebuild from the archive) | the committed export |
| listing alignment | every ranked listing (70 of them: the listings dated R-1 and R for 35 rebalances) is the snapshot stamped D+1: its top-100 market caps against the quotes at D-1, D, D+1, D+2, with D+1 closest by a wide margin on every date, recomputed from `alignment.json`; and the pairing parameter is one value across four files | the committed export |
| supply events and provenance | every event's impact recomputes; every provenance reference points at a real entry | the committed export |
| rebuild from the committed excerpt | 11 real days are pushed through the whole engine into every derived table and the digest must equal the committed one | a checkout |
| archive integrity | every stored response body is re-hashed against its sha256 | the local archive |
| rebuild from the archive | every table is rebuilt from the archive alone; the archive digest, derived digest and every exported file must match the committed manifest | the local archive |

The raw archive behind the published export (about 21 MB compressed on disk, 108 MB of CMC responses
uncompressed) and the database are local artifacts, not committed, so on a fresh clone the last two checks
print SKIP, never PASS: they work from the author's own archive, and CI runs the rest. A newly fetched archive
will not match the published digest, because stored responses carry CoinMarketCap's request time. To check
against CoinMarketCap independently, run `heft verify --keyless`, which re-fetches CMC's public routes for the
last 12 months and re-derives from them.

### Re-derive from CoinMarketCap itself

```
heft verify --keyless
```

With no key, this re-fetches the index history and the last 12 months of every constituent's daily
price through CoinMarketCap's public routes (retrying politely when the rate limit answers 429, so
it takes a few minutes), rebuilds both indices from that fresh data, and shows our rebuilt numbers
beside CMC's published ones:

```
[PASS] CMC100 re-derived from keyless data
       2025-11-30 to 2026-11-20: reconciles to the published index
       - published -33.80% | rebuilt -33.79% (price -34.76% + supply +0.97 pts) | open residual -0.01 pts | level error +0.017% | daily correlation 0.9998
[PASS] CMC20 re-derived from keyless data
       2025-11-30 to 2026-11-20: reconciles to the published index
       - published -34.16% | rebuilt -33.95% (price -34.81% + supply +0.86 pts) | open residual -0.21 pts | level error +0.320% | daily correlation 0.9993
[PASS] keyless fetch
       100 requests, 16 retried after rate limits, 165s; no API key read or sent
```

(A real run on 21 November 2026. The window is the last 355 days, so the dates and figures move with
the day it is run.)

This is not run in CI: a shared runner hits the keyless rate limit and would make CI flaky. The
public routes only reach back 12 months, so the full 2.9-year history in the explorer needs a key.

### In the browser

Section 05 of the explorer ("Check it yourself") re-runs the offline export checks live in a web worker, as 11
checks: the file hashes, the headline figures, every constituent's contribution, the supply events, the
provenance references, the error budget, the rule checks, the period attribution, the from-scratch rebuild
(the replica), the input ablation and the listing alignment. Where a figure is recomputed, the stored value is
shown beside the new one. A browser cannot call CoinMarketCap (CORS), so this shows the export is internally
consistent, not that it matches CoinMarketCap; `heft verify` and `heft verify --keyless` are the from-source
checks.

### Work one day by hand

```
heft verify --explain cmc100 2024-05-30
```

Prints, for one index and date, the arithmetic behind that day's numbers from the committed export, with
every line marked `ok` or `MISMATCH`: each constituent's market caps, growth, contribution (weight x
growth), relative contribution and price/supply split, then the reconciliation (contributions sum to the
rebuilt return, the level ratio, the open residual) and the archived responses the day came from. It is
the terminal twin of the explorer's "show the work" panel. It reads only the export (no key, no
network); `--top N` sets how many constituents are worked in full (default 10, `0` for all), and every
constituent is recomputed either way. It exits 1 on any mismatch, 2 on an unknown index or date.

```
GRAM (id 11419), prior-day weight 0.96%
    market cap 2.245952373e+10 -> 1.565579041e+10: growth -30.2933%
    contribution = 0.0096 x -30.2933% = -29.08 bp   stored -29.08 bp   ok
    relative = 0.0096 x (-30.2933% - -1.6081%) = -27.54 bp   stored -27.54 bp   ok
    price 6.463461461 -> 6.492815379 (+0.4542%), circulating supply 3,474,844,534 -> 2,411,248,356 (-30.6085%)
    price part +0.44 bp + supply part -29.52 bp = -29.08 bp   contribution -29.08 bp   ok
...
246 lines recomputed, 0 do not match the export.
```

### Does CoinMarketCap revise its history?

```
heft revisions
```

heft assumes the history it archived never changes afterwards. This tests that on a small, bounded
sample: it re-fetches 3 historical 10-day index windows per index and two 30-day quote windows for 5
assets (BTC, ETH and three others) through the keyless public routes (no key; the fresh responses go to
a scratch directory, never into your archive), and diffs every value against the local archive,
reporting any difference with its date and field, or "No revisions found." It uses about 10 credits as
reported by the responses, takes a few seconds, and exits 1 if it finds a revision.

```
Re-fetched 8 historical windows through the public routes (no key): 8 requests, 0 retried after rate limits, 10 credits reported.
Compared 5,904 values dated 2025-12-27 to 2026-11-15 against the local archive.
  cmc100 2025-12-31 to 2026-01-09: 1,010 values, identical
  ...
No revisions found.
```

**Run it a few times, on different days, before judging.** One clean run is weak evidence: it samples a few
windows (the keyless routes reach back about 12 months, so older history cannot be tested at all), and a
revision could land after the run or outside the sample. It needs the local archive, so it is for anyone who
has run `heft ingest`.

## Which listing a basket is selected from

`listings/historical?date=D` is an end-of-day snapshot: its market caps equal the quote stamped D+1 00:00
(`heft verify` checks this on every listing). The basket for a rebalance on date R is selected from the listing
whose quote stamp is R+k, an explicit, recorded parameter (`heft.pairing`; `HEFT_RANK_STAMP_OFFSET` overrides it).

**The default, k=0, is CMC's documented reference instant.** The CMC100 and CMC20 index methodology puts the
monthly rebalance "at 12:00 AM UTC on the first day of each month" and strikes the month-end level from data "as
of 12:00 AM UTC on the first day of the following month". The listing dated R-1 is the snapshot at exactly that
instant, so the baskets (the selection audit and the replica) are selected from it, ranked by the listing's own
`cmc_rank`. The methodology does not separately say which snapshot the ranking is taken from.

**A snapshot a day later (k=+1, the listing dated R) is kept as a disclosed comparison, not a best-of.** Names
matched of 100 (CMC100) and of 20 (CMC20), by half year, at the reference instant and a day later:

| | 2024 H1 | 2024 H2 | 2025 H1 | 2025 H2 | 2026 H1 | 2026 H2 |
|---|---|---|---|---|---|---|
| CMC100, reference instant | 99.17 | 99.00 | 99.00 | 99.50 | 100.00 | 100.00 |
| CMC100, a day later | 100.00 | 99.83 | 100.00 | 99.00 | 98.17 | 99.00 |
| CMC20, reference instant | 19.33 | 19.00 | 18.83 | 18.50 | 18.00 | 18.00 |
| CMC20, a day later | 19.67 | 19.17 | 19.00 | 18.50 | 18.00 | 18.00 |

Over all 35 rebalances CMC100 matches 99.43 of 100 names at the reference instant (99.34 a day later) and CMC20
18.63 of 20 (18.74). For CMC100 the early rebalances fit the day-later snapshot marginally better and the recent
ones fit the reference instant; for CMC20 the day-later snapshot is marginally better early and the two tie from
mid-2025. This is reported, not resolved, and it is not attributed to anything on CoinMarketCap's
side. The recent tighter fit coincides in time with the CMC20 launch (1 September 2025); no cause is asserted.

At the reference instant the first-principles replica of CMC100 tracks the published level with a mean gap of
**0.048%**, against **0.147%** under the snapshot a day later (final level -0.07% against +0.20%). CMC20 under the
documented rule moves from 0.159% to 0.148% (final +0.63% against +0.83%). The CMC20 variant with LEO and XMR
removed, which is an observation and not a rule, fits better with the snapshot a day later (mean gap 0.020%
against 0.179% at the reference instant), because the two pairings select different names at a few boundary
rebalances. LEO is selected by the rule but absent from CMC20 on 32 of 35 rebalances and XMR on 14.

Rebalance dates come from the index (its month starts), never from which listing dates happen to be present, and
a required listing that is missing is an error, never a substitution. The offset in force is recorded in
`conformance.json`, `replica.json`, `provenance.json` and `alignment.json`.

## What this is, and what it is not

Heft reproduces CMC's index **from CMC's own data**. Agreement shows that CMC's published index is
internally consistent with CMC's own market caps and prices. It is **not independent verification**:
if the market data were wrong, the rebuild would be wrong in the same way. The open residual
(+0.03% over 1,053 days for CMC100, +0.48% for CMC20 on published weights) is what remains
unexplained. About 0.5 bp a day of the index's return comes from circulating supply changing; that
is an observation of how the published level behaves, not a claim that CMC is wrong.

## How it works

```
 CoinMarketCap API (index history, daily quotes, ranked listings)
        |   rate-limited async client: backoff on 429/5xx; every response archived
        v
 raw archive: gzip bodies, content-addressed, sha256 + request params hash      (local, never committed)
        |   normalise (idempotent; reads only the archive)
        v
 SQLite: index_snapshot, index_constituent, asset_price, listing_snapshot
        |   engine: reconstruct -> attribute -> error budget -> supply events -> rebalances
        v
 derived tables, rebuildable from the archive and stamped with a digest
        |   export: deterministic JSON + manifest + provenance map; TypeScript types generated from Pydantic
        v
 web/public/data  -->  explorer (Vite + React + Observable Plot + d3)       (deploys as a standalone app)

 heft verify closes the loop: re-hash the archive -> rebuild -> compare with the committed manifest;
 --keyless re-fetches the public routes and re-derives.
```

The method (from CMC's published index methodology): the index is the sum of price x circulating
supply over a divisor, market-cap weighted, rebalanced monthly. So the daily return of the basket
held at yesterday's published weights is the market-cap-weighted growth of its constituents' market
caps. Supply changes pass through the level; ignore them and the rebuild drifts -5.49% over the
history (see the explorer's first section).

## A worked reconciliation

**One constituent on one day.** GRAM in CMC100 on 30 May 2024 (every number below is in the export and
traceable in the explorer's "Show the work" panel):

| Input | Value | Where it comes from |
|---|---|---|
| weight on 2024-05-29 | 0.96% | `/v3/index/cmc100-historical`, `constituents[id=11419].weight` |
| market cap, 29 May | 22,459,523,730 | `/v3/cryptocurrency/quotes/historical`, `quote.USD.market_cap` |
| market cap, 30 May | 15,655,790,410 | same |
| of which price | 6.463461461 to 6.492815379 (+0.454%) | `quote.USD.price` |
| of which circulating supply | 3,474,844,534 to 2,411,248,356 (-30.608%) | `quote.USD.circulating_supply` |

```
growth        = 15,655,790,410 / 22,459,523,730 - 1                 = -30.293%
contribution  = weight x growth = 0.96% x -30.293%                  = -29.08 bp   (exported -29.08 bp)
index return  = sum of every constituent's contribution             = -1.608%     (CMC published -1.611%)
relative      = weight x (growth - index return) = 0.96% x (-30.293% + 1.608%) = -27.54 bp
supply part   = weight x (growth - price return) = 0.96% x -30.748% = -29.52 bp (almost all of it)
```

The published index fell 1.611% that day; 29 bp of that is one constituent's supply being cut by
30.6%. The 0.3 bp left between our -1.608% and CMC's -1.611% is the open residual.

**The headline.** CMC100 on 1 January 2024 is 100.00 and on 19 November 2026 it is 122.97 (+22.97%).
Holding the same weights and counting price changes alone gives 116.21 (+16.21%). Adding circulating
supply gives 123.01. So +22.97% = +16.21% price + 6.79 points supply + (-0.04) open residual. `heft
verify` recomputes exactly this from the exported series.

## Run each piece

Python 3.12. Everything below runs from the repo root.

```
python -m pip install -e ".[dev]"

export CMC_API_KEY=...            # only for ingest; read from the environment, never stored or logged
heft ingest                       # index history, constituents, daily prices (resumable, idempotent)
heft ingest-listings              # ranked listings paired with each monthly rebalance (needs a paid key)
heft ingest-intraday              # 5-minute rows around 00:00 UTC on a few dates (keyless public routes, no key)
heft normalize                    # rebuild the tables from the raw archive (offline)
heft analyze                      # reconciliation, attribution, error budget, supply events, rebalances
heft export                       # explorer data -> data/export
heft contract                     # TypeScript types from the Pydantic schema -> contract/, web/src/generated
heft contract --check             # fails if any generated file is stale
heft verify                       # offline checks (above); --keyless adds the re-derivation
heft verify --explain cmc100 2024-05-30   # worked arithmetic for one day, from the export
heft revisions                    # re-fetch a few windows (keyless) and diff them against the archive
heft status                       # table row counts and credits recorded

ruff check . && ruff format --check . && mypy
pytest                            # real-response fixtures, not mocks
```

The explorer is a standalone Vite app in `web/` with its own data and a verified copy of the types:

```
cd web
npm install
npm run dev        # refreshes public/data from data/export if present, then serves
npm run build      # verifies the vendored types, type-checks, builds to dist
npm test           # logic tests on the committed export
```

Deploy `web/` as a plain Vite project (Vercel Root Directory `web`; build `npm run build`, output
`dist`). Data is written to `./data` (`HEFT_DATA_DIR` overrides): `heft.sqlite` and `archive/`, both
git-ignored.

## Repository layout

| Path | What |
|---|---|
| `src/heft/` | client, archive, ingest, normalisation, engine, export, contract, verify |
| `tests/` | pytest; `tests/fixtures/` holds small real CMC responses and an 11-day real-data excerpt (see its `NOTICE`) |
| `contract/` | the export types, generated from the Pydantic schema |
| `web/` | the explorer, self-contained, with its own copy of the data and types |
| `.github/workflows/ci.yml` | ruff, mypy, pytest, offline verify, web build and tests |

## Honest limits

- One name, 1000SATS (id 28683), has no price from the API. The rule selects it on six CMC100 rebalances in
  2024 (it is in the published index on five of them, at 0.03% to 0.11% of the weight), so the replica cannot
  hold it and carries the rest renormalised. Every other name the rule selects is priced.
- The raw archive is not in the repository; two verify checks need it and report SKIP without it.
- The published daily value's exact timing is not documented; the residual contains about 2.8 bp of
  day-to-day timing noise, and one outlier (19 to 20 March 2024) holds about 40% of CMC100's squared
  error.
- The keyless routes reach back 12 months only and are rate limited.
- Some CMC numbers move for reasons we cannot see (DOGE's circulating supply flips about 10% every
  day or two; the explorer shows it as one recurring story, not 117 events).
- The hero's headline figures are not traced to individual responses; the single-day view is.

## Data and attribution

Data provided by CoinMarketCap. The committed export under `web/public/data` holds derived analytics
only (no response bodies); `tests/fixtures/` holds small samples of real API responses for testing,
described in `tests/fixtures/NOTICE`. All data remains CoinMarketCap's and is subject to its API
terms.
