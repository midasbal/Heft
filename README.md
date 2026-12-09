<p align="center">
  <img src="docs/assets/banner.svg" alt="heft: CoinMarketCap's CMC100 and CMC20, rebuilt from its own data. Archive, rebuild, attribute, verify." width="100%">
</p>

<h1 align="center">Heft: CMC100 and CMC20, rebuilt from CoinMarketCap's own data</h1>

<p align="center"><b>Heft rebuilds CoinMarketCap's two indices from CoinMarketCap's own market caps and prices. For any day it shows what moved the index and whether it was price or circulating supply, and it shows the residual between its rebuild and CoinMarketCap's published number openly. It is not independent verification: the rebuild uses CoinMarketCap's own data, so agreement shows that the published index is internally consistent, not that the data is right.</b></p>

<p align="center">

[![CI](../../actions/workflows/ci.yml/badge.svg)](../../actions/workflows/ci.yml) [![Live site](https://img.shields.io/badge/live-heft--plum.vercel.app-3861FB?style=flat-square&labelColor=0B0D14)](https://heft-plum.vercel.app) ![Python 3.12](https://img.shields.io/badge/python-3.12-8CA8FB?style=flat-square&labelColor=0B0D14) ![TypeScript](https://img.shields.io/badge/typescript-5.6-8CA8FB?style=flat-square&labelColor=0B0D14) ![Data to 19 Nov 2026](https://img.shields.io/badge/data_to-19_Nov_2026-8F97A8?style=flat-square&labelColor=0B0D14) ![heft verify: no key](https://img.shields.io/badge/heft_verify-no_key-16C784?style=flat-square&labelColor=0B0D14)

</p>

**Live:** [heft-plum.vercel.app](https://heft-plum.vercel.app). The explorer runs 12 checks in your browser, and `heft verify` (no key, no network) ends `RESULT: PASS  (12 passed, 0 failed, 3 skipped)` on a fresh clone. The three skipped checks need the local archive, which is not committed.

Heft archives every CoinMarketCap response it uses, rebuilds CMC100 and CMC20 from them, and attributes each day's move to price or circulating supply, constituent by constituent. The [explorer](https://heft-plum.vercel.app/app/) shows the rebuild beside the published level and traces each listed constituent's inputs to the archived response it came from. The [research page](https://heft-plum.vercel.app/research/) summarises six findings with the figures behind them, and the [docs](https://heft-plum.vercel.app/docs/) explain every part, from reading the chart to reproducing the dataset. Whatever does not reconcile is shown, and every check can be rerun: in the browser, with `heft verify`, or by fetching the inputs again.

<p align="center">
  <a href="https://heft-plum.vercel.app">Live site</a> &middot;
  <a href="https://heft-plum.vercel.app/app/">App</a> &middot;
  <a href="https://heft-plum.vercel.app/research/">Research</a> &middot;
  <a href="https://heft-plum.vercel.app/docs/">Docs</a> &middot;
  <a href="#check-it-one-command-no-api-key">Verify</a> &middot;
  <a href="#the-unseen-data-test-registered-in-advance-2026-11-28">The unseen test</a> &middot;
  <a href="#reproduce-the-dataset-from-nothing">Reproduce</a>
</p>

In the single-day view, each listed constituent's inputs (its published weight, and its price, market cap and circulating supply on that day and the day before) trace to the archived API response they came from, by reference: the response bodies are not published. The ranked listing behind each monthly rebalance is referenced the same way. Other figures are calculated from inputs and are not traced one by one, the headline figures among them. `heft verify` recalculates many of them from other exported numbers; [some are covered only by the file hashes](#what-offline-verification-can-and-cannot-prove).

Data provided by CoinMarketCap. Heft is an independent project and is not affiliated with CoinMarketCap.

## Contents

- [Review it in 5 minutes](#review-it-in-5-minutes)
- [Claims and evidence](#claims-and-evidence)
- [The numbers at a glance](#the-numbers-at-a-glance)
- [How it works](#how-it-works)
- [A worked reconciliation](#a-worked-reconciliation)
- [Check it: one command, no API key](#check-it-one-command-no-api-key)
- [Which listing a basket is selected from](#which-listing-a-basket-is-selected-from)
- [How close to the cutoff are the selection misses?](#how-close-to-the-cutoff-are-the-selection-misses)
- [The unseen-data test (registered in advance, 2026-11-28)](#the-unseen-data-test-registered-in-advance-2026-11-28)
- [Rounding limits: how much of the daily residual can rounding explain?](#rounding-limits-how-much-of-the-daily-residual-can-rounding-explain)
- [What this is, and what it is not](#what-this-is-and-what-it-is-not)
- [Reproduce the dataset from nothing](#reproduce-the-dataset-from-nothing)
- [Run each piece](#run-each-piece)
- [Repository layout](#repository-layout)
- [Honest limits](#honest-limits)
- [Hackathon](#hackathon)
- [Brand](#brand)
- [Data and attribution](#data-and-attribution)

## Review it in 5 minutes

1. **Open the site.** [The explorer](https://heft-plum.vercel.app/app/) opens on CMC100 since 1 January 2024: the published level, the rebuilt line, and how much of the move was price and how much circulating supply (section 01).
2. **Run the 12 checks in your browser.** In [section 05](https://heft-plum.vercel.app/app/#verify) press **Run the checks**. Your browser downloads the export and re-runs the checks in a web worker, with the stored value beside each recomputed one. This shows the export is internally consistent ([what that can and cannot prove](#what-offline-verification-can-and-cannot-prove)).
3. **Clone and run `heft verify`.** `python -m pip install -e ".[dev]"`, then `heft verify`. It needs no key and no network, and must end `RESULT: PASS  (12 passed, 0 failed, 3 skipped)` ([the full output](#check-it-one-command-no-api-key)).
4. **Follow one day by hand.** `heft verify --explain cmc100 2024-05-30` prints the arithmetic for one day from the committed export, every line marked `ok` or `MISMATCH`. It is the terminal twin of the explorer's "Show the work" panel ([the worked example](#a-worked-reconciliation)).
5. **Read the out-of-sample result.** [Section 08](https://heft-plum.vercel.app/app/#unseen) and [`prereg/results/`](prereg/results) hold the result for the 1 December 2026 rebalance, and [the unseen-data section](#the-unseen-data-test-registered-in-advance-2026-11-28) says what the registration does and does not establish, including that the repository was private when it was made.

## Claims and evidence

Each main claim, the number behind it, where it is computed, how to check it, and its stated limit. Every figure comes from the committed export in [`web/public/data`](web/public/data).

| Claim | Number | Computed in | Check it | Stated limit |
|---|---|---|---|---|
| CMC100 is rebuilt closely from CoinMarketCap's own data | rebuilt level ends +0.029% from the published one; mean daily error 0.0158 pp over 1053 days; daily correlation 0.9999 | [`engine/reconstruct.py`](src/heft/engine/reconstruct.py), [`engine/headlines.py`](src/heft/engine/headlines.py) | `heft verify` (headline numbers); [app section 01](https://heft-plum.vercel.app/app/#rebuild) | CoinMarketCap's own data: consistency, not independent verification |
| CMC20 likewise | +0.480%; 0.0253 pp over 1053 days; correlation 0.9998 | same | same | the weaker of the two: [rounding does not explain its residual](#rounding-limits-how-much-of-the-daily-residual-can-rounding-explain) |
| The move splits into price and circulating supply | CMC100 +22.97% = +16.21% price + 6.79 points supply + (-0.04) open residual; CMC20 +28.20% = +24.26% + 4.55 points + (-0.62) | [`engine/attribution.py`](src/heft/engine/attribution.py), [`engine/headlines.py`](src/heft/engine/headlines.py) | `heft verify` (attribution by hand, headline numbers); [app section 02](https://heft-plum.vercel.app/app/#day) | the headline figures are calculated, not traced to individual responses |
| Rules CoinMarketCap states mostly hold | 11 rules: 8 pass, 3 partial, 0 mismatch | [`engine/conformance.py`](src/heft/engine/conformance.py) | `heft verify` (methodology conformance); [app section 04](https://heft-plum.vercel.app/app/#conformance) | tags are not point-in-time; every partial is listed |
| Rounding cannot explain the daily residual | at least 46.1% (CMC100) and 80.8% (CMC20) of the summed absolute residual cannot be rounding | [`engine/rounding.py`](src/heft/engine/rounding.py) | `heft verify` (error budget); [app section 03](https://heft-plum.vercel.app/app/#budget) | CMC100's figure needs the archive to confirm ([why](#why-cmc100s-rounding-figures-need-the-archive)) |
| The index can be rebuilt without the published weights | replica ends -0.07% (CMC100) and +0.63% (CMC20) from the published level | [`engine/replica.py`](src/heft/engine/replica.py), [`engine/ablation.py`](src/heft/engine/ablation.py) | `heft verify` (first-principles replica, input ablation); [app sections 06 and 07](https://heft-plum.vercel.app/app/#replica) | today's tags applied to past dates; hindsight cannot be ruled out |
| The method holds on data it had not seen | 15 registered checks: 5 pass, 2 cannot reject yet, 8 pending (as of 3 Dec 2026) | [`unseen.py`](src/heft/unseen.py), [`prereg/`](prereg) | `heft unseen check`; [app section 08](https://heft-plum.vercel.app/app/#unseen) | registered in a then private repository, so the registration's own condition was not met; one rebalance is limited evidence |
| The dataset can be reproduced | `heft refetch` then `heft compare` matched the published value fingerprint in all sections (run live on 28 November 2026) | [`refetch.py`](src/heft/refetch.py), [`fingerprint.py`](src/heft/fingerprint.py) | `heft compare DIR` (no key); [reproduce](#reproduce-the-dataset-from-nothing) | holds only while CoinMarketCap serves the same values; refetch needs a key with longer history |

## The numbers at a glance

Static charts, drawn from the export by [`web/scripts/readme-assets.mjs`](web/scripts/readme-assets.mjs) and held to it by a test.

<p align="center"><img src="docs/assets/cmc100-published-vs-rebuilt.svg" alt="CMC100, the published level and our rebuild, 1 January 2024 to 19 November 2026: 122.97 published, 123.01 rebuilt." width="100%"></p>

<p align="center"><img src="docs/assets/price-vs-supply.svg" alt="Price against supply: CMC100 +22.97% is +16.21% price and +6.79 points supply; CMC20 +28.20% is +24.26% price and +4.55 points supply." width="100%"></p>

<p align="center"><img src="docs/assets/residual-vs-rounding.svg" alt="CMC100 daily residual against the worst-case rounding bound: 842 of 1053 days are within the bound." width="100%"></p>

## How it works

```mermaid
flowchart LR
  API["CoinMarketCap API<br/>index history, daily quotes,<br/>ranked listings"] -->|"rate-limited async client,<br/>every response archived"| ARC[("Raw archive<br/>gzip bodies, sha256 + request hash<br/>local, never committed")]
  ARC -->|"normalise<br/>(idempotent, reads only the archive)"| DB[("SQLite<br/>index_snapshot, index_constituent,<br/>asset_price, listing_snapshot")]
  DB -->|"engine"| ENG["reconstruct, attribute,<br/>error budget, supply events,<br/>rebalances"]
  ENG -->|"export"| EXP["web/public/data<br/>deterministic JSON, manifest,<br/>provenance map"]
  EXP --> SITE["Site<br/>/app/, /research/, /docs/"]
  EXP --> VER["heft verify"]
  ARC -.->|"re-hash, rebuild, compare<br/>with the committed manifest"| VER
  API -.->|"--keyless: re-fetch public routes,<br/>re-derive"| VER
```

Derived tables are rebuildable from the archive and stamped with a digest. The export is deterministic JSON plus a
manifest and a provenance map, and the TypeScript types are generated from the Pydantic schema. The explorer is a
Vite and React app with Observable Plot and d3; it deploys as a standalone app.

The method (from CMC's published index methodology): the index is the sum of price x circulating
supply over a divisor, market-cap weighted, rebalanced monthly. So the daily return of the basket
held at yesterday's published weights is the market-cap-weighted growth of its constituents' market
caps. Supply changes pass through the level; ignore them and the rebuild drifts -5.49% over the
history (see the explorer's first section).

## A worked reconciliation

**One constituent on one day.** GRAM in CMC100 on 30 May 2024. The inputs in the table are in the export,
and the explorer's "Show the work" panel traces each to the archived response it came from. The lines
under the table are calculated from them (the percentages in the last two rows too):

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
30.6%. The 0.3 bp left between our -1.608% and CMC's -1.611% is the open residual. Rounding of the published
levels and weights could by itself move that day's figure by up to 2.0 bp, so this one is within its reach; that
does not show rounding caused it.

**The headline.** CMC100 on 1 January 2024 is 100.00 and on 19 November 2026 it is 122.97 (+22.97%).
Holding the same weights and counting price changes alone gives 116.21 (+16.21%). Adding circulating
supply gives 123.01. So +22.97% = +16.21% price + 6.79 points supply + (-0.04) open residual. `heft
verify` recomputes exactly this from the exported series. These headline figures are calculated, and are
not traced to individual responses.

## Check it: one command, no API key

```
python -m pip install -e ".[dev]"
heft verify
```

`heft verify` needs no key and no network. Instead of repeating the figures, it recalculates many of them
from other exported numbers ([what it cannot recalculate](#what-offline-verification-can-and-cannot-prove)):

```
[PASS] export files
       17 files, 18.3 MB: every sha256 matches the manifest and every file validates against the schema
       - method m3.1, 2024-01-01 to 2026-11-19, 1054 days
[PASS] headline numbers
       decompositions, accuracy figures, the supply contribution rate, the event selections and summaries and the rebalance summaries in headlines.json recomputed from the exported series, events and rebalances
       - CMC100 full (2024-01-01 to 2026-11-19): published +22.97% = price +16.21% + supply +6.79 pts + open residual -0.04 pts
       - CMC100 last 12m (2025-11-19 to 2026-11-19): published -34.86% = price -35.87% + supply +1.00 pts + open residual -0.00 pts
       - CMC20 full (2024-01-01 to 2026-11-19): published +28.20% = price +24.26% + supply +4.55 pts + open residual -0.62 pts
       - CMC20 last 12m (2025-11-19 to 2026-11-19): published -35.20% = price -35.80% + supply +0.88 pts + open residual -0.28 pts
       - CMC100 rebuilt level ends +0.029% from the published one (price-only -5.49%); mean daily error 0.0158 pp over 1053 days, correlation 0.9999
       - CMC20 rebuilt level ends +0.480% from the published one (price-only -3.07%); mean daily error 0.0253 pp over 1053 days, correlation 0.9998
       - limit: each rebalance's own effect (effect_bp, max_abs_gap_bp) needs the archive
[PASS] attribution by hand
       83,659 constituent-days over 2,106 index-days recomputed from their raw market caps; their prices and supplies agree with those caps, with their returns and from one day to the next
       - contribution = weight x (market cap now / market cap before - 1); contributions sum to the rebuilt return; relative contributions sum to about zero; price + supply = contribution
[PASS] error budget
       supply share, accuracy by regime and the CMC20 divisor sawtooth recomputed from budget.json and the exported series
       - CMC100: supply growth is 100.5% of the price-only drift (-5.49% level error); after every step +0.038%
       - CMC20: supply growth is 115.4% of the price-only drift (-3.07% level error); after every step +0.120%
       - CMC100 mean daily error 0.0071 pp back-filled (342 days) vs 0.0201 pp live (711 days); residual lag-1 autocorrelation -0.50
       - CMC20 mean daily error 0.0027 pp back-filled (608 days) vs 0.0563 pp live (445 days); residual lag-1 autocorrelation -0.47
       - CMC20 divisor: -0.30 bp a day inside a month (-3.04% in total), +8.93 bp on the 1st (+3.04%); units change for 100% of members on the 1st and 0% on other days (unit shares come from the archive-built tables)
       - rounding limits, CMC100: rounding partly explains it; 842 of 1053 days within the worst-case bound; at least 46% of the summed absolute residual cannot be rounding
       - rounding limits, CMC20: rounding does not explain it; 645 of 1053 days within the worst-case bound; at least 81% of the summed absolute residual cannot be rounding
[PASS] methodology conformance
       11 rules regraded from their evidence: 8 pass, 3 partial, 0 mismatch (anything short of a pass is listed below, never hidden)
       - PARTIAL  CMC20 is the top 20 by rank after dropping stablecoins, minus limited-investability names: 18.6 of 20 on average (observed)
       - PARTIAL  CMC100 has 100 members and CMC20 has 20: 56 CMC100 days below 100 (documented)
       - PARTIAL  Levels refresh at the stated frequency: 1 of 3 statements consistent (observed)
       - selection boundaries, CMC100: 37 of 46 replica misses within 10 places of the cut (chance 10%): partly supported
       - selection boundaries, CMC20: 55 of 96 replica misses within 2 places of the cut (chance 6%): partly supported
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
       272 events recompute from weight x supply change, the series and the exported supplies (14-day reversals included); 11,137 provenance references resolve across 334 archived responses
       - each response is listed with its endpoint, params hash, body sha256, fetch time, status and credit cost (references only; no response bodies are published)
[PASS] value fingerprint
       the section fingerprints follow from their partitions and combine into the overall one; 2,198 rows in 2 of 7 core tables (daily and 5-minute index levels) re-hashed from the export to the published partitions
       - overall 900f8d9222af5b5678997d46ae7308f5914c8010e421b4bd0ab6cc7fab16d983
       - core 8acc232f6f30a60151961c9fce65eb2ddc30c4d38b5c292755ba25b7898cc32f
       - selection 10e3108e2c00d0f032d3aab1e879278f4b03e6a2205470658d9afacd045f031d
       - other_tags 78b2a17f8d72680366c0415edc699e4b7841fdc87b9ef6f6f114263e69fc379b
       - names 3d5638b7d453829fa1368a72ceaaa3c40dea420c4b6c573a4c22489086b87d28
       - legacy overall 1a9da5c6bbc2f9ad2e220700588415492f4f27f8989b3fdea4b2d137510f78e2 (heft-values-1, the format the unseen-data registration recorded): follows from its section hashes; core and names are the hashes above; its selection hash is not recomputed here
       - scope: m3.1, 2024-01-01 to 2026-11-19, 216 assets with prices, 70 listing dates, 45 5-minute timestamps
       - limit: NOT re-hashed without the archive: core index_update_time, index_constituent, asset_price, listing_market_cap, intraday_constituent;
       - also all of selection, other_tags and names. The next line says why:
       - the export holds those values only in part or not at all, and quote inputs rounded, so it cannot give the same bytes
       - unseen-data registration: the text re-hashes to 41747f0eec861761; its 15 checks, thresholds and dates are shown as written; 1 result files, 8 checks pending; compared with prereg/results/ (1 files)
[PASS] rebuild from the committed real-data excerpt
       11 real days of both indices rebuilt into every derived table (reconciliation, attribution, error budget, supply events, rebalances, CMC20 divisor); digest matches the committed one
       - derived digest 52ce3f20c86756a2
[SKIP] archive integrity
       no local archive at /mnt/heft/data (it is never committed; `heft ingest` with an API key builds it, so these checks run only where it exists)
[SKIP] rebuild from the archive
       no local archive at /mnt/heft/data (it is never committed; `heft ingest` with an API key builds it, so these checks run only where it exists)
[SKIP] value fingerprint from the archive
       no local archive at /mnt/heft/data (it is never committed; `heft ingest` with an API key builds it, so these checks run only where it exists)

RESULT: PASS  (12 passed, 0 failed, 3 skipped)
```

What each check does, and what a SKIP means:

| Check | What it checks | Needs |
|---|---|---|
| export files | every data file matches the sha256 in the manifest and validates against the Pydantic schema | the committed export |
| headline numbers | the decompositions, accuracy figures (mean, median, 95th percentile and largest daily error), supply contribution rate, featured and largest supply events, and event and rebalance summaries in `headlines.json` are recomputed from the exported series, supply events and rebalances, and the series' own arithmetic must hold. Each rebalance's own effect is not recomputed: that needs the archive | the committed export |
| attribution by hand | each listed constituent's contribution is recomputed from its raw market caps: weight x (market cap now / before - 1). Its price and supply must agree with those caps, with the stated returns and components, and from one day to the next | the committed export |
| error budget | the supply share of the drift, accuracy before and after each index's launch, and the CMC20 divisor sawtooth recompute from `budget.json` and the series. The [rounding limits](#rounding-limits-how-much-of-the-daily-residual-can-rounding-explain) in `rounding.json` are recalculated from the series and the listed constituents with the checker's own rule; the pooled names' two daily sums can only be constrained | the committed export |
| methodology conformance | each documented index rule (base level, monthly rebalance, weights, exclusions, selection, member count, refresh, 00:00 timing) is regraded pass / partial / mismatch from the evidence in `conformance.json` and the other exported files; anything short of a pass is listed. The grading limits are the checker's own, and each printed limit sentence must match them. Each rebalance's kind, member counts, turnover and listed entry and exit weights must agree with the daily lists. The [selection boundaries](#how-close-to-the-cutoff-are-the-selection-misses) in `boundaries.json` are held to the miss counts, lists and market caps in other files where those exist, and every distance, share, chance figure and verdict is recalculated with the checker's own bands | the committed export |
| period attribution | each headline window is linked with Carino's method from the exported attribution; names + tail + residual must equal the published period return, which must equal the published level ratio | the committed export |
| first-principles replica | the index rebuilt from the ranked listings and market caps (not from CMC's published weights), at the methodology's reference instant, with the snapshot a day later kept as a comparison: tracking error, error histogram, gap series, window increments and the comparison all recompute from the exported levels and the published levels | the committed export |
| input ablation | the replica with one input switched off (supply frozen between rebalances; no rebalancing; both, also with the two ended price series removed; names ordered by market cap), in `ablation.json`: every run's level gap and daily error, each complete month's miss against the published move with supply live and frozen, the counts and medians all recompute from exported levels; runs sharing a supply setting must match through the first rebalance. It cannot show the exported levels came from the stated ablation: that needs the local archive (rebuild from the archive) | the committed export |
| listing alignment | every ranked listing (70 of them: the listings dated R-1 and R for 35 rebalances) is the snapshot stamped D+1: its top-100 market caps against the quotes at D-1, D, D+1, D+2, with D+1 closest by a wide margin on every date, recomputed from `alignment.json`; and the pairing parameter is one value across four files | the committed export |
| supply events and provenance | every event is recomputed from its weight and supply change, the series and the exported supplies, including whether supply came back within 14 days; every daily provenance reference points at a real entry | the committed export |
| value fingerprint | the section and overall hashes in `fingerprint.json` follow from its partition hashes and scope (and the legacy-format overall from its own section hashes, `core` and `names` being the same in both); the daily and 5-minute index levels are re-hashed from the export. It does not recompute the other values: the export holds them only in part, rounded or not at all. In the same check, the [unseen-data view](#the-unseen-data-test-registered-in-advance-2026-11-28) in `unseen.json`: the registration text must hash to the registered fingerprint (held by the checker), the shown thresholds and dates must be the registration's, every outcome must be the one a result file carried there holds, graded by the registered threshold and not dated before it could be scored, and no dry run is accepted. In a checkout, `heft verify` also requires the files shown to be exactly those in `prereg/results/`, byte for byte; the browser cannot see that folder | the committed export (and `prereg/` for the folder comparison) |
| rebuild from the committed excerpt | 11 real days are pushed through the whole engine into every derived table and the digest must equal the committed one | a checkout |
| archive integrity | every stored response body is re-hashed against its sha256 | the local archive |
| rebuild from the archive | every table is rebuilt from the archive alone; the archive digest, derived digest and every exported file must match the committed manifest | the local archive |
| value fingerprint from the archive | the whole fingerprint is recomputed from the stored responses, normalised afresh, and must equal `fingerprint.json` | the local archive |

The raw archive behind the published export (about 21 MB compressed on disk, 108 MB of CMC responses
uncompressed) and the database are local artifacts, not committed, so on a fresh clone the last three checks
print SKIP, never PASS: they work from the author's own archive, and CI runs the rest. A newly fetched archive
will not match the published digest, because stored responses carry CoinMarketCap's request time. To check
against CoinMarketCap independently, run `heft verify --keyless`, which re-fetches CMC's public routes for the
last 12 months and re-derives from them.

### What offline verification can and cannot prove

Without the archive, `heft verify` and the browser check that the committed export is **internally consistent**:
its files agree with each other, and the figures they recalculate follow from other exported numbers, judged
by limits the checks hold themselves and not by limits read from the files.

**They cannot show that the exported levels were produced correctly from the raw inputs.** An engine bug that
wrote wrong but consistent levels would pass them. Not every exported value is recalculated either: some are
covered only by the file hashes, among them each rebalance's own effect (`effect_bp`, `max_abs_gap_bp`), the
weights of names too small to be listed (under 0.05%), and descriptive text and source references. In
`boundaries.json`, a miss's position in the ranking and the number of eligible names are only constrained,
because the export does not carry the full ranked listings: moving one miss from 15 places to 1, with the
summary recalculated, passes every check of the export. Only the file hash and the rebuild from the archive
catch that. The same goes in whole or in part for a replica miss's day-later flag and symbol, the list of
assets whose excluded tags changed, and market caps of names outside the top 100 that appear only once. In
`rounding.json`, the two sums for pooled names can be inflated far enough to turn CMC100's rounding verdict into
"explains" with every check of the export still passing ([details](#rounding-limits-how-much-of-the-daily-residual-can-rounding-explain)). In
`unseen.json`, the browser checks cannot tell whether a result file was left out, or one made up with figures
that hang together: only `heft verify` in a checkout compares them with `prereg/results/`, and it cannot show
that a file in that folder is genuine. A change
that altered a value together with everything in the export it is checked against would pass as well.

That is what the other two paths are for. With the local archive, `heft verify` rebuilds every table and
exported file from the stored responses. Without it, [`heft refetch` (which needs a key) and `heft compare` (which needs none)](#reproduce-the-dataset-from-nothing)
fetch the inputs again and check that their values are the published ones, for as long as
CoinMarketCap serves the same values; `compare` checks those inputs and does not itself rebuild the levels. All
of it rests on CoinMarketCap's own data: none of it is independent verification.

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

Section 05 of the explorer ("Check it yourself") re-runs the offline export checks live in a web worker, as 12
checks: the file hashes, the headline figures, every listed constituent's contribution, the supply events, the
provenance references, the error budget, the rule checks, the period attribution, the from-scratch rebuild
(the replica), the input ablation, the value fingerprint and the listing alignment. Where a figure is
recomputed, the stored value is shown beside the new one. A browser cannot call CoinMarketCap (CORS), so this
shows the export is internally consistent ([what that can and cannot
prove](#what-offline-verification-can-and-cannot-prove)), not that it matches CoinMarketCap; `heft verify` and `heft verify
--keyless` are the from-source checks.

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
listed constituent is recomputed either way (names under 0.05% weight are one pooled figure). It exits 1 on any mismatch, 2 on an unknown index or date.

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
against 0.179% at the reference instant), because the two pairings select different names at a few
rebalances. LEO is selected by the rule but absent from CMC20 on 32 of 35 rebalances and XMR on 14.

Rebalance dates come from the index (its month starts), never from which listing dates happen to be present, and
a required listing that is missing is an error, never a substitution. The offset in force is recorded in
`conformance.json`, `replica.json`, `provenance.json` and `alignment.json`.

### Selection uses today's tags, not the tags of the day

Besides rank, what decides who is selected is CoinMarketCap's tags: a name tagged as a stablecoin or as a wrapped
token is left out. **The listings route applies CoinMarketCap's current tags to past dates**, so the historical
selection here (the rule checks and the replica) uses today's classification, as served when the data was
fetched, not the classification of the day. The evidence is that the listing dated **31 December 2023 already
carries `cmc-crypto-awards-2024` and `cmc-crypto-yearbook-2024-2025`**, and that each asset has the same tags on
all 70 listing dates. This is shown for such tags; that the stablecoin tags are current too is inferred, and
nothing in the data dates them either way. Names and symbols on the same route, by contrast, change from date to
date and appear date-specific.

What supports the binding exclusions without relying on the tags:

- At the 35 rebalances there are **412 tag-driven exclusions** that bind, where a tagged name ranked high enough
  to have been selected (292 for CMC100, 120 for CMC20; 14 assets). **None of them was ever a published
  member:** none of those 14 assets appears in either index's published membership on any of the 1,054 days.
  (That membership is CoinMarketCap's data too.)
- **All were priced as pegged assets at the time**, on the listing used for that rebalance: 401 within 3% of $1.
  The other 11 are EURC, at $1.12 to $1.18, which is consistent with a euro peg (the data holds no exchange rate,
  so that part is inferred).

**Hindsight cannot be ruled out:** what CoinMarketCap's tags said on those days is not something this data can
show. **No published result shows any sign of depending on it.** The results do depend on the tags themselves.
The counts above come from a one-off audit of the archived listings; `heft verify` does not recompute them (it
does check that no published member carries a stablecoin tag). They are for the published data, up to the 1
November 2026 rebalance.

## How close to the cutoff are the selection misses?

Where the replica's monthly selection and CoinMarketCap's published membership differ, this measures whether
the differing names sit near the cutoff. The definitions, the band and the rule for the verdict were written
down before the misses were listed or any distance was computed (totals such as the match counts above were
already known). It is in [`boundaries.json`](web/public/data/boundaries.json) and in section 04 of the
explorer.

A **miss** is a name in exactly one of the replica's basket (documented rule, reference instant) and the
published index, at each of 35 rebalances. Its **distance** counts places from the cut among eligible names (the
listing in rank order without excluded names): the last name in and the first name beyond the cutoff are 1
away. The **band** is a tenth of the index size: 10 places for CMC100, 2 for CMC20. **Chance** is the share
that would fall in the band if each miss were any name that could have been one: any name the rule took, or any
eligible name it did not take, according to the side. **Supported** needed 90% or more inside the band,
**partly supported** 50% or more, both above chance.

| | Misses | Inside the band | By chance | Verdict |
|---|---|---|---|---|
| CMC100 (within 10 places) | 46 | 37 (80%) | 10% | partly supported |
| CMC20 (within 2 places) | 96 | 55 (57%) | 6% | partly supported |
| CMC20 with LEO and XMR removed (an observation, not the method) | 8 | 5 (63%) | 4% | reported only |
| CMC100, the rule audit behind the conformance matrix | 38 | 34 (89%) | 10% | cross-check |
| CMC20, the same audit | 96 | 55 (57%) | 6% | cross-check |

So misses are far closer to the cutoff than chance would put them, but **"the misses are boundary names" is
too strong as a statement about all of them.**

| Distance in places | | | | |
|---|---|---|---|---|
| CMC100 | 1 to 10: **37** | 11 to 20: 3 | 21 to 50: 5 | over 50: 1 |
| CMC20 | 1 to 2: **55** | 3 to 4: 7 | 5 to 10: 25 | over 10: 9 |

- **CMC100, 9 outside.** Five are 1000SATS (11 to 57 places), which has no market cap in the data fetched, so
  the replica passes over it: a gap in this data, not a difference between the rule and the index. The other
  four are unexplained: FLOKI (26 places, March 2024), BOME (15, April 2024), BTT (29, August 2024) and WTHETA
  (33, December 2025).
- **CMC20, 41 outside.** 39 are **observed exclusions**: LEO 27 times (3 to 12 places) and XMR 12 times (7 to
  11). The published CMC20 leaves them out although no stated rule names them, and **CoinMarketCap does not
  state why**; see section 06 of the explorer (with CMC20 selected) and the variant with the two removed under
  [Which listing a basket is selected from](#which-listing-a-basket-is-selected-from). The label records that
  pattern. It does not explain it. The 7 LEO and XMR misses inside the band carry the same label. The other two
  outside the band are unexplained: ETC and HBAR once each (4 and 3 places). The two sides differ sharply: of the names the index holds and the rule does
  not select, 46 of 48 are inside the band; of the names the rule selects and the index leaves out, 9 of 48
  are. A likely reading, not shown by the data, is that most of the former are simply the next names in line
  when LEO and XMR are left out.
- **The CMC100 verdict is close to the line, and the band matters.** The audit rule, which does not pass over
  1000SATS, has 34 of 38 inside (89%). Leaving 1000SATS out of the replica's misses gives 37 of 41 (90.2%).
  Neither changes the verdict fixed in advance, which counts every miss of the replica. With half the band the
  shares are 67% (CMC100) and 32% (CMC20); with twice the band, 87% and 65%.
- The same names recur month after month, so the misses are not independent and no significance is claimed. On
  the dates where published membership changed (62 across both indices): 34 of 42 and 44 of 80. By distinct
  asset, 29 of 34 (CMC100) and 18 of 22 (CMC20) never fall outside the band.

> `conformance.json` still ends its CMC100 selection row with the earlier sentence, "the misses are boundary
> names near rank 100". It is written by `engine/conformance.py`, which holds code frozen under the unseen-data
> registration and is left unedited, so the published file keeps it. The explorer shows the measured wording in
> its place and says so.

## The unseen-data test (registered in advance, 2026-11-28)

Everything above was built **and judged** on the same 2024-2026 history. This is the test that is not: what the
frozen method must achieve on rebalances that did not exist when it was written down. The registration is
[`prereg/unseen-rebalance-v1.json`](prereg/unseen-rebalance-v1.json): the model, every test, every threshold, the
full historical values each one comes from, and hashes of the code a verdict depends on.

The registration states its own condition: "it counts as a pre-registration only if it was committed and publicly
pushed before 2026-12-01 00:00 UTC". The repository was private until this project was submitted, so this condition was not met. The commit that added the registration is
[`e43750a`](https://github.com/midasbal/Heft/commit/e43750a4d83ccac58f15e12bc9908c919001df62). The commit is
signed, but its date is the author's own: it is not independent proof of when the test was written.

```mermaid
timeline
  title The unseen-data test
  28 Nov 2026 : Registered (commit e43750a), in what was then a private repository
  1 Dec 2026 : First eligible rebalance
  3 Dec 2026 : Checks at the rebalance can be scored, and the first result is recorded
  2 Jan 2027 : The month's checks can be scored
```

**In the explorer,** section 08, "On data it had not seen", shows what was registered, all 15 checks with their
thresholds and the dates they can be scored from, and each one as pending until a result is recorded. Results
are copied there from the files in `prereg/results/` by `heft export`, into
[`unseen.json`](web/public/data/unseen.json), which carries the registration's text and each result file's
text. Your browser hashes the registration text when the section loads. A dry run cannot be exported: the
export refuses any record not marked as a real result, and stops rather than leaving the file out.

Beside each of the four daily-error checks, section 08 quotes one of the registration's own disclosures, fixed
before any result and read from the registration text the page carries:

> Several level bounds have LITTLE POWER (see power_on_history): daily-error bounds in particular would almost
> never fail even with supply removed, because one unusual month sets each of them. A pass on those is weak
> evidence.

> **Note, 29 November 2026:** the registration identifies its dataset by the overall fingerprint `1a9da5c6…`.
> After the registration, the fingerprint format was split to separate selection-driving tags from other tags,
> so the published `fingerprint.json` now leads with `900f8d92…`. **The underlying values are unchanged:**
> `1a9da5c6…` is the legacy format of the same data. It is recorded in `fingerprint.json` under `legacy_format`,
> and `heft compare` reports it. [How to follow the link](#the-value-fingerprint).

- **Model under test:** method m3.1, pairing k=0, the documented rule. It is **not to be changed in response to
  results on new rebalances.** A change needs a new registration, which can only judge later rebalances. No
  threshold is ever updated, including after a pass.
- **First eligible rebalance: 1 December 2026.** November 2026 is excluded because part of it had been seen. The
  checks at the rebalance can be scored from 3 December; the month's checks from 2 January 2027. Every later
  month is scored too, in order.
- **One rebalance is limited evidence.** The test continues monthly. **Every result is recorded in
  `prereg/results/` and reported, pass or fail.** By the registration's rule, the first scored result of a
  rebalance **and stage** is the one that counts, so the rebalance scoring and the month scoring each count once.
  A result file is never overwritten, and a skipped month is listed in every later result.

> **Note, 30 November 2026, before any eligible data existed. The registration and the frozen code are
> unchanged.** One edge case reads differently in the two. The code that tallies yes/no months for later results
> takes the first record of a check that **has a value**. So if such a check were "not scorable" in the first
> scoring and had a value in a later one, the tally would count the later one, while the rule as written counts
> the first scored result. The explorer follows the rule as written and shows both.

### Thresholds

Two rules, fixed before any distribution was computed. **Sizes and counts:** the bound is the worst value in
history, and equalling it passes. If a new month is like past ones, the chance of it being worse than all *n* is at
most 1/(n+1). With 10 such tests, the chance that **at least one fails with nothing changed** is up to
**28%** per rebalance (no correction is applied).

The bounds in this table are **rounded**; some round past the registered value (CMC20's mean level gap bound is
0.14595339…%, shown as 0.1460%). The registration's unrounded values decide. Section 08 shows them to the same
places as the measured values.

| Test (per new rebalance) | Must be | Where the bound comes from |
|---|---|---|
| Names matched at the rebalance · CMC100 | ≥ 98 | worst of 35 (2024-03, 2024-12 and others); median 100 |
| Names matched at the rebalance · CMC20 | ≥ 18 | worst of 35 (2024-03, 2025-01 and others); median 19 |
| Alignment: median gap at stamp D+1 | ≤ 0.0214% | worst of 34 (2024-03); median 0.0066% |
| Alignment: next-best stamp ÷ D+1 | ≥ 75.5× | worst of 34 (2025-12); median 224.7× |
| Alignment: D+1 is the closest of D-1 to D+2 | true | held on all 34 |
| Replica: mean level gap over the month · CMC100 | ≤ 0.1428% | worst of 34 (2025-09); median 0.0205% |
| Replica: mean level gap over the month · CMC20 | ≤ 0.1460% | worst of 34 (2026-10); median 0.0422% |
| Replica: mean daily error over the month · CMC100 | ≤ 0.0621 pp | worst of 34 (2026-02); median 0.0058 pp |
| Replica: mean daily error over the month · CMC20 | ≤ 0.1005 pp | worst of 34 (2026-06); median 0.0146 pp |
| Published weights: mean daily error over the month · CMC100 | ≤ 0.0618 pp | worst of 34 (2026-02); median 0.0063 pp |
| Published weights: mean daily error over the month · CMC20 | ≤ 0.1027 pp | worst of 34 (2026-06); median 0.0031 pp |

**Yes/no claims that history sometimes answers "no"** are judged over all scored months together: with
historical rate p = (yes+1)/(n+2), the claim is rejected when that few "yes" months or fewer would happen with
probability under 5%. While even zero could not do that, the result is "cannot reject yet", never "pass". "Pass"
here means only not rejected.

| Claim | Held in history | p | Months before it can be rejected |
|---|---|---|---|
| k=0 matches at least as many names as k=+1 · CMC100 | 21 of 35 | 0.595 | 4 |
| k=0 matches at least as many names as k=+1 · CMC20 | 32 of 35 | 0.892 | 2 |
| Frozen supply misses the monthly move by more than live · CMC100 | 31 of 34 | 0.889 | 2 |
| Frozen supply misses the monthly move by more than live · CMC20 | 25 of 34 | 0.722 | 3 |

For CMC100, "k=0 at least as good" was false in 14 of 35 months, mostly before mid-2025. The rate uses all of
history, so this test is lenient compared with recent months. It was not narrowed to them.

### What these thresholds can and cannot catch

Each bound was tried against deliberately broken versions of the method, month by month on history. This was done
after the rules were fixed, and **the rules were not changed in response to how weak some bounds turned out.** (One
thing was added after the first computation, before any commit: when checking that a sliced month matches the
full-history replica, a slicing bug was found and fixed, and limits on data quality were added. No bound or rate
moved.)

- **Strong:** alignment catches quotes taken one stamp early in every month. Selection catches dropping the
  stablecoin exclusion in 35 of 35 months (CMC100) and 28 of 35 (CMC20); a basket one month stale
  in 33 of 34 months for CMC100 but only 5 of 34 for CMC20.
- **Weak:** the replica's mean-gap bound would have caught **frozen supply** in only 7 of 34 months (CMC100) and
  3 of 34 (CMC20).
- **Almost none:** the daily-error bounds would have caught frozen supply in 0 of 34 and 1 of 34 months, and a
  reconstruction **with supply removed altogether** in 0 of 34 and 1 of 34. One unusual month sets each bound, and daily errors
  barely respond to supply. **A pass on these is weak evidence.** The sharper test of the supply claim is the
  monthly yes/no one.

Also: every check was chosen by people who had seen the history; the two indices share assets and months are
autocorrelated; and the 1/(n+1) figure assumes a new month is exchangeable with past ones, which drift can break
(CMC20's mean-gap bound is set by the most recent month in the data). Agreement is consistency with
CoinMarketCap's data, not independent verification. A failure says the frozen method or its fit changed, not that
CoinMarketCap is wrong.

### Running it

```
heft unseen check                                                     # registration intact? (no key)
heft unseen fetch --rebalance 2026-12-01 --stage rebalance --into DIR # keyless public routes, no key
heft unseen score DIR --rebalance 2026-12-01                          # records the result; commit it
heft export                                                           # copies results into the explorer's data
```

Use `--stage month` once the month is complete. `score` only measures and compares: it fits nothing, and it
refuses to run if the registration or the frozen code has changed. A month whose data is worse than history
ever was (missing quotes, too few names to compare) is **not scorable**, never a pass. Exit code 0: nothing
failed; 1: a test failed; 2: nothing could be scored.
`heft unseen score data --rebalance 2026-10-01 --in-sample-dry-run` exercises it on a past month and records
nothing.

The keyless fetch has run live as a trial on past months, with no key: the 1 November 2026 rebalance and the
full month of October 2026, both scored as dry runs. Retries were frequent: in the October run 60% of attempts
failed and one request needed 8 of its 12. If a fetch gives up, run the same command again with `--resume`: it
continues the same folder, only for the same rebalance and stage, and does not send answered requests again.

> **Note added 29 November 2026: after the registration was committed (commit e43750a), in what was then a private
> repository, and before any eligible data existed. The registration is unchanged.** The three alignment checks are scorable only when at least 87
> names can be compared. That guard was meant to catch an incomplete fetch, but in effect it counts the
> stablecoins in the top 100: in all 34 months of its history, the only top-100 names left out of the
> comparison were stablecoins (13 at most). **A paired listing with 14 or more stablecoins in its top 100
> would therefore make the three alignment checks unscorable, even from a complete fetch.** That can never
> produce a pass. Such a result will be reported as unscorable, with this reason.

## Rounding limits: how much of the daily residual can rounding explain?

**Even with every rounding error in the worst direction, at least 46.1% (CMC100) and 80.8% (CMC20) of the
summed absolute daily residual cannot be rounding,** and the residual's root mean square is 12.6 times (CMC100)
and 20.5 times (CMC20) that of typical rounding. The residual, the assumptions and both measures of
rounding are defined below.

As labels under the verdict rule: CMC100, rounding **partly explains it**; CMC20, rounding **does not
explain it**. The rule was set in advance to favour rounding (S is the larger of two shares), so CMC100's
"partly" is a generous reading: by mean square its share is 0.6%.

CMC100's rounding bounds, and the figures drawn from them, depend on two daily sums for pooled small names that
only a rebuild from the archive confirms ([why](#why-cmc100s-rounding-figures-need-the-archive)).

**Before and after launch, an observation.** On S, rounding accounts for much of the residual before each
index's launch and very little after it: 0.59 then 0.07 for CMC100, 0.88 then 0.002 for CMC20. Both
before-launch values are the median share, so they describe a typical day, not the total: by mean square the
before-launch shares are 0.6% and 23.9%, and for CMC100 at least 47.2% of the summed residual cannot be
rounding even before launch (45.9% after). This does not show why the two periods differ. It is consistent
with the mean daily error `heft verify` prints, smaller before launch than after (0.0071 against 0.0201 pp for
CMC100, 0.0027 against 0.0563 pp for CMC20). That is a consistency, not a second measurement: those figures
come from the same residuals.

The **daily residual** is the rebuilt return of one day minus the published one (`mcap_basis_published` in
`series/<index>.json`). CoinMarketCap publishes **index levels and weights to two decimals**: every one of the
2,108 levels and 126,414 weights in the archived responses is written with exactly two. Market caps carry at
least 12 significant figures, so their rounding does not matter here.

Assuming each published value is its unrounded value rounded to the nearest 0.01:

- **Worst case, per day:** every weight off by 0.005 pp with all effects aligned (0.00005 x the summed absolute
  growth of the constituents' market caps), plus both levels off by 0.005 in the worst directions.
- **Typical, per day:** one standard deviation if the errors are independent and uniform.
- **Verdict**, fixed before any bound was computed (the size of the residual was already known): S is the larger
  of two shares, the typical mean square over the residual's, and (0.6745 x median typical spread / median
  residual) squared. **Explains:** S of 0.64 or more and at least 99% of days within the worst case. **Partly:**
  otherwise, S of 0.25 or more. **Does not explain:** S below 0.25.

| Daily residual, all 1,053 days | CMC100 | CMC20 |
|---|---|---|
| **Verdict** | **partly explains it, narrowly** | **does not explain it** |
| S (the larger share) | 0.27 | 0.18 |
| Share by mean square / by median | 0.6% / 27% | 0.2% / 18% |
| Residual, root mean square (typical rounding) | 3.94 bp (0.31) | 5.43 bp (0.26) |
| Residual, median size (typical rounding, median) | 0.39 bp (0.30) | 0.41 bp (0.26) |
| Worst-case bound, median (range) | 2.16 bp (0.99 to 11.69) | 0.89 bp (0.45 to 2.19) |
| Days within the worst-case bound | 842 (80.0%) | 645 (61.3%) |
| **Of the summed absolute residual, cannot be rounding even in the worst case** | **at least 46.1%** | **at least 80.8%** |
| Root mean square left after typical rounding | 3.93 bp | 5.42 bp |
| Before launch (back-filled) | partly; 337 of 342 within | partly; 597 of 608 within |
| After launch (live) | does not; 505 of 711 within | does not; 48 of 445 within |

- **CMC100's "partly" is close to the line.** It rests on the median measure (27% against a mark of 25%). By
  mean square, which a few large days dominate, rounding is 0.6% (1.0% without 19 and 20 March 2024). With
  weights computed from market caps instead of the published ones (so only level rounding applies), S is 0.248
  and the same rule says "does not explain".
- **Days within the worst case, before and after launch.** Before it almost every day is: 337 of 342
  (CMC100) and 597 of 608 (CMC20). After it, 505 of 711 and 48 of 445. CMC20's back-filled days have S of 0.88
  and miss "explains" only because 98.2% are within, not 99%.
- **Days outside:** 211 for CMC100 (5 in 2024, 66 in 2025, 140 in 2026) and 408 for CMC20 (none in 2024, 116
  in 2025, 292 in 2026). The largest are 19 and 20 March 2024 for CMC100 (+56.7 and -57.0 bp against about 4)
  and 23 March 2026 for CMC20 (-50.4 against 0.9). All of them, with residual and bound, are in
  [`rounding.json`](web/public/data/rounding.json) and in section 03 of the explorer.
- **A simulation** perturbing the published levels and weights within those intervals (2,000 full paths, seed
  20261130) never went outside the worst-case bound, and its per-day spread was 0.95 to 1.05 times the
  analytic one. This was a one-off cross-check: the checks here do not rerun it.

**What this does not cover.** Only the rounding of what is published: not when CoinMarketCap takes its
snapshots, not any difference between the market caps it used and those it serves, and not rounding inside its
own calculation. It does not bound the level gap or the headline residual, which add days up. **It does not
say what makes the rest.** That levels are rounded to the nearest value, not truncated, cannot be tested (for
weights, the daily sums rule truncation out); truncation would give nearly the same bound for the change
between two days.

### Why CMC100's rounding figures need the archive

> **CMC100's result cannot be checked from the export alone.** The export pools names under 0.05% weight, so
> `rounding.json` carries two sums of their growth per day, which the checks can only constrain. Those names
> carry about a third of CMC100's worst-case bound on a median day. In a test, inflating the sums and
> recalculating everything from them turned CMC100's verdict into "explains" and **passed every offline check
> of the export.** Only the file hash and the rebuild from the archive catch that. CMC20 has a pooled name on 17
> of its 1,053 days.

## What this is, and what it is not

Heft reproduces CMC's index **from CMC's own data**. Agreement shows that CMC's published index is
internally consistent with CMC's own market caps and prices. It is **not independent verification**:
if the market data were wrong, the rebuild would be wrong in the same way. The open residual
(+0.03% over 1,053 days for CMC100, +0.48% for CMC20 on published weights) is what remains
unexplained. Day by day, rounding of the published values accounts for only part of the residual
([how much](#rounding-limits-how-much-of-the-daily-residual-can-rounding-explain)); that bound does not cover
these level figures. About 0.5 bp a day of the index's return comes from circulating supply changing; that
is an observation of how the published level behaves, not a claim that CMC is wrong.

## Reproduce the dataset from nothing

`heft refetch` fetches, into a new empty directory, everything the published export is built from. `heft ingest`
does not: it misses inputs.

```
export CMC_API_KEY=...                          # read from the environment, never stored or logged
heft refetch --into ../heft-fresh               # a new, empty directory; --resume continues a stopped run
heft compare ../heft-fresh                      # section by section against the published fingerprint
```

```mermaid
sequenceDiagram
  actor You
  participant H as heft
  participant C as CoinMarketCap
  participant D as New directory
  You->>H: heft refetch --into ../heft-fresh (CMC_API_KEY set)
  H->>C: both daily index histories
  H->>C: ranked listings (top 200), both pairings, every monthly rebalance
  H->>C: daily quotes for the derived assets, until nothing new is needed
  H->>C: 5-minute rows (keyless route)
  C-->>H: responses
  H->>D: archive every response, then normalise
  You->>H: heft compare ../heft-fresh (no key)
  H->>D: read only, compute the value fingerprint
  H-->>You: section by section against fingerprint.json, exit 0 only if everything matches
```

It fetches, in this order: both daily index histories; the ranked listing (top 200) paired with every monthly
rebalance under both pairings (k=0 and k=+1); daily quotes for the assets **derived** from those two, which are
every index member plus every name that any replica or ablation configuration selects, or looks past for lack of
a market cap, repeated until nothing new is needed; and the 5-minute rows of the rebalance-timing check, on the
keyless route. It stops at 3,500 recorded credits (`--max-credits`), and exits non-zero if anything the export
needs did not arrive.

**What it needs, and what a match means.**
- A CoinMarketCap key whose plan serves `listings/historical` for dates more than 12 months old (the keyless
  route does not). It was developed on a Startup plan. A live run of this command on 28 November 2026 recorded
  2,375 credits on the key routes.
- A match holds **only while CoinMarketCap serves the same values.** History can be restated: between two fetches
  about a week apart, no price, supply, weight, level, rank or tag we compared had changed, but one asset's name
  had, on every past date. One comparison says little about later ones.
- `heft compare` answers this with one comparison. It does not compare files: your responses carry their own ids,
  hashes and fetch times, so `manifest.json`, `provenance.json` and `rebalances.json` will differ even when every
  value is the same. It compares the **value fingerprint** described below, section by section (and prints the
  overall hash in the [legacy format](#the-value-fingerprint) too), and exits 0 only
  if everything matches (1 if something differs, 2 if the directory cannot be read). On a mismatch it names the
  section, the table and the partition (an index and month, an asset id, or a listing date), which is as fine as
  a fingerprint can locate; finding the row means comparing the two datasets there.
- The keyless 5-minute history only reaches back some months. Once the earliest window below is out of reach,
  the command reports the gap and the dataset can no longer be reproduced in full.
- This reproduces the dataset from the same source. It is not independent verification of CoinMarketCap's data.

The command was run live on 28 November 2026 and its values matched the published fingerprint in all sections;
the published data had been fetched about two hours earlier that day, so this shows the command reproduces the
dataset, not that the values stay unchanged over time.

As a separate, additional check, the command's request plan can be tested offline:
`heft refetch --into DIR --replay-from data` runs the same code with the network replaced by the responses in
an existing archive (no key; a request the archive lacks is an error, and one it holds but is never asked for
makes the command exit non-zero). Against the archive behind the published export it asks for exactly the
recorded requests and reproduces the committed archive digest. The archive is not committed, so a fresh clone
cannot run that check.

### The value fingerprint

[`fingerprint.json`](web/public/data/fingerprint.json) describes the values the export is built from, as heft
normalises them out of the responses, keyed by ids and dates. It has four sections, hashed separately and then
combined with the scope into one overall hash:

| Section | What is in it |
|---|---|
| `core` | daily index levels and their update times; constituent weights, units and prices; asset prices, market caps and supplies; listing market caps; the 5-minute rows |
| `selection` | each listing's `cmc_rank` and the tags heft excludes a name for: every tag containing `stablecoin` except `stablecoin-protocol`, and `wrapped-tokens`. With the numbers, these decide membership |
| `other_tags` | every other tag on each listing. A new marketing, portfolio or ecosystem tag moves this section and the overall hash, never `selection` |
| `names` | symbols and names. CoinMarketCap can restate these for past dates; a rename moves this section and the overall hash, never `core` or `selection` |

Every tag is covered, as a set (order is ignored), in exactly one of the two tag sections, split by the same
function the engine selects with. **If CoinMarketCap genuinely reclassifies a name** (adds or removes a
stablecoin or wrapped-tokens tag), `selection` changes, as it should: that can change who is selected. Because
the route [applies current tags to past dates](#selection-uses-todays-tags-not-the-tags-of-the-day), expect such
a change on every past date at once. The rule matches by substring, so a new tag whose name contains
`stablecoin` would count as selection-driving, which is also how the engine would treat it. `heft compare`
reports each section on its own line and says when only tags heft does not use have moved.

> **Note, 29 November 2026: the fingerprint format was split after the unseen-data registration**, to hash the
> tags that drive selection separately from all other tags. **The underlying values are unchanged.** The
> [registration](#the-unseen-data-test-registered-in-advance-2026-11-28)'s overall hash, `1a9da5c6…`, is the
> **legacy format (`heft-values-1`) of the same data** as the published `900f8d92…`. `fingerprint.json` records
> it under `legacy_format`, and `heft compare` computes and reports it for any data folder it checks. The
> registration itself is unchanged.

**Following the link.** Without the data, you can see that the legacy overall is the registration's, and
`heft verify` and the browser check that it follows from its three section hashes and the scope, and that its
`core` and `names` are the same hashes as the sections above. They cannot check that the legacy `selection` hash
and the new `selection` and `other_tags` hash the same tags: that needs the values. `heft compare` computes both
formats from one folder's responses, so after a [refetch](#reproduce-the-dataset-from-nothing) (which needs a
key) you can reproduce `1a9da5c6…` yourself, **for as long as CoinMarketCap serves the same values**. The legacy
format keeps every tag in one section, so any tag change or rename moves it. `heft unseen check` uses it to
recognise the registered dataset. Results scored later record their window's hashes in the four-section format.

Left out: response ids, body hashes, request times and parameters, status and credits, and everything calculated
from the values. Fields of a response that heft does not use are not covered. The form is RFC 8785 canonical JSON
(numbers as ECMAScript writes them, so the Python and TypeScript code agree bit for bit), a missing value is
`null` and never 0, and values are compared exactly: nothing is rounded. Each table is split into partitions with
their own hashes, which is what lets a mismatch be located. `heft compare` normalises the other archive afresh
from its stored responses and only reads that directory.

**What the checks can show.** Without the archive, `heft verify` and the browser check that the partitions combine
into the section and overall hashes, and re-hash from the export the only two tables it holds in full and
unrounded: the daily and the 5-minute index levels. The rest of `core`, and all of `selection`, `other_tags` and
`names`, cannot be recomputed from the export, which holds those values only in part or not at all, with quote inputs rounded.
With the archive, `heft verify` recomputes the whole fingerprint from the stored responses and requires it to
equal the published file.

### Reproducible scope

| | |
|---|---|
| Method version | `m3.1` |
| Date range | 2024-01-01 to 2026-11-19, daily |
| Indices | CMC100 and CMC20 |
| Ranked listings | 70 dates, the day before and the day of each monthly rebalance |
| Assets | 217 CoinMarketCap ids requested; 216 return data; none for id 28683 (1000SATS) |
| 5-minute check | 5 windows around 00:00 UTC, both indices |

<details>
<summary>Asset ids requested (217)</summary>

```text
1 2 52 74 131 328 512 1027 1168 1321 1376 1437 1518 1659 1697 1720 1765 1831 1839 1958 1966 1975 2010 2011
2087 2280 2394 2416 2424 2586 2634 2694 2943 3077 3155 3513 3602 3635 3773 3794 3871 3890 3897 3957 4030 4066
4157 4172 4195 4256 4269 4558 4642 4705 4846 4847 4944 4948 5176 5426 5488 5632 5665 5690 5805 5899 5964 5994
6210 6535 6536 6538 6636 6719 6783 6892 6953 7080 7083 7186 7226 7278 7326 7334 7431 7501 7548 7653 7950 8000
8104 8290 8425 8526 8646 8916 9104 9481 9816 9903 10529 10603 10791 10804 11092 11156 11419 11840 11841 11857
12220 12885 13502 13631 13855 14101 16086 17799 18069 18679 18876 20396 20947 21159 21585 21794 22691 22861
22974 23095 23121 23149 23254 23635 24091 24478 24647 25028 26997 27075 27077 27659 28081 28177 28298 28321
28324 28541 28683 28752 28782 28850 28932 29210 29270 29420 29587 29676 29743 29779 29814 29870 30126 30171
30494 30495 30636 30712 32196 32452 32521 32684 32698 32880 32956 33038 33251 33391 33597 33788 33824 34104
34466 35053 35336 35347 35429 35491 35509 35626 35697 35763 35766 36119 36300 36341 36410 36462 36507 36532
36645 36922 37263 37298 38417 38482 38515 38590 38828 38837 38849 38868 38892 39064 39125 39720 40938
```
</details>

<details>
<summary>Ranked listing dates (70)</summary>

```text
2023-12-31 2024-01-01 2024-01-31 2024-02-01 2024-02-29 2024-03-01 2024-03-31 2024-04-01 2024-04-30 2024-05-01
2024-05-31 2024-06-01 2024-06-30 2024-07-01 2024-07-31 2024-08-01 2024-08-31 2024-09-01 2024-09-30 2024-10-01
2024-10-31 2024-11-01 2024-11-30 2024-12-01 2024-12-31 2025-01-01 2025-01-31 2025-02-01 2025-02-28 2025-03-01
2025-03-31 2025-04-01 2025-04-30 2025-05-01 2025-05-31 2025-06-01 2025-06-30 2025-07-01 2025-07-31 2025-08-01
2025-08-31 2025-09-01 2025-09-30 2025-10-01 2025-10-31 2025-11-01 2025-11-30 2025-12-01 2025-12-31 2026-01-01
2026-01-31 2026-02-01 2026-02-28 2026-03-01 2026-03-31 2026-04-01 2026-04-30 2026-05-01 2026-05-31 2026-06-01
2026-06-30 2026-07-01 2026-07-31 2026-08-01 2026-08-31 2026-09-01 2026-09-30 2026-10-01 2026-10-31 2026-11-01
```
</details>

<details>
<summary>5-minute windows (5, interval 5m, UTC)</summary>

```text
2026-07-31T23:40:00Z to 2026-08-01T00:20:00Z
2026-08-31T23:40:00Z to 2026-09-01T00:20:00Z
2026-09-30T23:40:00Z to 2026-10-01T00:20:00Z
2026-10-31T23:40:00Z to 2026-11-01T00:20:00Z
2026-11-09T23:40:00Z to 2026-11-10T00:20:00Z
```
</details>

## Run each piece

Python 3.12. Everything below runs from the repo root.

```
python -m pip install -e ".[dev]"

export CMC_API_KEY=...            # only for ingest, ingest-listings and refetch (see below); read from the environment, never stored or logged
heft ingest                       # index history, constituents, daily prices (resumable, idempotent)
heft ingest-listings              # ranked listings paired with each monthly rebalance (needs a key, see below)
heft ingest-intraday              # 5-minute rows around 00:00 UTC on a few dates (keyless public routes, no key)
heft refetch --into DIR           # the full published dataset from nothing (see "Reproduce the dataset")
heft compare DIR                  # that dataset's value fingerprint against the published one (no key)
heft normalize                    # rebuild the tables from the raw archive (offline)
heft analyze                      # reconciliation, attribution, error budget, supply events, rebalances
heft export                       # explorer data -> data/export
heft contract                     # TypeScript types from the Pydantic schema -> contract/, web/src/generated
heft contract --check             # fails if any generated file is stale
heft unseen check                 # the out-of-sample test registered in advance (see "The unseen-data test")
heft verify                       # offline checks (above); --keyless adds the re-derivation
heft verify --explain cmc100 2024-05-30   # worked arithmetic for one day, from the export
heft revisions                    # re-fetch a few windows (keyless) and diff them against the archive
heft status                       # table row counts and credits recorded

ruff check . && ruff format --check . && mypy
pytest                            # real-response fixtures, not mocks
```

Which commands need what:

- **Nothing** (no key, no network): `heft verify` (and `--explain`), `heft contract`, `heft unseen check`, `heft compare`
  and `heft refetch --replay-from`. `heft normalize`, `heft analyze`, `heft export` and `heft status` also need no key,
  but they read the local archive: without one they say "no data yet: run heft ingest or heft refetch first" (exit 2;
  `status` just reports it and exits 0) and create nothing.
- **No key, the last 12 months only** (CoinMarketCap's public routes): `heft verify --keyless`, `heft unseen fetch`,
  `heft ingest-intraday`, and `heft revisions` (which also needs the local archive, to diff against).
- **A key whose plan serves history older than 12 months**: `heft ingest`, `heft ingest-listings` and `heft refetch`
  (see [Reproduce the dataset](#reproduce-the-dataset-from-nothing)). It was developed on a Startup plan. A free Basic
  key reaches back 12 months only, so it cannot run these over the full history (inferred from that limit, not tested).
  A run without a key stops with a message before it creates anything.

The explorer is a standalone Vite app in `web/` with its own data and a verified copy of the types; on the deployed
site it lives at `/app/` (the landing page is at `/`):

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

```
.
├── src/heft/           Python package: client, archive, ingest, normalise, export, verify, refetch, unseen
│   └── engine/         reconstruct, attribution, error budget, replica, ablation, rounding, conformance
├── tests/              pytest; fixtures/ holds small real CMC responses and an 11-day real-data excerpt (see its NOTICE)
├── contract/           the export types, generated from the Pydantic schema
├── prereg/             the advance registration of the unseen-data test, and every result once there are any
├── scripts/            builders for the test fixtures
├── docs/assets/        the README's pictures: banner.svg, three charts, and logo/ (SVG and PNG)
├── web/                the site: landing (/), explorer (/app/), research (/research/), docs (/docs/)
│   ├── public/data/    the committed export: derived analytics only, no response bodies
│   ├── docs/           markdown sources of the docs pages
│   ├── research/       the Research page
│   ├── src/            landing, explorer (React), shared chrome, research and docs scripts
│   ├── scripts/        build, the gate, and the generators for the README's pictures
│   └── tests/          vitest: the export, the landing, research and docs pages, the unseen view
├── data/               the local archive and database (git-ignored, never committed)
└── .github/workflows/  ci.yml: ruff, mypy, pytest, offline verify, web build and tests
```

## Honest limits

- One name, 1000SATS (id 28683), has no price from the API. The rule selects it on six CMC100 rebalances in
  2024 (it is in the published index on five of them, at 0.03% to 0.11% of the weight), so the replica cannot
  hold it and carries the rest renormalised. Every other name the rule selects is priced.
- **Tags are not point-in-time.** The listings route applies CoinMarketCap's current tags to past dates (the 31
  December 2023 listing already carries 2024 award and yearbook tags), while its names and symbols appear
  date-specific. The historical selection therefore uses today's classification. None of the 412 tag-driven
  exclusions was ever a published member, and all were priced as pegged assets at the time; hindsight cannot be
  ruled out, and no published result shows any sign of depending on it. [Details](#selection-uses-todays-tags-not-the-tags-of-the-day).
- The raw archive is not in the repository; three verify checks need it and report SKIP without it.
- The published daily value's exact timing is not documented. CMC100's daily residual has the signature of
  independent noise on each day's level (lag-1 autocorrelation -0.50), about 2.8 bp a day if all of it is that
  (the residual's standard deviation over the square root of 2); reading it as timing is an inference. Rounding
  two-decimal levels would leave the same signature but only about 0.2 bp of it
  ([rounding limits](#rounding-limits-how-much-of-the-daily-residual-can-rounding-explain)). One outlier (19 to
  20 March 2024) holds about 40% of CMC100's squared error.
- The keyless routes reach back 12 months only and are rate limited.
- Some CMC numbers move for reasons we cannot see (DOGE's circulating supply flips about 10% every
  day or two; the explorer shows it as one recurring story, not 117 events).
- Only inputs are traced to individual responses: those of each listed constituent in the single-day view,
  and the ranked listing behind each monthly rebalance. The headline figures and other calculated figures
  are not, and names pooled below 0.05% weight have no inputs of their own in the export.

## Hackathon

Heft was built for the Build with CMC hackathon.

- **First commit:** 20 November 2026. **Hackathon window:** Round 2 of Build with CMC: API Hackathon, closing 9 December 2026.
- **What the repository contains:** the ingest and archive pipeline, the reconstruction and attribution engine, the export and its verifier, the unseen-data registration and scorer, the refetch and compare tools, and the site (landing, explorer, research and docs pages).
- **Libraries.** Python 3.12 with `httpx`, `tenacity`, `pydantic` and `numpy`; tests and tooling with `pytest`, `pytest-asyncio`, `hypothesis`, `ruff` and `mypy`. The site uses Vite, React 18, TypeScript, Observable Plot and d3, with `vitest` and `playwright-core` for tests. The typeface is Archivo (its licence is in [`web/src/shared/fonts/`](web/src/shared/fonts)). No application template is recorded in the repository: `web/` is a plain Vite project.
- **AI assistance.** Parts of the code were written with AI coding assistants and reviewed by the author.
- **Keys.** No API key or secret is in the repository. `CMC_API_KEY` is read from the environment only, never stored or logged, and `.env` files are git-ignored.
- **Data.** Data provided by CoinMarketCap. See [Data and attribution](#data-and-attribution).

## Brand

The logo files are in [`docs/assets/logo/`](docs/assets/logo): the wordmark for dark and for light backgrounds, the mark (the "t" with its beam) and a square logo on midnight, each as SVG and PNG. The beam is CMC blue `#3861FB`; there are no gradients.

## Data and attribution

Data provided by CoinMarketCap. The committed export under `web/public/data` holds derived analytics
only (no response bodies); `tests/fixtures/` holds small samples of real API responses for testing,
described in `tests/fixtures/NOTICE`. All data remains CoinMarketCap's and is subject to its API
terms.
