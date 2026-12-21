/**
 * HSI Options Quantitative Terminal — Dual-Mode SPA Controller
 * Automatically detects:
 *   1) Local Python Server mode (/api/health available) -> uses /api/* + SQLite
 *   2) GitHub Pages Static mode -> reads ./data/manifest.json, ./data/snapshots/YYYY-MM-DD.json, ./data/history_25d.json
 *      + supports 100% browser-side CSV/JSON/HKEX-raw parsing (saved in localStorage)
 *      + supports 1-click GitHub Actions remote workflow_dispatch trigger (optional PAT stored in localStorage)
 * Strictly zero fabricated/demo data.
 */

(function () {
  "use strict";

  const Q = window.HSIQuant;
  const C = window.HSICharts;
  const R = window.HSIReport;

  const LOCAL_UPLOAD_KEY = "hsi_terminal_local_uploads_v1";
  const GH_CFG_KEY = "hsi_terminal_gh_cfg_v1";
  const IV_REF_KEY = "hsi_terminal_iv_ref_v1";

  const MONTH_MAP = {
    JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6,
    JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12,
  };
  const NUM_TO_MONTH = Object.fromEntries(Object.entries(MONTH_MAP).map(([k, v]) => [v, k]));

  const STATE = {
    runtimeMode: "detecting", // 'local_server' | 'github_pages'
    dates: [],
    snapshot: null,
    uoa: null,
    history25dCache: null,
    ivHistoryCache: null,
    activeTab: "scanner",
    activeStrategy: "debit_call",
    selectedSpreadId: null,
    selectedSpreadObj: null,

    // Shared controls (Scanner / Compare / Ticket)
    preset: "balanced",
    selectedMonth: "spot",
    multiplier: 50,
    maxWidth: 600,
    slippage: 5,
    capital: 200000,
    riskPct: 2,
    spotOffset: 0,
    shift: 0,
    ivAdjPp: 0,

    // Tab 3 UOA filters
    uoaMonth: "all",
    uoaType: "all",
    uoaMinMult: 2,
    uoaMinVol: 150,
    selectedUoaContract: null,
    uoaHistoryCache: null,

    // Tab 4 OI Wall controls
    oiMonth: "spot",
    showOiLayerB: true,

    // Tab 6 Report controls
    showReportLayerB: true,
    showRawMarkdown: false,

    // Layer B UI preference & Buyer/Seller Selector
    mobileCardMode: false,
    showSelectorPanel: true,
    selectorDirection: "neutral", // 'bull' | 'neutral' | 'bear'
    selectorSide: "auto",         // 'auto' | 'buyer' | 'seller' | 'both'
    manualIvLow: "",
    manualIvHigh: "",

    syncing: false,
    lastError: null,
  };

  const $ = (id) => document.getElementById(id);

  function safeStorageGet(key, fallback = null) {
    try {
      const v = localStorage.getItem(key);
      return v ? JSON.parse(v) : fallback;
    } catch {
      return fallback;
    }
  }

  function safeStorageSet(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
      return true;
    } catch {
      return false;
    }
  }

  function showToast(msg) {
    const t = $("toast");
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => t.classList.remove("show"), 3200);
  }

  function setStatus(text, type = "normal") {
    const bar = $("status-bar");
    bar.className = "status-bar" + (type === "error" ? " is-error" : type === "loading" ? " is-loading" : "");
    $("status-text").textContent = text;
  }

  async function apiFetch(url, options = {}) {
    const resp = await fetch(url, {
      headers: { "Content-Type": "application/json" },
      ...options,
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
    return data;
  }

  async function staticFetchJson(url) {
    const sep = url.includes("?") ? "&" : "?";
    const resp = await fetch(`${url}${sep}t=${Date.now()}`, { cache: "no-store" });
    if (resp.status === 404) return null;
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return resp.json();
  }

  // --- Detect Runtime Mode (Local Python Server vs GitHub Pages Static) ---
  async function detectRuntimeMode() {
    try {
      const resp = await fetch("/api/health", { cache: "no-store" });
      if (resp.ok) {
        const j = await resp.json().catch(() => null);
        if (j && j.status === "ok") {
          STATE.runtimeMode = "local_server";
          $("hdr-runtime-mode").textContent = "本機 Python 模式";
          $("hdr-runtime-mode").className = "badge badge-call";
          $("status-right").textContent = "模式：本機 Python + SQLite（直接代理抓取 HKEX）";
          return;
        }
      }
    } catch {
      // ignore -> fall back to static GitHub Pages mode
    }
    STATE.runtimeMode = "github_pages";
    $("hdr-runtime-mode").textContent = "GitHub Pages 靜態模式";
    $("hdr-runtime-mode").className = "badge badge-accent";
    $("status-right").textContent = "自動排程：GitHub Actions Mon–Fri 19:00 HKT（亦可手動觸發或瀏覽器匯入）";

    // Auto-infer owner/repo if hosted on *.github.io/<repo>/
    const cfg = loadGhCfg();
    if (!cfg.owner && window.location.hostname.endsWith(".github.io")) {
      const owner = window.location.hostname.replace(".github.io", "");
      const parts = window.location.pathname.split("/").filter(Boolean);
      const repo = parts[0] || "";
      if (owner && repo) {
        saveGhCfg({ ...cfg, owner, repo });
      }
    }
  }

  // --- GitHub Config Helpers ---
  function loadGhCfg() {
    return safeStorageGet(GH_CFG_KEY, { owner: "", repo: "", token: "" });
  }

  function saveGhCfg(cfg) {
    safeStorageSet(GH_CFG_KEY, cfg);
    syncGhModalFields();
  }

  function syncGhModalFields() {
    const cfg = loadGhCfg();
    if ($("gh-owner")) $("gh-owner").value = cfg.owner || "";
    if ($("gh-repo")) $("gh-repo").value = cfg.repo || "";
    if ($("gh-token")) $("gh-token").value = cfg.token || "";
    const link = $("gh-actions-link");
    if (link) {
      if (cfg.owner && cfg.repo) {
        link.href = `https://github.com/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/actions/workflows/daily_hkex_fetch.yml`;
        link.style.display = "inline-flex";
      } else {
        link.style.display = "none";
      }
    }
  }

  async function dispatchGitHubWorkflow(backfill = false) {
    const cfg = loadGhCfg();
    const box = $("gh-dispatch-status");
    if (!cfg.owner || !cfg.repo || !cfg.token) {
      if (box) {
        box.innerHTML = `<div class="alert alert-warn">請先填寫 GitHub 用戶名、倉庫名稱及 Fine-grained Token 並按「儲存設定」。如不設 Token，請直接打開 GitHub Actions 頁面按「Run workflow」。</div>`;
      }
      $("gh-modal").classList.add("open");
      return;
    }

    const url = `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/actions/workflows/daily_hkex_fetch.yml/dispatches`;
    if (box) box.innerHTML = `<div class="alert alert-accent">正在向 GitHub Actions 發送觸發指令（backfill=${backfill}）…</div>`;
    setStatus("正在觸發 GitHub Actions 雲端抓取 HKEX…", "loading");

    try {
      const resp = await fetch(url, {
        method: "POST",
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${cfg.token}`,
          "X-GitHub-Api-Version": "2022-11-28",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          ref: "main",
          inputs: { backfill: backfill ? "true" : "false" },
        }),
      });
      if (resp.status === 204 || resp.ok) {
        const msg = "已成功觸發 GitHub Actions 雲端抓取！通常需約 40–90 秒完成抓取與重新發佈 GitHub Pages，完成後按「⟳ 更新數據」即可載入最新快照。";
        if (box) box.innerHTML = `<div class="alert alert-call">${msg}</div>`;
        setStatus(msg, "normal");
        showToast("已觸發 GitHub 雲端抓取，約 1 分鐘後重新載入");
      } else {
        const err = await resp.json().catch(() => ({}));
        throw new Error(err.message || `HTTP ${resp.status}`);
      }
    } catch (e) {
      const msg = `觸發 GitHub Actions 失敗：${e.message}（請檢查倉庫名、分支是否為 main，及 Token 是否具備 Actions: Read & Write 權限）`;
      if (box) box.innerHTML = `<div class="alert alert-put">${msg}</div>`;
      setStatus(msg, "error");
    }
  }

  // --- Browser-Side CSV / JSON / HKEX Raw Parser (for GitHub Pages mode without backend) ---
  function normMonthJS(raw) {
    if (!raw) return null;
    const s = String(raw).trim().toUpperCase();
    let m = s.match(/^([A-Z]{3})-?(\d{2})$/);
    if (m && MONTH_MAP[m[1]]) return `${m[1]}-${m[2]}`;
    m = s.match(/^(\d{4})-?(\d{2})$/);
    if (m) {
      const yr = parseInt(m[1], 10);
      const mo = parseInt(m[2], 10);
      if (mo >= 1 && mo <= 12) return `${NUM_TO_MONTH[mo]}-${String(yr % 100).padStart(2, "0")}`;
    }
    return null;
  }

  function normDateJS(raw) {
    if (!raw) return null;
    const s = String(raw).trim();
    let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
    if (m) return `${m[1]}-${String(Number(m[2])).padStart(2, "0")}-${String(Number(m[3])).padStart(2, "0")}`;
    m = s.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (m) return `${m[1]}-${m[2]}-${m[3]}`;
    return null;
  }

  function monthToYmJS(mStr) {
    const [mc, yy] = mStr.split("-");
    return (2000 + parseInt(yy, 10)) * 100 + (MONTH_MAP[mc] || 12);
  }

  function parseNumJS(tok) {
    const t = String(tok ?? "").trim().replace(/,/g, "").replace(/%/g, "");
    if (["", "-", "--", "---", "N/A", "n/a", "."].includes(t)) return 0;
    const n = Number(t);
    if (Number.isNaN(n)) throw new Error("NaN");
    return n;
  }

  function computeParityJS(contracts, spotMonth) {
    const byK = new Map();
    contracts.filter((c) => c.month === spotMonth).forEach((c) => {
      if (!byK.has(c.strike)) byK.set(c.strike, {});
      byK.get(c.strike)[c.type] = c;
    });

    const pairs = [];
    byK.forEach((pair, k) => {
      if (pair.C && pair.P && pair.C.oqp > 0 && pair.P.oqp > 0) {
        pairs.push({
          diff: Math.abs(pair.C.oqp - pair.P.oqp),
          act: pair.C.volume + pair.P.volume,
          oi: pair.C.oi + pair.P.oi,
          k,
          est: k + pair.C.oqp - pair.P.oqp,
        });
      }
    });

    if (pairs.length) {
      pairs.sort((a, b) => a.diff - b.diff || b.act - a.act || b.oi - a.oi || a.k - b.k);
      const top7 = pairs.slice(0, 7).map((p) => p.est).sort((a, b) => a - b);
      const mid = Math.floor(top7.length / 2);
      const med = top7.length % 2 ? top7[mid] : (top7[mid - 1] + top7[mid]) / 2;
      return {
        implied_spot: Math.round(med),
        spot_method: "parity",
        atm_parity_spot: Math.round(pairs[0].est),
        parity_sample_count: top7.length,
      };
    }

    let bestK = null, bestVol = -1, bestOi = -1;
    byK.forEach((pair, k) => {
      const vol = (pair.C?.volume || 0) + (pair.P?.volume || 0);
      const oi = (pair.C?.oi || 0) + (pair.P?.oi || 0);
      if (vol > bestVol || (vol === bestVol && oi > bestOi)) {
        bestVol = vol; bestOi = oi; bestK = k;
      }
    });
    return {
      implied_spot: bestK,
      spot_method: bestK !== null ? "active_strike" : "unverified",
      atm_parity_spot: null,
      parity_sample_count: 0,
    };
  }

  function pickSpotNextMonthJS(contracts, dateStr) {
    const refYm = Number(dateStr.slice(0, 4)) * 100 + Number(dateStr.slice(5, 7));
    const months = Array.from(new Set(contracts.map((c) => c.month))).sort((a, b) => monthToYmJS(a) - monthToYmJS(b));
    const eligible = months.filter((m) => monthToYmJS(m) >= refYm);
    const arr = eligible.length ? eligible : months;
    return { spot_month: arr[0] || "", next_month: arr[1] || null };
  }

  function browserImportCsvOrJson(content) {
    const text = content.trim();
    if (!text) throw new Error("匯入內容為空。");
    const required = ["date", "month", "strike", "type", "oqp", "iv", "volume", "oi", "oi_change"];
    const isJson = text.startsWith("[") || text.startsWith("{");
    let rawRows = [];

    if (isJson) {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) rawRows = parsed;
      else if (parsed && Array.isArray(parsed.rows)) rawRows = parsed.rows;
      else throw new Error("JSON 必須為陣列 [...] 或包含 rows 陣列的物件 {\"rows\": [...]}。");
    } else {
      const lines = text.split(/\r?\n/).filter((l) => l.trim());
      if (lines.length < 2) throw new Error("CSV 至少需包含標題列與 1 行資料。");
      const headers = lines[0].split(",").map((h) => h.trim().toLowerCase());
      const missing = required.filter((c) => !headers.includes(c));
      if (missing.length) throw new Error(`CSV 缺少必要欄位：${missing.join(", ")}。所需欄位：${required.join(",")}`);
      for (let i = 1; i < lines.length; i++) {
        const cols = lines[i].split(",");
        const obj = {};
        headers.forEach((h, idx) => { obj[h] = (cols[idx] ?? "").trim(); });
        rawRows.push(obj);
      }
    }

    const grouped = {};
    let duplicates = 0, invalidRows = 0;
    for (const r of rawRows) {
      const row = {};
      Object.keys(r).forEach((k) => { row[k.trim().toLowerCase()] = r[k]; });
      if (required.some((c) => row[c] === undefined || row[c] === null || String(row[c]).trim() === "")) {
        invalidRows++; continue;
      }
      const dNorm = normDateJS(row.date);
      const mNorm = normMonthJS(row.month);
      let optType = String(row.type).trim().toUpperCase();
      if (optType === "CALL") optType = "C";
      if (optType === "PUT") optType = "P";
      if (!dNorm || !mNorm || !["C", "P"].includes(optType)) { invalidRows++; continue; }
      try {
        const item = {
          date: dNorm,
          month: mNorm,
          strike: Math.round(parseNumJS(row.strike)),
          type: optType,
          oqp: parseNumJS(row.oqp),
          iv: parseNumJS(row.iv),
          volume: Math.round(parseNumJS(row.volume)),
          oi: Math.round(parseNumJS(row.oi)),
          oi_change: Math.round(parseNumJS(row.oi_change)),
        };
        if (!grouped[dNorm]) grouped[dNorm] = {};
        const key = `${mNorm}|${item.strike}|${optType}`;
        if (grouped[dNorm][key]) duplicates++;
        grouped[dNorm][key] = item;
      } catch {
        invalidRows++;
      }
    }

    const dates = Object.keys(grouped).sort();
    if (!dates.length) throw new Error("全部資料列皆無法解析，請檢查欄位格式。");

    const store = safeStorageGet(LOCAL_UPLOAD_KEY, {});
    let totalRows = 0;
    const monthsAll = new Set();

    for (const dStr of dates) {
      const contracts = Object.values(grouped[dStr]);
      const posIvs = contracts.filter((c) => c.iv > 0).map((c) => c.iv);
      if (posIvs.length && Math.max(...posIvs) <= 1.5) {
        contracts.forEach((c) => { c.iv = Number((c.iv * 100).toFixed(4)); });
      }
      const { spot_month, next_month } = pickSpotNextMonthJS(contracts, dStr);
      const parity = computeParityJS(contracts, spot_month);
      const snap = {
        date: dStr,
        spot_month,
        next_month,
        implied_spot: parity.implied_spot,
        source: "upload",
        fetched_at: new Date().toLocaleString("zh-HK") + " (瀏覽器匯入)",
        report_status: "手動匯入（未能核實初步/最終）",
        spot_method: parity.spot_method,
        atm_parity_spot: parity.atm_parity_spot,
        parity_sample_count: parity.parity_sample_count,
        contracts,
      };
      store[dStr] = snap;
      totalRows += contracts.length;
      contracts.forEach((c) => monthsAll.add(c.month));
    }

    safeStorageSet(LOCAL_UPLOAD_KEY, store);
    return {
      format: isJson ? "json" : "csv",
      saved_dates: dates.slice().reverse(),
      valid_rows: totalRows,
      duplicates,
      invalid_rows: invalidRows,
      months_found: Array.from(monthsAll).sort((a, b) => monthToYmJS(a) - monthToYmJS(b)),
      total_stored_days: Object.keys(store).length,
    };
  }

  function browserImportRawHkex(rawText, dateOverride) {
    const upperHead = rawText.slice(0, 4000).toUpperCase();
    const reportStatus = upperHead.includes("PROVISIONAL")
      ? "初步版 (Provisional)"
      : upperHead.includes("FINAL")
      ? "最終版 (Final)"
      : "HKEX每日市場報告（未標明初步/最終）";

    let detectedDate = null;
    const mDate = upperHead.match(/\b(\d{1,2})\s+(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]*\s+(20\d{2})\b/);
    if (mDate) {
      detectedDate = `${mDate[3]}-${String(MONTH_MAP[mDate[2]]).padStart(2, "0")}-${String(Number(mDate[1])).padStart(2, "0")}`;
    }
    const dateStr = dateOverride ? normDateJS(dateOverride) : detectedDate;
    if (!dateStr) throw new Error("無法自動識別交易日期，請在日期欄手動填寫 YYYY-MM-DD。");

    const preMatches = [...rawText.matchAll(/<pre[^>]*>([\s\S]*?)<\/pre>/gi)].map((m) => m[1]);
    const body = (preMatches.length ? preMatches.join("\n") : rawText).replace(/<[^>]+>/g, "");

    const map = {};
    let duplicates = 0, malformed = 0;
    const re = /^([A-Z]{3}-\d{2})\s+([\d,]+)\s+([CP])(?:\s+|\s*\|\s*)(.+)$/;
    for (const rawLine of body.split(/\r?\n/)) {
      const s = rawLine.trim();
      if (!s) continue;
      const m = s.match(re);
      if (!m) continue;
      const toks = m[4].replace(/\|/g, " ").replace(/\*+/g, " ").replace(/\+\s+(?=[\d,])/g, "+").trim().split(/\s+/).filter(Boolean);
      if (toks.length !== 17) { malformed++; continue; }
      try {
        const item = {
          date: dateStr,
          month: m[1].toUpperCase(),
          strike: parseInt(m[2].replace(/,/g, ""), 10),
          type: m[3].toUpperCase(),
          oqp: parseNumJS(toks[8]),
          iv: parseNumJS(toks[10]),
          volume: Math.round(parseNumJS(toks[14])),
          oi: Math.round(parseNumJS(toks[15])),
          oi_change: Math.round(parseNumJS(toks[16])),
        };
        const key = `${item.month}|${item.strike}|${item.type}`;
        if (map[key]) duplicates++;
        map[key] = item;
      } catch {
        malformed++;
      }
    }

    const contracts = Object.values(map);
    if (contracts.length < 50) {
      throw new Error(`有效合約少於 50 行（僅解析到 ${contracts.length} 行），視為無效報告。`);
    }

    const { spot_month, next_month } = pickSpotNextMonthJS(contracts, dateStr);
    const parity = computeParityJS(contracts, spot_month);
    const store = safeStorageGet(LOCAL_UPLOAD_KEY, {});
    store[dateStr] = {
      date: dateStr,
      spot_month,
      next_month,
      implied_spot: parity.implied_spot,
      source: "upload",
      fetched_at: new Date().toLocaleString("zh-HK") + " (貼上HKEX原文)",
      report_status: reportStatus,
      spot_method: parity.spot_method,
      atm_parity_spot: parity.atm_parity_spot,
      parity_sample_count: parity.parity_sample_count,
      contracts,
    };
    safeStorageSet(LOCAL_UPLOAD_KEY, store);

    return {
      format: "hkex_raw",
      saved_dates: [dateStr],
      spot_month,
      next_month,
      implied_spot: parity.implied_spot,
      valid_rows: contracts.length,
      duplicates,
      invalid_rows: malformed,
      report_status: reportStatus,
    };
  }

  function computeBrowserUoa(snap, history25d) {
    const histDates = (history25d?.dates || []).filter((d) => d < snap.date).slice(-19);
    const prevDate = histDates.length ? histDates[histDates.length - 1] : null;
    const prevIdx = prevDate ? history25d.dates.indexOf(prevDate) : -1;
    const priorIdxSet = new Set(histDates.map((d) => history25d.dates.indexOf(d)));
    const series = history25d?.series || {};

    const rows = snap.contracts.map((c) => {
      const key = `${c.month}|${c.strike}|${c.type}`;
      const pts = (series[key] || []).filter((p) => priorIdxSet.has(p[0]));
      const sample_days = pts.length;
      let hist_avg_vol = null, multiple = null;
      if (sample_days > 0) {
        hist_avg_vol = Number((pts.reduce((s, p) => s + p[1], 0) / sample_days).toFixed(2));
        multiple = Number((c.volume / Math.max(10, hist_avg_vol)).toFixed(4));
      }
      const prevPt = prevIdx >= 0 ? (series[key] || []).find((p) => p[0] === prevIdx) : null;
      const iv_change = prevPt ? Number((c.iv - prevPt[5]).toFixed(2)) : null;

      return {
        ...c,
        iv_change,
        hist_avg_vol,
        sample_days,
        multiple,
        is_spot_month: c.month === snap.spot_month,
        is_next_month: c.month === snap.next_month,
      };
    });

    return {
      date: snap.date,
      spot_month: snap.spot_month,
      next_month: snap.next_month,
      prior_days_count: histDates.length,
      prev_date: prevDate,
      rows,
    };
  }


  // --- Layer B: IV History & IV Rank Helpers (Zero Fabricated Data) ---
  function loadManualIvRef() {
    const ref = safeStorageGet(IV_REF_KEY, { low: "", high: "" });
    STATE.manualIvLow = ref && ref.low !== undefined ? String(ref.low) : "";
    STATE.manualIvHigh = ref && ref.high !== undefined ? String(ref.high) : "";
  }

  function saveManualIvRef(low, high) {
    STATE.manualIvLow = low === null || low === undefined ? "" : String(low).trim();
    STATE.manualIvHigh = high === null || high === undefined ? "" : String(high).trim();
    safeStorageSet(IV_REF_KEY, { low: STATE.manualIvLow, high: STATE.manualIvHigh });
  }

  function deriveIvHistoryFromHistory25d(history25d, datesMeta) {
    if (!history25d || !Array.isArray(history25d.dates) || !history25d.series) return [];
    const metaByDate = new Map((datesMeta || []).map((d) => [d.date, d]));
    const byDateIdx = new Map();

    // Index contracts per date_index
    Object.entries(history25d.series).forEach(([key, pts]) => {
      const parts = key.split("|");
      if (parts.length !== 3) return;
      const month = parts[0];
      const strike = Number(parts[1]);
      const type = parts[2];
      for (const p of pts) {
        const dIdx = p[0];
        const iv = Number(p[5]);
        if (!(iv > 0)) continue;
        if (!byDateIdx.has(dIdx)) byDateIdx.set(dIdx, []);
        byDateIdx.get(dIdx).push({ month, strike, type, iv });
      }
    });

    const calcAtm = (rows, monthStr, spot) => {
      if (!monthStr || !spot) return null;
      const cands = rows
        .filter((r) => r.month === monthStr && r.iv > 0)
        .sort((a, b) => Math.abs(a.strike - spot) - Math.abs(b.strike - spot) || a.strike - b.strike || (a.type === "C" ? -1 : 1))
        .slice(0, 4);
      if (!cands.length) return null;
      const s = cands.map((c) => c.iv).sort((a, b) => a - b);
      const mid = Math.floor(s.length / 2);
      const med = s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
      return Number(med.toFixed(2));
    };

    const records = [];
    history25d.dates.forEach((dStr, idx) => {
      const m = metaByDate.get(dStr);
      if (!m || !m.implied_spot || !m.spot_month) return;
      const rows = byDateIdx.get(idx) || [];
      records.push({
        date: dStr,
        spot_month: m.spot_month,
        next_month: m.next_month || null,
        implied_spot: Number(m.implied_spot),
        spot_atm_iv: calcAtm(rows, m.spot_month, Number(m.implied_spot)),
        next_atm_iv: calcAtm(rows, m.next_month, Number(m.implied_spot)),
      });
    });
    return records;
  }

  function getIvRankInfo(monthChoice = STATE.selectedMonth, spotOverride = null) {
    const snap = STATE.snapshot;
    if (!snap) return null;
    const spot = spotOverride !== null ? spotOverride : getActiveSpot();
    const mStr = getTargetMonth(monthChoice);
    const em = Q.computeExpectedMove(snap.contracts, mStr, spot, snap.date);
    const field = monthChoice === "next" && snap.next_month ? "next_atm_iv" : "spot_atm_iv";

    const merged = new Map();
    const cachedRecs = (STATE.ivHistoryCache && Array.isArray(STATE.ivHistoryCache.records)) ? STATE.ivHistoryCache.records : [];
    cachedRecs.forEach((r) => {
      if (r && r.date && r.date <= snap.date && r[field] != null && Number(r[field]) > 0) {
        merged.set(r.date, Number(r[field]));
      }
    });

    // Fallback: supplement from history_25d.json if iv_history.json doesn't exist yet
    if (STATE.history25dCache && merged.size < (STATE.history25dCache.dates || []).length) {
      const derived = deriveIvHistoryFromHistory25d(STATE.history25dCache, STATE.dates);
      derived.forEach((r) => {
        if (r.date <= snap.date && r[field] != null && Number(r[field]) > 0 && !merged.has(r.date)) {
          merged.set(r.date, Number(r[field]));
        }
      });
    }

    // Ensure current snapshot's observed ATM IV is included
    if (em.atmIv !== null && em.atmIv > 0) {
      merged.set(snap.date, Number(em.atmIv));
    }

    const sortedDates = Array.from(merged.keys()).sort().slice(-252);
    const ivSeries = sortedDates.map((d) => merged.get(d));
    const info = Q.computeIvRank(em.atmIv, ivSeries, STATE.manualIvLow, STATE.manualIvHigh);
    return { ...info, month: mStr, expectedMove: em };
  }

  // --- Data Loading (Unified Local Server + GitHub Pages Static) ---
  function getActiveSpot() {
    if (!STATE.snapshot || STATE.snapshot.implied_spot == null) return null;
    return Number(STATE.snapshot.implied_spot) + Number(STATE.spotOffset || 0);
  }

  function getTargetMonth(which = STATE.selectedMonth) {
    if (!STATE.snapshot) return null;
    if (which === "next" && STATE.snapshot.next_month) return STATE.snapshot.next_month;
    return STATE.snapshot.spot_month;
  }

  async function loadDatesAndSnapshot(targetDate = null) {
    setStatus("正在載入已儲存快照…", "loading");
    try {
      if (STATE.runtimeMode === "local_server") {
        const dRes = await apiFetch("/api/dates");
        STATE.dates = dRes.dates || [];
      } else {
        const manifest = await staticFetchJson("./data/manifest.json");
        const remoteDates = manifest && Array.isArray(manifest.dates) ? manifest.dates : [];
        const localUploads = safeStorageGet(LOCAL_UPLOAD_KEY, {});
        const merged = new Map();
        remoteDates.forEach((d) => merged.set(d.date, { ...d, _origin: "static" }));
        Object.values(localUploads).forEach((s) => {
          merged.set(s.date, {
            date: s.date,
            spot_month: s.spot_month,
            next_month: s.next_month,
            implied_spot: s.implied_spot,
            source: "upload",
            fetched_at: s.fetched_at,
            report_status: s.report_status,
            _origin: "local_upload",
          });
        });
        STATE.dates = Array.from(merged.values()).sort((a, b) => b.date.localeCompare(a.date));
      }

      renderDateDropdown();

      if (!STATE.dates.length) {
        STATE.snapshot = null;
        STATE.uoa = null;
        renderAll();
        setStatus(
          STATE.runtimeMode === "local_server"
            ? "資料庫尚無快照。請按「⟳ 更新數據」抓取 HKEX 20日資料，或按「📤 上傳／匯入」。"
            : "GitHub 倉庫尚未有 data/manifest.json。請到 GitHub Actions 手動執行一次「Daily HKEX HSI Options Fetch」，或直接按「📤 上傳／匯入」貼上 HKEX 報告原文。",
          "normal"
        );
        return;
      }

      const pickDate = targetDate || STATE.dates[0].date;
      const pickMeta = STATE.dates.find((d) => d.date === pickDate) || STATE.dates[0];

      if (STATE.runtimeMode === "local_server") {
        const sRes = await apiFetch(`/api/snapshot?date=${encodeURIComponent(pickMeta.date)}`);
        STATE.snapshot = sRes.snapshot;
        STATE.uoa = sRes.uoa;
        if (!STATE.ivHistoryCache) {
          STATE.ivHistoryCache = await staticFetchJson("./data/iv_history.json").catch(() => null);
        }
      } else {
        // Preload compact 25-day history once for instant Tab 3 tracking
        if (!STATE.history25dCache) {
          STATE.history25dCache = await staticFetchJson("./data/history_25d.json").catch(() => null);
        }
        if (!STATE.ivHistoryCache) {
          STATE.ivHistoryCache = await staticFetchJson("./data/iv_history.json").catch(() => null);
        }
        if (pickMeta._origin === "local_upload") {
          const localUploads = safeStorageGet(LOCAL_UPLOAD_KEY, {});
          STATE.snapshot = localUploads[pickMeta.date];
          STATE.uoa = computeBrowserUoa(STATE.snapshot, STATE.history25dCache);
        } else {
          const sRes = await staticFetchJson(`./data/snapshots/${encodeURIComponent(pickMeta.date)}.json`);
          if (!sRes || !sRes.snapshot) throw new Error(`找不到靜態快照 ./data/snapshots/${pickMeta.date}.json`);
          STATE.snapshot = sRes.snapshot;
          STATE.uoa = sRes.uoa;
        }
      }

      STATE.spotOffset = 0;
      $("ctrl-spot-slider").value = "0";
      STATE.selectedSpreadId = null;
      STATE.selectedSpreadObj = null;
      STATE.selectedUoaContract = null;
      STATE.uoaHistoryCache = null;

      $("date-replay-select").value = STATE.snapshot.date;
      STATE.lastError = null;
      setStatus(
        `已載入 ${STATE.snapshot.date}（來源：${STATE.snapshot.source}｜更新時間：${STATE.snapshot.fetched_at}｜庫存 ${STATE.dates.length} 個交易日）`,
        "normal"
      );
      renderAll();
    } catch (err) {
      STATE.lastError = err.message;
      setStatus(`載入失敗：${err.message}（若已有快取數據將保留顯示）`, "error");
      renderAll();
    }
  }

  async function triggerSyncOrReload() {
    if (STATE.runtimeMode === "local_server") {
      if (STATE.syncing) return;
      STATE.syncing = true;
      const btn = $("btn-sync-hkex");
      btn.disabled = true;
      btn.textContent = "⟳ 更新中…";
      setStatus("正在透過本機後端抓取 HKEX 每日市場報告…", "loading");
      try {
        const res = await apiFetch("/api/sync", { method: "POST", body: JSON.stringify({ force_backfill: false }) });
        showToast(`更新完成：新存 ${res.fetched_count} 日，總庫存 ${res.total_stored_days} 日`);
        await loadDatesAndSnapshot();
      } catch (err) {
        setStatus(`HKEX 抓取失敗：${err.message}（已保留現有數據，您亦可手動上傳或貼上原文）`, "error");
      } finally {
        STATE.syncing = false;
        btn.disabled = false;
        btn.textContent = "⟳ 更新數據";
      }
    } else {
      // GitHub Pages Static Mode: reload latest static JSON (or offer GitHub Actions trigger if configured)
      STATE.history25dCache = null;
      STATE.ivHistoryCache = null;
      const cfg = loadGhCfg();
      if (cfg.owner && cfg.repo && cfg.token) {
        // Refresh static files first; user can also trigger remote workflow from modal
        await loadDatesAndSnapshot();
        showToast("已重新從 GitHub 載入最新靜態快照（如需即時重抓 HKEX 請按「⚙️ GitHub 更新」）");
      } else {
        await loadDatesAndSnapshot();
        showToast("已重新從 GitHub 載入最新數據（瀏覽器因 CORS 限制無法直連 HKEX，需經 GitHub Actions 或手動匯入）");
      }
    }
  }

  // --- Header & Shared Controls Rendering ---
  function renderDateDropdown() {
    const sel = $("date-replay-select");
    if (!STATE.dates.length) {
      sel.innerHTML = `<option value="">📅 尚無歷史快照</option>`;
      return;
    }
    sel.innerHTML = STATE.dates
      .map(
        (d) =>
          `<option value="${d.date}">📅 ${d.date} · 即月 ${d.spot_month} (${d.source === "hkex" ? "HKEX" : "上傳"})</option>`
      )
      .join("");
  }

  function renderHeader() {
    const snap = STATE.snapshot;
    $("hdr-stored-days").textContent = `${STATE.dates.length} 日`;

    if (!snap) {
      $("hdr-spot").textContent = "—";
      $("hdr-spot-caliber").textContent = "推算現價·Put-Call Parity、非即時現貨價";
      $("hdr-spot-b-diff").textContent = "";
      $("hdr-spot-month").textContent = "—";
      $("hdr-next-month").textContent = "—";
      $("hdr-source").textContent = "未載入";
      return;
    }

    const paritySpot = Number(snap.implied_spot);
    const activeSpot = getActiveSpot();
    $("hdr-spot").textContent = Q.fmtInt(activeSpot);
    $("hdr-spot-caliber").textContent =
      snap.spot_method === "active_strike"
        ? "無Parity對·即月最活躍行權價參考、非即時現貨價"
        : "推算現價·Put-Call Parity、非即時現貨價";

    if (snap.atm_parity_spot != null && snap.spot_method === "parity") {
      const diff = Number(snap.atm_parity_spot) - paritySpot;
      $("hdr-spot-b-diff").textContent = `【B層對照】7格中位數 ${Q.fmtInt(paritySpot)} vs ATM單格 ${Q.fmtInt(snap.atm_parity_spot)}（差 ${Q.fmtSigned(diff)} 點）`;
    } else {
      $("hdr-spot-b-diff").textContent = "";
    }

    const spotDte = Q.computeDte(snap.date, snap.spot_month);
    $("hdr-spot-month").textContent = `${snap.spot_month} (${spotDte.dte}D 估算)`;
    if (snap.next_month) {
      const nextDte = Q.computeDte(snap.date, snap.next_month);
      $("hdr-next-month").textContent = `${snap.next_month} (${nextDte.dte}D 估算)`;
    } else {
      $("hdr-next-month").textContent = "未能核實";
    }

    const srcTxt = snap.source === "hkex" ? "HKEX 報告" : "手動上傳";
    const statusTxt = snap.report_status ? ` · ${snap.report_status}` : "";
    $("hdr-source").textContent = srcTxt + statusTxt;

    const mSel = $("ctrl-month");
    mSel.options[0].text = `即月 (${snap.spot_month})`;
    mSel.options[1].text = snap.next_month ? `下月 (${snap.next_month})` : "下月（無數據）";
    mSel.options[1].disabled = !snap.next_month;
    if (!snap.next_month && STATE.selectedMonth === "next") {
      STATE.selectedMonth = "spot";
      mSel.value = "spot";
    }
  }

  function renderSharedControlsSummary() {
    const preset = Q.PRESETS[STATE.preset] || Q.PRESETS.balanced;
    $("preset-threshold-text").innerHTML = `<strong>當前門檻（${preset.label}）：</strong>${preset.summary}`;
    $("shift-val").textContent = `${Q.fmtSigned(STATE.shift)} 點`;

    const snap = STATE.snapshot;
    if (!snap) {
      $("spot-slider-val").textContent = "—";
      $("spot-override-tag").style.display = "none";
      $("expected-move-text").textContent = "期望波幅：尚未載入數據";
      return;
    }

    const activeSpot = getActiveSpot();
    $("spot-slider-val").textContent = `${Q.fmtInt(activeSpot)} (${Q.fmtSigned(STATE.spotOffset)}點)`;
    $("spot-override-tag").style.display = STATE.spotOffset !== 0 ? "inline-flex" : "none";

    const mStr = getTargetMonth();
    const em = Q.computeExpectedMove(snap.contracts, mStr, activeSpot, snap.date);
    if (em.atmIv === null || em.sd1 === null) {
      $("expected-move-text").innerHTML = `<span class="text-warn">⚠️ 期望波幅未能核實，SD門檻暫不套用</span>`;
    } else {
      $("expected-move-text").textContent = `${mStr} 期望波幅：貼價IV ${Q.fmtNum(em.atmIv, 1)}%｜DTE ${em.dte}日（估算到期 ${em.expiryDateStr}）｜1SD ≈ ${Q.fmtInt(em.sd1)} 點`;
    }

    const ivBadge = $("iv-rank-strip-badge");
    if (ivBadge) {
      const ivInfo = getIvRankInfo(STATE.selectedMonth, activeSpot);
      if (ivInfo && ivInfo.ivRank !== null) {
        const srcTag = ivInfo.sourceMode === "manual_52w" ? "52週自訂" : `${ivInfo.sampleDays}日實測`;
        const biasShort = ivInfo.sideBias === "buyer" ? "偏買方" : ivInfo.sideBias === "seller" ? "偏賣方" : "中性";
        ivBadge.textContent = `【B層】IV Rank ${Q.fmtNum(ivInfo.ivRank, 1)}% (${srcTag} · ${biasShort})`;
        ivBadge.className = `badge ${ivInfo.sideBadgeClass}`;
        ivBadge.style.display = "inline-flex";
      } else if (ivInfo && ivInfo.currentIv !== null) {
        ivBadge.textContent = `【B層】IV Rank 樣本累積中 (${ivInfo.sampleDays}日)`;
        ivBadge.className = "badge badge-layer-b";
        ivBadge.style.display = "inline-flex";
      } else {
        ivBadge.style.display = "none";
      }
    }
  }

  function getScanResult(monthChoice = STATE.selectedMonth, spotOverride = null) {
    const snap = STATE.snapshot;
    if (!snap) return null;
    return Q.scanSpreads(snap.contracts, getTargetMonth(monthChoice), spotOverride !== null ? spotOverride : getActiveSpot(), snap.date, {
      preset: STATE.preset,
      maxWidth: STATE.maxWidth,
      slippage: STATE.slippage,
      multiplier: STATE.multiplier,
      shift: STATE.shift,
      ivAdjPp: STATE.ivAdjPp,
    });
  }

  function renderEmptyState(title, desc) {
    const isStatic = STATE.runtimeMode === "github_pages";
    return `
      <div class="empty-state">
        <h3>${title}</h3>
        <p>${desc}</p>
        ${isStatic ? `<p class="text-warn" style="font-size:12px;">瀏覽器因 CORS 安全限制無法直接連線 HKEX；於 GitHub Pages 部署後，請透過 <strong>GitHub Actions</strong> 自動／手動抓取，或點擊下方按鈕手動上傳／貼上 HKEX 原文。</p>` : ""}
        <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;">
          <button class="btn-primary" onclick="document.getElementById('btn-sync-hkex').click()">⟳ ${isStatic ? "重新載入 GitHub 數據" : "立即抓取 HKEX 真實數據"}</button>
          ${isStatic ? `<button class="btn-warn" onclick="document.getElementById('btn-open-gh-settings').click()">⚙️ 設定／觸發 GitHub Actions</button>` : ""}
          <button onclick="document.getElementById('btn-open-upload').click()">📤 上傳 CSV / JSON 或貼上 HKEX 原文</button>
        </div>
      </div>
    `;
  }


  // --- Layer B: 買方／賣方決策選擇器（方向 → IV Rank → POP門檻＋EV雙重把關） ---
  function renderSelectorPanel(scan, spot) {
    const snap = STATE.snapshot;
    const ivInfo = getIvRankInfo(STATE.selectedMonth, spot);
    const spotWalls = Q.computeOiWalls(snap.contracts, snap.spot_month, Number(snap.implied_spot));
    const sel = Q.evaluateSelector(scan, spot, ivInfo, {
      direction: STATE.selectorDirection,
      sideOverride: STATE.selectorSide,
      shift: STATE.shift,
      ivAdjPp: STATE.ivAdjPp,
      multiplier: STATE.multiplier,
    });

    if (!STATE.showSelectorPanel) {
      const rankBrief = ivInfo && ivInfo.ivRank !== null ? `IV Rank ${Q.fmtNum(ivInfo.ivRank, 1)}%` : `IV ${ivInfo?.currentIv != null ? Q.fmtNum(ivInfo.currentIv, 1) + "%" : "—"}`;
      return `
        <div class="panel selector-panel" style="padding:8px 12px;">
          <div class="panel-header" style="margin-bottom:0;">
            <div class="panel-title">
              🧭 買方／賣方決策選擇器 <span class="badge badge-layer-b">【B層增強】</span>
              <span class="badge">${sel.directionLabel}</span>
              <span class="badge ${ivInfo?.sideBadgeClass || ""}">${rankBrief}</span>
              <span class="text-muted" style="font-size:12px;">${sel.verdictTitle}</span>
            </div>
            <button class="btn-sm" id="btn-toggle-selector">＋ 展開選擇器</button>
          </div>
        </div>
      `;
    }

    const supTxt = spotWalls.putWall ? Q.fmtInt(spotWalls.putWall.strike) : "未能核實";
    const resTxt = spotWalls.callWall ? Q.fmtInt(spotWalls.callWall.strike) : "未能核實";
    const defTxt = spotWalls.belowDefensePct !== null ? Q.fmtPct(spotWalls.belowDefensePct, false) : "未能核實";

    const rankNum = ivInfo && ivInfo.ivRank !== null ? ivInfo.ivRank : null;
    const pinLeft = rankNum !== null ? Math.max(2, Math.min(98, rankNum)) : 0;
    const rangeDesc =
      ivInfo && ivInfo.sourceMode === "manual_52w"
        ? `自訂 52 週區間 ${Q.fmtNum(ivInfo.lowIv, 1)}%–${Q.fmtNum(ivInfo.highIv, 1)}%`
        : ivInfo && ivInfo.lowIv !== null
        ? `實測 ${ivInfo.sampleDays} 日區間 ${Q.fmtNum(ivInfo.lowIv, 1)}%–${Q.fmtNum(ivInfo.highIv, 1)}%${ivInfo.isFullYear ? "（滿年期）" : "（未滿1年，持續累積至252日）"}`
        : "尚缺多日 IV 歷史樣本";

    const verdictAlertCls =
      sel.verdictLevel === "actionable" ? "alert-call" : sel.verdictLevel === "caution" ? "alert-warn" : "alert-put";

    const rowsSource = sel.passed.length ? sel.passed.slice(0, 5) : sel.nearMisses;
    const isFallbackMiss = sel.passed.length === 0 && rowsSource.length > 0;

    let resultHtml = "";
    if (!rowsSource.length) {
      resultHtml = `<div class="alert">當前預設（${(Q.PRESETS[STATE.preset] || Q.PRESETS.balanced).label}）及所選方向／買賣方下暫無組合，可嘗試切換「進取／全部」或調整闊度上限。</div>`;
    } else {
      const tableRows = rowsSource.map((item, idx) => {
        const s = item.spread;
        const d = item.deep;
        const popCls = item.passPop ? "pop-pass" : "pop-fail";
        const evCls = item.passEv ? "text-call" : "text-put";
        const mgmt = !s.isBuyer && s.takeProfit50Pts !== null
          ? `50%止盈平倉價 <strong>${Q.fmtNum(s.takeProfit50Pts, 1)}</strong> 點`
          : `買方成本 ${Q.fmtNum(s.net, 1)} 點（佔闊度 ${Q.fmtPct(d.netToWidth)}）`;
        return `
          <tr>
            <td class="mono">
              <strong>#${idx + 1} ${item.meta.shortName}</strong> · ${Q.describeSpreadLabel(s)} <span class="badge">闊${s.width}</span>
              <div class="text-muted" style="font-size:10.5px;">淨價 ${Q.fmtNum(s.net, 1)}｜風險 ${Q.fmtNum(s.maxRisk, 1)} / 盈 ${Q.fmtNum(s.maxProfit, 1)}｜R/R ${Q.fmtNum(s.rr, 2)}</div>
            </td>
            <td class="num">
              <strong>${Q.fmtPct(d.scenPop)}</strong> / ${Q.fmtPct(s.breakevenPop)}
              <div class="${popCls}" style="font-size:10.5px;">${item.passPop ? "✓" : "✕"} 邊際 ${Q.fmtSigned(item.scenPopEdge * 100, 1)}pp</div>
            </td>
            <td class="num ${evCls}">
              <strong>${Q.fmtSigned(d.evPts, 1)} 點</strong> (${Q.fmtSignedPct(d.evRiskPct)})
              <div class="text-muted" style="font-size:10.5px;">${item.passEv ? "✓ EV > 0" : "✕ EV ≤ 0"}</div>
            </td>
            <td><span class="badge badge-layer-b">${item.rob.badge}</span><div class="text-muted" style="font-size:10.5px;">${mgmt}</div></td>
            <td>
              <div class="ctrl-inline">
                <button class="btn-sm" data-selector-inspect="${s.strategy}|${s.id}">檢視</button>
                <button class="btn-sm btn-primary" data-goto-ticket="${s.id}">落盤</button>
              </div>
            </td>
          </tr>
        `;
      }).join("");

      resultHtml = `
        <div class="text-muted" style="font-size:11.5px;margin-top:8px;margin-bottom:4px;">
          ${isFallbackMiss
            ? "<strong>未通過雙重把關之最接近對照組（Top 3，僅供檢視失敗原因）：</strong>"
            : `<strong>雙重把關通過候選（Top ${rowsSource.length}，按 EV/風險 降序）：</strong>`}
        </div>
        <div class="table-wrap">
          <table aria-label="買方賣方選擇器候選表">
            <thead>
              <tr>
                <th>策略與組合</th>
                <th class="num">情景 POP / 打和 POP</th>
                <th class="num">模型 EV (EV/風險)</th>
                <th>穩健性／管理參考</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>${tableRows}</tbody>
          </table>
        </div>
      `;
    }

    return `
      <div class="panel selector-panel">
        <div class="panel-header">
          <div class="panel-title">
            🧭 買方／賣方決策選擇器
            <span class="badge badge-layer-b">【B層增強】</span>
            <span class="badge">方向 → IV Rank → POP門檻＋EV 雙重把關</span>
          </div>
          <button class="btn-sm" id="btn-toggle-selector">－ 收合選擇器</button>
        </div>

        <div class="selector-steps">
          <!-- Step 1: Direction -->
          <div class="selector-step">
            <div class="selector-step-title">
              <span>第一步｜先定方向（人手主導）</span>
              <span class="badge">${sel.directionLabel}</span>
            </div>
            <div class="dir-btn-group">
              <button class="dir-btn ${STATE.selectorDirection === "bull" ? "active-bull" : ""}" data-sel-dir="bull">📈 睇好</button>
              <button class="dir-btn ${STATE.selectorDirection === "neutral" ? "active-neutral" : ""}" data-sel-dir="neutral">⚖️ 中性區間</button>
              <button class="dir-btn ${STATE.selectorDirection === "bear" ? "active-bear" : ""}" data-sel-dir="bear">📉 睇淡</button>
            </div>
            <div class="text-muted" style="font-size:11px;">
              即月 (${snap.spot_month}) 期權牆參考：支撐 <strong class="text-call">${supTxt}</strong> ／ 阻力 <strong class="text-put">${resTxt}</strong>｜下方防守 <strong>${defTxt}</strong>
            </div>
          </div>

          <!-- Step 2: IV Rank -->
          <div class="selector-step">
            <div class="selector-step-title">
              <span>第二步｜IV Rank 揀買／賣方（${ivInfo?.month || ""}）</span>
              <span class="badge ${ivInfo?.sideBadgeClass || ""}">${rankNum !== null ? "IV Rank " + Q.fmtNum(rankNum, 1) + "%" : "未核實"}</span>
            </div>
            <div class="mono" style="font-size:12px;">
              ATM IV <strong>${ivInfo?.currentIv != null ? Q.fmtNum(ivInfo.currentIv, 1) + "%" : "—"}</strong>｜百分位 <strong>${ivInfo?.ivPercentile != null ? Q.fmtNum(ivInfo.ivPercentile, 1) + "%" : "—"}</strong>
            </div>
            <div class="iv-meter-wrap" title="0–30 偏買方 Debit｜30–50 中性｜50–100 偏賣方 Credit">
              ${rankNum !== null ? `<div class="iv-meter-pin" style="left:${pinLeft}%;"></div>` : ""}
            </div>
            <div class="iv-meter-scale mono">
              <span>0 (低·買方)</span><span>30</span><span>50</span><span>100 (高·賣方)</span>
            </div>
            <div class="text-muted" style="font-size:11px;">${ivInfo ? ivInfo.sideLabel : ""}｜${rangeDesc}</div>
            <div class="dir-btn-group">
              <button class="dir-btn ${STATE.selectorSide === "auto" ? "active-side" : ""}" data-sel-side="auto">🤖 跟 IV</button>
              <button class="dir-btn ${STATE.selectorSide === "buyer" ? "active-side" : ""}" data-sel-side="buyer">買方 Debit</button>
              <button class="dir-btn ${STATE.selectorSide === "seller" ? "active-side" : ""}" data-sel-side="seller">賣方 Credit</button>
              <button class="dir-btn ${STATE.selectorSide === "both" ? "active-side" : ""}" data-sel-side="both">兩邊同看</button>
            </div>
            <div class="iv-manual-row">
              <span>52週參考 IV(%) 選填：低</span>
              <input id="ctrl-iv-low" type="number" step="0.5" min="1" max="150" placeholder="實測" value="${STATE.manualIvLow}" aria-label="52週最低IV百分比" />
              <span>高</span>
              <input id="ctrl-iv-high" type="number" step="0.5" min="1" max="200" placeholder="實測" value="${STATE.manualIvHigh}" aria-label="52週最高IV百分比" />
              <button class="btn-sm" id="btn-apply-iv-ref">套用</button>
              ${(STATE.manualIvLow || STATE.manualIvHigh) ? `<button class="btn-sm" id="btn-clear-iv-ref">清除</button>` : ""}
            </div>
          </div>

          <!-- Step 3: POP + EV Double Gate -->
          <div class="selector-step">
            <div class="selector-step-title">
              <span>第三步｜POP 門檻 ＋ EV 把關</span>
              <span class="badge">通過 ${sel.passed.length} / ${sel.totalScanned}</span>
            </div>
            <div class="alert ${verdictAlertCls}" style="margin-top:0;">
              <strong>${sel.verdictTitle}</strong><br/>
              <span style="font-size:11.5px;">${sel.verdictReason}</span>
            </div>
            <div class="text-muted" style="font-size:11px;">
              <strong>公式：</strong>打和 POP = 風險 ÷ (風險＋盈利)（買方≈淨價÷闊度；賣方≈1−淨收金÷闊度）。同時要求 <strong>情景 POP ≥ 打和 POP</strong> 及 <strong>精確模型 EV &gt; 0</strong>（避免只靠高勝率或斜坡半贏假象誤判）。<br/>
              <strong>管理：</strong>${sel.managementTip}
            </div>
          </div>
        </div>

        ${resultHtml}
      </div>
    `;
  }

  // --- TAB 1: 價差掃描器 ---
  function renderScannerTab() {
    if (!STATE.snapshot) {
      return renderEmptyState(
        "尚無已載入之 HKEX 期權數據",
        "本終端嚴守數據紀律，絕不使用示範或假數據。請透過 GitHub Actions 抓取最近 20 個交易日，或點擊「📤 上傳／匯入」載入 CSV／JSON／HKEX 原文報告。"
      );
    }

    const spot = getActiveSpot();
    const scan = getScanResult();
    const strats = scan.strategies;
    const activeBucket = strats[STATE.activeStrategy];
    const top15 = activeBucket.filtered.slice(0, 15);
    const leaders = ["debit_call", "debit_put", "credit_put", "credit_call"].map((k) => strats[k].filtered[0]).filter(Boolean);

    let selected = top15.find((s) => s.id === STATE.selectedSpreadId) || top15[0] || null;
    if (selected) {
      STATE.selectedSpreadId = selected.id;
      STATE.selectedSpreadObj = selected;
    }

    const subtabsHtml = ["debit_call", "debit_put", "credit_put", "credit_call"]
      .map((k) => {
        const meta = Q.STRATEGY_META[k];
        const b = strats[k];
        return `<button class="subtab-btn ${STATE.activeStrategy === k ? "active" : ""}" data-pick-strategy="${k}">
          ${meta.name} <span class="badge">${b.filtered.length} / ${b.allCount}</span>
        </button>`;
      })
      .join("");

    const isBuyer = STATE.activeStrategy === "debit_call" || STATE.activeStrategy === "debit_put";
    const netColHeader = isBuyer ? "含滑點成本" : "含滑點淨收金";

    let listHtml = "";
    if (!top15.length) {
      listHtml = `
        <div class="empty-state">
          <h3>當前預設門檻下無符合條件組合（全範圍 ${activeBucket.allCount} 組）</h3>
          <p>建議：放寬「價差闊度上限」、降低滑點、切換至「進取」或「全部（對照）」預設。</p>
          <button class="btn-warn" data-quick-preset="all">切換至「全部（對照）」</button>
        </div>
      `;
    } else if (STATE.mobileCardMode) {
      listHtml = `<div class="mobile-cards">` + top15.map((s, idx) => {
        const selCls = selected && selected.id === s.id ? "selected" : "";
        const sdTxt = s.beDistSd !== null ? `${Q.fmtSigned(s.beDistSd, 2)}SD` : "SD未能核實";
        return `
          <div class="spread-card ${selCls}" data-select-spread="${s.id}">
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <strong>#${idx + 1} ${Q.describeSpreadLabel(s)} <span class="badge">闊${s.width}</span></strong>
              <span class="mono text-accent">性價比 ${Q.fmtValue(s.adjValue)}</span>
            </div>
            <div class="text-muted" style="font-size:11.5px;margin-top:4px;">
              理論 ${Q.fmtNum(s.theo,1)}｜淨價 ${Q.fmtNum(s.net,1)}｜風險 ${Q.fmtNum(s.maxRisk,1)} (${Q.fmtHKD(s.maxRiskHkd)})｜盈利 ${Q.fmtNum(s.maxProfit,1)}｜R/R ${Q.fmtNum(s.rr,2)}
            </div>
            <div class="text-muted" style="font-size:11.5px;margin-top:2px;">
              打和 ${Q.fmtInt(s.breakeven)} (${Q.fmtSigned(s.beDistPts)}點/${sdTxt})｜POP ${Q.fmtPct(s.pop)} (打和 ${Q.fmtPct(s.breakevenPop)} · 邊際 ${Q.fmtSigned(s.popEdge * 100, 1)}pp)｜弱腿成交 ${Q.fmtInt(s.weakVol)} · OI ${Q.fmtInt(s.weakOi)}
            </div>
          </div>
        `;
      }).join("") + `</div>`;
    } else {
      const rowsHtml = top15
        .map((s, idx) => {
          const selCls = selected && selected.id === s.id ? "selected" : "";
          const distLbl = s.isBuyer ? "需走" : "緩衝";
          const sdTxt = s.beDistSd !== null ? `${Q.fmtSigned(s.beDistSd, 2)}SD` : "SD未能核實";
          return `
            <tr class="${selCls}" data-select-spread="${s.id}" tabindex="0">
              <td class="mono">
                <div><strong>#${idx + 1} ${Q.describeSpreadLabel(s)}</strong> <span class="badge">闊${s.width}</span></div>
                <div class="text-muted" style="font-size:11px;">${distLbl} ${Q.fmtSigned(s.beDistPts)}點 (${sdTxt})｜弱腿 成交${Q.fmtInt(s.weakVol)}·OI${Q.fmtInt(s.weakOi)}</div>
              </td>
              <td class="num">${Q.fmtNum(s.theo, 1)}</td>
              <td class="num"><strong>${Q.fmtNum(s.net, 1)}</strong></td>
              <td class="num text-put">${Q.fmtNum(s.maxRisk, 1)}<div class="text-muted" style="font-size:10.5px;">${Q.fmtHKD(s.maxRiskHkd)}</div></td>
              <td class="num text-call">${Q.fmtNum(s.maxProfit, 1)}<div class="text-muted" style="font-size:10.5px;">${Q.fmtHKD(s.maxProfitHkd)}</div></td>
              <td class="num">${Q.fmtNum(s.rr, 2)}</td>
              <td class="num">${Q.fmtInt(s.breakeven)}</td>
              <td class="num">${Q.fmtPct(s.pop)}<div class="${s.popEdge >= 0 ? "pop-pass" : "pop-fail"}" style="font-size:10.5px;">打和 ${Q.fmtPct(s.breakevenPop)} (${Q.fmtSigned(s.popEdge * 100, 1)}pp)</div></td>
              <td class="num text-accent"><strong>${Q.fmtValue(s.adjValue)}</strong></td>
            </tr>
          `;
        })
        .join("");

      listHtml = `
        <div class="table-wrap sticky-col">
          <table aria-label="價差掃描推薦表 Top 15">
            <thead>
              <tr>
                <th># 組合（闊度／打和距離／弱腿成交·OI）</th>
                <th class="num">理論價</th>
                <th class="num">${netColHeader}</th>
                <th class="num">最大風險</th>
                <th class="num">最大盈利</th>
                <th class="num">R/R</th>
                <th class="num">打和點</th>
                <th class="num">POP / 打和POP</th>
                <th class="num">調整後性價比</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      `;
    }

    let detailHtml = `<div class="panel"><div class="text-muted">請於左側選擇任一組合以檢視到期 Payoff 曲線與深度 EV 運算。</div></div>`;
    if (selected) {
      const deep = Q.computeDeepEv(selected, spot, scan.expectedMove.T, STATE.shift, STATE.ivAdjPp, STATE.multiplier);
      const rob = Q.computeRobustness(selected, leaders, spot, scan.expectedMove.T, STATE.shift, STATE.ivAdjPp);
      const distLbl = selected.isBuyer ? "打和需走" : "打和緩衝";
      const sdTxt = selected.beDistSd !== null ? `${Q.fmtSigned(selected.beDistSd, 2)}SD` : "SD未能核實";
      const evCls = deep.evPts > 0 ? "text-call" : deep.evPts < 0 ? "text-put" : "";

      detailHtml = `
        <div class="panel" style="margin-top:0;">
          <div class="panel-header">
            <div>
              <div class="panel-title">${Q.STRATEGY_META[selected.strategy].name} · ${Q.describeSpreadLabel(selected)}</div>
              <div class="text-muted" style="font-size:11.5px;">
                ${selected.month}｜闊度 ${selected.width} 點｜兩腿平均 IV ${Q.fmtNum(selected.avgIv, 1)}%｜<span class="badge badge-layer-b">【B層穩健性】${rob.badge}</span>
              </div>
            </div>
            <button class="btn-primary" data-goto-ticket="${selected.id}">一鍵跳轉落盤 →</button>
          </div>
          ${C.renderPayoffChart(selected, spot)}
          <div class="metrics-grid-8">
            <div class="metric-card"><div class="metric-lbl">最大盈利</div><div class="metric-val text-call">+${Q.fmtNum(selected.maxProfit, 1)} 點</div><div class="metric-sub">${Q.fmtHKD(selected.maxProfitHkd)}</div></div>
            <div class="metric-card"><div class="metric-lbl">最大風險</div><div class="metric-val text-put">-${Q.fmtNum(selected.maxRisk, 1)} 點</div><div class="metric-sub">${Q.fmtHKD(selected.maxRiskHkd)}</div></div>
            <div class="metric-card"><div class="metric-lbl">市場 POP / 情景 POP / 打和 POP</div><div class="metric-val">${Q.fmtPct(selected.pop)} / ${Q.fmtPct(deep.scenPop)} / ${Q.fmtPct(selected.breakevenPop)}</div><div class="metric-sub"><span class="${(deep.scenPop - selected.breakevenPop) >= 0 ? "pop-pass" : "pop-fail"}">情景 POP 邊際 ${Q.fmtSigned((deep.scenPop - selected.breakevenPop) * 100, 1)}pp</span>｜R/R ${Q.fmtNum(selected.rr, 2)}</div></div>
            <div class="metric-card"><div class="metric-lbl">調整後性價比</div><div class="metric-val text-accent">${Q.fmtValue(selected.adjValue)}</div><div class="metric-sub">流動性系數 ${Q.fmtNum(selected.liqFactor, 2)}</div></div>
            <div class="metric-card"><div class="metric-lbl">深度 EV（1,200步積分）</div><div class="metric-val ${evCls}">${Q.fmtSigned(deep.evPts, 1)} 點</div><div class="metric-sub">${Q.fmtHKD(deep.evHkd)}</div></div>
            <div class="metric-card"><div class="metric-lbl">EV / 風險</div><div class="metric-val ${evCls}">${Q.fmtSignedPct(deep.evRiskPct)}</div><div class="metric-sub">打和所需偏移：${deep.requiredShift !== null ? Q.fmtSigned(deep.requiredShift) + "點" : "±4,000內無解"}</div></div>
            <div class="metric-card"><div class="metric-lbl">全盈 / 全虧 / 部分概率</div><div class="metric-val">${Q.fmtPct(deep.fullWinProb)} / ${Q.fmtPct(deep.fullLossProb)}</div><div class="metric-sub">部分區間 ${Q.fmtPct(deep.partialProb)}</div></div>
            <div class="metric-card"><div class="metric-lbl">贏時平均 / 輸時平均</div><div class="metric-val">+${Q.fmtNum(deep.avgWin, 1)} / ${Q.fmtNum(deep.avgLoss, 1)}</div><div class="metric-sub">P10/中位/P90：${Q.fmtInt(deep.p10)} / ${Q.fmtInt(deep.p50)} / ${Q.fmtInt(deep.p90)}</div></div>
          </div>
          <div class="alert">
            <strong>距離與流動性：</strong>${distLbl} ${Q.fmtSigned(selected.beDistPts)} 點（${sdTxt}）｜買腿成交 ${Q.fmtInt(selected.longVol)}·OI ${Q.fmtInt(selected.longOi)}｜沽腿成交 ${Q.fmtInt(selected.shortVol)}·OI ${Q.fmtInt(selected.shortOi)}<br/>
            <strong>公平價與止盈對照：</strong>模型公平淨價 ${Q.fmtNum(deep.fairNet, 1)} 點 vs 含滑點淨價 ${Q.fmtNum(selected.net, 1)} 點（佔闊度 ${Q.fmtPct(deep.netToWidth)}）${!selected.isBuyer && selected.takeProfit50Pts !== null ? `｜<strong class="text-call">賣方 50% 止盈買回價：${Q.fmtNum(selected.takeProfit50Pts, 1)} 點</strong>` : ""}｜Kelly 參考：全 ${Q.fmtPct(deep.fullKelly)} ／ ¼ ${Q.fmtPct(deep.quarterKelly)}<br/>
            <strong>判讀：</strong>${deep.verdict}<br/>
            <span style="color:#d8b4fe;"><strong>【B層穩健性說明】</strong>${rob.badge} —— ${rob.detail}</span>
          </div>
          ${deep.warning ? `<div class="alert alert-warn">${deep.warning}</div>` : ""}
        </div>
      `;
    }

    return `
      ${renderSelectorPanel(scan, spot)}
      <div class="panel">
        <div class="panel-header">
          <div class="panel-title">
            價差掃描器（Top 15）
            <span class="badge">排名公式：POP × min(R/R, 3) × 流動性系數</span>
            ${STATE.preset === "all" ? `<span class="badge badge-warn">全部對照模式：含遠價彩票型及價內收租</span>` : ""}
          </div>
          <button class="btn-sm" id="btn-toggle-card-mode">${STATE.mobileCardMode ? "📋 切換表格模式" : "📱 【B層】切換卡片模式"}</button>
        </div>
        <div class="subtabs">${subtabsHtml}</div>
        <div class="scanner-layout">
          <div>${listHtml}</div>
          <div>${detailHtml}</div>
        </div>
      </div>
    `;
  }

  // --- TAB 2: 策略對比 ---
  function renderCompareTab() {
    if (!STATE.snapshot) return renderEmptyState("尚無已載入之 HKEX 期權數據", "請先載入數據以進行四策略橫向對比與深度 EV 運算。");
    const spot = getActiveSpot();
    const scan = getScanResult();
    const T = scan.expectedMove.T;
    const keys = ["debit_call", "debit_put", "credit_put", "credit_call"];

    const leaders = keys.map((k) => {
      const s = scan.strategies[k].filtered[0];
      if (!s) return null;
      return { spread: s, deep: Q.computeDeepEv(s, spot, T, STATE.shift, STATE.ivAdjPp, STATE.multiplier), meta: Q.STRATEGY_META[k] };
    }).filter(Boolean);

    if (!leaders.length) {
      return `<div class="empty-state"><h3>四個策略於目前預設門檻下皆無符合組合</h3><p>請放寬預設門檻或調大價差闊度上限。</p><button class="btn-warn" data-quick-preset="all">切換至「全部（對照）」</button></div>`;
    }

    const leaderSpreads = leaders.map((l) => l.spread);
    const pickTopTwo = (arr, getter, asc = false) => {
      const sorted = arr.slice().sort((a, b) => (asc ? getter(a) - getter(b) : getter(b) - getter(a)));
      return { first: sorted[0], second: sorted[1] || null };
    };

    const lowRisk = pickTopTwo(leaders, (x) => x.spread.maxRisk, true);
    const highProfit = pickTopTwo(leaders, (x) => x.spread.maxProfit, false);
    const bestVal = pickTopTwo(leaders, (x) => x.spread.adjValue, false);
    const bestEv = pickTopTwo(leaders, (x) => x.deep.evRiskPct, false);

    const cardHtml = (title, pair, valFmt, gapFmt, note = "") => {
      const f = pair.first, sec = pair.second;
      return `
        <div class="summary-card">
          <div class="summary-card-title">${title}</div>
          <div class="summary-card-main">${f.meta.shortName} · ${Q.describeSpreadLabel(f.spread)}</div>
          <div class="mono" style="font-size:16px;font-weight:700;color:#f8fafc;">${valFmt(f)}</div>
          <div class="text-muted" style="font-size:11.5px;">POP ${Q.fmtPct(f.spread.pop)}｜R/R ${Q.fmtNum(f.spread.rr,2)}｜性價比 ${Q.fmtValue(f.spread.adjValue)}</div>
          ${sec ? `<div class="text-muted" style="font-size:11px;border-top:1px solid #1e293b;padding-top:4px;">亞軍：${sec.meta.shortName} (${valFmt(sec)})｜差距 ${gapFmt(f, sec)}</div>` : ""}
          ${note ? `<div class="text-warn" style="font-size:10.5px;">${note}</div>` : ""}
        </div>
      `;
    };

    const evRanked = leaders.slice().sort((a, b) => b.deep.evRiskPct - a.deep.evRiskPct);
    const evRowsHtml = evRanked.map((item, idx) => {
      const s = item.spread, d = item.deep;
      const rob = Q.computeRobustness(s, leaderSpreads, spot, T, STATE.shift, STATE.ivAdjPp);
      const evCls = d.evPts > 0 ? "text-call" : d.evPts < 0 ? "text-put" : "";
      return `
        <tr>
          <td><strong>#${idx + 1} ${item.meta.name}</strong><div class="text-muted">${Q.describeSpreadLabel(s)} (闊${s.width})</div></td>
          <td class="num ${evCls}"><strong>${Q.fmtSigned(d.evPts, 1)}</strong><div class="text-muted">${Q.fmtHKD(d.evHkd)}</div></td>
          <td class="num ${evCls}"><strong>${Q.fmtSignedPct(d.evRiskPct)}</strong></td>
          <td class="num">${Q.fmtPct(d.scenPop)}<div class="${(d.scenPop - s.breakevenPop) >= 0 ? "pop-pass" : "pop-fail"}" style="font-size:10.5px;">打和 ${Q.fmtPct(s.breakevenPop)} (${Q.fmtSigned((d.scenPop - s.breakevenPop) * 100, 1)}pp)</div></td>
          <td class="num">${Q.fmtPct(d.fullWinProb)} / ${Q.fmtPct(d.fullLossProb)}</td>
          <td class="num">+${Q.fmtNum(d.avgWin, 1)} / ${Q.fmtNum(d.avgLoss, 1)}</td>
          <td class="num">${Q.fmtSigned(d.p50, 1)}</td>
          <td class="num">${Q.fmtNum(d.fairNet, 1)}</td>
          <td class="num">${Q.fmtPct(d.fullKelly)} / ${Q.fmtPct(d.quarterKelly)}</td>
          <td class="num">${d.requiredShift !== null ? Q.fmtSigned(d.requiredShift) : "無解"}</td>
          <td class="num">${Q.fmtSigned(d.sensMinus500, 1)} / ${Q.fmtSigned(d.sensZero, 1)} / ${Q.fmtSigned(d.sensPlus500, 1)}</td>
          <td><span class="badge badge-layer-b">${rob.badge}</span><div class="text-muted" style="font-size:10.5px;">${d.warning || rob.detail}</div></td>
        </tr>
      `;
    }).join("");

    const allFiltered = keys.flatMap((k) => scan.strategies[k].filtered);
    let fieldCompareHtml = "";
    if (allFiltered.length) {
      const cheapest = allFiltered.reduce((a, b) => (a.maxRisk < b.maxRisk ? a : b));
      const bestEvField = allFiltered.reduce((a, b) => (a.evAnalyticalRisk > b.evAnalyticalRisk ? a : b));
      const cDeep = Q.computeDeepEv(cheapest, spot, T, STATE.shift, STATE.ivAdjPp, STATE.multiplier);
      const eDeep = Q.computeDeepEv(bestEvField, spot, T, STATE.shift, STATE.ivAdjPp, STATE.multiplier);
      fieldCompareHtml = `
        <div class="compare-groups-grid" style="margin-top:10px;">
          <div class="metric-card">
            <div class="metric-lbl">全場最平（所有篩選組合風險最低）</div>
            <div class="metric-val">${Q.STRATEGY_META[cheapest.strategy].shortName} · ${Q.describeSpreadLabel(cheapest)}</div>
            <div class="metric-sub">最大風險 ${Q.fmtNum(cheapest.maxRisk,1)}點 (${Q.fmtHKD(cheapest.maxRiskHkd)})｜POP ${Q.fmtPct(cheapest.pop)}｜EV ${Q.fmtSigned(cDeep.evPts,1)}點 (${Q.fmtSignedPct(cDeep.evRiskPct)})</div>
            ${cDeep.warning ? `<div class="text-warn" style="font-size:11px;margin-top:3px;">${cDeep.warning}</div>` : ""}
          </div>
          <div class="metric-card">
            <div class="metric-lbl">全場 EV/風險最高（解析 Black-Scholes 全場排名）</div>
            <div class="metric-val text-call">${Q.STRATEGY_META[bestEvField.strategy].shortName} · ${Q.describeSpreadLabel(bestEvField)}</div>
            <div class="metric-sub">最大風險 ${Q.fmtNum(bestEvField.maxRisk,1)}點｜POP ${Q.fmtPct(bestEvField.pop)}｜EV ${Q.fmtSigned(eDeep.evPts,1)}點 (${Q.fmtSignedPct(eDeep.evRiskPct)})｜性價比 ${Q.fmtValue(bestEvField.adjValue)}</div>
          </div>
        </div>
      `;
    }

    const jumpPills = keys.map((k) => `<a href="#cmp-group-${k}" class="badge" style="text-decoration:none;padding:5px 10px;">${Q.STRATEGY_META[k].index}. ${Q.STRATEGY_META[k].name}</a>`).join(" ");
    const groupsHtml = keys.map((k) => {
      const meta = Q.STRATEGY_META[k], b = scan.strategies[k], top3 = b.filtered.slice(0, 3);
      const body = top3.length
        ? `<div class="table-wrap"><table>
            <thead><tr><th>組合</th><th class="num">淨價</th><th class="num">風險/盈</th><th class="num">R/R</th><th class="num">POP</th><th class="num">性價比</th><th class="num">EV(EV/R)</th><th>操作</th></tr></thead>
            <tbody>${top3.map((s) => {
              const d = Q.computeDeepEv(s, spot, T, STATE.shift, STATE.ivAdjPp, STATE.multiplier);
              const cls = d.evPts > 0 ? "text-call" : "text-put";
              return `<tr>
                <td class="mono"><strong>${Q.describeSpreadLabel(s)}</strong><div class="text-muted">闊${s.width}｜打和${Q.fmtInt(s.breakeven)}｜弱腿${Q.fmtInt(s.weakVol)}/${Q.fmtInt(s.weakOi)}</div></td>
                <td class="num">${Q.fmtNum(s.net, 1)}</td>
                <td class="num">${Q.fmtNum(s.maxRisk,1)} / ${Q.fmtNum(s.maxProfit,1)}</td>
                <td class="num">${Q.fmtNum(s.rr, 2)}</td>
                <td class="num">${Q.fmtPct(s.pop)}<div class="text-muted" style="font-size:10px;">打和 ${Q.fmtPct(s.breakevenPop)}</div></td>
                <td class="num text-accent">${Q.fmtValue(s.adjValue)}</td>
                <td class="num ${cls}">${Q.fmtSigned(d.evPts,1)} (${Q.fmtSignedPct(d.evRiskPct)})</td>
                <td><button class="btn-sm btn-primary" data-goto-ticket="${s.id}">落盤</button></td>
              </tr>`;
            }).join("")}</tbody>
          </table></div>`
        : `<div class="alert">此策略於目前門檻下無符合組合（全範圍 ${b.allCount} 組）。</div>`;
      return `<div class="panel" id="cmp-group-${k}" style="margin-top:0;"><div class="panel-header"><div><div class="panel-title">${meta.index}. ${meta.name}</div><div class="text-muted" style="font-size:11.5px;">${meta.desc}</div></div><span class="badge">篩選 ${b.filtered.length} / 全範圍 ${b.allCount}</span></div>${body}</div>`;
    }).join("");

    return `
      <div class="panel">
        <div class="panel-header"><div class="panel-title">四組第 1 名橫向比較（摘要卡）</div></div>
        <div class="compare-4-cards">
          ${cardHtml("🛡️ 風險最低（最平）", lowRisk, (x) => `${Q.fmtNum(x.spread.maxRisk, 1)} 點 (${Q.fmtHKD(x.spread.maxRiskHkd)})`, (a, b) => `${Q.fmtNum(b.spread.maxRisk - a.spread.maxRisk, 1)} 點`, "註：結構上偏向平價買方組合，平通常因為 POP 低。")}
          ${cardHtml("🚀 收穫最高", highProfit, (x) => `+${Q.fmtNum(x.spread.maxProfit, 1)} 點 (${Q.fmtHKD(x.spread.maxProfitHkd)})`, (a, b) => `+${Q.fmtNum(a.spread.maxProfit - b.spread.maxProfit, 1)} 點`, "註：結構上偏向平價買方組合，高回報常伴隨較低 POP。")}
          ${cardHtml("🏆 性價比之王", bestVal, (x) => `${Q.fmtValue(x.spread.adjValue)}`, (a, b) => `+${Q.fmtValue(a.spread.adjValue - b.spread.adjValue)}`)}
          ${cardHtml("⚖️ EV 平衡之選", bestEv, (x) => `${Q.fmtSignedPct(x.deep.evRiskPct)} (${Q.fmtSigned(x.deep.evPts, 1)}點)`, (a, b) => `+${Q.fmtPct(a.deep.evRiskPct - b.deep.evRiskPct)}`)}
        </div>
      </div>
      <div class="panel">
        <div class="panel-header"><div class="panel-title">🧮 深度運算區（四組第 1 名按 EV/風險 排序）</div></div>
        <div class="alert alert-warn" style="margin-top:0;margin-bottom:10px;">預設 0/0 下 EV 接近公平價扣滑點；正 EV 對 IV／偏移假設高度敏感（例如 IV 調低 3pp 可令 EV 王翻負），唔係盈利保證。</div>
        <div class="table-wrap"><table><thead><tr><th>排名／策略</th><th class="num">EV (點 / HK$)</th><th class="num">EV/風險</th><th class="num">情景 / 打和POP</th><th class="num">全盈 / 全虧</th><th class="num">贏 / 輸平均</th><th class="num">中位數</th><th class="num">公平淨價</th><th class="num">全 / ¼ Kelly</th><th class="num">所需偏移</th><th class="num">偏移 -500 / 0 / +500</th><th>【B層】穩健性／警示</th></tr></thead><tbody>${evRowsHtml}</tbody></table></div>
        ${fieldCompareHtml}
      </div>
      <div class="panel">
        <div class="panel-header"><div class="panel-title">四策略分組 Top 3 明細</div><div style="display:flex;gap:6px;flex-wrap:wrap;">${jumpPills}</div></div>
        <div class="compare-groups-grid">${groupsHtml}</div>
      </div>
    `;
  }

  // --- TAB 3: 🔥 大戶異動雷達 ---
  function renderUoaTab() {
    if (!STATE.snapshot || !STATE.uoa) return renderEmptyState("尚無已載入之 HKEX 期權數據", "請先載入多日數據以啟用大戶異動雷達。");
    const uoa = STATE.uoa, priorDays = uoa.prior_days_count || 0, allRows = uoa.rows || [];

    const filtered = allRows
      .filter((r) => r.multiple !== null && r.multiple !== undefined &&
        (STATE.uoaMonth === "all" || (STATE.uoaMonth === "spot" ? r.is_spot_month : r.is_next_month)) &&
        (STATE.uoaType === "all" || r.type === STATE.uoaType) &&
        r.multiple >= STATE.uoaMinMult && r.volume >= STATE.uoaMinVol)
      .sort((a, b) => b.multiple - a.multiple || b.volume - a.volume)
      .slice(0, 60);

    const sampleWarn = priorDays === 0
      ? `<div class="alert alert-warn">⚠️ <strong>異動倍數未能核實</strong>：資料庫在 ${uoa.date} 之前有 0 個歷史交易日，無歷史日合約不入倍數榜；下方另設【B層增強後備榜】按 OI 淨增排序。</div>`
      : priorDays < 19
      ? `<div class="alert alert-warn">⚠️ 【B層樣本受限提示】目前在 ${uoa.date} 之前僅存 ${priorDays} 個交易日（少於 20 日完整視窗），歷史均量樣本受限。</div>`
      : "";

    let mainTableHtml = "";
    if (priorDays > 0 && !filtered.length) {
      mainTableHtml = `<div class="empty-state"><h3>無符合篩選門檻之異動合約</h3><p>建議調低異動倍數門檻或最低成交量。</p></div>`;
    } else if (priorDays > 0) {
      mainTableHtml = `<div class="table-wrap sticky-col"><table aria-label="大戶異動雷達倍數榜"><thead><tr><th>合約</th><th class="num">異動倍數</th><th class="num">成交量</th><th class="num">歷史均量(樣本)</th><th class="num">O.Q.P.</th><th class="num">IV</th><th class="num">IV變化</th><th class="num">總OI</th><th class="num">OI增減</th><th>結構研判</th></tr></thead><tbody>` +
        filtered.map((r) => {
          const cls = Q.classifyUoaRow(r);
          const mTag = r.is_spot_month ? `<span class="badge badge-accent">即月</span>` : r.is_next_month ? `<span class="badge">下月</span>` : `<span class="badge">${r.month}</span>`;
          const key = `${r.month}|${r.strike}|${r.type}`;
          const ivChgStr = r.iv_change === null ? `<span class="text-muted">未能核實</span>` : `${Q.fmtSigned(r.iv_change, 1)}pp`;
          const lim = r.sample_days < 19 ? `<span class="badge badge-layer-b">樣本受限(${r.sample_days}日)</span>` : `(${r.sample_days}日)`;
          return `<tr class="${STATE.selectedUoaContract === key ? "selected" : ""}" data-uoa-pick="${key}" tabindex="0">
            <td class="mono">${mTag} <strong>${r.month} ${Q.fmtInt(r.strike)} <span class="${r.type === "C" ? "text-call" : "text-put"}">${r.type}</span></strong></td>
            <td class="num text-warn"><strong>${Q.fmtMult(r.multiple)}</strong></td>
            <td class="num">${Q.fmtInt(r.volume)}</td>
            <td class="num">${Q.fmtNum(r.hist_avg_vol, 1)} <span class="text-muted" style="font-size:10.5px;">${lim}</span></td>
            <td class="num">${Q.fmtNum(r.oqp, 1)}</td>
            <td class="num">${Q.fmtNum(r.iv, 1)}%</td>
            <td class="num">${ivChgStr}</td>
            <td class="num">${Q.fmtInt(r.oi)}</td>
            <td class="num ${r.oi_change >= 50 ? "text-call" : r.oi_change <= -50 ? "text-put" : ""}"><strong>${Q.fmtSigned(r.oi_change)}</strong></td>
            <td><span class="badge ${cls.oiBadgeClass}">${cls.oiTag}</span> <span class="text-muted" style="font-size:11px;">${cls.ivDesc}</span></td>
          </tr>`;
        }).join("") + `</tbody></table></div>`;
    }

    let fallbackHtml = "";
    if (priorDays === 0) {
      const fbRows = allRows
        .filter((r) => (STATE.uoaMonth === "all" || (STATE.uoaMonth === "spot" ? r.is_spot_month : r.is_next_month)) && (STATE.uoaType === "all" || r.type === STATE.uoaType) && r.volume >= STATE.uoaMinVol)
        .sort((a, b) => b.oi_change - a.oi_change || b.volume - a.volume)
        .slice(0, 30);
      fallbackHtml = `<div class="panel"><div class="panel-header"><div class="panel-title"><span class="badge badge-layer-b">【B層增強後備榜】</span>按 OI 淨增排序（異動倍數未能核實，與倍數榜分開不混排）</div></div><div class="table-wrap"><table><thead><tr><th>合約</th><th class="num">異動倍數</th><th class="num">成交量</th><th class="num">O.Q.P.</th><th class="num">IV</th><th class="num">總OI</th><th class="num">OI增減</th><th>結構標籤</th></tr></thead><tbody>${fbRows.map((r) => { const cls = Q.classifyUoaRow(r); return `<tr><td class="mono">${r.month} ${Q.fmtInt(r.strike)} ${r.type}</td><td class="num text-muted">未能核實</td><td class="num">${Q.fmtInt(r.volume)}</td><td class="num">${Q.fmtNum(r.oqp,1)}</td><td class="num">${Q.fmtNum(r.iv,1)}%</td><td class="num">${Q.fmtInt(r.oi)}</td><td class="num text-call"><strong>${Q.fmtSigned(r.oi_change)}</strong></td><td><span class="badge ${cls.oiBadgeClass}">${cls.oiTag}</span> <span class="text-muted">${cls.ivDesc}</span></td></tr>`; }).join("")}</tbody></table></div></div>`;
    }

    let trackerHtml = "";
    if (STATE.uoaHistoryCache) {
      const h = STATE.uoaHistoryCache;
      const hint = h.net_oi_change >= 100 ? "累積 OI 變動線攀升：反映期內有連續儲貨／建倉結構（仍須結合價位驗證）。" : h.net_oi_change <= -100 ? "累積 OI 變動線下行：反映期內以平倉離場為主。" : "爆量但累積 OI 線平坦：結構偏向即日鮮或轉倉活動。";
      trackerHtml = `<div class="panel"><div class="panel-header"><div class="panel-title">📈 20日儲貨追蹤圖：${h.month} ${Q.fmtInt(h.strike)} ${h.type}</div><div class="mono text-muted">交易日數 ${h.trading_days} 日｜期內 OI 淨變 ${Q.fmtSigned(h.net_oi_change)} 張｜最高單日成交 ${Q.fmtInt(h.max_volume)} 張</div></div>${C.renderUoaHistoryChart(h)}<div class="alert">${hint}</div></div>`;
    } else if (priorDays > 0 && filtered.length) {
      trackerHtml = `<div class="alert">點擊上方任一異動合約行，即可展開 20 日每日成交量柱狀圖與累積 OI 變動追蹤曲線。</div>`;
    }

    return `
      <div class="panel">
        <div class="panel-header"><div class="panel-title">🔥 大戶異動雷達（最多 60 行，按倍數降序）</div><div class="text-muted">公式：異動倍數 = 當日成交 ÷ max(10, 前最多19日歷史均量)</div></div>
        <div class="controls-grid" style="margin-bottom:10px;">
          <div class="ctrl-field"><label for="uoa-month">月份篩選</label><select id="uoa-month"><option value="all" ${STATE.uoaMonth==="all"?"selected":""}>全部月份</option><option value="spot" ${STATE.uoaMonth==="spot"?"selected":""}>即月 (${uoa.spot_month})</option><option value="next" ${STATE.uoaMonth==="next"?"selected":""}>下月 (${uoa.next_month||"無"})</option></select></div>
          <div class="ctrl-field"><label for="uoa-type">方向</label><select id="uoa-type"><option value="all" ${STATE.uoaType==="all"?"selected":""}>全部</option><option value="C" ${STATE.uoaType==="C"?"selected":""}>Call</option><option value="P" ${STATE.uoaType==="P"?"selected":""}>Put</option></select></div>
          <div class="ctrl-field"><label for="uoa-mult">倍數門檻</label><select id="uoa-mult">${[1.5,2,3,5].map((v)=>`<option value="${v}" ${STATE.uoaMinMult===v?"selected":""}>≥ ${v}x</option>`).join("")}</select></div>
          <div class="ctrl-field"><label for="uoa-vol">最低成交</label><select id="uoa-vol">${[50,150,300,500].map((v)=>`<option value="${v}" ${STATE.uoaMinVol===v?"selected":""}>≥ ${v} 張</option>`).join("")}</select></div>
        </div>
        ${sampleWarn}
        ${mainTableHtml}
      </div>
      ${trackerHtml}
      ${fallbackHtml}
    `;
  }

  // --- TAB 4: OI 阻力支撐 ---
  function renderOiTab() {
    if (!STATE.snapshot) return renderEmptyState("尚無已載入之 HKEX 期權數據", "請先載入數據以檢視即月／下月 OI 阻力與支撐牆。");
    const snap = STATE.snapshot, spot = getActiveSpot();
    const mStr = STATE.oiMonth === "next" && snap.next_month ? snap.next_month : snap.spot_month;
    const oi = Q.computeOiWalls(snap.contracts, mStr, spot);
    const em = Q.computeExpectedMove(snap.contracts, mStr, spot, snap.date);

    const wallCard = (title, wall, cls, note = "") => {
      if (!wall) return `<div class="metric-card"><div class="metric-lbl">${title}</div><div class="metric-val text-muted">未能核實</div><div class="metric-sub">範圍內無合約</div></div>`;
      const dist = wall.strike - spot;
      const sdStr = em.sd1 ? ` (${Q.fmtSigned(dist / em.sd1, 2)}SD)` : "";
      return `<div class="metric-card"><div class="metric-lbl">${title}</div><div class="metric-val"><span class="${cls}">${Q.fmtInt(wall.strike)}</span></div><div class="metric-sub">OI <strong>${Q.fmtInt(wall.oi)}</strong> 張｜增減 ${Q.fmtSigned(wall.oi_change)} 張</div><div class="metric-sub">距現價 ${Q.fmtSigned(dist)} 點${sdStr}</div>${note ? `<div class="text-warn" style="font-size:11px;margin-top:3px;">${note}</div>` : ""}</div>`;
    };

    const layerBBox = STATE.showOiLayerB
      ? `<div class="panel"><div class="panel-header"><div class="panel-title"><span class="badge badge-layer-b">【B層增強】</span> 價內重倉 Top 3 與 ±1,200 多空評分</div></div><div class="compare-groups-grid" style="margin-top:0;"><div class="metric-card"><div class="metric-lbl">價內 Put 重倉 Top 3</div><div class="metric-sub mono" style="color:#e2e8f0;margin-top:5px;">${oi.itmPutTop3.length ? oi.itmPutTop3.map((c,i)=>`#${i+1} ${Q.fmtInt(c.strike)}P · OI ${Q.fmtInt(c.oi)} (${Q.fmtSigned(c.oi_change)})`).join("<br/>") : "無"}</div></div><div class="metric-card"><div class="metric-lbl">價內 Call 重倉 Top 3</div><div class="metric-sub mono" style="color:#e2e8f0;margin-top:5px;">${oi.itmCallTop3.length ? oi.itmCallTop3.map((c,i)=>`#${i+1} ${Q.fmtInt(c.strike)}C · OI ${Q.fmtInt(c.oi)} (${Q.fmtSigned(c.oi_change)})`).join("<br/>") : "無"}</div></div></div><div class="alert"><strong>【B層多空評分 (-100 至 +100)】：</strong><span class="mono">${oi.bBullBearScore !== null ? Q.fmtSigned(oi.bBullBearScore, 1) : "未能核實"}</span>（(±1,200 Put − Call) ÷ 總OI × 100）｜<strong>A層並列對照（±1,000 含貼價防守佔比）：</strong><span class="mono">${oi.belowDefensePct !== null ? Q.fmtPct(oi.belowDefensePct, false) : "未能核實"}</span></div></div>`
      : "";

    return `
      <div class="panel">
        <div class="panel-header">
          <div class="panel-title">OI 阻力支撐牆（範圍：現價 ${Q.fmtInt(spot)} ±1,200 點，含貼價 100 點重疊）</div>
          <div class="ctrl-inline">
            <button class="subtab-btn ${STATE.oiMonth==="spot"?"active":""}" data-oi-month="spot">即月 (${snap.spot_month})</button>
            <button class="subtab-btn ${STATE.oiMonth==="next"?"active":""}" data-oi-month="next" ${snap.next_month?"":"disabled"}>下月 (${snap.next_month||"無"})</button>
            <button class="btn-sm" id="btn-toggle-oi-b">${STATE.showOiLayerB?"隱藏【B層】":"顯示【B層】"}</button>
          </div>
        </div>
        <div class="metrics-grid-4">
          ${wallCard("Call 最大阻力牆 [現價-100, +1,200]", oi.callWall, "text-put")}
          ${wallCard("Put 最大支撐牆 [-1,200, 現價+100]", oi.putWall, "text-call")}
          ${wallCard("⚠️ 價內 Put 重倉 (現價+100, +1,200]", oi.itmPutHeavy, "text-warn", "對沖或高位獲利盤，不可誤報為下方支撐")}
          ${wallCard("價內 Call 重倉 [-1,200, 現價-100)", oi.itmCallHeavy, "text-accent")}
        </div>
        <div style="margin-top:12px;">${C.renderOiDistChart(oi, spot)}</div>
        <div class="metrics-grid-4" style="margin-top:12px;">
          <div class="metric-card"><div class="metric-lbl">搜尋範圍 (±1,200) Call 總 OI</div><div class="metric-val text-put">${Q.fmtInt(oi.callTotal1200)} 張</div></div>
          <div class="metric-card"><div class="metric-lbl">搜尋範圍 (±1,200) Put 總 OI</div><div class="metric-val text-call">${Q.fmtInt(oi.putTotal1200)} 張</div></div>
          <div class="metric-card"><div class="metric-lbl">上方 1,000 點 Call 厚度（含貼價）</div><div class="metric-val text-put">${Q.fmtInt(oi.callAbove1000)} 張</div></div>
          <div class="metric-card"><div class="metric-lbl">下方 1,000 點 Put 防守（含貼價）</div><div class="metric-val text-call">${Q.fmtInt(oi.putBelow1000)} 張</div><div class="metric-sub">下方防守佔比：${oi.belowDefensePct !== null ? Q.fmtPct(oi.belowDefensePct, false) : "未能核實"}</div></div>
        </div>
      </div>
      ${layerBBox}
    `;
  }

  // --- TAB 5: 執行指令單 ---
  function renderTicketTab() {
    if (!STATE.snapshot) return renderEmptyState("尚無已載入之 HKEX 期權數據", "請先載入數據並在掃描器點選組合。");
    const spot = getActiveSpot(), scan = getScanResult();
    const allFiltered = ["debit_call", "debit_put", "credit_put", "credit_call"].flatMap((k) => scan.strategies[k].filtered);
    let spread = allFiltered.find((s) => s.id === STATE.selectedSpreadId) || allFiltered[0] || null;
    if (!spread) return `<div class="empty-state"><h3>尚未選定可執行組合</h3><p>請先於「價差掃描器」點選組合。</p><button class="btn-primary" data-jump-tab="scanner">返回價差掃描器</button></div>`;

    STATE.selectedSpreadId = spread.id;
    const meta = Q.STRATEGY_META[spread.strategy];
    const deep = Q.computeDeepEv(spread, spot, scan.expectedMove.T, STATE.shift, STATE.ivAdjPp, STATE.multiplier);
    const riskBudget = STATE.capital * (STATE.riskPct / 100);
    const riskPerSetHkd = spread.maxRisk * STATE.multiplier;
    const profitPerSetHkd = spread.maxProfit * STATE.multiplier;
    const qty = Math.floor(riskBudget / riskPerSetHkd);
    const oiWalls = Q.computeOiWalls(STATE.snapshot.contracts, spread.month, Number(STATE.snapshot.implied_spot));
    const invalidationRef = oiWalls.invalidationWall ? `${Q.fmtInt(oiWalls.invalidationWall.strike)}（${oiWalls.invalidationExplain}）` : "未能核實";
    STATE._lastTicketText = R.buildOrderTicketText(spread, deep, STATE, STATE.snapshot, invalidationRef);

    const limitText = spread.isBuyer
      ? `限價組合單：淨付出 ≤ <strong>${Q.fmtNum(spread.net, 1)} 點</strong>（理論價 ${Q.fmtNum(spread.theo, 1)} + 滑點 ${STATE.slippage}）`
      : `限價組合單：淨收金 ≥ <strong>${Q.fmtNum(spread.net, 1)} 點</strong>（理論價 ${Q.fmtNum(spread.theo, 1)} − 滑點 ${STATE.slippage}）`;
    const tpText = spread.isBuyer
      ? `GTC 止盈參考：組合價值達成本 3 倍平倉（約 <strong>${Q.fmtNum(spread.net * 3, 1)} 點</strong>）`
      : `GTC 止盈參考：組合價值跌至淨收金 50% 買回（約 <strong>${Q.fmtNum(spread.net * 0.5, 1)} 點</strong>）`;
    const sdStr = spread.beDistSd !== null ? `${Q.fmtSigned(spread.beDistSd, 2)}SD` : "SD未能核實";

    return `
      <div class="panel">
        <div class="panel-header">
          <div><div class="panel-title">執行指令單：${meta.name} · ${Q.describeSpreadLabel(spread)}（${spread.month}）</div><div class="text-muted">標的：${STATE.multiplier===50?"大恒指 HSI ($50/點)":"小恒指 MHI ($10/點)"}｜買腿 O.Q.P. ${Q.fmtNum(spread.longOqp,1)} / 沽腿 O.Q.P. ${Q.fmtNum(spread.shortOqp,1)}</div></div>
          <button id="btn-copy-ticket" class="btn-primary">📋 複製指令單</button>
        </div>
        ${qty === 0 ? `<div class="alert alert-put">⚠️ <strong>風險預算不足（0 組）</strong>：單筆預算 ${Q.fmtHKD(riskBudget)} 低於每組最大風險 ${Q.fmtHKD(riskPerSetHkd)}。建議轉用<strong>小恒指 MHI ($10/點)</strong>，或調整賬戶本金／風險上限。</div>` : ""}
        <div class="metrics-grid-4">
          <div class="metric-card"><div class="metric-lbl">建議組數（嚴格按風險上限）</div><div class="metric-val text-accent">${qty} 組</div><div class="metric-sub">預算 ${Q.fmtHKD(riskBudget)}</div></div>
          <div class="metric-card"><div class="metric-lbl">每組 / 總最大風險</div><div class="metric-val text-put">${Q.fmtHKD(riskPerSetHkd)} / ${Q.fmtHKD(qty * riskPerSetHkd)}</div><div class="metric-sub">每組 ${Q.fmtNum(spread.maxRisk, 1)} 點</div></div>
          <div class="metric-card"><div class="metric-lbl">每組 / 總最大盈利</div><div class="metric-val text-call">${Q.fmtHKD(profitPerSetHkd)} / ${Q.fmtHKD(qty * profitPerSetHkd)}</div><div class="metric-sub">每組 ${Q.fmtNum(spread.maxProfit, 1)} 點（R/R ${Q.fmtNum(spread.rr, 2)}）</div></div>
          <div class="metric-card"><div class="metric-lbl">打和點 / POP / 打和 POP</div><div class="metric-val">${Q.fmtInt(spread.breakeven)} · ${Q.fmtPct(spread.pop)} / ${Q.fmtPct(spread.breakevenPop)}</div><div class="metric-sub">距離 ${Q.fmtSigned(spread.beDistPts)}點 (${sdStr})｜POP邊際 ${Q.fmtSigned((deep.scenPop - spread.breakevenPop) * 100, 1)}pp｜性價比 ${Q.fmtValue(spread.adjValue)}</div></div>
        </div>
        <div class="alert alert-accent">${limitText}<br/>${tpText}</div>
        <div class="metrics-grid-4" style="margin-top:10px;">
          <div class="metric-card"><div class="metric-lbl">EV / EV風險</div><div class="metric-val ${deep.evPts>0?"text-call":"text-put"}">${Q.fmtSigned(deep.evPts, 1)}點 (${Q.fmtSignedPct(deep.evRiskPct)})</div><div class="metric-sub">情景 POP ${Q.fmtPct(deep.scenPop)}｜公平淨價 ${Q.fmtNum(deep.fairNet, 1)} 點</div></div>
          <div class="metric-card"><div class="metric-lbl">全盈 / 全虧概率</div><div class="metric-val">${Q.fmtPct(deep.fullWinProb)} / ${Q.fmtPct(deep.fullLossProb)}</div><div class="metric-sub">贏時平均 +${Q.fmtNum(deep.avgWin, 1)}｜輸時平均 ${Q.fmtNum(deep.avgLoss, 1)}</div></div>
          <div class="metric-card"><div class="metric-lbl">EV 打和所需偏移</div><div class="metric-val">${deep.requiredShift !== null ? Q.fmtSigned(deep.requiredShift) + " 點" : "±4,000內無解"}</div><div class="metric-sub">${deep.verdict}</div></div>
          <div class="metric-card"><div class="metric-lbl">Kelly 參考（組數以風險上限為準）</div><div class="metric-val">全 ${Q.fmtPct(deep.fullKelly)} / ¼ ${Q.fmtPct(deep.quarterKelly)}</div><div class="metric-sub">僅供模型參考</div></div>
        </div>
        <div class="alert" style="border-color:rgba(168,85,247,0.45);"><strong style="color:#d8b4fe;">【B層增強】風控與成本備忘：</strong><br/>• <strong>止蝕／劇本失效位</strong>：${invalidationRef}<br/>• <strong>交易費用與保證金估算</strong>：未能核實（因券商佣金、HKEX徵費及當日SPAN按金而異）。</div>
        <div class="alert alert-warn">⚠️ 所有價格為 HKEX 盤後結算價 O.Q.P.，並非即時買賣盤價（Bid/Ask）；落盤前請先核對券商即時報價。</div>
      </div>
    `;
  }

  // --- TAB 6: 🤖 盤後報告 ---
  function renderReportTab() {
    if (!STATE.snapshot) return renderEmptyState("尚無已載入之 HKEX 期權數據", "請先載入數據以生成標準 Markdown 盤後量化報告。");
    const paritySpot = Number(STATE.snapshot.implied_spot);
    const repIvInfo = getIvRankInfo(STATE.selectedMonth, paritySpot);
    const rep = R.buildPostMarketReport(STATE.snapshot, STATE.uoa, STATE, STATE.showReportLayerB, repIvInfo);
    STATE._lastReportMd = rep.markdown;
    const overrideNotice = STATE.spotOffset !== 0
      ? `<div class="alert alert-warn">ℹ️ 提示：您於上方滑桿覆寫了參考現價（${Q.fmtSigned(STATE.spotOffset)} 點），但盤後報告按 A層規格<strong>固定使用 Put-Call Parity 推算現價（${Q.fmtInt(STATE.snapshot.implied_spot)}）</strong>。</div>`
      : "";
    return `
      <div class="panel">
        <div class="panel-header">
          <div class="panel-title">🤖 盤後量化分析報告（確定性模板·零 LLM 估算）</div>
          <div class="ctrl-inline" style="flex-wrap:wrap;">
            <button id="btn-toggle-report-b" class="btn-sm">${STATE.showReportLayerB ? "✓ 已含【B層增強附錄】" : "＋ 顯示【B層增強附錄】"}</button>
            <button id="btn-toggle-raw-md" class="btn-sm">${STATE.showRawMarkdown ? "隱藏 Markdown 原文" : "檢視 Markdown 原文"}</button>
            <button id="btn-copy-report" class="btn-primary">📋 複製標準分析報告（Markdown）</button>
          </div>
        </div>
        ${overrideNotice}
        <div class="report-rendered">${rep.html}</div>
        ${STATE.showRawMarkdown ? `<div style="margin-top:12px;"><label class="text-muted" for="raw-md-box">Markdown 原文預覽</label><textarea id="raw-md-box" class="md-raw" readonly>${rep.markdown.replace(/</g, "&lt;")}</textarea></div>` : ""}
      </div>
    `;
  }

  // --- Master Render & Events ---
  function renderActiveTab() {
    $("shared-controls").style.display = ["scanner", "compare", "ticket"].includes(STATE.activeTab) ? "block" : "none";
    const c = $("tab-content");
    if (STATE.activeTab === "scanner") c.innerHTML = renderScannerTab();
    else if (STATE.activeTab === "compare") c.innerHTML = renderCompareTab();
    else if (STATE.activeTab === "uoa") c.innerHTML = renderUoaTab();
    else if (STATE.activeTab === "oi") c.innerHTML = renderOiTab();
    else if (STATE.activeTab === "ticket") c.innerHTML = renderTicketTab();
    else if (STATE.activeTab === "report") c.innerHTML = renderReportTab();
    bindDynamicEvents();
  }

  function renderAll() {
    renderHeader();
    renderSharedControlsSummary();
    renderActiveTab();
  }

  function switchTab(tabKey) {
    STATE.activeTab = tabKey;
    document.querySelectorAll(".tab-btn").forEach((b) => {
      const act = b.dataset.tab === tabKey;
      b.classList.toggle("active", act);
      b.setAttribute("aria-selected", act ? "true" : "false");
    });
    renderActiveTab();
  }

  async function copyText(txt, okMsg) {
    try { await navigator.clipboard.writeText(txt); showToast(okMsg); }
    catch {
      const ta = document.createElement("textarea");
      ta.value = txt; document.body.appendChild(ta); ta.select();
      document.execCommand("copy"); document.body.removeChild(ta);
      showToast(okMsg);
    }
  }

  async function loadContractHistory(month, strike, type) {
    if (STATE.runtimeMode === "local_server") {
      return apiFetch(`/api/contract-history?date=${encodeURIComponent(STATE.snapshot.date)}&month=${encodeURIComponent(month)}&strike=${encodeURIComponent(strike)}&type=${encodeURIComponent(type)}`);
    }
    if (!STATE.history25dCache) {
      STATE.history25dCache = await staticFetchJson("./data/history_25d.json").catch(() => null);
    }
    const h25 = STATE.history25dCache;
    if (!h25 || !h25.dates) return { month, strike: Number(strike), type, series: [], trading_days: 0, net_oi_change: 0, max_volume: 0 };

    const validIndices = h25.dates
      .map((d, i) => ({ d, i }))
      .filter((x) => x.d <= STATE.snapshot.date)
      .slice(-20);
    const idxToDate = new Map(validIndices.map((x) => [x.i, x.d]));
    const pts = (h25.series[`${month}|${strike}|${type}`] || []).filter((p) => idxToDate.has(p[0]));

    let cum = 0, maxVol = 0;
    const series = pts.map((p) => {
      cum += p[3];
      maxVol = Math.max(maxVol, p[1]);
      return { date: idxToDate.get(p[0]), volume: p[1], oi: p[2], oi_change: p[3], cum_oi_change: cum, oqp: p[4], iv: p[5] };
    });
    return { month, strike: Number(strike), type, series, trading_days: series.length, net_oi_change: cum, max_volume: maxVol };
  }

  function bindDynamicEvents() {
    if ($("btn-toggle-selector")) $("btn-toggle-selector").addEventListener("click", () => { STATE.showSelectorPanel = !STATE.showSelectorPanel; renderActiveTab(); });
    document.querySelectorAll("[data-sel-dir]").forEach((btn) => btn.addEventListener("click", () => { STATE.selectorDirection = btn.dataset.selDir; renderActiveTab(); }));
    document.querySelectorAll("[data-sel-side]").forEach((btn) => btn.addEventListener("click", () => { STATE.selectorSide = btn.dataset.selSide; renderActiveTab(); }));
    document.querySelectorAll("[data-selector-inspect]").forEach((btn) => btn.addEventListener("click", () => {
      const val = btn.dataset.selectorInspect;
      const sep = val.indexOf("|");
      if (sep > 0) {
        STATE.activeStrategy = val.slice(0, sep);
        STATE.selectedSpreadId = val.slice(sep + 1);
        renderActiveTab();
      }
    }));
    if ($("btn-apply-iv-ref")) $("btn-apply-iv-ref").addEventListener("click", () => {
      const lo = $("ctrl-iv-low") ? $("ctrl-iv-low").value.trim() : "";
      const hi = $("ctrl-iv-high") ? $("ctrl-iv-high").value.trim() : "";
      if ((lo && !hi) || (!lo && hi)) {
        showToast("請同時填寫 52 週最低與最高 IV%，或兩格留空以使用實測樣本");
        return;
      }
      if (lo && hi && !(Number(hi) > Number(lo) && Number(lo) > 0)) {
        showToast("52 週最高 IV% 必須大於最低 IV% 且皆大於 0");
        return;
      }
      saveManualIvRef(lo, hi);
      showToast(lo ? `已套用自訂 52 週 IV 區間 (${lo}% – ${hi}%)` : "已恢復使用實測歷史 IV 樣本");
      renderAll();
    });
    if ($("btn-clear-iv-ref")) $("btn-clear-iv-ref").addEventListener("click", () => {
      saveManualIvRef("", "");
      showToast("已清除自訂 52 週區間，恢復使用實測歷史 IV 樣本");
      renderAll();
    });

    document.querySelectorAll("[data-pick-strategy]").forEach((btn) => btn.addEventListener("click", () => { STATE.activeStrategy = btn.dataset.pickStrategy; STATE.selectedSpreadId = null; renderActiveTab(); }));
    document.querySelectorAll("[data-select-spread]").forEach((el) => {
      const pick = () => { STATE.selectedSpreadId = el.dataset.selectSpread; renderActiveTab(); };
      el.addEventListener("click", pick);
      el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(); } });
    });
    document.querySelectorAll("[data-goto-ticket]").forEach((btn) => btn.addEventListener("click", (e) => { e.stopPropagation(); STATE.selectedSpreadId = btn.dataset.gotoTicket; switchTab("ticket"); }));
    document.querySelectorAll("[data-quick-preset]").forEach((btn) => btn.addEventListener("click", () => { STATE.preset = btn.dataset.quickPreset; $("ctrl-preset").value = STATE.preset; renderAll(); }));
    document.querySelectorAll("[data-jump-tab]").forEach((btn) => btn.addEventListener("click", () => switchTab(btn.dataset.jumpTab)));
    if ($("btn-toggle-card-mode")) $("btn-toggle-card-mode").addEventListener("click", () => { STATE.mobileCardMode = !STATE.mobileCardMode; renderActiveTab(); });

    ["uoa-month", "uoa-type", "uoa-mult", "uoa-vol"].forEach((id) => {
      const el = $(id);
      if (el) el.addEventListener("change", () => {
        STATE.uoaMonth = $("uoa-month").value; STATE.uoaType = $("uoa-type").value;
        STATE.uoaMinMult = Number($("uoa-mult").value); STATE.uoaMinVol = Number($("uoa-vol").value);
        renderActiveTab();
      });
    });

    document.querySelectorAll("[data-uoa-pick]").forEach((el) => {
      const pick = async () => {
        const key = el.dataset.uoaPick;
        const [month, strike, type] = key.split("|");
        STATE.selectedUoaContract = key;
        try {
          STATE.uoaHistoryCache = await loadContractHistory(month, strike, type);
          renderActiveTab();
        } catch (err) { showToast("讀取歷史追蹤失敗：" + err.message); }
      };
      el.addEventListener("click", pick);
      el.addEventListener("keydown", (e) => { if (e.key === "Enter") pick(); });
    });

    document.querySelectorAll("[data-oi-month]").forEach((btn) => btn.addEventListener("click", () => { STATE.oiMonth = btn.dataset.oiMonth; renderActiveTab(); }));
    if ($("btn-toggle-oi-b")) $("btn-toggle-oi-b").addEventListener("click", () => { STATE.showOiLayerB = !STATE.showOiLayerB; renderActiveTab(); });
    if ($("btn-copy-ticket")) $("btn-copy-ticket").addEventListener("click", () => copyText(STATE._lastTicketText || "", "已複製純文字執行指令單"));
    if ($("btn-toggle-report-b")) $("btn-toggle-report-b").addEventListener("click", () => { STATE.showReportLayerB = !STATE.showReportLayerB; renderActiveTab(); });
    if ($("btn-toggle-raw-md")) $("btn-toggle-raw-md").addEventListener("click", () => { STATE.showRawMarkdown = !STATE.showRawMarkdown; renderActiveTab(); });
    if ($("btn-copy-report")) $("btn-copy-report").addEventListener("click", () => copyText(STATE._lastReportMd || "", "已複製標準 Markdown 盤後報告"));
  }

  function bindStaticEvents() {
    document.querySelectorAll(".tab-btn").forEach((btn) => btn.addEventListener("click", () => switchTab(btn.dataset.tab)));
    $("date-replay-select").addEventListener("change", (e) => { if (e.target.value) loadDatesAndSnapshot(e.target.value); });
    $("btn-sync-hkex").addEventListener("click", () => triggerSyncOrReload());

    $("ctrl-preset").addEventListener("change", (e) => { STATE.preset = e.target.value; renderAll(); });
    $("ctrl-month").addEventListener("change", (e) => { STATE.selectedMonth = e.target.value; STATE.selectedSpreadId = null; renderAll(); });
    $("ctrl-multiplier").addEventListener("change", (e) => { STATE.multiplier = Number(e.target.value); renderAll(); });
    $("ctrl-max-width").addEventListener("change", (e) => { STATE.maxWidth = Number(e.target.value); renderAll(); });
    $("ctrl-slippage").addEventListener("input", (e) => { STATE.slippage = Math.max(0, Number(e.target.value) || 0); renderAll(); });
    $("ctrl-capital").addEventListener("input", (e) => { STATE.capital = Math.max(0, Number(e.target.value) || 0); renderAll(); });
    $("ctrl-risk-pct").addEventListener("input", (e) => { STATE.riskPct = Math.max(0, Number(e.target.value) || 0); renderAll(); });

    $("ctrl-spot-slider").addEventListener("input", (e) => { STATE.spotOffset = Number(e.target.value) || 0; renderAll(); });
    $("btn-reset-spot").addEventListener("click", () => { STATE.spotOffset = 0; $("ctrl-spot-slider").value = "0"; renderAll(); });

    $("ctrl-shift").addEventListener("input", (e) => { STATE.shift = Number(e.target.value) || 0; renderAll(); });
    $("ctrl-iv-adj").addEventListener("change", (e) => { STATE.ivAdjPp = Number(e.target.value) || 0; renderAll(); });
    $("btn-reset-scenario").addEventListener("click", () => { STATE.shift = 0; STATE.ivAdjPp = 0; $("ctrl-shift").value = "0"; $("ctrl-iv-adj").value = "0"; renderAll(); });

    // Upload Modal
    const upModal = $("upload-modal");
    $("btn-open-upload").addEventListener("click", () => { $("import-result-box").innerHTML = ""; upModal.classList.add("open"); });
    $("btn-close-upload").addEventListener("click", () => upModal.classList.remove("open"));
    upModal.addEventListener("click", (e) => { if (e.target === upModal) upModal.classList.remove("open"); });

    document.querySelectorAll("[data-import-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll("[data-import-mode]").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        const isRaw = btn.dataset.importMode === "hkexraw";
        $("import-csvjson-pane").style.display = isRaw ? "none" : "block";
        $("import-hkexraw-pane").style.display = isRaw ? "block" : "none";
      });
    });

    $("file-upload-input").addEventListener("change", (e) => {
      const f = e.target.files[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => { $("csvjson-textarea").value = reader.result || ""; };
      reader.readAsText(f, "utf-8");
    });

    $("btn-clear-local-uploads").addEventListener("click", async () => {
      localStorage.removeItem(LOCAL_UPLOAD_KEY);
      showToast("已清除瀏覽器暫存上傳數據");
      await loadDatesAndSnapshot();
    });

    $("btn-submit-csvjson").addEventListener("click", async () => {
      const box = $("import-result-box");
      box.innerHTML = `<div class="alert alert-accent">正在驗證並匯入 CSV / JSON…</div>`;
      try {
        const res = STATE.runtimeMode === "local_server"
          ? await apiFetch("/api/upload", { method: "POST", body: JSON.stringify({ content: $("csvjson-textarea").value, format: "auto" }) })
          : browserImportCsvOrJson($("csvjson-textarea").value);
        box.innerHTML = `<div class="alert alert-call"><strong>匯入成功（校驗報告）</strong><br/>格式：${res.format.toUpperCase()}｜日期：${res.saved_dates.join(", ")}｜有效行：${res.valid_rows}｜重複：${res.duplicates}｜忽略缺格：${res.invalid_rows}<br/>月份：${res.months_found.join(", ")}</div>`;
        showToast(`已成功匯入 ${res.valid_rows} 行合約`);
        await loadDatesAndSnapshot(res.saved_dates[0]);
      } catch (err) {
        box.innerHTML = `<div class="alert alert-put"><strong>匯入失敗：</strong>${err.message}</div>`;
      }
    });

    $("btn-submit-hkexraw").addEventListener("click", async () => {
      const box = $("import-result-box");
      box.innerHTML = `<div class="alert alert-accent">正在解析 HKEX 每日市場報告原文…</div>`;
      try {
        const res = STATE.runtimeMode === "local_server"
          ? await apiFetch("/api/paste-hkex", { method: "POST", body: JSON.stringify({ raw_text: $("hkex-raw-textarea").value, date: $("hkex-raw-date").value || null }) })
          : browserImportRawHkex($("hkex-raw-textarea").value, $("hkex-raw-date").value || null);
        box.innerHTML = `<div class="alert alert-call"><strong>HKEX 原文匯入成功（校驗報告）</strong><br/>日期：${res.saved_dates[0]}｜即月 ${res.spot_month}／下月 ${res.next_month||"無"}｜推算現價 ${Q.fmtInt(res.implied_spot)}<br/>有效行：${res.valid_rows}｜重複：${res.duplicates}｜異常行：${res.invalid_rows}｜狀態：${res.report_status}</div>`;
        showToast(`已解析並匯入 ${res.saved_dates[0]} HKEX 報告`);
        await loadDatesAndSnapshot(res.saved_dates[0]);
      } catch (err) {
        box.innerHTML = `<div class="alert alert-put"><strong>解析失敗：</strong>${err.message}</div>`;
      }
    });

    // GitHub Settings Modal
    const ghModal = $("gh-modal");
    $("btn-open-gh-settings").addEventListener("click", () => {
      syncGhModalFields();
      $("gh-dispatch-status").innerHTML = "";
      ghModal.classList.add("open");
    });
    $("btn-close-gh").addEventListener("click", () => ghModal.classList.remove("open"));
    ghModal.addEventListener("click", (e) => { if (e.target === ghModal) ghModal.classList.remove("open"); });

    $("btn-save-gh-cfg").addEventListener("click", () => {
      saveGhCfg({
        owner: $("gh-owner").value.trim(),
        repo: $("gh-repo").value.trim(),
        token: $("gh-token").value.trim(),
      });
      showToast("已儲存 GitHub 設定於本機瀏覽器");
    });
    $("btn-dispatch-gh-normal").addEventListener("click", () => {
      saveGhCfg({ owner: $("gh-owner").value.trim(), repo: $("gh-repo").value.trim(), token: $("gh-token").value.trim() });
      dispatchGitHubWorkflow(false);
    });
    $("btn-dispatch-gh-backfill").addEventListener("click", () => {
      saveGhCfg({ owner: $("gh-owner").value.trim(), repo: $("gh-repo").value.trim(), token: $("gh-token").value.trim() });
      dispatchGitHubWorkflow(true);
    });

    // Keyboard shortcuts
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { upModal.classList.remove("open"); ghModal.classList.remove("open"); return; }
      if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)) return;
      const map = { "1": "scanner", "2": "compare", "3": "uoa", "4": "oi", "5": "ticket", "6": "report" };
      if (map[e.key]) switchTab(map[e.key]);
    });
  }

  // Boot
  (async function boot() {
    loadManualIvRef();
    bindStaticEvents();
    await detectRuntimeMode();
    await loadDatesAndSnapshot();
  })();
})();
