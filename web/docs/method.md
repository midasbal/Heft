The method follows CoinMarketCap's published index methodology: the index is the sum of price times circulating supply over a divisor, market-cap weighted, rebalanced monthly.

## Supply

The daily return of the basket held at yesterday's published weights is the market-cap-weighted growth of its constituents' market caps. Supply changes pass through the level; ignore them and the rebuild drifts {{fact:cmc100.price_gap}} over the history. CMC20 publishes units for every constituent that change on the 1st for 100% of members and on no other day, a monthly snapshot, yet the level keeps absorbing supply changes all month: this is inferred, not documented.

## Pairing

`listings/historical?date=D` is an end-of-day snapshot: its market caps equal the quote stamped D+1 00:00. The basket for a rebalance on date R is selected from the listing whose quote stamp is R+k, an explicit, recorded parameter (`heft.pairing`; `HEFT_RANK_STAMP_OFFSET` overrides it). The default, k=0, is CMC's documented reference instant. Rebalance dates come from the index, never from which listing dates happen to be present, and a required listing that is missing is an error, never a substitution.

## Selection

Names are ranked by the listing's own `cmc_rank`. A name tagged as a stablecoin or as a wrapped token is left out. The replica keeps the top 100 for CMC100 and the top 20 for CMC20, weights by market cap, and lets circulating supply pass through between rebalances.

## Tags

:::limit Selection uses today's tags
The listings route applies CoinMarketCap's current tags to past dates, so the historical selection uses today's classification, as served when the data was fetched. The evidence is that the listing dated 31 December 2023 already carries `cmc-crypto-awards-2024` and `cmc-crypto-yearbook-2024-2025`. Hindsight cannot be ruled out: what CoinMarketCap's tags said on those days is not something this data can show. No published result shows any sign of depending on it.
:::

## Weights

The explorer's third layer uses weights computed from CoinMarketCap's market caps instead of the published ones, which are rounded to two decimals and do not always match within that rounding.

{{cards:replica,rules}}
