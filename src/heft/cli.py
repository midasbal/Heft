"""Command line entry point: `heft ingest | normalize | status`."""

from __future__ import annotations

import argparse
import asyncio
import sys
from datetime import date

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


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    paths = data_paths()
    try:
        if args.cmd == "ingest":
            end = date.fromisoformat(args.end) if args.end else today_utc()
            return asyncio.run(_ingest(date.fromisoformat(args.start), end))
        conn = connect(paths.db)
        archive = Archive(paths.archive, conn)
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
