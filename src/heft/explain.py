# ruff: noqa: E501  (the output is prose-like lines of arithmetic)
"""`heft verify --explain INDEX DATE`: the worked arithmetic behind one day, read only from the export.

The terminal twin of the explorer's "show the work" panel. For one index and one date it recomputes,
from the raw inputs stored in the export, each constituent's market-cap growth, contribution and
relative contribution, then the day's reconciliation, and marks every line as matching the export or
not. No key, no network, nothing outside the export directory is read.
"""

from __future__ import annotations

from pathlib import Path

from heft.export_schema import (
    IndexAttribution,
    IndexSeries,
    Manifest,
    Provenance,
)

PRIMARY = "mcap_basis_published"
CODES = ("cmc100", "cmc20")


class ExplainError(Exception):
    """A bad index or date (the message says which, and what is available)."""


def _close(a: float, b: float, abs_: float, rel: float = 0.0) -> bool:
    return abs(a - b) <= abs_ + rel * abs(b)


def _bp(x: float) -> str:
    return f"{'+' if x >= 0 else '-'}{abs(1e4 * x):,.2f} bp"


def _pct(x: float, d: int = 4) -> str:
    return f"{'+' if x >= 0 else '-'}{abs(100 * x):.{d}f}%"


def _num(x: float | None) -> str:
    return "n/a" if x is None else f"{x:,.10g}"


class _Tally:
    def __init__(self) -> None:
        self.checked = 0
        self.bad: list[str] = []

    def mark(self, ok: bool, what: str) -> str:
        self.checked += 1
        if not ok:
            self.bad.append(what)
        return "ok" if ok else "MISMATCH"


def explain(export: Path, code: str, date: str, top: int = 10) -> tuple[str, bool]:
    """Return (text, all lines match). `top` = how many constituents to work through in full (0 = all);
    every constituent is recomputed either way, and any mismatch is always printed."""
    if code not in CODES:
        raise ExplainError(f"unknown index {code!r}; choose one of {', '.join(CODES)}")
    attr = IndexAttribution.model_validate_json((export / "attribution" / f"{code}.json").read_text())
    series = IndexSeries.model_validate_json((export / "series" / f"{code}.json").read_text())
    prov = Provenance.model_validate_json((export / "provenance.json").read_text())
    manifest = Manifest.model_validate_json((export / "manifest.json").read_text())
    day = attr.days.get(date)
    if day is None:
        days = sorted(attr.days)
        raise ExplainError(f"no data for {code} on {date}; the export covers {days[0]} to {days[-1]}")
    pos = {d: i for i, d in enumerate(series.dates)}
    i = pos[date]
    prev = series.dates[i - 1]
    rec = day.reconstructed_return
    if rec is None or day.published_return is None:
        raise ExplainError(f"{code} {date} has no reconstructed or published return")

    t = _Tally()
    out: list[str] = []
    w = out.append
    w(f"{code.upper()} on {date}: the worked arithmetic (previous day {prev})")
    w(f"Read from {export} only (method {manifest.method_version}). No key, no network.")
    w("")

    # ---- the index ----------------------------------------------------------------------
    pub0, pub1 = series.published_value[i - 1], series.published_value[i]
    lv0, lv1 = series.methods[PRIMARY].level[i - 1], series.methods[PRIMARY].level[i]
    w("THE INDEX")
    if pub0 is not None and pub1 is not None:
        r = pub1 / pub0 - 1
        w(
            f"  published return = {pub1:g} / {pub0:g} - 1 = {_pct(r)}   stored {_pct(day.published_return)}   "
            f"{t.mark(_close(r, day.published_return, 1e-8), 'published return')}"
        )
    if lv0 is not None and lv1 is not None:
        r = lv1 / lv0 - 1
        w(
            f"  rebuilt return   = {lv1:.6f} / {lv0:.6f} - 1 = {_pct(r)}   stored {_pct(rec)}   "
            f"{t.mark(_close(r, rec, 1e-8), 'rebuilt return from the series levels')}"
        )
    w("")

    # ---- constituents --------------------------------------------------------------------
    n = len(day.asset_id)
    order = sorted(range(n), key=lambda k: -abs(day.relative[k]))
    shown = order if top == 0 else order[:top]
    w(
        f"CONSTITUENTS ({n} above the {attr.weight_threshold_pct}% weight threshold; {len(shown)} worked in full,"
        " largest relative contribution first)"
    )
    w("  growth = market cap now / market cap before - 1;  contribution = weight x growth;")
    w(
        "  relative = weight x (growth - the index's rebuilt return);  price part and supply part = the split of the contribution"
    )
    full: list[str] = []
    mismatched = 0
    sums = {"c": 0.0, "r": 0.0, "p": 0.0, "s": 0.0}
    for k in range(n):
        asset = attr.assets.get(str(day.asset_id[k]))
        sym = asset.symbol if asset and asset.symbol else str(day.asset_id[k])
        wt = day.weight[k]
        m0, m1 = day.mcap_prev[k], day.mcap_now[k]
        lines: list[str] = []
        ok_all = True
        lines.append(f"  {sym} (id {day.asset_id[k]}), prior-day weight {wt:.2f}%")
        if m0 is None or m1 is None:
            missing = t.mark(False, f"{sym}: no market caps")
            lines.append(f"      no market cap at one end of the day   {missing}")
            ok_all = False
        else:
            g = m1 / m0 - 1
            contrib = wt / 100 * g
            rel = wt / 100 * (g - rec)
            ok_c = _close(contrib, day.contribution[k], 1e-9, 1e-6)
            ok_r = _close(rel, day.relative[k], 1e-9, 1e-6)
            mk_c = t.mark(ok_c, f"{sym}: contribution")
            mk_r = t.mark(ok_r, f"{sym}: relative contribution")
            ok_all = ok_c and ok_r
            lines.append(f"      market cap {_num(m0)} -> {_num(m1)}: growth {_pct(g)}")
            lines.append(
                f"      contribution = {wt / 100:.4f} x {_pct(g)} = {_bp(contrib)}   stored {_bp(day.contribution[k])}   {mk_c}"
            )
            lines.append(
                f"      relative = {wt / 100:.4f} x ({_pct(g)} - {_pct(rec)}) = {_bp(rel)}   stored {_bp(day.relative[k])}   {mk_r}"
            )
            p0, p1, s0, s1 = day.price_prev[k], day.price_now[k], day.supply_prev[k], day.supply_now[k]
            pc, sc = day.price_component[k], day.supply_component[k]
            if None not in (p0, p1, s0, s1, pc, sc):
                assert p0 and p1 and s0 and s1 and pc is not None and sc is not None
                pr, sp = p1 / p0 - 1, s1 / s0 - 1
                ok_s = _close(pc + sc, day.contribution[k], 1e-9)
                ok_p = _close(wt / 100 * pr, pc, 1e-9, 1e-6)
                mk = t.mark(ok_s and ok_p, f"{sym}: price and supply parts")
                ok_all = ok_all and ok_s and ok_p
                lines.append(
                    f"      price {_num(p0)} -> {_num(p1)} ({_pct(pr)}), circulating supply {_num(s0)} -> {_num(s1)} ({_pct(sp)})"
                )
                lines.append(
                    f"      price part {_bp(pc)} + supply part {_bp(sc)} = {_bp(pc + sc)}   contribution {_bp(day.contribution[k])}   {mk}"
                )
        sums["c"] += day.contribution[k]
        sums["r"] += day.relative[k]
        sums["p"] += day.price_component[k] or 0.0
        sums["s"] += day.supply_component[k] or 0.0
        if not ok_all:
            mismatched += 1
        if k in shown or not ok_all:
            full.append("\n".join(lines))
    out.extend(full)
    rest = n - len(shown)
    if rest > 0:
        w(
            f"  ... and {rest} more constituents recomputed the same way: "
            f"{'all match' if mismatched == 0 else f'{mismatched} do not match (printed above)'}."
        )
    tl = day.tail
    w(
        f"  Pooled tail: {tl.n} names below the threshold, weight {tl.weight:.2f}%, contribution {_bp(tl.contribution)}, "
        f"relative {_bp(tl.relative)} (stored as one pooled figure; its parts are not in the export)"
    )
    for u in day.unpriced:
        w(
            f"  Unpriced and excluded: {u.symbol or 'id ' + str(u.asset_id)} at {u.weight_pct:.2f}% of the index's weight has no price or market cap that day"
        )
    w("")

    # ---- reconciliation ------------------------------------------------------------------
    total_c = sums["c"] + tl.contribution
    total_r = sums["r"] + tl.relative
    total_w = sum(day.weight) + tl.weight
    w("RECONCILIATION")
    w(
        f"  sum of contributions (named + pooled tail) = {_bp(total_c)}   rebuilt return {_bp(rec)}   "
        f"{t.mark(_close(total_c, rec, 1e-9), 'contributions sum to the rebuilt return')}"
    )
    want_r = rec * (1 - total_w / 100)
    w(
        f"  sum of relative contributions = {_bp(total_r)}   expected rebuilt return x (1 - weight sum {total_w:.2f}%) = {_bp(want_r)}   "
        f"{t.mark(_close(total_r, want_r, 1e-9), 'relative contributions identity')}"
    )
    ps = sums["p"] + tl.price_component + sums["s"] + tl.supply_component
    w(
        f"  price parts {_bp(sums['p'] + tl.price_component)} + supply parts {_bp(sums['s'] + tl.supply_component)} = {_bp(ps)}   "
        f"contributions {_bp(total_c)}   {t.mark(_close(ps, total_c, 1e-9), 'price + supply parts equal the contributions')}"
    )
    resid = day.published_return - rec
    stored_resid = series.methods[PRIMARY].residual[i]  # the series file stores rebuilt minus published
    stored_txt = "n/a" if stored_resid is None else _bp(-stored_resid)
    ok_resid = stored_resid is not None and _close(resid, -stored_resid, 1e-8)
    w(
        f"  open residual = published {_pct(day.published_return)} - rebuilt {_pct(rec)} = {_bp(resid)}   "
        f"stored {stored_txt} (the series file keeps it as rebuilt minus published)   {t.mark(ok_resid, 'residual')}"
    )
    w("")

    # ---- sources -------------------------------------------------------------------------
    entry = prov.dates.get(code, {}).get(date)
    w(
        "SOURCES (archived CoinMarketCap responses this day was computed from; references only, no bodies are published)"
    )
    if not entry:
        w("  no provenance entry for this day")
    else:
        for label, ids in (("index history", entry[0]), ("daily quotes", entry[1])):
            for rid in ids:
                ref = prov.responses.get(str(rid))
                if ref is None:
                    w(
                        f"  {label}: response #{rid} is not in provenance.json   {t.mark(False, f'response {rid} missing')}"
                    )
                    continue
                w(
                    f"  {label}: #{rid} {ref.endpoint}  fetched {ref.fetched_at[:19]}  sha256 {ref.sha256[:16]}...  "
                    f"credits {ref.credit_count}"
                )
    w("")
    ok = not t.bad
    w(
        f"{t.checked} lines recomputed, {len(t.bad)} do not match the export."
        + ("" if ok else "  First: " + t.bad[0])
    )
    return "\n".join(out), ok
