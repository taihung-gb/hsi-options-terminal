/**
 * Pure SVG high-density institutional charts for HSI Options Quantitative Terminal.
 * 1. Expiry Payoff Curve (±700 pts around legs)
 * 2. 20-Day UOA Accumulation Tracker (Volume Bars + Cumulative OI Change Line)
 * 3. OI Resistance / Support Distribution (±2,500 pts, Call=Red #f43f5e, Put=Green #10b981, Spot=Dashed)
 */

window.HSICharts = (function () {
  "use strict";
  const Q = window.HSIQuant;

  function renderPayoffChart(spread, spot) {
    if (!spread) return "";
    const minK = Math.min(spread.longStrike, spread.shortStrike);
    const maxK = Math.max(spread.longStrike, spread.shortStrike);
    const xMin = minK - 700;
    const xMax = maxK + 700;

    const yPad = Math.max(40, spread.width * 0.22);
    const yMin = -spread.maxRisk - yPad;
    const yMax = spread.maxProfit + yPad;

    const W = 540, H = 240;
    const m = { t: 22, r: 22, b: 34, l: 54 };
    const pw = W - m.l - m.r;
    const ph = H - m.t - m.b;

    const sx = (x) => m.l + ((x - xMin) / (xMax - xMin)) * pw;
    const sy = (y) => m.t + ((yMax - y) / (yMax - yMin)) * ph;
    const y0 = sy(0);

    const calcPf = (st) => {
      if (spread.strategy === "debit_call") return Math.max(0, st - spread.longStrike) - Math.max(0, st - spread.shortStrike) - spread.net;
      if (spread.strategy === "debit_put") return Math.max(0, spread.longStrike - st) - Math.max(0, spread.shortStrike - st) - spread.net;
      if (spread.strategy === "credit_put") return spread.net - (Math.max(0, spread.shortStrike - st) - Math.max(0, spread.longStrike - st));
      return spread.net - (Math.max(0, st - spread.shortStrike) - Math.max(0, st - spread.longStrike));
    };

    const xs = [xMin, minK, spread.breakeven, maxK, xMax]
      .filter((v) => v >= xMin && v <= xMax)
      .sort((a, b) => a - b);
    const uniqXs = xs.filter((v, idx) => idx === 0 || Math.abs(v - xs[idx - 1]) > 0.1);
    const pts = uniqXs.map((x) => ({ x, y: calcPf(x) }));

    const polyPoints = pts.map((p) => `${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`).join(" ");

    // Build green profit fill & red loss fill polygons
    const posPts = pts.map((p) => `${sx(p.x).toFixed(1)},${sy(Math.max(0, p.y)).toFixed(1)}`);
    posPts.push(`${sx(xMax).toFixed(1)},${y0.toFixed(1)}`, `${sx(xMin).toFixed(1)},${y0.toFixed(1)}`);
    const negPts = pts.map((p) => `${sx(p.x).toFixed(1)},${sy(Math.min(0, p.y)).toFixed(1)}`);
    negPts.push(`${sx(xMax).toFixed(1)},${y0.toFixed(1)}`, `${sx(xMin).toFixed(1)},${y0.toFixed(1)}`);

    const spotClamped = Math.max(xMin, Math.min(xMax, spot));
    const xSpot = sx(spotClamped);
    const xBe = sx(Math.max(xMin, Math.min(xMax, spread.breakeven)));
    const xL = sx(spread.longStrike);
    const xS = sx(spread.shortStrike);

    const altText = `到期盈虧圖：${Q.describeSpreadLabel(spread)}，檢視區間 ${Q.fmtInt(xMin)} 至 ${Q.fmtInt(xMax)}，參考現價 ${Q.fmtInt(spot)}，打和點 ${Q.fmtInt(spread.breakeven)}，最大盈利 +${Q.fmtNum(spread.maxProfit, 1)}點，最大風險 -${Q.fmtNum(spread.maxRisk, 1)}點。`;

    return `
      <div class="chart-box">
        <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${altText}">
          <rect x="${m.l}" y="${m.t}" width="${pw}" height="${ph}" fill="#060c18" stroke="#1e293b"/>
          <line x1="${m.l}" y1="${y0.toFixed(1)}" x2="${W - m.r}" y2="${y0.toFixed(1)}" stroke="#475569" stroke-width="1"/>
          <line x1="${m.l}" y1="${sy(spread.maxProfit).toFixed(1)}" x2="${W - m.r}" y2="${sy(spread.maxProfit).toFixed(1)}" stroke="rgba(16,185,129,0.28)" stroke-dasharray="3 3"/>
          <line x1="${m.l}" y1="${sy(-spread.maxRisk).toFixed(1)}" x2="${W - m.r}" y2="${sy(-spread.maxRisk).toFixed(1)}" stroke="rgba(244,63,94,0.28)" stroke-dasharray="3 3"/>

          <polygon points="${posPts.join(" ")}" fill="rgba(16,185,129,0.16)"/>
          <polygon points="${negPts.join(" ")}" fill="rgba(244,63,94,0.16)"/>
          <polyline points="${polyPoints}" fill="none" stroke="#38bdf8" stroke-width="2.4"/>

          <!-- Strikes -->
          <line x1="${xL.toFixed(1)}" y1="${m.t}" x2="${xL.toFixed(1)}" y2="${H - m.b}" stroke="rgba(148,163,184,0.35)" stroke-dasharray="2 3"/>
          <line x1="${xS.toFixed(1)}" y1="${m.t}" x2="${xS.toFixed(1)}" y2="${H - m.b}" stroke="rgba(148,163,184,0.35)" stroke-dasharray="2 3"/>

          <!-- Spot & Breakeven -->
          <line x1="${xSpot.toFixed(1)}" y1="${m.t}" x2="${xSpot.toFixed(1)}" y2="${H - m.b}" stroke="#f59e0b" stroke-width="1.4" stroke-dasharray="4 3"/>
          <circle cx="${xBe.toFixed(1)}" cy="${y0.toFixed(1)}" r="4.2" fill="#e2e8f0" stroke="#020617" stroke-width="1.5"/>

          <!-- Y Labels -->
          <text x="${m.l - 6}" y="${sy(spread.maxProfit) + 4}" text-anchor="end" fill="#10b981" font-size="10" font-family="monospace">+${Q.fmtInt(spread.maxProfit)}</text>
          <text x="${m.l - 6}" y="${y0 + 4}" text-anchor="end" fill="#94a3b8" font-size="10" font-family="monospace">0</text>
          <text x="${m.l - 6}" y="${sy(-spread.maxRisk) + 4}" text-anchor="end" fill="#f43f5e" font-size="10" font-family="monospace">-${Q.fmtInt(spread.maxRisk)}</text>

          <!-- Top Annotations -->
          <text x="${xSpot.toFixed(1)}" y="14" text-anchor="middle" fill="#f59e0b" font-size="10" font-family="monospace">現價 ${Q.fmtInt(spot)}</text>
          <text x="${xBe.toFixed(1)}" y="${(y0 - 8).toFixed(1)}" text-anchor="middle" fill="#f8fafc" font-size="10" font-family="monospace">打和 ${Q.fmtInt(spread.breakeven)}</text>

          <!-- X Labels -->
          <text x="${m.l}" y="${H - 10}" text-anchor="start" fill="#64748b" font-size="10" font-family="monospace">${Q.fmtInt(xMin)}</text>
          <text x="${xL.toFixed(1)}" y="${H - 10}" text-anchor="middle" fill="#cbd5e1" font-size="10" font-family="monospace">買${Q.fmtInt(spread.longStrike)}</text>
          <text x="${xS.toFixed(1)}" y="${H - 10}" text-anchor="middle" fill="#cbd5e1" font-size="10" font-family="monospace">沽${Q.fmtInt(spread.shortStrike)}</text>
          <text x="${W - m.r}" y="${H - 10}" text-anchor="end" fill="#64748b" font-size="10" font-family="monospace">${Q.fmtInt(xMax)}</text>
        </svg>
        <div class="chart-alt">【圖表文字說明】${altText}</div>
      </div>
    `;
  }

  function renderUoaHistoryChart(hist) {
    if (!hist || !hist.series || !hist.series.length) {
      return `<div class="alert">未能核實：資料庫缺乏此合約的歷史交易日紀錄。</div>`;
    }
    const series = hist.series;
    const W = 680, H = 230;
    const m = { t: 24, r: 58, b: 34, l: 54 };
    const pw = W - m.l - m.r;
    const ph = H - m.t - m.b;

    const maxVol = Math.max(10, ...series.map((d) => d.volume));
    const cumVals = series.map((d) => d.cum_oi_change);
    const minCum = Math.min(0, ...cumVals);
    const maxCum = Math.max(10, ...cumVals);
    const cumSpan = Math.max(10, maxCum - minCum);

    const stepX = pw / Math.max(1, series.length);
    const barW = Math.max(6, Math.min(24, stepX * 0.62));
    const sx = (i) => m.l + i * stepX + stepX / 2;
    const syVol = (v) => m.t + ph - (v / maxVol) * ph;
    const syCum = (c) => m.t + ph - ((c - minCum) / cumSpan) * ph;

    const bars = series
      .map((d, i) => {
        const x = sx(i) - barW / 2;
        const y = syVol(d.volume);
        const bh = Math.max(1, m.t + ph - y);
        const col = d.oi_change >= 50 ? "#f59e0b" : d.oi_change <= -50 ? "#f43f5e" : "#38bdf8";
        return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" fill="${col}" opacity="0.72"><title>${d.date} 成交:${d.volume} OI變動:${d.oi_change} 累積OI變動:${d.cum_oi_change}</title></rect>`;
      })
      .join("");

    const linePts = series.map((d, i) => `${sx(i).toFixed(1)},${syCum(d.cum_oi_change).toFixed(1)}`).join(" ");
    const dots = series
      .map((d, i) => `<circle cx="${sx(i).toFixed(1)}" cy="${syCum(d.cum_oi_change).toFixed(1)}" r="3" fill="#10b981"/>`)
      .join("");

    const xTicks = series
      .map((d, i) => {
        if (series.length > 10 && i % 3 !== 0 && i !== series.length - 1) return "";
        return `<text x="${sx(i).toFixed(1)}" y="${H - 10}" text-anchor="middle" fill="#94a3b8" font-size="9.5" font-family="monospace">${d.date.slice(5)}</text>`;
      })
      .join("");

    const altText = `20日儲貨追蹤圖（${hist.month} ${Q.fmtInt(hist.strike)} ${hist.type}）：共 ${hist.trading_days} 個交易日，期內累積 OI 淨變動 ${Q.fmtSigned(hist.net_oi_change)} 張，最高單日成交 ${Q.fmtInt(hist.max_volume)} 張。`;

    return `
      <div class="chart-box">
        <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${altText}">
          <rect x="${m.l}" y="${m.t}" width="${pw}" height="${ph}" fill="#060c18" stroke="#1e293b"/>
          <line x1="${m.l}" y1="${syCum(0).toFixed(1)}" x2="${W - m.r}" y2="${syCum(0).toFixed(1)}" stroke="#334155" stroke-dasharray="3 3"/>
          ${bars}
          <polyline points="${linePts}" fill="none" stroke="#10b981" stroke-width="2.2"/>
          ${dots}
          ${xTicks}
          <text x="${m.l - 6}" y="${m.t + 6}" text-anchor="end" fill="#38bdf8" font-size="10" font-family="monospace">${Q.fmtInt(maxVol)}</text>
          <text x="${m.l - 6}" y="${m.t + ph}" text-anchor="end" fill="#64748b" font-size="10" font-family="monospace">0</text>
          <text x="${W - m.r + 6}" y="${m.t + 6}" text-anchor="start" fill="#10b981" font-size="10" font-family="monospace">${Q.fmtSigned(maxCum)}</text>
          <text x="${W - m.r + 6}" y="${m.t + ph}" text-anchor="start" fill="#10b981" font-size="10" font-family="monospace">${Q.fmtSigned(minCum)}</text>
          <text x="${m.l}" y="14" fill="#94a3b8" font-size="10">柱＝每日成交量（金＝OI≥+50、紅＝OI≤-50、藍＝其餘）｜綠線＝累積OI變動</text>
        </svg>
        <div class="chart-alt">【圖表文字說明】${altText}</div>
      </div>
    `;
  }

  function renderOiDistChart(oiData, spot) {
    if (!oiData || !oiData.distSeries || !oiData.distSeries.length) {
      return `<div class="alert">現價 ±2,500 點範圍內無 OI 數據。</div>`;
    }
    const rows = oiData.distSeries;
    const W = 940, H = 280;
    const m = { t: 28, r: 20, b: 42, l: 56 };
    const pw = W - m.l - m.r;
    const ph = H - m.t - m.b;

    const maxOi = Math.max(100, ...rows.map((r) => Math.max(r.callOi, r.putOi)));
    const slotW = pw / rows.length;
    const barW = Math.max(2, Math.min(12, slotW * 0.42));
    const sy = (v) => m.t + ph - (v / maxOi) * ph;

    let spotX = null;
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].strike >= spot) {
        if (i === 0) spotX = m.l;
        else {
          const prev = rows[i - 1].strike;
          const cur = rows[i].strike;
          const frac = cur === prev ? 0 : (spot - prev) / (cur - prev);
          spotX = m.l + (i - 1 + frac) * slotW + slotW / 2;
        }
        break;
      }
    }
    if (spotX === null) spotX = m.l + pw;

    // Section 8.4: Call紅柱 (#f43f5e)、Put綠柱 (#10b981)、現價虛線 (#f59e0b)
    const bars = rows
      .map((r, i) => {
        const cx = m.l + i * slotW + slotW / 2;
        const cH = (r.callOi / maxOi) * ph;
        const pH = (r.putOi / maxOi) * ph;
        return `
          <rect x="${(cx - barW - 0.5).toFixed(1)}" y="${(m.t + ph - pH).toFixed(1)}" width="${barW.toFixed(1)}" height="${pH.toFixed(1)}" fill="#10b981" opacity="0.85"><title>${r.strike} Put OI: ${r.putOi} (${Q.fmtSigned(r.putChg)})</title></rect>
          <rect x="${(cx + 0.5).toFixed(1)}" y="${(m.t + ph - cH).toFixed(1)}" width="${barW.toFixed(1)}" height="${cH.toFixed(1)}" fill="#f43f5e" opacity="0.85"><title>${r.strike} Call OI: ${r.callOi} (${Q.fmtSigned(r.callChg)})</title></rect>
        `;
      })
      .join("");

    const labelStep = Math.max(1, Math.ceil(rows.length / 12));
    const xLabels = rows
      .map((r, i) => {
        if (i % labelStep !== 0 && i !== rows.length - 1) return "";
        const cx = m.l + i * slotW + slotW / 2;
        return `<text x="${cx.toFixed(1)}" y="${H - 12}" text-anchor="middle" fill="#94a3b8" font-size="10" font-family="monospace">${Q.fmtInt(r.strike)}</text>`;
      })
      .join("");

    const altText = `${oiData.month} OI 分佈圖（現價 ${Q.fmtInt(spot)} ±2,500 點）：Call阻力牆 ${oiData.callWall ? Q.fmtInt(oiData.callWall.strike) + " (" + Q.fmtInt(oiData.callWall.oi) + "張)" : "未能核實"}；Put支撐牆 ${oiData.putWall ? Q.fmtInt(oiData.putWall.strike) + " (" + Q.fmtInt(oiData.putWall.oi) + "張)" : "未能核實"}。`;

    return `
      <div class="chart-box">
        <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${altText}">
          <rect x="${m.l}" y="${m.t}" width="${pw}" height="${ph}" fill="#060c18" stroke="#1e293b"/>
          <line x1="${m.l}" y1="${sy(maxOi * 0.5).toFixed(1)}" x2="${W - m.r}" y2="${sy(maxOi * 0.5).toFixed(1)}" stroke="#1e293b" stroke-dasharray="3 3"/>
          ${bars}
          <line x1="${spotX.toFixed(1)}" y1="${m.t}" x2="${spotX.toFixed(1)}" y2="${m.t + ph}" stroke="#f59e0b" stroke-width="1.8" stroke-dasharray="5 3"/>
          <text x="${Math.min(W - 80, Math.max(m.l + 55, spotX)).toFixed(1)}" y="18" text-anchor="middle" fill="#f59e0b" font-size="11" font-family="monospace">現價 ${Q.fmtInt(spot)}</text>
          ${xLabels}
          <text x="${m.l - 6}" y="${m.t + 6}" text-anchor="end" fill="#94a3b8" font-size="10" font-family="monospace">${Q.fmtInt(maxOi)}</text>
          <text x="${m.l - 6}" y="${sy(maxOi * 0.5) + 4}" text-anchor="end" fill="#64748b" font-size="10" font-family="monospace">${Q.fmtInt(maxOi * 0.5)}</text>
          <text x="${m.l - 6}" y="${m.t + ph}" text-anchor="end" fill="#64748b" font-size="10" font-family="monospace">0</text>
          <text x="${m.l}" y="16" fill="#cbd5e1" font-size="10.5">■ <tspan fill="#f43f5e">Call 紅柱（阻力）</tspan>　■ <tspan fill="#10b981">Put 綠柱（支撐）</tspan>　┆ <tspan fill="#f59e0b">參考現價虛線</tspan></text>
        </svg>
        <div class="chart-alt">【圖表文字說明】${altText}</div>
      </div>
    `;
  }

  return {
    renderPayoffChart,
    renderUoaHistoryChart,
    renderOiDistChart,
  };
})();
