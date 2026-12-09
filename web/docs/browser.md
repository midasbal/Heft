Section 05 of the explorer, **Check it yourself**, re-runs the offline export checks live in a web worker.

## Run the checks

1. Open `/app/#verify`.
2. Press **Run the checks**. Your browser downloads the export and runs {{fact:checks.count}} checks in a background thread.
3. Read each row. Where a figure is recomputed, the stored value is shown beside the new one.

## The {{fact:checks.count}} checks

The checks cover the file hashes, the headline figures, every listed constituent's contribution, the supply events, the provenance references, the error budget, the rule checks, the period attribution, the from-scratch rebuild (the replica), the input ablation, the value fingerprint and the listing alignment.

{{visual:checks}}

## What it can and cannot show

:::limit Internally consistent, not matching CoinMarketCap
A browser cannot call CoinMarketCap (CORS), so this shows the export is internally consistent, not that it matches CoinMarketCap. It cannot show that the exported levels were produced correctly from the raw inputs: an engine bug that wrote wrong but consistent levels would pass. `heft verify` and `heft verify --keyless` are the from-source checks.
:::

{{cards:verify,reproduce}}
