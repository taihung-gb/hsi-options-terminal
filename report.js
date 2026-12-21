/**
 * Deterministic Post-Market Report Generator (Tab 6) & Order Ticket Formatter (Tab 5).
 * Strictly zero LLM-invented numbers; 100% derived from loaded HKEX snapshot data.
 * CRITICAL (Section 2.6): Report ALWAYS uses Put-Call Parity implied spot, never slider override.
 */

window.HSIReport = (function () {
  "use strict";
  const Q = window.HSIQuant;

  function formatWallLine(label, wall, spot) {
    if (!wall) return `- **${label}**：未能核實（搜尋範圍內無有效合約）`;
    const dist = wall.strike - spot;
    return `- **${label}**：${Q.fmtInt(wall.strike)}（OI ${Q.fmtInt(wall.oi)} 張，增減 ${Q.fmtSigned(wall.oi_change)} 張，距現價 ${Q.fmtSigned(dist)} 點）`;
  }

  function buildPostMarketReport(snapshot, uoaData, state, includeLayerB = true, ivRankInfo = null) {
    if (!snapshot || !snapshot.contracts || !snapshot.contracts.length) {
      return { markdown: "尚無已載入數據，未能生成盤後報告。", html: "<p>尚無已載入數據，未能生成盤後報告。</p>" };
    }

    // FIXED: Always use parity implied_spot (never slider override)
    const paritySpot = Number(snapshot.implied_spot);
    const spotMonth = snapshot.spot_month;
    const nextMonth = snapshot.next_month;
    const dateStr = snapshot.date;
    const spotMethodLabel =
      snapshot.spot_method === "active_strike"
        ? "無Parity對·以即月成交最活躍行權價作參考（非即時現貨價）"
        : "推算現價·Put-Call Parity（即月|C−P|最小7格中位數、非即時現貨價）";

    const spotWalls = Q.computeOiWalls(snapshot.contracts, spotMonth, paritySpot);
    const nextWalls = nextMonth ? Q.computeOiWalls(snapshot.contracts, nextMonth, paritySpot) : null;

    const spotEm = Q.computeExpectedMove(snapshot.contracts, spotMonth, paritySpot, dateStr);
    const nextEm = nextMonth ? Q.computeExpectedMove(snapshot.contracts, nextMonth, paritySpot, dateStr) : null;

    const preset = Q.PRESETS[state.preset] || Q.PRESETS.balanced;
    const presetDesc = `${preset.label}｜闊度上限 ${state.maxWidth} 點｜滑點 ${state.slippage} 點｜情景偏移 ${Q.fmtSigned(state.shift)} 點／IV ${Q.fmtSigned(state.ivAdjPp)}pp`;

    // Section 2: UOA True New Openings Top 5 (ONLY oi_change >= +50, has hist_avg_vol, sorted by multiple desc)
    const uoaRows = (uoaData && uoaData.rows) || [];
    const trueOpenTop5 = uoaRows
      .filter((r) => r.oi_change >= 50 && r.multiple !== null && r.multiple !== undefined)
      .sort((a, b) => b.multiple - a.multiple || b.oi_change - a.oi_change)
      .slice(0, 5);

    const lines = [];
    lines.push(`# HKEX 恒指期權盤後量化分析報告（${dateStr}）`);
    lines.push("");
    lines.push(`- **數據日期**：${dateStr}`);
    lines.push(`- **數據來源**：${snapshot.source === "hkex" ? "HKEX 每日市場報告 (hsioYYMMDD.htm)" : "手動匯入 (upload)"}（更新時間：${snapshot.fetched_at}）`);
    lines.push(`- **即月／下月**：${spotMonth}${nextMonth ? " ／ " + nextMonth : " ／ 未能核實"}`);
    lines.push(`- **推算現價口徑**：${Q.fmtInt(paritySpot)}（${spotMethodLabel}；盤後報告固定採用 Parity 推算值，不受介面滑桿覆寫影響）`);
    lines.push(`- **期權價格口徑**：HKEX 盤後結算價 O.Q.P.，非可成交即時買賣盤價`);
    lines.push(`- **期權牆搜尋範圍**：現價 ±1,200 點（含貼價 100 點重疊：Call 阻力 [現價-100, 現價+1,200]、Put 支撐 [現價-1,200, 現價+100]）`);
    lines.push(`- **掃描預設參數**：${presetDesc}`);
    lines.push("");

    // --- Section 1 ---
    lines.push(`## 一、市場核心定錨`);
    lines.push(`- **推算現價**：**${Q.fmtInt(paritySpot)}**（${spotMethodLabel}）`);
    lines.push(`- **搜尋範圍**：${Q.fmtInt(paritySpot - 1200)} 至 ${Q.fmtInt(paritySpot + 1200)}（貼價重疊區 ${Q.fmtInt(paritySpot - 100)} 至 ${Q.fmtInt(paritySpot + 100)}）`);
    lines.push(formatWallLine(`即月 (${spotMonth}) Call 最大阻力牆`, spotWalls.callWall, paritySpot));
    lines.push(formatWallLine(`即月 (${spotMonth}) Put 最大支撐牆`, spotWalls.putWall, paritySpot));
    if (nextWalls) {
      lines.push(formatWallLine(`下月 (${nextMonth}) Call 最大阻力牆`, nextWalls.callWall, paritySpot));
      lines.push(formatWallLine(`下月 (${nextMonth}) Put 最大支撐牆`, nextWalls.putWall, paritySpot));
    } else {
      lines.push(`- **下月期權牆**：未能核實（數據中缺少下月合約）`);
    }
    if (spotWalls.itmPutHeavy) {
      const p = spotWalls.itmPutHeavy;
      lines.push(`- **⚠️ 即月價內 Put 重倉警示**：${Q.fmtInt(p.strike)} Put（OI ${Q.fmtInt(p.oi)} 張，增減 ${Q.fmtSigned(p.oi_change)} 張，高於現價 ${Q.fmtSigned(p.strike - paritySpot)} 點）——屬價內合約，結構上常見於對沖盤或高位獲利盤，**不可誤報為下方支撐**。`);
    } else {
      lines.push(`- **即月價內 Put 重倉警示**：搜尋範圍 (現價+100, 現價+1,200] 內無價內 Put 持倉。`);
    }
    lines.push("");

    // --- Section 2 ---
    lines.push(`## 二、大戶真開倉異動 Top 5（僅列 OI 增減 ≥ +50 張，按異動倍數排序）`);
    if (!uoaData || uoaData.prior_days_count === 0) {
      lines.push(`- **未能核實**：資料庫目前缺乏 ${dateStr} 之前的歷史交易日紀錄，無法計算歷史均量與異動倍數（請先執行 20 日回填或匯入多日快照）。`);
    } else if (!trueOpenTop5.length) {
      lines.push(`- 當日無同時滿足「有歷史均量樣本」及「OI 增減 ≥ +50 張」之合約。`);
    } else {
      trueOpenTop5.forEach((r, idx) => {
        const cls = Q.classifyUoaRow(r);
        const mTag = r.is_spot_month ? "即月" : r.is_next_month ? "下月" : "遠月";
        const posDesc =
          r.type === "C"
            ? r.strike >= paritySpot
              ? "Call 上方部署"
              : "價內 Call 部署"
            : r.strike <= paritySpot
              ? "Put 下方部署"
              : "價內 Put 部署（對沖／高位盤，勿誤當下方支撐）";
        const ivStr =
          r.iv_change === null || r.iv_change === undefined
            ? `IV ${Q.fmtNum(r.iv, 1)}%（變化：未能核實，缺前一日數據）`
            : `IV ${Q.fmtNum(r.iv, 1)}%（變化 ${Q.fmtSigned(r.iv_change, 1)}pp；${cls.ivDesc}）`;
        lines.push(
          `${idx + 1}. **${r.month} ${Q.fmtInt(r.strike)} ${r.type}（${mTag}）**：成交 ${Q.fmtInt(r.volume)} 張 ／ 歷史均量 ${Q.fmtNum(r.hist_avg_vol, 1)} 張（樣本 ${r.sample_days} 日）／ 異動倍數 **${Q.fmtMult(r.multiple)}**｜OI 淨增 **${Q.fmtSigned(r.oi_change)}** 張（總 OI ${Q.fmtInt(r.oi)} 張）｜${ivStr}｜客觀結構含義：屬${posDesc}，${cls.ivDesc}（盤後數據不可斷言單一莊家意圖，須配合後續收市價與 OI 續增驗證）。`
        );
      });
    }
    lines.push("");

    // --- Section 3 ---
    lines.push(`## 三、多空結構與劇本（即月 ${spotMonth}）`);
    lines.push(`- **上方 1,000 點 Call 厚度（含貼價 [現價-100, 現價+1,000]）**：${Q.fmtInt(spotWalls.callAbove1000)} 張`);
    lines.push(`- **下方 1,000 點 Put 防守（含貼價 [現價-1,000, 現價+100]）**：${Q.fmtInt(spotWalls.putBelow1000)} 張`);
    lines.push(`- **下方防守佔比**：${spotWalls.belowDefensePct !== null ? Q.fmtPct(spotWalls.belowDefensePct, false) : "未能核實"}`);
    lines.push(`- **向上確認位（Call 阻力牆）**：${spotWalls.callWall ? Q.fmtInt(spotWalls.callWall.strike) + "（OI " + Q.fmtInt(spotWalls.callWall.oi) + " 張）" : "未能核實"}`);
    lines.push(`- **向下確認位（Put 支撐牆）**：${spotWalls.putWall ? Q.fmtInt(spotWalls.putWall.strike) + "（OI " + Q.fmtInt(spotWalls.putWall.oi) + " 張）" : "未能核實"}`);
    lines.push(`- **劇本失效位**：${spotWalls.invalidationWall ? Q.fmtInt(spotWalls.invalidationWall.strike) : "未能核實"} —— ${spotWalls.invalidationExplain}`);
    lines.push("");

    // --- Section 4 ---
    lines.push(`## 四、即月 vs 下月結構`);
    const spotMaxStr = spotWalls.maxSingleOiContract
      ? `${Q.fmtInt(spotWalls.maxSingleOiContract.strike)} ${spotWalls.maxSingleOiContract.type}（${Q.fmtInt(spotWalls.maxSingleOiContract.oi)} 張）`
      : "未能核實";
    lines.push(`- **即月 (${spotMonth})**：總 OI ${Q.fmtInt(spotWalls.totalOi)} 張｜總成交 ${Q.fmtInt(spotWalls.totalVol)} 張｜單格最大 OI ${spotMaxStr}`);
    if (nextWalls) {
      const combOi = spotWalls.totalOi + nextWalls.totalOi;
      const combVol = spotWalls.totalVol + nextWalls.totalVol;
      const nextOiShare = combOi > 0 ? (nextWalls.totalOi / combOi) * 100 : null;
      const nextVolShare = combVol > 0 ? (nextWalls.totalVol / combVol) * 100 : null;
      const nextMaxOi = nextWalls.maxSingleOiContract ? nextWalls.maxSingleOiContract.oi : 0;
      const nextMaxStr = nextWalls.maxSingleOiContract
        ? `${Q.fmtInt(nextWalls.maxSingleOiContract.strike)} ${nextWalls.maxSingleOiContract.type}（${Q.fmtInt(nextMaxOi)} 張）`
        : "未能核實";
      const rolloverJudge =
        nextMaxOi >= 2000
          ? `下月單格最大 OI 達 ${Q.fmtInt(nextMaxOi)} 張（≥ 2,000 張），**已進入轉倉期**，下月牆位具參考意義`
          : `下月單格最大 OI 僅 ${Q.fmtInt(nextMaxOi)} 張（< 2,000 張），**流動性有限，避免過度解讀**`;
      lines.push(`- **下月 (${nextMonth})**：總 OI ${Q.fmtInt(nextWalls.totalOi)} 張（佔兩月 ${Q.fmtPct(nextOiShare, false)}）｜總成交 ${Q.fmtInt(nextWalls.totalVol)} 張（佔兩月 ${Q.fmtPct(nextVolShare, false)}）｜單格最大 OI ${nextMaxStr}`);
      lines.push(`- **轉倉判斷**：${rolloverJudge}。`);
    } else {
      lines.push(`- **下月結構與轉倉判斷**：未能核實（數據缺少下月合約）。`);
    }
    lines.push("");

    // --- Section 5 ---
    lines.push(`## 五、數據紀律聲明`);
    lines.push(`1. 本報告全部數據均直接由實際載入之 HKEX 盤後報告或手動匯入檔案運算得出，不含任何估算填補或假數據。`);
    lines.push(`2. 期權價格為 HKEX 盤後結算價（O.Q.P.），非即時可成交買賣盤價（Bid/Ask）；推算現價來自 Put-Call Parity 估算，非即時恒指現貨價。`);
    lines.push(`3. 所有 POP、EV 與期望波幅均基於 Black-Scholes 對數常態模型與估算到期日（未計香港公眾假期），屬模型理論推算，不代表實際盈利保證。`);
    lines.push(`4. 盤後成交量與未平倉合約（OI）變化無法直接證實大戶或發行商單邊方向意圖，僅反映倉位結構與可能性。本終端只供量化研究用途，不構成任何投資建議。`);

    // --- Layer B Enhanced Appendix (clearly separated & toggleable) ---
    if (includeLayerB) {
      lines.push("");
      lines.push(`---`);
      lines.push(`## 【B層增強版】附錄（獨立標註，不影響上方A層任何數字）`);

      // B1. ATM IV, DTE, 1SD
      lines.push(`### 【增強版】1. 即月／下月期望波幅與到期估算`);
      lines.push(
        `- **即月 (${spotMonth})**：貼價 IV ${spotEm.atmIv !== null ? Q.fmtNum(spotEm.atmIv, 1) + "%" : "未能核實"}｜估算到期日 ${spotEm.expiryDateStr}（僅避週末，未計公眾假期）｜DTE ${spotEm.dte} 日｜1SD ${spotEm.sd1 !== null ? Q.fmtInt(spotEm.sd1) + " 點" : "未能核實"}`
      );
      if (nextEm) {
        lines.push(
          `- **下月 (${nextMonth})**：貼價 IV ${nextEm.atmIv !== null ? Q.fmtNum(nextEm.atmIv, 1) + "%" : "未能核實"}｜估算到期日 ${nextEm.expiryDateStr}（僅避週末，未計公眾假期）｜DTE ${nextEm.dte} 日｜1SD ${nextEm.sd1 !== null ? Q.fmtInt(nextEm.sd1) + " 點" : "未能核實"}`
        );
      }

      // B2. ITM Put & ITM Call Top 3
      lines.push(`### 【增強版】2. 即月價內重倉 Top 3（±1,200 範圍）`);
      const fmtTop3 = (arr) =>
        arr.length
          ? arr.map((c) => `${Q.fmtInt(c.strike)} (OI ${Q.fmtInt(c.oi)}, ${Q.fmtSigned(c.oi_change)})`).join("；")
          : "無";
      lines.push(`- **價內 Put 重倉 Top 3** (現價+100, 現價+1,200]：${fmtTop3(spotWalls.itmPutTop3)}`);
      lines.push(`- **價內 Call 重倉 Top 3** [現價-1,200, 現價-100)：${fmtTop3(spotWalls.itmCallTop3)}`);

      // B3. 4-strategy #1 summary (computed at Parity spot with current preset/width/slippage/scenario)
      const scanMonth = state.selectedMonth === "next" && nextMonth ? nextMonth : spotMonth;
      const scanRes = Q.scanSpreads(snapshot.contracts, scanMonth, paritySpot, dateStr, {
        preset: state.preset,
        maxWidth: state.maxWidth,
        slippage: state.slippage,
        multiplier: state.multiplier,
        shift: state.shift,
        ivAdjPp: state.ivAdjPp,
      });
      const leaders = ["debit_call", "debit_put", "credit_put", "credit_call"]
        .map((k) => scanRes.strategies[k].filtered[0])
        .filter(Boolean);

      lines.push(`### 【增強版】3. 四策略第 1 名摘要（月份：${scanMonth}｜${presetDesc}）`);
      ["debit_call", "debit_put", "credit_put", "credit_call"].forEach((k) => {
        const meta = Q.STRATEGY_META[k];
        const top = scanRes.strategies[k].filtered[0];
        if (!top) {
          lines.push(`- **${meta.name}**：當前預設門檻下無符合組合（全範圍 ${scanRes.strategies[k].allCount} 組）`);
        } else {
          const deep = Q.computeDeepEv(top, paritySpot, scanRes.expectedMove.T, state.shift, state.ivAdjPp, state.multiplier);
          const rob = Q.computeRobustness(top, leaders, paritySpot, scanRes.expectedMove.T, state.shift, state.ivAdjPp);
          const bePopStr = `打和POP ${Q.fmtPct(top.breakevenPop)}（邊際 ${Q.fmtSigned((deep.scenPop - top.breakevenPop) * 100, 1)}pp）`;
          const tp50Str = !top.isBuyer && top.takeProfit50Pts !== null ? `｜50%止盈平倉價 ${Q.fmtNum(top.takeProfit50Pts, 1)}點` : "";
          lines.push(
            `- **${meta.name}**（篩選 ${scanRes.strategies[k].filtered.length}/${scanRes.strategies[k].allCount}）：${Q.describeSpreadLabel(top)}（闊 ${top.width}）｜淨價 ${Q.fmtNum(top.net, 1)}｜風險 ${Q.fmtNum(top.maxRisk, 1)}／盈 ${Q.fmtNum(top.maxProfit, 1)}（R/R ${Q.fmtNum(top.rr, 2)}）｜POP ${Q.fmtPct(top.pop)}／${bePopStr}｜性價比 ${Q.fmtValue(top.adjValue)}｜EV ${Q.fmtSigned(deep.evPts, 1)}點（${Q.fmtSignedPct(deep.evRiskPct)}）｜穩健性 ${rob.badge}${tp50Str}`
          );
        }
      });

      // B4. Bull/Bear Score -100..+100 alongside A-layer ±1,000 Defense Share
      lines.push(`### 【增強版】4. 多空評分（公開公式，與A層口徑並列）`);
      lines.push(
        `- **B層多空評分（±1,200 範圍）**：${spotWalls.bBullBearScore !== null ? Q.fmtSigned(spotWalls.bBullBearScore, 1) : "未能核實"}（範圍 -100 至 +100；公開公式：(Put總OI ${Q.fmtInt(spotWalls.putTotal1200)} − Call總OI ${Q.fmtInt(spotWalls.callTotal1200)}) ÷ (Put總OI + Call總OI) × 100）`
      );
      lines.push(
        `- **A層對照口徑（±1,000 含貼價防守佔比）**：${spotWalls.belowDefensePct !== null ? Q.fmtPct(spotWalls.belowDefensePct, false) : "未能核實"}（Put ${Q.fmtInt(spotWalls.putBelow1000)} ÷ (Put + Call ${Q.fmtInt(spotWalls.callAbove1000)})）`
      );

      // B5. Unverifiable Checklist & Report Status
      lines.push(`### 【增強版】5. 未能核實清單與報告狀態`);
      lines.push(`- **報告狀態（初步／最終）**：${snapshot.report_status || "未能核實"}`);
      lines.push(
        `- **Parity 口徑對照**：7格中位數 ${Q.fmtInt(paritySpot)} vs ATM 單格 ${snapshot.atm_parity_spot ? Q.fmtInt(snapshot.atm_parity_spot) + "（差 " + Q.fmtSigned(snapshot.atm_parity_spot - paritySpot) + " 點）" : "未能核實"}`
      );
      lines.push(`- **歷史樣本日數**：選取日期前已存 ${uoaData ? uoaData.prior_days_count : 0} 個交易日${uoaData && uoaData.prior_days_count < 19 ? "（樣本受限，未滿20日完整視窗）" : ""}`);
      lines.push(`- **前一日 IV 對照**：${uoaData && uoaData.prev_date ? "可對照前一日 " + uoaData.prev_date : "未能核實（缺前一日快照）"}`);
      lines.push(`- **即時 Bid/Ask 買賣差價**：未能核實（HKEX 盤後報告僅含 O.Q.P. 結算價）`);
      lines.push(`- **到期日口徑**：估算值（最後營業日前一個營業日，未扣香港公眾假期）`);

      // B6. IV Rank & Buyer/Seller Selector Summary
      lines.push(`### 【增強版】6. IV Rank 與買方／賣方決策選擇器（月份：${scanMonth}）`);
      if (ivRankInfo) {
        const rangeTag =
          ivRankInfo.sourceMode === "manual_52w"
            ? `自訂 52 週區間 ${Q.fmtNum(ivRankInfo.lowIv, 1)}%–${Q.fmtNum(ivRankInfo.highIv, 1)}%`
            : `實測 ${ivRankInfo.sampleDays} 日區間 ${ivRankInfo.lowIv !== null ? Q.fmtNum(ivRankInfo.lowIv, 1) + "%–" + Q.fmtNum(ivRankInfo.highIv, 1) + "%" : "未能核實"}${ivRankInfo.isFullYear ? "（滿年期樣本）" : "（未滿 1 年，隨每日累積擴充）"}`;
        const rankStr = ivRankInfo.ivRank !== null ? `${Q.fmtNum(ivRankInfo.ivRank, 1)}%` : "未能核實";
        const pctStr = ivRankInfo.ivPercentile !== null ? `${Q.fmtNum(ivRankInfo.ivPercentile, 1)}%` : "未能核實";
        lines.push(`- **ATM IV ／ IV Rank ／ IV Percentile**：${ivRankInfo.currentIv !== null ? Q.fmtNum(ivRankInfo.currentIv, 1) + "%" : "未能核實"} ／ **${rankStr}** ／ ${pctStr}（${rangeTag}）`);
        lines.push(`- **IV 買賣方偏好**：${ivRankInfo.sideLabel}`);
      } else {
        lines.push(`- **IV Rank**：未能核實（尚未累積足夠歷史 IV 樣本）`);
      }
      const selRes = Q.evaluateSelector(scanRes, paritySpot, ivRankInfo, {
        direction: state.selectorDirection || "neutral",
        sideOverride: state.selectorSide || "auto",
        shift: state.shift,
        ivAdjPp: state.ivAdjPp,
        multiplier: state.multiplier,
      });
      lines.push(`- **選擇器設定與結論**：方向 **${selRes.directionLabel}** × 模式 **${selRes.sideModeLabel}** → ${selRes.verdictTitle}`);
      if (selRes.passed.length) {
        const p0 = selRes.passed[0];
        lines.push(
          `- **雙重把關首選（情景POP ≥ 打和POP 且 EV > 0）**：${p0.meta.name} ${Q.describeSpreadLabel(p0.spread)}｜情景 POP ${Q.fmtPct(p0.deep.scenPop)} vs 打和 POP ${Q.fmtPct(p0.spread.breakevenPop)}（邊際 ${Q.fmtSigned(p0.scenPopEdge * 100, 1)}pp）｜EV ${Q.fmtSigned(p0.deep.evPts, 1)}點（${Q.fmtSignedPct(p0.deep.evRiskPct)}）｜穩健性 ${p0.rob.badge}`
        );
      } else {
        lines.push(`- **雙重把關結果**：${selRes.verdictReason}`);
      }
    }

    const markdown = lines.join("\n");
    const html = renderSimpleMarkdown(markdown);
    return { markdown, html };
  }

  function renderSimpleMarkdown(md) {
    const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
    const lines = md.split("\n");
    const out = [];
    let inUl = false;
    let inOl = false;

    const closeLists = () => {
      if (inUl) { out.push("</ul>"); inUl = false; }
      if (inOl) { out.push("</ol>"); inOl = false; }
    };

    for (const raw of lines) {
      const line = raw.trim();
      if (!line) {
        closeLists();
        continue;
      }
      if (line === "---") {
        closeLists();
        out.push("<hr style='border:0;border-top:1px solid #334155;margin:14px 0;'/>");
      } else if (line.startsWith("# ")) {
        closeLists();
        out.push(`<h2 style="margin-top:0;font-size:16px;">${inline(line.slice(2))}</h2>`);
      } else if (line.startsWith("## ")) {
        closeLists();
        out.push(`<h3 style="font-size:14px;color:#38bdf8;">${inline(line.slice(3))}</h3>`);
      } else if (line.startsWith("### ")) {
        closeLists();
        out.push(`<h4 style="font-size:13px;color:#d8b4fe;margin:10px 0 4px;">${inline(line.slice(4))}</h4>`);
      } else if (line.startsWith("- ")) {
        if (inOl) { out.push("</ol>"); inOl = false; }
        if (!inUl) { out.push("<ul>"); inUl = true; }
        out.push(`<li>${inline(line.slice(2))}</li>`);
      } else if (/^\d+\.\s+/.test(line)) {
        if (inUl) { out.push("</ul>"); inUl = false; }
        if (!inOl) { out.push("<ol>"); inOl = true; }
        out.push(`<li>${inline(line.replace(/^\d+\.\s+/, ""))}</li>`);
      } else {
        closeLists();
        out.push(`<p>${inline(line)}</p>`);
      }
    }
    closeLists();
    return out.join("\n");
  }

  function buildOrderTicketText(spread, deep, state, snapshot, invalidationInfo) {
    const meta = Q.STRATEGY_META[spread.strategy];
    const preset = Q.PRESETS[state.preset] || Q.PRESETS.balanced;
    const riskBudget = state.capital * (state.riskPct / 100);
    const riskPerSetHkd = spread.maxRisk * state.multiplier;
    const qty = Math.floor(riskBudget / riskPerSetHkd);
    const totalRisk = qty * riskPerSetHkd;
    const totalProfit = qty * spread.maxProfit * state.multiplier;
    const productName = state.multiplier === 50 ? "大恒指 HSI ($50/點)" : "小恒指 MHI ($10/點)";

    const limitLine = spread.isBuyer
      ? `限價組合單：淨付出 ≤ ${Q.fmtNum(spread.net, 1)} 點（理論價 ${Q.fmtNum(spread.theo, 1)} + 滑點 ${state.slippage}）`
      : `限價組合單：淨收金 ≥ ${Q.fmtNum(spread.net, 1)} 點（理論價 ${Q.fmtNum(spread.theo, 1)} − 滑點 ${state.slippage}）`;

    const tpLine = spread.isBuyer
      ? `GTC 止盈參考：組合價值達成本 3 倍平倉（目標約 ${Q.fmtNum(spread.net * 3, 1)} 點）`
      : `GTC 止盈參考：組合價值跌至淨收金 50% 買回平倉（目標約 ${Q.fmtNum(spread.net * 0.5, 1)} 點）`;

    const distLabel = spread.isBuyer ? "打和需走" : "打和緩衝";
    const sdStr = spread.beDistSd !== null ? ` / ${Q.fmtSigned(spread.beDistSd, 2)}SD` : " / SD未能核實";

    return [
      `========== HSI 期權垂直價差執行指令單 ==========`,
      `數據日期：${snapshot.date}`,
      `策略類型：${meta.name}`,
      `掃描預設：${preset.label}（闊度上限 ${state.maxWidth} 點｜滑點 ${state.slippage} 點）`,
      `交易標的：${productName}`,
      `合約月份：${spread.month}`,
      `組合結構：${Q.describeSpreadLabel(spread)}（闊度 ${spread.width} 點）`,
      `兩腿 O.Q.P.：買入腿 ${Q.fmtInt(spread.longStrike)}${spread.optType} = ${Q.fmtNum(spread.longOqp, 1)}｜沽出腿 ${Q.fmtInt(spread.shortStrike)}${spread.optType} = ${Q.fmtNum(spread.shortOqp, 1)}`,
      limitLine,
      `------------------------------------------------`,
      `賬戶本金：${Q.fmtHKD(state.capital)}｜單筆風險上限：${state.riskPct}%（風險預算 ${Q.fmtHKD(riskBudget)}）`,
      `建議組數：${qty} 組（公式：floor(${Q.fmtHKD(riskBudget)} ÷ ${Q.fmtHKD(riskPerSetHkd)})；組數嚴格以風險上限為準，不採 Kelly）`,
      `每組最大風險：${Q.fmtNum(spread.maxRisk, 1)} 點（${Q.fmtHKD(riskPerSetHkd)}）｜每組最大盈利：${Q.fmtNum(spread.maxProfit, 1)} 點（${Q.fmtHKD(spread.maxProfit * state.multiplier)}）`,
      `總最大風險：${Q.fmtHKD(totalRisk)}｜總最大盈利：${Q.fmtHKD(totalProfit)}`,
      `------------------------------------------------`,
      `打和點：${Q.fmtInt(spread.breakeven)}（${distLabel} ${Q.fmtSigned(spread.beDistPts, 0)} 點${sdStr}）`,
      `POP：${Q.fmtPct(spread.pop)}｜打和所需 POP：${Q.fmtPct(spread.breakevenPop)}（市場邊際 ${Q.fmtSigned(spread.popEdge * 100, 1)}pp／情景邊際 ${Q.fmtSigned((deep.scenPop - spread.breakevenPop) * 100, 1)}pp）｜R/R：${Q.fmtNum(spread.rr, 2)}｜調整後性價比：${Q.fmtValue(spread.adjValue)}`,
      `EV 情景（偏移 ${Q.fmtSigned(state.shift)} 點／IV ${Q.fmtSigned(state.ivAdjPp)}pp）：`,
      `  EV = ${Q.fmtSigned(deep.evPts, 1)} 點（${Q.fmtHKD(deep.evHkd)}）｜EV/風險 = ${Q.fmtSignedPct(deep.evRiskPct)}`,
      `  情景 POP = ${Q.fmtPct(deep.scenPop)}｜全盈 ${Q.fmtPct(deep.fullWinProb)}｜全虧 ${Q.fmtPct(deep.fullLossProb)}`,
      `  贏時平均 ${Q.fmtSigned(deep.avgWin, 1)} 點｜輸時平均 ${Q.fmtSigned(deep.avgLoss, 1)} 點｜模型公平淨價 ${Q.fmtNum(deep.fairNet, 1)} 點`,
      `  EV 打和所需偏移：${deep.requiredShift !== null ? Q.fmtSigned(deep.requiredShift, 0) + " 點" : "±4,000點內無解"}`,
      `  Kelly 參考：全 Kelly ${Q.fmtPct(deep.fullKelly)} ／ 四分一 Kelly ${Q.fmtPct(deep.quarterKelly)}（只供模型參考）`,
      `判讀：${deep.verdict}${deep.warning ? "｜" + deep.warning : ""}`,
      tpLine,
      invalidationInfo ? `【B層增強】劇本失效位參考：${invalidationInfo}` : "",
      `------------------------------------------------`,
      `⚠️ 重要提示：以上價格均為 HKEX 盤後結算價 O.Q.P.，並非即時可成交買賣盤價（Bid/Ask）；落盤前請先核對券商即時報價與買賣差價。本指令單僅供量化研究，不構成投資建議。`,
    ]
      .filter(Boolean)
      .join("\n");
  }

  return {
    buildPostMarketReport,
    buildOrderTicketText,
  };
})();
