Sections 06 and 07 rebuild each index without CoinMarketCap's published weights, then switch inputs off one at a time.

## The replica

At each monthly rebalance the replica takes the ranked listing stamped 00:00 UTC on that date, drops the names tagged as stablecoins or wrapped tokens, keeps the top 100 (20 for CMC20), weights by market cap, and lets circulating supply pass through to the level until the next rebalance. The only published number it is given is the starting level of 100.

Rebuilt from the listings, CMC100 ends {{fact:replica.final}} from its published level and CMC20 ends {{fact:replica.final20}}.

## The input ablation

The ablation reruns the replica with one input switched off: supply frozen between rebalances, no rebalancing, or both. With supply frozen within each month, the rebuild misses CMC100's monthly move by a median {{fact:abl.frozen}}; with live supply the median miss is {{fact:abl.live}}. Frozen supply is further off in {{fact:abl.farther}} of {{fact:abl.months}} months. CMC20 shows the same direction, but its signal is weaker.

{{visual:ablation}}

## Which listing a basket comes from

The basket for a rebalance on date R is selected from the listing whose quote stamp is R+k, an explicit, recorded parameter. The default, k=0, is CoinMarketCap's documented reference instant. A snapshot a day later (k=+1) is kept as a disclosed comparison, not a best-of.

:::limit What the replica rests on
The replica uses CoinMarketCap's own listings and tags, so it is not independent verification. The listings route applies today's tags to past dates, and hindsight cannot be ruled out.
:::

{{cards:method,rules}}
