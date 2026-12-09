Section 02 answers one question for any day or period: what moved the index, and was it price or circulating supply?

## One day

Choose an index and a date, step to the previous or next day, or jump to the largest moves. Each listed constituent's contribution is its weight times its market-cap growth. The contribution splits into a price part and a supply part, and the contributions sum to the rebuilt return.

The worked example is GRAM in CMC100 on {{fact:day.label}}. Its weight the day before was {{fact:gram.weight}}, and its circulating supply changed by {{fact:gram.supply}}. The published index moved {{fact:day.published_move}} that day.

## Show the work

Select a name, then **Show the work**, to trace each input to the archived response it came from: the weight, two market caps, two prices and the circulating supply. A source shows its endpoint, its hash, when it was fetched and its request parameters. The response bodies themselves are not published.

## A period

Drag across the day strip, or use the presets, to read a period. Names that recur, such as one whose supply flips every day or two, are shown as one recurring story, not as hundreds of events. There are {{fact:supply.events}} supply events of {{fact:supply.threshold}} bp or more across both indices.

:::note The same arithmetic in a terminal
`heft verify --explain cmc100 2024-05-30` prints the arithmetic for one index and date from the committed export, with every line marked `ok` or `MISMATCH`. It needs no key and no network.
:::

{{cards:chart,verify}}
