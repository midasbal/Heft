Heft rebuilds CoinMarketCap's two indices, **CMC100** and **CMC20**, from CoinMarketCap's own market caps and prices. For any day it shows what moved the index and whether it was price or circulating supply. The residual between our rebuild and CoinMarketCap's published number is shown openly, never hidden.

{{visual:stats}}

## What Heft shows

CMC100 is {{fact:cmc100.return}} since 1 January 2024. Price alone accounts for {{fact:cmc100.price_only}}. The other {{fact:cmc100.supply}} points are circulating supply flowing through the index, day by day. Rebuilt from CoinMarketCap's own market caps and prices, the open residual is {{fact:resid.points}} points.

{{visual:splitbar}}

In the single-day view, each listed constituent's inputs (its published weight, and its price, market cap and circulating supply on that day and the day before) trace to the archived API response they came from, by reference: the response bodies are not published.

## What it is not

:::limit What this is, and what it is not
Heft reproduces CMC's index **from CMC's own data**. Agreement shows that CMC's published index is internally consistent with CMC's own market caps and prices. It is **not independent verification**: if the market data were wrong, the rebuild would be wrong in the same way.
:::

## Two ways in

Read the **User Docs** to learn the explorer and what each section shows. Read the **Developer Docs** to install Heft, run the commands, and reproduce the dataset.

{{cards:tour,install,verify,limits}}
