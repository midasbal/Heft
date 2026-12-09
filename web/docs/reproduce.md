`heft refetch` fetches, into a new empty directory, everything the published export is built from. `heft ingest` does not: it misses inputs.

## Steps

1. Set a key whose plan serves `listings/historical` for dates more than 12 months old.

```
export CMC_API_KEY=...
```

2. Fetch the dataset into a new, empty directory. `--resume` continues a stopped run.

```
heft refetch --into ../heft-fresh
```

3. Compare it with the published fingerprint, section by section. This needs no key.

```
heft compare ../heft-fresh
```

## What it fetches

In this order: both daily index histories; the ranked listing (top 200) paired with every monthly rebalance under both pairings (k=0 and k=+1); daily quotes for the assets derived from those two; and the 5-minute rows of the rebalance-timing check, on the keyless route. It stops at a recorded-credit cap (`--max-credits`) and exits non-zero if anything the export needs did not arrive.

## The value fingerprint

`fingerprint.json` describes the values the export is built from, as heft normalises them out of the responses, keyed by ids and dates. It has four sections, hashed separately and then combined with the scope into one overall hash.

| Section | What is in it |
|---|---|
| `core` | daily index levels and their update times; constituent weights, units and prices; asset prices, market caps and supplies; listing market caps; the 5-minute rows |
| `selection` | each listing's `cmc_rank` and the tags heft excludes a name for |
| `other_tags` | every other tag on each listing |
| `names` | symbols and names, which CoinMarketCap can restate for past dates |

The scope: method {{fact:method.version}}, {{fact:data.start}} to {{fact:data.label}}, {{fact:listing.dates}} ranked listing dates, {{fact:assets.requested}} CoinMarketCap ids requested and {{fact:assets.priced}} returning data.

:::limit What a match means
A match holds only while CoinMarketCap serves the same values. This reproduces the dataset from the same source. It is not independent verification of CoinMarketCap's data. `heft compare` does not compare files: your responses carry their own ids, hashes and fetch times, so `manifest.json`, `provenance.json` and `rebalances.json` will differ even when every value is the same.
:::

## Check the request plan offline

`heft refetch --into DIR --replay-from data` runs the same code with the network replaced by the responses in an existing archive (no key). The archive is not committed, so a fresh clone cannot run that check.

{{cards:commands,limits}}
