"""Load the normalised tables into dense numpy panels (dates x assets)."""

from __future__ import annotations

import sqlite3
from dataclasses import dataclass, field

import numpy as np
from numpy.typing import NDArray

Arr = NDArray[np.float64]


@dataclass(frozen=True)
class IndexPanel:
    """Published data for one index. NaN marks 'not a constituent on that date'."""

    code: str
    value: Arr  # (D,) published index level, NaN where no snapshot
    weight: Arr  # (D, A) published weight in percent
    units: Arr  # (D, A) CMC20 only, else all NaN
    price_usd: Arr  # (D, A) CMC20 only, else all NaN

    @property
    def member(self) -> NDArray[np.bool_]:
        return ~np.isnan(self.weight)


@dataclass(frozen=True)
class Panel:
    dates: list[str]
    ids: list[int]
    price: Arr  # (D, A) quote price at 00:00 UTC
    mcap: Arr  # (D, A)
    supply: Arr  # (D, A) circulating supply
    index: dict[str, IndexPanel] = field(default_factory=dict)
    symbols: dict[int, str] = field(default_factory=dict)

    def col(self, asset_id: int) -> int:
        return self.ids.index(asset_id)


def _empty(d: int, a: int) -> Arr:
    return np.full((d, a), np.nan)


def load_panel(conn: sqlite3.Connection) -> Panel:
    dates = [
        r[0] for r in conn.execute("SELECT DISTINCT as_of_date FROM index_snapshot ORDER BY 1")
    ]
    ids = [r[0] for r in conn.execute("SELECT id FROM asset ORDER BY id")]
    di = {d: i for i, d in enumerate(dates)}
    ai = {a: i for i, a in enumerate(ids)}
    n_d, n_a = len(dates), len(ids)
    price, mcap, supply = _empty(n_d, n_a), _empty(n_d, n_a), _empty(n_d, n_a)
    for aid, day, p, m, s in conn.execute(
        "SELECT asset_id, as_of_date, price, market_cap, circulating_supply FROM asset_price"
    ):
        if day in di and aid in ai:
            price[di[day], ai[aid]] = np.nan if p is None else p
            mcap[di[day], ai[aid]] = np.nan if m is None else m
            supply[di[day], ai[aid]] = np.nan if s is None else s
    index: dict[str, IndexPanel] = {}
    codes = [r[0] for r in conn.execute("SELECT DISTINCT index_code FROM index_snapshot")]
    for code in sorted(codes):
        value = np.full(n_d, np.nan)
        for day, v in conn.execute(
            "SELECT as_of_date, value FROM index_snapshot WHERE index_code=?", (code,)
        ):
            value[di[day]] = v
        w, u, pu = _empty(n_d, n_a), _empty(n_d, n_a), _empty(n_d, n_a)
        for day, aid, wt, un, pr in conn.execute(
            "SELECT as_of_date, asset_id, weight, units, price_usd FROM index_constituent"
            " WHERE index_code=?",
            (code,),
        ):
            i, j = di[day], ai[aid]
            w[i, j] = wt
            if un is not None:
                u[i, j] = un
            if pr is not None:
                pu[i, j] = pr
        index[code] = IndexPanel(code, value, w, u, pu)
    symbols = {
        r[0]: r[1]
        for r in conn.execute(
            "SELECT asset_id, symbol FROM asset_name_history GROUP BY asset_id HAVING"
            " valid_from = MAX(valid_from)"
        )
    }
    return Panel(dates, ids, price, mcap, supply, index, symbols)
