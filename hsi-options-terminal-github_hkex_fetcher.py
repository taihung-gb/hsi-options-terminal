"""
HKEX Hang Seng Index Options Daily Market Report fetcher, parser, and CSV/JSON/Raw-text importer.
Official source: https://www.hkex.com.hk/eng/stat/dmstat/dayrpt/hsioYYMMDD.htm
"""

import csv
import html
import io
import json
import re
import ssl
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, date, timedelta, timezone
from statistics import median
from typing import Any, Dict, List, Optional, Tuple

from db import OptionsDB

HKT = timezone(timedelta(hours=8))
HKEX_URL_TEMPLATE = "https://www.hkex.com.hk/eng/stat/dmstat/dayrpt/hsio{yymmdd}.htm"

MONTH_MAP = {
    "JAN": 1, "FEB": 2, "MAR": 3, "APR": 4, "MAY": 5, "JUN": 6,
    "JUL": 7, "AUG": 8, "SEP": 9, "OCT": 10, "NOV": 11, "DEC": 12,
}
NUM_TO_MONTH = {v: k for k, v in MONTH_MAP.items()}

CONTRACT_LINE_RE = re.compile(r"^([A-Z]{3}-\d{2})\s+([\d,]+)\s+([CP])(?:\s+|\s*\|\s*)(.+)$")


def now_hkt() -> datetime:
    return datetime.now(HKT)


def now_hkt_iso() -> str:
    return now_hkt().strftime("%Y-%m-%d %H:%M:%S HKT")


def normalize_month(raw: str) -> Optional[str]:
    """
    Normalize month formats: DEC-26, DEC26, 2026-12, 202612 -> DEC-26.
    """
    if not raw:
        return None
    s = str(raw).strip().upper()
    m = re.match(r"^([A-Z]{3})-?(\d{2})$", s)
    if m and m.group(1) in MONTH_MAP:
        return f"{m.group(1)}-{m.group(2)}"
    m2 = re.match(r"^(\d{4})-?(\d{2})$", s)
    if m2:
        yr = int(m2.group(1))
        mo = int(m2.group(2))
        if 1 <= mo <= 12:
            return f"{NUM_TO_MONTH[mo]}-{yr % 100:02d}"
    return None


def month_to_ym(month_str: str) -> Tuple[int, int]:
    m = re.match(r"^([A-Z]{3})-(\d{2})$", month_str.upper())
    if not m or m.group(1) not in MONTH_MAP:
        return (9999, 12)
    yr = 2000 + int(m.group(2))
    mo = MONTH_MAP[m.group(1)]
    return (yr, mo)


def normalize_date(raw: str) -> Optional[str]:
    if not raw:
        return None
    s = str(raw).strip()
    m = re.match(r"^(\d{4})-(\d{1,2})-(\d{1,2})$", s)
    if m:
        return f"{int(m.group(1)):04d}-{int(m.group(2)):02d}-{int(m.group(3)):02d}"
    m2 = re.match(r"^(\d{4})/(\d{1,2})/(\d{1,2})$", s)
    if m2:
        return f"{int(m2.group(1)):04d}-{int(m2.group(2)):02d}-{int(m2.group(3)):02d}"
    m3 = re.match(r"^(\d{4})(\d{2})(\d{2})$", s)
    if m3:
        return f"{int(m3.group(1)):04d}-{int(m3.group(2)):02d}-{int(m3.group(3)):02d}"
    return None


def parse_hkex_number(tok: str) -> float:
    t = tok.strip().replace(",", "").replace("%", "")
    if t in ("", "-", "--", "---", "N/A", "n/a", "."):
        return 0.0
    return float(t)


def detect_report_status(text: str) -> str:
    upper = text[:4000].upper()
    if "PROVISIONAL" in upper:
        return "初步版 (Provisional)"
    if "FINAL" in upper:
        return "最終版 (Final)"
    if "DAILY MARKET REPORT" in upper:
        return "HKEX每日市場報告（未標明初步/最終）"
    return "未能核實"


def detect_date_from_hkex_text(text: str) -> Optional[str]:
    head = text[:3000].upper()
    # e.g. 18 DEC 2026 or 18 DECEMBER 2026
    m = re.search(
        r"\b(\d{1,2})\s+(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]*\s+(20\d{2})\b",
        head,
    )
    if m:
        day = int(m.group(1))
        mo = MONTH_MAP[m.group(2)]
        yr = int(m.group(3))
        try:
            return date(yr, mo, day).strftime("%Y-%m-%d")
        except ValueError:
            pass
    m2 = re.search(r"\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b", head)
    if m2:
        try:
            return date(int(m2.group(1)), int(m2.group(2)), int(m2.group(3))).strftime("%Y-%m-%d")
        except ValueError:
            pass
    return None


def pick_spot_and_next_month(contracts: List[Dict[str, Any]], date_str: str) -> Tuple[str, Optional[str]]:
    """
    Layer A rule: spot_month / next_month = earliest two contract months starting from the report's month.
    """
    ref_yr, ref_mo = int(date_str[:4]), int(date_str[5:7])
    ref_ym = (ref_yr, ref_mo)
    months = sorted({c["month"] for c in contracts}, key=month_to_ym)
    eligible = [m for m in months if month_to_ym(m) >= ref_ym]
    if not eligible:
        eligible = months
    spot_m = eligible[0] if len(eligible) >= 1 else ""
    next_m = eligible[1] if len(eligible) >= 2 else None
    return spot_m, next_m


def compute_implied_spot(contracts: List[Dict[str, Any]], spot_month: str) -> Dict[str, Any]:
    """
    Layer A Put-Call Parity:
      S ≈ K + Call_OQP - Put_OQP
      Take the 7 strikes in spot_month with smallest |Call_OQP - Put_OQP|, take median, round.
      Fallback: most active strike in spot_month.
    Layer B addition:
      Also returns atm_parity_spot (single strike with smallest |C - P|) for side-by-side comparison.
    """
    by_strike: Dict[int, Dict[str, Dict[str, Any]]] = {}
    for c in contracts:
        if c["month"] == spot_month:
            by_strike.setdefault(int(c["strike"]), {})[c["type"]] = c

    pairs = []
    for k, pair in by_strike.items():
        if "C" in pair and "P" in pair:
            c_oqp = float(pair["C"]["oqp"])
            p_oqp = float(pair["P"]["oqp"])
            if c_oqp > 0 and p_oqp > 0:
                diff = abs(c_oqp - p_oqp)
                est = k + c_oqp - p_oqp
                act = int(pair["C"]["volume"]) + int(pair["P"]["volume"])
                oi_sum = int(pair["C"]["oi"]) + int(pair["P"]["oi"])
                pairs.append((diff, -act, -oi_sum, k, est))

    if pairs:
        pairs.sort(key=lambda x: (x[0], x[1], x[2], x[3]))
        top7 = pairs[:7]
        med = median([p[4] for p in top7])
        implied = float(round(med))
        atm_single = float(round(pairs[0][4]))
        return {
            "implied_spot": implied,
            "spot_method": "parity",
            "atm_parity_spot": atm_single,
            "parity_sample_count": len(top7),
        }

    # Fallback: most active strike in spot_month
    best_strike = None
    best_key = (-1, -1, 0)
    for k, pair in by_strike.items():
        vol = sum(int(x["volume"]) for x in pair.values())
        oi = sum(int(x["oi"]) for x in pair.values())
        key = (vol, oi, -k)
        if key > best_key:
            best_key = key
            best_strike = k

    return {
        "implied_spot": float(best_strike) if best_strike is not None else None,
        "spot_method": "active_strike" if best_strike is not None else "unverified",
        "atm_parity_spot": None,
        "parity_sample_count": 0,
    }


def _tokenize_hkex_numeric_tail(tail: str) -> List[str]:
    """
    Normalize a contract row's trailing numeric columns without ever merging an empty-cell '-' with the next number:
      - Replace vertical pipe separators '|' (between AHS | Day | Combined) with spaces.
      - Strip asterisk footnote markers '*' / '**' (e.g. '125*' or '125 *').
      - Merge a standalone '+' sign with the immediately following numeric token (since '+' is never an empty placeholder).
    """
    cleaned = tail.replace("|", " ")
    cleaned = re.sub(r"\*+", " ", cleaned)
    raw_tokens = cleaned.split()
    merged: List[str] = []
    idx = 0
    while idx < len(raw_tokens):
        tok = raw_tokens[idx]
        if tok == "+" and idx + 1 < len(raw_tokens) and re.match(r"^[\d,]+(?:\.\d+)?%?$", raw_tokens[idx + 1]):
            merged.append("+" + raw_tokens[idx + 1])
            idx += 2
            continue
        merged.append(tok)
        idx += 1
    return merged


def parse_hkex_report_text(raw_text: str) -> Tuple[List[Dict[str, Any]], Dict[str, Any]]:
    """
    Parse HKEX daily options report (<PRE> fixed-width text or plain pasted text).
    Regex: ^([A-Z]{3}-\d{2})\s+([\d,]+)\s+([CP])
    Strictly expects EXACTLY 17 numeric fields after MONTH STRIKE C/P (AHS 5 | Day 7 | Combined 5):
      [8]  = O.Q.P.
      [10] = IV%
      [14] = Combined Volume
      [15] = Open Interest (OI)
      [16] = OI Change
    Rows with token count != 17 are NEVER silently mis-indexed; they are rejected and logged for diagnostics.
    < 50 valid lines -> invalid report.
    """
    report_status = detect_report_status(raw_text)
    detected_date = detect_date_from_hkex_text(raw_text)

    pre_blocks = re.findall(r"<pre[^>]*>(.*?)</pre>", raw_text, flags=re.IGNORECASE | re.DOTALL)
    body = "\n".join(pre_blocks) if pre_blocks else raw_text
    body = re.sub(r"<[^>]+>", "", body)
    body = html.unescape(body)

    contracts_map: Dict[Tuple[str, int, str], Dict[str, Any]] = {}
    duplicates = 0
    malformed = 0
    total_candidate_lines = 0
    sample_malformed: List[Dict[str, Any]] = []
    sample_parsed: List[Dict[str, Any]] = []

    for line in body.splitlines():
        s = line.strip()
        if not s:
            continue
        m = CONTRACT_LINE_RE.match(s)
        if not m:
            continue
        total_candidate_lines += 1
        month = m.group(1).upper()
        strike = int(m.group(2).replace(",", ""))
        opt_type = m.group(3).upper()
        rest_tokens = _tokenize_hkex_numeric_tail(m.group(4))

        if len(rest_tokens) != 17:
            malformed += 1
            if len(sample_malformed) < 5:
                sample_malformed.append(
                    {
                        "raw": s,
                        "token_count": len(rest_tokens),
                        "tokens": {str(i): t for i, t in enumerate(rest_tokens)},
                    }
                )
            continue

        try:
            oqp = parse_hkex_number(rest_tokens[8])
            iv = parse_hkex_number(rest_tokens[10])
            volume = int(round(parse_hkex_number(rest_tokens[14])))
            oi = int(round(parse_hkex_number(rest_tokens[15])))
            oi_change = int(round(parse_hkex_number(rest_tokens[16])))
        except ValueError:
            malformed += 1
            if len(sample_malformed) < 5:
                sample_malformed.append(
                    {
                        "raw": s,
                        "token_count": len(rest_tokens),
                        "error": "numeric_parse_failed",
                        "tokens": {str(i): t for i, t in enumerate(rest_tokens)},
                    }
                )
            continue

        key = (month, strike, opt_type)
        if key in contracts_map:
            duplicates += 1
        rec = {
            "month": month,
            "strike": strike,
            "type": opt_type,
            "oqp": oqp,
            "iv": iv,
            "volume": volume,
            "oi": oi,
            "oi_change": oi_change,
        }
        contracts_map[key] = rec

        if len(sample_parsed) < 3 or (strike == 22000 and opt_type == "C" and len(sample_parsed) < 6):
            sample_parsed.append(
                {
                    "contract": f"{month} {strike} {opt_type}",
                    "tokens_0_16": {str(i): t for i, t in enumerate(rest_tokens)},
                    "extracted": {"oqp": oqp, "iv": iv, "volume": volume, "oi": oi, "oi_change": oi_change},
                }
            )

    contracts = list(contracts_map.values())
    months_found = sorted({c["month"] for c in contracts}, key=month_to_ym)

    validation = {
        "valid_rows": len(contracts),
        "candidate_lines": total_candidate_lines,
        "duplicates": duplicates,
        "malformed_rows": malformed,
        "detected_date": detected_date,
        "months_found": months_found,
        "report_status": report_status,
        "is_valid": len(contracts) >= 50,
        "sample_malformed": sample_malformed,
        "sample_parsed": sample_parsed,
    }
    return contracts, validation


def fetch_hkex_single_day(target_date: date, timeout: int = 15) -> Dict[str, Any]:
    yymmdd = target_date.strftime("%y%m%d")
    date_str = target_date.strftime("%Y-%m-%d")
    url = HKEX_URL_TEMPLATE.format(yymmdd=yymmdd)

    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) HSI-Options-Quant-Terminal/1.0",
            "Accept": "text/html,text/plain,*/*",
        },
    )
    ctx = ssl.create_default_context()
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=ctx) as resp:
            raw_bytes = resp.read()
            text = raw_bytes.decode("utf-8", errors="replace")
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return {"date": date_str, "status": "not_found", "http_code": 404, "url": url}
        return {"date": date_str, "status": "error", "error": f"HTTP {e.code}", "url": url}
    except Exception as e:
        return {"date": date_str, "status": "error", "error": str(e), "url": url}

    contracts, validation = parse_hkex_report_text(text)
    if not validation["is_valid"]:
        return {
            "date": date_str,
            "status": "invalid",
            "error": f"有效合約少於50行（僅 {validation['valid_rows']} 行）",
            "url": url,
            "validation": validation,
        }

    spot_month, next_month = pick_spot_and_next_month(contracts, date_str)
    parity = compute_implied_spot(contracts, spot_month)

    return {
        "date": date_str,
        "status": "ok",
        "url": url,
        "spot_month": spot_month,
        "next_month": next_month,
        "implied_spot": parity["implied_spot"],
        "contracts": contracts,
        "meta": {
            "report_status": validation["report_status"],
            "spot_method": parity["spot_method"],
            "atm_parity_spot": parity["atm_parity_spot"],
            "parity_sample_count": parity["parity_sample_count"],
        },
        "validation": validation,
    }


def sync_hkex_data(db: OptionsDB, force_backfill: bool = False, ref_today: Optional[date] = None) -> Dict[str, Any]:
    """
    Layer A sync strategy:
      - If stored days < 20 (or force_backfill): scan back from HKT today up to 45 calendar days
        in parallel batches until 20 trading days are stored.
      - Steady state (>= 20 days): fetch recent ~3 trading days (scan 8 calendar days),
        always re-fetching the newest 2 valid trading days even if already stored.
      - Keep latest 25 trading days; older pruned automatically.
    """
    today = ref_today or now_hkt().date()
    existing = db.list_snapshots()
    existing_dates = {s["date"] for s in existing}
    is_backfill = force_backfill or len(existing_dates) < 20

    fetched_ok = []
    skipped_404 = 0
    errors = []

    if is_backfill:
        # Build candidate weekdays up to 45 calendar days back
        candidates = []
        for offset in range(0, 45):
            d = today - timedelta(days=offset)
            if d.weekday() < 5:  # Mon-Fri
                candidates.append(d)

        # Parallel batch fetching (6 workers), process in chunks of 10 so we can stop once >= 20 trading days collected
        valid_collected = set(existing_dates)
        # Always include latest 2 existing dates for refresh
        latest_two = sorted(existing_dates, reverse=True)[:2]

        for i in range(0, len(candidates), 10):
            batch = candidates[i : i + 10]
            to_fetch = []
            for d in batch:
                ds = d.strftime("%Y-%m-%d")
                if ds not in existing_dates or ds in latest_two:
                    to_fetch.append(d)

            if to_fetch:
                with ThreadPoolExecutor(max_workers=6) as pool:
                    futs = {pool.submit(fetch_hkex_single_day, d): d for d in to_fetch}
                    for fut in as_completed(futs):
                        res = fut.result()
                        if res["status"] == "ok":
                            db.save_snapshot(
                                date_str=res["date"],
                                spot_month=res["spot_month"],
                                next_month=res["next_month"],
                                implied_spot=res["implied_spot"],
                                source="hkex",
                                fetched_at=now_hkt_iso(),
                                contracts=res["contracts"],
                                meta=res["meta"],
                                prune=False,
                            )
                            fetched_ok.append(res["date"])
                            valid_collected.add(res["date"])
                        elif res["status"] == "not_found":
                            skipped_404 += 1
                        else:
                            errors.append({"date": res["date"], "error": res.get("error", "unknown")})

            if len(valid_collected) >= 20:
                break

        # Prune once after batch backfill
        with db.connect() as conn:
            db._prune_old_days(conn, 25)
    else:
        # Steady state: scan last 8 calendar days (~5-6 weekdays), save up to 3 most recent trading days,
        # always re-fetching latest 2 trading days even if already in DB
        candidates = [today - timedelta(days=o) for o in range(0, 9) if (today - timedelta(days=o)).weekday() < 5]
        results = []
        with ThreadPoolExecutor(max_workers=5) as pool:
            futs = {pool.submit(fetch_hkex_single_day, d): d for d in candidates}
            for fut in as_completed(futs):
                results.append(fut.result())

        results.sort(key=lambda r: r["date"], reverse=True)
        ok_count = 0
        for res in results:
            if res["status"] == "ok":
                ok_count += 1
                if ok_count <= 3:
                    db.save_snapshot(
                        date_str=res["date"],
                        spot_month=res["spot_month"],
                        next_month=res["next_month"],
                        implied_spot=res["implied_spot"],
                        source="hkex",
                        fetched_at=now_hkt_iso(),
                        contracts=res["contracts"],
                        meta=res["meta"],
                        prune=True,
                    )
                    fetched_ok.append(res["date"])
            elif res["status"] == "not_found":
                skipped_404 += 1
            else:
                errors.append({"date": res["date"], "error": res.get("error", "unknown")})

    total_after = len(db.list_snapshots())
    return {
        "mode": "backfill" if is_backfill else "steady_update",
        "fetched_dates": sorted(fetched_ok, reverse=True),
        "fetched_count": len(fetched_ok),
        "skipped_404": skipped_404,
        "errors": errors,
        "total_stored_days": total_after,
        "updated_at": now_hkt_iso(),
    }


def import_csv_or_json(db: OptionsDB, content: str, fmt: str = "auto") -> Dict[str, Any]:
    """
    Manual CSV/JSON fallback importer.
    Required fields: date,month,strike,type,oqp,iv,volume,oi,oi_change
    JSON: list [...] or {"rows": [...]}
    Month accepts: DEC-26, DEC26, 2026-12, 202612
    Same date overwrites existing snapshot with source='upload'.
    """
    required_cols = {"date", "month", "strike", "type", "oqp", "iv", "volume", "oi", "oi_change"}
    text = content.strip()
    if not text:
        raise ValueError("匯入內容為空。")

    if fmt == "auto":
        fmt = "json" if (text.startswith("[") or text.startswith("{")) else "csv"

    raw_rows: List[Dict[str, Any]] = []
    if fmt == "json":
        try:
            parsed = json.loads(text)
        except json.JSONDecodeError as e:
            raise ValueError(f"JSON 格式錯誤：{e}")
        if isinstance(parsed, dict) and "rows" in parsed and isinstance(parsed["rows"], list):
            raw_rows = parsed["rows"]
        elif isinstance(parsed, list):
            raw_rows = parsed
        else:
            raise ValueError("JSON 必須為陣列 [...] 或包含 rows 陣列的物件 {\"rows\": [...]}。")
    elif fmt == "csv":
        reader = csv.DictReader(io.StringIO(text))
        if not reader.fieldnames:
            raise ValueError("CSV 缺少標題列。所需欄位：date,month,strike,type,oqp,iv,volume,oi,oi_change")
        norm_fields = {f.strip().lower() for f in reader.fieldnames if f}
        missing = required_cols - norm_fields
        if missing:
            raise ValueError(
                f"CSV 缺少必要欄位：{', '.join(sorted(missing))}。所需欄位：date,month,strike,type,oqp,iv,volume,oi,oi_change"
            )
        for row in reader:
            raw_rows.append({k.strip().lower(): v for k, v in row.items() if k is not None})
    else:
        raise ValueError(f"不支援的格式：{fmt}")

    if not raw_rows:
        raise ValueError("未找到任何合約資料列。")

    grouped: Dict[str, Dict[Tuple[str, int, str], Dict[str, Any]]] = {}
    duplicates = 0
    invalid_rows = 0
    errors_sample: List[str] = []

    for idx, r in enumerate(raw_rows, start=1):
        row = {str(k).strip().lower(): v for k, v in r.items()}
        missing = [c for c in required_cols if c not in row or row[c] is None or str(row[c]).strip() == ""]
        if missing:
            invalid_rows += 1
            if len(errors_sample) < 5:
                errors_sample.append(f"第 {idx} 行缺少欄位：{', '.join(missing)}")
            continue

        d_norm = normalize_date(str(row["date"]))
        m_norm = normalize_month(str(row["month"]))
        opt_type = str(row["type"]).strip().upper()
        if opt_type in ("CALL", "C"):
            opt_type = "C"
        elif opt_type in ("PUT", "P"):
            opt_type = "P"

        if not d_norm or not m_norm or opt_type not in ("C", "P"):
            invalid_rows += 1
            if len(errors_sample) < 5:
                errors_sample.append(f"第 {idx} 行日期/月份/方向格式錯誤（date={row['date']}, month={row['month']}, type={row['type']}）")
            continue

        try:
            strike = int(round(parse_hkex_number(str(row["strike"]))))
            oqp = parse_hkex_number(str(row["oqp"]))
            iv = parse_hkex_number(str(row["iv"]))
            volume = int(round(parse_hkex_number(str(row["volume"]))))
            oi = int(round(parse_hkex_number(str(row["oi"]))))
            oi_change = int(round(parse_hkex_number(str(row["oi_change"]))))
        except ValueError:
            invalid_rows += 1
            if len(errors_sample) < 5:
                errors_sample.append(f"第 {idx} 行數值解析失敗")
            continue

        key = (m_norm, strike, opt_type)
        day_bucket = grouped.setdefault(d_norm, {})
        if key in day_bucket:
            duplicates += 1
        day_bucket[key] = {
            "month": m_norm,
            "strike": strike,
            "type": opt_type,
            "oqp": oqp,
            "iv": iv,
            "volume": volume,
            "oi": oi,
            "oi_change": oi_change,
        }

    if not grouped:
        raise ValueError(
            "全部資料列皆無法解析。" + (" 錯誤範例：" + "；".join(errors_sample) if errors_sample else "")
        )

    saved_dates = []
    total_saved_rows = 0
    months_all = set()

    for d_str in sorted(grouped.keys()):
        contracts = list(grouped[d_str].values())
        # Check if IV was supplied as decimals (e.g. 0.13 instead of 13.0)
        pos_ivs = [c["iv"] for c in contracts if c["iv"] > 0]
        if pos_ivs and max(pos_ivs) <= 1.5:
            for c in contracts:
                c["iv"] = round(c["iv"] * 100.0, 4)

        spot_m, next_m = pick_spot_and_next_month(contracts, d_str)
        parity = compute_implied_spot(contracts, spot_m)
        cnt = db.save_snapshot(
            date_str=d_str,
            spot_month=spot_m,
            next_month=next_m,
            implied_spot=parity["implied_spot"],
            source="upload",
            fetched_at=now_hkt_iso(),
            contracts=contracts,
            meta={
                "report_status": "手動匯入（未能核實初步/最終）",
                "spot_method": parity["spot_method"],
                "atm_parity_spot": parity["atm_parity_spot"],
                "parity_sample_count": parity["parity_sample_count"],
            },
            prune=True,
        )
        saved_dates.append(d_str)
        total_saved_rows += cnt
        months_all.update({c["month"] for c in contracts})

    return {
        "status": "ok",
        "format": fmt,
        "saved_dates": sorted(saved_dates, reverse=True),
        "valid_rows": total_saved_rows,
        "duplicates": duplicates,
        "invalid_rows": invalid_rows,
        "errors_sample": errors_sample,
        "months_found": sorted(months_all, key=month_to_ym),
        "total_stored_days": len(db.list_snapshots()),
    }


def import_raw_hkex_text(db: OptionsDB, raw_text: str, date_override: Optional[str] = None) -> Dict[str, Any]:
    """
    Layer B: Import pasted HKEX raw daily market report text (<PRE> or plain text) with validation summary.
    """
    contracts, validation = parse_hkex_report_text(raw_text)
    if not validation["is_valid"]:
        raise ValueError(
            f"HKEX 原文解析失敗：僅解析到 {validation['valid_rows']} 行有效合約（少於 50 行門檻）。"
            f"候選行 {validation['candidate_lines']}、格式不符 {validation['malformed_rows']}。"
        )

    date_str = normalize_date(date_override) if date_override else validation["detected_date"]
    if not date_str:
        raise ValueError("無法從 HKEX 報告原文自動識別交易日期，請在日期欄手動輸入 YYYY-MM-DD。")

    spot_m, next_m = pick_spot_and_next_month(contracts, date_str)
    parity = compute_implied_spot(contracts, spot_m)

    db.save_snapshot(
        date_str=date_str,
        spot_month=spot_m,
        next_month=next_m,
        implied_spot=parity["implied_spot"],
        source="upload",
        fetched_at=now_hkt_iso(),
        contracts=contracts,
        meta={
            "report_status": validation["report_status"],
            "spot_method": parity["spot_method"],
            "atm_parity_spot": parity["atm_parity_spot"],
            "parity_sample_count": parity["parity_sample_count"],
        },
        prune=True,
    )

    return {
        "status": "ok",
        "format": "hkex_raw",
        "saved_dates": [date_str],
        "spot_month": spot_m,
        "next_month": next_m,
        "implied_spot": parity["implied_spot"],
        "valid_rows": validation["valid_rows"],
        "duplicates": validation["duplicates"],
        "invalid_rows": validation["malformed_rows"],
        "months_found": validation["months_found"],
        "report_status": validation["report_status"],
        "total_stored_days": len(db.list_snapshots()),
    }
