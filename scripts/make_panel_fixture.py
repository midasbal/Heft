"""Extract a small window of the REAL ingested tables as a test fixture.

    .venv/bin/python scripts/make_panel_fixture.py

Covers 2026-09-26 .. 2026-10-06 (spans the 2026-10-01 monthly rebalance) for both indices,
with the matching asset and price rows. Nothing here is synthetic.
"""

from __future__ import annotations

import gzip
import json
from pathlib import Path

from heft.config import data_paths
from heft.db import connect

START, END = "2026-09-26", "2026-10-06"
OUT = Path(__file__).resolve().parent.parent / "tests" / "fixtures" / "panel_sample.json.gz"


def main() -> None:
    conn = connect(data_paths().db)
    q = lambda sql, *a: [list(r) for r in conn.execute(sql, a)]  # noqa: E731
    rows = {
        "window": [START, END],
        "index_snapshot": q(
            "SELECT index_code, as_of_date, value, published_update_time FROM index_snapshot"
            " WHERE as_of_date BETWEEN ? AND ? ORDER BY 1,2",
            START,
            END,
        ),
        "index_constituent": q(
            "SELECT index_code, as_of_date, asset_id, weight, units, price_usd, symbol, name"
            " FROM index_constituent WHERE as_of_date BETWEEN ? AND ? ORDER BY 1,2,3",
            START,
            END,
        ),
        "asset_price": q(
            "SELECT asset_id, as_of_date, price, market_cap, circulating_supply, total_supply"
            " FROM asset_price WHERE as_of_date BETWEEN ? AND ?"
            " AND asset_id IN (SELECT DISTINCT asset_id FROM index_constituent"
            "                  WHERE as_of_date BETWEEN ? AND ?) ORDER BY 1,2",
            START,
            END,
            START,
            END,
        ),
    }
    OUT.write_bytes(gzip.compress(json.dumps(rows, separators=(",", ":")).encode(), mtime=0))
    import tempfile

    from heft.verify import fixture_digest

    with tempfile.TemporaryDirectory() as tmp:
        digest = fixture_digest(Path(tmp))
    (OUT.parent / "panel_sample.derived.sha256").write_text(
        f"{digest}  derived tables rebuilt from panel_sample.json.gz\n"
    )
    print({k: len(v) for k, v in rows.items() if isinstance(v, list)}, OUT.stat().st_size, "bytes")


if __name__ == "__main__":
    main()
