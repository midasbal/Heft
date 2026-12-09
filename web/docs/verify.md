`heft verify` needs no key and no network. Instead of repeating the figures, it recalculates many of them from other exported numbers.

## The result

On a fresh clone it ends `RESULT: PASS  (12 passed, 0 failed, 3 skipped)`. The three SKIP lines need the local archive, which is never committed, so they print SKIP, never PASS. CI runs the rest.

{{visual:checks}}

## Check by check

| Check | What it checks | Needs |
|---|---|---|
| export files | every data file matches the sha256 in the manifest and validates against the schema | the committed export |
| headline numbers | the decompositions, accuracy figures, supply contribution rate, featured and largest supply events, and event and rebalance summaries are recomputed from the exported series | the committed export |
| attribution by hand | each listed constituent's contribution is recomputed from its raw market caps: weight x (market cap now / before - 1) | the committed export |
| error budget | the supply share of the drift, accuracy before and after each index's launch, and the CMC20 divisor sawtooth recompute from `budget.json` and the series | the committed export |
| methodology conformance | each documented index rule is regraded pass, partial or mismatch from the evidence in `conformance.json` | the committed export |
| period attribution | each headline window is linked with Carino's method from the exported attribution | the committed export |
| first-principles replica | the index rebuilt from the ranked listings and market caps, not from CMC's published weights | the committed export |
| input ablation | the replica with one input switched off, in `ablation.json` | the committed export |
| listing alignment | every ranked listing is the snapshot stamped D+1, recomputed from `alignment.json` | the committed export |
| supply events and provenance | every event is recomputed from its weight and supply change; every daily provenance reference points at a real entry | the committed export |
| value fingerprint | the section and overall hashes in `fingerprint.json` follow from its partition hashes and scope | the committed export |
| rebuild from the committed excerpt | 11 real days are pushed through the whole engine into every derived table and the digest must equal the committed one | a checkout |
| archive integrity | every stored response body is re-hashed against its sha256 | the local archive |
| rebuild from the archive | every table is rebuilt from the archive alone and must match the committed manifest | the local archive |
| value fingerprint from the archive | the whole fingerprint is recomputed from the stored responses | the local archive |

## What offline verification cannot prove

:::limit Internally consistent
Without the archive, `heft verify` and the browser check that the committed export is internally consistent. They cannot show that the exported levels were produced correctly from the raw inputs. All of it rests on CoinMarketCap's own data: none of it is independent verification.
:::

## Re-derive from CoinMarketCap itself

`heft verify --keyless` re-fetches the index history and the last 12 months of every constituent's daily price through CoinMarketCap's public routes, rebuilds both indices from that fresh data, and shows our rebuilt numbers beside CMC's published ones. It takes a few minutes and is not run in CI, because a shared runner hits the keyless rate limit.

{{cards:reproduce,browser}}
