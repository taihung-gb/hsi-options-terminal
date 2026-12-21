"""
CLI entrypoint for automated daily HKEX HSI Options fetching + GitHub Pages static JSON export.
Scheduled for Hong Kong trading days Mon-Fri 19:00 HKT (11:00 UTC).
Usage:
  python fetch_daily.py              # Normal sync (backfill 20d if <20 stored, else 3d steady update) + export JSON
  python fetch_daily.py --backfill   # Force 20-day backfill scan + export JSON
"""

import argparse
import json
import sys

from db import OptionsDB
from export_static import export_static_site_data
from hkex_fetcher import sync_hkex_data


def main():
    parser = argparse.ArgumentParser(description="Fetch HKEX HSI Options daily market reports into SQLite & static JSON.")
    parser.add_argument("--backfill", action="store_true", help="Force 20-day backfill scan (up to 45 calendar days)")
    parser.add_argument("--db", default=None, help="Optional custom SQLite DB path")
    parser.add_argument("--no-export", action="store_true", help="Skip static JSON export")
    args = parser.parse_args()

    db = OptionsDB(args.db) if args.db else OptionsDB()
    sync_res = sync_hkex_data(db, force_backfill=args.backfill)

    export_res = None
    if not args.no_export and sync_res["total_stored_days"] > 0:
        export_res = export_static_site_data(db)

    output = {"sync": sync_res, "static_export": export_res}
    print(json.dumps(output, ensure_ascii=False, indent=2))

    if sync_res["total_stored_days"] == 0 and sync_res["errors"]:
        sys.exit(1)


if __name__ == "__main__":
    main()
