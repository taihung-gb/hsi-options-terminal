"""
Strict Section 10 Acceptance Gate & Column-Alignment Diagnostic Tool.
Verifies live HKEX 2026-12-18 (hsio261218.htm) + 20-day UOA history against ALL locked benchmarks.
If ANY benchmark fails, prints the exact raw row tokens [0]..[16] and exits with code 1 (NO report output).

Run locally:
  python tests/verify_live_20261218.py
  python tests/verify_live_20261218.py --db data/hsi_options.db   # also checks UOA #1 (DEC-26 22000 C ~52x)
"""

import argparse
import os
import sys
from datetime import date

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from db import OptionsDB
from hkex_fetcher import fetch_hkex_single_day
from quant_engine import compute_deep_ev, compute_expected_move, compute_oi_walls, scan_spreads


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--db", default="data/hsi_options.db", help="Path to SQLite DB for UOA 20d verification")
    args = parser.parse_args()

    print("=== STEP 1: Fetch & Parse HKEX 2026-12-18 (hsio261218.htm) ===")
    res = fetch_hkex_single_day(date(2026, 12, 18))
    if res["status"] != "ok":
        print("FAIL: Cannot fetch/parse 2026-12-18:", res)
        sys.exit(1)

    val = res["validation"]
    print(f"Parsed rows={val['valid_rows']}, candidate_lines={val['candidate_lines']}, malformed={val['malformed_rows']}")
    if val.get("sample_malformed"):
        print("WARNING - Sample malformed rows (token count != 17):")
        for sm in val["sample_malformed"][:3]:
            print(" ", sm)

    if val.get("sample_parsed"):
        print("Sample parsed column alignment [0..16]:")
        for sp in val["sample_parsed"][:2]:
            print(" ", sp["contract"], "->", sp["extracted"])
            print("   tokens:", sp["tokens_0_16"])

    c = res["contracts"]
    spot = res["implied_spot"]
    failures = []

    def check(name, actual, expected, tol=0.0):
        ok = actual is not None and abs(actual - expected) <= tol
        status = "PASS" if ok else "FAIL"
        print(f"[{status}] {name}: actual={actual} | target={expected} (tol={tol})")
        if not ok:
            failures.append(f"{name}: actual={actual}, expected={expected}")

    # 1. Implied Spot
    check("Implied Spot (Parity 7-median)", spot, 22048, 0)

    # 2. Expected Move (DEC-26 & JAN-27)
    em_dec = compute_expected_move(c, "DEC-26", spot, "2026-12-18")
    em_jan = compute_expected_move(c, "JAN-27", spot, "2026-12-18")
    check("DEC-26 ATM IV (%)", em_dec["atm_iv"], 13.0, 0.1)
    check("DEC-26 DTE", em_dec["dte"], 12, 0)
    check("DEC-26 1SD", round(em_dec["sd1"]) if em_dec["sd1"] else None, 520, 2)
    check("JAN-27 ATM IV (%)", em_jan["atm_iv"], 16.0, 0.2)
    check("JAN-27 DTE", em_jan["dte"], 41, 0)
    check("JAN-27 1SD", round(em_jan["sd1"]) if em_jan["sd1"] else None, 1182, 5)

    # 3. OI Walls & ITM Put
    w_dec = compute_oi_walls(c, "DEC-26", spot)
    w_jan = compute_oi_walls(c, "JAN-27", spot)
    check("DEC-26 Call Wall Strike", w_dec["call_wall"]["strike"] if w_dec["call_wall"] else None, 22000, 0)
    check("DEC-26 Call Wall OI", w_dec["call_wall"]["oi"] if w_dec["call_wall"] else None, 3246, 0)
    check("DEC-26 Call Wall OI Change", w_dec["call_wall"]["oi_change"] if w_dec["call_wall"] else None, 2882, 0)
    check("DEC-26 Call Wall Volume", w_dec["call_wall"]["volume"] if w_dec["call_wall"] else None, 3168, 0)
    check("DEC-26 Put Wall Strike", w_dec["put_wall"]["strike"] if w_dec["put_wall"] else None, 21200, 0)
    check("DEC-26 Put Wall OI", w_dec["put_wall"]["oi"] if w_dec["put_wall"] else None, 1608, 0)
    check("DEC-26 ITM Put Max Strike", w_dec["itm_put_heavy"]["strike"] if w_dec["itm_put_heavy"] else None, 22600, 0)
    check("DEC-26 ITM Put Max OI", w_dec["itm_put_heavy"]["oi"] if w_dec["itm_put_heavy"] else None, 2673, 0)
    check("JAN-27 Call Wall Strike", w_jan["call_wall"]["strike"] if w_jan["call_wall"] else None, 23000, 0)
    check("JAN-27 Call Wall OI", w_jan["call_wall"]["oi"] if w_jan["call_wall"] else None, 544, 0)
    check("JAN-27 Put Wall Strike", w_jan["put_wall"]["strike"] if w_jan["put_wall"] else None, 21200, 0)
    check("JAN-27 Put Wall OI", w_jan["put_wall"]["oi"] if w_jan["put_wall"] else None, 682, 0)

    # 4. Balanced Preset Width 600 Filtered Counts (10 / 11 / 5 / 6)
    scan = scan_spreads(c, "DEC-26", spot, "2026-12-18", "balanced", 600, 5, 50, 0, 0)
    st = scan["strategies"]
    check("Filtered Debit Call count", len(st["debit_call"]["filtered"]), 10, 0)
    check("Filtered Debit Put count", len(st["debit_put"]["filtered"]), 11, 0)
    check("Filtered Credit Put count", len(st["credit_put"]["filtered"]), 5, 0)
    check("Filtered Credit Call count", len(st["credit_call"]["filtered"]), 6, 0)

    # 5. UOA #1 check (if SQLite DB with history is available)
    if os.path.isfile(args.db):
        db = OptionsDB(args.db)
        uoa = db.get_uoa_data("2026-12-18")
        if uoa["prior_days_count"] > 0:
            ranked = [r for r in uoa["rows"] if r["multiple"] is not None and r["volume"] >= 150]
            ranked.sort(key=lambda r: (-r["multiple"], -r["volume"]))
            top1 = ranked[0] if ranked else None
            if top1:
                print(f"UOA #1 (prior_days={uoa['prior_days_count']}): {top1['month']} {top1['strike']} {top1['type']} vol={top1['volume']} hist_avg={top1['hist_avg_vol']} mult={top1['multiple']:.2f}x")
                check("UOA #1 Strike", top1["strike"], 22000, 0)
                check("UOA #1 Volume", top1["volume"], 3168, 0)
                check("UOA #1 Multiple", round(top1["multiple"], 1), 52.0, 2.5)
        else:
            print("[SKIP] UOA #1 check: DB lacks prior trading days before 2026-12-18.")
    else:
        print(f"[SKIP] UOA #1 check: DB not found at {args.db}")

    print("\n=== SUMMARY ===")
    if failures:
        print(f"ACCEPTANCE FAILED ({len(failures)} mismatches). STOP — DO NOT OUTPUT REPORT:")
        for fl in failures:
            print("  -", fl)
        sys.exit(1)
    else:
        print("ALL ACCEPTANCE CHECKS PASSED.")


if __name__ == "__main__":
    main()
