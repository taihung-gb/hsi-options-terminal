/**
 * HSI Options Quantitative Terminal — Core Quantitative Engine (Layer A Locked + Layer B Clearly Tagged)
 * Zero external dependencies. Exact mathematical parity with quant_engine.py.
 */

window.HSIQuant = (function () {
  "use strict";

  const MONTH_MAP = {
    JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6,
    JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12,
  };

  const STRATEGY_META = {
    debit_call: {
      key: "debit_call",
      index: 1,
      name: "買方牛市 Debit Call",
      shortName: "Debit Call",
      direction: "bull",
      side: "buyer",
      optType: "C",
      desc: "買低行權價 Call ＋ 沽高行權價 Call（限定風險看升）",
    },
    debit_put: {
      key: "debit_put",
      index: 2,
      name: "買方熊市 Debit Put",
      shortName: "Debit Put",
      direction: "bear",
      side: "buyer",
      optType: "P",
      desc: "買高行權價 Put ＋ 沽低行權價 Put（限定風險看跌）",
    },
    credit_put: {
      key: "credit_put",
      index: 3,
      name: "賣方牛市收租 Credit Put",
      shortName: "Credit Put",
      direction: "bull",
      side: "seller",
      optType: "P",
      desc: "沽高行權價 Put ＋ 買低行權價 Put（守底收租看穩／看升）",
    },
    credit_call: {
      key: "credit_call",
      index: 4,
      name: "賣方熊市收租 Credit Call",
      shortName: "Credit Call",
      direction: "bear",
      side: "seller",
      optType: "C",
      desc: "沽低行權價 Call ＋ 買高行權價 Call（壓頂收租看穩／看跌）",
    },
  };

  // Layer A Locked Presets (Section 6 verbatim)
  const PRESETS = {
    near: {
      key: "near",
      label: "近價實戰",
      summary: "買方：打和≤0.5SD、遠腿≤1.1SD、POP≥38%、淨價≤闊度65%；賣方：沽出位價外0.25–0.7SD、POP 68–88%、淨收金≥闊度12%；兩腿成交≥30張、OI≥100張、淨價≥15點",
      buyerMaxBeSd: 0.5,
      buyerMaxFarSd: 1.1,
      buyerMinPop: 0.38,
      buyerMaxNetRatio: 0.65,
      sellerMinOtmSd: 0.25,
      sellerMaxOtmSd: 0.7,
      sellerMinPop: 0.68,
      sellerMaxPop: 0.88,
      sellerMinNetRatio: 0.12,
      minVol: 30,
      minOi: 100,
      minNet: 15,
    },
    balanced: {
      key: "balanced",
      label: "平衡實戰",
      summary: "買方：打和≤1.0SD、遠腿≤1.75SD、POP≥25%、淨價≤闊度70%；賣方：沽出位價外0.25–1.25SD、POP 60–92%、淨收金≥闊度10%；兩腿成交≥10張、OI≥50張、淨價≥10點",
      buyerMaxBeSd: 1.0,
      buyerMaxFarSd: 1.75,
      buyerMinPop: 0.25,
      buyerMaxNetRatio: 0.70,
      sellerMinOtmSd: 0.25,
      sellerMaxOtmSd: 1.25,
      sellerMinPop: 0.60,
      sellerMaxPop: 0.92,
      sellerMinNetRatio: 0.10,
      minVol: 10,
      minOi: 50,
      minNet: 10,
    },
    aggressive: {
      key: "aggressive",
      label: "進取",
      summary: "買方：打和≤1.5SD、遠腿≤2.25SD、POP≥12%、淨價≤闊度80%；賣方：沽出位價外0.1–1.75SD、POP 50–95%、淨收金≥闊度6%；兩腿成交≥1張、OI≥20張、淨價≥5點",
      buyerMaxBeSd: 1.5,
      buyerMaxFarSd: 2.25,
      buyerMinPop: 0.12,
      buyerMaxNetRatio: 0.80,
      sellerMinOtmSd: 0.1,
      sellerMaxOtmSd: 1.75,
      sellerMinPop: 0.50,
      sellerMaxPop: 0.95,
      sellerMinNetRatio: 0.06,
      minVol: 1,
      minOi: 20,
      minNet: 5,
    },
    all: {
      key: "all",
      label: "全部",
      summary: "不設距離／POP／流動性門檻（僅需 OI≥1、淨價>0），包含遠價彩票型及價內收租組合，只作對照",
      minVol: 0,
      minOi: 1,
      minNet: 0,
    },
  };

  // --- Formatting Helpers (Section 11 standards) ---
  function fmtInt(n) {
    if (n === null || n === undefined || Number.isNaN(n)) return "未能核實";
    return Math.round(n).toLocaleString("en-US");
  }

  function fmtNum(n, digits = 1) {
    if (n === null || n === undefined || Number.isNaN(n)) return "未能核實";
    return Number(n).toLocaleString("en-US", {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
  }

  function fmtSigned(n, digits = 0) {
    if (n === null || n === undefined || Number.isNaN(n)) return "未能核實";
    const sign = n > 0 ? "+" : "";
    return sign + fmtNum(n, digits);
  }

  function fmtPct(decOrPct, isDecimal = true) {
    if (decOrPct === null || decOrPct === undefined || Number.isNaN(decOrPct)) return "未能核實";
    const v = isDecimal ? decOrPct * 100 : decOrPct;
    return v.toFixed(1) + "%";
  }

  function fmtSignedPct(decOrPct, isDecimal = true) {
    if (decOrPct === null || decOrPct === undefined || Number.isNaN(decOrPct)) return "未能核實";
    const v = isDecimal ? decOrPct * 100 : decOrPct;
    return (v > 0 ? "+" : "") + v.toFixed(1) + "%";
  }

  function fmtHKD(n) {
    if (n === null || n === undefined || Number.isNaN(n)) return "未能核實";
    const neg = n < 0;
    return (neg ? "-HK$" : "HK$") + Math.round(Math.abs(n)).toLocaleString("en-US");
  }

  function fmtValue(v) {
    if (v === null || v === undefined || Number.isNaN(v)) return "未能核實";
    return Number(v).toFixed(3);
  }

  function fmtMult(v) {
    if (v === null || v === undefined || Number.isNaN(v)) return "未能核實";
    return Number(v).toFixed(2) + "x";
  }

  // --- Math Primitives ---
  function erf(x) {
    // Abramowitz & Stegun 7.1.26 (max error 1.5e-7)
    const sign = x >= 0 ? 1 : -1;
    const ax = Math.abs(x);
    const t = 1.0 / (1.0 + 0.3275911 * ax);
    const y =
      1.0 -
      (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
        t) *
        Math.exp(-ax * ax);
    return sign * y;
  }

  function normCdf(x) {
    return 0.5 * (1.0 + erf(x / Math.SQRT2));
  }

  function normPdf(x) {
    return Math.exp(-0.5 * x * x) / Math.sqrt(2.0 * Math.PI);
  }

  function normInv(p) {
    if (p <= 0) return -8.0;
    if (p >= 1) return 8.0;
    const a = [
      -3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2,
      1.383577518672690e2, -3.066479806614716e1, 2.506628277459239e0,
    ];
    const b = [
      -5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2,
      6.680131188771972e1, -1.328068155288572e1,
    ];
    const c = [
      -7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838e0,
      -2.549732539343734e0, 4.374664141464968e0, 2.938163982698783e0,
    ];
    const d = [
      7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996e0,
      3.754408661907416e0,
    ];
    const plow = 0.02425;
    const phigh = 1 - plow;
    if (p < plow) {
      const q = Math.sqrt(-2 * Math.log(p));
      return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
        ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
    }
    if (p > phigh) {
      const q = Math.sqrt(-2 * Math.log(1 - p));
      return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
        ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
    }
    const q = p - 0.5;
    const r = q * q;
    return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q /
      (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  }

  function median(arr) {
    if (!arr.length) return null;
    const s = arr.slice().sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  }

  // --- Expiry Date & DTE (Section 2.7) ---
  function estimateExpiryDate(monthStr) {
    if (!monthStr || !monthStr.includes("-")) return null;
    const [mCode, yStr] = monthStr.toUpperCase().split("-");
    const mo = MONTH_MAP[mCode];
    if (!mo) return null;
    const yr = 2000 + parseInt(yStr, 10);
    // Last calendar day of month (UTC to prevent DST/TZ shifts)
    let dt = new Date(Date.UTC(yr, mo, 0));
    const bdays = [];
    while (bdays.length < 2) {
      const dow = dt.getUTCDay(); // 0=Sun, 6=Sat
      if (dow >= 1 && dow <= 5) {
        bdays.push(new Date(dt.getTime()));
      }
      dt.setUTCDate(dt.getUTCDate() - 1);
    }
    return bdays[1]; // second-to-last business day
  }

  function formatDateUTC(dt) {
    if (!dt) return "未能核實";
    const y = dt.getUTCFullYear();
    const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
    const d = String(dt.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  function computeDte(refDateStr, monthStr) {
    if (!refDateStr || !monthStr) return { expiryDateStr: "未能核實", dte: 0, T: 0 };
    const [y, m, d] = refDateStr.split("-").map(Number);
    const refDt = new Date(Date.UTC(y, m - 1, d));
    const expDt = estimateExpiryDate(monthStr);
    if (!expDt) return { expiryDateStr: "未能核實", dte: 0, T: 0 };
    const dte = Math.max(0, Math.round((expDt.getTime() - refDt.getTime()) / 86400000));
    return { expiryDateStr: formatDateUTC(expDt), dte, T: dte / 365.0 };
  }

  // --- Expected Move (Section 5.1) ---
  function computeExpectedMove(contracts, monthStr, spot, refDateStr) {
    const { expiryDateStr, dte, T } = computeDte(refDateStr, monthStr);
    if (!monthStr || !spot || dte <= 0) {
      return { expiryDateStr, dte, T, atmIv: null, sd1: null };
    }
    const cands = contracts
      .filter((c) => c.month === monthStr && Number(c.iv) > 0)
      .sort((a, b) => {
        const da = Math.abs(a.strike - spot);
        const db = Math.abs(b.strike - spot);
        if (da !== db) return da - db;
        if (a.strike !== b.strike) return a.strike - b.strike;
        return a.type === "C" ? -1 : 1;
      })
      .slice(0, 4);

    if (!cands.length) {
      return { expiryDateStr, dte, T, atmIv: null, sd1: null };
    }
    const atmIv = median(cands.map((c) => Number(c.iv)));
    const sd1 = spot * (atmIv / 100.0) * Math.sqrt(T);
    return { expiryDateStr, dte, T, atmIv, sd1 };
  }

  // --- Black-Scholes Lognormal Core ---
  function lognormalProbGt(F, K, sigma, T) {
    if (K <= 0) return 1.0;
    if (T <= 0 || sigma <= 0) return F > K ? 1.0 : 0.0;
    const sT = sigma * Math.sqrt(T);
    const d2 = (Math.log(F / K) - 0.5 * sigma * sigma * T) / sT;
    return normCdf(d2);
  }

  function bsCallUndisc(F, K, sigma, T) {
    if (T <= 0 || sigma <= 0) return Math.max(0, F - K);
    const sT = sigma * Math.sqrt(T);
    const d1 = (Math.log(F / K) + 0.5 * sigma * sigma * T) / sT;
    const d2 = d1 - sT;
    return F * normCdf(d1) - K * normCdf(d2);
  }

  function bsPutUndisc(F, K, sigma, T) {
    if (T <= 0 || sigma <= 0) return Math.max(0, K - F);
    const sT = sigma * Math.sqrt(T);
    const d1 = (Math.log(F / K) + 0.5 * sigma * sigma * T) / sT;
    const d2 = d1 - sT;
    return K * normCdf(-d2) - F * normCdf(-d1);
  }

  function liquidityFactor(weakVol) {
    if (weakVol >= 100) return 1.0;
    if (weakVol >= 50) return 0.95;
    if (weakVol >= 20) return 0.90;
    if (weakVol >= 5) return 0.85;
    return 0.80;
  }

  function spreadPayoff(strategy, kLong, kShort, net, st) {
    if (strategy === "debit_call") return Math.max(0, st - kLong) - Math.max(0, st - kShort) - net;
    if (strategy === "debit_put") return Math.max(0, kLong - st) - Math.max(0, kShort - st) - net;
    if (strategy === "credit_put") return net - (Math.max(0, kShort - st) - Math.max(0, kLong - st));
    return net - (Math.max(0, st - kShort) - Math.max(0, st - kLong));
  }

  function analyticalFairAndEv(strategy, kLong, kShort, net, F, sigma, T) {
    let fair, ev;
    if (strategy === "debit_call") {
      fair = bsCallUndisc(F, kLong, sigma, T) - bsCallUndisc(F, kShort, sigma, T);
      ev = fair - net;
    } else if (strategy === "debit_put") {
      fair = bsPutUndisc(F, kLong, sigma, T) - bsPutUndisc(F, kShort, sigma, T);
      ev = fair - net;
    } else if (strategy === "credit_put") {
      fair = bsPutUndisc(F, kShort, sigma, T) - bsPutUndisc(F, kLong, sigma, T);
      ev = net - fair;
    } else {
      fair = bsCallUndisc(F, kShort, sigma, T) - bsCallUndisc(F, kLong, sigma, T);
      ev = net - fair;
    }
    return { fair, ev };
  }

  // --- Deep POP/EV Integration (Section 7 Locked: z=-6..6, 1200-step trapezoidal) ---
  function computeDeepEv(spread, spot, T, shift = 0, ivAdjPp = 0, multiplier = 50, steps = 1200) {
    const { strategy, longStrike, shortStrike, net, maxRisk, width, breakeven, avgIv } = spread;
    const isBull = strategy === "debit_call" || strategy === "credit_put";
    const isBuyer = strategy === "debit_call" || strategy === "debit_put";

    const FScen = Math.max(1.0, spot + shift);
    const sigmaScen = Math.max(0.005, (avgIv + ivAdjPp) / 100.0);
    const { fair: fairNet, ev: evAnalytical } = analyticalFairAndEv(
      strategy, longStrike, shortStrike, net, FScen, sigmaScen, T
    );

    const zMin = -6.0;
    const zMax = 6.0;
    const dz = (zMax - zMin) / steps;
    const sT = T > 0 ? sigmaScen * Math.sqrt(T) : 0;
    const drift = -0.5 * sigmaScen * sigmaScen * T;

    let evNum = 0;
    let winProb = 0;
    let winSum = 0;
    let lossProb = 0;
    let lossSum = 0;
    const gridP = new Float64Array(steps + 1);
    const gridPf = new Float64Array(steps + 1);

    for (let i = 0; i <= steps; i++) {
      const z = zMin + i * dz;
      const w = i === 0 || i === steps ? 0.5 : 1.0;
      const p = normPdf(z) * dz * w;
      const st = FScen * Math.exp(drift + sT * z);
      const pf = spreadPayoff(strategy, longStrike, shortStrike, net, st);
      evNum += pf * p;
      if (pf > 1e-9) {
        winProb += p;
        winSum += pf * p;
      } else if (pf < -1e-9) {
        lossProb += p;
        lossSum += pf * p;
      }
      gridP[i] = p;
      gridPf[i] = pf;
    }

    const avgWin = winProb > 1e-9 ? winSum / winProb : 0;
    const avgLoss = lossProb > 1e-9 ? lossSum / lossProb : 0;
    const scenPop = isBull
      ? lognormalProbGt(FScen, breakeven, sigmaScen, T)
      : 1.0 - lognormalProbGt(FScen, breakeven, sigmaScen, T);

    let fullWin, fullLoss;
    if (strategy === "debit_call" || strategy === "credit_put") {
      fullWin = lognormalProbGt(FScen, shortStrike, sigmaScen, T);
      fullLoss = 1.0 - lognormalProbGt(FScen, longStrike, sigmaScen, T);
    } else {
      fullWin = 1.0 - lognormalProbGt(FScen, shortStrike, sigmaScen, T);
      fullLoss = lognormalProbGt(FScen, longStrike, sigmaScen, T);
    }
    const partialProb = Math.max(0, 1.0 - fullWin - fullLoss);

    const stAtQ = (q) => FScen * Math.exp(drift + sT * normInv(q));
    const p10 = spreadPayoff(strategy, longStrike, shortStrike, net, stAtQ(isBull ? 0.10 : 0.90));
    const p50 = spreadPayoff(strategy, longStrike, shortStrike, net, stAtQ(0.50));
    const p90 = spreadPayoff(strategy, longStrike, shortStrike, net, stAtQ(isBull ? 0.90 : 0.10));

    const evRiskPct = maxRisk > 0 ? evNum / maxRisk : 0;

    // Exact bounded-payoff Kelly fraction on the 1200-step grid (0 when EV <= 0)
    let fullKelly = 0;
    if (evNum > 0 && maxRisk > 0) {
      const growth = (f) => {
        let total = 0;
        for (let i = 0; i <= steps; i++) {
          const val = 1.0 + f * (gridPf[i] / maxRisk);
          if (val <= 1e-12) return -1e9;
          total += gridP[i] * Math.log(val);
        }
        return total;
      };
      let lo = 0.0;
      let hi = 0.99;
      const gr = (Math.sqrt(5) - 1) / 2;
      for (let iter = 0; iter < 36; iter++) {
        const cPt = hi - gr * (hi - lo);
        const dPt = lo + gr * (hi - lo);
        if (growth(cPt) > growth(dPt)) hi = dPt;
        else lo = cPt;
      }
      fullKelly = Math.max(0, (lo + hi) / 2);
    }

    // Required shift for EV = 0 via bisection in [-4000, +4000]
    let requiredShift = null;
    const fLo = analyticalFairAndEv(strategy, longStrike, shortStrike, net, Math.max(1, spot - 4000), sigmaScen, T).ev;
    const fHi = analyticalFairAndEv(strategy, longStrike, shortStrike, net, Math.max(1, spot + 4000), sigmaScen, T).ev;
    if (fLo === 0) requiredShift = -4000;
    else if (fHi === 0) requiredShift = 4000;
    else if ((fLo < 0 && fHi > 0) || (fLo > 0 && fHi < 0)) {
      let a = -4000, b = 4000, fa = fLo;
      for (let iter = 0; iter < 48; iter++) {
        const mid = 0.5 * (a + b);
        const fm = analyticalFairAndEv(strategy, longStrike, shortStrike, net, Math.max(1, spot + mid), sigmaScen, T).ev;
        if ((fa < 0 && fm < 0) || (fa > 0 && fm > 0)) {
          a = mid;
          fa = fm;
        } else {
          b = mid;
        }
      }
      requiredShift = Math.round(0.5 * (a + b));
    }

    const netToWidth = net / width;
    let warning = null;
    if (isBuyer && netToWidth <= 0.30 && scenPop < 0.35) {
      warning = "⚠️ 平價假象警示：平主要因為POP低，唔係易賺";
    } else if (!isBuyer && netToWidth <= 0.20 && fullLoss >= 0.10) {
      warning = "⚠️ 薄租警示：收金薄而全虧概率偏高";
    }

    let verdict;
    if (evRiskPct >= 0.02) {
      verdict = "情景 EV 為正，但高度受波幅與偏移假設影響，並非確定優勢";
    } else if (evRiskPct <= -0.05) {
      verdict = "現價（含滑點）未充分補償模型風險";
    } else {
      verdict = "現價（含滑點）接近模型公平價";
    }

    // Shift sensitivity (-500 / 0 / +500) at current ivAdjPp
    const sensMinus500 = analyticalFairAndEv(strategy, longStrike, shortStrike, net, Math.max(1, spot - 500), sigmaScen, T).ev;
    const sensZero = analyticalFairAndEv(strategy, longStrike, shortStrike, net, Math.max(1, spot), sigmaScen, T).ev;
    const sensPlus500 = analyticalFairAndEv(strategy, longStrike, shortStrike, net, Math.max(1, spot + 500), sigmaScen, T).ev;

    return {
      evPts: evNum,
      evAnalyticalPts: evAnalytical,
      evHkd: evNum * multiplier,
      evRiskPct,
      scenPop,
      fullWinProb: fullWin,
      fullLossProb: fullLoss,
      partialProb,
      avgWin,
      avgLoss,
      p10,
      p50,
      p90,
      fairNet,
      netToWidth,
      warning,
      fullKelly,
      quarterKelly: fullKelly / 4.0,
      requiredShift,
      verdict,
      sensMinus500,
      sensZero,
      sensPlus500,
    };
  }

  // --- Layer B Robustness Badge (Section 7 B-layer) ---
  function computeRobustness(spread, leaders, spot, T, shift = 0, ivAdjPp = 0) {
    const baseSigma = Math.max(0.005, (spread.avgIv + ivAdjPp) / 100.0);
    const baseEv = analyticalFairAndEv(
      spread.strategy, spread.longStrike, spread.shortStrike, spread.net,
      Math.max(1, spot + shift), baseSigma, T
    ).ev;
    const baseEvR = baseEv / spread.maxRisk;

    if (baseEvR <= 0) {
      return { badge: "🔴 無優勢", level: "red", detail: "預設／目前情景下 EV/風險 ≤ 0%" };
    }
    if (baseEvR < 0.05) {
      return { badge: "🟡 脆弱", level: "yellow", detail: "EV/風險 為正但未達 +5% 穩健門檻" };
    }

    const stressCases = [
      { label: "IV -3pp", ds: 0, div: -3 },
      { label: "IV +3pp", ds: 0, div: +3 },
      { label: "偏移 -250", ds: -250, div: 0 },
      { label: "偏移 +250", ds: +250, div: 0 },
    ];

    const failed = [];
    for (const sc of stressCases) {
      const fS = Math.max(1, spot + shift + sc.ds);
      const mySig = Math.max(0.005, (spread.avgIv + ivAdjPp + sc.div) / 100.0);
      const myEvR = analyticalFairAndEv(
        spread.strategy, spread.longStrike, spread.shortStrike, spread.net, fS, mySig, T
      ).ev / spread.maxRisk;

      if (myEvR <= 0) {
        failed.push(`${sc.label} 翻負 (${fmtSignedPct(myEvR)})`);
        continue;
      }
      if (leaders && leaders.length > 1) {
        let bestOther = -Infinity;
        for (const oth of leaders) {
          if (oth.id === spread.id) continue;
          const oSig = Math.max(0.005, (oth.avgIv + ivAdjPp + sc.div) / 100.0);
          const oEvR = analyticalFairAndEv(
            oth.strategy, oth.longStrike, oth.shortStrike, oth.net, fS, oSig, T
          ).ev / oth.maxRisk;
          if (oEvR > bestOther) bestOther = oEvR;
        }
        if (myEvR < bestOther) {
          failed.push(`${sc.label} 失去第1名`);
        }
      }
    }

    if (failed.length === 0) {
      return { badge: "🟢 穩健", level: "green", detail: "EV/風險 ≥ +5% 且於 IV±3pp、偏移±250點全數保持正 EV 並排第1" };
    }
    return { badge: "🟡 脆弱", level: "yellow", detail: `壓測翻盤：${failed.join("；")}` };
  }

  // --- Main Spread Scanner (Sections 5 & 6 Locked) ---
  function scanSpreads(contracts, monthStr, spot, refDateStr, opts) {
    const presetKey = opts.preset || "balanced";
    const preset = PRESETS[presetKey] || PRESETS.balanced;
    const maxWidth = Number(opts.maxWidth || 600);
    const slippage = Number(opts.slippage ?? 5);
    const multiplier = Number(opts.multiplier || 50);
    const shift = Number(opts.shift || 0);
    const ivAdjPp = Number(opts.ivAdjPp || 0);

    const em = computeExpectedMove(contracts, monthStr, spot, refDateStr);
    const { sd1, T } = em;

    const calls = contracts
      .filter((c) => c.month === monthStr && c.type === "C")
      .sort((a, b) => a.strike - b.strike);
    const puts = contracts
      .filter((c) => c.month === monthStr && c.type === "P")
      .sort((a, b) => a.strike - b.strike);

    const strategies = {
      debit_call: { allCount: 0, filtered: [] },
      debit_put: { allCount: 0, filtered: [] },
      credit_put: { allCount: 0, filtered: [] },
      credit_call: { allCount: 0, filtered: [] },
    };

    function evalPair(strategy, longLeg, shortLeg) {
      const kLong = Number(longLeg.strike);
      const kShort = Number(shortLeg.strike);
      const width = Math.abs(kShort - kLong);
      if (width <= 0 || width > maxWidth) return;
      if (longLeg.oqp <= 0 || shortLeg.oqp <= 0) return;
      if (longLeg.oi <= 0 || shortLeg.oi <= 0) return;
      const avgIv = (Number(longLeg.iv) + Number(shortLeg.iv)) / 2.0;
      if (avgIv <= 0) return;

      const isBuyer = strategy === "debit_call" || strategy === "debit_put";
      const isBull = strategy === "debit_call" || strategy === "credit_put";

      const theo = isBuyer ? longLeg.oqp - shortLeg.oqp : shortLeg.oqp - longLeg.oqp;
      const net = isBuyer ? theo + slippage : theo - slippage;
      if (!(net > 0 && net < width)) return;

      strategies[strategy].allCount += 1;

      const maxRisk = isBuyer ? net : width - net;
      const maxProfit = isBuyer ? width - net : net;
      const rr = maxProfit / maxRisk;

      let breakeven, beDistPts;
      if (strategy === "debit_call") {
        breakeven = kLong + net;
        beDistPts = breakeven - spot;
      } else if (strategy === "credit_call") {
        breakeven = kShort + net;
        beDistPts = breakeven - spot;
      } else if (strategy === "debit_put") {
        breakeven = kLong - net;
        beDistPts = spot - breakeven;
      } else {
        breakeven = kShort - net;
        beDistPts = spot - breakeven;
      }

      const weakVol = Math.min(Number(longLeg.volume), Number(shortLeg.volume));
      const weakOi = Math.min(Number(longLeg.oi), Number(shortLeg.oi));
      const sigma = avgIv / 100.0;
      const pop = isBull
        ? lognormalProbGt(spot, breakeven, sigma, T)
        : 1.0 - lognormalProbGt(spot, breakeven, sigma, T);
      const liqFactor = liquidityFactor(weakVol);
      const adjValue = pop * Math.min(rr, 3.0) * liqFactor;

      let passes = true;
      if (presetKey !== "all") {
        if (weakVol < preset.minVol || weakOi < preset.minOi || net < preset.minNet) {
          passes = false;
        }
        if (passes && isBuyer) {
          if (pop < preset.buyerMinPop || net > width * preset.buyerMaxNetRatio) passes = false;
          if (passes && sd1 !== null && sd1 > 0) {
            const beSd = Math.abs(beDistPts) / sd1;
            const farSd = Math.abs(kShort - spot) / sd1;
            if (beSd > preset.buyerMaxBeSd || farSd > preset.buyerMaxFarSd) passes = false;
          }
        } else if (passes && !isBuyer) {
          if (pop < preset.sellerMinPop || pop > preset.sellerMaxPop || net < width * preset.sellerMinNetRatio) {
            passes = false;
          }
          if (passes && sd1 !== null && sd1 > 0) {
            const shortOtmSd = strategy === "credit_put"
              ? (spot - kShort) / sd1
              : (kShort - spot) / sd1;
            if (shortOtmSd < preset.sellerMinOtmSd || shortOtmSd > preset.sellerMaxOtmSd) passes = false;
          }
        }
      } else {
        if (weakOi < 1 || net <= 0) passes = false;
      }

      if (!passes) return;

      const FScen = Math.max(1.0, spot + shift);
      const sigmaScen = Math.max(0.005, (avgIv + ivAdjPp) / 100.0);
      const { fair: fairAna, ev: evAna } = analyticalFairAndEv(strategy, kLong, kShort, net, FScen, sigmaScen, T);

      const id = `${strategy}|${monthStr}|${kLong}|${kShort}`;
      strategies[strategy].filtered.push({
        id,
        strategy,
        month: monthStr,
        optType: strategy.includes("call") ? "C" : "P",
        isBuyer,
        isBull,
        longStrike: kLong,
        shortStrike: kShort,
        longOqp: Number(longLeg.oqp),
        shortOqp: Number(shortLeg.oqp),
        longVol: Number(longLeg.volume),
        shortVol: Number(shortLeg.volume),
        longOi: Number(longLeg.oi),
        shortOi: Number(shortLeg.oi),
        width,
        theo,
        net,
        maxRisk,
        maxRiskHkd: maxRisk * multiplier,
        maxProfit,
        maxProfitHkd: maxProfit * multiplier,
        rr,
        breakeven,
        beDistPts,
        beDistSd: sd1 !== null && sd1 > 0 ? beDistPts / sd1 : null,
        weakVol,
        weakOi,
        avgIv,
        pop,
        liqFactor,
        adjValue,
        evAnalyticalPts: evAna,
        evAnalyticalRisk: evAna / maxRisk,
        fairAnalytical: fairAna,
        breakevenPop: maxRisk / (maxRisk + maxProfit),
        quickPop: isBuyer ? net / width : 1.0 - net / width,
        popEdge: pop - maxRisk / (maxRisk + maxProfit),
        takeProfit50Pts: !isBuyer ? net * 0.5 : null,
      });
    }

    for (let i = 0; i < calls.length; i++) {
      for (let j = i + 1; j < calls.length; j++) {
        if (calls[j].strike - calls[i].strike > maxWidth) break;
        evalPair("debit_call", calls[i], calls[j]);
        evalPair("credit_call", calls[j], calls[i]);
      }
    }

    for (let i = 0; i < puts.length; i++) {
      for (let j = i + 1; j < puts.length; j++) {
        if (puts[j].strike - puts[i].strike > maxWidth) break;
        evalPair("debit_put", puts[j], puts[i]);
        evalPair("credit_put", puts[i], puts[j]);
      }
    }

    Object.keys(strategies).forEach((k) => {
      strategies[k].filtered.sort((a, b) => {
        if (b.adjValue !== a.adjValue) return b.adjValue - a.adjValue;
        if (b.weakVol !== a.weakVol) return b.weakVol - a.weakVol;
        if (b.weakOi !== a.weakOi) return b.weakOi - a.weakOi;
        return a.maxRisk - b.maxRisk;
      });
    });

    return { expectedMove: em, strategies };
  }

  // --- OI Walls & Structure (Section 8.4 Locked + Layer B Enhancements) ---
  function computeOiWalls(contracts, monthStr, spot) {
    const mRows = contracts.filter((c) => c.month === monthStr);
    const calls = mRows.filter((c) => c.type === "C");
    const puts = mRows.filter((c) => c.type === "P");

    const pickMax = (arr) => {
      if (!arr.length) return null;
      return arr.reduce((best, cur) => {
        if (cur.oi !== best.oi) return cur.oi > best.oi ? cur : best;
        if (cur.volume !== best.volume) return cur.volume > best.volume ? cur : best;
        return Math.abs(cur.strike - spot) < Math.abs(best.strike - spot) ? cur : best;
      });
    };

    const callResPool = calls.filter((c) => c.strike >= spot - 100 && c.strike <= spot + 1200);
    const putSupPool = puts.filter((c) => c.strike >= spot - 1200 && c.strike <= spot + 100);
    const itmPutPool = puts.filter((c) => c.strike > spot + 100 && c.strike <= spot + 1200);
    const itmCallPool = calls.filter((c) => c.strike >= spot - 1200 && c.strike < spot - 100);

    const callWall = pickMax(callResPool);
    const putWall = pickMax(putSupPool);
    const itmPutHeavy = pickMax(itmPutPool);
    const itmCallHeavy = pickMax(itmCallPool);

    const callTotal1200 = calls
      .filter((c) => c.strike >= spot - 1200 && c.strike <= spot + 1200)
      .reduce((s, c) => s + c.oi, 0);
    const putTotal1200 = puts
      .filter((c) => c.strike >= spot - 1200 && c.strike <= spot + 1200)
      .reduce((s, c) => s + c.oi, 0);

    const callAbove1000 = calls
      .filter((c) => c.strike >= spot - 100 && c.strike <= spot + 1000)
      .reduce((s, c) => s + c.oi, 0);
    const putBelow1000 = puts
      .filter((c) => c.strike >= spot - 1000 && c.strike <= spot + 100)
      .reduce((s, c) => s + c.oi, 0);

    const denom1000 = callAbove1000 + putBelow1000;
    const belowDefensePct = denom1000 > 0 ? (putBelow1000 / denom1000) * 100 : null;

    // Layer B: Multi-factor OI score -100..+100
    const denom1200 = callTotal1200 + putTotal1200;
    const bBullBearScore = denom1200 > 0 ? ((putTotal1200 - callTotal1200) / denom1200) * 100 : null;

    // Scenario Invalidation Level (Report Section 3):
    // Next heaviest OI strike outside dominant wall within ±1,200; if none, wall itself
    let dominantSide = "neutral";
    let invalidationWall = null;
    let invalidationExplain = "數據不足，未能核實";
    if (denom1000 > 0) {
      if (callAbove1000 >= putBelow1000) {
        dominantSide = "call_overhead";
        if (callWall) {
          const outsideCalls = calls.filter((c) => c.strike > callWall.strike && c.strike <= spot + 1200 && c.oi > 0);
          const nextWall = pickMax(outsideCalls);
          invalidationWall = nextWall || callWall;
          invalidationExplain = nextWall
            ? `上方Call厚度較重，若收市有效企穩阻力牆 ${fmtInt(callWall.strike)} 之上並突破牆外下一重倉 ${fmtInt(nextWall.strike)}（OI ${fmtInt(nextWall.oi)}張），偏淡／受壓劇本失效`
            : `上方Call阻力牆 ${fmtInt(callWall.strike)} 之外±1,200點內無更大次級重倉，以 ${fmtInt(callWall.strike)} 本身作為劇本失效參考位`;
        }
      } else {
        dominantSide = "put_support";
        if (putWall) {
          const outsidePuts = puts.filter((c) => c.strike < putWall.strike && c.strike >= spot - 1200 && c.oi > 0);
          const nextWall = pickMax(outsidePuts);
          invalidationWall = nextWall || putWall;
          invalidationExplain = nextWall
            ? `下方Put防守較厚，若收市有效跌穿支撐牆 ${fmtInt(putWall.strike)} 並失守牆外下一重倉 ${fmtInt(nextWall.strike)}（OI ${fmtInt(nextWall.oi)}張），守底／企穩劇本失效`
            : `下方Put支撐牆 ${fmtInt(putWall.strike)} 之外±1,200點內無更大次級重倉，以 ${fmtInt(putWall.strike)} 本身作為劇本失效參考位`;
        }
      }
    }

    // Distribution chart data: spot ± 2,500
    const distMap = new Map();
    mRows
      .filter((c) => c.strike >= spot - 2500 && c.strike <= spot + 2500)
      .forEach((c) => {
        if (!distMap.has(c.strike)) distMap.set(c.strike, { strike: c.strike, callOi: 0, putOi: 0, callChg: 0, putChg: 0 });
        const entry = distMap.get(c.strike);
        if (c.type === "C") {
          entry.callOi = c.oi;
          entry.callChg = c.oi_change;
        } else {
          entry.putOi = c.oi;
          entry.putChg = c.oi_change;
        }
      });
    const distSeries = Array.from(distMap.values()).sort((a, b) => a.strike - b.strike);

    const totalOi = mRows.reduce((s, c) => s + c.oi, 0);
    const totalVol = mRows.reduce((s, c) => s + c.volume, 0);
    const maxSingleOiContract = pickMax(mRows);

    return {
      month: monthStr,
      callWall,
      putWall,
      itmPutHeavy,
      itmCallHeavy,
      itmPutTop3: itmPutPool.slice().sort((a, b) => b.oi - a.oi || b.volume - a.volume).slice(0, 3),
      itmCallTop3: itmCallPool.slice().sort((a, b) => b.oi - a.oi || b.volume - a.volume).slice(0, 3),
      callTotal1200,
      putTotal1200,
      callAbove1000,
      putBelow1000,
      belowDefensePct,
      bBullBearScore,
      dominantSide,
      invalidationWall,
      invalidationExplain,
      distSeries,
      totalOi,
      totalVol,
      maxSingleOiContract,
    };
  }

  // --- UOA Classification Helper (Section 8.3 & Section 1.4 Locked) ---
  function classifyUoaRow(row) {
    let oiTag, oiBadgeClass;
    if (row.oi_change >= 50) {
      oiTag = "🔥 真大戶新開倉";
      oiBadgeClass = "badge-warn";
    } else if (row.oi_change <= -50) {
      oiTag = "📤 大戶平倉離場";
      oiBadgeClass = "badge-put";
    } else {
      oiTag = "🔄 即日鮮／轉倉";
      oiBadgeClass = "badge";
    }

    let ivDesc;
    if (row.iv_change === null || row.iv_change === undefined) {
      ivDesc = "未能核實（缺前一日IV）";
    } else if (row.iv_change > 0) {
      ivDesc = "偏向主動買入（IV升）";
    } else if (row.iv_change < 0) {
      ivDesc = "偏向沽出收租（IV跌）";
    } else {
      // Section 1.4 MANDATORY exact wording
      ivDesc = "無法單憑盤後數據確認主動買入或沽出";
    }

    return { oiTag, oiBadgeClass, ivDesc };
  }

  function describeSpreadLabel(s) {
    const opt = s.optType === "C" ? "Call" : "Put";
    if (s.isBuyer) {
      return `買 ${fmtInt(s.longStrike)} / 沽 ${fmtInt(s.shortStrike)} ${opt}`;
    }
    return `沽 ${fmtInt(s.shortStrike)} / 買 ${fmtInt(s.longStrike)} ${opt}`;
  }


  // --- Layer B: IV Rank & IV Percentile (Zero Fabricated Data) ---
  function computeIvRank(currentIv, ivSeries, manualLow = null, manualHigh = null) {
    const valid = (ivSeries || [])
      .map((v) => Number(v))
      .filter((v) => Number.isFinite(v) && v > 0);
    const sampleDays = valid.length;
    const obsLow = sampleDays ? Math.min(...valid) : null;
    const obsHigh = sampleDays ? Math.max(...valid) : null;

    const mLo = manualLow !== null && manualLow !== "" ? Number(manualLow) : null;
    const mHi = manualHigh !== null && manualHigh !== "" ? Number(manualHigh) : null;
    const useManual = Number.isFinite(mLo) && Number.isFinite(mHi) && mLo > 0 && mHi > mLo;

    const lowIv = useManual ? mLo : obsLow;
    const highIv = useManual ? mHi : obsHigh;
    const curIv = currentIv !== null && currentIv !== undefined && Number.isFinite(Number(currentIv)) ? Number(currentIv) : null;

    let ivRank = null;
    if (curIv !== null && lowIv !== null && highIv !== null && highIv > lowIv) {
      ivRank = Math.max(0, Math.min(100, ((curIv - lowIv) / (highIv - lowIv)) * 100));
    }

    let ivPercentile = null;
    if (curIv !== null && sampleDays >= 2) {
      const below = valid.filter((v) => v < curIv).length;
      ivPercentile = (below / sampleDays) * 100;
    }

    let sideBias, sideLabel, sideBadgeClass;
    if (ivRank === null) {
      sideBias = "unknown";
      sideLabel = "樣本不足／區間為 0（暫依方向＋EV把關）";
      sideBadgeClass = "badge";
    } else if (ivRank < 30) {
      sideBias = "buyer";
      sideLabel = "低 IV（<30）｜偏買方 Debit（博真郁動、贏多輸少）";
      sideBadgeClass = "badge-accent";
    } else if (ivRank <= 50) {
      sideBias = "neutral";
      sideLabel = "中 IV（30–50）｜買賣方皆可（嚴看方向與 EV）";
      sideBadgeClass = "badge-warn";
    } else {
      sideBias = "seller";
      sideLabel = "高 IV（>50）｜偏賣方 Credit 收租（食時間值、賺50%平倉）";
      sideBadgeClass = "badge-call";
    }

    return {
      currentIv: curIv,
      sampleDays,
      isFullYear: sampleDays >= 200 || useManual,
      sourceMode: useManual ? "manual_52w" : "observed",
      obsLow,
      obsHigh,
      lowIv,
      highIv,
      ivRank: ivRank !== null ? Number(ivRank.toFixed(1)) : null,
      ivPercentile: ivPercentile !== null ? Number(ivPercentile.toFixed(1)) : null,
      sideBias,
      sideLabel,
      sideBadgeClass,
    };
  }

  // --- Layer B: Buyer / Seller Decision Selector (Direction -> IV Rank -> POP + EV Double Gate) ---
  function evaluateSelector(scanRes, spot, ivRankInfo, opts = {}) {
    const direction = opts.direction || "neutral"; // 'bull' | 'neutral' | 'bear'
    const sideOverride = opts.sideOverride || "auto"; // 'auto' | 'buyer' | 'seller' | 'both'
    const shift = Number(opts.shift || 0);
    const ivAdjPp = Number(opts.ivAdjPp || 0);
    const multiplier = Number(opts.multiplier || 50);

    const T = scanRes?.expectedMove?.T || 0;
    const strats = scanRes?.strategies || {};
    const allKeys = ["debit_call", "debit_put", "credit_put", "credit_call"];
    const leaders = allKeys.map((k) => strats[k]?.filtered?.[0]).filter(Boolean);

    let effectiveSides;
    if (sideOverride === "buyer") effectiveSides = ["buyer"];
    else if (sideOverride === "seller") effectiveSides = ["seller"];
    else if (sideOverride === "both") effectiveSides = ["buyer", "seller"];
    else {
      if (ivRankInfo && ivRankInfo.sideBias === "buyer") effectiveSides = ["buyer"];
      else if (ivRankInfo && ivRankInfo.sideBias === "seller") effectiveSides = ["seller"];
      else effectiveSides = ["buyer", "seller"];
    }

    const allowBuyer = effectiveSides.includes("buyer");
    const allowSeller = effectiveSides.includes("seller");

    let targetKeys = [];
    if (direction === "bull") {
      if (allowBuyer) targetKeys.push("debit_call");
      if (allowSeller) targetKeys.push("credit_put");
    } else if (direction === "bear") {
      if (allowBuyer) targetKeys.push("debit_put");
      if (allowSeller) targetKeys.push("credit_call");
    } else {
      // Neutral range: seller collects time decay on both sides; buyer shown as reference with neutral-range caution
      if (allowSeller) {
        targetKeys.push("credit_put", "credit_call");
      }
      if (allowBuyer) {
        targetKeys.push("debit_call", "debit_put");
      }
    }

    const evaluated = [];
    for (const k of targetKeys) {
      const list = strats[k]?.filtered || [];
      for (const s of list) {
        const deep = computeDeepEv(s, spot, T, shift, ivAdjPp, multiplier);
        const scenPopEdge = deep.scenPop - s.breakevenPop;
        const passPop = scenPopEdge >= -1e-9;
        const passEv = deep.evPts > 0;
        const passBoth = passPop && passEv;
        const rob = computeRobustness(s, leaders, spot, T, shift, ivAdjPp);
        evaluated.push({
          spread: s,
          deep,
          rob,
          scenPopEdge,
          passPop,
          passEv,
          passBoth,
          meta: STRATEGY_META[k],
        });
      }
    }

    const passed = evaluated
      .filter((x) => x.passBoth)
      .sort((a, b) => b.deep.evRiskPct - a.deep.evRiskPct || b.spread.adjValue - a.spread.adjValue);
    const failed = evaluated
      .filter((x) => !x.passBoth)
      .sort((a, b) => b.deep.evRiskPct - a.deep.evRiskPct || b.scenPopEdge - a.scenPopEdge);

    const dirLabels = { bull: "睇好（牛市）", neutral: "中性區間", bear: "睇淡（熊市）" };
    const sideModeLabel =
      effectiveSides.length === 2
        ? "買賣方同看"
        : effectiveSides[0] === "buyer"
        ? "偏買方 Debit"
        : "偏賣方 Credit 收租";

    let verdictLevel = "wait";
    let verdictTitle = "";
    let verdictReason = "";

    const neutralBuyerConflict = direction === "neutral" && allowBuyer && !allowSeller;
    if (passed.length === 0) {
      verdictLevel = "wait";
      verdictTitle = "🚫 建議唔追／觀望（0 組通過「POP門檻＋正EV」雙重把關）";
      verdictReason = `已掃描 ${evaluated.length} 組符合「${dirLabels[direction]} × ${sideModeLabel}」預設門檻之組合，但全部未能同時滿足「情景 POP ≥ 打和 POP」與「模型 EV > 0」。`;
    } else {
      const top = passed[0];
      if (neutralBuyerConflict) {
        verdictLevel = "caution";
        verdictTitle = `⚠️ 方向中性但 IV 偏低（偏買方）— 建議唔追、等突破或極細注`;
        verdictReason = `共有 ${passed.length} 組買方通過雙重把關（最佳為 ${top.meta.shortName} ${describeSpreadLabel(top.spread)}，EV ${fmtSigned(top.deep.evPts, 1)}點／${top.rob.badge}），但大市屬中性區間，買方缺單邊突破易損耗時間值。`;
      } else if (top.rob.level === "green") {
        verdictLevel = "actionable";
        verdictTitle = `✅ 有 ${passed.length} 組通過雙重把關（首選 ${top.meta.shortName} · ${top.rob.badge}）`;
        verdictReason = `方向（${dirLabels[direction]}）、IV 偏好（${sideModeLabel}）及 POP/EV 門檻一致；落盤前仍須核對即時 Bid/Ask 買賣差價。`;
      } else {
        verdictLevel = "caution";
        verdictTitle = `🟡 有 ${passed.length} 組過關但屬「${top.rob.badge}」正 EV — 建議細注或觀望`;
        verdictReason = `首選 ${top.meta.shortName} ${describeSpreadLabel(top.spread)}（POP 邊際 ${fmtSigned(top.scenPopEdge * 100, 1)}pp、EV ${fmtSigned(top.deep.evPts, 1)}點），對 IV 或偏移假設敏感，唔建議重注追單。`;
      }
    }

    const managementTip = allowSeller
      ? "賣方管理紀律：優先揀貼近阻力／支撐牆外組合，以限價單減低滑點，賺到淨收金 50% 即考慮平倉，唔好為尾段少少錢捱大風險。"
      : "買方管理紀律：需配合明確突破方向，避免喺區間震盪硬買；若正 EV 僅靠情景偏移或 IV 假設撐起，保持細注。";

    return {
      direction,
      directionLabel: dirLabels[direction],
      sideOverride,
      effectiveSides,
      sideModeLabel,
      targetKeys,
      totalScanned: evaluated.length,
      passed,
      nearMisses: failed.slice(0, 3),
      verdictLevel,
      verdictTitle,
      verdictReason,
      managementTip,
    };
  }

  return {
    STRATEGY_META,
    PRESETS,
    fmtInt,
    fmtNum,
    fmtSigned,
    fmtPct,
    fmtSignedPct,
    fmtHKD,
    fmtValue,
    fmtMult,
    normCdf,
    normPdf,
    normInv,
    estimateExpiryDate,
    computeDte,
    computeExpectedMove,
    analyticalFairAndEv,
    computeDeepEv,
    computeRobustness,
    scanSpreads,
    computeOiWalls,
    classifyUoaRow,
    describeSpreadLabel,
    computeIvRank,
    evaluateSelector,
  };
})();
