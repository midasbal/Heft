"""Metamorphic tests of the engine: change the inputs in a way whose effect on the outputs is known, and hold
the engine to it. None of them compares with a recorded output, so a bug present from the start can fail them.

THE SMALL HISTORY BELOW IS MADE UP. It is not market data and nothing measured on it is a finding: it exists
so that the real engine code (heft.engine.replica.build, heft.engine.store.build_derived) can be run on inputs
shaped to reach a particular path: a held name whose quotes stop in the middle of a month, and supplies that
move between rebalances. The unit-split test also runs on the committed excerpt of real data."""

from __future__ import annotations

import math
import sqlite3
from datetime import date, timedelta
from pathlib import Path
from typing import Any

import pytest

from heft.db import DERIVED_TABLES, connect
from heft.engine.replica import ReplicaRun, build
from heft.engine.store import build_derived
from heft.verify import load_panel_fixture

DAYS = [(date(2024, 1, 1) + timedelta(days=i)).isoformat() for i in range(65)]  # to 5 March: two rebalances
REBALANCES = ["2024-01-01", "2024-02-01", "2024-03-01"]
ENDS, ENDED_ON = 5, "2024-02-10"  # this name's quotes stop here, while it is held
HELD = range(1, 21)  # ranked 1 to 20 by market cap: the CMC20 basket (then 21 and 22 as substitutes)
SPARE = 26  # smallest by far: never selected, never held, never an index member
ASSETS = [*range(1, 23), SPARE]
SETTINGS = [
    (supply, rebalancing, rank_key, ended)
    for supply in ("live", "frozen")
    for rebalancing in ("monthly", "none")
    for rank_key in ("cmc_rank", "market_cap")
    for ended in ("carried", "removed")
]


def price_of(asset: int, t: int) -> float:
    return (5.0 + asset) * (1.0 + 0.03 * math.sin(t / 3.0 + asset) + 0.0004 * t * (asset % 4 - 1))


def supply_of(asset: int, t: int) -> float:
    size = 10.0 if asset == SPARE else 1000.0 * (30 - asset) ** 2
    return size * (1.0 + (0.004 if asset % 2 else -0.002) * t)


def quoted(asset: int, day: str) -> bool:
    return asset != ENDS or day <= ENDED_ON


def made_up_history(path: Path) -> sqlite3.Connection:
    conn = connect(path)
    conn.execute(
        "INSERT INTO raw_response (id, endpoint, params_hash, params_json, fetched_at, http_status,"
        " credit_count, sha256, body_path, body_bytes) VALUES (1,'made-up','-','{}','-',200,0,'-','-',0)"
    )
    quotes = {
        (a, d): (price_of(a, t), supply_of(a, t)) for t, d in enumerate(DAYS) for a in ASSETS if quoted(a, d)
    }
    conn.executemany(
        "INSERT INTO asset_price (asset_id, as_of_date, price, market_cap, circulating_supply, total_supply,"
        " raw_response_id) VALUES (?,?,?,?,?,?,1)",
        [(a, d, p, p * s, s, s) for (a, d), (p, s) in quotes.items()],
    )
    for r in REBALANCES:  # the listing dated R-1 is the snapshot stamped 00:00 on R
        ranked = sorted((a for a in ASSETS if (a, r) in quotes), key=lambda a: -math.prod(quotes[(a, r)]))
        listed = (date.fromisoformat(r) - timedelta(days=1)).isoformat()
        conn.executemany(
            "INSERT INTO listing_snapshot (as_of_date, asset_id, cmc_rank, symbol, name, market_cap,"
            " tags_json, raw_response_id) VALUES (?,?,?,?,?,?,'[]',1)",
            [
                (listed, a, k, f"S{a}", f"Made up {a}", math.prod(quotes[(a, r)]))
                for k, a in enumerate(ranked, 1)
            ],
        )
    for t, day in enumerate(DAYS):
        conn.execute("INSERT INTO index_snapshot VALUES ('cmc20',?,?,?,1)", (day, 100.0 + 0.05 * t, day))
        members = [a for a in (*HELD, 21, 22) if (a, day) in quotes][:20]
        total = sum(math.prod(quotes[(a, day)]) for a in members)
        conn.executemany(
            "INSERT INTO index_constituent (index_code, as_of_date, asset_id, weight, units, price_usd,"
            " symbol, name, raw_response_id) VALUES ('cmc20',?,?,?,?,?,?,?,1)",
            [
                (
                    day,
                    a,
                    100 * math.prod(quotes[(a, day)]) / total,
                    quotes[(a, day)][1],
                    quotes[(a, day)][0],
                    f"S{a}",
                    f"Made up {a}",
                )
                for a in members
            ],
        )
    # the spare is a column of the engine's panel too, so that removing it removes something the engine reads
    conn.executemany("INSERT INTO asset VALUES (?,?,?)", [(a, DAYS[0], DAYS[-1]) for a in ASSETS])
    conn.commit()
    return conn


@pytest.fixture
def history(tmp_path: Path) -> sqlite3.Connection:
    return made_up_history(tmp_path / "made-up.sqlite")


def replica(conn: sqlite3.Connection, supply: str, rebalancing: str, rank_key: str, ended: str) -> ReplicaRun:
    return build(
        conn,
        "cmc20",
        "pure",
        0,
        supply=supply,
        rebalancing=rebalancing,
        rank_key=rank_key,
        ended_series=ended,
    )


def quote_on(conn: sqlite3.Connection, asset: int, day: str) -> tuple[float, float]:
    row = conn.execute(
        "SELECT price, market_cap FROM asset_price WHERE asset_id=? AND as_of_date=?", (asset, day)
    ).fetchone()
    return float(row[0]), float(row[1])


# ---- 1. removing an ended series does not reset frozen supply ---------------------------------------------


def test_removing_an_ended_series_does_not_reset_frozen_supply(history: sqlite3.Connection) -> None:
    run = replica(history, "frozen", "monthly", "cmc_rank", "removed")
    carried = replica(history, "frozen", "monthly", "cmc_rank", "carried")
    assert run.removed == [(ENDED_ON, ENDS)], "the made-up history must reach the removal path"
    gone, last_day = DAYS.index(ENDED_ON), DAYS.index(REBALANCES[2])
    assert list(run.level[: gone + 1]) == list(carried.level[: gone + 1])
    survivors = [a for a in run.baskets["2024-02-01"] if a != ENDS]
    # the units each survivor had on the LAST REBALANCE, worked out here from the quotes, not from the engine
    units = {}
    for a in survivors:
        price, cap = quote_on(history, a, "2024-02-01")
        units[a] = cap / price

    def value(day: str, held: dict[int, float]) -> float:
        return sum(u * quote_on(history, a, day)[0] for a, u in held.items())

    for t in range(gone + 1, last_day + 1):
        want = run.level[gone] * value(DAYS[t], units) / value(ENDED_ON, units)
        assert run.level[t] == pytest.approx(want, rel=1e-12), DAYS[t]
    # not vacuous: units taken again on the removal day would give a measurably different path
    retaken = {a: quote_on(history, a, ENDED_ON)[1] / quote_on(history, a, ENDED_ON)[0] for a in survivors}
    other = run.level[gone] * value(DAYS[last_day], retaken) / value(ENDED_ON, retaken)
    assert abs(other / run.level[last_day] - 1) > 1e-5


# ---- 2. frozen supply ignores what supply does between rebalances -----------------------------------------


@pytest.mark.parametrize("ended", ["carried", "removed"])
def test_frozen_supply_ignores_supply_changes_between_rebalances(
    history: sqlite3.Connection, ended: str
) -> None:
    before = {s: replica(history, s, "monthly", "cmc_rank", ended) for s in ("frozen", "live")}
    assert bool(before["frozen"].removed) == (ended == "removed")
    # every market cap and supply between rebalances changes, the removal day included; prices, rebalance days
    # and which values are missing do not
    rows = history.execute("SELECT asset_id, as_of_date FROM asset_price").fetchall()
    for asset, day in [tuple(r) for r in rows if r[1] not in REBALANCES]:
        factor = 1.0 + 0.05 * math.sin(asset * 7.0 + DAYS.index(day))
        history.execute(
            "UPDATE asset_price SET market_cap=market_cap*?, circulating_supply=circulating_supply*?"
            " WHERE asset_id=? AND as_of_date=?",
            (factor, factor, asset, day),
        )
    frozen = replica(history, "frozen", "monthly", "cmc_rank", ended)
    assert frozen.baskets == before["frozen"].baskets
    assert list(frozen.level) == pytest.approx(list(before["frozen"].level), rel=1e-12)
    live = replica(history, "live", "monthly", "cmc_rank", ended)
    assert abs(live.level[-1] / before["live"].level[-1] - 1) > 1e-4, "the change must be one a live run sees"


# ---- 3. splitting an asset's units changes nothing of value ------------------------------------------------


def split_units(conn: sqlite3.Connection, asset: int) -> None:
    """Ten times the units at a tenth of the price, on every date, wherever a unit price or count is held."""
    conn.execute(
        "UPDATE asset_price SET price=price/10, circulating_supply=circulating_supply*10,"
        " total_supply=total_supply*10 WHERE asset_id=?",
        (asset,),
    )
    conn.execute(
        "UPDATE index_constituent SET price_usd=price_usd/10, units=units*10 WHERE asset_id=?", (asset,)
    )
    conn.commit()


def derived(conn: sqlite3.Connection) -> dict[str, list[tuple[Any, ...]]]:
    build_derived(conn)
    return {
        t: [tuple(r) for r in conn.execute(f"SELECT * FROM {t} ORDER BY 1, 2, 3")] for t in DERIVED_TABLES
    }


def assert_same(a: dict[str, list[tuple[Any, ...]]], b: dict[str, list[tuple[Any, ...]]]) -> int:
    compared = 0
    for table in DERIVED_TABLES:
        assert len(a[table]) == len(b[table]), table
        for x, y in zip(a[table], b[table], strict=True):
            for u, v in zip(x, y, strict=True):
                if isinstance(u, float) and isinstance(v, float):
                    # returns and errors can be zero: rounding is judged relatively, with a tiny floor
                    assert math.isclose(u, v, rel_tol=1e-9, abs_tol=1e-10), (table, x, y)
                else:
                    assert u == v, (table, x, y)
                compared += 1
    return compared


def test_a_unit_split_changes_no_derived_value_on_real_data(tmp_path: Path) -> None:
    """The committed excerpt of real data, both indices: every derived table, attribution included."""
    conn = connect(tmp_path / "excerpt.sqlite")
    load_panel_fixture(conn)
    before = derived(conn)
    # the largest member of both indices whose quotes cover the excerpt: Bitcoin, asset 1
    assert (
        conn.execute("SELECT COUNT(DISTINCT index_code) FROM index_constituent WHERE asset_id=1").fetchone()[
            0
        ]
        == 2
    )
    was = conn.execute("SELECT price FROM asset_price WHERE asset_id=1 LIMIT 1").fetchone()[0]
    split_units(conn, 1)
    assert conn.execute("SELECT price FROM asset_price WHERE asset_id=1 LIMIT 1").fetchone()[0] == was / 10
    assert assert_same(before, derived(conn)) > 1000


def test_a_unit_split_changes_no_replica_level_or_weight(history: sqlite3.Connection) -> None:
    before = {s: replica(history, *s) for s in SETTINGS}
    tables = derived(history)
    split_units(history, 2)
    for settings in SETTINGS:
        after = replica(history, *settings)
        assert after.baskets == before[settings].baskets, settings
        assert list(after.level) == pytest.approx(list(before[settings].level), rel=1e-12), settings
        for day, weights in after.weights.items():
            assert weights == pytest.approx(before[settings].weights[day], rel=1e-12), settings
    assert_same(tables, derived(history))


# ---- 4. an asset nothing selects or holds has no say -------------------------------------------------------


def test_deleting_an_asset_nothing_selects_holds_or_lists_as_a_member_changes_nothing(
    history: sqlite3.Connection,
) -> None:
    before = {s: replica(history, *s) for s in SETTINGS}
    for settings, run in before.items():
        assert all(SPARE not in basket for basket in run.baskets.values()), settings
    assert (
        history.execute("SELECT COUNT(*) FROM index_constituent WHERE asset_id=?", (SPARE,)).fetchone()[0]
        == 0
    )
    tables = derived(history)
    assert history.execute("DELETE FROM asset_price WHERE asset_id=?", (SPARE,)).rowcount == len(DAYS)
    history.commit()
    for settings, was in before.items():
        now = replica(history, *settings)
        assert (now.baskets, now.weights, now.removed, now.dropped, now.stale) == (
            was.baskets,
            was.weights,
            was.removed,
            was.dropped,
            was.stale,
        ), settings
        assert list(now.level) == list(was.level), settings
    assert tables == derived(history)
