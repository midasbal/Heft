Short definitions of the words the explorer and these docs use.

## Terms

**Published.** CoinMarketCap's own index level, as served by its API.

**Rebuilt.** Heft's level, rebuilt from CoinMarketCap's own market caps and prices.

**Residual.** Published minus rebuilt. The open residual is what remains unexplained.

**Contribution.** A constituent's weight times its market-cap growth. It splits into a price part and a supply part.

**Circulating supply.** The number of coins the data counts as circulating. When it changes, a market-cap index moves even if prices do not.

**Layer.** One of the three lines in section 01: price only, plus supply, plus exact weights.

**Rebalance.** The monthly reset of the basket, at 12:00 AM UTC on the first day of the month, which is the reference instant of CoinMarketCap's methodology.

**Pairing (k).** Which listing snapshot a rebalance's basket is selected from: the one stamped R+k. The default is k=0.

**Replica.** The index rebuilt from the ranked listings and market caps, without the published weights.

**Ablation.** A rerun of the replica with one input switched off.

**Miss.** A name in exactly one of the replica's basket and the published index at a rebalance.

**Fingerprint.** A hash of the values the export is built from, in four sections: `core`, `selection`, `other_tags` and `names`.

**Registered in advance.** The unseen-data test was written down, with every threshold, before the data it judges existed. See the honest status on the unseen-data page.

**Cannot reject yet.** A yes/no claim that history sometimes answers "no" cannot be rejected until enough months have passed. It is never a pass.

**Keyless.** Using CoinMarketCap's public routes, which need no API key and reach back about 12 months.

{{cards:tour,architecture}}
