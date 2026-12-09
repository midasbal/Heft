What Heft does not show, and what it cannot check. These limits are also stated where they apply in the explorer and the README.

## Not independent

:::limit
Heft reproduces CMC's index from CMC's own data. Agreement is not independent verification. The open residual ({{fact:resid.points}} points for CMC100 since 1 January 2024) is what remains unexplained.
:::

## The list

- One name, 1000SATS (id 28683), has no price from the API. The replica cannot hold it and carries the rest renormalised. Every other name the rule selects is priced.
- Tags are not point-in-time. The listings route applies CoinMarketCap's current tags to past dates, so the historical selection uses today's classification.
- The raw archive is not in the repository; three verify checks need it and report SKIP without it.
- The published daily value's exact timing is not documented. Reading CMC100's daily residual as timing is an inference.
- The keyless routes reach back 12 months only and are rate limited.
- Some CMC numbers move for reasons we cannot see: DOGE's circulating supply flips about every day or two, and the explorer shows it as one recurring story.
- Only inputs are traced to individual responses: those of each listed constituent in the single-day view, and the ranked listing behind each monthly rebalance. The headline figures and other calculated figures are not.
- CoinMarketCap can restate its history. A match from `heft refetch` and `heft compare` holds only while CoinMarketCap serves the same values.

## The unseen-data test

The test was registered in a private repository, so by its own rule it does not count as a public pre-registration. See the unseen-data registration page.

## Data and attribution

Data provided by CoinMarketCap. The committed export holds derived analytics only (no response bodies). All data remains CoinMarketCap's and is subject to its API terms. Heft is an independent project and is not affiliated with CoinMarketCap.

{{cards:registration,verify}}
