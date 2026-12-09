The registration is `prereg/unseen-rebalance-v1.json`: the model, every test, every threshold, the full historical values each one comes from, and hashes of the code a verdict depends on.

## Running it

```
heft unseen check                                                     # registration intact? (no key)
heft unseen fetch --rebalance 2026-12-01 --stage rebalance --into DIR # keyless public routes, no key
heft unseen score DIR --rebalance 2026-12-01                          # records the result; commit it
heft export                                                           # copies results into the explorer's data
```

Use `--stage month` once the month is complete. `score` only measures and compares: it fits nothing, and it refuses to run if the registration or the frozen code has changed. A month whose data is worse than history ever was is **not scorable**, never a pass. Exit code 0: nothing failed; 1: a test failed; 2: nothing could be scored. If a fetch gives up, run the same command again with `--resume`.

## The rules

- The model under test is method {{fact:method.version}}, pairing k=0, the documented rule. It is not to be changed in response to results on new rebalances.
- The first eligible rebalance is 1 December 2026. The checks at the rebalance can be scored from 3 December; the month's checks from 2 January 2027.
- Every result is recorded in `prereg/results/` and reported, pass or fail. The first scored result of a rebalance and stage is the one that counts. A result file is never overwritten.

## Thresholds

Sizes and counts use the worst value in history as the bound, and equalling it passes. Yes/no claims that history sometimes answers "no" are judged over all scored months together, and while even zero could not reject, the result is "cannot reject yet", never "pass".

{{visual:unseenbar}}

## What the thresholds can and cannot catch

Some bounds are strong (alignment catches quotes taken one stamp early in every month) and some are weak. The daily-error bounds would almost never fail even with supply removed, so a pass on those is weak evidence. Agreement is consistency with CoinMarketCap's data, not independent verification. A failure says the frozen method or its fit changed, not that CoinMarketCap is wrong.

:::limit Registered in private
The registration counts as a pre-registration only if it was committed and publicly pushed before 2026-12-01 00:00 UTC. The repository was private until this project was submitted, so this condition was not met. The commit is signed, but its date is the author's own: it is not independent proof of when the test was written.
:::

{{cards:unseen,limits}}
