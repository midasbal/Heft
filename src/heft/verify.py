"""`heft verify`: check the project's claims with no API key.

Offline mode (default) runs every check it can with what is on disk:

  export       the explorer's data files: sha256 against the manifest, schema validation, headline
               numbers recomputed from the exported series, every constituent contribution
               recomputed by hand from its raw inputs, supply events, provenance references
  fixture      the committed real-data excerpt is rebuilt into every derived table and its digest
               compared with the committed one (works from a fresh clone)
  archive      (needs the local archive, which is never committed) every stored body re-hashed,
               every derived table rebuilt from the archive, digests and export files compared
               with the committed manifest

A check that needs something absent is reported as SKIP with the reason, never as a pass.

Keyless mode (`--keyless`) additionally re-fetches the index history and the last 12 months of
constituent prices through CoinMarketCap's public routes (no key), re-derives the decomposition
and shows it beside CMC's published index.
"""

from __future__ import annotations

import gzip
import hashlib
import json
import math
import shutil
import sqlite3
import sys
import tempfile
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any, Literal

import numpy as np
from pydantic import BaseModel, TypeAdapter, ValidationError

from heft import verify_constants as K
from heft.archive import Archive, published_responses_sql, sha256_hex
from heft.client import CMCClient
from heft.config import Paths
from heft.db import connect
from heft.engine.headlines import decompose
from heft.engine.period import link_period
from heft.engine.store import build_derived
from heft.export import archive_digest, derived_digest, export_all
from heft.export_schema import (
    Ablation,
    AblationReference,
    AblationRun,
    Alignment,
    Boundaries,
    BoundaryBand,
    BoundaryDate,
    BoundaryMiss,
    BoundarySet,
    Budget,
    Conformance,
    DayAttribution,
    Decomposition,
    EventRef,
    Fingerprint,
    Headlines,
    IndexAttribution,
    IndexSeries,
    IntradayWindow,
    Manifest,
    Provenance,
    Rebalances,
    Replica,
    Rounding,
    RoundingMeasures,
    SupplyEventRow,
    SupplyEvents,
    UnseenData,
)
from heft.fingerprint import (
    ArchiveError,
    asset_labels,
    compute_fingerprint,
    overall_hash,
    rebuilt_from_archive,
    render_comparison,
    section_hash,
)
from heft.fingerprint import digest as fingerprint_digest
from heft.ingest import constituent_id_union, ingest_index, ingest_prices
from heft.normalize import normalize_all

REPO = Path(__file__).resolve().parents[2]
FIXTURES = REPO / "tests" / "fixtures"
FIXTURE_PANEL = FIXTURES / "panel_sample.json.gz"
FIXTURE_DIGEST = FIXTURES / "panel_sample.derived.sha256"
CODES = ("cmc100", "cmc20")
EXCLUDED_IDS = {"LEO": 3957, "XMR": 328}  # stated here separately from the engine, on purpose
PRIMARY = "mcap_basis_published"
PRICE = "price_basis_published"

Status = Literal["pass", "fail", "skip"]


@dataclass
class Check:
    name: str
    status: Status
    detail: str = ""
    figures: list[str] = field(default_factory=list)


def _ok(name: str, detail: str, *figures: str) -> Check:
    return Check(name, "pass", detail, list(figures))


def _bad(name: str, detail: str, *figures: str) -> Check:
    return Check(name, "fail", detail, list(figures))


def _skip(name: str, why: str) -> Check:
    return Check(name, "skip", why)


def _close(a: float, b: float, abs_: float = 1e-9, rel: float = 0.0) -> bool:
    return math.isclose(a, b, abs_tol=abs_, rel_tol=rel)


def _known_codes(problems: list[str], what: str, found: list[str]) -> bool:
    unknown = sorted(set(found) - set(CODES))
    if unknown:
        problems.append(f"{what}: unknown index code {', '.join(unknown)}")
    return not unknown


def _lengths(problems: list[str], what: str, want: int, **arrays: list[Any]) -> bool:
    """Parallel arrays must all have `want` entries. A dropped or repeated entry is a problem, not a crash."""
    bad = [f"{n} has {len(v)}" for n, v in arrays.items() if len(v) != want]
    if bad:
        problems.append(f"{what}: expected {want} entries, {', '.join(bad)}")
    return not bad


def _once(problems: list[str], what: str, found: list[Any], want: list[Any] | None = None) -> bool:
    """No key twice and, when the expected keys are known, exactly those."""
    if len(found) != len(set(found)):
        problems.append(f"{what}: an entry is listed twice")
        return False
    if want is not None and sorted(found) != sorted(want):
        problems.append(f"{what}: not the expected set of entries")
        return False
    return True


def _differs(got: float | None, want: float | None, abs_: float, rel: float = 0.0) -> bool:
    """Two values disagree: one is missing and not the other, or they are further apart than rounding."""
    if got is None or want is None:
        return (got is None) != (want is None)
    return not _close(got, want, abs_=abs_, rel=rel)


def _ratio(now: float | None, prev: float | None) -> float | None:
    return None if now is None or prev is None or prev == 0 else now / prev - 1.0


def _series_identities(problems: list[str], code: str, s: IndexSeries) -> None:
    """The series' own arithmetic: published returns from published values, each rebuilt level chained from
    the published return plus its residual, and the cumulative error from the two levels."""
    bad: dict[str, str] = {}
    for i in range(1, len(s.dates)):
        pr = s.published_return[i]
        want = _ratio(s.published_value[i], s.published_value[i - 1])
        if _differs(pr, want, K.TOL_RATIO * (1 + abs(want or 0.0))):
            bad.setdefault("published return", s.dates[i])
        for method, m in s.methods.items():
            lv, before, res = m.level[i], m.level[i - 1], m.residual[i]
            if (
                lv is not None
                and before is not None
                and pr is not None
                and res is not None
                and _differs(lv / before - 1.0, pr + res, K.TOL_RATIO * (1 + abs(pr)))
            ):
                bad.setdefault(f"{method} level chain", s.dates[i])
            pub = s.published_value[i]
            if (
                lv is not None
                and pub is not None
                and _differs(m.cumulative_level_residual[i], lv / pub - 1.0, K.TOL_RATIO)
            ):
                bad.setdefault(f"{method} cumulative error", s.dates[i])
    problems.extend(
        f"{code} {day}: the {what} does not follow from the other series" for what, day in bad.items()
    )


def _event_matches(ref: EventRef, e: SupplyEventRow) -> bool:
    numbers = ("prior_weight_pct", "supply_change_pct", "modelled_bp", "observed_gap_bp")
    return (ref.symbol, ref.reverses_within_14d) == (e.symbol, e.reverses_within_14d) and not any(
        _differs(getattr(ref, f), getattr(e, f), 1e-9, rel=1e-9) for f in numbers
    )


def _event_key(e: EventRef | SupplyEventRow) -> tuple[str, str, int]:
    return (e.index_code, e.as_of_date, e.asset_id)


def _check_headline_selections(
    problems: list[str],
    headlines: Headlines,
    series: dict[str, IndexSeries],
    ev: SupplyEvents,
    reb: Rebalances,
) -> None:
    """The headline figures that are selections from, or summaries of, other exported files."""
    first, last = series["cmc100"].dates[0], series["cmc100"].dates[-1]
    want_windows = {(c, *w) for c in CODES for w in K.headline_windows(first, last)}
    have = [(d.index_code, d.window, d.start_date, d.end_date) for d in headlines.decompositions]
    if len(have) != len(set(have)) or set(have) != want_windows:
        problems.append("the decompositions are not the expected windows of both indices")
    for d in headlines.decompositions:
        s = series[d.index_code]
        v0 = s.published_value[s.dates.index(d.start_date)]
        v1 = s.published_value[s.dates.index(d.end_date)]
        if _differs(d.start_value, v0, 0.0, K.TOL_SAME_VALUE_REL + 1e-9) or _differs(
            d.end_value, v1, 0.0, 1e-9
        ):
            problems.append(f"{d.index_code} {d.window}: start or end value differs from the series")
        end_level = d.start_value * (1.0 + d.price_only_return_pct / 100.0)
        if _differs(d.price_only_end_level, end_level, K.TOL_HEADLINE):
            problems.append(f"{d.index_code} {d.window}: price-only end level does not follow")

    for r in headlines.reconciliation:
        s = series[r.index_code]
        m = s.methods[PRIMARY]
        err = np.abs(np.array([v for v in m.residual[1:] if v is not None]))
        cum = [v for v in m.cumulative_level_residual[1:] if v is not None]
        for field_name, want in (
            ("days", float(len(err))),
            ("median_abs_daily_error_pp", 100 * float(np.median(err))),
            ("p95_abs_daily_error_pp", 100 * float(np.percentile(err, 95))),
            ("max_abs_daily_error_pp", 100 * float(np.max(err))),
            ("cumulative_level_residual_min_pct", 100 * min(cum)),
            ("cumulative_level_residual_max_pct", 100 * max(cum)),
        ):
            if _differs(float(getattr(r, field_name)), want, K.TOL_HEADLINE):
                problems.append(f"{r.index_code} {field_name} does not recompute from the series")

    _once(problems, "supply contribution", [t.index_code for t in headlines.supply_tailwind], list(CODES))
    for t in headlines.supply_tailwind:
        s = series[t.index_code]
        # what supply adds each day: the rebuild with circulating supply less the rebuild on price alone
        effect = [
            a - b
            for a, b in zip(s.methods[PRIMARY].residual, s.methods[PRICE].residual, strict=True)
            if a is not None and b is not None
        ]
        mean = sum(effect) / len(effect)
        if _differs(t.mean_daily_bp, 1e4 * mean, K.TOL_HEADLINE) or _differs(
            t.annualised_pct, 100.0 * ((1.0 + mean) ** 365 - 1.0), K.TOL_HEADLINE
        ):
            problems.append(
                f"{t.index_code}: the supply contribution rate does not recompute from the series"
            )

    events = {_event_key(e): e for e in ev.events}
    if [list(_event_key(f)) for f in headlines.featured_events] != K.FEATURED_EVENTS:
        problems.append("the featured events are not the ones the verifier expects")
    largest = sorted((abs(e.modelled_bp) for e in ev.events), reverse=True)[: K.TOP_EVENT_COUNT]
    top = [_event_key(t) for t in headlines.top_supply_events]
    sizes = [abs(t.modelled_bp) for t in headlines.top_supply_events]
    if (
        len(set(top)) != len(top)
        or len(sizes) != len(largest)
        or any(_differs(a, b, 1e-9, rel=1e-9) for a, b in zip(sizes, largest, strict=False))
    ):
        problems.append("the top supply events are not the largest ones listed, in order")
    for ref in (*headlines.featured_events, *headlines.top_supply_events):
        e = events.get(_event_key(ref))
        if e is None or not _event_matches(ref, e):
            problems.append(
                f"headline event {ref.index_code} {ref.as_of_date} #{ref.asset_id}: not as listed"
            )

    _once(problems, "event summaries", [x.index_code for x in headlines.event_summaries], list(CODES))
    for x in headlines.event_summaries:
        mine = [e for e in ev.events if e.index_code == x.index_code]
        per: dict[int, tuple[int, float, str]] = {}
        for e in mine:
            n, total, _ = per.get(e.asset_id, (0, 0.0, ""))
            per[e.asset_id] = (n + 1, total + abs(e.modelled_bp), e.symbol or str(e.asset_id))
        ranked = sorted(per.values(), key=lambda g: (-g[0], -g[1]))[: K.SUMMARY_ASSETS]
        if (x.days, x.reversing) != (
            len({e.as_of_date for e in mine}),
            sum(e.reverses_within_14d for e in mine),
        ):
            problems.append(f"{x.index_code}: event days or reversals do not recompute from the events")
        if len(x.by_asset) != len(ranked) or any(
            len(row) != 3 or row[0] != g[2] or row[1] != g[0] or _differs(float(row[2]), g[1], K.TOL_HEADLINE)
            for row, g in zip(x.by_asset, ranked, strict=False)
        ):
            problems.append(f"{x.index_code}: the most frequent names do not recompute from the events")

    _once(problems, "rebalance headlines", [h.index_code for h in headlines.rebalance], list(CODES))
    for h in headlines.rebalance:
        monthly = [e for e in reb.events if e.index_code == h.index_code and e.kind == "monthly"]
        sizes_bp = [abs(e.effect_bp) for e in monthly if e.effect_bp is not None]
        turnover = [e.turnover_weight_pct for e in monthly if e.turnover_weight_pct is not None]
        worst = max((e for e in monthly if e.effect_bp is not None), key=lambda e: abs(e.effect_bp or 0.0))
        if (
            h.monthly_rebalances != len(monthly)
            or h.max_effect_date != worst.effective_date
            or any(
                _differs(got, want, K.TOL_HEADLINE)
                for got, want in (
                    (h.mean_abs_effect_bp, sum(sizes_bp) / len(sizes_bp)),
                    (h.median_abs_effect_bp, float(np.median(sizes_bp))),
                    (h.max_abs_effect_bp, max(sizes_bp)),
                    (h.mean_turnover_weight_pct, sum(turnover) / len(turnover)),
                )
            )
        ):
            problems.append(f"{h.index_code}: the rebalance summary does not recompute from rebalances.json")


def _check_rebalance_file(
    problems: list[str],
    reb: Rebalances,
    series: dict[str, IndexSeries],
    attribution: dict[str, IndexAttribution],
    members: dict[str, dict[str, int]],
) -> None:
    """Each membership change against the member counts and the attribution file's lists. A day's members are
    listed under the NEXT day (the weights its return started from)."""
    threshold = K.ATTRIBUTION_WEIGHT_THRESHOLD_PCT
    _once(problems, "rebalance events", [(e.index_code, e.effective_date) for e in reb.events])
    by_day = {(e.index_code, e.effective_date): e for e in reb.events}

    def listed(code: str, day: str | None) -> dict[int, float] | None:
        d = attribution[code].days.get(day) if day else None
        if d is None:
            return None
        out = dict(zip(d.asset_id, d.weight, strict=False))
        out.update({u.asset_id: u.weight_pct for u in d.unpriced})
        return out

    for e in reb.events:
        tag = f"{e.index_code} {e.effective_date} rebalance"
        s = series[e.index_code]
        i = s.dates.index(e.effective_date)
        monthly = e.effective_date.endswith("-01")
        if e.kind != ("monthly" if monthly else "intraperiod"):
            problems.append(f"{tag}: the kind does not follow from the date")
        counts = members[e.index_code]
        if (e.n_before, e.n_after) != (counts.get(s.dates[i - 1]), counts.get(e.effective_date)):
            problems.append(f"{tag}: member counts differ from the daily counts")
        entries = [m.asset_id for m in e.entries]
        exits = [m.asset_id for m in e.exits]
        if e.n_after - e.n_before != len(entries) - len(exits) or len(set(entries + exits)) != len(
            entries + exits
        ):
            problems.append(f"{tag}: the names entering and leaving do not account for the member counts")
        before = listed(e.index_code, e.effective_date)
        after = listed(e.index_code, s.dates[i + 1] if i + 1 < len(s.dates) else None)
        for side, movers, own, other in (
            ("entry", e.entries, after, before),
            ("exit", e.exits, before, after),
        ):
            if any(a.weight_pct < b.weight_pct for a, b in zip(movers, movers[1:], strict=False)):
                problems.append(f"{tag}: {side} weights are not largest first")
            for m in movers:
                if own is not None and m.asset_id in own:
                    if _differs(m.weight_pct, own[m.asset_id], 0.0, K.TOL_SAME_VALUE_REL):
                        problems.append(
                            f"{tag}: the {side} weight of #{m.asset_id} differs from that day's list"
                        )
                elif own is not None and not m.weight_pct < threshold:
                    problems.append(
                        f"{tag}: {side} #{m.asset_id} is not listed, so its weight must be under {threshold}%"
                    )
                if other is not None and m.asset_id in other:
                    problems.append(
                        f"{tag}: {side} #{m.asset_id} is also a member on the other side of the change"
                    )
        has = (e.effect_bp is not None, e.turnover_weight_pct is not None, e.max_abs_gap_bp is not None)
        if has != (monthly, monthly, monthly):
            problems.append(f"{tag}: effect and turnover belong to monthly rebalances only")
        if e.turnover_weight_pct is not None and _differs(
            e.turnover_weight_pct, sum(m.weight_pct for m in e.exits), K.TOL_WEIGHT_SUM
        ):
            problems.append(f"{tag}: turnover is not the sum of the weights leaving")
    # where both days' memberships are listed in full (nobody pooled), the change is exactly what is stated
    for code in CODES:
        dates = series[code].dates
        for i in range(1, len(dates) - 1):
            a, b = attribution[code].days.get(dates[i]), attribution[code].days.get(dates[i + 1])
            if a is None or b is None or a.tail.n or b.tail.n:
                continue
            was = set(listed(code, dates[i]) or {})
            now = set(listed(code, dates[i + 1]) or {})
            ev = by_day.get((code, dates[i]))
            stated = (
                ({m.asset_id for m in ev.entries}, {m.asset_id for m in ev.exits}) if ev else (set(), set())
            )
            if (now - was, was - now) != stated:
                problems.append(f"{code} {dates[i]}: the membership change differs from the rebalance listed")


def _check_attribution_inputs(problems: list[str], code: str, a: IndexAttribution, s: IndexSeries) -> None:
    """The raw inputs behind each constituent: consistent with each other, from one day to the next, with the
    components worked out from them, and with the series."""
    pos = {d: i for i, d in enumerate(s.dates)}
    last: dict[tuple[int, str], tuple[str, float | None]] = {}
    for day, d in sorted(a.days.items()):
        i = pos[day]
        recon = d.reconstructed_return
        if len(set(d.asset_id)) != len(d.asset_id) or any(str(x) not in a.assets for x in d.asset_id):
            problems.append(f"{code} {day}: an asset id is repeated or unknown")
        unpriced = s.unpriced_weight[i]
        if _differs(
            None if unpriced is None else 100 * unpriced,
            sum(u.weight_pct for u in d.unpriced),
            K.TOL_WEIGHT_SUM,
        ):
            problems.append(f"{code} {day}: unpriced weights differ from the series")
        for k, asset in enumerate(d.asset_id):
            where = f"{code} {day} #{asset}"
            for what, stored, now, prev in (
                ("price return", d.price_return[k], d.price_now[k], d.price_prev[k]),
                ("supply change", d.supply_change[k], d.supply_now[k], d.supply_prev[k]),
            ):
                want = _ratio(now, prev)
                if _differs(stored, want, K.TOL_RATIO * (1 + abs(want or 0.0))):
                    problems.append(f"{where}: the {what} does not follow from its two values")
            for when, cap, price, supply in (
                ("now", d.mcap_now[k], d.price_now[k], d.supply_now[k]),
                ("before", d.mcap_prev[k], d.price_prev[k], d.supply_prev[k]),
            ):
                if (
                    cap is not None
                    and price is not None
                    and supply is not None
                    and _differs(cap, price * supply, 0.0, K.TOL_MARKET_CAP_REL)
                ):
                    problems.append(f"{where}: market cap is not price x supply {when}")
            for kind, prev, now in (
                ("price", d.price_prev[k], d.price_now[k]),
                ("supply", d.supply_prev[k], d.supply_now[k]),
                ("market cap", d.mcap_prev[k], d.mcap_now[k]),
            ):
                held = last.get((asset, kind))
                if held and held[0] == s.dates[i - 1] and _differs(prev, held[1], 0.0, K.TOL_SAME_VALUE_REL):
                    problems.append(f"{where}: the {kind} before differs from the day before's {kind}")
                last[(asset, kind)] = (day, now)
            w = d.weight[k] / 100.0
            pr, pc = d.price_return[k], d.price_component[k]
            if _differs(pc, None if pr is None else w * pr, K.TOL_PRODUCT):
                problems.append(f"{where}: the price component is not weight x price return")
            if _differs(d.supply_component[k], None if pc is None else d.contribution[k] - pc, K.TOL_PRODUCT):
                problems.append(f"{where}: the supply component is not contribution less price")
            growth = _ratio(d.mcap_now[k], d.mcap_prev[k])
            if (
                growth is not None
                and recon is not None
                and _differs(d.relative[k], w * (growth - recon), K.TOL_PRODUCT)
            ):
                problems.append(f"{where}: the relative contribution does not recompute")


def _check_event_rows(
    problems: list[str],
    ev: SupplyEvents,
    series: dict[str, IndexSeries],
    attribution: dict[str, IndexAttribution],
) -> None:
    """Each supply event against the series and the attribution inputs, with its 14-day reversal worked out
    again from the exported supplies."""
    if ev.reversal_days != K.SUPPLY_REVERSAL_DAYS:
        problems.append(
            f"the stored reversal window is {ev.reversal_days} days, not {K.SUPPLY_REVERSAL_DAYS}"
        )
    threshold = K.SUPPLY_EVENT_THRESHOLD_BP
    positions = {c: {d: i for i, d in enumerate(series[c].dates)} for c in CODES}
    supply: dict[tuple[int, str], float] = {}  # (asset, date) -> circulating supply, wherever it is exported
    for c in CODES:
        for day, d in attribution[c].days.items():
            before = series[c].dates[positions[c][day] - 1]
            for k, asset in enumerate(d.asset_id):
                for date_, value in ((day, d.supply_now[k]), (before, d.supply_prev[k])):
                    if value is not None:
                        supply[(asset, date_)] = value
    keys = [_event_key(e) for e in ev.events]
    _once(problems, "supply events", keys)
    same_day: dict[tuple[str, str], int] = {}
    for e in ev.events:
        same_day[(e.index_code, e.as_of_date)] = same_day.get((e.index_code, e.as_of_date), 0) + 1
    for e in ev.events:
        tag = f"event {e.index_code} {e.as_of_date} #{e.asset_id}"
        s = series[e.index_code]
        i = positions[e.index_code][e.as_of_date]
        for what, stored, method in (
            ("observed gap", e.observed_gap_bp, PRICE),
            ("residual", e.residual_bp, PRIMARY),
        ):
            res = s.methods[method].residual[i]
            if _differs(stored, None if res is None else -1e4 * res, K.TOL_HEADLINE):
                problems.append(f"{tag}: the {what} does not follow from the series")
        if e.events_same_day != same_day[(e.index_code, e.as_of_date)]:
            problems.append(f"{tag}: the same-day count does not recompute")
        on_day = attribution[e.index_code].days.get(e.as_of_date)
        if on_day is not None and e.asset_id in on_day.asset_id:
            k = on_day.asset_id.index(e.asset_id)
            change = on_day.supply_change[k]
            if _differs(e.prior_weight_pct, on_day.weight[k], 0.0, 1e-9) or _differs(
                e.supply_change_pct, None if change is None else 100 * change, 1e-7, rel=1e-9
            ):
                problems.append(f"{tag}: weight or supply change differs from the attribution inputs")
        elif not e.prior_weight_pct < K.ATTRIBUTION_WEIGHT_THRESHOLD_PCT:
            problems.append(
                f"{tag}: the name is not listed that day, so its weight must be under the threshold"
            )
        if e.reverses_within_14d != (e.reversal_date is not None):
            problems.append(f"{tag}: the reversal flag and date disagree")
        base = supply.get((e.asset_id, s.dates[i - 1]))
        if not base:
            continue
        limit = K.SUPPLY_REVERSAL_TOLERANCE * abs(e.supply_change_pct / 100.0)
        window = s.dates[i + 1 : i + K.SUPPLY_REVERSAL_DAYS + 1]
        if e.reversal_date is not None and e.reversal_date not in window:
            problems.append(f"{tag}: the reversal date is outside the window")
        for day in window:
            now = supply.get((e.asset_id, day))
            off = None if now is None or now <= 0 else abs(now / base - 1.0)
            if day == e.reversal_date:
                if off is not None and off > limit + K.TOL_REVERSAL:
                    problems.append(f"{tag}: supply is not back on the stated reversal date")
                break
            if off is not None and off <= limit - K.TOL_REVERSAL:
                problems.append(f"{tag}: supply is already back on {day}, so the stored reversal is wrong")
                break
    for c in CODES:  # no listed name-day over the threshold may be missing from the events
        for day, d in attribution[c].days.items():
            for k, asset in enumerate(d.asset_id):
                change = d.supply_change[k]
                if change is None or d.mcap_prev[k] is None:
                    continue
                if abs(1e4 * d.weight[k] / 100.0 * change) >= threshold + 1e-6 and (c, day, asset) not in set(
                    keys
                ):
                    problems.append(f"event {c} {day} #{asset}: over the threshold but not listed")


# ---- the export ----------------------------------------------------------------------------------


def default_export_dir(paths: Paths) -> Path | None:
    """The engine's local export if it exists, else the copy committed with the explorer."""
    for candidate in (paths.root / "export", REPO / "web" / "public" / "data"):
        if (candidate / "manifest.json").exists():
            return candidate
    return None


def _model_for(name: str) -> type[BaseModel]:
    if name == "headlines.json":
        return Headlines
    if name.startswith("series/"):
        return IndexSeries
    if name.startswith("attribution/"):
        return IndexAttribution
    if name == "supply_events.json":
        return SupplyEvents
    if name == "rebalances.json":
        return Rebalances
    if name == "provenance.json":
        return Provenance
    if name == "alignment.json":
        return Alignment
    if name == "ablation.json":
        return Ablation
    if name == "fingerprint.json":
        return Fingerprint
    if name == "replica.json":
        return Replica
    if name == "conformance.json":
        return Conformance
    if name == "boundaries.json":
        return Boundaries
    if name == "rounding.json":
        return Rounding
    if name == "unseen.json":
        return UnseenData
    if name == "budget.json":
        return Budget
    raise KeyError(name)


def check_export_files(export: Path) -> Check:
    name = "export files"
    try:
        manifest = Manifest.model_validate_json((export / "manifest.json").read_text())
    except (OSError, ValidationError) as exc:
        return _bad(name, f"manifest.json unreadable: {exc}")
    problems: list[str] = []
    total = 0
    for fname, entry in sorted(manifest.files.items()):
        path = export / fname
        if not path.exists():
            problems.append(f"{fname}: missing")
            continue
        data = path.read_bytes()
        total += len(data)
        if hashlib.sha256(data).hexdigest() != entry.sha256 or len(data) != entry.bytes:
            problems.append(f"{fname}: does not match the manifest sha256")
        try:
            TypeAdapter(_model_for(fname)).validate_json(data)
        except ValidationError as exc:
            problems.append(f"{fname}: fails schema validation ({exc.error_count()} errors)")
    if problems:
        return _bad(name, "; ".join(problems))
    return _ok(
        name,
        f"{len(manifest.files)} files, {total / 1e6:.1f} MB: every sha256 matches the manifest and "
        "every file validates against the schema",
        f"method {manifest.method_version}, {manifest.date_range[0]} to {manifest.date_range[1]}, "
        f"{manifest.days} days",
    )


def _load(export: Path, name: str, model: type[BaseModel]) -> Any:
    return model.model_validate_json((export / name).read_text())


def check_headlines(export: Path) -> Check:
    """Recompute every headline number from the exported series alone."""
    name = "headline numbers"
    headlines: Headlines = _load(export, "headlines.json", Headlines)
    series = {c: _load(export, f"series/{c}.json", IndexSeries) for c in CODES}
    ev: SupplyEvents = _load(export, "supply_events.json", SupplyEvents)
    reb: Rebalances = _load(export, "rebalances.json", Rebalances)
    problems: list[str] = []
    lines: list[str] = []
    for c, s in series.items():
        for method, m in s.methods.items():
            _lengths(problems, f"{c} {method}", len(s.dates), level=m.level, residual=m.residual)
        _lengths(
            problems,
            c,
            len(s.dates),
            published_value=s.published_value,
            published_return=s.published_return,
            unpriced_weight=s.unpriced_weight,
            n_members=s.n_members,
        )
    _once(problems, "reconciliation", [r.index_code for r in headlines.reconciliation], list(CODES))
    for what, listed in (
        ("decompositions", headlines.decompositions),
        ("reconciliation", headlines.reconciliation),
        ("supply contribution", headlines.supply_tailwind),
        ("event summaries", headlines.event_summaries),
        ("rebalance headlines", headlines.rebalance),
    ):
        _known_codes(problems, what, [x.index_code for x in listed])
    if problems:  # the rest assumes the structure is sound
        return _bad(name, f"{len(problems)} problems, first: {problems[0]}")
    for c, s in series.items():
        _series_identities(problems, c, s)

    def level(s: IndexSeries, method: str, i: int) -> float:
        v = s.methods[method].level[i]
        assert v is not None
        return v

    for d in headlines.decompositions:
        s = series[d.index_code]
        i0, i1 = s.dates.index(d.start_date), s.dates.index(d.end_date)
        pub_v = s.published_value
        assert pub_v[i0] is not None and pub_v[i1] is not None
        published = 100 * (pub_v[i1] / pub_v[i0] - 1)
        price = 100 * (level(s, PRICE, i1) / level(s, PRICE, i0) - 1)
        plus = 100 * (level(s, PRIMARY, i1) / level(s, PRIMARY, i0) - 1)
        expect = {
            "published_return_pct": published,
            "price_only_return_pct": price,
            "supply_points": plus - price,
            "residual_points": published - price - (plus - price),
        }
        for field_name, want in expect.items():
            got = getattr(d, field_name)
            if not _close(got, want, abs_=1e-6):
                problems.append(f"{d.index_code} {d.window} {field_name}: {got:.6f} vs {want:.6f}")
        if d.window in ("full", "last_12m"):
            lines.append(_decomposition_line(d))
    for r in headlines.reconciliation:
        s = series[r.index_code]
        m = s.methods[PRIMARY]
        # returns and residuals are paired day by day: a gap in one and not the other would shift every pair
        if [v is None for v in s.published_return] != [v is None for v in m.residual]:
            problems.append(f"{r.index_code}: published returns and residuals are missing on different days")
            continue
        resid = np.array([v for v in m.residual if v is not None])
        pub = np.array([v for v in s.published_return if v is not None])
        rec = pub + resid
        want = {
            "mean_abs_daily_error_pp": 100 * float(np.mean(np.abs(resid))),
            "correlation": float(np.corrcoef(rec, pub)[0, 1]),
            "final_level_error_pct": 100 * float(m.cumulative_level_residual[-1] or 0.0),
            "price_only_final_level_error_pct": 100
            * float(s.methods[PRICE].cumulative_level_residual[-1] or 0.0),
        }
        for field_name, w in want.items():
            if not _close(getattr(r, field_name), w, abs_=1e-6):
                problems.append(f"{r.index_code} {field_name}: {getattr(r, field_name):.6f} vs {w:.6f}")
        lines.append(
            f"{r.index_code.upper()} rebuilt level ends {r.final_level_error_pct:+.3f}% from the "
            f"published one (price-only {r.price_only_final_level_error_pct:+.2f}%); mean daily error "
            f"{r.mean_abs_daily_error_pp:.4f} pp over {r.days} days, correlation {r.correlation:.4f}"
        )
    _check_headline_selections(problems, headlines, series, ev, reb)
    if problems:
        return _bad(name, "; ".join(problems[:6]), *lines)
    return _ok(
        name,
        "decompositions, accuracy figures, the supply contribution rate, the event selections and summaries "
        "and the rebalance summaries in headlines.json recomputed from the exported series, events and "
        "rebalances",
        *lines,
        "limit: each rebalance's own effect (effect_bp, max_abs_gap_bp) needs the archive",
    )


def _decomposition_line(d: Decomposition) -> str:
    return (
        f"{d.index_code.upper()} {d.window.replace('_', ' ')} ({d.start_date} to {d.end_date}): "
        f"published {d.published_return_pct:+.2f}% = price {d.price_only_return_pct:+.2f}% "
        f"+ supply {d.supply_points:+.2f} pts + open residual {d.residual_points:+.2f} pts"
    )


def _tail_members(s: IndexSeries, i: int, d: DayAttribution) -> int:
    """Names pooled in a day's tail: the members behind that day's weights, less those listed one by one."""
    members = s.n_members[i]
    assert members is not None
    return members - len(d.asset_id) - len(d.unpriced)


def check_attribution(export: Path) -> Check:
    """Recompute every constituent's contribution by hand from its raw inputs."""
    name = "attribution by hand"
    problems: list[str] = []
    rows = days = 0
    for code in CODES:
        a: IndexAttribution = _load(export, f"attribution/{code}.json", IndexAttribution)
        s: IndexSeries = _load(export, f"series/{code}.json", IndexSeries)
        pos = {d: i for i, d in enumerate(s.dates)}
        lv = s.methods[PRIMARY].level
        threshold = K.ATTRIBUTION_WEIGHT_THRESHOLD_PCT
        if a.weight_threshold_pct != threshold:
            problems.append(
                f"{code}: the stored weight threshold is {a.weight_threshold_pct}, not {threshold}"
            )
        for day, d in a.days.items():
            days += 1
            whole = _lengths(
                problems,
                f"{code} {day}",
                len(d.asset_id),
                weight=d.weight,
                contribution=d.contribution,
                relative=d.relative,
                price_component=d.price_component,
                supply_component=d.supply_component,
                mcap_now=d.mcap_now,
                mcap_prev=d.mcap_prev,
                price_now=d.price_now,
                price_prev=d.price_prev,
                price_return=d.price_return,
                supply_change=d.supply_change,
                supply_now=d.supply_now,
                supply_prev=d.supply_prev,
            )
            if (
                not whole
            ):  # arrays that do not line up cannot be walked: reported, and nothing is built on them
                return _bad(name, f"{len(problems)} problems, first: {problems[0]}")
            # the pooled tail is recomputed, never taken on trust: it is a bound in another check
            want_n = _tail_members(s, pos[day], d)
            if d.tail.n != want_n:
                problems.append(
                    f"{code} {day}: the tail says {d.tail.n} names, the member count gives {want_n}"
                )
            if any(w < threshold for w in d.weight) or d.tail.weight > want_n * threshold + 1e-9:
                problems.append(f"{code} {day}: weights do not respect the {threshold}% display threshold")
            rec = d.reconstructed_return
            if rec is None:
                problems.append(f"{code} {day}: no reconstructed return")
                continue
            if not _close(sum(d.contribution) + d.tail.contribution, rec, abs_=1e-9):
                problems.append(f"{code} {day}: contributions do not sum to the rebuilt return")
            i = pos[day]
            lo, hi = lv[i - 1], lv[i]
            if lo is None or hi is None or not _close(hi / lo - 1, rec, abs_=1e-8):
                problems.append(f"{code} {day}: rebuilt return differs from the series level")
            weight_sum = sum(d.weight) + d.tail.weight
            if not _close(sum(d.relative) + d.tail.relative, rec * (1 - weight_sum / 100), abs_=1e-9):
                problems.append(f"{code} {day}: relative contributions break their identity")
            for k, w in enumerate(d.weight):
                rows += 1
                m0, m1 = d.mcap_prev[k], d.mcap_now[k]
                if m0 is None or m1 is None:
                    problems.append(f"{code} {day}: constituent {d.asset_id[k]} lacks market caps")
                    continue
                want = w / 100.0 * (m1 / m0 - 1.0)
                if not _close(d.contribution[k], want, abs_=1e-9, rel=1e-6):
                    problems.append(f"{code} {day} #{d.asset_id[k]}: contribution differs by hand")
                p, sp = d.price_component[k], d.supply_component[k]
                if p is not None and sp is not None and not _close(p + sp, d.contribution[k], 1e-9):
                    problems.append(f"{code} {day} #{d.asset_id[k]}: price + supply != contribution")
    for code in CODES:
        _check_attribution_inputs(
            problems,
            code,
            _load(export, f"attribution/{code}.json", IndexAttribution),
            _load(export, f"series/{code}.json", IndexSeries),
        )
    if problems:
        return _bad(name, f"{len(problems)} problems, first: {problems[0]}")
    return _ok(
        name,
        f"{rows:,} constituent-days over {days:,} index-days recomputed from their raw market caps; their "
        "prices and supplies agree with those caps, with their returns and from one day to the next",
        "contribution = weight x (market cap now / market cap before - 1); contributions sum to the "
        "rebuilt return; relative contributions sum to about zero; price + supply = contribution",
    )


# ---- rounding limits (checked as part of the error budget) ------------------------------------------------


def _two_decimals(x: float) -> bool:
    return abs(x - round(x, K.ROUNDING_DECIMALS)) <= 1e-9


def _rounding_measures(
    name: str,
    residual: np.ndarray,
    weight_part: np.ndarray,
    level_part: np.ndarray,
    variance: np.ndarray,
) -> dict[str, Any]:
    bound, size, n = weight_part + level_part, np.abs(residual), len(residual)
    mean_square, typical_square = float(np.mean(residual**2)), float(np.mean(variance))
    median_sigma, median_size = float(np.median(np.sqrt(variance))), float(np.median(size))
    rms_share = min(1.0, typical_square / mean_square)
    robust_share = min(1.0, (K.ROUNDING_NORMAL_MEDIAN * median_sigma / median_size) ** 2)
    share, within = max(rms_share, robust_share), int((size <= bound).sum())
    if share >= K.ROUNDING_EXPLAINS_SHARE and within / n >= K.ROUNDING_EXPLAINS_WITHIN:
        grade = "explains"
    else:
        grade = "partly" if share >= K.ROUNDING_PARTLY_SHARE else "does_not"
    return {
        "name": name,
        "days": n,
        "within": within,
        "outside": n - within,
        "rms_residual_bp": 1e4 * mean_square**0.5,
        "rms_typical_bp": 1e4 * typical_square**0.5,
        "rms_share": rms_share,
        "median_abs_residual_bp": 1e4 * median_size,
        "median_typical_bp": 1e4 * median_sigma,
        "robust_share": robust_share,
        "share": share,
        "guaranteed_unexplained": float(np.maximum(0, size - bound).sum() / size.sum()),
        "rms_left_bp": 1e4 * max(0.0, mean_square - typical_square) ** 0.5,
        "bound_min_bp": 1e4 * float(bound.min()),
        "bound_median_bp": 1e4 * float(np.median(bound)),
        "bound_max_bp": 1e4 * float(bound.max()),
        "level_bound_median_bp": 1e4 * float(np.median(level_part)),
        "weight_bound_median_bp": 1e4 * float(np.median(weight_part)),
        "lag1_residual": float(np.corrcoef(residual[:-1], residual[1:])[0, 1]) if n > 2 else None,
        "verdict": grade,
    }


def _measures_differ(stored: RoundingMeasures, own: dict[str, Any]) -> list[str]:
    held = stored.model_dump()
    out = []
    for key, want in own.items():
        got = held[key]
        if isinstance(want, float) and isinstance(got, float):
            same = _close(got, want, abs_=K.TOL_ROUNDING)
        else:
            same = got == want
        if not same:
            out.append(key)
    return out


def _check_rounding(export: Path, series: dict[str, IndexSeries]) -> tuple[list[str], list[str]]:
    """The rounding bounds, rebuilt from the exported levels, listed constituents and residuals. The pooled
    names' two daily sums can only be constrained. Returns (problems, summary lines)."""
    limits: Rounding = _load(export, "rounding.json", Rounding)
    cf: Conformance = _load(export, "conformance.json", Conformance)
    problems: list[str] = []
    lines: list[str] = []
    half_w = K.ROUNDING_HALF_WEIGHT_PP / 100
    if (
        [limits.method, limits.exact_method] != K.ROUNDING_METHODS
        or limits.half_unit_level != K.ROUNDING_HALF_LEVEL
        or limits.half_unit_weight_pp != K.ROUNDING_HALF_WEIGHT_PP
    ):
        problems.append("rounding: the method or the half units are not the verifier's")
    levels = [v for c in CODES for v in series[c].published_value if v is not None]
    precision = limits.precision
    if (
        precision.decimals != K.ROUNDING_DECIMALS
        or precision.level_values != len(levels)
        or precision.weight_values != sum(sum(m.counts) for m in cf.members)
        or not all(_two_decimals(v) for v in levels)
    ):
        problems.append("rounding: the published precision does not hold for the exported levels and counts")
    if not _once(problems, "rounding indices", [i.index_code for i in limits.indices], list(CODES)):
        return problems, lines
    for ix in limits.indices:
        code, s = ix.index_code, series[ix.index_code]
        tag = f"rounding {code}"
        attribution: IndexAttribution = _load(export, f"attribution/{code}.json", IndexAttribution)
        primary, exact = (s.methods[m].residual for m in K.ROUNDING_METHODS)
        at = [i for i, v in enumerate(primary) if v is not None and i > 0]
        if ix.launch_date != K.LAUNCH_DATES[code]:
            problems.append(f"{tag}: the launch date is not the verifier's")
        if ix.dates != [s.dates[i] for i in at]:
            problems.append(f"{tag}: the days are not the days with a residual")
            continue
        if not _lengths(
            problems,
            tag,
            len(at),
            bound_bp=ix.bound_bp,
            typical_bp=ix.typical_bp,
            tail_sum_abs_growth=ix.tail_sum_abs_growth,
            tail_sum_sq_growth=ix.tail_sum_sq_growth,
        ):
            continue
        weight_part, level_part, weight_var, level_var = (np.zeros(len(at)) for _ in range(4))
        for k, i in enumerate(at):
            day, when = attribution.days[s.dates[i]], s.dates[i]
            if not all(_two_decimals(w) for w in day.weight):
                problems.append(f"{tag} {when}: a listed weight has more than two decimals")
            grown: list[float] = []
            for cap_now, cap_before in zip(day.mcap_now, day.mcap_prev, strict=True):
                assert cap_now is not None and cap_before is not None  # a listed name has both
                grown.append(cap_now / cap_before - 1)
            growth = np.array(grown, dtype=np.float64)
            pooled, total, squares = day.tail.n, ix.tail_sum_abs_growth[k], ix.tail_sum_sq_growth[k]
            # the export lets a reader constrain the two pooled sums, not rebuild their values
            if pooled == 0:
                possible = total == 0 and squares == 0
            else:
                possible = (
                    total >= 0
                    and total**2 / pooled * (1 - 1e-8) - 1e-18 <= squares <= total**2 * (1 + 1e-8) + 1e-18
                    and abs(day.tail.contribution) <= K.ATTRIBUTION_WEIGHT_THRESHOLD_PCT / 100 * total + 1e-12
                )
            if not possible:
                problems.append(f"{tag} {when}: the pooled names' sums cannot be right")
            now, before = s.published_value[i], s.published_value[i - 1]
            assert now is not None and before is not None
            published = now / before - 1
            h = K.ROUNDING_HALF_LEVEL
            level_part[k] = max(
                (now + h) / (before - h) - 1 - published, published - ((now - h) / (before + h) - 1)
            )
            level_var[k] = h**2 / 3 * (1 / before**2 + now**2 / before**4)
            weight_part[k] = half_w * (float(np.abs(growth).sum()) + total)
            weight_var[k] = half_w**2 / 3 * (float((growth**2).sum()) + squares)
        bound, variance = weight_part + level_part, weight_var + level_var
        for what, stored, own in (
            ("worst-case bound", ix.bound_bp, 1e4 * bound),
            ("typical spread", ix.typical_bp, 1e4 * np.sqrt(variance)),
        ):
            off = [d for d, a, b in zip(ix.dates, stored, own, strict=True) if abs(a - b) > K.TOL_ROUNDING]
            if off:
                problems.append(f"{tag} {off[0]}: the {what} does not recompute ({len(off)} days)")
        residual = np.array([primary[i] for i in at], dtype=float)
        stamps = np.array(ix.dates)
        launch = K.LAUNCH_DATES[code]
        subsets = [
            ("all", np.ones(len(at), dtype=bool)),
            ("back_filled", stamps < launch),
            ("live", stamps >= launch),
            ("without_outlier_days", ~np.isin(stamps, K.ROUNDING_OUTLIER_DAYS)),
        ]
        wanted = [(name, mask) for name, mask in subsets if mask.any()]
        if [m.name for m in ix.measures] != [name for name, _ in wanted]:
            problems.append(f"{tag}: the sets of days measured are not the expected ones")
            continue
        for stored_measure, (name, mask) in zip(ix.measures, wanted, strict=True):
            own_measure = _rounding_measures(
                name, residual[mask], weight_part[mask], level_part[mask], variance[mask]
            )
            wrong = _measures_differ(stored_measure, own_measure)
            if wrong:
                problems.append(f"{tag} {name}: {', '.join(wrong)} does not recompute")
        outside = [
            (ix.dates[k], 1e4 * residual[k], 1e4 * bound[k]) for k in np.flatnonzero(np.abs(residual) > bound)
        ]
        if [d.date for d in ix.outside] != [o[0] for o in outside] or any(
            abs(d.residual_bp - o[1]) > K.TOL_ROUNDING or abs(d.bound_bp - o[2]) > K.TOL_ROUNDING
            for d, o in zip(ix.outside, outside, strict=False)
        ):
            problems.append(f"{tag}: the days outside the bound do not recompute")
        both = [k for k, i in enumerate(at) if exact[i] is not None]
        second = _rounding_measures(
            "all",
            np.array([exact[at[k]] for k in both], dtype=float),
            np.zeros(len(both)),
            level_part[both],
            level_var[both],
        )
        wrong = _measures_differ(ix.exact_weights, second)
        if wrong:
            problems.append(f"{tag} computed weights: {', '.join(wrong)} does not recompute")
        if ix.measures:
            m = ix.measures[0]
            words = {
                "explains": "explains it",
                "partly": "partly explains it",
                "does_not": "does not explain it",
            }
            lines.append(
                f"rounding limits, {code.upper()}: rounding {words[m.verdict]}; {m.within} of {m.days} days "
                f"within the worst-case bound; at least {100 * m.guaranteed_unexplained:.0f}% of the summed "
                "absolute residual cannot be rounding"
            )
    return problems, lines


def check_budget(export: Path) -> Check:
    """Recompute the error-budget section (shares, accuracy by regime, divisor) from the export."""
    name = "error budget"
    b: Budget = _load(export, "budget.json", Budget)
    series = {c: _load(export, f"series/{c}.json", IndexSeries) for c in CODES}
    headlines: Headlines = _load(export, "headlines.json", Headlines)
    problems: list[str] = []
    lines: list[str] = []

    def lv(s: IndexSeries, method: str, i: int) -> float:
        v = s.methods[method].level[i]
        assert v is not None
        return v

    whole = _once(problems, "budget shares", [x.index_code for x in b.shares], list(CODES))
    whole &= _once(problems, "budget regimes", [x.index_code for x in b.regimes], list(CODES))
    whole &= _once(problems, "reconciliation", [r.index_code for r in headlines.reconciliation], list(CODES))
    whole &= _lengths(problems, "divisor", len(b.divisor.dates), divisor=b.divisor.divisor)
    if not whole:
        return _bad(name, f"{len(problems)} problems, first: {problems[0]}")
    for sh in b.shares:
        s = series[sh.index_code]
        n = len(s.dates) - 1
        pub = s.published_value
        assert pub[0] is not None and pub[n] is not None
        l_pub = math.log(pub[n] / pub[0])
        l_price = math.log(lv(s, PRICE, n) / lv(s, PRICE, 0))
        l_plus = math.log(lv(s, PRIMARY, n) / lv(s, PRIMARY, 0))
        l_exact = math.log(lv(s, "mcap_basis_exact", n) / lv(s, "mcap_basis_exact", 0))
        total = l_pub - l_price
        parts = {
            "supply_share": (l_plus - l_price) / total,
            "unpriced+rounding": (l_exact - l_plus) / total,
            "unexplained_share": (l_pub - l_exact) / total,
        }
        got = {
            "supply_share": sh.supply_share,
            "unpriced+rounding": sh.unpriced_share + sh.rounding_share,
            "unexplained_share": sh.unexplained_share,
        }
        for k, want in parts.items():
            if not _close(got[k], want, abs_=1e-6):
                problems.append(f"{sh.index_code} {k}: {got[k]:.6f} vs {want:.6f} from the series")
        total_share = sh.supply_share + sh.unpriced_share + sh.rounding_share + sh.unexplained_share
        if not _close(total_share, 1.0, abs_=1e-9):
            problems.append(f"{sh.index_code}: shares sum to {total_share:.9f}, not 1")
        hl = next(r for r in headlines.reconciliation if r.index_code == sh.index_code)
        if not _close(sh.baseline_level_error_pct, hl.price_only_final_level_error_pct, abs_=1e-6):
            problems.append(f"{sh.index_code}: baseline error differs from headlines.json")
        exact_final = 100 * (s.methods["mcap_basis_exact"].cumulative_level_residual[-1] or 0.0)
        if not _close(sh.level_error_exact_weights_pct, exact_final, abs_=1e-6):
            problems.append(f"{sh.index_code}: exact-weights level error differs from the series")
        lines.append(
            f"{sh.index_code.upper()}: supply growth is {100 * sh.supply_share:.1f}% of the price-only "
            f"drift ({sh.baseline_level_error_pct:+.2f}% level error); after every step "
            f"{sh.level_error_exact_weights_pct:+.3f}%"
        )
    for rg in b.regimes:
        s = series[rg.index_code]
        res = s.methods[PRIMARY].residual
        exported = [None if v is None else 1e4 * v for v in res[1:]]
        if rg.dates != s.dates[1:]:
            problems.append(f"{rg.index_code}: residual dates differ from the series")
            continue
        launch = K.LAUNCH_DATES[rg.index_code]
        if rg.launch_date != launch:
            problems.append(f"{rg.index_code}: the stored launch date is {rg.launch_date}, not {launch}")
        if any(
            a is None or e is None or not _close(a, e, abs_=1e-6)
            for a, e in zip(rg.residual_bp, exported, strict=True)
        ):
            problems.append(f"{rg.index_code}: residual_bp differs from the series residual")
        arr = np.array(rg.residual_bp)
        cut = next(i for i, d in enumerate(rg.dates) if d >= launch)
        for label, seg, stats in (
            ("back-filled", arr[:cut], rg.back_filled),
            ("live", arr[cut:], rg.live),
        ):
            a = np.abs(seg) / 100  # bp -> pp
            for field_name, want in (
                ("days", float(len(a))),
                ("mean_abs_daily_error_pp", float(a.mean())),
                ("median_abs_daily_error_pp", float(np.median(a))),
                ("p95_abs_daily_error_pp", float(np.percentile(a, 95))),
            ):
                if not _close(getattr(stats, field_name), want, abs_=1e-6):
                    problems.append(f"{rg.index_code} {label} {field_name} does not recompute")
        if not _close(
            rg.live_over_backfilled,
            rg.live.mean_abs_daily_error_pp / rg.back_filled.mean_abs_daily_error_pp,
            abs_=1e-9,
        ):
            problems.append(f"{rg.index_code}: live/back-filled ratio does not recompute")
        ac = float(np.corrcoef(arr[:-1], arr[1:])[0, 1])
        if not _close(rg.residual_lag1_autocorrelation, ac, abs_=1e-6):
            problems.append(f"{rg.index_code}: residual autocorrelation does not recompute")
        lines.append(
            f"{rg.index_code.upper()} mean daily error {rg.back_filled.mean_abs_daily_error_pp:.4f} pp "
            f"back-filled ({rg.back_filled.days} days) vs {rg.live.mean_abs_daily_error_pp:.4f} pp live "
            f"({rg.live.days} days); residual lag-1 autocorrelation {rg.residual_lag1_autocorrelation:.2f}"
        )
    d = b.divisor
    _lengths(
        problems,
        "divisor",
        len(d.dates),
        divisor=d.divisor,
        month_start=d.month_start,
        rel_to_month_start_bp=d.rel_to_month_start_bp,
    )
    if [p[0] if len(p) == 2 else None for p in d.month_profile_bp] != K.DIVISOR_PROFILE_DAYS:
        problems.append("divisor: the month profile is not one entry for each of the expected days")
    dv = np.array([np.nan if v is None else v for v in d.divisor])
    first = np.array([x.endswith("-01") for x in d.dates])
    if list(first) != d.month_start:
        problems.append("divisor: month_start flags do not match the dates")
    rel = np.full(len(dv), np.nan)
    anchor = dv[0]
    for i in range(len(dv)):
        if first[i]:
            anchor = dv[i]
        rel[i] = 1e4 * (dv[i] / anchor - 1.0)
    if any(
        e is None or not _close(float(r), e, abs_=1e-6)
        for r, e in zip(rel, d.rel_to_month_start_bp, strict=True)
    ):
        problems.append("divisor: rel_to_month_start_bp does not recompute")
    step = np.diff(np.log(dv))
    f = first[1:]
    for field_name, want in (
        ("mean_daily_change_bp_on_first", 1e4 * step[f].mean()),
        ("mean_daily_change_bp_other_days", 1e4 * step[~f].mean()),
        ("sum_change_pct_on_first", 100 * step[f].sum()),
        ("sum_change_pct_other_days", 100 * step[~f].sum()),
    ):
        if not _close(getattr(d, field_name), float(want), abs_=1e-6):
            problems.append(f"divisor: {field_name} does not recompute")
    for day, profile_bp in d.month_profile_bp:
        expect_bp = float(np.mean([r for r, x in zip(rel, d.dates, strict=True) if int(x[8:10]) == int(day)]))
        if not _close(profile_bp, expect_bp, abs_=1e-6):
            problems.append(f"divisor: month profile day {int(day)} does not recompute")
    lines.append(
        f"CMC20 divisor: {d.mean_daily_change_bp_other_days:+.2f} bp a day inside a month "
        f"({d.sum_change_pct_other_days:+.2f}% in total), {d.mean_daily_change_bp_on_first:+.2f} bp on the "
        f"1st ({d.sum_change_pct_on_first:+.2f}%); units change for "
        f"{100 * d.units_changed_share_on_first:.0f}% of members on the 1st and "
        f"{100 * d.units_changed_share_other_days:.0f}% on other days "
        "(unit shares come from the archive-built tables)"
    )
    rounding_problems, rounding_lines = _check_rounding(export, series)
    problems.extend(rounding_problems)
    lines.extend(rounding_lines)
    if problems:
        return _bad(name, f"{len(problems)} problems, first: {problems[0]}", *lines)
    return _ok(
        name,
        "supply share, accuracy by regime and the CMC20 divisor sawtooth recomputed from budget.json "
        "and the exported series",
        *lines,
    )


# ---- selection boundaries (checked as part of the methodology conformance) --------------------------------


def _boundary_distance(position: int, cutoff: int) -> int:
    return cutoff - position + 1 if position <= cutoff else position - cutoff


def _boundary_pool(direction: str, d: BoundaryDate) -> list[int]:
    """The distances of every name that could have been a miss of this direction at that rebalance."""
    skipped = set(d.not_taken)
    if direction == "replica_only":
        return [
            _boundary_distance(e, d.cutoff_position)
            for e in range(1, d.cutoff_position + 1)
            if e not in skipped
        ]
    below = range(d.cutoff_position + 1, d.eligible + 1)
    return [_boundary_distance(e, d.cutoff_position) for e in [*d.not_taken, *below]]


def _boundary_band(
    w: int, misses: list[BoundaryMiss], dates: dict[str, BoundaryDate]
) -> tuple[int, int, int, float | None, float | None]:
    within = sum(1 for m in misses if m.distance is not None and m.distance <= w)
    chances = []
    for m in misses:
        names = _boundary_pool(m.direction, dates[m.date])
        chances.append(sum(1 for x in names if x <= w) / len(names))
    n = len(misses)
    return w, n, within, within / n if n else None, math.fsum(chances) / n if n else None


def _band_matches(stored: BoundaryBand, own: tuple[int, int, int, float | None, float | None]) -> bool:
    w, n, within, share, chance = own
    if (stored.band, stored.misses, stored.within) != (w, n, within):
        return False
    return all(
        (a is None) == (b is None) and (a is None or b is None or _close(a, b, abs_=K.TOL_RATIO))
        for a, b in ((stored.share, share), (stored.chance_share, chance))
    )


def _boundary_summary_problems(
    tag: str, code: str, s: BoundarySet, dates: dict[str, BoundaryDate], monthly: set[str]
) -> list[str]:
    out: list[str] = []
    got, misses = s.summary, s.misses
    widths = K.BOUNDARY_BANDS[code]
    w = widths[0]
    if len(got.bands) != len(widths) or not all(
        _band_matches(b, _boundary_band(width, misses, dates))
        for b, width in zip(got.bands, widths, strict=False)
    ):
        out.append(f"{tag}: the shares within the bands do not recompute")
    if sorted(got.by_direction) != ["published_only", "replica_only"] or not all(
        _band_matches(b, _boundary_band(w, [m for m in misses if m.direction == d], dates))
        for d, b in got.by_direction.items()
    ):
        out.append(f"{tag}: the shares by direction do not recompute")
    if not _band_matches(
        got.monthly_events, _boundary_band(w, [m for m in misses if m.date in monthly], dates)
    ):
        out.append(f"{tag}: the figures for the dates with a membership change do not recompute")
    ranked = [(m, m.distance) for m in misses if m.distance is not None]
    distances = sorted(d for _m, d in ranked)
    percentiles = []
    for m, mine in ranked:
        names = _boundary_pool(m.direction, dates[m.date])
        percentiles.append((sum(x < mine for x in names) + 0.5 * sum(x == mine for x in names)) / len(names))
    for what, stored, own in (
        ("median distance", got.median_distance, float(np.median(distances)) if distances else None),
        ("median percentile", got.median_percentile, float(np.median(percentiles)) if percentiles else None),
    ):
        if (stored is None) != (own is None) or (
            stored is not None and own is not None and not _close(stored, own, abs_=K.TOL_RATIO)
        ):
            out.append(f"{tag}: the {what} does not recompute")
    if got.unranked != len(misses) - len(ranked) or got.max_distance != (
        distances[-1] if distances else None
    ):
        out.append(f"{tag}: the unranked count or the largest distance does not recompute")
    edges = [(1, w), (w + 1, 2 * w), (2 * w + 1, 5 * w), (5 * w + 1, None)]
    own_bins = [
        (
            f"over {lo - 1}" if hi is None else f"{lo} to {hi}",
            lo,
            hi,
            sum(1 for d in distances if d >= lo and (hi is None or d <= hi)),
        )
        for lo, hi in edges
    ]
    if [(b.label, b.low, b.high, b.count) for b in got.histogram] != own_bins:
        out.append(f"{tag}: the distance histogram does not recompute")
    assets: dict[int, list[bool]] = {}
    for m in misses:
        assets.setdefault(m.asset_id, []).append(m.distance is not None and m.distance <= w)
    top = min(assets, key=lambda a: (-len(assets[a]), a)) if assets else None
    others = [inside for a, flags in assets.items() if a != top for inside in flags]
    if (
        got.distinct_assets,
        got.distinct_assets_all_inside,
        got.most_frequent_asset_id,
        got.without_most_frequent_misses,
        got.without_most_frequent_within,
    ) != (len(assets), sum(all(v) for v in assets.values()), top, len(others), sum(others)):
        out.append(f"{tag}: the figures by distinct asset do not recompute")
    _w, _n, _within, share, chance = _boundary_band(w, misses, dates)
    if share is None or chance is None or share <= chance or share < K.BOUNDARY_PARTLY_SHARE:
        own_verdict = "not_supported"
    else:
        own_verdict = "supported" if share >= K.BOUNDARY_SUPPORTED_SHARE else "partly_supported"
    if got.verdict != own_verdict:
        out.append(f"{tag}: the verdict is {got.verdict} but the figures give {own_verdict}")
    return out


def _check_boundaries(
    export: Path,
    cf: Conformance,
    series: dict[str, IndexSeries],
    reb_file: Rebalances,
) -> tuple[list[str], list[str]]:
    """How far from the cutoff the selection misses sit, held to the other exported files and recomputed.
    Returns (problems, summary lines)."""
    bounds: Boundaries = _load(export, "boundaries.json", Boundaries)
    rp: Replica = _load(export, "replica.json", Replica)
    ablation: Ablation = _load(export, "ablation.json", Ablation)
    alignment: Alignment = _load(export, "alignment.json", Alignment)
    problems: list[str] = []
    lines: list[str] = []
    if (bounds.rank_stamp_offset, bounds.comparison_offset) != (K.RANK_STAMP_OFFSET, K.COMPARISON_OFFSET):
        problems.append("boundaries: the pairing or its comparison pairing is not the verifier's")
    if not _once(
        problems,
        "boundary sets",
        [(s.index_code, s.rule, s.variant) for s in bounds.sets],
        [(c, r, v) for c, r, v in K.BOUNDARY_SETS],
    ):
        return problems, lines
    changed = set(bounds.tag_changed_asset_ids)
    # the ranked listing behind each rebalance, as alignment.json holds it (the top 100 by rank)
    listed_caps = {d.stamp_date: dict(zip(d.asset_id, d.listing_mcap, strict=False)) for d in alignment.dates}
    seen_rank: dict[tuple[str, int], tuple[int | None, float | None]] = {}
    for s in bounds.sets:
        code, size = s.index_code, K.INDEX_SIZE[s.index_code]
        tag = f"boundaries {code} {s.rule} {s.variant}"
        days = series[code].dates
        rebalances = days[:1] + [d for d in days[1:] if d.endswith("-01")]
        if [d.date for d in s.dates] != rebalances:
            problems.append(f"{tag}: the dates are not the index's rebalances")
            continue
        dates = {d.date: d for d in s.dates}
        _once(problems, f"{tag} misses", [(m.date, m.asset_id, m.direction) for m in s.misses])
        if any(
            m.date not in dates or m.direction not in ("published_only", "replica_only") for m in s.misses
        ):
            problems.append(f"{tag}: a miss has an unknown date or direction")
            continue
        _once(
            problems,
            f"{tag} positions",
            [(m.date, m.position) for m in s.misses if m.position is not None],
        )
        members = next(m for m in cf.members if m.index_code == code)
        counts = dict(zip(members.dates, members.counts, strict=False))
        broken = [
            d.date
            for d in s.dates
            if d.n_published != counts.get(d.date)
            or d.not_taken != sorted(set(d.not_taken))
            or any(not 1 <= p < d.cutoff_position for p in d.not_taken)
            or d.cutoff_position != size + len(d.not_taken)
            or not d.cutoff_position <= d.eligible <= K.LISTING_ROWS
        ]
        if broken:
            problems.append(f"{tag} {broken[0]}: the cutoff, eligible or published count does not hold")
            continue
        of_date: dict[str, dict[str, set[int]]] = {
            d: {"published_only": set(), "replica_only": set()} for d in dates
        }
        for m in s.misses:
            of_date[m.date][m.direction].add(m.asset_id)

        if s.rule == "replica":
            variant = next(v for v in rp.variants if (v.index_code, v.variant) == (code, s.variant))
            windows = {w.date: w for w in variant.windows}
            for day, found in of_date.items():
                w_ = windows.get(day)
                if w_ is None or (len(found["published_only"]), len(found["replica_only"])) != (
                    w_.published_n - w_.overlap,
                    w_.basket - w_.overlap,
                ):
                    problems.append(f"{tag} {day}: the miss counts differ from replica.json's overlap")
            unpriced: dict[str, set[int]] = {}
            for g in rp.gaps:
                if g.index_code == code:
                    unpriced.setdefault(g.date, set()).add(g.asset_id)
            if s.variant == "pure":
                index = next(i for i in ablation.indices if i.index_code == code)
                baseline = next(r for r in index.references if r.id == "baseline")
                books = {b.date: b for b in baseline.baskets or []}
                for day, found in of_date.items():
                    book = books.get(day)
                    d = dates[day]
                    if (
                        book is None
                        or len(book.unpriceable) != len(d.not_taken)
                        or book.asset_ids[-1] != d.cutoff_asset_id
                        or not found["replica_only"] <= set(book.asset_ids)
                        or found["published_only"] & set(book.asset_ids)
                    ):
                        problems.append(f"{tag} {day}: differs from the baseline basket in ablation.json")
        else:
            unpriced = {}
            if any(d.not_taken for d in s.dates):
                problems.append(f"{tag}: the audit rule passes over no name")
            later = next(x for x in cf.pairing_comparison.selection if x.index_code == code)
            later_by_date = {x.date: x for x in later.dates}
            chosen = next(x for x in cf.selection if x.index_code == code)
            for sd in chosen.dates:
                mine = {(m.direction, m.asset_id): m for m in s.misses if m.date == sd.date}
                listed = {("replica_only", r.asset_id): r for r in sd.missed} | {
                    ("published_only", r.asset_id): r for r in sd.extra
                }
                if set(mine) != set(listed) or any(
                    (mine[k].listing_rank, mine[k].symbol) != (r.rank, r.symbol) for k, r in listed.items()
                ):
                    problems.append(f"{tag} {sd.date}: the misses differ from conformance.json's lists")
                    continue
                after = later_by_date.get(sd.date)
                if after is None:
                    continue
                still = {("replica_only", r.asset_id) for r in after.missed} | {
                    ("published_only", r.asset_id) for r in after.extra
                }
                if any(m.also_a_miss_a_day_later != (k in still) for k, m in mine.items()):
                    problems.append(f"{tag} {sd.date}: the day-later flag differs from the comparison")

        for m in s.misses:
            d = dates[m.date]
            where = f"{tag} {m.date} asset {m.asset_id}"
            taken_side = m.direction == "replica_only"
            if m.position is not None:
                above = m.position <= d.cutoff_position and m.position not in d.not_taken
                if (
                    not 1 <= m.position <= d.eligible
                    or m.listing_rank is None
                    or m.position > m.listing_rank
                    or m.listing_rank > K.LISTING_ROWS
                    or above != taken_side
                ):
                    problems.append(f"{where}: the position does not fit its direction, rank or cutoff")
            elif taken_side:
                problems.append(f"{where}: a name the rule takes has no position")
            own = None if m.position is None else _boundary_distance(m.position, d.cutoff_position)
            if m.distance != own or m.inside != (own is not None and own <= K.BOUNDARY_BANDS[code][0]):
                problems.append(f"{where}: the distance or the inside flag does not recompute")
            ratio = (
                None
                if m.market_cap is None or not d.cutoff_market_cap
                else m.market_cap / d.cutoff_market_cap
            )
            if (m.cap_ratio is None) != (ratio is None) or (
                m.cap_ratio is not None
                and ratio is not None
                and not _close(m.cap_ratio, ratio, abs_=0, rel=K.TOL_MARKET_CAP_REL)
            ):
                problems.append(f"{where}: the market-cap ratio does not recompute")
            if m.position is None:
                reasons = {"listing_gap" if m.listing_rank is None else "excluded_tag"}
            elif (not taken_side and m.asset_id in unpriced.get(m.date, set())) or (
                taken_side and bool(unpriced.get(m.date)) and m.position > size
            ):
                reasons = {"no_market_cap"}
            elif m.asset_id in changed:
                reasons = {"tag_change"}
            elif taken_side and d.n_published < size:
                reasons = {"short_published_basket"}
            elif taken_side and m.asset_id in K.OBSERVED_EXCLUDED_IDS[code]:
                reasons = {"observed_exclusion"}
            else:
                reasons = {"unexplained"}
            if m.reason not in reasons:
                problems.append(f"{where}: the reason {m.reason} does not follow from the files")
            if s.variant == "observed" and taken_side and m.asset_id in K.OBSERVED_EXCLUDED_IDS[code]:
                problems.append(f"{where}: the observed variant cannot take a name it removes")
        # one listing, one rank and one market cap for a name, whichever set it appears in
        caps: list[tuple[str, int, float | None, int | None]] = [
            (d.date, d.cutoff_asset_id, d.cutoff_market_cap, None) for d in s.dates
        ]
        caps += [(m.date, m.asset_id, m.market_cap, m.listing_rank) for m in s.misses]
        for day, asset, cap, rank in caps:
            held = listed_caps.get(day, {}).get(asset)
            if (
                held is not None
                and cap is not None
                and not _close(cap, held, abs_=0, rel=K.TOL_MARKET_CAP_REL)
            ):
                problems.append(f"{tag} {day} asset {asset}: market cap differs from alignment.json")
            before_rank, before_cap = seen_rank.get((day, asset), (None, None))
            if (rank is not None and before_rank is not None and rank != before_rank) or (
                cap is not None
                and before_cap is not None
                and not _close(cap, before_cap, abs_=0, rel=K.TOL_SAME_VALUE_REL)
            ):
                problems.append(f"{tag} {day} asset {asset}: rank or market cap differs between sets")
            seen_rank[(day, asset)] = (
                rank if rank is not None else before_rank,
                cap if cap is not None else before_cap,
            )
        monthly = {e.effective_date for e in reb_file.events if e.index_code == code and e.kind == "monthly"}
        problems.extend(_boundary_summary_problems(tag, code, s, dates, monthly))
        if (s.rule, s.variant) == ("replica", "pure"):
            main = s.summary.bands[0]
            lines.append(
                f"selection boundaries, {code.upper()}: {main.within} of {main.misses} replica misses within "
                f"{main.band} places of the cut (chance {100 * (main.chance_share or 0):.0f}%): "
                f"{s.summary.verdict.replace('_', ' ')}"
            )
    return problems, lines


def check_conformance(export: Path) -> Check:
    """Regrade every row of the methodology matrix from its exported evidence and the other files."""
    name = "methodology conformance"
    cf: Conformance = _load(export, "conformance.json", Conformance)
    series = {c: _load(export, f"series/{c}.json", IndexSeries) for c in CODES}
    attribution = {c: _load(export, f"attribution/{c}.json", IndexAttribution) for c in CODES}
    reb_file: Rebalances = _load(export, "rebalances.json", Rebalances)
    budget: Budget = _load(export, "budget.json", Budget)
    problems: list[str] = []
    rows = {r.id: r for r in cf.rows}
    _once(problems, "conformance rows", [r.id for r in cf.rows], list(K.RULES))
    grades: dict[str, str] = {}  # worked out here, from the recomputed value and this verifier's own limits
    first_series = series["cmc100"]
    texts = K.threshold_texts(1 + sum(1 for d in first_series.dates[1:] if d.endswith("-01")))

    def regrade(
        row_id: str, value: float, numerator: float | None = None, denominator: float | None = None
    ) -> None:
        row = rows.get(row_id)
        if row is None:
            problems.append(f"{row_id}: row missing")
            return
        if not _close(row.value, value, abs_=1e-9):
            problems.append(f"{row_id}: value {row.value:.6g} but the evidence gives {value:.6g}")
        # a stored count must be the recomputed one; a rule that has no counts must store none
        for what, stored, own in (
            ("numerator", row.numerator, numerator),
            ("denominator", row.denominator, denominator),
        ):
            if (stored is None) != (own is None) or (
                stored is not None and own is not None and not _close(stored, own, abs_=1e-9)
            ):
                problems.append(f"{row_id}: {what} does not recompute")
        if row.threshold != texts[row_id]:
            problems.append(f"{row_id}: the sentence describing the limits is not the one the limits give")
        pass_at, partial_at, higher = K.RULES[row_id]
        if (row.pass_at, row.partial_at, row.higher_is_better) != (pass_at, partial_at, higher):
            problems.append(f"{row_id}: the stored grading limits differ from the verifier's")
        if higher:
            want = "pass" if value >= pass_at else "partial" if value >= partial_at else "mismatch"
        else:
            want = "pass" if value <= pass_at else "partial" if value <= partial_at else "mismatch"
        grades[row_id] = want
        if row.result != want:
            problems.append(f"{row_id}: graded {row.result} but the number grades {want}")

    # 1. base level, from the exported series
    regrade("base_level", max(abs((series[c].published_value[0] or 0.0) - 100.0) for c in CODES))

    # 2. rebalance on the 1st: counts from the date lists, cross-checked with rebalances.json and the series
    for what, listed in (
        ("rebalances", cf.rebalances),
        ("weights", cf.weights),
        ("members", cf.members),
        ("selection", cf.selection),
    ):
        _once(problems, f"conformance {what}", [x.index_code for x in listed], list(CODES))
    if any(
        sorted(x.index_code for x in listed) != sorted(CODES)
        for listed in (cf.rebalances, cf.weights, cf.members, cf.selection)
    ):
        return _bad(name, f"{len(problems)} problems, first: {problems[0]}")
    _known_codes(problems, "rebalance events", [e.index_code for e in reb_file.events])
    if any(
        e.index_code not in CODES or e.effective_date not in series[e.index_code].dates[1:]
        for e in reb_file.events
    ):
        problems.append("a rebalance event is dated outside its index's history")
        return _bad(name, f"{len(problems)} problems, first: {problems[0]}")
    _check_rebalance_file(
        problems,
        reb_file,
        series,
        attribution,
        {m.index_code: dict(zip(m.dates, m.counts, strict=False)) for m in cf.members},
    )
    by_code = {r.index_code: r for r in cf.rebalances}
    num = den = 0
    for c in CODES:
        r = by_code[c]
        starts = [d for d in series[c].dates[1:] if d.endswith("-01")]
        if r.month_starts != starts:
            problems.append(f"{c}: month starts differ from the series dates")
        events = [e for e in reb_file.events if e.index_code == c]
        if r.membership_change_dates != [
            e.effective_date for e in events if e.effective_date.endswith("-01")
        ]:
            problems.append(f"{c}: membership changes differ from rebalances.json")
        if r.other_membership_change_dates != [
            e.effective_date for e in events if not e.effective_date.endswith("-01")
        ]:
            problems.append(f"{c}: intraperiod membership changes differ from rebalances.json")
        num += len(r.membership_change_dates) if c == "cmc100" else len(r.units_change_dates)
        den += len(r.month_starts)
    on_first = len(by_code["cmc20"].units_change_dates) / len(by_code["cmc20"].month_starts)
    off_first = 1.0 if by_code["cmc20"].other_units_change_dates else 0.0
    if not _close(on_first, budget.divisor.units_changed_share_on_first, abs_=1e-9) or (
        (off_first > 0) != (budget.divisor.units_changed_share_other_days > 0)
    ):
        problems.append("cmc20: units-change dates disagree with budget.json")
    regrade("rebalance_on_first", num / den, num, den)

    # 3. weights: worst daily gap, and the daily top weight against the attribution file's prior weights
    wc = {x.index_code: x for x in cf.weights}
    worst = 0.0
    for c in CODES:
        w = wc[c]
        if w.dates != series[c].dates:
            problems.append(f"{c}: weight dates differ from the series")
            continue
        _lengths(
            problems,
            f"{c} weights",
            len(w.dates),
            max_abs_dev_pp=w.max_abs_dev_pp,
            max_weight_pct=w.max_weight_pct,
        )
        worst = max(worst, max(d for d in w.max_abs_dev_pp if d is not None))
        for i in range(1, len(w.dates)):
            day = attribution[c].days.get(w.dates[i])
            if day is None or w.max_weight_pct[i - 1] is None:
                continue
            if not _close(max(day.weight), w.max_weight_pct[i - 1] or 0.0, abs_=1e-9):
                problems.append(f"{c} {w.dates[i]}: top weight differs from attribution")
                break
    regrade("weights_market_cap", worst)

    # 4-6. selection; member counts are cross-checked against the series (whose n_members is the count
    # behind the PREVIOUS day's weights, so it trails the published count by one day)
    mc = {m.index_code: m for m in cf.members}
    for c in CODES:
        if not _lengths(problems, f"{c} member counts", len(mc[c].dates), counts=mc[c].counts):
            continue
        if mc[c].dates != series[c].dates:
            problems.append(f"{c}: member-count dates differ from the series")
        elif any(n is not None and n != mc[c].counts[i] for i, n in enumerate(series[c].n_members[1:])):
            problems.append(f"{c}: member counts disagree with the series n_members")
    sel = {s.index_code: s for s in cf.selection}
    members = checked = 0
    for c in CODES:
        s = sel[c]
        if s.top_n != K.INDEX_SIZE[c]:
            problems.append(f"{c}: the stored selection size is {s.top_n}, not {K.INDEX_SIZE[c]}")
        counts = dict(zip(mc[c].dates, mc[c].counts, strict=False))
        for d in s.dates:
            if d.n_rule != K.INDEX_SIZE[c]:
                problems.append(f"{c} {d.date}: the rule's basket is stored as {d.n_rule} names")
            if d.matched != d.n_rule - len(d.missed) or d.matched != d.n_published - len(d.extra):
                problems.append(f"{c} {d.date}: matched count does not follow from the missed/extra lists")
            if counts.get(d.date) != d.n_published:
                problems.append(f"{c} {d.date}: published count differs from the member counts")
            members += len(d.stablecoin_members)
            checked += d.n_published
        matched = [d.matched for d in s.dates]
        if not _close(s.mean_matched, sum(matched) / len(matched), abs_=1e-9) or s.min_matched != min(
            matched
        ):
            problems.append(f"{c}: selection summary does not recompute")
        if s.exact_dates != sum(1 for d in s.dates if d.matched == d.n_rule):
            problems.append(f"{c}: exact-date count does not recompute")
        tally: dict[int, int] = {}
        for d in s.dates:
            for m in d.missed:
                tally[m.asset_id] = tally.get(m.asset_id, 0) + 1
        listed_misses = {m.asset_id: m.dates_missing for m in s.recurring_misses}
        if listed_misses != tally or len(listed_misses) != len(s.recurring_misses):
            problems.append(f"{c}: recurring misses do not recompute")
    regrade("stablecoins_excluded", members / checked, members, checked)
    for c in CODES:
        size = K.INDEX_SIZE[c]
        regrade(f"selection_{c}", sel[c].mean_matched / size, sel[c].mean_matched, size)

    # 7. member counts
    frac = {c: sum(1 for n in mc[c].counts if n == K.INDEX_SIZE[c]) / len(mc[c].counts) for c in CODES}
    full100 = sum(1 for n in mc["cmc100"].counts if n == K.INDEX_SIZE["cmc100"])
    regrade("member_count", min(frac.values()), full100, len(mc["cmc100"].counts))

    # 8-10. intraday: the windows measured are the expected ones, so none can be dropped to change a grade
    expected_windows = sorted((c, d, kind) for c in CODES for d, kind in K.INTRADAY_WINDOWS)
    _once(
        problems,
        "5-minute windows",
        [(w.index_code, w.date, w.kind) for w in cf.intraday.windows],
        expected_windows,
    )
    for win in cf.intraday.windows:
        if [p.time for p in win.points] != K.INTRADAY_WINDOW_TIMES:
            problems.append(
                f"{win.index_code} {win.date}: the window does not hold the expected 5-minute stamps"
            )
    pts = [p for w in cf.intraday.windows for p in w.points]
    gaps = {p.gap_seconds for p in pts if p.gap_seconds is not None}
    spacing = next(iter(gaps)) if len(gaps) == 1 else None
    stated = K.DOCUMENTED_REFRESH_SECONDS
    consistent = sum(1 for s in stated if s == spacing)
    regrade("refresh_frequency", consistent / len(stated), consistent, len(stated))
    rebal = [w for w in cf.intraday.windows if w.kind == "rebalance"]
    ctl = [w for w in cf.intraday.windows if w.kind == "control"]

    def changes(w: IntradayWindow) -> list[str]:
        return [
            p.time
            for p in w.points
            if p.entered
            or p.exited
            or (p.units_changed_share is not None and p.units_changed_share > K.UNITS_CHANGED_SHARE)
        ]

    for win in cf.intraday.windows:
        for a, b in zip(win.points, win.points[1:], strict=False):
            if a.n_members + len(b.entered) - len(b.exited) != b.n_members:
                problems.append(
                    f"{win.index_code} {win.date} {b.time}: member count does not follow from the changes"
                )
    good = [changes(w) == ["00:00:00"] for w in rebal if changes(w)] + [changes(w) == [] for w in ctl]
    regrade("rebalance_timing", sum(good) / len(good), sum(good), len(good))
    cont = []
    for win in rebal:
        steps = [(b.time, abs(b.value - a.value)) for a, b in zip(win.points, win.points[1:], strict=False)]
        mid, rest = [s for t, s in steps if t == "00:00:00"], [s for t, s in steps if t != "00:00:00"]
        if mid and rest:
            cont.append(mid[0] <= max(rest))
    regrade("rebalance_continuity", sum(cont) / len(cont), sum(cont), len(cont))
    sh = {x.index_code: x for x in budget.shares}
    regrade("supply_passes_through", max(abs(x.level_error_exact_weights_pct) for x in sh.values()))

    problems.extend(_check_pairing_comparison(cf))
    boundary_problems, boundary_lines = _check_boundaries(export, cf, series, reb_file)
    problems.extend(boundary_problems)

    # counted from the grades worked out above, not from the ones the file stores
    tally_rows = {r: sum(1 for g in grades.values() if g == r) for r in ("pass", "partial", "mismatch")}
    if (cf.pass_count, cf.partial_count, cf.mismatch_count) != (
        tally_rows["pass"],
        tally_rows["partial"],
        tally_rows["mismatch"],
    ):
        problems.append("result counts do not match the rows")
    lines = [
        f"{r.result.upper():8s} {r.rule}: {r.value_text} ({r.label})" for r in cf.rows if r.result != "pass"
    ]
    lines.extend(boundary_lines)
    cost = cf.intraday.cost
    lines.append(
        f"5-minute check: {cost.responses_ok} responses on the keyless route, "
        f"{cost.credits_reported} credits reported"
    )
    if problems:
        return _bad(name, f"{len(problems)} problems, first: {problems[0]}", *lines)
    return _ok(
        name,
        f"{len(cf.rows)} rules regraded from their evidence: {cf.pass_count} pass, "
        f"{cf.partial_count} partial, {cf.mismatch_count} mismatch "
        "(anything short of a pass is listed below, never hidden)",
        *lines,
    )


def _check_pairing_comparison(cf: Conformance) -> list[str]:
    """The comparison pairing's selection is internally consistent and its period table recomputes."""
    pc = cf.pairing_comparison
    problems: list[str] = []
    if (cf.rank_stamp_offset, pc.comparison_offset) != (K.RANK_STAMP_OFFSET, K.COMPARISON_OFFSET):
        problems.append("the pairing in force or the comparison pairing is not the verifier's")
    primary = {s.index_code: s for s in cf.selection}
    _once(problems, "comparison selection", [s.index_code for s in pc.selection], list(CODES))
    for sel in pc.selection:
        if sel.top_n != K.INDEX_SIZE[sel.index_code]:
            problems.append(f"{sel.index_code}: the comparison's selection size is {sel.top_n}")
    # the periods are the calendar half-years of the rebalances: their bounds are not the file's to choose
    halves: dict[tuple[str, str], list[str]] = {}
    for s in cf.selection:
        for d in s.dates:
            halves.setdefault(
                (s.index_code, f"{d.date[:4]} H{1 if int(d.date[5:7]) <= 6 else 2}"), []
            ).append(d.date)
    if sorted((p.index_code, p.label, p.first_date, p.last_date, p.n) for p in pc.periods) != sorted(
        (code, label, min(ds), max(ds), len(ds)) for (code, label), ds in halves.items()
    ):
        problems.append("the period table's periods or their bounds are not the half-years of the rebalances")
    for sel in pc.selection:
        base = primary[sel.index_code]
        if [d.date for d in sel.dates] != [d.date for d in base.dates]:
            problems.append(f"{sel.index_code}: the comparison selection covers different rebalances")
            continue
        if sel.exact_dates != sum(1 for d in sel.dates if d.matched == K.INDEX_SIZE[sel.index_code]):
            problems.append(f"{sel.index_code}: the comparison's exact-date count does not recompute")
        tally: dict[int, int] = {}
        for d in sel.dates:
            for m in d.missed:
                tally[m.asset_id] = tally.get(m.asset_id, 0) + 1
        stored_misses = {m.asset_id: m.dates_missing for m in sel.recurring_misses}
        if stored_misses != tally or len(stored_misses) != len(sel.recurring_misses):
            problems.append(f"{sel.index_code}: the comparison's recurring misses do not recompute")
        for d in sel.dates:
            if d.n_rule != K.INDEX_SIZE[sel.index_code]:
                problems.append(
                    f"{sel.index_code} {d.date}: the comparison rule's basket is not the index size"
                )
            if d.matched != d.n_rule - len(d.missed) or d.matched != d.n_published - len(d.extra):
                problems.append(
                    f"{sel.index_code} {d.date}: comparison matched count does not follow from its lists"
                )
        matched = [d.matched for d in sel.dates]
        if not _close(sel.mean_matched, sum(matched) / len(matched), abs_=1e-9) or sel.min_matched != min(
            matched
        ):
            problems.append(f"{sel.index_code}: the comparison selection summary does not recompute")
    other = {s.index_code: s for s in pc.selection}
    for per in pc.periods:
        a, b = primary[per.index_code], other[per.index_code]
        rows = [
            (x.matched, y.matched)
            for x, y in zip(a.dates, b.dates, strict=True)
            if per.first_date <= x.date <= per.last_date
            and f"{x.date[:4]} H{1 if int(x.date[5:7]) <= 6 else 2}" == per.label
        ]
        if (
            len(rows) != per.n
            or not _close(per.mean_primary, sum(r[0] for r in rows) / len(rows), abs_=1e-9)
            or not _close(per.mean_comparison, sum(r[1] for r in rows) / len(rows), abs_=1e-9)
            or per.primary_better != sum(1 for r in rows if r[0] > r[1])
            or per.comparison_better != sum(1 for r in rows if r[1] > r[0])
            or per.equal != sum(1 for r in rows if r[0] == r[1])
        ):
            problems.append(f"{per.index_code} {per.label}: the period comparison does not recompute")
    if sum(p.n for p in pc.periods) != sum(len(s.dates) for s in cf.selection):
        problems.append("the period table does not cover every rebalance exactly once")
    return problems


def check_period_attribution(export: Path) -> Check:
    """Link every headline window with Carino's method and check the parts add up to the published
    period return, and that the period return is the published level ratio."""
    name = "period attribution"
    headlines: Headlines = _load(export, "headlines.json", Headlines)
    problems: list[str] = []
    lines: list[str] = []
    for code in CODES:
        attr = _load(export, f"attribution/{code}.json", IndexAttribution)
        series = _load(export, f"series/{code}.json", IndexSeries)
        dates = sorted(attr.days)
        for dec in (d for d in headlines.decompositions if d.index_code == code):
            days = [attr.days[x] for x in dates if dec.start_date < x <= dec.end_date]
            linked = link_period(days)
            level = series.published_value[series.dates.index(dec.end_date)]
            base = series.published_value[series.dates.index(dec.start_date)]
            assert level is not None and base is not None
            if not _close(linked.period_return, level / base - 1.0, abs_=1e-8):
                problems.append(f"{code} {dec.window}: period return differs from the published level ratio")
            if not _close(linked.sum_of_parts, linked.period_return, abs_=1e-12):
                problems.append(f"{code} {dec.window}: linked parts {linked.sum_of_parts:.12f} do not add up")
            if not _close(
                linked.price_total + linked.supply_total + linked.residual, linked.period_return, abs_=1e-9
            ):
                problems.append(f"{code} {dec.window}: price + supply + residual do not add up")
            if dec.window == "full":
                lines.append(
                    f"{code.upper()} full history, published {100 * linked.period_return:+.2f}%: "
                    "linked daily "
                    f"contributions give price {100 * linked.price_total:+.2f} + supply "
                    f"{100 * linked.supply_total:+.2f} + residual {100 * linked.residual:+.2f} pts; the "
                    "held-basket counterfactual in headlines.json gives "
                    f"price {dec.price_only_return_pct:+.2f} "
                    f"+ supply {dec.supply_points:+.2f} + residual {dec.residual_points:+.2f} pts "
                    "(same total, two definitions)"
                )
    if problems:
        return _bad(name, f"{len(problems)} problems, first: {problems[0]}", *lines)
    return _ok(
        name,
        "every headline window's linked contributions add up to the published period return",
        *lines,
    )


def check_replica(export: Path) -> Check:
    """Recompute the first-principles replica's tracking numbers from its exported level series."""
    name = "first-principles replica"
    rp: Replica = _load(export, "replica.json", Replica)
    series = {c: _load(export, f"series/{c}.json", IndexSeries) for c in CODES}
    headlines: Headlines = _load(export, "headlines.json", Headlines)
    reb: Rebalances = _load(export, "rebalances.json", Rebalances)
    cf: Conformance = _load(export, "conformance.json", Conformance)
    problems: list[str] = []
    lines: list[str] = []
    got = {(v.index_code, v.variant): v for v in rp.variants}
    _once(problems, "replica variants", [(v.index_code, v.variant) for v in rp.variants])
    _once(problems, "replica comparison", [(v.index_code, v.variant) for v in rp.comparison])
    _once(problems, "replica gaps", [(g.index_code, g.date, g.asset_id) for g in rp.gaps])
    _once(problems, "observed exclusions", [o.symbol for o in rp.observed_exclusions])
    if rp.rank_stamp_offset != K.RANK_STAMP_OFFSET or any(
        c.rank_stamp_offset != K.COMPARISON_OFFSET for c in rp.comparison
    ):
        problems.append("the replica's pairing or its comparison pairing is not the verifier's")
    members = {m.index_code: dict(zip(m.dates, m.counts, strict=False)) for m in cf.members}
    for want in (("cmc100", "pure"), ("cmc20", "pure"), ("cmc20", "observed")):
        if want not in got:
            problems.append(f"{want[0]} {want[1]}: variant missing")
    for v in rp.variants:
        tag = f"{v.index_code} {v.variant}"
        s = series[v.index_code]
        pub = np.array([np.nan if x is None else x for x in s.published_value])
        lv = np.array(v.level)
        if v.dates != s.dates:
            problems.append(f"{tag}: dates differ from the series")
            continue
        _lengths(
            problems, tag, len(s.dates), level=v.level, gap_pct=v.gap_pct, daily_error_bp=v.daily_error_bp
        )
        if v.hist.edges_bp != K.REPLICA_HIST_EDGES_BP:
            problems.append(f"{tag}: the histogram's bin edges are not the verifier's")
        _lengths(problems, f"{tag} histogram", len(K.REPLICA_HIST_EDGES_BP), counts=v.hist.counts)
        size = K.INDEX_SIZE[v.index_code]
        for w in v.windows:
            if (w.basket, w.published_n) != (size, members[v.index_code].get(w.date)):
                problems.append(f"{tag} {w.date}: basket or published size is not the expected one")
        if not _close(v.level[0], 100.0, abs_=1e-6) or not _close(v.level[0], float(pub[0]), abs_=1e-6):
            problems.append(f"{tag}: the replica does not start at the published base level of 100")
        gap = np.log(lv / pub)
        ret, pret = lv[1:] / lv[:-1] - 1, pub[1:] / pub[:-1] - 1
        err = ret - pret
        worst = int(np.argmax(np.abs(gap)))
        st = v.stats
        counts, _ = np.histogram(1e4 * np.abs(err), bins=[*K.REPLICA_HIST_EDGES_BP, np.inf])
        checks = {
            "final_level_error_pct": 100 * float(np.exp(gap[-1]) - 1),
            "max_abs_level_gap_pct": 100 * float(np.exp(abs(gap[worst])) - 1),
            "mean_abs_level_gap_pct": 100 * float(np.mean(np.abs(np.exp(gap) - 1))),
            "mean_abs_daily_error_pp": 100 * float(np.mean(np.abs(err))),
            "median_abs_daily_error_pp": 100 * float(np.median(np.abs(err))),
            "p95_abs_daily_error_pp": 100 * float(np.percentile(np.abs(err), 95)),
            "p99_abs_daily_error_pp": 100 * float(np.percentile(np.abs(err), 99)),
            "max_abs_daily_error_pp": 100 * float(np.max(np.abs(err))),
            "daily_correlation": float(np.corrcoef(ret, pret)[0, 1]),
        }
        for field_name, want_v in checks.items():
            if not _close(getattr(st, field_name), want_v, abs_=1e-7):
                problems.append(f"{tag} {field_name}: {getattr(st, field_name):.7f} vs {want_v:.7f}")
        if st.max_gap_date != v.dates[worst]:
            problems.append(f"{tag}: max gap date differs")
        if list(counts) != v.hist.counts:
            problems.append(f"{tag}: error histogram does not recompute")
        if any(
            not _close(a, 100 * (math.exp(g) - 1), abs_=1e-7) for a, g in zip(v.gap_pct, gap, strict=True)
        ):
            problems.append(f"{tag}: gap series does not recompute")
        if any(
            not _close(a, 1e4 * e, abs_=1e-6)
            for a, e in zip(v.daily_error_bp[1:], err, strict=True)
            if a is not None
        ):
            problems.append(f"{tag}: daily error series does not recompute")
        # windows: the gap increments recompute from the levels and add up to the final log gap
        pos = {d: i for i, d in enumerate(v.dates)}
        ends = [pos[w.date] for w in v.windows] + [len(v.dates) - 1]
        total = 0.0
        for k, w in enumerate(v.windows):
            inc = 100 * float(gap[ends[k + 1]] - gap[ends[k]])
            total += inc
            if not _close(w.gap_increment_pct, inc, abs_=1e-7):
                problems.append(f"{tag} {w.date}: window gap increment does not recompute")
            if w.overlap > min(w.basket, w.published_n):
                problems.append(f"{tag} {w.date}: overlap exceeds the basket")
        if not _close(total, 100 * (float(gap[-1]) - float(gap[ends[0]])), abs_=1e-6):
            problems.append(f"{tag}: window increments do not add up to the level gap")
        lines.append(
            f"{v.index_code.upper()} {v.variant}: final level {st.final_level_error_pct:+.2f}% from "
            f"the published one, largest gap {st.max_abs_level_gap_pct:.2f}% ({st.max_gap_date}), "
            f"daily error {st.mean_abs_daily_error_pp:.4f} pp mean / {st.p95_abs_daily_error_pp:.3f} pp p95"
        )
    for code, ref in rp.published_weights_final_error_pct.items():
        hl = next(r for r in headlines.reconciliation if r.index_code == code)
        if not _close(ref, hl.final_level_error_pct, abs_=1e-6):
            problems.append(f"{code}: reference published-weights error differs from headlines.json")
    for rc in rp.comparison:
        tag = f"{rc.index_code} {rc.variant} (comparison k={rc.rank_stamp_offset:+d})"
        s = series[rc.index_code]
        pub = np.array([np.nan if x is None else x for x in s.published_value])
        lv = np.array(rc.level)
        if rc.rank_stamp_offset == rp.rank_stamp_offset or len(lv) != len(pub):
            problems.append(f"{tag}: not a comparison against the pairing in force")
            continue
        gap = np.log(lv / pub)
        err = np.abs((lv[1:] / lv[:-1] - 1) - (pub[1:] / pub[:-1] - 1))
        worst = int(np.argmax(np.abs(gap)))
        for field_name, want_v in {
            "final_level_error_pct": 100 * float(np.exp(gap[-1]) - 1),
            "max_abs_level_gap_pct": 100 * float(np.exp(abs(gap[worst])) - 1),
            "mean_abs_level_gap_pct": 100 * float(np.mean(np.abs(np.exp(gap) - 1))),
            "mean_abs_daily_error_pp": 100 * float(np.mean(err)),
            "p95_abs_daily_error_pp": 100 * float(np.percentile(err, 95)),
        }.items():
            if not _close(getattr(rc.stats, field_name), want_v, abs_=1e-7):
                problems.append(f"{tag} {field_name} does not recompute")
        if rc.stats.max_gap_date != s.dates[worst]:
            problems.append(f"{tag}: largest-gap date differs")
        lines.append(
            f"comparison, listing {'dated R' if rc.rank_stamp_offset == 1 else 'dated R-1'}: "
            f"{rc.index_code.upper()} {rc.variant} final {rc.stats.final_level_error_pct:+.2f}%, "
            f"mean gap {rc.stats.mean_abs_level_gap_pct:.3f}%"
        )
    if {(rc.index_code, rc.variant) for rc in rp.comparison} != {
        (v.index_code, v.variant) for v in rp.variants
    }:
        problems.append("the comparison does not cover the same variants as the replica")
    nm = rp.not_modelled
    intraperiod = sum(
        1 for e in reb.events if e.index_code == "cmc100" and not e.effective_date.endswith("-01")
    )
    counts100 = next(m.counts for m in cf.members if m.index_code == "cmc100")
    if (nm.cmc100_intraperiod_changes, nm.cmc100_short_member_days, nm.cmc100_fewest_members) != (
        intraperiod,
        sum(1 for n in counts100 if n < 100),
        min(counts100),
    ):
        problems.append("not-modelled counts differ from rebalances.json and conformance.json")
    miss = {
        m.asset_id: m.dates_missing
        for m in next(x for x in cf.selection if x.index_code == "cmc20").recurring_misses
    }
    for oe in rp.observed_exclusions:  # the printed name, tied to the asset id it stands for
        if miss.get(EXCLUDED_IDS.get(oe.symbol, -1)) != oe.dates_missing:
            problems.append(f"{oe.symbol}: observed-exclusion count differs from conformance.json")
    if {oe.symbol for oe in rp.observed_exclusions} != {"LEO", "XMR"}:
        problems.append("observed exclusions are not exactly LEO and XMR")
    for g in rp.gaps:
        if g.in_published != (g.published_weight_pct is not None):
            problems.append(f"{g.index_code} {g.date} {g.symbol}: published flag and weight disagree")
    if problems:
        return _bad(name, f"{len(problems)} problems, first: {problems[0]}", *lines)
    return _ok(
        name,
        "tracking error, daily-error histogram, gap series and window increments recomputed from the "
        "exported replica levels and the published index levels",
        *lines,
        "an index rebuilt from CMC's own listings and quotes: consistent with its published level, not "
        "independent of it",
    )


# the runs the ablation file must hold, with the settings each one claims (supply, rebalancing, ranking
# column, ended series); k is checked against replica.json. Anything else in the file is a failure.
ABLATION_RUNS = {
    "freeze_supply": ("frozen", "monthly", "cmc_rank", "carried"),
    "no_rebalancing": ("live", "none", "cmc_rank", "carried"),
    "buy_and_hold": ("frozen", "none", "cmc_rank", "carried"),
    "buy_and_hold_ended_removed": ("frozen", "none", "cmc_rank", "removed"),
    "mcap_rank": ("live", "monthly", "market_cap", "carried"),
}
ABLATION_REFERENCES = {
    "baseline": ("live", "monthly", "cmc_rank", "carried"),
    "pairing_k1": ("live", "monthly", "cmc_rank", "carried"),
}
# pairs with the same supply setting and the same base basket: they are one index until their first difference
SAME_UNTIL_FIRST_REBALANCE = (
    ("baseline", "no_rebalancing"),
    ("freeze_supply", "buy_and_hold"),
    ("buy_and_hold", "buy_and_hold_ended_removed"),
)
ABLATION_LIMIT = (
    "limit: these key-free checks confirm the export is internally consistent; they cannot show that the "
    "exported levels came from the stated ablation. That needs the local archive (rebuild from the archive)"
)


def check_ablation(export: Path) -> Check:
    """Recompute every ablation statistic and the monthly comparison from exported levels."""
    name = "input ablation"
    ab: Ablation = _load(export, "ablation.json", Ablation)
    rp: Replica = _load(export, "replica.json", Replica)
    series = {c: _load(export, f"series/{c}.json", IndexSeries) for c in CODES}
    attr = {c: _load(export, f"attribution/{c}.json", IndexAttribution) for c in CODES}
    problems: list[str] = []
    lines: list[str] = []
    named: set[int] = set()
    recomputed = 0

    if ab.variant != "pure" or [i.index_code for i in ab.indices] != list(CODES):
        problems.append("expected the documented rule for CMC100 then CMC20")
        if any(i.index_code not in CODES for i in ab.indices):
            return _bad(name, f"{len(problems)} problems, first: {problems[0]}")
    for ix in ab.indices:
        code = ix.index_code
        tag = code.upper()
        s = series[code]
        if ix.dates != s.dates or (ix.start_date, ix.end_date) != (s.dates[0], s.dates[-1]):
            problems.append(f"{tag}: dates or date range differ from the series")
            continue
        if (ab.start_date, ab.end_date) != (ix.start_date, ix.end_date):
            problems.append(f"{tag}: the file's date range differs")
        dates = ix.dates
        pos = {d: i for i, d in enumerate(dates)}
        pub = np.array([np.nan if x is None else x for x in s.published_value])
        rebal = dates[:1] + [d for d in dates[1:] if d.endswith("-01")]
        refs = {r.id: r for r in ix.references}
        runs = {r.id: r for r in ix.runs}
        if sorted(refs) != sorted(ABLATION_REFERENCES) or sorted(runs) != sorted(ABLATION_RUNS):
            problems.append(f"{tag}: the set of runs is not the stated one")
            continue
        if len(ix.runs) != len(runs) or len(ix.references) != len(refs):
            problems.append(f"{tag}: a run is listed twice")
        shipped = next(v for v in rp.variants if v.index_code == code and v.variant == "pure")
        other = next(c for c in rp.comparison if c.index_code == code and c.variant == "pure")
        levels = {"baseline": np.array(shipped.level), "pairing_k1": np.array(other.level)}
        for rid, ref in refs.items():
            want_k = rp.rank_stamp_offset if rid == "baseline" else other.rank_stamp_offset
            source = "variants" if rid == "baseline" else "comparison"
            if (ref.source_file, ref.source_collection, ref.source_variant) != (
                "replica.json",
                source,
                "pure",
            ) or ref.settings.rank_stamp_offset != want_k:
                problems.append(f"{tag} {rid}: does not point at the matching replica.json series")
        for rid, run in runs.items():
            levels[rid] = np.array(run.level)
            if len(run.level) != len(dates) or not _close(run.level[0], 100.0, abs_=1e-6):
                problems.append(f"{tag} {rid}: wrong length or not based at 100")
            if run.settings.rank_stamp_offset != rp.rank_stamp_offset:
                problems.append(f"{tag} {rid}: built under a different pairing from the replica")
        if any(len(v) != len(dates) for v in levels.values()):
            continue

        # every statistic, both the level gap and the daily error, for every run and reference
        entries: list[tuple[AblationReference | AblationRun, dict[str, tuple[str, str, str, str]]]] = [
            *((x, ABLATION_REFERENCES) for x in ix.references),
            *((x, ABLATION_RUNS) for x in ix.runs),
        ]
        for entry, table in entries:
            rid = entry.id
            st = entry.settings
            if (st.supply, st.rebalancing, st.rank_key, st.ended_series) != table[rid]:
                problems.append(f"{tag} {rid}: settings are not the ones this id stands for")
            if (entry.start_date, entry.end_date) != (ix.start_date, ix.end_date):
                problems.append(f"{tag} {rid}: date range differs")
            lv = levels[rid]
            gap = 100 * (lv / pub - 1)
            daily = np.abs((lv[1:] / lv[:-1]) - (pub[1:] / pub[:-1]))
            worst = int(np.argmax(np.abs(gap)))
            for field_name, want_v in {
                "mean_abs_level_gap_pct": float(np.mean(np.abs(gap))),
                "p95_abs_level_gap_pct": float(np.percentile(np.abs(gap), 95)),
                "mean_abs_daily_error_pp": 100 * float(np.mean(daily)),
                "final_level_error_pct": float(gap[-1]),
                "largest_gap_pct": float(gap[worst]),
            }.items():
                recomputed += 1
                if not _close(getattr(entry.stats, field_name), want_v, abs_=1e-7):
                    problems.append(f"{tag} {rid} {field_name} does not recompute")
            if entry.stats.largest_gap_date != dates[worst]:
                problems.append(f"{tag} {rid}: largest-gap date differs")

        # baskets: shape, substitutes, and what each switch is and is not allowed to change
        rebuilt: list[tuple[str, AblationReference | AblationRun]] = [
            *runs.items(),
            ("baseline", refs["baseline"]),
        ]
        books = {rid: e.baskets for rid, e in rebuilt if e.baskets is not None}
        if sorted(books) != sorted([*runs, "baseline"]) or refs["pairing_k1"].baskets is not None:
            problems.append(f"{tag}: baskets missing, or listed for a series that was not rebuilt")
            continue
        size = K.INDEX_SIZE[code]
        for rid, baskets in books.items():
            monthly = (ABLATION_RUNS | ABLATION_REFERENCES)[rid][1] == "monthly"
            if [b.date for b in baskets] != (rebal if monthly else rebal[:1]):
                problems.append(f"{tag} {rid}: basket dates do not match its rebalancing setting")
            for b in baskets:
                skipped = [u.asset_id for u in b.unpriceable]
                named.update(b.asset_ids, skipped)
                if len(b.asset_ids) != size or len(set(b.asset_ids)) != size:
                    problems.append(f"{tag} {rid} {b.date}: basket is not {size} distinct names")
                tail = b.asset_ids[size - len(skipped) :] if skipped else []
                if b.substitute_ids != tail or set(skipped) & set(b.asset_ids):
                    problems.append(f"{tag} {rid} {b.date}: substitutes do not match the unpriceable names")
        if books["freeze_supply"] != books["baseline"]:
            problems.append(f"{tag}: freezing supply changed the baskets (it must not)")
        for rid in ("no_rebalancing", "buy_and_hold", "buy_and_hold_ended_removed"):
            if books[rid] != books["baseline"][:1]:
                problems.append(f"{tag} {rid}: its basket is not the baseline's base-date basket")
        # tie the listed baseline baskets to replica.json and to the published members. The attribution file
        # lists the members of date R under the NEXT day (the weights its return started from).
        tied, widest = 0, 0
        for b, w in zip(books["baseline"], shipped.windows, strict=False):
            if b.date != w.date or len(b.asset_ids) != w.basket:
                problems.append(f"{tag} {b.date}: baseline basket differs in size from replica.json")
            day = attr[code].days.get(dates[pos[b.date] + 1]) if pos[b.date] + 1 < len(dates) else None
            if day is not None:
                members = set(day.asset_id) | {u.asset_id for u in day.unpriced}
                hit = len(set(b.asset_ids) & members)
                tied += 1
                pooled = _tail_members(s, pos[b.date] + 1, day)
                if day.tail.n != pooled:
                    problems.append(f"{tag} {b.date}: the stored tail size differs from the member count")
                widest = max(widest, pooled)
                if not hit <= w.overlap <= hit + pooled:
                    problems.append(f"{tag} {b.date}: baseline overlap with the published members differs")
            gaps_here = {g.asset_id for g in rp.gaps if g.index_code == code and g.date == b.date}
            if {u.asset_id for u in b.unpriceable} != gaps_here:
                problems.append(f"{tag} {b.date}: unpriceable names differ from replica.json")

        expected = sum(1 for d in rebal if pos[d] + 1 < len(dates))
        if tied != expected:
            problems.append(f"{tag}: only {tied} of {expected} baseline baskets could be tied to the members")
        lines.append(
            f"{tag}: {tied} baseline baskets agree with replica.json's overlap with the published members "
            + ("exactly" if widest == 0 else f"within the pooled small names (up to {widest} a day: a bound)")
        )

        # same supply and same base basket: identical up to the first rebalance, and not copies after it
        first = pos[rebal[1]]
        for one, two in SAME_UNTIL_FIRST_REBALANCE:
            if not np.allclose(levels[one][: first + 1], levels[two][: first + 1], rtol=0, atol=2e-6):
                problems.append(f"{tag}: {one} and {two} differ before {rebal[1]} ends")
            if np.allclose(levels[one], levels[two], rtol=0, atol=2e-6):
                problems.append(f"{tag}: {one} and {two} are the same series throughout")

        # ranking by market cap: the basket differences recompute, and the levels agree until the first one
        diff = [
            (m.date, sorted(set(m.asset_ids) - set(r.asset_ids)), sorted(set(r.asset_ids) - set(m.asset_ids)))
            for m, r in zip(books["mcap_rank"], books["baseline"], strict=False)
            if set(m.asset_ids) != set(r.asset_ids)
        ]
        rk = ix.rank_key_difference
        if (rk.run_id, rk.rebalances) != ("mcap_rank", len(rebal)) or diff != [
            (d.date, d.only_in_run, d.only_in_baseline) for d in rk.differing
        ]:
            problems.append(f"{tag}: ranking-column basket differences do not recompute")
        until = pos[diff[0][0]] if diff else len(dates) - 1
        if not np.allclose(
            levels["mcap_rank"][: until + 1], levels["baseline"][: until + 1], rtol=0, atol=2e-6
        ):
            problems.append(f"{tag}: ranking by market cap diverges before its baskets do")

        # ended series: days carried follow from the dates and how long the name stays in a basket
        for rid, e in rebuilt:
            notes = e.ended_series or []
            removed_run = rid == "buy_and_hold_ended_removed"
            for n in notes:
                named.add(n.asset_id)
                last = pos[n.last_quote_date]
                if removed_run:
                    ok = n.removed_on == n.last_quote_date and n.days_carried == 0
                else:
                    held: set[int] = set()
                    bk = books[rid]
                    for j, b in enumerate(bk):
                        if n.asset_id in b.asset_ids:
                            stop = pos[bk[j + 1].date] if j + 1 < len(bk) else len(dates) - 1
                            held.update(range(max(pos[b.date], last) + 1, stop + 1))
                    ok = n.removed_on is None and n.days_carried == len(held) > 0
                if not ok or last >= len(dates) - 1:
                    problems.append(f"{tag} {rid} {n.symbol}: ended-series note does not follow")
            named.update(g.asset_id for g in e.quote_gaps or [])
        bh = {n.asset_id for n in runs["buy_and_hold"].ended_series}
        if bh != {n.asset_id for n in runs["buy_and_hold_ended_removed"].ended_series}:
            problems.append(f"{tag}: the removed run does not remove the names buy-and-hold carries")

        # the monthly comparison, month by month, against the published index
        m = ix.monthly
        firsts = [i for i, d in enumerate(dates) if d.endswith("-01")]
        pairs = list(zip(firsts, firsts[1:], strict=False))
        if [(x.start_date, x.end_date) for x in m.months] != [(dates[lo], dates[hi]) for lo, hi in pairs]:
            problems.append(f"{tag}: the months are not exactly the complete calendar months")
            continue
        partial = dates[-1][:7] if firsts[-1] != len(dates) - 1 else None
        if (m.first_month, m.last_month, m.excluded_partial_month) != (
            dates[firsts[0]][:7],
            dates[pairs[-1][0]][:7],
            partial,
        ):
            problems.append(f"{tag}: the monthly date range is mislabelled")
        rows: list[tuple[str, float, float, float]] = []  # month, live miss, frozen miss, frozen - live
        for x, (lo, hi) in zip(m.months, pairs, strict=True):
            pm, lm, fm = (
                100 * math.log(v[hi] / v[lo]) for v in (pub, levels["baseline"], levels["freeze_supply"])
            )
            rows.append((dates[lo][:7], abs(lm - pm), abs(fm - pm), fm - lm))
            for field_name, want_v in (
                ("published_move_pct", pm),
                ("live_miss_pct", abs(lm - pm)),
                ("frozen_miss_pct", abs(fm - pm)),
                ("frozen_minus_live_move_pct", fm - lm),
            ):
                recomputed += 1
                if not _close(getattr(x, field_name), want_v, abs_=1e-7):
                    problems.append(f"{tag} {x.month} {field_name} does not recompute")
            if x.month != dates[lo][:7] or x.frozen_farther != (abs(fm - pm) > abs(lm - pm)):
                problems.append(f"{tag} {x.month}: label or frozen-farther flag differs")
        periods = ["all", *sorted({r[0][:4] for r in rows})]
        if [m.overall.period, *(q.period for q in m.by_year)] != periods:
            problems.append(f"{tag}: summaries do not cover the whole span and each year")
        for q in (m.overall, *m.by_year):
            sel = [r for r in rows if q.period == "all" or r[0].startswith(q.period)]
            if not sel:
                continue
            counts = (len(sel), sum(r[2] > r[1] for r in sel), sum(r[3] < 0 for r in sel))
            if counts != (q.months, q.frozen_farther_months, q.frozen_behind_live_months) or (
                q.first_month,
                q.last_month,
            ) != (sel[0][0], sel[-1][0]):
                problems.append(f"{tag} {q.period}: monthly counts or range do not recompute")
            for field_name, column in (
                ("median_live_miss_pct", 1),
                ("median_frozen_miss_pct", 2),
                ("median_frozen_minus_live_move_pct", 3),
            ):
                recomputed += 1
                if not _close(getattr(q, field_name), float(np.median([r[column] for r in sel])), abs_=1e-7):
                    problems.append(f"{tag} {q.period} {field_name} does not recompute")

        o = m.overall
        lines.append(
            f"{tag}, {m.first_month} to {m.last_month}: with supply frozen the rebuild misses the published "
            f"monthly move by more in {o.frozen_farther_months} of {o.months} months; median miss "
            f"{o.median_frozen_miss_pct:.3f}% frozen vs {o.median_live_miss_pct:.3f}% live"
        )
        for rid in ("baseline", "freeze_supply", "no_rebalancing", "buy_and_hold"):
            st2 = (refs.get(rid) or runs[rid]).stats
            lines.append(
                f"{tag} {rid}, {ix.start_date} to {ix.end_date}: mean level gap "
                f"{st2.mean_abs_level_gap_pct:.3f}%, mean daily error {st2.mean_abs_daily_error_pp:.4f} pp"
            )
    if not named <= {int(a) for a in ab.assets}:
        problems.append("an asset id in the file has no symbol")
    if problems:
        return _bad(name, f"{len(problems)} problems, first: {problems[0]}", *lines)
    return _ok(
        name,
        f"{recomputed} statistics, the monthly counts and every per-month miss recomputed from the exported "
        "levels and the published levels; runs sharing a supply setting match to the first rebalance",
        *lines,
        ABLATION_LIMIT,
    )


# What the fingerprint must cover, stated here separately from heft.fingerprint so that a table or a column
# cannot be dropped without this check noticing:
#   section -> table -> (columns, the manifest row count the table must equal)
FINGERPRINT_TABLES: dict[str, dict[str, tuple[str, str]]] = {
    "core": {
        "index_level": ("index_code as_of_date value", "index_snapshot"),
        "index_update_time": ("index_code as_of_date published_update_time", "index_snapshot"),
        "index_constituent": ("index_code as_of_date asset_id weight units price_usd", "index_constituent"),
        "asset_price": (
            "asset_id as_of_date price market_cap circulating_supply total_supply",
            "asset_price",
        ),
        "listing_market_cap": ("as_of_date asset_id market_cap", "listing_snapshot"),
        "intraday_level": ("index_code update_time value n_members", "intraday_snapshot"),
        "intraday_constituent": ("index_code update_time asset_id weight units", "intraday_constituent"),
    },
    "selection": {"listing_selection": ("as_of_date asset_id cmc_rank exclusion_tags", "listing_snapshot")},
    "other_tags": {"listing_other_tags": ("as_of_date asset_id other_tags", "listing_snapshot")},
    "names": {
        "constituent_names": ("asset_id index_code as_of_date symbol name", "index_constituent"),
        "listing_names": ("asset_id as_of_date symbol name", "listing_snapshot"),
    },
}
FINGERPRINT_FROM_EXPORT = ("index_level", "intraday_level")  # the tables the export holds in full, exactly


def _export_rows(export: Path) -> dict[str, dict[str, list[list[Any]]]]:
    """The fingerprint rows that the export carries completely and unrounded, grouped into partitions."""
    out: dict[str, dict[str, list[list[Any]]]] = {t: {} for t in FINGERPRINT_FROM_EXPORT}
    for code in CODES:
        s: IndexSeries = _load(export, f"series/{code}.json", IndexSeries)
        for day, value in zip(s.dates, s.published_value, strict=True):
            if value is not None:
                out["index_level"].setdefault(f"{code}/{day[:7]}", []).append([code, day, value])
    cf: Conformance = _load(export, "conformance.json", Conformance)
    for w in cf.intraday.windows:
        for (
            point
        ) in w.points:  # a window is centred on 00:00 of its date: an afternoon time is the evening before
            on = date.fromisoformat(w.date) - timedelta(days=1 if point.time >= "12:00:00" else 0)
            row = [w.index_code, f"{on.isoformat()}T{point.time}.000Z", point.value, point.n_members]
            out["intraday_level"].setdefault(f"{w.index_code}/{w.date}", []).append(row)
    return out


def check_fingerprint(export: Path) -> Check:
    """What can be checked about fingerprint.json from the export alone."""
    name = "value fingerprint"
    fp: Fingerprint = _load(export, "fingerprint.json", Fingerprint)
    manifest: Manifest = _load(export, "manifest.json", Manifest)
    prov: Provenance = _load(export, "provenance.json", Provenance)
    rp: Replica = _load(export, "replica.json", Replica)
    problems: list[str] = []
    if (fp.algorithm, fp.number_format) != ("heft-values-2", "RFC 8785"):
        problems.append("unknown algorithm or number format")
    if list(fp.sections) != list(FINGERPRINT_TABLES):
        problems.append("the sections are not core, selection, other_tags and names")
    for section, tables in FINGERPRINT_TABLES.items():
        got = fp.sections.get(section)
        if got is None:
            continue
        if sorted(got.tables) != sorted(tables):
            problems.append(f"{section}: the tables are not the expected ones")
            continue
        for table, (columns, counted_as) in tables.items():
            t = got.tables[table]
            if t.columns != columns.split():
                problems.append(f"{table}: columns differ")
            if t.rows != sum(p.rows for p in t.partitions.values()):
                problems.append(f"{table}: partition rows do not add up")
            if t.rows != manifest.row_counts[counted_as]:
                problems.append(
                    f"{table}: {t.rows} rows, the manifest counts {manifest.row_counts[counted_as]}"
                )
        if section_hash(section, got.tables) != got.sha256:
            problems.append(f"{section}: the section fingerprint does not follow from its partitions")
    combined = overall_hash(fp.algorithm, fp.scope, {n: s.sha256 for n, s in fp.sections.items()})
    if combined != fp.overall:
        problems.append("the overall fingerprint does not follow from the scope and the section fingerprints")
    # The earlier format of the same values, which the unseen-data registration recorded. Without the archive:
    # its core and names are the sections above, and its overall follows from its own three section hashes.
    old = fp.legacy_format
    if old is None:
        problems.append("the legacy-format record is missing")
    else:
        if old.algorithm != "heft-values-1" or list(old.sections) != ["core", "selection", "names"]:
            problems.append("the legacy format is not heft-values-1 with core, selection and names")
        else:
            for n in ("core", "names"):
                if n in fp.sections and old.sections[n] != fp.sections[n].sha256:
                    problems.append(f"legacy format: {n} is not the same hash as the {n} section")
        if overall_hash(old.algorithm, fp.scope, old.sections) != old.overall:
            problems.append("the legacy overall does not follow from the scope and the legacy sections")
    if problems or old is None:  # the rest assumes the structure is sound
        return _bad(name, f"{len(problems)} problems, first: {problems[0]}")

    core = fp.sections["core"].tables
    rebuilt = _export_rows(export)
    rehashed = 0
    for table, parts in rebuilt.items():
        published = core[table].partitions
        if sorted(parts) != sorted(published):
            problems.append(f"{table}: the export's partitions are not the fingerprint's")
        for part in sorted(set(parts) & set(published)):
            rows = sorted(parts[part], key=lambda r: (r[0], r[1]))
            rehashed += len(rows)
            if len(rows) != published[part].rows or fingerprint_digest(rows) != published[part].sha256:
                problems.append(f"{table} {part}: the export's values do not hash to the published partition")

    scope = fp.scope
    stamps = sorted({row[1] for rows in rebuilt["intraday_level"].values() for row in rows})
    named = {n.asset_id for n in rp.ingested_for_replica}
    for code in CODES:
        named |= {int(a) for a in _load(export, f"attribution/{code}.json", IndexAttribution).assets}
    named |= {int(a) for a in _load(export, "ablation.json", Ablation).assets}
    dates = scope.listing_dates
    consistent = {
        "method version": scope.method_version == manifest.method_version,
        "date range": scope.date_range == manifest.date_range,
        "listing dates": dates == sorted(prov.listings)
        and dates == sorted(core["listing_market_cap"].partitions)
        and dates == sorted(fp.sections["selection"].tables["listing_selection"].partitions)
        and dates == sorted(fp.sections["other_tags"].tables["listing_other_tags"].partitions),
        "5-minute timestamps": scope.intraday_timestamps == stamps and scope.intraday_interval == "5m",
        "asset ids": scope.asset_ids == sorted(int(p) for p in core["asset_price"].partitions)
        and named <= set(scope.asset_ids) | set(scope.member_ids_without_price),
    }
    problems += [f"scope: the {what} disagree with the export" for what, ok in consistent.items() if not ok]

    lines = [f"overall {fp.overall}"]
    lines += [f"{n} {s.sha256}" for n, s in fp.sections.items()]
    lines.append(
        f"legacy overall {old.overall} ({old.algorithm}, the format the unseen-data registration recorded): "
        "follows from its section hashes; core and names are the hashes above; its selection hash is not "
        "recomputed here"
    )
    lines.append(
        f"scope: {scope.method_version}, {scope.date_range[0]} to {scope.date_range[1]}, "
        f"{len(scope.asset_ids)} assets with prices, {len(scope.listing_dates)} listing dates, "
        f"{len(scope.intraday_timestamps)} 5-minute timestamps"
    )
    unseen_problems, unseen_lines = _check_unseen(export)
    problems += unseen_problems
    if problems:
        return _bad(name, f"{len(problems)} problems, first: {problems[0]}", *lines, *unseen_lines)
    others = [t for t in core if t not in FINGERPRINT_FROM_EXPORT]
    return _ok(
        name,
        "the section fingerprints follow from their partitions and combine into the overall one; "
        f"{rehashed:,} rows in {len(FINGERPRINT_FROM_EXPORT)} of {len(core)} core tables (daily and 5-minute "
        "index levels) re-hashed from the export to the published partitions",
        *lines,
        f"limit: NOT re-hashed without the archive: core {', '.join(others)};",
        "also all of selection, other_tags and names. The next line says why:",
        "the export holds those values only in part or not at all, and quote inputs rounded, so it cannot "
        "give the same bytes",
        *unseen_lines,
    )


# ---- the unseen-data test (checked as part of the value fingerprint) --------------------------------------

PREREG = REPO / "prereg"  # the registration and its results folder, where a checkout has them


def _unseen_scorable_from(rebalance: date, test_id: str) -> date:
    if test_id.split(".")[0] in K.UNSEEN_MONTH_CHECKS:
        following = date(rebalance.year + (rebalance.month == 12), rebalance.month % 12 + 1, 1)
        return following + timedelta(days=K.UNSEEN_MONTH_LAG_DAYS)
    return rebalance + timedelta(days=K.UNSEEN_REBALANCE_LAG_DAYS)


def _unseen_grade(test: dict[str, Any], row: dict[str, Any]) -> str | None:
    """The status the registration gives a row's own value, or None if the row does not hang together."""
    value = row.get("value")
    if row["result"] == "not scorable":
        return "unscorable" if value is None and row.get("reason") else None
    if value is None:
        return None
    if test["kind"] == "deterministic":
        return "pass" if value is True else "fail"
    if test["kind"] == "level":
        if isinstance(value, bool) or not isinstance(value, int | float):
            return None
        ok = value >= test["bound"] if test["direction"] == "at_least" else value <= test["bound"]
        return "pass" if ok else "fail"
    held, months, p = row.get("months_held"), row.get("scored_months"), test["p"]
    if (
        not isinstance(held, int)
        or not isinstance(months, int)
        or not 0 <= held <= months
        or months < 1
        or row.get("this_month") != ("held" if value else "did not hold")
    ):
        return None
    tail = sum(math.comb(months, i) * p**i * (1 - p) ** (months - i) for i in range(held + 1))
    if not _close(float(row.get("probability_of_this_few_or_fewer", -1)), tail, abs_=1e-12):
        return None
    if (1 - p) ** months >= K.UNSEEN_ALPHA:
        return "cannot_reject_yet"
    return "fail" if tail < K.UNSEEN_ALPHA else "pass"


def _check_unseen(export: Path) -> tuple[list[str], list[str]]:
    """The unseen-data view against the registration it names and the result files it copies. Returns
    (problems, summary lines)."""
    raw = json.loads((export / "unseen.json").read_text())
    # before anything else, and whatever else is wrong: no dry run may be shown
    for entry in raw.get("results", []):
        inner = json.loads(entry.get("text") or "{}")
        if entry.get("in_sample_dry_run") is not False or inner.get("in_sample_dry_run") is not False:
            return [f"unseen: {entry.get('file')} is a dry run, or is not marked as a real result"], []
    view: UnseenData = _load(export, "unseen.json", UnseenData)
    problems: list[str] = []
    text = view.registration.text
    digest = hashlib.sha256(text.encode()).hexdigest()
    if digest != K.UNSEEN_REGISTRATION_SHA256 or view.registration.sha256 != digest:
        return ["unseen: the registration text does not hash to the registered fingerprint"], []
    reg = json.loads(text)
    model = reg["model"]
    held = view.registration
    if (
        held.name,
        held.written_utc,
        held.condition,
        held.method_version,
        held.pairing_k,
        held.variant,
        held.method_description,
        held.change_policy,
        held.first_eligible_rebalance,
        held.in_sample_data,
        held.in_sample_fingerprint,
    ) != (
        reg["registration"],
        reg["written_utc"],
        reg["valid_as_a_pre_registration_only_if"],
        model["method_version"],
        model["pairing_k"],
        model["variant"],
        model["description"],
        model["change_policy"],
        reg["first_eligible_rebalance"],
        reg["in_sample"]["data"],
        reg["in_sample"]["fingerprint_overall"],
    ):
        problems.append("unseen: what is shown about the registration is not what it says")
    tests = {t["id"]: t for t in reg["tests"]}
    ids = [c.id for c in view.checks]
    if len(tests) != K.UNSEEN_CHECKS or ids != [t["id"] for t in reg["tests"]]:
        return [*problems, "unseen: the checks are not the registered ones, in order"], []
    first = date.fromisoformat(reg["first_eligible_rebalance"])
    stated = {
        "rebalance": reg["scorable_from"][f"rebalance_stage_for_{first.isoformat()}"],
        "month": reg["scorable_from"][f"month_stage_for_{first.isoformat()}"],
    }
    for c in view.checks:
        t = tests[c.id]
        stage = "month" if c.id.split(".")[0] in K.UNSEEN_MONTH_CHECKS else "rebalance"
        if (c.kind, c.claim, c.metric, c.direction, c.history_units) != (
            t["kind"],
            t["claim"],
            t["metric"],
            t.get("direction"),
            t["history_units"],
        ) or (c.bound, c.held_in_history, c.historical_rate, c.months_needed_to_reject) != (
            t.get("bound"),
            t.get("yes"),
            t.get("p"),
            t.get("months_needed_to_reject"),
        ):
            problems.append(f"unseen {c.id}: a threshold or description is not the registration's")
        if (
            c.stage != stage
            or c.scorable_from != _unseen_scorable_from(first, c.id).isoformat()
            or c.scorable_from != stated[stage]
        ):
            problems.append(f"unseen {c.id}: the stage or scorable-from date is not the registration's")

    # the result files: each is what its hash says, a real result of this registration, named as it was scored
    records: list[tuple[str, dict[str, Any]]] = []
    _once(problems, "unseen result files", [r.file for r in view.results])
    for entry in view.results:
        record = json.loads(entry.text)
        where = f"unseen {entry.file}"
        if hashlib.sha256(entry.text.encode()).hexdigest() != entry.sha256:
            problems.append(f"{where}: its text does not match its hash")
        stamp = str(record["scored_at"]).replace("-", "").replace(":", "")
        if (
            record["registration"] != reg["registration"]
            or record["registration_sha256"] != digest
            or entry.file != f"{record['rebalance']}-{stamp}.json"
            or (entry.rebalance, entry.scored_at) != (record["rebalance"], record["scored_at"])
            or entry.eligible_rebalances_without_a_result != record["eligible_rebalances_without_a_result"]
        ):
            problems.append(f"{where}: not a result of this registration under its own name")
        rebalance = date.fromisoformat(record["rebalance"])
        if rebalance.day != 1 or rebalance < first:
            problems.append(f"{where}: {rebalance} is not an eligible rebalance")
        _once(problems, f"{where} checks", [row["id"] for row in record["tests"]])
        for row in record["tests"]:
            if row["id"] not in tests:
                problems.append(f"{where}: {row['id']} is not a registered check")
                continue
            if row["result"] == "pending":
                continue
            earliest = _unseen_scorable_from(rebalance, row["id"])
            if date.fromisoformat(record["scored_at"][:10]) < earliest:
                problems.append(
                    f"{where}: {row['id']} shows a result before its scorable-from date {earliest}"
                )
            grade = _unseen_grade(tests[row["id"]], row)
            if grade is None or K.UNSEEN_STATUS.get(row["result"]) != grade:
                problems.append(
                    f"{where}: {row['id']} says {row['result']}, which its own figures do not give"
                )
        records.append((entry.file, record))
    if problems:
        return problems, []

    # what the page shows for each check is exactly what the files hold
    records.sort(key=lambda r: (r[1]["rebalance"], r[1]["scored_at"], r[0]))
    for c in view.checks:
        want: list[tuple[Any, ...]] = []
        counted: set[str] = set()
        for name, record in records:
            for row in record["tests"]:
                if row["id"] != c.id or row["result"] == "pending":
                    continue
                want.append(
                    (
                        record["rebalance"],
                        record["scored_at"],
                        name,
                        K.UNSEEN_STATUS[row["result"]],
                        record["rebalance"] not in counted,
                        row.get("value"),
                        row.get("reason"),
                        row.get("this_month"),
                        row.get("months_held"),
                        row.get("scored_months"),
                        row.get("probability_of_this_few_or_fewer"),
                    )
                )
                counted.add(record["rebalance"])
        shown = [
            (
                o.rebalance,
                o.scored_at,
                o.file,
                o.result,
                o.counts,
                o.value,
                o.reason,
                o.this_month,
                o.months_held,
                o.scored_months,
                o.probability,
            )
            for o in c.outcomes
        ]
        if shown != want:
            problems.append(f"unseen {c.id}: the outcomes shown are not the ones the result files hold")
        counting = [w for w in want if w[4]]
        if c.status != (counting[-1][3] if counting else "pending"):
            problems.append(f"unseen {c.id}: shown as {c.status}, which no recorded result gives")

    # where the checkout has the folder: every file in it is shown, byte for byte, and nothing else is
    if (PREREG / "unseen-rebalance-v1.json").exists():
        folder = PREREG / "results"
        on_disk = {p.name: p.read_bytes() for p in (sorted(folder.glob("*.json")) if folder.exists() else [])}
        in_view = {r.file: r.text.encode() for r in view.results}
        for name in sorted(on_disk.keys() - in_view.keys()):
            problems.append(f"unseen {name}: a result in prereg/results/ is not shown")
        for name in sorted(in_view.keys() - on_disk.keys()):
            problems.append(f"unseen {name}: shown, but there is no such file in prereg/results/")
        for name in sorted(on_disk.keys() & in_view.keys()):
            if on_disk[name] != in_view[name]:
                problems.append(f"unseen {name}: differs from its file in prereg/results/")
        if (PREREG / "unseen-rebalance-v1.json").read_bytes() != text.encode():
            problems.append("unseen: the registration shown differs from the file in prereg/")
        against = f"compared with prereg/results/ ({len(on_disk)} files)"
    else:
        against = "prereg/ is not available here, so the results were not compared with the folder"
    pending = sum(c.status == "pending" for c in view.checks)
    lines = [
        f"unseen-data registration: the text re-hashes to {digest[:16]}; its {len(view.checks)} checks, "
        f"thresholds and dates are shown as written; {len(view.results)} result files, {pending} checks "
        f"pending; {against}"
    ]
    return problems, lines


def check_fingerprint_archive(paths: Paths, export: Path) -> Check:
    """The whole fingerprint again, from the archived responses, normalised afresh."""
    name = "value fingerprint from the archive"
    published: Fingerprint = _load(export, "fingerprint.json", Fingerprint)
    try:
        with rebuilt_from_archive(paths.root) as conn:
            computed = compute_fingerprint(conn)
            labels = asset_labels(conn)
    except (ArchiveError, ValueError) as exc:
        return _bad(name, str(exc))
    report, same = render_comparison(published, computed, labels)
    if not same:
        return _bad(name, "the archive's values do not give fingerprint.json", *report.splitlines())
    rows = sum(t.rows for s in computed.sections.values() for t in s.tables.values())
    return _ok(
        name,
        f"every section recomputed from the archived responses ({rows:,} fingerprinted rows) equals "
        "fingerprint.json",
        f"overall {computed.overall}",
        *([f"legacy overall {old.overall} ({old.algorithm})"] if (old := computed.legacy_format) else []),
    )


def check_alignment(export: Path) -> Check:
    """The pairing guard: every listing is the snapshot stamped D+1, and the recorded pairing is coherent."""
    name = "listing alignment"
    al: Alignment = _load(export, "alignment.json", Alignment)
    cf: Conformance = _load(export, "conformance.json", Conformance)
    rp: Replica = _load(export, "replica.json", Replica)
    prov: Provenance = _load(export, "provenance.json", Provenance)
    series = {c: _load(export, f"series/{c}.json", IndexSeries) for c in CODES}
    attr = {c: _load(export, f"attribution/{c}.json", IndexAttribution) for c in CODES}
    problems: list[str] = []
    for what, stored, own in (
        ("max_median_gap", al.max_median_gap, K.ALIGNMENT_MAX_MEDIAN_GAP),
        ("min_separation", al.min_separation, K.ALIGNMENT_MIN_SEPARATION),
        ("rank_stamp_offset", al.rank_stamp_offset, K.RANK_STAMP_OFFSET),
    ):
        if stored != own:
            problems.append(f"the stored {what} is {stored}, not the verifier's {own}")
    _once(problems, "alignment listing dates", [a.listing_date for a in al.dates])

    # the exported quote market caps, as the attribution file already publishes them (mcap_now / mcap_prev)
    known: dict[tuple[int, str], float] = {}
    for c in CODES:
        dates = series[c].dates
        pos = {d: i for i, d in enumerate(dates)}
        for day, d in attr[c].days.items():
            before = dates[pos[day] - 1]
            for a, now, prev in zip(d.asset_id, d.mcap_now, d.mcap_prev, strict=True):
                if now is not None:
                    known[(a, day)] = now
                if prev is not None:
                    known[(a, before)] = prev

    cols = {-1: "quote_mcap_m1", 0: "quote_mcap_0", 1: "quote_mcap_p1", 2: "quote_mcap_p2"}
    medians: list[float] = []
    worst_sep = math.inf
    cross = bad_cross = 0
    for ad in al.dates:
        day = date.fromisoformat(ad.listing_date)
        if ad.stamp_date != (day + timedelta(days=1)).isoformat():
            problems.append(f"{ad.listing_date}: the stamp date is not D+1")
        if len(ad.listing_mcap) != len(ad.asset_id) or any(
            len(getattr(ad, c)) != len(ad.asset_id) for c in cols.values()
        ):
            problems.append(f"{ad.listing_date}: evidence arrays differ in length")
            continue
        got: dict[int, tuple[int, float, float]] = {}
        # all four stamps are compared: leaving one out would loosen the separation the pairing is held to
        if [st.offset for st in ad.stats] != K.ALIGNMENT_OFFSETS:
            problems.append(f"{ad.listing_date}: the offsets measured are not the verifier's four")
        for st in ad.stats:
            q = getattr(ad, cols[st.offset])
            gaps = [
                abs(a / v - 1) for a, v in zip(ad.listing_mcap, q, strict=True) if v is not None and v > 0
            ]
            med = float(np.median(gaps)) if gaps else 1.0
            share = sum(1 for g in gaps if g < K.ALIGNMENT_NEAR_GAP) / len(gaps) if gaps else 0.0
            if (
                st.n != len(gaps)
                or not _close(st.median_abs_gap, med, abs_=1e-12)
                or not _close(st.share_within_0p1pct, share, abs_=1e-12)
            ):
                problems.append(f"{ad.listing_date} offset {st.offset:+d}: the statistics do not recompute")
            got[st.offset] = (len(gaps), med, share)
            for a, v in zip(ad.asset_id, q, strict=True):
                stamp = (day + timedelta(days=st.offset)).isoformat()
                if v is not None and (a, stamp) in known:
                    cross += 1
                    if not _close(v, known[(a, stamp)], abs_=0.0, rel=1e-9):
                        bad_cross += 1
        n1, m1, _ = got[1]
        usable = {o: v[1] for o, v in got.items() if v[0] >= K.ALIGNMENT_MIN_NAMES_TO_COMPARE}
        if n1 < K.ALIGNMENT_MIN_NAMES_PAIRED:
            problems.append(f"{ad.listing_date}: only {n1} names at the paired stamp")
        if m1 > K.ALIGNMENT_MAX_MEDIAN_GAP:
            problems.append(
                f"{ad.listing_date}: median gap at stamp D+1 is {100 * m1:.3f}%, "
                f"above {100 * K.ALIGNMENT_MAX_MEDIAN_GAP:.2f}%"
            )
        if usable and min(usable, key=lambda o: usable[o]) != 1:
            problems.append(f"{ad.listing_date}: stamp D+1 is not the closest")
        if ad.best_offset != (min(usable, key=lambda o: usable[o]) if usable else None):
            problems.append(f"{ad.listing_date}: the recorded best offset does not recompute")
        others = [v for o, v in usable.items() if o != 1]
        if others and m1 > 0:
            worst_sep = min(worst_sep, min(others) / m1)
            if min(others) / m1 < K.ALIGNMENT_MIN_SEPARATION:
                problems.append(
                    f"{ad.listing_date}: the next-best offset is only {min(others) / m1:.1f}x worse"
                )
        medians.append(m1)
    if bad_cross:
        problems.append(f"{bad_cross} quote market caps differ from the exported attribution inputs")
    if cross == 0:
        problems.append("no quote market cap could be cross-checked against the attribution export")

    # the recorded pairing is one value everywhere, and every rebalance maps to the listing it should
    k = al.rank_stamp_offset
    if {cf.rank_stamp_offset, rp.rank_stamp_offset, prov.rank_stamp_offset} != {k}:
        problems.append(
            "the recorded quote-stamp offset differs between alignment, conformance, replica and provenance"
        )
    listing_dates = {ad.listing_date for ad in al.dates}
    rebalances = sorted(
        {
            d
            for c in CODES
            for d in series[c].dates[:1] + [x for x in series[c].dates[1:] if x.endswith("-01")]
        }
    )
    if sorted(prov.listing_for_rebalance) != rebalances:
        problems.append("provenance maps a different set of rebalance dates than the index month starts")
    for r, listing in prov.listing_for_rebalance.items():
        if listing != (date.fromisoformat(r) + timedelta(days=k - 1)).isoformat():
            problems.append(f"{r}: mapped to the listing dated {listing}, not R{k - 1:+d}")
        if listing not in listing_dates or listing not in prov.listings:
            problems.append(
                f"{r}: the listing dated {listing} has no alignment evidence or archived reference"
            )
    for sel in cf.selection:
        if [d.date for d in sel.dates] != [r for r in rebalances if r in {x.date for x in sel.dates}] or len(
            sel.dates
        ) != len(rebalances):
            problems.append(f"{sel.index_code}: the selection audit is not one row per rebalance")
    for v in rp.variants:
        if [w.date for w in v.windows] != rebalances:
            problems.append(f"{v.index_code} {v.variant}: replica windows are not one per rebalance")
    if problems:
        return _bad(name, f"{len(problems)} problems, first: {problems[0]}")
    return _ok(
        name,
        f"{len(al.dates)} listings: each is the snapshot stamped D+1 (closest of four stamps on every date), "
        "recomputed from the exported market caps",
        f"median gap at stamp D+1: {100 * min(medians):.3f}% to {100 * max(medians):.3f}% "
        f"(limit {100 * K.ALIGNMENT_MAX_MEDIAN_GAP:.1f}%); "
        f"the next-best stamp is at least {worst_sep:.0f}x worse "
        f"(required {K.ALIGNMENT_MIN_SEPARATION:.0f}x)",
        f"{cross:,} quote market caps agree with the attribution file's own inputs",
        "pairing recorded in four files: the basket for rebalance R is selected from the listing with "
        f"quote stamp R{k:+d} (the listing dated R{k - 1:+d}); {len(prov.listing_for_rebalance)} "
        "rebalances, one listing each",
    )


def check_events_and_provenance(export: Path) -> Check:
    name = "supply events and provenance"
    ev: SupplyEvents = _load(export, "supply_events.json", SupplyEvents)
    headlines: Headlines = _load(export, "headlines.json", Headlines)
    prov: Provenance = _load(export, "provenance.json", Provenance)
    problems: list[str] = []
    threshold = K.SUPPLY_EVENT_THRESHOLD_BP
    if ev.threshold_bp != threshold:
        problems.append(f"the stored event threshold is {ev.threshold_bp} bp, not the verifier's {threshold}")
    _once(problems, "provenance dates", list(prov.dates), list(CODES))
    series = {c: _load(export, f"series/{c}.json", IndexSeries) for c in CODES}
    attribution = {c: _load(export, f"attribution/{c}.json", IndexAttribution) for c in CODES}
    if any(
        e.index_code not in CODES or e.as_of_date not in series[e.index_code].dates[1:] for e in ev.events
    ):
        problems.append("a supply event is dated outside its index's history")
    else:
        _check_event_rows(problems, ev, series, attribution)
    for e in ev.events:
        want = 1e4 * e.prior_weight_pct / 100.0 * e.supply_change_pct / 100.0
        if not _close(e.modelled_bp, want, abs_=1e-6, rel=1e-8) or abs(e.modelled_bp) < threshold:
            problems.append(f"event {e.index_code} {e.as_of_date} {e.symbol}: modelled impact is off")
    for s in headlines.event_summaries:
        n = sum(1 for e in ev.events if e.index_code == s.index_code)
        if n != s.events:
            problems.append(f"{s.index_code}: {n} events listed, headline says {s.events}")
    for rid, ref in prov.responses.items():
        if hashlib.sha256(ref.params_json.encode()).hexdigest() != ref.params_hash:
            problems.append(f"response {rid}: params_hash is not the hash of params_json")
        if ref.http_status != 200 or len(ref.sha256) != 64:
            problems.append(f"response {rid}: status or sha256 malformed")
    refs = 0
    for code in CODES:
        a: IndexAttribution = _load(export, f"attribution/{code}.json", IndexAttribution)
        for day in a.days:
            entry = prov.dates[code].get(day)
            if not entry:
                problems.append(f"{code} {day}: no provenance entry")
                continue
            for ref_id in entry[0] + entry[1]:
                refs += 1
                if str(ref_id) not in prov.responses:
                    problems.append(f"{code} {day}: response {ref_id} is not in provenance.json")
    if problems:
        return _bad(name, f"{len(problems)} problems, first: {problems[0]}")
    return _ok(
        name,
        f"{len(ev.events)} events recompute from weight x supply change, the series and the exported "
        f"supplies (14-day reversals included); {refs:,} provenance "
        f"references resolve across {len(prov.responses)} archived responses",
        "each response is listed with its endpoint, params hash, body sha256, fetch time, status and "
        "credit cost (references only; no response bodies are published)",
    )


# ---- the committed real-data fixture -------------------------------------------------------------


def load_panel_fixture(conn: sqlite3.Connection, fixture: Path = FIXTURE_PANEL) -> None:
    """Load the committed excerpt of the real normalised tables into an empty database."""
    data = json.loads(gzip.decompress(fixture.read_bytes()))
    conn.execute(
        "INSERT INTO raw_response (id, endpoint, params_hash, params_json, fetched_at,"
        " http_status, credit_count, sha256, body_path, body_bytes)"
        " VALUES (1,'fixture/panel_sample','-','{}','-',200,0,'-','-',0)"
    )
    conn.executemany("INSERT INTO index_snapshot VALUES (?,?,?,?,1)", data["index_snapshot"])
    conn.executemany(
        "INSERT INTO index_constituent (index_code, as_of_date, asset_id, weight, units,"
        " price_usd, symbol, name, raw_response_id) VALUES (?,?,?,?,?,?,?,?,1)",
        data["index_constituent"],
    )
    conn.executemany(
        "INSERT INTO asset_price (asset_id, as_of_date, price, market_cap, circulating_supply,"
        " total_supply, raw_response_id) VALUES (?,?,?,?,?,?,1)",
        data["asset_price"],
    )
    days: dict[int, list[str]] = {}
    for r in data["index_constituent"]:
        days.setdefault(r[2], []).append(r[1])
    conn.executemany("INSERT INTO asset VALUES (?,?,?)", [(i, min(d), max(d)) for i, d in days.items()])
    conn.commit()


def fixture_digest(workdir: Path) -> str:
    conn = connect(workdir / "fixture.sqlite")
    load_panel_fixture(conn)
    build_derived(conn)
    digest = derived_digest(conn)
    conn.close()
    return digest


def check_fixture() -> Check:
    name = "rebuild from the committed real-data excerpt"
    if not FIXTURE_PANEL.exists() or not FIXTURE_DIGEST.exists():
        return _skip(name, "tests/fixtures/panel_sample.* not found (run from a full checkout)")
    expected = FIXTURE_DIGEST.read_text().split()[0]
    with tempfile.TemporaryDirectory() as tmp:
        actual = fixture_digest(Path(tmp))
    if actual != expected:
        return _bad(name, f"derived digest {actual[:16]} differs from the committed {expected[:16]}")
    return _ok(
        name,
        "11 real days of both indices rebuilt into every derived table (reconciliation, attribution, "
        "error budget, supply events, rebalances, CMC20 divisor); digest matches the committed one",
        f"derived digest {actual[:16]}",
    )


# ---- the local archive (never committed) ---------------------------------------------------------


def check_archive_bodies(conn: sqlite3.Connection, archive: Archive) -> Check:
    name = "archive integrity"
    rows = conn.execute("SELECT id, sha256, body_path FROM raw_response ORDER BY id").fetchall()
    bad: list[str] = []
    total = 0
    for r in rows:
        path = archive.root / r["body_path"]
        try:
            body = gzip.decompress(path.read_bytes())
        except (OSError, EOFError, gzip.BadGzipFile):
            bad.append(f"#{r['id']}: unreadable")
            continue
        total += len(body)
        if sha256_hex(body) != r["sha256"]:
            bad.append(f"#{r['id']}: sha256 mismatch")
    if bad:
        return _bad(name, f"{len(bad)} of {len(rows)} stored bodies fail: {', '.join(bad[:5])}")
    return _ok(
        name,
        f"all {len(rows)} stored response bodies ({total / 1e6:.0f} MB uncompressed) re-hashed; "
        "every sha256 matches its record",
    )


def check_rebuild(paths: Paths, export: Path, manifest: Manifest) -> Check:
    """Rebuild every table from the archive into a scratch database and compare."""
    name = "rebuild from the archive"
    src = connect(paths.db)
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        conn = connect(work / "rebuild.sqlite")
        conn.execute("ATTACH DATABASE ? AS src", (str(paths.db),))
        # Only the responses the published export can derive from. Copying just these also means that
        # anything in the export that still read a capture-only or superseded response would fail here.
        conn.execute(
            f"INSERT INTO raw_response SELECT * FROM src.raw_response WHERE {published_responses_sql('src.')}"
        )
        conn.commit()
        conn.execute("DETACH DATABASE src")
        archive = Archive(paths.archive, conn)
        normalize_all(conn, archive)
        build_derived(conn)
        problems: list[str] = []
        if archive_digest(conn) != manifest.archive_digest:
            problems.append("archive digest differs from the committed manifest")
        rebuilt = derived_digest(conn)
        if rebuilt != manifest.derived_digest:
            problems.append("rebuilt derived digest differs from the committed manifest")
        if rebuilt != derived_digest(src):
            problems.append("rebuilt derived tables differ from the local database's")
        out = work / "export"
        export_all(conn, out)
        mismatched = [
            f
            for f, entry in manifest.files.items()
            if hashlib.sha256((out / f).read_bytes()).hexdigest() != entry.sha256
        ]
        if mismatched:
            problems.append(f"re-exported files differ from the committed ones: {', '.join(mismatched)}")
        counts = {t: conn.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0] for t in ("attribution",)}
        conn.close()
    src.close()
    if problems:
        return _bad(name, "; ".join(problems))
    return _ok(
        name,
        "all normalised and derived tables rebuilt from the archive alone; the archive digest, the "
        "derived digest and every exported file match the committed manifest",
        f"{counts['attribution']:,} attribution rows; archive digest {manifest.archive_digest[:16]}, "
        f"derived digest {manifest.derived_digest[:16]}",
    )


# ---- orchestration --------------------------------------------------------------------------------


def _crashed(name: str, exc: BaseException) -> Check:
    message = " ".join(str(exc).split())[:200]
    return _bad(name, f"check crashed: {type(exc).__name__}: {message}")


def run_isolated(name: str, check: Callable[[], Check]) -> Check:
    """Run one check so that nothing it raises can stop the others. A crash is a failure: never a pass and
    never a skip."""
    try:
        return check()
    except Exception as exc:
        return _crashed(name, exc)


# every check of the export, by the name it reports under, in the order they are shown
EXPORT_CHECKS: tuple[tuple[str, str], ...] = (
    ("export files", "check_export_files"),
    ("headline numbers", "check_headlines"),
    ("attribution by hand", "check_attribution"),
    ("error budget", "check_budget"),
    ("methodology conformance", "check_conformance"),
    ("period attribution", "check_period_attribution"),
    ("first-principles replica", "check_replica"),
    ("input ablation", "check_ablation"),
    ("listing alignment", "check_alignment"),
    ("supply events and provenance", "check_events_and_provenance"),
    ("value fingerprint", "check_fingerprint"),
)
ARCHIVE_CHECKS = ("archive integrity", "rebuild from the archive", "value fingerprint from the archive")


def _export_check(function: str, export_dir: Path) -> Callable[[], Check]:
    check: Callable[[Path], Check] = globals()[function]  # looked up when run, so each name is the live one
    return lambda: check(export_dir)


def run_export_checks(export_dir: Path) -> list[Check]:
    """All of them, whatever happens to any one: a failed or crashed check does not stop the rest."""
    return [run_isolated(name, _export_check(function, export_dir)) for name, function in EXPORT_CHECKS]


def _archive_comparison(name: str, paths: Paths, export: Path, manifest: Manifest) -> Callable[[], Check]:
    if name == "rebuild from the archive":
        return lambda: check_rebuild(paths, export, manifest)
    return lambda: check_fingerprint_archive(paths, export)


def run_offline(paths: Paths, export_dir: Path | None) -> list[Check]:
    checks: list[Check] = []
    manifest: Manifest | None = None
    if export_dir is None:
        checks.append(_skip("export files", "no export found (run `heft export`)"))
    else:
        checks += run_export_checks(export_dir)
        try:
            manifest = Manifest.model_validate_json((export_dir / "manifest.json").read_text())
        except (OSError, ValueError):
            manifest = None  # already a failure of "export files"
    checks.append(run_isolated("rebuild from the committed real-data excerpt", check_fixture))
    if not paths.db.exists() or not paths.archive.exists():
        why = (
            f"no local archive at {paths.root} (it is never committed; `heft ingest` with an API key "
            "builds it, so these checks run only where it exists)"
        )
        checks += [_skip(n, why) for n in ARCHIVE_CHECKS]
        return checks

    def bodies() -> Check:
        conn = connect(paths.db)
        try:
            return check_archive_bodies(conn, Archive(paths.archive, conn))
        finally:
            conn.close()

    checks.append(run_isolated("archive integrity", bodies))
    for name in ARCHIVE_CHECKS[1:]:
        if export_dir is None:
            checks.append(_skip(name, "needs an export to compare with"))
        elif manifest is None:
            checks.append(_bad(name, "the export has no readable manifest to compare with"))
        else:
            checks.append(run_isolated(name, _archive_comparison(name, paths, export_dir, manifest)))
    return checks


# ---- keyless re-derivation ------------------------------------------------------------------------

KEYLESS_WINDOW_DAYS = 355  # keyless daily history is capped at 12 months; leave a margin
LEVEL_TOLERANCE_PCT = {"cmc100": 0.5, "cmc20": 1.0}  # the engine's regression thresholds


def decomposition_checks(conn: sqlite3.Connection, window: str = "keyless 12 months") -> list[Check]:
    """Decompose the loaded history of each index and judge it against the engine's thresholds."""

    def one(code: str) -> Callable[[], Check]:
        return lambda: _redecompose(conn, code, window)

    return [run_isolated(f"{code.upper()} re-derived from keyless data", one(code)) for code in CODES]


def _redecompose(conn: sqlite3.Connection, code: str, window: str) -> Check:
    first, last = conn.execute(
        "SELECT MIN(as_of_date), MAX(as_of_date) FROM index_snapshot WHERE index_code=?",
        (code,),
    ).fetchone()
    if first is None or first == last:
        return _bad(f"{code} re-derivation", "no index history was returned")
    d = decompose(conn, code, window, first, last)
    cum = [
        r[0]
        for r in conn.execute(
            "SELECT cumulative_level_residual FROM reconciliation WHERE index_code=? AND method=?"
            " ORDER BY as_of_date",
            (code, PRIMARY),
        )
    ]
    resid = np.array(
        [
            r[0]
            for r in conn.execute(
                "SELECT residual FROM reconciliation WHERE index_code=? AND method=? ORDER BY as_of_date",
                (code, PRIMARY),
            )
        ]
    )
    pub = np.array(
        [
            r[0]
            for r in conn.execute(
                "SELECT published_return FROM reconciliation WHERE index_code=? AND method=?"
                " ORDER BY as_of_date",
                (code, PRIMARY),
            )
        ]
    )
    corr = float(np.corrcoef(pub + resid, pub)[0, 1])
    err = 100 * cum[-1]
    rebuilt = d.price_only_return_pct + d.supply_points
    # a short window has too little variation for a 0.999 correlation to be meaningful
    ok = abs(err) < LEVEL_TOLERANCE_PCT[code] and corr > (0.999 if len(pub) >= 200 else 0.99)
    line = (
        f"published {d.published_return_pct:+.2f}% | rebuilt {rebuilt:+.2f}% "
        f"(price {d.price_only_return_pct:+.2f}% + supply {d.supply_points:+.2f} pts) | "
        f"open residual {d.residual_points:+.2f} pts | level error {err:+.3f}% | "
        f"daily correlation {corr:.4f}"
    )
    make = _ok if ok else _bad
    return make(
        f"{code.upper()} re-derived from keyless data",
        f"{first} to {last}: " + ("reconciles to the published index" if ok else "does NOT reconcile"),
        line,
    )


async def run_keyless(
    progress: Callable[[str], None], interval: float = 0.9, today: date | None = None
) -> list[Check]:
    end = today or datetime.now(UTC).date()
    start = end - timedelta(days=KEYLESS_WINDOW_DAYS)
    t0 = time.monotonic()
    try:
        return await _run_keyless(progress, interval, start, end, t0)
    except Exception as exc:  # a failed fetch is a failed check, and the offline results are still reported
        return [_crashed("keyless fetch", exc)]


async def _run_keyless(
    progress: Callable[[str], None], interval: float, start: date, end: date, t0: float
) -> list[Check]:
    with tempfile.TemporaryDirectory() as tmp:
        conn = connect(Path(tmp) / "keyless.sqlite")
        archive = Archive(Path(tmp) / "archive", conn)
        async with CMCClient(archive, keyless=True, min_interval=interval, max_attempts=12) as client:
            for code in CODES:
                await ingest_index(client, archive, code, start, end, progress=progress)
            normalize_all(conn, archive)
            ids = constituent_id_union(conn)
            progress(f"{len(ids)} constituents; fetching their daily prices ({start} to {end})")
            await ingest_prices(client, archive, ids, start, end, progress=progress)
            requests, retries = client.requests_made, client.retries
        normalize_all(conn, archive)
        build_derived(conn)
        checks = decomposition_checks(conn)
        conn.close()
    checks.append(
        _ok(
            "keyless fetch",
            f"{requests} requests, {retries} retried after rate limits, {time.monotonic() - t0:.0f}s; "
            "no API key read or sent",
        )
    )
    return checks


# ---- rendering ------------------------------------------------------------------------------------

MARK = {"pass": "PASS", "fail": "FAIL", "skip": "SKIP"}


def render(checks: list[Check]) -> str:
    lines: list[str] = []
    for c in checks:
        lines.append(f"[{MARK[c.status]}] {c.name}")
        if c.detail:
            lines.append(f"       {c.detail}")
        lines.extend(f"       - {f}" for f in c.figures)
    passed = sum(c.status == "pass" for c in checks)
    failed = sum(c.status == "fail" for c in checks)
    skipped = sum(c.status == "skip" for c in checks)
    lines.append("")
    lines.append(
        f"RESULT: {'FAIL' if failed else 'PASS'}  ({passed} passed, {failed} failed, {skipped} skipped)"
    )
    return "\n".join(lines)


def exit_code(checks: list[Check]) -> int:
    return 1 if any(c.status == "fail" for c in checks) else 0


def progress_printer() -> Callable[[str], None]:
    def show(msg: str) -> None:
        # the ingest helpers also report archived credit counts, which mean nothing without a key
        print(f"  .. {msg.split(' credits so far')[0]}", file=sys.stderr, flush=True)

    return show


def copy_tree(src: Path, dst: Path) -> None:  # used by tests that tamper with a scratch copy
    shutil.copytree(src, dst)
