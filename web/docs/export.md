The export is the data the explorer and `heft verify` read: deterministic JSON files under `web/public/data`, with a manifest that holds each file's sha256 and size.

## The files

{{fact:export.files}} files, {{fact:checks.mb}} MB in all, covering {{fact:export.days}} days from {{fact:data.start}} to {{fact:data.label}}. Every sha256 matches the manifest and every file validates against the schema.

{{visual:files}}

## The manifest

`manifest.json` records the schema version, the method version ({{fact:method.version}}), the generated time, the date range, the archive digest, the derived digest, the row counts of every table, and the hash and size of each file. The committed export holds derived analytics only: no response bodies.

## Provenance

`provenance.json` maps each listed constituent's inputs on each day to the archived response they came from, by reference. Only inputs are traced to individual responses: those of each listed constituent in the single-day view, and the ranked listing behind each monthly rebalance. Names pooled below 0.05% weight have no inputs of their own in the export.

:::note Types
TypeScript types are generated from the Pydantic schema into `contract/`; `npm run build` verifies the vendored copy matches the canonical one.
:::

{{cards:verify,architecture}}
