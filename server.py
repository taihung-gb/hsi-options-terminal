"""
Zero-dependency Python 3 local server for HSI Options Quantitative Terminal.
Works from the exact same root folder as GitHub Pages!
Run:
  python server.py --port 8765
Open: http://127.0.0.1:8765
"""

import argparse
import json
import mimetypes
import os
import threading
import urllib.parse
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Dict

from db import OptionsDB
from export_static import export_static_site_data
from hkex_fetcher import import_csv_or_json, import_raw_hkex_text, sync_hkex_data

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
_SYNC_LOCK = threading.Lock()
ALLOWED_STATIC_EXTS = {".html", ".css", ".js", ".json", ".svg", ".png", ".ico", ".txt"}


class TerminalHandler(BaseHTTPRequestHandler):
    db: OptionsDB = None

    def log_message(self, format: str, *args: Any) -> None:
        print(f"[{self.log_date_time_string()}] {self.address_string()} - {format % args}")

    def _send_json(self, payload: Dict[str, Any], status: int = 200):
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def _read_json_body(self) -> Dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0:
            return {}
        if length > 25 * 1024 * 1024:
            raise ValueError("上傳檔案超過 25MB 上限。")
        return json.loads(self.rfile.read(length).decode("utf-8", errors="replace"))

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        qs = urllib.parse.parse_qs(parsed.query)

        if path == "/api/health":
            return self._send_json({"status": "ok", "mode": "local_server", "stored_days": len(self.db.list_snapshots())})
        if path == "/api/dates":
            snaps = self.db.list_snapshots()
            return self._send_json({"dates": snaps, "count": len(snaps)})
        if path == "/api/snapshot":
            snap = self.db.get_snapshot(qs.get("date", [None])[0])
            if not snap:
                return self._send_json({"snapshot": None, "message": "資料庫尚無快照數據"})
            return self._send_json({"snapshot": snap, "uoa": self.db.get_uoa_data(snap["date"])})
        if path == "/api/uoa":
            date_str = qs.get("date", [None])[0]
            if not date_str:
                snap = self.db.get_snapshot(None)
                date_str = snap["date"] if snap else None
            if not date_str:
                return self._send_json({"date": None, "prior_days_count": 0, "prev_date": None, "rows": []})
            return self._send_json(self.db.get_uoa_data(date_str))
        if path == "/api/contract-history":
            date_str = qs.get("date", [None])[0]
            month = qs.get("month", [None])[0]
            strike = qs.get("strike", [None])[0]
            opt_type = qs.get("type", [None])[0]
            if not all([date_str, month, strike, opt_type]):
                return self._send_json({"error": "缺少參數 date/month/strike/type"}, status=400)
            return self._send_json(self.db.get_contract_history(date_str, month, int(strike), opt_type.upper(), limit=20))

        return self._serve_static(path)

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        if path == "/api/sync":
            if not _SYNC_LOCK.acquire(blocking=False):
                return self._send_json({"error": "數據正在更新中，請稍候再試"}, status=409)
            try:
                body = self._read_json_body()
                result = sync_hkex_data(self.db, force_backfill=bool(body.get("force_backfill", False)))
                if result["total_stored_days"] > 0:
                    export_static_site_data(self.db)
                return self._send_json(result)
            except Exception as e:
                return self._send_json({"error": f"HKEX 抓取失敗：{e}"}, status=500)
            finally:
                _SYNC_LOCK.release()

        if path == "/api/upload":
            try:
                body = self._read_json_body()
                result = import_csv_or_json(self.db, body.get("content", ""), fmt=body.get("format", "auto"))
                export_static_site_data(self.db)
                return self._send_json(result)
            except ValueError as e:
                return self._send_json({"error": str(e)}, status=400)
            except Exception as e:
                return self._send_json({"error": f"匯入失敗：{e}"}, status=500)

        if path == "/api/paste-hkex":
            try:
                body = self._read_json_body()
                result = import_raw_hkex_text(self.db, body.get("raw_text", ""), date_override=body.get("date", None))
                export_static_site_data(self.db)
                return self._send_json(result)
            except ValueError as e:
                return self._send_json({"error": str(e)}, status=400)
            except Exception as e:
                return self._send_json({"error": f"HKEX 原文匯入失敗：{e}"}, status=500)

        return self._send_json({"error": "未知 API 路徑"}, status=404)

    def _serve_static(self, url_path: str):
        rel = url_path.lstrip("/") or "index.html"
        safe_path = os.path.normpath(os.path.join(BASE_DIR, rel))
        _, ext = os.path.splitext(safe_path)
        if (
            not safe_path.startswith(os.path.abspath(BASE_DIR))
            or not os.path.isfile(safe_path)
            or ext.lower() not in ALLOWED_STATIC_EXTS
        ):
            self.send_error(HTTPStatus.NOT_FOUND, "File not found")
            return
        mime, _ = mimetypes.guess_type(safe_path)
        mime = mime or "application/octet-stream"
        if mime.startswith("text/") or mime in ("application/javascript", "application/json"):
            mime += "; charset=utf-8"
        with open(safe_path, "rb") as f:
            data = f.read()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(data)


def main():
    parser = argparse.ArgumentParser(description="HSI Options Quantitative Terminal Server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--db", default=None)
    args = parser.parse_args()

    db = OptionsDB(args.db) if args.db else OptionsDB()

    class BoundHandler(TerminalHandler):
        pass

    BoundHandler.db = db
    srv = ThreadingHTTPServer((args.host, args.port), BoundHandler)
    print(f"HSI Options Quantitative Terminal 已啟動：http://{args.host}:{args.port}")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        srv.server_close()


if __name__ == "__main__":
    main()
