Section 03 asks how close the rebuild is and why it is not exact. Nothing that does not reconcile is hidden.

## The open residual

Over the whole period, CMC100's open residual is {{fact:resid.points}} points, and the rebuilt level ends {{fact:resid.level}} from the published one on published weights (CMC20: {{fact:resid20.level}}). The mean daily error is {{fact:resid.daily}} percentage points for CMC100.

:::limit What the open residual is
It is what remains unexplained. Our line is rebuilt from CoinMarketCap's own market caps and prices, so agreement shows that the published index is internally consistent. It is not independent verification.
:::

## How much of the drift is supply

Rebuilding CMC100 from price changes alone ends {{fact:cmc100.price_gap}} from the published level; letting circulating supply flow through closes the gap to {{fact:cmc100.exact_gap}}. That is how a market-cap index behaves, not a CoinMarketCap error.

## Can rounding explain the rest?

Even with every rounding error in the worst direction, at least {{fact:round.cmc100}} (CMC100) and {{fact:round.cmc20}} (CMC20) of the summed absolute daily residual cannot be rounding, and the residual's root mean square is {{fact:round.ratio100}} times (CMC100) and {{fact:round.ratio20}} times (CMC20) that of typical rounding.

As labels under the verdict rule: CMC100, rounding **partly explains it**; CMC20, rounding **does not explain it**. The rule was set in advance to favour rounding, so CMC100's "partly" is a generous reading.

:::note A limit on this check
CMC100's rounding result cannot be checked from the export alone: the export pools names under 0.05% weight, so two daily sums can only be constrained. Only the file hash and the rebuild from the archive catch an inflated sum.
:::

{{cards:replica,limits}}
