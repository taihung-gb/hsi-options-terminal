"""
Live Section 10 Acceptance Test Verifier against official HKEX reports:
  - 2026-12-18 (hsio261218.htm)
  - 2026-11-27 (hsio261127.htm)
Run locally:
  python tests/verify_live_20261218.py
"""
import os, sys
from datetime import date

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from hkex_fetcher import fetch_hkex_single_day
from quant_engine import compute_deep_ev, compute_expected_move, compute_oi_walls, scan_spreads


def check(label, actual, expected, tol=0.5):
    ok = abs(actual - expected) <= tol
    print(f"[{'PASS' if ok else 'DIFF'}] {label}: actual={actual}, target={expected} (tol={tol})")
    return ok


def main():
    res = fetch_hkex_single_day(date(2026, 12, 18))
    if res["status"] != "ok":
        print("FAILED:", res)
        sys.exit(1)

    c = res["contracts"]
    spot = res["implied_spot"]
    check("Implied Spot", spot, 22048, 0)

    em_dec = compute_expected_move(c, "DEC-26", spot, "2026-12-18")
    em_jan = compute_expected_move(c, "JAN-27", spot, "2026-12-18")
    check("DEC-26 IV%", em_dec["atm_iv"], 13.0, 0.1)
    check("DEC-26 DTE", em_dec["dte"], 12, 0)
    check("DEC-26 1SD", round(em_dec["sd1"]), 520, 2)
    check("JAN-27 IV%", em_jan["atm_iv"], 16.0, 0.2)
    check("JAN-27 DTE", em_jan["dte"], 41, 0)
    check("JAN-27 1SD", round(em_jan["sd1"]), 1182, 5)

    w_dec = compute_oi_walls(c, "DEC-26", spot)
    w_jan = compute_oi_walls(c, "JAN-27", spot)
    check("DEC Call Wall", w_dec["call_wall"]["strike"], 22000, 0)
    check("DEC Call Wall OI", w_dec["call_wall"]["oi"], 3246, 0)
    check("DEC Put Wall", w_dec["put_wall"]["strike"], 21200, 0)
    check("DEC Put Wall OI", w_dec["put_wall"]["oi"], 1608, 0)
    check("DEC ITM Put Max", w_dec["itm_put_heavy"]["strike"], 22600, 0)
    check("DEC ITM Put OI", w_dec["itm_put_heavy"]["oi"], 2673, 0)
    check("JAN Call Wall", w_jan["call_wall"]["strike"], 23000, 0)
    check("JAN Call Wall OI", w_jan["call_wall"]["oi"], 544, 0)
    check("JAN Put Wall", w_jan["put_wall"]["strike"], 21200, 0)
    check("JAN Put Wall OI", w_jan["put_wall"]["oi"], 682, 0)

    scan = scan_spreads(c, "DEC-26", spot, "2026-12-18", "balanced", 600, 5, 50, 0, 0)
    st = scan["strategies"]
    check("Debit Call count", len(st["debit_call"]["filtered"]), 10, 0)
    check("Debit Put count", len(st["debit_put"]["filtered"]), 11, 0)
    check("Credit Put count", len(st["credit_put"]["filtered"]), 5, 0)
    check("Credit Call count", len(st["credit_call"]["filtered"]), 6, 0)

    dc1 = st["debit_call"]["filtered"][0]
    dc1_d = compute_deep_ev(dc1, spot, em_dec["T"], 0, 0, 50)
    check("DC#1 theo", dc1["theo"], 120, 0.5)
    check("DC#1 net", dc1["net"], 125, 0.5)
    check("DC#1 POP%", round(dc1["pop"] * 100, 1), 29.4, 0.2)
    check("DC#1 AdjValue", round(dc1["adj_value"], 3), 0.882, 0.005)
    check("DC#1 EV", round(dc1_d["ev_pts"], 1), -2.6, 0.2)

    dp1 = st["debit_put"]["filtered"][0]
    dp1_d = compute_deep_ev(dp1, spot, em_dec["T"], 0, 0, 50)
    dp1_m3 = compute_deep_ev(dp1, spot, em_dec["T"], 0, -3, 50)
    check("DP#1 EV", round(dp1_d["ev_pts"], 1), 17.3, 0.3)
    check("DP#1 IV-3pp EV", round(dp1_m3["ev_pts"], 1), -10.5, 0.4)

    res_nov = fetch_hkex_single_day(date(2026, 11, 27))
    if res_nov["status"] == "ok":
        print("2026-11-27 spot_month:", res_nov["spot_month"], "(Expected: NOV-26)")


if __name__ == "__main__":
    main()
