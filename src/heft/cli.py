"""Command line entry point: `heft ingest | normalize | status`."""

from __future__ import annotations

import argparse
import asyncio
import sys
from datetime import date
from pathlib import Path

from heft.archive import Archive
from heft.client import CMCClient, CMCError
from heft.config import HISTORY_START, MissingKeyError, data_paths
from heft.db import connect, row_counts
from heft.ingest import run_all, today_utc
from heft.normalize import normalize_all


def _parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="heft")
    sub = p.add_subparsers(dest="cmd", required=True)
    ing = sub.add_parser("ingest", help="backfill index history, then constituent prices")
    ing.add_argument("--start", default=HISTORY_START, help="first date (YYYY-MM-DD)")
    ing.add_argument("--end", default=None, help="last date (default: today, UTC)")
    lst = sub.add_parser("ingest-listings", help="ranked listings at each monthly rebalance date")
    lst.add_argument("--start", default=HISTORY_START)
    lst.add_argument("--end", default=None)
    sub.add_parser(
        "ingest-intraday",
        help="5-minute index rows around 00:00 UTC on a few dates (keyless public routes, no key)",
    )
    exp = sub.add_parser("export", help="write the explorer data files")
    exp.add_argument("--out", default=None, help="output directory (default: data/export)")
    con = sub.add_parser("contract", help="generate TypeScript types from the Pydantic schema")
    con.add_argument("--check", action="store_true", help="fail if committed types are stale")
    ver = sub.add_parser("verify", help="check the claims with no API key")
    ver.add_argument(
        "--keyless", action="store_true", help="also re-fetch and re-derive via the public routes"
    )
    ver.add_argument(
        "--export",
        default=None,
        help="export directory (default: data/export, else web/public/data)",
    )
    sub.add_parser("normalize", help="rebuild normalised tables from the raw archive (offline)")
    sub.add_parser("analyze", help="build attribution, reconciliation and rebalance tables")
    sub.add_parser("status", help="print row counts and credits recorded in the archive")
    return p


async def _ingest(start: date, end: date) -> int:
    paths = data_paths()
    conn = connect(paths.db)
    archive = Archive(paths.archive, conn)
    async with CMCClient(archive) as client:
        report = await run_all(client, conn, archive, start, end)
    print(f"requests made: {client.requests_made}, retries: {client.retries}")
    print(f"conflicts with already-stored values: {report.conflicts}")
    return 0


async def _ingest_listings(start: date, end: date) -> int:
    from heft.ingest import ingest_listings, month_starts

    paths = data_paths()
    conn = connect(paths.db)
    archive = Archive(paths.archive, conn)
    async with CMCClient(archive) as client:
        before = archive.total_credits()
        stats = await ingest_listings(client, archive, month_starts(start, end))
    report = normalize_all(conn, archive)
    print(
        f"requests: {stats.requests}, cached: {stats.cached}, credits used: "
        f"{archive.total_credits() - before}; "
        f"listing rows: {report.inserted.get('listing_snapshot', 0)}"
    )
    return 0


async def _ingest_intraday() -> int:
    from heft.ingest import ingest_intraday

    paths = data_paths()
    conn = connect(paths.db)
    archive = Archive(paths.archive, conn)
    async with CMCClient(archive, keyless=True) as client:
        before = archive.total_credits()
        stats = await ingest_intraday(client, archive)
        retried = client.retries
    report = normalize_all(conn, archive)
    print(
        f"requests: {stats.requests}, cached: {stats.cached}, retried after rate limits: {retried}, "
        f"credits recorded by responses: {archive.total_credits() - before}; "
        f"5-minute rows: {report.inserted.get('intraday_snapshot', 0)}"
    )
    return 0


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    paths = data_paths()
    try:
        if args.cmd == "ingest":
            end = date.fromisoformat(args.end) if args.end else today_utc()
            return asyncio.run(_ingest(date.fromisoformat(args.start), end))
        if args.cmd == "verify":
            from heft import verify

            export = Path(args.export) if args.export else verify.default_export_dir(paths)
            checks = verify.run_offline(paths, export)
            if args.keyless:
                print(
                    "Offline checks done; re-deriving from CoinMarketCap's public routes (no key)...",
                    file=sys.stderr,
                )
                checks += asyncio.run(verify.run_keyless(verify.progress_printer()))
            print(verify.render(checks))
            return verify.exit_code(checks)
        if args.cmd == "contract":
            from heft import contract

            if args.check:
                bad = contract.stale()
                print("contract types are up to date" if not bad else f"STALE: {', '.join(bad)}")
                return 1 if bad else 0
            contract.write()
            print(f"wrote {contract.CONTRACT_DIR}")
            return 0
        if args.cmd == "ingest-intraday":
            return asyncio.run(_ingest_intraday())
        if args.cmd == "ingest-listings":
            end = date.fromisoformat(args.end) if args.end else today_utc()
            return asyncio.run(_ingest_listings(date.fromisoformat(args.start), end))
        conn = connect(paths.db)
        archive = Archive(paths.archive, conn)
        if args.cmd == "export":
            from heft.export import export_all

            out = Path(args.out) if args.out else paths.root / "export"
            manifest = export_all(conn, out)
            for name, entry in manifest.files.items():
                print(f"{name:28s} {entry.bytes:>10,d} bytes")
            print(
                f"manifest.json: {manifest.method_version}, {manifest.date_range}, "
                f"archive {manifest.archive_digest[:12]}, derived {manifest.derived_digest[:12]}"
            )
            return 0
        if args.cmd == "analyze":
            from heft.engine.store import build_derived

            summary = build_derived(conn)
            print(f"history: {summary['dates']}")
            for code in ("cmc100", "cmc20"):
                for key, val in summary[code].items():
                    print(code, key, val)
        if args.cmd == "normalize":
            report = normalize_all(conn, archive)
            print(f"responses read: {report.responses_read}, conflicts: {report.conflicts}")
        for table, n in row_counts(conn).items():
            print(f"{table:20s} {n:>10d}")
        print(f"credits recorded in archive: {archive.total_credits()}")
        return 0
    except MissingKeyError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    except CMCError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
