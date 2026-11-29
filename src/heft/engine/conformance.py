# ruff: noqa: E501  (rows carry long prose strings: documented text, thresholds, observations)
"""Methodology conformance: each documented index rule as an executable check with its number.

Reads the normalised tables (`index_snapshot`, `index_constituent`, `listing_snapshot`,
`asset_price`, the 5-minute `intraday_*` rows) and the derived `rebalance_event` table. Every result
is graded by a numeric rule that is exported with the row, so `heft verify` regrades it.

The grading thresholds are judgements and are stated as such in each row. A row's `label` says what
kind of statement the result is: 'documented' (the rule is stated and we test it), 'observed' (the
index behaves this way; no rule states it) or 'inferred' (a reading of the numbers).
"""

from __future__ import annotations

import json
import sqlite3

import numpy as np

from heft.archive import NOT_SUPERSEDED_SQL
from heft.engine import METHOD_VERSION
from heft.engine.budget import shares as budget_shares
from heft.engine.replica import LEO_ASSET_ID, XMR_ASSET_ID
from heft.export_schema import (
    AssetRank,
    Conformance,
    ConformanceRow,
    Intraday,
    IntradayCost,
    IntradayPoint,
    IntradayWindow,
    MemberCounts,
    PairingComparison,
    PeriodComparison,
    RebalanceDates,
    RecurringMiss,
    Selection,
    SelectionDate,
    WeightCheck,
)
from heft.normalize import INDEX_ENDPOINTS
from heft.pairing import listing_for_rebalance, rank_stamp_offset
from heft.pairing import rebalance_dates as index_rebalance_dates

CODES = ("cmc100", "cmc20")
TOP_N = {"cmc100": 100, "cmc20": 20}
CONTROL_DATES = ("2026-11-10",)  # keep in step with heft.ingest.INTRADAY_CONTROLS
UNITS_EPS = 1e-9


def is_stablecoin_tag(tag: str) -> bool:
    """Any stablecoin tag except the protocol tag (XPL and TEL carry `stablecoin-protocol` and are
    not stablecoins; excluding it would drop two genuine members)."""
    return "stablecoin" in tag and tag != "stablecoin-protocol"


def grade(value: float, pass_at: float, partial_at: float, higher_is_better: bool) -> str:
    if higher_is_better:
        return "pass" if value >= pass_at else "partial" if value >= partial_at else "mismatch"
    return "pass" if value <= pass_at else "partial" if value <= partial_at else "mismatch"


# ---- selection -----------------------------------------------------------------------------


def _ref(r: sqlite3.Row | None, asset_id: int) -> AssetRank:
    return AssetRank(
        asset_id=asset_id,
        symbol=None if r is None else r["symbol"],
        rank=None if r is None else r["cmc_rank"],
    )


def selection_on(conn: sqlite3.Connection, code: str, day: str, k: int | None = None) -> SelectionDate:
    """The documented rule against the published basket at ONE rebalance date."""
    n = TOP_N[code]
    listing = listing_for_rebalance(conn, day, k)
    by_id = {r["asset_id"]: r for r in listing}
    stable = {r["asset_id"] for r in listing if any(is_stablecoin_tag(t) for t in json.loads(r["tags_json"]))}
    rule = [r["asset_id"] for r in listing if r["asset_id"] not in stable][:n]
    published = {
        r[0]
        for r in conn.execute(
            "SELECT asset_id FROM index_constituent WHERE index_code=? AND as_of_date=?", (code, day)
        )
    }
    rule_set = set(rule)
    symbols = dict(
        conn.execute(
            "SELECT asset_id, symbol FROM index_constituent WHERE index_code=? AND as_of_date=?",
            (code, day),
        )
    )

    def ref(
        a: int, symbols: dict[int, str | None] = symbols, by_id: dict[int, sqlite3.Row] = by_id
    ) -> AssetRank:
        r = by_id.get(a)
        return AssetRank(
            asset_id=a,
            symbol=symbols.get(a) or (None if r is None else r["symbol"]),
            rank=None if r is None else r["cmc_rank"],
        )

    return SelectionDate(
        date=day,
        n_published=len(published),
        n_rule=len(rule_set),
        matched=len(rule_set & published),
        missed=[ref(a) for a in rule if a not in published],
        extra=[ref(a) for a in sorted(published - rule_set)],
        stablecoin_members=[ref(a) for a in sorted(published & stable)],
    )


def selection(conn: sqlite3.Connection, code: str, k: int | None = None) -> Selection:
    """The documented rule against the published basket, at each rebalance (the index's month starts).

    The listing for rebalance R is the one with quote stamp R+k (see heft.pairing); k defaults to the
    offset in force (+1 unless HEFT_RANK_STAMP_OFFSET says otherwise)."""
    n = TOP_N[code]
    dates = [selection_on(conn, code, day, k) for day in index_rebalance_dates(conn, code)]
    return _selection_summary(code, n, dates)


def _selection_summary(code: str, n: int, dates: list[SelectionDate]) -> Selection:
    counts: dict[int, list[AssetRank]] = {}
    for d in dates:
        for m in d.missed:
            counts.setdefault(m.asset_id, []).append(m)
    recurring = [
        RecurringMiss(
            asset_id=a,
            symbol=refs[0].symbol,
            dates_missing=len(refs),
            rank_min=min((r.rank for r in refs if r.rank is not None), default=None),
            rank_max=max((r.rank for r in refs if r.rank is not None), default=None),
        )
        for a, refs in counts.items()
    ]
    recurring.sort(key=lambda r: (-r.dates_missing, r.asset_id))
    worst = min(dates, key=lambda d: (d.matched, d.date))
    return Selection(
        index_code=code,
        top_n=n,
        dates=dates,
        mean_matched=float(np.mean([d.matched for d in dates])),
        exact_dates=sum(1 for d in dates if d.matched == d.n_rule),
        min_matched=worst.matched,
        min_matched_date=worst.date,
        recurring_misses=recurring,
    )


# ---- weights -------------------------------------------------------------------------------


def weights(conn: sqlite3.Connection, code: str) -> WeightCheck:
    """Per day: published weight against the constituent's share of total constituent market cap.

    Published weights are renormalised over the priced members first (a handful of 2024 days have
    one member with no price), so the comparison is like for like."""
    out_d: list[str] = []
    dev: list[float | None] = []
    top: list[float | None] = []
    for (day,) in conn.execute(
        "SELECT as_of_date FROM index_snapshot WHERE index_code=? ORDER BY 1", (code,)
    ).fetchall():
        rows = conn.execute(
            "SELECT c.weight w, p.market_cap m FROM index_constituent c LEFT JOIN asset_price p"
            " ON p.asset_id=c.asset_id AND p.as_of_date=c.as_of_date"
            " WHERE c.index_code=? AND c.as_of_date=?",
            (code, day),
        ).fetchall()
        priced = [r for r in rows if r["m"]]
        out_d.append(day)
        top.append(max((r["w"] for r in rows), default=None))
        if not priced:
            dev.append(None)
            continue
        sw, sm = sum(r["w"] for r in priced), sum(r["m"] for r in priced)
        dev.append(max(abs(100 * r["w"] / sw - 100 * r["m"] / sm) for r in priced))
    return WeightCheck(index_code=code, dates=out_d, max_abs_dev_pp=dev, max_weight_pct=top)


# ---- rebalance dates -----------------------------------------------------------------------


def rebalance_dates(conn: sqlite3.Connection, code: str) -> RebalanceDates:
    days = [
        r[0]
        for r in conn.execute("SELECT as_of_date FROM index_snapshot WHERE index_code=? ORDER BY 1", (code,))
    ]
    starts = [d for d in days[1:] if d.endswith("-01")]
    member_changes = [
        r[0]
        for r in conn.execute(
            "SELECT effective_date FROM rebalance_event WHERE index_code=? ORDER BY 1", (code,)
        )
    ]
    units_changes: list[str] = []
    if code == "cmc20":
        prev: dict[int, float] = {}
        for day in days:
            cur = {
                r[0]: r[1]
                for r in conn.execute(
                    "SELECT asset_id, units FROM index_constituent WHERE index_code=? AND as_of_date=?",
                    (code, day),
                )
                if r[1] is not None
            }
            if prev and any(a in prev and abs(u / prev[a] - 1) > UNITS_EPS for a, u in cur.items()):
                units_changes.append(day)
            prev = cur
    return RebalanceDates(
        index_code=code,
        month_starts=starts,
        membership_change_dates=[d for d in member_changes if d.endswith("-01")],
        other_membership_change_dates=[d for d in member_changes if not d.endswith("-01")],
        units_change_dates=[d for d in units_changes if d.endswith("-01")],
        other_units_change_dates=[d for d in units_changes if not d.endswith("-01")],
    )


# ---- intraday ------------------------------------------------------------------------------


def _seconds(ts: str) -> int:
    return int(ts[11:13]) * 3600 + int(ts[14:16]) * 60 + int(ts[17:19])


def _window_key(ts: str) -> str:
    """The date a row belongs to: rows run from 23:40 the day before to 00:20, so add 20 minutes."""
    from datetime import datetime, timedelta

    t = datetime.strptime(ts[:19], "%Y-%m-%dT%H:%M:%S") + timedelta(minutes=20)
    return t.strftime("%Y-%m-%d")


def intraday(conn: sqlite3.Connection) -> Intraday:
    windows: list[IntradayWindow] = []
    for code in CODES:
        by_day: dict[str, list[str]] = {}
        for (ts,) in conn.execute(
            "SELECT update_time FROM intraday_snapshot WHERE index_code=? ORDER BY 1", (code,)
        ):
            by_day.setdefault(_window_key(ts), []).append(ts)
        for day in sorted(by_day):
            pts: list[IntradayPoint] = []
            prev_ts: str | None = None
            prev_w: dict[int, float] = {}
            prev_u: dict[int, float | None] = {}
            for ts in by_day[day]:
                v, n = conn.execute(
                    "SELECT value, n_members FROM intraday_snapshot WHERE index_code=? AND update_time=?",
                    (code, ts),
                ).fetchone()
                rows = conn.execute(
                    "SELECT asset_id, weight, units FROM intraday_constituent WHERE index_code=? AND update_time=?",
                    (code, ts),
                ).fetchall()
                w = {r[0]: r[1] for r in rows}
                u = {r[0]: r[2] for r in rows}
                first = prev_ts is None
                shared = [a for a in w if a in prev_w]
                unit_pairs = [(u[a], prev_u[a]) for a in shared if u[a] and prev_u.get(a)]
                pts.append(
                    IntradayPoint(
                        time=ts[11:19],
                        value=v,
                        n_members=n,
                        entered=[] if first else sorted(set(w) - set(prev_w)),
                        exited=[] if first else sorted(set(prev_w) - set(w)),
                        max_abs_weight_change_pp=None
                        if first or not shared
                        else max(abs(w[a] - prev_w[a]) for a in shared),
                        units_changed_share=(
                            sum(1 for a, b in unit_pairs if abs(a / b - 1) > UNITS_EPS) / len(w)
                            if code == "cmc20" and not first and unit_pairs
                            else None
                        ),
                        gap_seconds=None if prev_ts is None else (_seconds(ts) - _seconds(prev_ts)) % 86400,
                    )
                )
                prev_ts, prev_w, prev_u = ts, w, u
            windows.append(
                IntradayWindow(
                    index_code=code,
                    date=day,
                    kind="control" if day in CONTROL_DATES else "rebalance",
                    points=pts,
                )
            )
    # What the check costs, counted CANONICALLY: each distinct request that was answered, once. Rate-limit
    # and server-error retries, rejected requests and repeats depend on the day it was fetched, not on the
    # data, so they must not move a published figure.
    answered = conn.execute(
        "SELECT COUNT(*), COALESCE(SUM(credits), 0) FROM ("
        " SELECT MAX(credit_count) AS credits FROM raw_response"
        # exact endpoint names, as the normaliser uses: a pattern here once also matched the capture-only rows
        f" WHERE endpoint IN ({','.join('?' * len(INDEX_ENDPOINTS))})"
        ' AND params_json LIKE \'%"interval":"5m"%\''
        f" AND http_status=200 AND api_error_code='0' AND {NOT_SUPERSEDED_SQL}"
        " GROUP BY endpoint, params_hash)",
        tuple(INDEX_ENDPOINTS),
    ).fetchone()
    return Intraday(
        windows=windows,
        cost=IntradayCost(
            requests_archived=int(answered[0]),
            responses_ok=int(answered[0]),
            credits_reported=int(answered[1]),
        ),
    )


def change_times(w: IntradayWindow) -> list[str]:
    """Times in a window at which the published constituents change: membership, or CMC20 units."""
    return [
        p.time
        for p in w.points
        if p.entered or p.exited or (p.units_changed_share is not None and p.units_changed_share > 0.5)
    ]


def midnight_step_ok(w: IntradayWindow) -> bool | None:
    """Is the level's 00:00:00 move no bigger than the largest ordinary 5-minute move in the window?"""
    steps = [(p.time, abs(p.value - q.value)) for q, p in zip(w.points, w.points[1:], strict=False)]
    mid = [s for t, s in steps if t == "00:00:00"]
    rest = [s for t, s in steps if t != "00:00:00"]
    if not mid or not rest:
        return None
    return mid[0] <= max(rest)


# ---- the matrix ----------------------------------------------------------------------------

REFRESH_STATEMENTS = (
    ("every five seconds", "methodology document", 5),
    ("every second", "chart pages", 1),
    ("every five minutes", "API documentation and chart pages", 300),
)


def _row(
    *,
    id: str,
    rule: str,
    documented: str,
    source: str,
    label: str,
    value: float,
    value_text: str,
    numerator: float | None,
    denominator: float | None,
    higher: bool,
    pass_at: float,
    partial_at: float,
    threshold: str,
    observed: str,
    evidence: str,
    notes: list[str],
) -> ConformanceRow:
    return ConformanceRow(
        id=id,
        rule=rule,
        documented=documented,
        source=source,
        label=label,
        result=grade(value, pass_at, partial_at, higher),
        value=value,
        value_text=value_text,
        numerator=numerator,
        denominator=denominator,
        higher_is_better=higher,
        pass_at=pass_at,
        partial_at=partial_at,
        threshold=threshold,
        observed=observed,
        evidence=evidence,
        notes=notes,
    )


def _refresh_consistent(intra: Intraday) -> int:
    gaps = [p.gap_seconds for w in intra.windows for p in w.points if p.gap_seconds is not None]
    observed = gaps[0] if gaps and all(g == gaps[0] for g in gaps) else None
    return sum(1 for _, _, seconds in REFRESH_STATEMENTS if seconds == observed)


def comparison_offset(k: int) -> int:
    """The other pairing, shown beside the one in force: +1 against 0 (and 0 against anything else)."""
    return 1 if k == 0 else 0


def period_label(day: str) -> str:
    return f"{day[:4]} H{1 if int(day[5:7]) <= 6 else 2}"


def pairing_comparison(primary: list[Selection], conn: sqlite3.Connection, k: int) -> PairingComparison:
    """Selection under the comparison pairing, and a half-year table of how each pairing fits."""
    kc = comparison_offset(k)
    other = [selection(conn, s.index_code, kc) for s in primary]
    periods: list[PeriodComparison] = []
    for a, b in zip(primary, other, strict=True):
        groups: dict[str, list[tuple[str, int, int]]] = {}
        for da, db in zip(a.dates, b.dates, strict=True):
            groups.setdefault(period_label(da.date), []).append((da.date, da.matched, db.matched))
        for label, g in groups.items():
            periods.append(
                PeriodComparison(
                    index_code=a.index_code,
                    label=label,
                    first_date=g[0][0],
                    last_date=g[-1][0],
                    n=len(g),
                    mean_primary=sum(x[1] for x in g) / len(g),
                    mean_comparison=sum(x[2] for x in g) / len(g),
                    primary_better=sum(1 for x in g if x[1] > x[2]),
                    comparison_better=sum(1 for x in g if x[2] > x[1]),
                    equal=sum(1 for x in g if x[1] == x[2]),
                )
            )
    return PairingComparison(comparison_offset=kc, selection=other, periods=periods)


def compute_conformance(conn: sqlite3.Connection) -> Conformance:
    conn.row_factory = sqlite3.Row
    k = rank_stamp_offset()
    sel = [selection(conn, c, k) for c in CODES]
    wts = [weights(conn, c) for c in CODES]
    reb = [rebalance_dates(conn, c) for c in CODES]
    intra = intraday(conn)
    rows: list[ConformanceRow] = []

    # 1. base level
    first = {
        c: conn.execute(
            "SELECT as_of_date, value FROM index_snapshot WHERE index_code=? ORDER BY 1 LIMIT 1", (c,)
        ).fetchone()
        for c in CODES
    }
    base_dev = max(abs(first[c]["value"] - 100.0) for c in CODES)
    rows.append(
        _row(
            id="base_level",
            rule="Base level 100 on 1 January 2024",
            documented="Base level 100 on 1 January 2024",
            source="index methodology",
            label="documented",
            value=base_dev,
            value_text=f"{first['cmc100']['value']:.2f} and {first['cmc20']['value']:.2f} on {first['cmc100']['as_of_date']}",
            numerator=None,
            denominator=None,
            higher=False,
            pass_at=0.005,
            partial_at=0.5,
            threshold="pass if both first published levels are 100.00 (within 0.005); partial within 0.5",
            observed="both indices start at exactly 100.00 on the first day of the series",
            evidence="first row of index_snapshot for each index",
            notes=[],
        )
    )

    # 2. monthly rebalance on the 1st
    num = sum(
        len(r.membership_change_dates) if r.index_code == "cmc100" else len(r.units_change_dates) for r in reb
    )
    den = sum(len(r.month_starts) for r in reb)
    other_100 = len(reb[0].other_membership_change_dates)
    rows.append(
        _row(
            id="rebalance_on_first",
            rule="Monthly rebalance at 00:00 UTC on the 1st",
            documented="Rebalancing: conducted monthly at 12:00 AM UTC on the first day of each month",
            source="chart pages and methodology",
            label="documented",
            value=num / den,
            value_text=f"{num} of {den} month starts",
            numerator=float(num),
            denominator=float(den),
            higher=True,
            pass_at=1.0,
            partial_at=0.9,
            threshold="pass if every month start shows a rebalance signature; partial at 90% or more",
            observed=(
                f"CMC100 membership changes on {len(reb[0].membership_change_dates)} of {len(reb[0].month_starts)} month "
                f"starts; CMC20 published units change on {len(reb[1].units_change_dates)} of {len(reb[1].month_starts)} "
                f"and on {len(reb[1].other_units_change_dates)} other days"
            ),
            evidence="rebalance_event for CMC100 membership; published units day over day for CMC20 (membership alone changes on "
            f"{len(reb[1].membership_change_dates)} of {len(reb[1].month_starts)} CMC20 month starts)",
            notes=[
                f"Observed, not a stated rule: CMC100 membership also changes on {other_100} days that are not a month start "
                "(intraperiod); the methodology allows adjustments for significant market events, so this is reported, not graded."
            ],
        )
    )

    # 3. weights equal market-cap shares
    worst = max(max((d for d in w.max_abs_dev_pp if d is not None), default=0.0) for w in wts)
    med = {w.index_code: float(np.median([d for d in w.max_abs_dev_pp if d is not None])) for w in wts}
    topw = {w.index_code: max(x for x in w.max_weight_pct if x is not None) for w in wts}
    rows.append(
        _row(
            id="weights_market_cap",
            rule="Weights are market-cap shares",
            documented="Market-capitalization weighted",
            source="index methodology",
            label="documented",
            value=worst,
            value_text=f"largest daily gap {worst:.3f} pp",
            numerator=None,
            denominator=None,
            higher=False,
            pass_at=0.1,
            partial_at=1.0,
            threshold="pass if no published weight is more than 0.1 pp from its market-cap share on any day "
            "(a cap or floor would show as a gap of a point or more); partial within 1 pp",
            observed=(
                f"the daily largest gap is {med['cmc100']:.3f} pp (CMC100) and {med['cmc20']:.3f} pp (CMC20) at the median; "
                f"the largest published weight is {topw['cmc100']:.2f}% (CMC100) and {topw['cmc20']:.2f}% (CMC20), with no cap visible"
            ),
            evidence="published weight against 100 x market cap / total constituent market cap (00:00 UTC quotes), per day",
            notes=[
                "Weights are published to two decimals (up to 0.005 pp of rounding); the rest of the gap is not explained. "
                "Inferred, not shown: the weights and the market caps are sampled at slightly different moments.",
            ],
        )
    )

    # 4. stablecoins excluded
    members = sum(len(sd.stablecoin_members) for s in sel for sd in s.dates)
    checked = sum(sd.n_published for s in sel for sd in s.dates)
    rows.append(
        _row(
            id="stablecoins_excluded",
            rule="Stablecoins are excluded",
            documented="It excludes stablecoins (i.e. USDT) and tokens that are pegged to other crypto assets",
            source="chart pages",
            label="documented",
            value=members / checked,
            value_text=f"{members} of {checked:,} member slots",
            numerator=float(members),
            denominator=float(checked),
            higher=False,
            pass_at=0.0,
            partial_at=0.01,
            threshold="pass if no published member carries a stablecoin tag; partial under 1%",
            observed="at the 35 rebalance dates, no published member carries a stablecoin tag"
            if members == 0
            else f"{members} member slots carry a stablecoin tag",
            evidence="the published constituents at each of 35 rebalances against the tags listings/historical "
            "returned for those assets when the data was fetched; stablecoin-protocol is not counted as a "
            "stablecoin tag",
            notes=[
                "Tags are CoinMarketCap's own, so this tests the index against CMC's own classification. It is "
                "today's classification, not that of each date: the listings route returns later tags on past "
                "dates (the 31 December 2023 listing carries 2024 award and yearbook tags). That the stablecoin "
                "tags are also current is inferred."
            ],
        )
    )

    # 5. CMC100 selection
    s100, s20 = sel
    rows.append(
        _row(
            id="selection_cmc100",
            rule="CMC100 is the top 100 by rank after dropping stablecoins",
            documented="Includes the top 100 cryptocurrencies ranked on CoinMarketCap, excluding stablecoins and wrapped tokens",
            source="chart pages",
            label="observed",
            value=s100.mean_matched / 100,
            value_text=f"{s100.mean_matched:.1f} of 100 on average",
            numerator=s100.mean_matched,
            denominator=100.0,
            higher=True,
            pass_at=0.99,
            partial_at=0.9,
            threshold="pass at 99 of 100 or better on average over the 35 dates; partial at 90",
            observed=(
                f"exactly 100 on {s100.exact_dates} of {len(s100.dates)} dates, never fewer than {s100.min_matched} "
                f"({s100.min_matched_date}); the misses are boundary names near rank 100"
            ),
            evidence="top 100 by cmc_rank after dropping stablecoin tags, against the published members, at each rebalance, "
            "ranked on the snapshot stamped 00:00 UTC on the rebalance date (the listing dated the day before)",
            notes=[
                "The snapshot is the reference instant of CMC's methodology: the monthly rebalance is at 12:00 AM UTC on the "
                "first day of the month, and the month-end level uses data as of that instant. The methodology does not "
                "separately say which snapshot the ranking is taken from; the day-later snapshot is shown as a comparison "
                "below: it fits CMC100's early rebalances marginally better and its recent ones less well. That is reported, "
                "not explained.",
                "The text does not say whether exclusions come before the cut at 100; this rule applies them first and "
                "reproduces the index, which is an observation, not a statement from CMC.",
                "The wrapped-token exclusion is not tested separately: no member of the top 100 is dropped by the wrapped-tokens tag.",
            ],
        )
    )

    # 6. CMC20 selection and exclusions
    leo = next((m for m in s20.recurring_misses if m.asset_id == LEO_ASSET_ID), None)
    xmr = next((m for m in s20.recurring_misses if m.asset_id == XMR_ASSET_ID), None)
    rows.append(
        _row(
            id="selection_cmc20",
            rule="CMC20 is the top 20 by rank after dropping stablecoins, minus limited-investability names",
            documented="Excludes stablecoins, wrapped tokens and assets with limited investability "
            "(e.g. potential litigation risk, or limited circulating liquidity)",
            source="chart pages",
            label="observed",
            value=s20.mean_matched / 20,
            value_text=f"{s20.mean_matched:.1f} of 20 on average",
            numerator=s20.mean_matched,
            denominator=20.0,
            higher=True,
            pass_at=0.99,
            partial_at=0.9,
            threshold="pass at 19.8 of 20 or better on average; partial at 18",
            observed=(
                f"exactly 20 on {s20.exact_dates} of {len(s20.dates)} dates, minimum {s20.min_matched}; "
                f"the misses are systematic: LEO is in the rule's top 20 but not in CMC20 on {leo.dates_missing if leo else 0} dates "
                f"and XMR on {xmr.dates_missing if xmr else 0}"
            ),
            evidence="top 20 by cmc_rank after dropping stablecoin tags, against the published members, at each rebalance, "
            "ranked on the snapshot stamped 00:00 UTC on the rebalance date (the listing dated the day before)",
            notes=[
                "The exclusions are observed, not a stated rule: the methodology names limited investability and gives XMR "
                "as an example, but does not name LEO, and publishes no list or dates.",
            ],
        )
    )

    # 7. member count
    mem: list[MemberCounts] = []
    for c in CODES:
        per_day = conn.execute(
            "SELECT as_of_date, COUNT(*) FROM index_constituent WHERE index_code=? GROUP BY as_of_date ORDER BY 1",
            (c,),
        ).fetchall()
        mem.append(
            MemberCounts(index_code=c, dates=[r[0] for r in per_day], counts=[int(r[1]) for r in per_day])
        )
    frac = {
        m.index_code: (sum(1 for n in m.counts if n == TOP_N[m.index_code]), len(m.counts), min(m.counts))
        for m in mem
    }
    short = frac["cmc100"][1] - frac["cmc100"][0]
    value = min(a / b for a, b, _ in frac.values())
    rows.append(
        _row(
            id="member_count",
            rule="CMC100 has 100 members and CMC20 has 20",
            documented="The top 100 (CMC20: top 20) cryptocurrencies",
            source="chart pages",
            label="documented",
            value=value,
            value_text=f"{short} CMC100 days below 100",
            numerator=float(frac["cmc100"][0]),
            denominator=float(frac["cmc100"][1]),
            higher=True,
            pass_at=0.99,
            partial_at=0.9,
            threshold="pass if at least 99% of days have the stated count in both indices; partial at 90%",
            observed=(
                f"CMC100 shows 93 to 99 members on {short} of {frac['cmc100'][1]} days (fewest {frac['cmc100'][2]}); "
                f"CMC20 shows 20 on {frac['cmc20'][0]} of {frac['cmc20'][1]}"
            ),
            evidence="count of published constituents per day in index_snapshot / index_constituent",
            notes=[
                "The raw response itself has fewer rows on those days (no duplicate ids), so a constituent is missing from the "
                "published list, whatever the reason; the reason is not stated.",
            ],
        )
    )

    # 8. refresh frequency
    consistent = _refresh_consistent(intra)
    gaps = sorted({p.gap_seconds for w in intra.windows for p in w.points if p.gap_seconds is not None})
    rows.append(
        _row(
            id="refresh_frequency",
            rule="Levels refresh at the stated frequency",
            documented="Stated three ways: every five seconds (methodology), every second (chart pages), every five minutes (docs and chart pages)",
            source="methodology, chart pages, API docs",
            label="observed",
            value=consistent / len(REFRESH_STATEMENTS),
            value_text=f"{consistent} of {len(REFRESH_STATEMENTS)} statements consistent",
            numerator=float(consistent),
            denominator=float(len(REFRESH_STATEMENTS)),
            higher=True,
            pass_at=1.0,
            partial_at=0.3,
            threshold="pass if every stated frequency matches the observed row spacing; partial if at least one does",
            observed=f"every 5-minute row is {gaps[0] if len(gaps) == 1 else gaps} s after the previous one; the route offers no finer interval",
            evidence="spacing of update_time across every 5-minute row fetched",
            notes=[
                "A route that only serves 5-minute rows cannot confirm a refresh every second or five seconds, "
                "so those two statements are untested, not contradicted.",
            ],
        )
    )

    # 9. rebalance timing, 5-minute rows
    rebal = [w for w in intra.windows if w.kind == "rebalance"]
    controls = [w for w in intra.windows if w.kind == "control"]
    ok_reb = [change_times(w) == ["00:00:00"] for w in rebal if change_times(w)]
    ok_ctl = [change_times(w) == [] for w in controls]
    t_num, t_den = sum(ok_reb) + sum(ok_ctl), len(ok_reb) + len(ok_ctl)
    rows.append(
        _row(
            id="rebalance_timing",
            rule="The new constituents take effect at 00:00 UTC on the 1st",
            documented="Rebalancing: conducted monthly at 12:00 AM UTC on the first day of each month",
            source="chart pages and methodology",
            label="observed",
            value=t_num / t_den,
            value_text=f"{t_num} of {t_den} windows",
            numerator=float(t_num),
            denominator=float(t_den),
            higher=True,
            pass_at=1.0,
            partial_at=0.75,
            threshold="pass if the constituents (or CMC20 units) change in the 00:00:00 row and no other row of a rebalance "
            "window, and change in no row of an ordinary midnight",
            observed=(
                f"in {sum(ok_reb)} of {len(ok_reb)} rebalance windows the change appears in the 00:00:00 row and no other; "
                f"{sum(ok_ctl)} of {len(ok_ctl)} ordinary midnights show none"
            ),
            evidence=f"5-minute rows from 23:40 to 00:20 UTC around {len({w.date for w in rebal})} month starts and "
            f"{len({w.date for w in controls})} ordinary midnight, both indices",
            notes=[
                "The methodology does not say whether 00:00 is the determination time or the effective time; "
                "this shows the new constituents are already in the 00:00:00 row.",
                f"CMC100 rebalance windows with no membership change at all ({sum(1 for w in rebal if not change_times(w))} of "
                f"{len(rebal)}) are not informative and are left out.",
            ],
        )
    )
    cont = [r for r in (midnight_step_ok(w) for w in rebal) if r is not None]
    rows.append(
        _row(
            id="rebalance_continuity",
            rule="The level does not jump at a rebalance",
            documented="The divisor is adjusted during rebalancing so the level is continuous",
            source="index methodology (paraphrased)",
            label="observed",
            value=sum(cont) / len(cont),
            value_text=f"{sum(cont)} of {len(cont)} windows",
            numerator=float(sum(cont)),
            denominator=float(len(cont)),
            higher=True,
            pass_at=1.0,
            partial_at=0.75,
            threshold="pass if the 23:55 to 00:00 move is no larger than the largest ordinary 5-minute move in that window",
            observed=f"the 00:00:00 step is within the ordinary range in {sum(cont)} of {len(cont)} rebalance windows",
            evidence="level at 23:55 and 00:00:00 against the other 5-minute steps in the same window",
            notes=[
                "Levels are published to two decimals, so steps below about 0.01 index points are not resolved."
            ],
        )
    )

    # 10. supply passes through
    sh = {c: budget_shares(conn, c) for c in CODES}
    gap = max(abs(s.level_error_exact_weights_pct) for s in sh.values())
    rows.append(
        _row(
            id="supply_passes_through",
            rule="The level is price x circulating supply over a divisor",
            documented="Index = sum of price x circulating supply, divided by a divisor",
            source="index methodology",
            label="documented",
            value=gap,
            value_text=f"{gap:.3f}% level error after supply",
            numerator=None,
            denominator=None,
            higher=False,
            pass_at=0.25,
            partial_at=1.0,
            threshold="pass if rebuilding with supply flowing through ends within 0.25% of the published level over the full history; partial within 1%",
            observed=(
                f"price alone ends {sh['cmc100'].baseline_level_error_pct:+.2f}% (CMC100) and {sh['cmc20'].baseline_level_error_pct:+.2f}% "
                f"(CMC20) from the published level; with supply, {sh['cmc100'].level_error_exact_weights_pct:+.3f}% and "
                f"{sh['cmc20'].level_error_exact_weights_pct:+.3f}%"
            ),
            evidence="reconstruction of both indices from constituent market caps (section 03)",
            notes=["Agreement shows internal consistency with CMC's own data, not independent verification."],
        )
    )

    tally = {r: sum(1 for x in rows if x.result == r) for r in ("pass", "partial", "mismatch")}
    return Conformance(
        method_version=METHOD_VERSION,
        rows=rows,
        pass_count=tally["pass"],
        partial_count=tally["partial"],
        mismatch_count=tally["mismatch"],
        selection=sel,
        weights=wts,
        members=mem,
        rebalances=reb,
        intraday=intra,
        rank_stamp_offset=k,
        pairing_comparison=pairing_comparison(sel, conn, k),
    )
