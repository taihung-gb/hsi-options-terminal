"""
Export SQLite database (data/hsi_options.db) into static JSON files for GitHub Pages.
Outputs (all relative to repo root):
  - data/manifest.json
  - data/snapshots/YYYY-MM-DD.json   (snapshot + precomputed UOA for each stored trading day)
  - data/history_25d.json            (compact 25-day volume/OI series for Tab 3 20-day accumulation chart)
  - data/iv_history.json             (permanent rolling 252-trading-day ATM IV history for IV Rank)
Also prunes stale snapshot JSON files beyond the 25-day SQLite retention window.
"""

import json
import os
from typing import Any, Dict

from db import OptionsDB
from hkex_fetcher import now_hkt_iso

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(BASE_DIR, "data")
SNAP_DIR = os.path.join(DATA_DIR, "snapshots")


def export_static_site_data(db: OptionsDB, output_data_dir: str = DATA_DIR) -> Dict[str, Any]:
    snap_dir = os.path.join(output_data_dir, "snapshots")
    os.makedirs(snap_dir, exist_ok=True)

    snaps_meta = db.list_snapshots()
    valid_dates = [s["date"] for s in snaps_meta]
    valid_set = set(valid_dates)

    # Prune old JSON snapshots not in SQLite's 25-day window
    for fn in os.listdir(snap_dir):
        if fn.endswith(".json"):
            d_part = fn[:-5]
            if d_part not in valid_set:
                try:
                    os.remove(os.path.join(snap_dir, fn))
                except OSError:
                    pass

    # Write each day's full snapshot + UOA
    # Also build compact 25d history index for instant client-side 20-day accumulation charts
    chron_dates = list(reversed(valid_dates))  # oldest -> newest
    date_to_idx = {d: i for i, d in enumerate(chron_dates)}
    series_map: Dict[str, list] = {}

    for d_str in valid_dates:
        snap = db.get_snapshot(d_str)
        uoa = db.get_uoa_data(d_str)
        payload = {"snapshot": snap, "uoa": uoa}
        with open(os.path.join(snap_dir, f"{d_str}.json"), "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))

        d_idx = date_to_idx[d_str]
        for c in snap["contracts"]:
            key = f"{c['month']}|{c['strike']}|{c['type']}"
            # [date_index, volume, oi, oi_change, oqp, iv]
            series_map.setdefault(key, []).append(
                [d_idx, int(c["volume"]), int(c["oi"]), int(c["oi_change"]), float(c["oqp"]), float(c["iv"])]
            )

    # Sort each contract's entries chronologically by date_index
    for k in series_map:
        series_map[k].sort(key=lambda x: x[0])

    history_payload = {
        "dates": chron_dates,
        "updated_at": now_hkt_iso(),
        "series": series_map,
    }
    with open(os.path.join(output_data_dir, "history_25d.json"), "w", encoding="utf-8") as f:
        json.dump(history_payload, f, ensure_ascii=False, separators=(",", ":"))

    # Preserve any previously archived >25d IV history from existing iv_history.json,
    # then sync all current SQLite snapshots into permanent iv_history table
    iv_hist_path = os.path.join(output_data_dir, "iv_history.json")
    if os.path.exists(iv_hist_path):
        try:
            with open(iv_hist_path, "r", encoding="utf-8") as f:
                prev_iv_json = json.load(f)
            existing_iv_dates = {r["date"] for r in db.get_iv_history(limit=1000)}
            for rec in prev_iv_json.get("records", []):
                d_key = rec.get("date")
                if d_key and d_key not in existing_iv_dates and d_key not in valid_set and rec.get("spot_month"):
                    db.upsert_iv_history(
                        d_key,
                        rec["spot_month"],
                        rec.get("next_month"),
                        rec.get("implied_spot"),
                        rec.get("spot_atm_iv"),
                        rec.get("next_atm_iv"),
                    )
        except Exception:
            pass

    db.backfill_iv_history_from_snapshots()
    iv_records = db.get_iv_history(limit=252)
    iv_history_payload = {
        "updated_at": now_hkt_iso(),
        "count": len(iv_records),
        "max_window": 252,
        "records": iv_records,
    }
    with open(iv_hist_path, "w", encoding="utf-8") as f:
        json.dump(iv_history_payload, f, ensure_ascii=False, indent=2)

    manifest_payload = {
        "dates": snaps_meta,
        "count": len(snaps_meta),
        "iv_history_days": len(iv_records),
        "updated_at": now_hkt_iso(),
    }
    with open(os.path.join(output_data_dir, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump(manifest_payload, f, ensure_ascii=False, indent=2)

    return {
        "exported_days": len(valid_dates),
        "latest_date": valid_dates[0] if valid_dates else None,
        "tracked_contracts": len(series_map),
        "iv_history_days": len(iv_records),
    }


if __name__ == "__main__":
    db = OptionsDB()
    res = export_static_site_data(db)
    print(json.dumps(res, ensure_ascii=False, indent=2))
