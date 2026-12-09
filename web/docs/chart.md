Section 01 of the explorer draws the published index level and our rebuild of it, for CMC100 or CMC20, from 1 January 2024 to {{fact:data.label}}.

## The published line and the rebuilt line

The published line is CoinMarketCap's own level, drawn in CMC blue. The rebuilt line is Heft's, drawn from CoinMarketCap's own market caps and prices. The residual is the difference between them.

## The layers

Three layers show how much each ingredient adds. Switch them on and off in the explorer.

- **Price only.** Constituent price returns on the published weights. Ignores circulating-supply changes.
- **+ Supply.** Market-cap growth on the published weights: price and circulating supply together.
- **+ Exact weights.** As above, with weights computed from CoinMarketCap's market caps instead of the published ones, which are rounded to two decimals and do not always match within that rounding.

{{visual:layers}}

## Price versus supply

The index is price times circulating supply over a divisor, so when supply changes, the level moves. Holding the same weights and counting price changes alone, CMC100 ends at {{fact:cmc100.price_level}} ({{fact:cmc100.price_only}}). Adding circulating supply gives {{fact:cmc100.rebuilt}}; the published level is {{fact:cmc100.published}}.

{{visual:splitbar}}

:::note Reading the residual
{{fact:cmc100.return}} = {{fact:cmc100.price_only}} price + {{fact:cmc100.supply}} points supply + ({{fact:resid.points}}) open residual. The headline figures are calculated and are not traced to individual responses.
:::

{{cards:day,residual}}
