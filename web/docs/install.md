Heft needs Python 3.12. Everything below runs from the repository root.

## Install and check

1. Install the package with its development tools.

```
python -m pip install -e ".[dev]"
```

2. Run the checks. They need no key and no network.

```
heft verify
```

3. Expect `RESULT: PASS  (12 passed, 0 failed, 3 skipped)` on a fresh clone. The three SKIP lines need the local archive, which is never committed.

## Where data goes

Data is written to `./data` (`HEFT_DATA_DIR` overrides): `heft.sqlite` and `archive/`, both git-ignored. Commands that only read create nothing: without an archive, `heft export`, `heft analyze` and `heft normalize` say "no data yet: run heft ingest or heft refetch first" and exit 2.

## The explorer

```
cd web
npm install
npm run dev        # refreshes public/data from data/export if present, then serves
npm run build      # verifies the vendored types, type-checks, builds to dist
npm test           # logic tests on the committed export
```

Deploy `web/` as a plain Vite project (Vercel Root Directory `web`; build `npm run build`, output `dist`). On the deployed site the explorer lives at `/app/` and the landing page at `/`.

## Lint and tests

```
ruff check . && ruff format --check . && mypy
pytest                            # real-response fixtures, not mocks
```

{{cards:commands,verify}}
