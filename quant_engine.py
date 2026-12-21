"""
Exact Layer A & Layer B quantitative engine (Python mirror of static/quant.js).
Used for automated acceptance testing and CLI verification against live HKEX reports.
"""

import math
from datetime import date, timedelta
from statistics import median
from typing import Any, Dict, List, Optional, Tuple

MONTH_MAP = {
    "JAN": 1, "FEB": 2, "MAR": 3, "APR": 4, "MAY": 5, "JUN": 6,
    "JUL": 7, "AUG": 8, "SEP": 9, "OCT": 10, "NOV": 11, "DEC": 12,
}

PRESETS = {
    "near": {
        "key": "near",
        "label": "近價實戰",
        "buyer_max_be_sd": 0.5,
        "buyer_max_far_sd": 1.1,
        "buyer_min_pop": 0.38,
        "buyer_max_net_ratio": 0.65,
        "seller_min_otm_sd": 0.25,
        "seller_max_otm_sd": 0.7,
        "seller_min_pop": 0.68,
        "seller_max_pop": 0.88,
        "seller_min_net_ratio": 0.12,
        "min_vol": 30,
        "min_oi": 100,
        "min_net": 15,
    },
    "balanced": {
        "key": "balanced",
        "label": "平衡實戰",
        "buyer_max_be_sd": 1.0,
        "buyer_max_far_sd": 1.75,
        "buyer_min_pop": 0.25,
        "buyer_max_net_ratio": 0.70,
        "seller_min_otm_sd": 0.25,
        "seller_max_otm_sd": 1.25,
        "seller_min_pop": 0.60,
        "seller_max_pop": 0.92,
        "seller_min_net_ratio": 0.10,
        "min_vol": 10,
        "min_oi": 50,
        "min_net": 10,
    },
    "aggressive": {
        "key": "aggressive",
        "label": "進取",
        "buyer_max_be_sd": 1.5,
        "buyer_max_far_sd": 2.25,
        "buyer_min_pop": 0.12,
        "buyer_max_net_ratio": 0.80,
        "seller_min_otm_sd": 0.1,
        "seller_max_otm_sd": 1.75,
        "seller_min_pop": 0.50,
        "seller_max_pop": 0.95,
        "seller_min_net_ratio": 0.06,
        "min_vol": 1,
        "min_oi": 20,
        "min_net": 5,
    },
    "all": {
        "key": "all",
        "label": "全部",
        "min_vol": 0,
        "min_oi": 1,
        "min_net": 0,
    },
}


def norm_cdf(x: float) -> float:
    return 0.5 * (1.0 + math.erf(x / math.sqrt(2.0)))


def norm_pdf(x: float) -> float:
    return math.exp(-0.5 * x * x) / math.sqrt(2.0 * math.pi)


def norm_inv(p: float) -> float:
    """Acklam approximation for standard normal inverse CDF."""
    if p <= 0.0:
        return -8.0
    if p >= 1.0:
        return 8.0
    a = [-3.969683028665376e+01, 2.209460984245205e+02, -2.759285104469687e+02,
         1.383577518672690e+02, -3.066479806614716e+01, 2.506628277459239e+00]
    b = [-5.447609879822406e+01, 1.615858368580409e+02, -1.556989798598866e+02,
         6.680131188771972e+01, -1.328068155288572e+01]
    c = [-7.784894002430293e-03, -3.223964580411365e-01, -2.400758277161838e+00,
         -2.549732539343734e+00, 4.374664141464968e+00, 2.938163982698783e+00]
    d = [7.784695709041462e-03, 3.224671290700398e-01, 2.445134137142996e+00,
         3.754408661907416e+00]
    plow, phigh = 0.02425, 1.0 - 0.02425
    if p < plow:
        q = math.sqrt(-2.0 * math.log(p))
        return (((((c[0]*q+c[1])*q+c[2])*q+c[3])*q+c[4])*q+c[5]) / ((((d[0]*q+d[1])*q+d[2])*q+d[3])*q+1.0)
    if p > phigh:
        q = math.sqrt(-2.0 * math.log(1.0 - p))
        return -(((((c[0]*q+c[1])*q+c[2])*q+c[3])*q+c[4])*q+c[5]) / ((((d[0]*q+d[1])*q+d[2])*q+d[3])*q+1.0)
    q = p - 0.5
    r = q * q
    return (((((a[0]*r+a[1])*r+a[2])*r+a[3])*r+a[4])*r+a[5])*q / (((((b[0]*r+b[1])*r+b[2])*r+b[3])*r+b[4])*r+1.0)


def estimate_expiry_date(month_str: str) -> date:
    """Second-to-last business day (Mon-Fri, excluding HK public holidays) of contract month."""
    mo = MONTH_MAP[month_str[:3].upper()]
    yr = 2000 + int(month_str.split("-")[1])
    if mo == 12:
        d = date(yr, 12, 31)
    else:
        d = date(yr, mo + 1, 1) - timedelta(days=1)
    bdays = []
    while len(bdays) < 2:
        if d.weekday() < 5:
            bdays.append(d)
        d -= timedelta(days=1)
    return bdays[1]


def compute_dte(ref_date_str: str, month_str: str) -> Tuple[date, int, float]:
    y, m, d = map(int, ref_date_str.split("-"))
    ref_d = date(y, m, d)
    exp_d = estimate_expiry_date(month_str)
    dte = max(0, (exp_d - ref_d).days)
    return exp_d, dte, dte / 365.0


def compute_expected_move(contracts: List[Dict[str, Any]], month_str: str, spot: float, ref_date_str: str) -> Dict[str, Any]:
    exp_d, dte, T = compute_dte(ref_date_str, month_str)
    cands = [c for c in contracts if c["month"] == month_str and float(c["iv"]) > 0]
    cands.sort(key=lambda c: (abs(int(c["strike"]) - spot), int(c["strike"]), 0 if c["type"] == "C" else 1))
    top4 = cands[:4]
    if not top4 or dte <= 0:
        return {
            "expiry_date": exp_d.strftime("%Y-%m-%d"),
            "dte": dte,
            "T": T,
            "atm_iv": None,
            "sd1": None,
        }
    atm_iv = float(median([float(c["iv"]) for c in top4]))
    sd1 = spot * (atm_iv / 100.0) * math.sqrt(T)
    return {
        "expiry_date": exp_d.strftime("%Y-%m-%d"),
        "dte": dte,
        "T": T,
        "atm_iv": atm_iv,
        "sd1": sd1,
    }


def lognormal_prob_gt(F: float, K: float, sigma: float, T: float) -> float:
    if K <= 0:
        return 1.0
    if T <= 0 or sigma <= 0:
        return 1.0 if F > K else 0.0
    sT = sigma * math.sqrt(T)
    d2 = (math.log(F / K) - 0.5 * sigma * sigma * T) / sT
    return norm_cdf(d2)


def bs_call_undisc(F: float, K: float, sigma: float, T: float) -> float:
    if T <= 0 or sigma <= 0:
        return max(0.0, F - K)
    sT = sigma * math.sqrt(T)
    d1 = (math.log(F / K) + 0.5 * sigma * sigma * T) / sT
    d2 = d1 - sT
    return F * norm_cdf(d1) - K * norm_cdf(d2)


def bs_put_undisc(F: float, K: float, sigma: float, T: float) -> float:
    if T <= 0 or sigma <= 0:
        return max(0.0, K - F)
    sT = sigma * math.sqrt(T)
    d1 = (math.log(F / K) + 0.5 * sigma * sigma * T) / sT
    d2 = d1 - sT
    return K * norm_cdf(-d2) - F * norm_cdf(-d1)


def liquidity_factor(weak_vol: int) -> float:
    if weak_vol >= 100:
        return 1.00
    if weak_vol >= 50:
        return 0.95
    if weak_vol >= 20:
        return 0.90
    if weak_vol >= 5:
        return 0.85
    return 0.80


def spread_payoff(strategy: str, k_long: float, k_short: float, net: float, st: float) -> float:
    if strategy == "debit_call":
        return max(0.0, st - k_long) - max(0.0, st - k_short) - net
    if strategy == "debit_put":
        return max(0.0, k_long - st) - max(0.0, k_short - st) - net
    if strategy == "credit_put":
        return net - (max(0.0, k_short - st) - max(0.0, k_long - st))
    if strategy == "credit_call":
        return net - (max(0.0, st - k_short) - max(0.0, st - k_long))
    raise ValueError(strategy)


def analytical_fair_and_ev(strategy: str, k_long: float, k_short: float, net: float, F: float, sigma: float, T: float) -> Tuple[float, float]:
    if strategy == "debit_call":
        fair = bs_call_undisc(F, k_long, sigma, T) - bs_call_undisc(F, k_short, sigma, T)
        ev = fair - net
    elif strategy == "debit_put":
        fair = bs_put_undisc(F, k_long, sigma, T) - bs_put_undisc(F, k_short, sigma, T)
        ev = fair - net
    elif strategy == "credit_put":
        fair = bs_put_undisc(F, k_short, sigma, T) - bs_put_undisc(F, k_long, sigma, T)
        ev = net - fair
    elif strategy == "credit_call":
        fair = bs_call_undisc(F, k_short, sigma, T) - bs_call_undisc(F, k_long, sigma, T)
        ev = net - fair
    else:
        raise ValueError(strategy)
    return fair, ev


def compute_deep_ev(
    spread: Dict[str, Any],
    spot: float,
    T: float,
    shift: float = 0.0,
    iv_adj_pp: float = 0.0,
    multiplier: int = 50,
    steps: int = 1200,
) -> Dict[str, Any]:
    strategy = spread["strategy"]
    k_long = spread["long_strike"]
    k_short = spread["short_strike"]
    net = spread["net"]
    max_risk = spread["max_risk"]
    width = spread["width"]
    be = spread["breakeven"]
    is_bull = strategy in ("debit_call", "credit_put")
    is_buyer = strategy in ("debit_call", "debit_put")

    F_scen = max(1.0, spot + shift)
    sigma_scen = max(0.005, (spread["avg_iv"] + iv_adj_pp) / 100.0)

    fair_net, ev_analytical = analytical_fair_and_ev(strategy, k_long, k_short, net, F_scen, sigma_scen, T)

    # Trapezoidal integration z in [-6, 6], 1200 steps
    z_min, z_max = -6.0, 6.0
    dz = (z_max - z_min) / steps
    sT = sigma_scen * math.sqrt(T) if T > 0 else 0.0
    drift = -0.5 * sigma_scen * sigma_scen * T

    ev_num = 0.0
    win_prob = 0.0
    win_sum = 0.0
    loss_prob = 0.0
    loss_sum = 0.0
    grid = []

    for i in range(steps + 1):
        z = z_min + i * dz
        w = 0.5 if (i == 0 or i == steps) else 1.0
        p = norm_pdf(z) * dz * w
        st = F_scen * math.exp(drift + sT * z)
        pf = spread_payoff(strategy, k_long, k_short, net, st)
        ev_num += pf * p
        if pf > 1e-9:
            win_prob += p
            win_sum += pf * p
        elif pf < -1e-9:
            loss_prob += p
            loss_sum += pf * p
        grid.append((p, pf))

    avg_win = (win_sum / win_prob) if win_prob > 1e-9 else 0.0
    avg_loss = (loss_sum / loss_prob) if loss_prob > 1e-9 else 0.0

    scen_pop = lognormal_prob_gt(F_scen, be, sigma_scen, T) if is_bull else (1.0 - lognormal_prob_gt(F_scen, be, sigma_scen, T))

    if strategy == "debit_call":
        full_win = lognormal_prob_gt(F_scen, k_short, sigma_scen, T)
        full_loss = 1.0 - lognormal_prob_gt(F_scen, k_long, sigma_scen, T)
    elif strategy == "debit_put":
        full_win = 1.0 - lognormal_prob_gt(F_scen, k_short, sigma_scen, T)
        full_loss = lognormal_prob_gt(F_scen, k_long, sigma_scen, T)
    elif strategy == "credit_put":
        full_win = lognormal_prob_gt(F_scen, k_short, sigma_scen, T)
        full_loss = 1.0 - lognormal_prob_gt(F_scen, k_long, sigma_scen, T)
    else:  # credit_call
        full_win = 1.0 - lognormal_prob_gt(F_scen, k_short, sigma_scen, T)
        full_loss = lognormal_prob_gt(F_scen, k_long, sigma_scen, T)

    partial_prob = max(0.0, 1.0 - full_win - full_loss)

    # Quantiles P10 / P50 / P90
    def st_at_q(q: float) -> float:
        return F_scen * math.exp(drift + sT * norm_inv(q))

    if is_bull:
        p10 = spread_payoff(strategy, k_long, k_short, net, st_at_q(0.10))
        p50 = spread_payoff(strategy, k_long, k_short, net, st_at_q(0.50))
        p90 = spread_payoff(strategy, k_long, k_short, net, st_at_q(0.90))
    else:
        p10 = spread_payoff(strategy, k_long, k_short, net, st_at_q(0.90))
        p50 = spread_payoff(strategy, k_long, k_short, net, st_at_q(0.50))
        p90 = spread_payoff(strategy, k_long, k_short, net, st_at_q(0.10))

    ev_risk = ev_num / max_risk if max_risk > 0 else 0.0

    # Exact Kelly via golden section search on grid when EV > 0
    full_kelly = 0.0
    if ev_num > 0 and max_risk > 0:
        def growth(f: float) -> float:
            total = 0.0
            for p_i, pf_i in grid:
                val = 1.0 + f * (pf_i / max_risk)
                if val <= 1e-12:
                    return -1e9
                total += p_i * math.log(val)
            return total

        lo, hi = 0.0, 0.99
        gr = (math.sqrt(5.0) - 1.0) / 2.0
        for _ in range(40):
            c_pt = hi - gr * (hi - lo)
            d_pt = lo + gr * (hi - lo)
            if growth(c_pt) > growth(d_pt):
                hi = d_pt
            else:
                lo = c_pt
        full_kelly = max(0.0, (lo + hi) / 2.0)

    # Required shift for EV=0 via bisection in [-4000, +4000]
    req_shift = None
    lo_s, hi_s = -4000.0, 4000.0
    _, f_lo = analytical_fair_and_ev(strategy, k_long, k_short, net, max(1.0, spot + lo_s), sigma_scen, T)
    _, f_hi = analytical_fair_and_ev(strategy, k_long, k_short, net, max(1.0, spot + hi_s), sigma_scen, T)
    if f_lo == 0:
        req_shift = lo_s
    elif f_hi == 0:
        req_shift = hi_s
    elif (f_lo < 0 < f_hi) or (f_lo > 0 > f_hi):
        a_s, b_s, fa = lo_s, hi_s, f_lo
        for _ in range(50):
            mid = 0.5 * (a_s + b_s)
            _, fm = analytical_fair_and_ev(strategy, k_long, k_short, net, max(1.0, spot + mid), sigma_scen, T)
            if (fa < 0 and fm < 0) or (fa > 0 and fm > 0):
                a_s, fa = mid, fm
            else:
                b_s = mid
        req_shift = round(0.5 * (a_s + b_s))

    net_ratio = net / width
    warning = None
    if is_buyer and net_ratio <= 0.30 and scen_pop < 0.35:
        warning = "⚠️ 平價假象警示：平主要因為POP低，唔係易賺"
    elif (not is_buyer) and net_ratio <= 0.20 and full_loss >= 0.10:
        warning = "⚠️ 薄租警示：收金薄而全虧概率偏高"

    if ev_risk >= 0.02:
        verdict = "情景 EV 為正，但高度受波幅與偏移假設影響，並非確定優勢"
    elif ev_risk <= -0.05:
        verdict = "現價（含滑點）未充分補償模型風險"
    else:
        verdict = "現價（含滑點）接近模型公平價"

    return {
        "ev_pts": ev_num,
        "ev_analytical_pts": ev_analytical,
        "ev_hkd": ev_num * multiplier,
        "ev_risk_pct": ev_risk,
        "scen_pop": scen_pop,
        "full_win_prob": full_win,
        "full_loss_prob": full_loss,
        "partial_prob": partial_prob,
        "avg_win": avg_win,
        "avg_loss": avg_loss,
        "p10": p10,
        "p50": p50,
        "p90": p90,
        "fair_net": fair_net,
        "net_to_width": net_ratio,
        "warning": warning,
        "full_kelly": full_kelly,
        "quarter_kelly": full_kelly / 4.0,
        "required_shift": req_shift,
        "verdict": verdict,
    }


def scan_spreads(
    contracts: List[Dict[str, Any]],
    month_str: str,
    spot: float,
    ref_date_str: str,
    preset_key: str = "balanced",
    max_width: int = 600,
    slippage: float = 5.0,
    multiplier: int = 50,
    shift: float = 0.0,
    iv_adj_pp: float = 0.0,
) -> Dict[str, Any]:
    preset = PRESETS[preset_key]
    em = compute_expected_move(contracts, month_str, spot, ref_date_str)
    sd1 = em["sd1"]
    T = em["T"]

    calls = sorted([c for c in contracts if c["month"] == month_str and c["type"] == "C"], key=lambda x: x["strike"])
    puts = sorted([c for c in contracts if c["month"] == month_str and c["type"] == "P"], key=lambda x: x["strike"])

    strategies = {
        "debit_call": {"all_count": 0, "filtered": []},
        "debit_put": {"all_count": 0, "filtered": []},
        "credit_put": {"all_count": 0, "filtered": []},
        "credit_call": {"all_count": 0, "filtered": []},
    }

    def evaluate_pair(strategy: str, long_leg: Dict[str, Any], short_leg: Dict[str, Any]):
        k_long = int(long_leg["strike"])
        k_short = int(short_leg["strike"])
        width = abs(k_short - k_long)
        if width <= 0 or width > max_width:
            return
        if long_leg["oqp"] <= 0 or short_leg["oqp"] <= 0:
            return
        if long_leg["oi"] <= 0 or short_leg["oi"] <= 0:
            return
        avg_iv = (float(long_leg["iv"]) + float(short_leg["iv"])) / 2.0
        if avg_iv <= 0:
            return

        is_buyer = strategy in ("debit_call", "debit_put")
        is_bull = strategy in ("debit_call", "credit_put")
        theo = (long_leg["oqp"] - short_leg["oqp"]) if is_buyer else (short_leg["oqp"] - long_leg["oqp"])
        net = (theo + slippage) if is_buyer else (theo - slippage)
        if not (0 < net < width):
            return

        strategies[strategy]["all_count"] += 1

        max_risk = net if is_buyer else (width - net)
        max_profit = (width - net) if is_buyer else net
        rr = max_profit / max_risk

        if strategy == "debit_call":
            be = k_long + net
            be_dist_pts = be - spot
        elif strategy == "credit_call":
            be = k_short + net
            be_dist_pts = be - spot
        elif strategy == "debit_put":
            be = k_long - net
            be_dist_pts = spot - be
        else:  # credit_put
            be = k_short - net
            be_dist_pts = spot - be

        weak_vol = min(int(long_leg["volume"]), int(short_leg["volume"]))
        weak_oi = min(int(long_leg["oi"]), int(short_leg["oi"]))

        sigma = avg_iv / 100.0
        pop = lognormal_prob_gt(spot, be, sigma, T) if is_bull else (1.0 - lognormal_prob_gt(spot, be, sigma, T))
        liq_f = liquidity_factor(weak_vol)
        adj_value = pop * min(rr, 3.0) * liq_f

        # Preset threshold check
        passes = True
        if preset_key != "all":
            if weak_vol < preset["min_vol"] or weak_oi < preset["min_oi"] or net < preset["min_net"]:
                passes = False
            if passes and is_buyer:
                if pop < preset["buyer_min_pop"] or net > width * preset["buyer_max_net_ratio"]:
                    passes = False
                if passes and sd1 is not None and sd1 > 0:
                    be_sd = abs(be_dist_pts) / sd1
                    far_sd = abs(k_short - spot) / sd1
                    if be_sd > preset["buyer_max_be_sd"] or far_sd > preset["buyer_max_far_sd"]:
                        passes = False
            elif passes and (not is_buyer):
                if pop < preset["seller_min_pop"] or pop > preset["seller_max_pop"] or net < width * preset["seller_min_net_ratio"]:
                    passes = False
                if passes and sd1 is not None and sd1 > 0:
                    short_otm_sd = ((spot - k_short) / sd1) if strategy == "credit_put" else ((k_short - spot) / sd1)
                    if short_otm_sd < preset["seller_min_otm_sd"] or short_otm_sd > preset["seller_max_otm_sd"]:
                        passes = False
        else:
            if weak_oi < 1 or net <= 0:
                passes = False

        if not passes:
            return

        F_scen = max(1.0, spot + shift)
        sigma_scen = max(0.005, (avg_iv + iv_adj_pp) / 100.0)
        fair_scen, ev_scen = analytical_fair_and_ev(strategy, k_long, k_short, net, F_scen, sigma_scen, T)

        strategies[strategy]["filtered"].append(
            {
                "strategy": strategy,
                "month": month_str,
                "type": "C" if "call" in strategy else "P",
                "long_strike": k_long,
                "short_strike": k_short,
                "long_oqp": long_leg["oqp"],
                "short_oqp": short_leg["oqp"],
                "width": width,
                "theo": theo,
                "net": net,
                "max_risk": max_risk,
                "max_risk_hkd": max_risk * multiplier,
                "max_profit": max_profit,
                "max_profit_hkd": max_profit * multiplier,
                "rr": rr,
                "breakeven": be,
                "be_dist_pts": be_dist_pts,
                "be_dist_sd": (be_dist_pts / sd1) if (sd1 is not None and sd1 > 0) else None,
                "weak_vol": weak_vol,
                "weak_oi": weak_oi,
                "avg_iv": avg_iv,
                "pop": pop,
                "liq_factor": liq_f,
                "adj_value": adj_value,
                "ev_analytical_pts": ev_scen,
                "ev_analytical_risk": ev_scen / max_risk,
                "fair_analytical": fair_scen,
                "breakeven_pop": max_risk / (max_risk + max_profit),
                "quick_pop": (net / width) if is_buyer else (1.0 - net / width),
                "pop_edge": pop - (max_risk / (max_risk + max_profit)),
                "take_profit_50_pts": (net * 0.5) if (not is_buyer) else None,
            }
        )

    # Enumerate all Call pairs (low < high)
    for i in range(len(calls)):
        for j in range(i + 1, len(calls)):
            if calls[j]["strike"] - calls[i]["strike"] > max_width:
                break
            evaluate_pair("debit_call", calls[i], calls[j])
            evaluate_pair("credit_call", calls[j], calls[i])

    # Enumerate all Put pairs (low < high)
    for i in range(len(puts)):
        for j in range(i + 1, len(puts)):
            if puts[j]["strike"] - puts[i]["strike"] > max_width:
                break
            evaluate_pair("debit_put", puts[j], puts[i])
            evaluate_pair("credit_put", puts[i], puts[j])

    for s_key in strategies:
        strategies[s_key]["filtered"].sort(
            key=lambda x: (-x["adj_value"], -x["weak_vol"], -x["weak_oi"], x["max_risk"])
        )

    return {"expected_move": em, "strategies": strategies}


def compute_oi_walls(contracts: List[Dict[str, Any]], month_str: str, spot: float) -> Dict[str, Any]:
    """
    Layer A OI walls in [spot - 1200, spot + 1200] with 100pt ATM overlap:
      - Call Max Resistance Wall: max OI Call in [spot - 100, spot + 1200]
      - Put Max Support Wall: max OI Put in [spot - 1200, spot + 100]
      - ITM Put Heavy: max OI Put in (spot + 100, spot + 1200]
      - ITM Call Heavy: max OI Call in [spot - 1200, spot - 100)
    """
    m_contracts = [c for c in contracts if c["month"] == month_str]
    calls = [c for c in m_contracts if c["type"] == "C"]
    puts = [c for c in m_contracts if c["type"] == "P"]

    def pick_max(arr):
        if not arr:
            return None
        return max(arr, key=lambda c: (c["oi"], c["volume"], -abs(c["strike"] - spot)))

    call_res_pool = [c for c in calls if spot - 100 <= c["strike"] <= spot + 1200]
    put_sup_pool = [c for c in puts if spot - 1200 <= c["strike"] <= spot + 100]
    itm_put_pool = [c for c in puts if spot + 100 < c["strike"] <= spot + 1200]
    itm_call_pool = [c for c in calls if spot - 1200 <= c["strike"] < spot - 100]

    call_wall = pick_max(call_res_pool)
    put_wall = pick_max(put_sup_pool)
    itm_put = pick_max(itm_put_pool)
    itm_call = pick_max(itm_call_pool)

    call_1200 = sum(c["oi"] for c in calls if spot - 1200 <= c["strike"] <= spot + 1200)
    put_1200 = sum(c["oi"] for c in puts if spot - 1200 <= c["strike"] <= spot + 1200)
    call_1000_above = sum(c["oi"] for c in calls if spot - 100 <= c["strike"] <= spot + 1000)
    put_1000_below = sum(c["oi"] for c in puts if spot - 1000 <= c["strike"] <= spot + 100)

    denom_1000 = call_1000_above + put_1000_below
    below_defense_pct = (put_1000_below / denom_1000 * 100.0) if denom_1000 > 0 else None

    denom_1200 = call_1200 + put_1200
    b_bull_bear_score = ((put_1200 - call_1200) / denom_1200 * 100.0) if denom_1200 > 0 else None

    return {
        "call_wall": call_wall,
        "put_wall": put_wall,
        "itm_put_heavy": itm_put,
        "itm_call_heavy": itm_call,
        "itm_put_top3": sorted(itm_put_pool, key=lambda c: (-c["oi"], -c["volume"]))[:3],
        "itm_call_top3": sorted(itm_call_pool, key=lambda c: (-c["oi"], -c["volume"]))[:3],
        "call_total_1200": call_1200,
        "put_total_1200": put_1200,
        "call_above_1000": call_1000_above,
        "put_below_1000": put_1000_below,
        "below_defense_pct": below_defense_pct,
        "b_bull_bear_score": b_bull_bear_score,
    }


def compute_iv_rank(
    current_iv: Optional[float],
    iv_series: List[float],
    manual_low: Optional[float] = None,
    manual_high: Optional[float] = None,
) -> Dict[str, Any]:
    """
    Layer B IV Rank & IV Percentile calculator (zero fabricated data):
      - IV Rank = (Current IV - Low) / (High - Low) * 100
      - IV Percentile = count(hist_iv < current_iv) / N * 100
      - Side bias thresholds: < 30 => buyer (Debit), 30..50 => neutral, > 50 => seller (Credit)
    """
    valid = [float(v) for v in (iv_series or []) if v is not None and float(v) > 0]
    sample_days = len(valid)
    obs_low = min(valid) if valid else None
    obs_high = max(valid) if valid else None

    use_manual = (
        manual_low is not None
        and manual_high is not None
        and float(manual_low) > 0
        and float(manual_high) > float(manual_low)
    )
    low_iv = float(manual_low) if use_manual else obs_low
    high_iv = float(manual_high) if use_manual else obs_high

    iv_rank = None
    if current_iv is not None and low_iv is not None and high_iv is not None:
        if high_iv > low_iv:
            iv_rank = max(0.0, min(100.0, (float(current_iv) - low_iv) / (high_iv - low_iv) * 100.0))

    iv_percentile = None
    if current_iv is not None and sample_days >= 2:
        below = sum(1 for v in valid if v < float(current_iv))
        iv_percentile = (below / sample_days) * 100.0

    if iv_rank is None:
        side_bias = "unknown"
        side_label = "樣本不足／區間為 0（暫依方向＋EV把關）"
    elif iv_rank < 30.0:
        side_bias = "buyer"
        side_label = "低 IV｜偏買方 Debit（博真郁動、贏多輸少）"
    elif iv_rank <= 50.0:
        side_bias = "neutral"
        side_label = "中 IV｜買賣方皆可（嚴看方向與 EV）"
    else:
        side_bias = "seller"
        side_label = "高 IV｜偏賣方 Credit 收租（食時間值、賺50%平倉）"

    return {
        "current_iv": float(current_iv) if current_iv is not None else None,
        "sample_days": sample_days,
        "is_full_year": sample_days >= 200 or use_manual,
        "source_mode": "manual_52w" if use_manual else "observed",
        "obs_low": obs_low,
        "obs_high": obs_high,
        "low_iv": low_iv,
        "high_iv": high_iv,
        "iv_rank": round(iv_rank, 1) if iv_rank is not None else None,
        "iv_percentile": round(iv_percentile, 1) if iv_percentile is not None else None,
        "side_bias": side_bias,
        "side_label": side_label,
    }
