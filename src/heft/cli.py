"""Command line entry point: `heft ingest | normalize | status`."""

from __future__ import annotations

import argparse
import asyncio
import sqlite3
import sys
from datetime import date
from pathlib import Path

from heft.archive import Archive
from heft.client import CMCClient, CMCError, RetryableHTTPError
from heft.config import HISTORY_START, MissingKeyError, Paths, api_key, data_paths
from heft.db import connect, row_counts
from heft.ingest import run_all, today_utc
from heft.normalize import normalize_all


def _parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="heft")
    sub = p.add_subparsers(dest="cmd", required=True)
    ing = sub.add_parser("ingest", help="backfill index history, then constituent prices")
    ing.add_argument("--start", default=HISTORY_START, help="first date (YYYY-MM-DD)")
    ing.add_argument("--end", default=None, help="last date (default: today, UTC)")
    lst = sub.add_parser(
        "ingest-listings",
        help="ranked listings for each monthly rebalance (paired by HEFT_RANK_STAMP_OFFSET)",
    )
    lst.add_argument("--start", default=HISTORY_START)
    lst.add_argument("--end", default=None)
    ref = sub.add_parser(
        "refetch",
        help="fetch everything the published export is built from, into a new empty archive",
        description="Fetch, from empty, the full dataset behind the published export (needs a CMC key whose "
        "plan serves historical listings), or check the request plan offline with --replay-from.",
    )
    ref.add_argument("--into", required=True, help="a new, empty directory for the archive and database")
    ref.add_argument("--end", default=None, help="last date (default: the published export's, 2026-11-19)")
    ref.add_argument("--resume", action="store_true", help="continue an unfinished refetch in --into")
    ref.add_argument("--max-credits", type=int, default=None, help="stop at this many recorded credits")
    ref.add_argument(
        "--replay-from",
        default=None,
        metavar="DATA_DIR",
        help="no network and no key: answer every request from this archive, to check what is asked for",
    )
    cmp_ = sub.add_parser(
        "compare",
        help="fingerprint a data directory (e.g. one heft refetch made) against the published fingerprint",
    )
    cmp_.add_argument("data_dir", help="a heft data directory: heft.sqlite and archive/ (only read)")
    cmp_.add_argument("--published", default=None, help="fingerprint.json to compare with")
    cmp_.add_argument("--all", action="store_true", help="list every differing partition")
    uns = sub.add_parser(
        "unseen", help="the out-of-sample test, registered in advance, of the frozen method on new rebalances"
    ).add_subparsers(dest="unseen_cmd", required=True)
    uns.add_parser(
        "check", help="the registration is intact: frozen code unchanged, bounds follow from history"
    )
    got = uns.add_parser("fetch", help="one new window's data from the keyless public routes (no key)")
    got.add_argument("--rebalance", required=True, help="the rebalance date, a 1st (YYYY-MM-DD)")
    got.add_argument("--stage", choices=("rebalance", "month"), required=True)
    got.add_argument("--into", required=True, help="a new, empty directory (with --resume: this fetch's)")
    got.add_argument(
        "--resume",
        action="store_true",
        help="continue a stopped fetch of the same rebalance and stage; answered requests are not sent again",
    )
    sc = uns.add_parser("score", help="measure a window with the frozen method and compare with the bounds")
    sc.add_argument("data_dir", help="a heft data directory holding the window (only read)")
    sc.add_argument("--rebalance", required=True)
    sc.add_argument(
        "--in-sample-dry-run",
        action="store_true",
        help="measure a past month to exercise the harness; it is NOT a result and nothing is recorded",
    )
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
        "--explain",
        nargs=2,
        metavar=("INDEX", "DATE"),
        help="print the worked arithmetic for one index (cmc100, cmc20) and date (YYYY-MM-DD)",
    )
    ver.add_argument(
        "--top",
        type=int,
        default=10,
        help="with --explain: constituents to work through in full (0 = all)",
    )
    ver.add_argument(
        "--export",
        default=None,
        help="export directory (default: data/export, else web/public/data)",
    )
    rev = sub.add_parser(
        "revisions",
        help="re-fetch a few historical windows (keyless, no key) and diff them against the archive",
    )
    rev.add_argument(
        "--index-windows", type=int, default=3, help="archived index windows per index (default 3)"
    )
    rev.add_argument(
        "--price-windows", type=int, default=2, help="30-day quote windows for 5 assets (default 2)"
    )
    sub.add_parser("normalize", help="rebuild normalised tables from the raw archive (offline)")
    sub.add_parser("analyze", help="build attribution, reconciliation and rebalance tables")
    sub.add_parser("status", help="print row counts and credits recorded in the archive")
    return p


NO_DATA = "no data yet: run heft ingest or heft refetch first"


def _has_rows(paths: Paths, table: str | None) -> bool:
    """Is there a database to read, and (given a table) rows in it? Opens read-only: creates nothing."""
    if not paths.db.exists():
        return False
    if table is None:
        return True
    try:
        conn = sqlite3.connect(f"file:{paths.db}?mode=ro", uri=True)
        try:
            return int(conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]) > 0
        finally:
            conn.close()
    except sqlite3.Error:
        return False


async def _ingest(start: date, end: date) -> int:
    api_key()  # a missing key stops here, before anything is created under the data folder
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
    from heft.pairing import listing_dates_to_ingest

    api_key()  # a missing key stops here, before anything is created under the data folder
    paths = data_paths()
    conn = connect(paths.db)
    archive = Archive(paths.archive, conn)
    async with CMCClient(archive) as client:
        before = archive.total_credits()
        stats = await ingest_listings(client, archive, listing_dates_to_ingest(month_starts(start, end)))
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


def _unseen(args: argparse.Namespace) -> int:
    from heft import unseen, verify

    try:
        if args.unseen_cmd == "check":
            registration = unseen.load_registration()
            problems = unseen.check_registration(registration)
            export_problems, checked = unseen.check_against_export(
                registration, verify.REPO / "web" / "public" / "data"
            )
            problems += export_problems
            paths = data_paths()
            archive_note = "no local archive: the recorded history was not recomputed"
            if paths.db.exists():
                from heft.fingerprint import compute_registered_fingerprint, rebuilt_from_archive

                with rebuilt_from_archive(paths.root) as conn:
                    recorded = registration["in_sample"]["fingerprint_overall"]
                    if compute_registered_fingerprint(conn).overall == recorded:
                        problems += unseen.compare_history(registration, conn)
                        archive_note = "the whole recorded history recomputed from the local archive"
                    else:
                        archive_note = (
                            "the local archive is not the in-sample dataset: history not recomputed"
                        )
            print(f"registration {registration['registration']}, written {registration['written_utc']}")
            print(
                f"  model {registration['model']['method_version']} (k={registration['model']['pairing_k']}, "
                f"documented rule); {len(registration['tests'])} tests; "
                f"{len(registration['frozen_code'])} frozen functions and constants"
            )
            print(f"  against the published export: {', '.join(checked)}")
            print(f"  {archive_note}")
            for p in problems:
                print(f"  PROBLEM: {p}")
            print("RESULT: " + ("NOT INTACT" if problems else "intact"))
            return 1 if problems else 0
        r = date.fromisoformat(args.rebalance)
        if args.unseen_cmd == "fetch":
            try:
                done = asyncio.run(unseen.fetch_window(Path(args.into), r, args.stage, resume=args.resume))
            except RetryableHTTPError as exc:
                print(
                    f"error: gave up after repeated failures ({exc}). What was answered is kept.\n"
                    "Continue with:\n"
                    f"  heft unseen fetch --rebalance {r} --stage {args.stage} --into {args.into} --resume",
                    file=sys.stderr,
                )
                return 2
            resumed = f"{done['already_held']} responses already held; " if args.resume else ""
            print(
                f"keyless: {resumed}{done['requests']} requests, {done['retries']} retries, quotes for "
                f"{done['assets']} assets\nnext: heft unseen score {args.into} --rebalance {r}"
            )
            return 0
        result = unseen.score(Path(args.data_dir), r, dry_run=args.in_sample_dry_run)
        print(unseen.render(result))
        if "written_to" in result:
            print(f"recorded: {result['written_to']} (commit it, whatever it says)")
        return 1 if unseen.failed(result) else 0
    except (unseen.UnseenError, RuntimeError, OSError, ValueError) as exc:
        if isinstance(exc, CMCError):
            raise
        print(f"error: {exc}", file=sys.stderr)
        return 2


def _compare(args: argparse.Namespace) -> int:
    from heft import fingerprint, verify

    if args.published:
        published_path = Path(args.published)
    else:
        export = verify.default_export_dir(data_paths())
        published_path = verify.REPO / "web" / "public" / "data" / "fingerprint.json"
        if not published_path.exists() and export is not None:
            published_path = export / "fingerprint.json"
    try:
        published = fingerprint.load_published(published_path)
        with fingerprint.rebuilt_from_archive(Path(args.data_dir)) as conn:
            computed = fingerprint.compute_fingerprint(conn)
            labels = fingerprint.asset_labels(conn)
    except (OSError, ValueError, TypeError, fingerprint.ArchiveError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    report, same = fingerprint.render_comparison(published, computed, labels, None if args.all else 12)
    print(f"published: {published_path}\ncompared:  {args.data_dir} (read only)\n{report}")
    return 0 if same else 1


async def _refetch(args: argparse.Namespace) -> int:
    from heft import refetch

    into = Path(args.into)
    source = Path(args.replay_from) if args.replay_from else None
    if source is None:
        api_key()  # before the --into folder is made, so a missing key leaves nothing behind
    try:
        report = await refetch.run(
            into,
            end=date.fromisoformat(args.end) if args.end else refetch.PUBLISHED_END,
            resume=args.resume,
            replay_from=source,
            max_credits=args.max_credits or refetch.DEFAULT_CREDIT_CAP,
        )
    except (refetch.RefetchError, refetch.ReplayGap) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    f = report.fetched
    print(
        f"assets: quotes requested for {len(f.requested_ids)} ids in {len(f.rounds)} round(s); "
        f"{len(f.requested_ids) - len(f.unpriced_ids)} returned prices; none for {f.unpriced_ids}"
    )
    print(
        f"requests: {report.requests} with a key (retries {report.retries}), "
        f"{report.keyless_requests} keyless; responses archived: {report.responses}; "
        f"credits recorded by responses: {report.credits}"
    )
    status = 0
    if report.transport is not None:
        t = report.transport
        never = t.never_asked()
        print(
            f"replay (no network, no key): {len(t.asked)} distinct requests, every one answered from the "
            f"source; recorded but never asked for: {len(never)}; recorded retries not consumed: "
            f"{t.unused_answers()}"
        )
        for endpoint, params in never:
            print(f"  never asked: {endpoint} {params}")
        status = 1 if never else 0
    for gap in f.gaps:
        print(f"INCOMPLETE: {gap}", file=sys.stderr)
    if f.gaps:
        return 1
    print(f"next: heft compare {into}")
    return status


async def _revisions(index_windows: int, price_windows: int) -> int:
    import tempfile
    from pathlib import Path as _Path

    from heft import revisions

    paths = data_paths()
    if not _has_rows(paths, "index_snapshot"):
        print(f"error: {NO_DATA} (revisions compares fresh responses with the archive)", file=sys.stderr)
        return 2
    conn = connect(paths.db)
    main_archive = Archive(paths.archive, conn)
    with tempfile.TemporaryDirectory(prefix="heft-revisions-") as tmp:
        scratch_conn = connect(_Path(tmp) / "scratch.sqlite")
        scratch = Archive(_Path(tmp) / "archive", scratch_conn)
        async with CMCClient(scratch, keyless=True) as client:
            report = await revisions.run_revisions(
                conn,
                main_archive,
                scratch,
                client,
                today_utc(),
                index_windows,
                price_windows,
                progress=lambda s: print(s, file=sys.stderr),
            )
    print(revisions.render(report))
    return 1 if report.revisions else 0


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
            if args.explain:
                from heft.explain import ExplainError, explain

                if export is None:
                    print("no export found (run `heft export`, or pass --export)", file=sys.stderr)
                    return 2
                try:
                    text, ok = explain(export, args.explain[0].lower(), args.explain[1], args.top)
                except ExplainError as exc:
                    print(f"error: {exc}", file=sys.stderr)
                    return 2
                print(text)
                return 0 if ok else 1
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
        if args.cmd == "unseen":
            return _unseen(args)
        if args.cmd == "compare":
            return _compare(args)
        if args.cmd == "refetch":
            return asyncio.run(_refetch(args))
        if args.cmd == "revisions":
            return asyncio.run(_revisions(args.index_windows, args.price_windows))
        if args.cmd == "ingest-intraday":
            return asyncio.run(_ingest_intraday())
        if args.cmd == "ingest-listings":
            end = date.fromisoformat(args.end) if args.end else today_utc()
            return asyncio.run(_ingest_listings(date.fromisoformat(args.start), end))
        needs = {
            "status": None,
            "normalize": "raw_response",
            "analyze": "index_snapshot",
            "export": "index_snapshot",
        }
        if not _has_rows(paths, needs[args.cmd]):
            if args.cmd == "status":  # informational: say so, create nothing
                print(f"{NO_DATA} (looked for {paths.db})")
                return 0
            print(f"error: {NO_DATA}", file=sys.stderr)
            return 2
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
    except RetryableHTTPError as exc:
        print(
            f"error: gave up after repeated failures ({exc}); check the network and try again",
            file=sys.stderr,
        )
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
