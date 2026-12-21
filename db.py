"""
SQLite storage layer for HSI Options Quantitative Terminal.
Exact Layer A schema:
  - snapshots(date PRIMARY KEY, spot_month, next_month, implied_spot, source, fetched_at)
  - contracts(date, month, strike, type, oqp, iv, volume, oi, oi_change)
Plus Layer B metadata table:
  - snapshot_meta(date PRIMARY KEY, report_status, spot_method, atm_parity_spot, parity_sample_count)
"""

import os
import sqlite3
from contextlib import contextmanager
from statistics import median
from typing import Dict, List, Optional, Any

DEFAULT_DB_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "hsi_options.db")
MAX_RETENTION_DAYS = 25



def _compute_atm_iv_for_month(contracts: List[Dict[str, Any]], month_str: Optional[str], spot: Optional[float]) -> Optional[float]:
    if not month_str or spot is None or spot <= 0:
        return None
    cands = [c for c in contracts if c.get("month") == month_str and float(c.get("iv", 0) or 0) > 0]
    if not cands:
        return None
    cands.sort(key=lambda c: (abs(int(c["strike"]) - float(spot)), int(c["strike"]), 0 if c["type"] == "C" else 1))
    top4 = cands[:4]
    return round(float(median([float(c["iv"]) for c in top4])), 2)


class OptionsDB:
    def __init__(self, db_path: str = DEFAULT_DB_PATH):
        self.db_path = db_path
        os.makedirs(os.path.dirname(os.path.abspath(db_path)), exist_ok=True)
        self._init_schema()

    @contextmanager
    def connect(self):
        conn = sqlite3.connect(self.db_path, timeout=30)
        conn.row_factory = sqlite3.Row
        try:
            conn.execute("PRAGMA journal_mode=WAL;")
            conn.execute("PRAGMA foreign_keys=ON;")
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def _init_schema(self):
        with self.connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS snapshots (
                    date TEXT PRIMARY KEY,
                    spot_month TEXT NOT NULL,
                    next_month TEXT,
                    implied_spot REAL,
                    source TEXT NOT NULL,
                    fetched_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS contracts (
                    date TEXT NOT NULL,
                    month TEXT NOT NULL,
                    strike INTEGER NOT NULL,
                    type TEXT NOT NULL CHECK (type IN ('C', 'P')),
                    oqp REAL NOT NULL,
                    iv REAL NOT NULL,
                    volume INTEGER NOT NULL,
                    oi INTEGER NOT NULL,
                    oi_change INTEGER NOT NULL,
                    PRIMARY KEY (date, month, strike, type)
                );

                CREATE INDEX IF NOT EXISTS idx_contracts_date_month
                    ON contracts(date, month);
                CREATE INDEX IF NOT EXISTS idx_contracts_lookup
                    ON contracts(month, strike, type, date);

                CREATE TABLE IF NOT EXISTS snapshot_meta (
                    date TEXT PRIMARY KEY,
                    report_status TEXT,
                    spot_method TEXT,
                    atm_parity_spot REAL,
                    parity_sample_count INTEGER
                );

                CREATE TABLE IF NOT EXISTS iv_history (
                    date TEXT PRIMARY KEY,
                    spot_month TEXT NOT NULL,
                    next_month TEXT,
                    implied_spot REAL,
                    spot_atm_iv REAL,
                    next_atm_iv REAL
                );
                """
            )

    def save_snapshot(
        self,
        date_str: str,
        spot_month: str,
        next_month: Optional[str],
        implied_spot: Optional[float],
        source: str,
        fetched_at: str,
        contracts: List[Dict[str, Any]],
        meta: Optional[Dict[str, Any]] = None,
        prune: bool = True,
    ) -> int:
        with self.connect() as conn:
            conn.execute("DELETE FROM contracts WHERE date = ?", (date_str,))
            conn.execute("DELETE FROM snapshots WHERE date = ?", (date_str,))
            conn.execute("DELETE FROM snapshot_meta WHERE date = ?", (date_str,))

            conn.execute(
                """
                INSERT INTO snapshots (date, spot_month, next_month, implied_spot, source, fetched_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (date_str, spot_month, next_month, implied_spot, source, fetched_at),
            )

            rows = [
                (
                    date_str,
                    c["month"],
                    int(c["strike"]),
                    c["type"],
                    float(c["oqp"]),
                    float(c["iv"]),
                    int(c["volume"]),
                    int(c["oi"]),
                    int(c["oi_change"]),
                )
                for c in contracts
            ]
            conn.executemany(
                """
                INSERT OR REPLACE INTO contracts
                    (date, month, strike, type, oqp, iv, volume, oi, oi_change)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                rows,
            )

            if meta:
                conn.execute(
                    """
                    INSERT OR REPLACE INTO snapshot_meta
                        (date, report_status, spot_method, atm_parity_spot, parity_sample_count)
                    VALUES (?, ?, ?, ?, ?)
                    """,
                    (
                        date_str,
                        meta.get("report_status", "未能核實"),
                        meta.get("spot_method", "parity"),
                        meta.get("atm_parity_spot"),
                        meta.get("parity_sample_count", 0),
                    ),
                )

            spot_atm_iv = _compute_atm_iv_for_month(contracts, spot_month, implied_spot)
            next_atm_iv = _compute_atm_iv_for_month(contracts, next_month, implied_spot)
            conn.execute(
                """
                INSERT OR REPLACE INTO iv_history
                    (date, spot_month, next_month, implied_spot, spot_atm_iv, next_atm_iv)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (date_str, spot_month, next_month, implied_spot, spot_atm_iv, next_atm_iv),
            )

            if prune:
                self._prune_old_days(conn, MAX_RETENTION_DAYS)

        return len(rows)

    def _prune_old_days(self, conn: sqlite3.Connection, keep: int = MAX_RETENTION_DAYS):
        cur = conn.execute(
            "SELECT date FROM snapshots ORDER BY date DESC LIMIT -1 OFFSET ?",
            (keep,),
        )
        old_dates = [row["date"] for row in cur.fetchall()]
        if old_dates:
            placeholders = ",".join("?" for _ in old_dates)
            conn.execute(f"DELETE FROM contracts WHERE date IN ({placeholders})", old_dates)
            conn.execute(f"DELETE FROM snapshots WHERE date IN ({placeholders})", old_dates)
            conn.execute(f"DELETE FROM snapshot_meta WHERE date IN ({placeholders})", old_dates)

    def list_snapshots(self) -> List[Dict[str, Any]]:
        with self.connect() as conn:
            cur = conn.execute(
                """
                SELECT s.date, s.spot_month, s.next_month, s.implied_spot, s.source, s.fetched_at,
                       m.report_status, m.spot_method, m.atm_parity_spot, m.parity_sample_count,
                       (SELECT COUNT(*) FROM contracts c WHERE c.date = s.date) AS contract_count
                FROM snapshots s
                LEFT JOIN snapshot_meta m ON s.date = m.date
                ORDER BY s.date DESC
                """
            )
            return [dict(r) for r in cur.fetchall()]

    def get_snapshot(self, date_str: Optional[str] = None) -> Optional[Dict[str, Any]]:
        with self.connect() as conn:
            if date_str:
                cur = conn.execute(
                    """
                    SELECT s.*, m.report_status, m.spot_method, m.atm_parity_spot, m.parity_sample_count
                    FROM snapshots s
                    LEFT JOIN snapshot_meta m ON s.date = m.date
                    WHERE s.date = ?
                    """,
                    (date_str,),
                )
            else:
                cur = conn.execute(
                    """
                    SELECT s.*, m.report_status, m.spot_method, m.atm_parity_spot, m.parity_sample_count
                    FROM snapshots s
                    LEFT JOIN snapshot_meta m ON s.date = m.date
                    ORDER BY s.date DESC
                    LIMIT 1
                    """
                )
            row = cur.fetchone()
            if not row:
                return None
            snap = dict(row)
            c_cur = conn.execute(
                """
                SELECT date, month, strike, type, oqp, iv, volume, oi, oi_change
                FROM contracts
                WHERE date = ?
                ORDER BY month ASC, strike ASC, type ASC
                """,
                (snap["date"],),
            )
            snap["contracts"] = [dict(r) for r in c_cur.fetchall()]
            return snap

    def get_prior_dates(self, date_str: str, limit: int = 19) -> List[str]:
        with self.connect() as conn:
            cur = conn.execute(
                "SELECT date FROM snapshots WHERE date < ? ORDER BY date DESC LIMIT ?",
                (date_str, limit),
            )
            return [r["date"] for r in cur.fetchall()]

    def get_uoa_data(self, date_str: str) -> Dict[str, Any]:
        """
        Compute UOA metrics for all contracts on date_str using up to 19 stored prior trading days.
        Layer A rules:
          - hist_avg_vol = mean volume of exact contract (month, strike, type) over stored prior days (max 19).
          - multiple = volume / max(10, hist_avg_vol); contracts with 0 prior days have multiple=None.
          - iv_change = today_iv - prev_trading_day_iv; None if no previous trading day or missing contract.
        """
        snap = self.get_snapshot(date_str)
        if not snap:
            return {"date": date_str, "prior_days_count": 0, "prev_date": None, "rows": []}

        prior_dates = self.get_prior_dates(date_str, limit=19)
        prev_date = prior_dates[0] if prior_dates else None

        hist_vol_map: Dict[tuple, List[int]] = {}
        prev_iv_map: Dict[tuple, float] = {}

        if prior_dates:
            placeholders = ",".join("?" for _ in prior_dates)
            with self.connect() as conn:
                cur = conn.execute(
                    f"""
                    SELECT date, month, strike, type, volume, iv
                    FROM contracts
                    WHERE date IN ({placeholders})
                    """,
                    prior_dates,
                )
                for r in cur.fetchall():
                    key = (r["month"], r["strike"], r["type"])
                    hist_vol_map.setdefault(key, []).append(r["volume"])
                    if r["date"] == prev_date:
                        prev_iv_map[key] = r["iv"]

        rows = []
        for c in snap["contracts"]:
            key = (c["month"], c["strike"], c["type"])
            vols = hist_vol_map.get(key, [])
            sample_days = len(vols)
            if sample_days > 0:
                hist_avg_vol = sum(vols) / sample_days
                multiple = c["volume"] / max(10.0, hist_avg_vol)
            else:
                hist_avg_vol = None
                multiple = None

            if prev_date and key in prev_iv_map:
                iv_change = round(float(c["iv"]) - float(prev_iv_map[key]), 2)
            else:
                iv_change = None

            rows.append(
                {
                    "date": date_str,
                    "month": c["month"],
                    "strike": c["strike"],
                    "type": c["type"],
                    "oqp": c["oqp"],
                    "iv": c["iv"],
                    "iv_change": iv_change,
                    "volume": c["volume"],
                    "oi": c["oi"],
                    "oi_change": c["oi_change"],
                    "hist_avg_vol": round(hist_avg_vol, 2) if hist_avg_vol is not None else None,
                    "sample_days": sample_days,
                    "multiple": round(multiple, 4) if multiple is not None else None,
                    "is_spot_month": c["month"] == snap["spot_month"],
                    "is_next_month": c["month"] == snap["next_month"],
                }
            )

        return {
            "date": date_str,
            "spot_month": snap["spot_month"],
            "next_month": snap["next_month"],
            "prior_days_count": len(prior_dates),
            "prev_date": prev_date,
            "rows": rows,
        }

    def get_contract_history(
        self, date_str: str, month: str, strike: int, opt_type: str, limit: int = 20
    ) -> Dict[str, Any]:
        with self.connect() as conn:
            cur = conn.execute(
                """
                SELECT date FROM snapshots
                WHERE date <= ?
                ORDER BY date DESC
                LIMIT ?
                """,
                (date_str, limit),
            )
            window_dates = [r["date"] for r in cur.fetchall()][::-1]
            if not window_dates:
                return {"series": [], "trading_days": 0, "net_oi_change": 0, "max_volume": 0}

            placeholders = ",".join("?" for _ in window_dates)
            c_cur = conn.execute(
                f"""
                SELECT date, oqp, iv, volume, oi, oi_change
                FROM contracts
                WHERE date IN ({placeholders})
                  AND month = ? AND strike = ? AND type = ?
                ORDER BY date ASC
                """,
                (*window_dates, month, int(strike), opt_type),
            )
            found = {r["date"]: dict(r) for r in c_cur.fetchall()}

        series = []
        cum_oi_change = 0
        max_vol = 0
        for d in window_dates:
            if d in found:
                item = found[d]
                cum_oi_change += int(item["oi_change"])
                max_vol = max(max_vol, int(item["volume"]))
                series.append(
                    {
                        "date": d,
                        "volume": int(item["volume"]),
                        "oi": int(item["oi"]),
                        "oi_change": int(item["oi_change"]),
                        "cum_oi_change": cum_oi_change,
                        "oqp": float(item["oqp"]),
                        "iv": float(item["iv"]),
                    }
                )

        return {
            "month": month,
            "strike": int(strike),
            "type": opt_type,
            "series": series,
            "trading_days": len(series),
            "net_oi_change": cum_oi_change,
            "max_volume": max_vol,
        }

    def upsert_iv_history(
        self,
        date_str: str,
        spot_month: str,
        next_month: Optional[str],
        implied_spot: Optional[float],
        spot_atm_iv: Optional[float],
        next_atm_iv: Optional[float],
    ) -> None:
        with self.connect() as conn:
            conn.execute(
                """
                INSERT OR REPLACE INTO iv_history
                    (date, spot_month, next_month, implied_spot, spot_atm_iv, next_atm_iv)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (date_str, spot_month, next_month, implied_spot, spot_atm_iv, next_atm_iv),
            )

    def backfill_iv_history_from_snapshots(self) -> int:
        """Ensure every stored snapshot in SQLite has a corresponding row in iv_history."""
        snaps = self.list_snapshots()
        updated = 0
        for s in snaps:
            full = self.get_snapshot(s["date"])
            if not full:
                continue
            spot_atm_iv = _compute_atm_iv_for_month(full["contracts"], full["spot_month"], full["implied_spot"])
            next_atm_iv = _compute_atm_iv_for_month(full["contracts"], full["next_month"], full["implied_spot"])
            self.upsert_iv_history(
                full["date"],
                full["spot_month"],
                full["next_month"],
                full["implied_spot"],
                spot_atm_iv,
                next_atm_iv,
            )
            updated += 1
        return updated

    def get_iv_history(self, limit: int = 252, up_to_date: Optional[str] = None) -> List[Dict[str, Any]]:
        """Return chronological ATM IV history (oldest -> newest), up to `limit` trading days."""
        with self.connect() as conn:
            if up_to_date:
                cur = conn.execute(
                    """
                    SELECT date, spot_month, next_month, implied_spot, spot_atm_iv, next_atm_iv
                    FROM iv_history
                    WHERE date <= ?
                    ORDER BY date DESC
                    LIMIT ?
                    """,
                    (up_to_date, limit),
                )
            else:
                cur = conn.execute(
                    """
                    SELECT date, spot_month, next_month, implied_spot, spot_atm_iv, next_atm_iv
                    FROM iv_history
                    ORDER BY date DESC
                    LIMIT ?
                    """,
                    (limit,),
                )
            rows = [dict(r) for r in cur.fetchall()]
        rows.reverse()
        return rows
