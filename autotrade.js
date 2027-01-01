"use strict";
// Server-side scanner and DEMO-account trader.
// Every trade setting (autoTrade, stake, pairs, mgMult, mgSteps, mgPayout) is read LIVE from the settings store,
// so a change made on the bottom bar applies on the very next tick.
// PARITY RULE for every future patch: any trade control or trade figure added to the page must be applied here on the server in the same patch.
// Never ship a display-only or simulated trading feature.
const fs = require("fs"), path = require("path"), vm = require("vm"), WebSocket = require("ws");
const BASE = "https://api.derivws.com", MIN_AMT = 0.35, MAX_AGE = 3;

exports.create = function ({ pairs, log, settings, data, eventBus }) {
  const emitEv = (eventBus && typeof eventBus.emit === "function") ? eventBus.emit.bind(eventBus) : () => null;
  const APP_ID = process.env.DERIV_APP_ID || "", TOKEN = process.env.API_TOKEN || "";
  const cfg = () => settings.getValues();
  const on = () => cfg().autoTrade === true;
  const baseStake = () => { const s = Number(cfg().stake); return s >= MIN_AMT ? s : MIN_AMT; };
  const minPay = () => Number(cfg().mgPayout) || 88;
  let ws = null, bal = null, cur = "USD", rid = 1;
  let loaded = false, res = null, nextScan = 0, sig = "", lastBfSeq = -1;
    const trades = new Map(), cb = {}, done = new Set(), busy = new Set(), locks = new Map(), pays = new Map();
  const slots = new Map(), cooled = new Map();
  let topLock = null;
  const whyMap = {}, warned = new Set();
  let hfail = 0;
  const announcedOpen = new Set(), announcedSettled = new Set();
  let everConnected = false, lastMaxDd = 0, lastMaxG = 0, lastMaxR = 0, lastStep = 0, lastTopKey = "", lastSess = -1, lastRiskBlock = "", lastApproachKey = "";
  const virt = [], vpend = [];
  const self = {};
  const ctx = vm.createContext({ self, allPairData: {}, _preRoll: {}, currentStartTsUtc: 0, _ssMin: 1440, _ssSel: 1, _phantomGreen: true, _preRollSec: 900 });
    vm.runInContext(fs.readFileSync(path.join(__dirname, "engine.js"), "utf8") + "\n_lsWorkerMain();", ctx);
  self.postMessage = m => { if (m.ok) res = m; else log("SCAN_ERR", m.err); };

        const day0 = () => Math.floor(Date.now() / 86400000) * 86400;
    const today = () => [...trades.values()].filter(t => t.t >= day0() * 1000);
  const istDay0 = () => Math.floor((Date.now() / 1000 + 19800) / 86400) * 86400 - 19800;
  const histFrom = () => Math.min(day0(), istDay0());
  const waitLosses = () => { const w = Math.round(Number(cfg().mgWait)); return w >= 0 ? w : 3; };
    const lossCap = () => Math.max(waitLosses() + 1, Math.round(Number(cfg().mgSteps)) || 6);
  const ladder = () => {
    const c = cfg(), mult = Number(c.mgMult) || 2.3, steps = lossCap() - waitLosses(), base = baseStake();
    return Array.from({ length: steps }, (_, i) => Math.max(MIN_AMT, Math.round(base * Math.pow(mult, i) * 100) / 100));
  };
  const stepNow = () => {
    const cap = lossCap(), d0 = day0(), cut = d0 * 1000;
    const nowSec = Math.floor(Date.now() / 1000);
    const m = Number(cfg().ssMin), ssMin = Number.isFinite(m) && m > 0 && m <= 1440 ? m : 1440;
    const curS = ctx._lsSess(nowSec, ssMin);
    const inCurSess = tMs => {
      if (tMs < cut) return false;
      const sec = Math.max(d0, Math.min(d0 + 86399, Math.floor(tMs / 1000)));
      return ctx._lsSess(sec, ssMin) === curS;
    };
    const evs = today()
      .filter(t => (t.status === "WON" || t.status === "LOST") && inCurSess(t.t))
      .map(t => ({ t: t.t, exp: t.exp || t.t / 1000, st: t.status }))
      .concat(virt.filter(v => inCurSess(v.t)).map(v => ({ t: v.t, exp: v.exp || v.t / 1000, st: v.st })))
      .sort((a, b) => (a.exp - b.exp) || (a.t - b.t));
    let step = 0;
    for (const e of evs) {
      if (e.st === "WON") step = 0;
      else step = (step + 1) % cap;
    }
    return step;
  };
  const stepsNow = () => {
    const s = stepNow(), out = {};
    for (const p of pairs) out[p] = s;
    return out;
  };
  const stake = () => { const lad = ladder(), s = stepNow(); return lad[Math.min(lad.length - 1, Math.max(0, s - waitLosses()))]; };
  const scanLvNow = () => Math.max(1, Math.min(5, Math.round(Number(cfg().scanLv)) || 1));
  const minC1Now = () => Math.max(1, Math.round(Number(cfg().minC1)) || 1);
  const minPctNow = () => Math.max(0, Math.min(100, Math.round(Number(cfg().minPct)) || 0));
  const sigDirNow = () => { const d = cfg().sigDir; return (d === "REV" || d === "MOM") ? d : "ALL"; };
  const rankModeNow = () => cfg().rankMode === "WILSON" ? "WILSON" : "PCT";
  const phantomGreenNow = () => cfg().phantomGreen !== false;
  const oddCycleSkipNow = () => cfg().oddCycleSkip !== false;
  const preRollNow = () => { const v = Number(cfg().preRollSec); return Number.isFinite(v) ? Math.max(0, Math.min(900, Math.round(v))) : 900; };
  const pinCapNow = () => { const v = Number(cfg().pinCap); return Number.isFinite(v) ? Math.max(0, Math.min(99, Math.round(v))) : 99; };
  const maxAgeSec = () => Math.max(1, Math.min(15, Math.round(Number(cfg().maxAge)) || MAX_AGE));
  const earlySec = () => { const v = Number(cfg().earlySec); return Number.isFinite(v) ? Math.max(0, Math.min(5, Math.round(v))) : 2; };
  const coolSec = () => { const v = Number(cfg().coolSec); return Number.isFinite(v) ? Math.max(0, Math.min(600, Math.round(v))) : 60; };
  const lowPayWinMs = () => Math.max(5, Math.min(300, Number(cfg().lowPayWin) || 60)) * 1000;
  const quoteCacheMs = () => Math.max(3, Math.min(120, Number(cfg().quoteCache) || 15)) * 1000;
  const minDurSec = () => Math.max(5, Math.min(60, Math.round(Number(cfg().minDur)) || 15));
  const inFlightExpSec = () => Math.max(10, Math.min(1200, Math.round(Number(cfg().inFlightExp)) || 600));
  const virtGraceSec = () => { const v = Number(cfg().virtGrace); return Number.isFinite(v) ? Math.max(0, Math.min(10, Math.round(v))) : 1; };
  const pxLookbackSec = () => Math.max(1, Math.min(30, Math.round(Number(cfg().pxLookback)) || 6));
  const priceSlipMult = () => Math.max(1, Math.min(5, Number(cfg().priceSlip) || 2));
  const dailyTpNow = () => Math.max(0, Number(cfg().dailyTp) || 0);
  const dailySlNow = () => Math.max(0, Number(cfg().dailySl) || 0);
  const dayPnl = () => {
    let tot = 0;
    for (const t of today()) if (t.status === "WON" || t.status === "LOST") tot += Number(t.profit) || 0;
    return Math.round(tot * 100) / 100;
  };
  const riskBlocker = () => {
    const tp = dailyTpNow(), sl = dailySlNow(), pnl = dayPnl();
    if (tp > 0 && pnl >= tp) return "DAILY TP HIT";
    if (sl > 0 && pnl <= -sl) return "DAILY SL HIT";
    return "";
  };
  const pinLossCount = (sinceSec) => {
    const d0 = day0(), cut = d0 * 1000, nowS = Math.floor(Date.now() / 1000);
    const m = Number(cfg().ssMin), ssMin = Number.isFinite(m) && m > 0 && m <= 1440 ? m : 1440;
    const curS = ctx._lsSess(nowS, ssMin), fromMs = Math.max(cut, ((Number(sinceSec) || 0) - 1) * 1000);
    const inCur = tMs => {
      if (tMs < fromMs) return false;
      const sec = Math.max(d0, Math.min(d0 + 86399, Math.floor(tMs / 1000)));
      return ctx._lsSess(sec, ssMin) === curS;
    };
    const evs = today()
      .filter(t => (t.status === "WON" || t.status === "LOST") && inCur(t.t))
      .map(t => ({ t: t.t, exp: t.exp || t.t / 1000, st: t.status }))
      .concat(virt.filter(v => inCur(v.t)).map(v => ({ t: v.t, exp: v.exp || v.t / 1000, st: v.st })))
      .sort((a, b) => (a.exp - b.exp) || (a.t - b.t));
    let losses = 0;
    for (const e of evs) losses = e.st === "WON" ? 0 : losses + 1;
    return losses;
  };
  const keepPinned = (s) => {
    const cap = pinCapNow(), stp = stepNow();
    if (cap <= 0 || stp <= 0) return false;
    if (cap >= 99) return true;
    return pinLossCount(s && s.since) < cap;
  };
  const pxAt = (arr, i) => {
    if (!arr) return 0;
    const lb = pxLookbackSec();
    for (let k = 0; k < lb && i - k >= 0; k++) { const v = arr[i - k]; if (v > 0 && isFinite(v)) return v; }
    return 0;
  };
  const virtOpen = p => vpend.some(v => v.pair === p);
  const inFlight = () => busy.size > 0 || vpend.length > 0 || today().some(t => t.status === "OPEN" && Date.now() / 1000 < t.exp + inFlightExpSec());
        const open = p => today().some(t => t.sym === p && t.status === "OPEN" && Date.now() / 1000 < t.exp + 30);
  const MIN_MATURE_C1 = 10;
  const matureOf = x => (Number(x && x.c1) || 0) >= MIN_MATURE_C1 ? 0 : 1;
  const lowPay = x => { const q = pays.get(x.pair); return !!q && Date.now() - q.at < lowPayWinMs() && q.type === (ctx._isBuyDir(x) ? "CALL" : "PUT") && q.pct !== null && q.pct < minPay(); };
  const isCooled = x => {
    if (!x || !x.pair) return false;
    const until = cooled.get(x.pair + "|" + (ctx._isBuyDir(x) ? "CALL" : "PUT")) || 0;
    return until > Date.now();
  };
  const payBlocked = x => lowPay(x) || isCooled(x);
  const rOf = x => (x && x.maxRed !== null && x.maxRed !== undefined && x.maxRed !== "" && typeof x.maxRed !== "boolean" && Number.isFinite(Number(x.maxRed))) ? Number(x.maxRed) : 1e9;
  const hOf = x => (x && x.hVal !== null && x.hVal !== undefined && x.hVal !== "" && typeof x.hVal !== "boolean" && Number.isFinite(Number(x.hVal))) ? Number(x.hVal) : -1e9;
  const scOf = x => (x && typeof x.sc === "number" && Number.isFinite(x.sc)) ? x.sc : (Number(x && x.pct) || 0);
  const lossOf = x => x && x.type === "MOM" ? Math.max(0, (Number(x.c1) || 0) - (Number(x.c2) || 0)) : (Number(x && x.c2) || 0);
  const firstOf = x => (x && (x.first || x.fs)) ? (x.first || x.fs) : Number.MAX_SAFE_INTEGER;
  const rankByRisk = (a, b) =>
    (matureOf(a) - matureOf(b)) ||
    (rOf(a) - rOf(b)) ||
    (hOf(b) - hOf(a)) ||
    (scOf(b) - scOf(a)) ||
    ((Number(b && b.c1) || 0) - (Number(a && a.c1) || 0)) ||
    (lossOf(a) - lossOf(b)) ||
    (firstOf(a) - firstOf(b)) ||
    ((Number(a && a.c) || 0) - (Number(b && b.c) || 0)) ||
    ((Number(a && a.r) || 0) - (Number(b && b.r) || 0)) ||
    String((a && a.pair) || "").localeCompare(String((b && b.pair) || "")) ||
    String((a && a.type) || "").localeCompare(String((b && b.type) || "")) ||
    String((a && a.col) || "").localeCompare(String((b && b.col) || ""));
  const heldSlots = () => topLock ? [topLock] : [];
  const kindOf = x => x.type + (x.col === "G" ? "-GREEN" : "-RED");
  const freshFire = (pl, day, now) => !!pl && pl.kind === "FIRED" && now - (day + pl.idx) <= maxAgeSec();
  const isX1X2 = x => {
    if (!x) return false;
    const lv = scanLvNow(), dir = sigDirNow();
    return Number(x.s1) >= 1 && Number(x.s1) <= lv && Number(x.s2) === Number(x.s1) + 1 && (dir === "ALL" || x.type === dir);
  };
  const sameSig = (a, b) => !!a && !!b && a.pair === b.pair && Number(a.c) === Number(b.c) && Number(a.r) === Number(b.r) && Number(a.s1) === Number(b.s1) && Number(a.s2) === Number(b.s2) && a.col === b.col && a.type === b.type;
    function calcSigRisk(sig, d, now, opt) {
    if (!sig || !sig.pair || !d || !d.dayTicks) return { maxRed: null, hVal: null };
    const dayFull = d.dayTicks[sig.pair];
    if (!dayFull || !dayFull.length) return { maxRed: null, hVal: null };
    const c = Number(sig.c) | 0, r = Number(sig.r) | 0, s1 = Number(sig.s1) || 1;
    if (c <= 0) return { maxRed: null, hVal: null };
    const isRev = String(sig.type || "").toUpperCase() === "REV";
    const c1 = Number(sig.c1) || 0, c2 = Number(sig.c2) || 0;
    if (c1 <= 0) return { maxRed: null, hVal: null };
    const exactLosses = isRev ? c2 : Math.max(0, c1 - c2);
    if (exactLosses <= 0) return { maxRed: 0, hVal: c1 };
    if (exactLosses >= c1) return { maxRed: c1, hVal: 0 };
    const ssMin = sessionMin();
    const w = ssMin > 0 ? ssMin : 1440;
    const nSess = Math.max(1, Math.round(1440 / w));
    const ssSpan = Math.round(86400 / nSess);
    const sess = Number(sig.sess) || ctx._lsSess(now, ssMin);
    const sbA = (sess < 1 || sess > nSess) ? 0 : (sess - 1) * ssSpan;
    const sbB = (sess < 1 || sess > nSess) ? 86401 : (sess === nSess ? 86401 : sess * ssSpan + 1);
    const dayEnd = Math.min(86400, Math.max(0, now - d.day + 1), dayFull.length);
    if (dayEnd <= sbA) return { maxRed: null, hVal: null };
    const copyLen = Math.min(sbB, dayEnd) - sbA;
    let lastNe = copyLen - 1;
    while (lastNe >= 0 && dayFull[sbA + lastNe] === -1.0) lastNe--;
    if (lastNe < 0) return { maxRed: null, hVal: null };
    const validLen = lastNe + 1;
    const len = sbB - sbA;
    const loopEnd = Math.min(len, validLen + c);
    const baseTs = d.day + sbA;
    const preArr = d.preTicks ? d.preTicks[sig.pair] : null;
    const preLen = preArr ? preArr.length : 0;
    const pg = opt ? opt.phantomGreen !== false : phantomGreenNow();
    const preLim = (opt && opt.preRollSec !== undefined) ? Math.max(0, Math.min(900, Math.round(+opt.preRollSec))) : preRollNow();
    const targetCode = String(sig.col || "").toUpperCase() === "G" ? 1 : 2;
    const i0 = (((r - (baseTs % c)) % c) + c) % c;
    let color = 0, streak = 0, hasPrev = false;
    let curRed = 0, maxRed = 0, fires = 0;
    const recByLen = Object.create(null);
    const finishRun = (rc, rl) => {
      if (rc !== targetCode || rl < s1) return;
      fires++;
      const win = isRev ? (rl < s1 + 1) : (rl >= s1 + 1);
      if (win) {
        if (curRed > 0) recByLen[curRed] = (recByLen[curRed] || 0) + 1;
        curRed = 0;
      } else {
        curRed++;
        if (curRed > maxRed) maxRed = curRed;
      }
    };
    for (let i = i0; i < loopEnd; i += c) {
      const p = i < validLen ? dayFull[sbA + i] : -1.0;
      let prevP = -1.0, fl = false;
      if (i >= c) {
        const pi = i - c;
        if (pi < validLen) prevP = dayFull[sbA + pi];
      } else if (c - i <= preLim) {
        const absPrev = sbA + i - c;
        if (absPrev >= 0) {
          if (absPrev < dayEnd) prevP = dayFull[absPrev];
        } else if (preArr) {
          const pk = 900 + absPrev;
          if (pk >= 0 && pk < preLen) prevP = preArr[pk];
        }
      }
      let nc = 0, ns = 0;
      if (prevP === -1.0) { nc = (p === -1.0 || i < c || !pg) ? 0 : 1; ns = nc; }
      else if (p === -1.0) { nc = 0; ns = 0; }
      else if (p > prevP) { nc = 1; ns = (hasPrev && color === 1 && streak > 0) ? streak + 1 : 1; }
      else if (p < prevP) { nc = 2; ns = (hasPrev && color === 2 && streak > 0) ? streak + 1 : 1; }
      else { nc = color; ns = 0; fl = true; }
      if ((ns === 1 || fl) && streak > 0 && color !== 0 && hasPrev) {
        finishRun(color, streak);
      }
      color = nc; streak = ns; hasPrev = true;
    }
    if (streak >= 1 && color !== 0) finishRun(color, streak);
    if (fires <= 0) return exactLosses === 1 ? { maxRed: 1, hVal: 0 } : { maxRed: null, hVal: null };
    if (exactLosses > 0 && maxRed < 1) maxRed = 1;
    const hVal = maxRed === 0 ? fires : (recByLen[maxRed] || 0);
    return { maxRed, hVal };
  }
  function enrichCandRisk(d, now, opt) {
    if (!res || !Array.isArray(res.cand)) return;
    for (let i = 0; i < res.cand.length; i++) {
      const x = res.cand[i];
      if (!x) continue;
      const st = calcSigRisk(x, d, now, opt);
      x.maxRed = st.maxRed;
      x.hVal = st.hVal;
    }
  }
  // Stability-hardened R/H lock: never switch signals while a trade/skip is in flight or a martingale streak is active (keepPinned).
  // When completely flat (stepNow === 0 && !inFlight), select the #1 mature R/H -> WR -> c1 signal across all tracked pairs.
  function lockSlots(day, now, sess, d, opt) {
    var pool = (res && res.dayEpoch === day && Array.isArray(res.cand)) ? res.cand : [];
    var i, x, st, ranked, eligible, best, same, freshPin, pinRk;
    if (d) {
      for (i = 0; i < pool.length; i++) {
        x = pool[i];
        if (x && (typeof x.maxRed !== "number" || typeof x.hVal !== "number")) {
          st = calcSigRisk(x, d, now, opt);
          x.maxRed = st.maxRed;
          x.hVal = st.hVal;
        }
      }
    }
    var mustPin = !!topLock && (inFlight() || keepPinned(topLock)) && (sess === undefined || topLock.sess === sess);
    if (mustPin) {
      freshPin = pool.find(function (item) { return sameSig(item, topLock); });
      if (freshPin) {
        topLock = Object.assign({}, freshPin, {
          first: topLock.first || freshPin.first || freshPin.fs || now,
          since: topLock.since || now,
          sess: sess !== undefined ? sess : freshPin.sess,
          locked: true,
          permLock: true
        });
      } else if (d) {
        pinRk = calcSigRisk(topLock, d, now, opt);
        if (typeof pinRk.maxRed === "number") topLock.maxRed = pinRk.maxRed;
        if (typeof pinRk.hVal === "number") topLock.hVal = pinRk.hVal;
      }
      slots.clear();
      slots.set(kindOf(topLock), topLock);
      return;
    }
    ranked = pool
      .filter(function (item) { return item && item.pair && Number(item.c) > 0 && pairs.includes(item.pair); })
      .sort(rankByRisk);
    eligible = ranked.filter(function (item) { return !payBlocked(item); });
    best = eligible.length ? eligible[0] : (ranked.length ? ranked[0] : null);
    if (best) {
      same = sameSig(best, topLock);
      topLock = Object.assign({}, best, {
        first: (same && topLock && topLock.first) ? topLock.first : (best.first || best.fs || now),
        since: (same && topLock && topLock.since) ? topLock.since : now,
        sess: sess !== undefined ? sess : best.sess,
        locked: true,
        permLock: true
      });
    } else {
      topLock = null;
    }
    slots.clear();
    if (topLock) slots.set(kindOf(topLock), topLock);
  }
  let _viewBaseRef = null;
  function boardSignalCount(d) {
    if (!d || !res || res.dayEpoch !== d.day || !Array.isArray(res.cand)) return 0;
    const types = ["REV", "MOM"], cols = ["G", "R"];
    let count = 0;
    for (let pi = 0; pi < pairs.length; pi++) {
      const p = pairs[pi];
      for (let ti = 0; ti < types.length; ti++) {
        const type = types[ti];
        for (let ci = 0; ci < cols.length; ci++) {
          const col = cols[ci];
          if (res.cand.some(v => v && v.pair === p && v.type === type && v.col === col)) count++;
        }
      }
    }
    return count;
  }
  const sessionMin = () => { const m = Number(cfg().ssMin); return Number.isFinite(m) && m > 0 && m <= 1440 ? m : 1440; };
  function daySessions() {
    const d0 = day0(), now = Math.floor(Date.now() / 1000), ssMin = sessionMin(), span = ssMin * 60;
    const curSess = ctx._lsSess(now, ssMin);
    const by = new Map();
    let total = 0, wins = 0, losses = 0;
    for (const tr of today()) {
      if (tr.status !== "WON" && tr.status !== "LOST") continue;
      const sec = Math.max(d0, Math.min(d0 + 86399, Math.floor(tr.t / 1000)));
      const s = ctx._lsSess(sec, ssMin);
      let g = by.get(s);
      if (!g) {
        const a = (s - 1) * span, b = Math.min(86400, s * span);
        g = { sess: s, from: d0 + a, to: d0 + b - 1, wins: 0, losses: 0, count: 0, pnl: 0, active: s === curSess };
        by.set(s, g);
      }
      const p = Number(tr.profit) || 0;
      if (tr.status === "WON") { g.wins++; wins++; } else { g.losses++; losses++; }
      g.count++;
      g.pnl = Math.round((g.pnl + p) * 100) / 100;
      total = Math.round((total + p) * 100) / 100;
    }
    const list = [...by.values()].sort((a, b) => a.sess - b.sess);
    return { day0: d0, ssMin, cur: curSess, total, wins, losses, count: wins + losses, list };
  }
  function fmtUsd(v) {
    const n = Number(v) || 0;
    return (n >= 0 ? "+$" : "-$") + Math.abs(n).toFixed(2);
  }
  function mgIdxForStake(amt) {
    const lad = ladder();
    return lad.findIndex(v => Math.abs(v - Number(amt || 0)) < 0.02);
  }
  function computeDayMetrics() {
    const d0 = day0(), ssMin = sessionMin();
    const sessCount = Math.max(1, Math.round(1440 / (ssMin > 0 ? ssMin : 1440)));
    const sessSec = Math.max(1, Math.round(86400 / sessCount));
    const settled = today()
      .filter(t => t.status === "WON" || t.status === "LOST")
      .sort((a, b) => ((a.exp || a.t / 1000) - (b.exp || b.t / 1000)) || (a.t - b.t));
    let maxDd = 0, maxDdSess = 0, cumS = 0, peakS = 0, lastK = "", curG = 0, curR = 0, maxG = 0, maxR = 0;
    for (const tr of settled) {
      const sec = Math.floor(tr.t / 1000);
      const dayIdx = Math.floor(sec / 86400);
      const sNum = Math.max(1, Math.min(sessCount, Math.floor((sec % 86400) / sessSec) + 1));
      const k = dayIdx + "|" + sNum;
      if (k !== lastK) { lastK = k; cumS = 0; peakS = 0; }
      const p = Number(tr.profit) || 0;
      cumS = Math.round((cumS + p) * 100) / 100;
      if (cumS > peakS) peakS = cumS;
      const dd = Math.round((peakS - cumS) * 100) / 100;
      if (dd > maxDd) { maxDd = dd; maxDdSess = sNum; }
      if (tr.status === "WON") { curG++; curR = 0; if (curG > maxG) maxG = curG; }
      else { curR++; curG = 0; if (curR > maxR) maxR = curR; }
    }
    return { maxDd, maxDdSess, maxG, maxR };
  }

  function send(o, f) {
    if (!ws || ws.readyState !== 1) return false;
    o.req_id = rid++; if (f) cb[o.req_id] = f;
    ws.send(JSON.stringify(o)); return true;
  }
  function track(c) {
    if (!c || !c.contract_id) return;
    const old = trades.get(c.contract_id) || {};
    const over = !!(c.is_sold || c.status === "won" || c.status === "lost");
    const t = old.t || (c.purchase_time || Date.now() / 1000) * 1000;
    const rawProfit = c.profit !== undefined ? c.profit : (c.sell_price || 0) - c.buy_price;
    const profit = over ? Math.round(Number(rawProfit) * 100) / 100 : null;
    const rec = {
      id: c.contract_id, t, sym: c.underlying_symbol || old.sym || pairs.find(p => String(c.shortcode || "").toUpperCase().includes("_" + p.toUpperCase() + "_")) || "-",
      type: c.contract_type || old.type || String(c.shortcode || "").split("_")[0],
      amt: Number(c.buy_price || old.amt || 0), exp: Number(c.date_expiry || old.exp || c.sell_time || 0),
      live: Number(c.profit || 0), profit, status: over ? (profit > 0 ? "WON" : "LOST") : "OPEN"
    };
    trades.set(c.contract_id, rec);
    if (!loaded) {
      if (over) announcedSettled.add(rec.id);
      else announcedOpen.add(rec.id);
      return;
    }
    const mgIdx = mgIdxForStake(rec.amt);
    const mgTag = mgIdx >= 0 ? ("MG" + mgIdx) : "MG?";
    if (!over) {
      if (!announcedOpen.has(rec.id)) {
        announcedOpen.add(rec.id);
        if (announcedOpen.size > 1000) announcedOpen.delete(announcedOpen.values().next().value);
        const stNow = stepNow();
        emitEv("TRADE_OPEN", "P1", "TRADE",
          `OPEN ${rec.sym} ${rec.type} $${rec.amt.toFixed(2)} [${mgTag}, Step ${stNow + 1}/${lossCap()}]`,
          { contractId: String(rec.id), pair: rec.sym, type: rec.type, amt: rec.amt, exp: rec.exp, mgIdx, step: stNow, lossCap: lossCap(), bal }
        );
      }
    } else if (!announcedSettled.has(rec.id)) {
      announcedSettled.add(rec.id);
      if (announcedSettled.size > 1000) announcedSettled.delete(announcedSettled.values().next().value);
      const prevSt = lastStep;
      const curSt = stepNow();
      lastStep = curSt;
      const ds = daySessions();
      const met = computeDayMetrics();
      const wr = ds.count > 0 ? Math.round((ds.wins * 1000) / ds.count) / 10 : 0;
      const balStr = bal !== null ? ` | Bal=$${Number(bal).toFixed(2)}` : "";
      emitEv("TRADE_SETTLED", "P1", "TRADE",
        `${rec.status} ${rec.sym} ${rec.type} $${rec.amt.toFixed(2)} -> ${fmtUsd(rec.profit)} [${mgTag}] | Day ${fmtUsd(ds.total)} (${ds.wins}W/${ds.losses}L ${wr}%)${balStr}`,
        { contractId: String(rec.id), pair: rec.sym, type: rec.type, amt: rec.amt, profit: rec.profit, status: rec.status, mgIdx, stepBefore: prevSt, stepAfter: curSt, lossCap: lossCap(), bal, todayPnl: ds.total, wins: ds.wins, losses: ds.losses, count: ds.count, wr, maxDd: met.maxDd, maxDdSess: met.maxDdSess, maxG: met.maxG, maxR: met.maxR }
      );
      if (met.maxDd >= lastMaxDd + 0.25) {
        const prevDd = lastMaxDd;
        lastMaxDd = met.maxDd;
        emitEv("NEW_MAX_DD", "P0", "RISK",
          `New Account Max Drawdown (Screen 1:1): $${met.maxDd.toFixed(2)} in S${met.maxDdSess} (was $${prevDd.toFixed(2)})`,
          { maxDd: met.maxDd, prevDd, sess: met.maxDdSess, todayPnl: ds.total, bal }
        );
      } else if (met.maxDd > lastMaxDd) {
        lastMaxDd = met.maxDd;
      }
      if (met.maxR >= 3 && met.maxR > lastMaxR) {
        lastMaxR = met.maxR;
        emitEv("STREAK_RECORD", "P1", "RISK", `New Max Red Streak today: ${met.maxR}R`, { kind: "RED", streak: met.maxR });
      } else if (met.maxG >= 4 && met.maxG > lastMaxG) {
        lastMaxG = met.maxG;
        emitEv("STREAK_RECORD", "P1", "RISK", `New Max Green Streak today: ${met.maxG}G`, { kind: "GREEN", streak: met.maxG });
      }
      const cap = lossCap(), wL = waitLosses();
      if (rec.status === "LOST" && prevSt >= cap - 1 && curSt === 0) {
        emitEv("MG_WIPEOUT_RESET", "P0", "MG",
          `MG WIPEOUT RESET: hit max loss cap (${cap}) on ${rec.sym} (${fmtUsd(rec.profit)}), ladder reset to Step 0`,
          { pair: rec.sym, lossCap: cap, profit: rec.profit, todayPnl: ds.total, bal }
        );
      } else if (rec.status === "LOST" && curSt > prevSt && curSt >= Math.max(wL + 1, 3)) {
        emitEv("MG_ESCALATION", "P0", "MG",
          `MG ESCALATION: Session stepped to ${curSt}/${cap} (real MG${Math.max(0, curSt - wL)}, next stake $${stake().toFixed(2)})`,
          { pair: rec.sym, step: curSt, prevStep: prevSt, realMg: Math.max(0, curSt - wL), nextStake: stake(), lossCap: cap }
        );
      }
    }
  }
  function history(to) {
    var req = { profit_table: 1, description: 1, sort: "DESC", limit: 500, date_from: String(histFrom()) };
    if (to) req.date_to = String(to);
    send(req, m => {
      if (!m.profit_table) {
        const hm = m.error && m.error.message ? m.error.message : "no profit_table";
        log("HISTORY_ERR", hm);
        emitEv("HISTORY_ERR", "P0", "TRADE", "Deriv profit_table error: " + hm, { error: hm }, { dedupeKey: "hist_err", dedupeMs: 20000 });
        if (++hfail >= 3) loaded = true;
        else setTimeout(() => { if (ws && ws.readyState === 1) history(to); }, 5000);
        return;
      }
      hfail = 0;
      if (!to) {
        const cut = histFrom() * 1000;
        for (const [id, tr] of trades) if (tr.status !== "OPEN" && tr.t < cut) trades.delete(id);
      }
      var list = m.profit_table.transactions || [];
      var minT = Infinity;
      for (const x of list) {
        track(Object.assign({ is_sold: 1, profit: x.sell_price - x.buy_price }, x));
        var pt = Number(x.purchase_time);
        if (pt > 0 && pt < minT) minT = pt;
      }
      if (list.length >= 500 && isFinite(minT) && (!to || minT < to)) history(minT);
      else {
        const wasLoaded = loaded;
        loaded = true;
        const met = computeDayMetrics();
        lastMaxDd = met.maxDd; lastMaxG = met.maxG; lastMaxR = met.maxR; lastStep = stepNow();
        if (!wasLoaded) {
          const ds = daySessions();
          emitEv("HISTORY_LOADED", "P2", "TRADE",
            `Deriv history synced: ${ds.count} settled (${ds.wins}W/${ds.losses}L, ${fmtUsd(ds.total)}), DD $${met.maxDd.toFixed(2)}`,
            { count: ds.count, wins: ds.wins, losses: ds.losses, todayPnl: ds.total, maxDd: met.maxDd, bal }
          );
        }
      }
    });
  }
  async function connect() {
    try {
      const headers = { "Deriv-App-ID": APP_ID, Authorization: "Bearer " + TOKEN };
      const j = await (await fetch(BASE + "/trading/v1/options/accounts", { headers })).json();
      const acc = (j.data || []).find(a => a.account_type === "demo");
      if (!acc) throw new Error("no demo account");
      const o = await (await fetch(BASE + "/trading/v1/options/accounts/" + acc.account_id + "/otp", { method: "POST", headers })).json();
      ws = new WebSocket(o.data.url);
      ws.on("open", () => {
        const isReconn = everConnected;
        everConnected = true;
        emitEv("TRADE_WS_UP", isReconn ? "P1" : "P2", "FEED", isReconn ? "Deriv trading WebSocket reconnected" : "Deriv trading WebSocket connected (demo)", { reconnected: isReconn, accountId: acc.account_id });
        send({ balance: 1, subscribe: 1 }); send({ proposal_open_contract: 1, subscribe: 1 }); history();
      });
      ws.on("message", raw => {
        let m; try { m = JSON.parse(raw); } catch { return; }
        if (m.balance) { bal = Number(m.balance.balance); cur = m.balance.currency || cur; }
        if (m.proposal_open_contract) track(m.proposal_open_contract);
        const f = cb[m.req_id]; if (f) { delete cb[m.req_id]; f(m); }
      });
      ws.on("error", e => { log("TRADE_WS", e.message); emitEv("TRADE_WS_ERR", "P0", "FEED", "Deriv trading WS error: " + e.message, { error: e.message }, { dedupeKey: "trd_ws_err", dedupeMs: 15000 }); });
      ws.on("close", () => { const wasL = loaded; ws = null; bal = null; loaded = false; hfail = 0; busy.clear(); pays.clear(); emitEv("TRADE_WS_DOWN", "P0", "FEED", "Deriv trading WebSocket disconnected; retrying in 3s", { wasLoaded: wasL }, { dedupeKey: "trd_ws_down", dedupeMs: 10000 }); setTimeout(connect, 3000); });
    } catch (e) { log("TRADE_AUTH", e.message); emitEv("TRADE_AUTH_ERR", "P0", "FEED", "Deriv trade auth failed: " + e.message, { error: e.message }, { dedupeKey: "trd_auth", dedupeMs: 20000 }); setTimeout(connect, 10000); }
  }
  function quote() {
    const now = Date.now(), lad = ladder(), steps = stepsNow();
    for (const x of heldSlots()) {
      const amt = lad[Math.min(lad.length - 1, Math.max(0, (steps[x.pair] || 0) - waitLosses()))];
      const type = ctx._isBuyDir(x) ? "CALL" : "PUT", dur = Math.max(minDurSec(), Number(x.c) || 0), key = type + "|" + dur + "|" + amt;
      const old = pays.get(x.pair);
      if (old && old.key === key && now - old.at < quoteCacheMs()) continue;
      const rec = { key, at: now, type, pct: old && old.type === type ? old.pct : null };
      const asked = send({ proposal: 1, amount: amt, basis: "stake", contract_type: type, currency: cur, duration: dur, duration_unit: "s", underlying_symbol: x.pair }, m => {
        const ask = Number(m.proposal && m.proposal.ask_price), pay = Number(m.proposal && m.proposal.payout);
        rec.pct = ask > 0 && pay > 0 ? Math.round((pay / ask - 1) * 100) : null;
        if (rec.pct === null) {
          const wk = "Q|" + x.pair + "|" + (m.error && m.error.message ? m.error.message : "no proposal");
          if (!warned.has(wk)) { warned.add(wk); if (warned.size > 500) warned.delete(warned.values().next().value); log("QUOTE_ERR", wk); }
          emitEv("QUOTE_ERR", "P0", "QUOTE", `Quote failed for ${x.pair} ${type}: ${m.error && m.error.message ? m.error.message : "no proposal"}`, { pair: x.pair, type, dur, amt, error: m.error && m.error.message ? m.error.message : "no proposal" }, { dedupeKey: "qerr|" + x.pair, dedupeMs: 30000 });
        } else if (rec.pct < minPay()) {
          if (coolSec() > 0) cooled.set(x.pair + "|" + type, Date.now() + coolSec() * 1000);
          emitEv("QUOTE_LOW_PAYOUT", "P1", "QUOTE", `Low payout on ${x.pair} ${type}: ${rec.pct}% < min ${minPay()}%`, { pair: x.pair, type, pct: rec.pct, minPay: minPay() }, { dedupeKey: "lowpay|" + x.pair + "|" + type, dedupeMs: 30000 });
        } else {
          cooled.delete(x.pair + "|" + type);
        }
      });
      if (!asked) return;
      pays.set(x.pair, rec);
    }
  }
  function blocker() {
    if (!on()) return "AUTO OFF";
    const rb = riskBlocker();
    if (rb) return rb;
    if (!ws || ws.readyState !== 1) return "NO CONNECTION";
    if (!loaded) return "HISTORY NOT LOADED";
    if (inFlight()) return "TRADE OPEN";
    return "";
  }
  function note(x, id, why) {
    whyMap[kindOf(x)] = { pair: x.pair, why: why, at: Date.now() };
    const wk = "S|" + id + "|" + why;
    if (warned.has(wk)) return;
    warned.add(wk);
    if (warned.size > 500) warned.delete(warned.values().next().value);
    log("SKIP", x.pair + " " + x.type + " " + why);
    emitEv("TRADE_SKIPPED", stepNow() >= waitLosses() ? "P1" : "P2", "QUOTE", `Skipped ${x.pair} ${x.type}: ${why}`, { pair: x.pair, type: x.type, col: x.col, why, step: stepNow(), waitLosses: waitLosses() }, { dedupeKey: "skip|" + x.pair + "|" + why, dedupeMs: 15000 });
  }
  function buy(x, dur) {
    if (blocker()) return false;
    const type = ctx._isBuyDir(x) ? "CALL" : "PUT", amt = stake(x.pair);
    const sent = send({ buy: "1", price: Math.round(amt * priceSlipMult() * 100) / 100, parameters: { amount: amt, basis: "stake", contract_type: type, currency: cur, duration: dur, duration_unit: "s", underlying_symbol: x.pair } }, m => {
      busy.delete(x.pair);
      if (m.error || !m.buy) { const bem = (m.error && m.error.message) || "buy rejected"; emitEv("BUY_ERR", "P0", "TRADE", `BUY REJECTED on ${x.pair} ${type} $${amt.toFixed(2)}: ${bem}`, { pair: x.pair, type, amt, dur, error: bem }); return log("BUY_ERR", bem); }
      track({ contract_id: m.buy.contract_id, underlying_symbol: x.pair, contract_type: type, buy_price: amt, date_expiry: Math.floor(Date.now() / 1000) + dur });
      send({ proposal_open_contract: 1, contract_id: m.buy.contract_id, subscribe: 1 });
      log("BUY", `${x.pair} ${type} ${amt} for ${dur}s`);
    });
    if (sent) busy.add(x.pair);
    return !!sent;
  }
  function tick() {
    const d = data(), c = settings.getValues(), now = Math.floor(Date.now() / 1000);
    ctx.currentStartTsUtc = d.day; ctx._ssMin = Number(c.ssMin); ctx._phantomGreen = phantomGreenNow(); ctx._preRollSec = preRollNow();
    for (const p of pairs) { ctx.allPairData[p] = { prices: d.dayTicks[p] }; ctx._preRoll[p] = { ts: d.day, a: d.preTicks[p] }; }
    const sess = ctx._lsSess(now, Number(c.ssMin));
    const opt = {
      scanLv: scanLvNow(), minC1: minC1Now(), minPct: minPctNow(),
      sigDir: sigDirNow(), rankMode: rankModeNow(),
      phantomGreen: phantomGreenNow(), oddCycleSkip: oddCycleSkipNow(), preRollSec: preRollNow()
    };
    const rsig = [c.minC, c.maxC, c.ssMin, c.r0Only ? 1 : 0, opt.scanLv, opt.minC1, opt.minPct, opt.sigDir, opt.rankMode, opt.phantomGreen ? 1 : 0, opt.oddCycleSkip ? 1 : 0, opt.preRollSec, d.day].join("|"), key = rsig + "|" + sess;
    const bfNow = typeof d.bfSeq === "number" ? d.bfSeq : -1;
    const scanIntSec = Math.max(5, Number(c.scanInt) || 30);
    if (nextScan > now + scanIntSec) nextScan = now + scanIntSec;
    if (d.ready.length && (key !== sig || bfNow !== lastBfSeq || now >= nextScan)) {
      var reset = key !== sig;
      sig = key; lastBfSeq = bfNow; res = null; nextScan = now + scanIntSec;
      if (reset) { topLock = null; slots.clear(); cooled.clear(); }
      const n = Math.min(86400, now - d.day + 1);
      self.onmessage({ data: { id: 1, pairs: d.ready.map(p => ({ pair: p, day: d.dayTicks[p].subarray(0, n), off: 0, pre: d.preTicks[p] })), dayEpoch: d.day, minC: Number(c.minC), maxC: Number(c.maxC), ssMin: Number(c.ssMin), sess, r0Only: !!c.r0Only, rsig, nowS: now, opt } });
      enrichCandRisk(d, now, opt);
    }
    lockSlots(d.day, now, sess, d, opt);
    if (lastSess !== -1 && sess !== lastSess) {
      const dsR = daySessions();
      emitEv("SESSION_ROLLOVER", "P1", "TRADE", `Session rolled S${lastSess} -> S${sess} (${sessionMin()}m) | Today ${fmtUsd(dsR.total)}`, { prevSess: lastSess, newSess: sess, ssMin: sessionMin(), todayPnl: dsR.total });
      lastStep = stepNow();
    }
    lastSess = sess;
    const curRb = riskBlocker();
    if (curRb !== lastRiskBlock) {
      const prevRb = lastRiskBlock;
      lastRiskBlock = curRb;
      emitEv("RISK_BLOCK_CHANGED", "P0", "RISK",
        curRb ? `RISK GUARD TRIGGERED: ${curRb} (Day PnL ${fmtUsd(dayPnl())})` : `Risk guard cleared (was ${prevRb})`,
        { riskBlock: curRb, prevRiskBlock: prevRb, dayPnl: dayPnl(), dailyTp: dailyTpNow(), dailySl: dailySlNow() }
      );
    }
    const curTopKey = topLock ? (topLock.pair + "|" + topLock.type + "|" + topLock.col + "|C" + topLock.c + "|R" + topLock.r + "|X" + topLock.s1) : "";
    if (curTopKey && curTopKey !== lastTopKey) {
      lastTopKey = curTopKey;
      const topMr = (typeof topLock.maxRed === "number" && Number.isFinite(topLock.maxRed)) ? topLock.maxRed : "-";
      const topHv = (typeof topLock.hVal === "number" && Number.isFinite(topLock.hVal)) ? topLock.hVal : "-";
      emitEv("TOP_LOCK_CHANGED", "P2", "SIGNAL",
        `Top signal locked: ${topLock.pair} ${topLock.type}-${topLock.col} C${topLock.c} R${topLock.r} X${topLock.s1} (R${topMr}/H${topHv} ${topLock.pct}% ${topLock.c1}/${topLock.c2})`,
        { pair: topLock.pair, type: topLock.type, col: topLock.col, c: topLock.c, r: topLock.r, s1: topLock.s1, c1: topLock.c1, c2: topLock.c2, pct: topLock.pct, maxRed: topLock.maxRed, hVal: topLock.hVal, permLock: !!topLock.permLock }
      );
    }
    if (topLock && Number(topLock.c) > 0) {
      const plWatch = ctx._champPlan(topLock);
      if (plWatch && plWatch.kind === "FUT") {
        const etaSec = (d.day + plWatch.idx) - now;
        const appKey = curTopKey + "|" + (d.day + plWatch.idx);
        if (etaSec > 0 && etaSec <= 10 && appKey !== lastApproachKey) {
          lastApproachKey = appKey;
          const stW = stepNow(), wL = waitLosses(), isReal = stW >= wL;
          emitEv("SIGNAL_APPROACHING", "P2", "SIGNAL",
            `${topLock.pair} ${ctx._isBuyDir(topLock) ? "CALL" : "PUT"} firing in ${etaSec}s (${isReal ? "REAL $" + stake().toFixed(2) : "VIRTUAL " + (stW + 1) + "/" + wL})`,
            { pair: topLock.pair, dir: ctx._isBuyDir(topLock) ? "CALL" : "PUT", etaSec, isReal, step: stW, waitLosses: wL, stake: isReal ? stake() : 0 }
          );
        }
      }
    }
    const vGrace = virtGraceSec();
    for (let vi = vpend.length - 1; vi >= 0; vi--) {
      const v = vpend[vi];
      if (v.day !== d.day) { vpend.splice(vi, 1); continue; }
      if (now - d.day <= v.xi + vGrace) continue;
      vpend.splice(vi, 1);
      const ex = pxAt(d.dayTicks[v.pair], v.xi);
      if (!(v.entry > 0) || !(ex > 0) || v.xi > 86399) continue;
      const win = v.up ? ex > v.entry : ex < v.entry;
      virt.push({ t: v.t, exp: v.day + v.xi, sym: v.pair, st: win ? "WON" : "LOST", n: v.n || 1 });
      if (virt.length > 500) virt.shift();
      log("VIRTUAL", v.pair + " " + (win ? "WON" : "LOST"));
      const nextSt = stepNow(), wLim = waitLosses();
      lastStep = nextSt;
      const realArmed = (!win && wLim > 0 && nextSt === wLim);
      emitEv("VIRTUAL_SETTLED", "P1", "VIRTUAL",
        `VIRTUAL ${win ? "WON" : "LOST"} on ${v.pair} (skip ${v.n || 1}/${wLim}, next step ${nextSt}/${lossCap()})${realArmed ? " -> REAL BET ARMED!" : ""}`,
        { pair: v.pair, outcome: win ? "WON" : "LOST", waitNum: v.n || 1, waitTotal: wLim, entry: v.entry, exit: ex, nextStep: nextSt, realArmed }
      );
      if (realArmed) {
        emitEv("REAL_BET_ARMED", "P0", "MG",
          `REAL BET ARMED: ${wLim}/${wLim} virtual skips lost on ${v.pair} — next signal fires REAL $${stake().toFixed(2)} (MG0)`,
          { pair: v.pair, step: nextSt, waitLosses: wLim, nextStake: stake(), lossCap: lossCap() }
        );
      }
    }
    const maxA = maxAgeSec(), eTol = earlySec();
    for (var x of heldSlots()) {
      if (now < (locks.get(x.pair) || 0) || inFlight()) continue;
      var pl = x.c > 0 ? ctx._champPlan(x) : null;
      if (!pl || pl.kind !== "FIRED") continue;
      var start = d.day + pl.idx, left = pl.idx + Number(x.c) - pl.nowSec;
      var id = [x.pair, x.type, x.col, x.c, x.r, start].join("|");
      if (now - start > maxA || now < start - eTol || !(left > 0) || done.has(id)) continue;
      var sc = stepNow();
      if (sc < waitLosses()) {
        var vwhy = !on() ? "AUTO OFF" : (riskBlocker() || (!loaded ? "HISTORY NOT LOADED" : ""));
        if (vwhy) { note(x, id, vwhy); continue; }
        vpend.push({ pair: x.pair, up: !!ctx._isBuyDir(x), t: now * 1000, day: d.day, xi: pl.idx + Number(x.c), entry: pxAt(d.dayTicks[x.pair], now - d.day), n: sc + 1 });
        delete whyMap[kindOf(x)];
        done.add(id); if (done.size > 1000) done.delete(done.values().next().value);
        locks.set(x.pair, start + Number(x.c));
        log("VIRTUAL", id + " wait " + (sc + 1) + "/" + waitLosses());
        emitEv("VIRTUAL_OPEN", "P1", "VIRTUAL", `VIRTUAL SKIP ${sc + 1}/${waitLosses()} opened on ${x.pair} ${ctx._isBuyDir(x) ? "CALL" : "PUT"} (${x.c}s)`, { pair: x.pair, dir: ctx._isBuyDir(x) ? "CALL" : "PUT", waitNum: sc + 1, waitTotal: waitLosses(), dur: Number(x.c) || 0, end: d.day + pl.idx + Number(x.c) });
        continue;
      }
      var dir = ctx._isBuyDir(x) ? "CALL" : "PUT", q = pays.get(x.pair), why = "";
      if (!q || q.type !== dir) why = "WAIT QUOTE";
      else if (!(q.pct >= minPay())) why = q.pct === null ? "QUOTE ERR" : "PAYOUT " + q.pct + "% < " + minPay() + "%";
      else why = blocker();
      if (why) { note(x, id, why); continue; }
      if (!buy(x, Math.max(minDurSec(), Math.floor(left)))) { note(x, id, "BUY NOT SENT"); continue; }
      delete whyMap[kindOf(x)];
      done.add(id); if (done.size > 1000) done.delete(done.values().next().value);
      locks.set(x.pair, start + Number(x.c));
      log("SIGNAL", id);
      emitEv("SIGNAL_FIRED", "P2", "SIGNAL", `Signal fired & sent: ${x.pair} ${dir} C${x.c} R${x.r} ($${stake().toFixed(2)})`, { id, pair: x.pair, dir, c: x.c, r: x.r, amt: stake(), step: sc });
    }
  }
  return {
    start() {
      if (TOKEN && APP_ID) connect(); else log("TRADE", "API_TOKEN / DERIV_APP_ID not set: scan only");
      setInterval(() => { try { tick(); quote(); } catch (e) { log("SCAN_ERR", e.message); emitEv("SCAN_ERR", "P0", "SIGNAL", "Trader tick/quote error: " + e.message, { error: e.message }, { dedupeKey: "scan_err", dedupeMs: 15000 }); } }, 1000);
      setInterval(() => send({ ping: 1 }), 30000);
      setInterval(history, 60000);
    },
    rescan() { nextScan = 0; },
    setStake(v) { return settings.apply({ stake: v }, { source: "control" }); },
        journal: () => {
      if (!loaded) return null;
      const base = baseStake(), mult = Number(cfg().mgMult) || 2.3, cut = day0() * 1000;
      const level = amt => amt > base && mult > 1 ? Math.round(Math.log(amt / base) / Math.log(mult)) : 0;
      return [...trades.values()].filter(t => t.t >= cut && (t.status === "WON" || t.status === "LOST"))
        .sort((a, b) => a.t - b.t).map(t => Object.assign({ mg: level(t.amt) }, t));
    },
    board: () => {
      var d = data(), now = Math.floor(Date.now() / 1000);
      if (!res || res.dayEpoch !== d.day || !Array.isArray(res.cand)) return { ok: true, scanning: true, pairs, cells: [], signalCount: 0 };
      var cells = [], pi, ti, ci, p, type, col, x, isLock, pl, fired, fut, bet, rk, cell, eligible, top, st;
      var types = ["REV", "MOM"], cols = ["G", "R"];
      var isPinned = !!(topLock && (inFlight() || keepPinned(topLock)));
      for (pi = 0; pi < pairs.length; pi++) {
        p = pairs[pi];
        eligible = [];
        for (ti = 0; ti < types.length; ti++) {
          type = types[ti];
          for (ci = 0; ci < cols.length; ci++) {
            col = cols[ci];
            isLock = !!(topLock && topLock.pair === p && topLock.type === type && topLock.col === col);
            x = isLock ? topLock : res.cand.find(function (v) { return v.pair === p && v.type === type && v.col === col; });
            if (!x) continue;
            pl = ctx._champPlan(x);
            fired = freshFire(pl, d.day, now);
            fut = !!pl && pl.kind === "FUT";
            bet = ctx._isBuyDir(x) ? "RISE" : "FALL";
            if (typeof x.maxRed !== "number" || typeof x.hVal !== "number") {
              rk = calcSigRisk(x, d, now);
              x.maxRed = rk.maxRed;
              x.hVal = rk.hVal;
            }
            st = isLock ? "LOCK" : (payBlocked(x) ? "PAY" : "OK");
            cell = { pair: p, type: type, col: col, bet: bet, c: x.c, r: x.r, s1: x.s1, s2: x.s2, c1: x.c1, c2: x.c2, pct: x.pct, sc: x.sc, sess: x.sess, first: x.first || x.fs, state: st,
              pinned: isLock && isPinned,
              maxRed: typeof x.maxRed === "number" ? x.maxRed : null,
              hVal: typeof x.hVal === "number" ? x.hVal : null,
              eta: fired ? 0 : (fut ? Math.max(0, d.day + pl.idx - now) : null) };
            cells.push(cell);
            eligible.push({ cell: cell, x: x });
          }
        }
        eligible.sort(function (a, b) { return rankByRisk(a.x, b.x); });
        if (eligible[0]) eligible[0].cell.best = true;
      }
      cells.sort(function (a, b) {
        var al = a.state === "LOCK" ? 0 : 1, bl = b.state === "LOCK" ? 0 : 1;
        return (al - bl) || rankByRisk(a, b);
      });
      if (!topLock && cells[0]) cells[0].state = "LOCK";
      top = topLock || cells[0] || null;
      return { ok: true, scanning: false, pairs, cells, signalCount: cells.length, king: top ? { pair: top.pair, type: top.type, col: top.col, c: top.c, r: top.r, s1: top.s1, pinned: isPinned, maxRed: typeof top.maxRed === "number" ? top.maxRed : null, hVal: typeof top.hVal === "number" ? top.hVal : null } : null };
    },
    view: () => {
      const out = _viewBaseRef();
      if (out && out.runtime) out.runtime.signalCount = boardSignalCount(data());
      return out;
    },
    _viewBase: _viewBaseRef = () => {
      const all = heldSlots(), tp = all[0] || null;
      const toSig = s => ({ pair: s.pair, c: s.c, r: s.r, s1: s.s1, s2: s.s2, c1: s.c1, c2: s.c2, pct: s.pct, sc: s.sc, maxRed: typeof s.maxRed === "number" ? s.maxRed : null, hVal: typeof s.hVal === "number" ? s.hVal : null, col: s.col, type: s.type, sess: s.sess, first: s.first, since: s.since, locked: true, permLock: !!s.permLock });
      const pay = Object.fromEntries([...pays].map(([p, q]) => [p, { type: q.type, pct: q.pct, low: q.pct !== null && q.pct < minPay() }]));
      const lad = ladder(), curStep = stepNow(), steps = stepsNow();
      const live = today().find(t => t.status === "OPEN" && Date.now() / 1000 < t.exp + 30);
      const mgPair = live ? live.sym : (tp ? tp.pair : "");
      const vOut = vpend.map(v => ({ pair: v.pair, up: v.up, end: v.day + v.xi, step: v.n || (curStep + 1) }));
      const mg = { mgMult: Number(cfg().mgMult), mgSteps: lossCap(), mgWait: waitLosses(), mgPayout: minPay(), ladder: lad, steps, pair: mgPair, step: curStep, virtual: vOut };
      const locks2 = Object.fromEntries([...slots].map(([k, s]) => [k, toSig(s)]));
      const whyOut = {};
      for (const k of Object.keys(whyMap)) if (Date.now() - whyMap[k].at < 5000) whyOut[k] = { pair: whyMap[k].pair, why: whyMap[k].why };
      const skips = virt
        .filter(v => v.t >= day0() * 1000)
        .map(v => ({ t: v.t, exp: v.exp || Math.floor(v.t / 1000), sym: v.sym, st: v.st, n: v.n || 1 }));
      const cNow = cfg(), dNow = data();
      const runtime = {
        settingsVer: typeof settings.getVersion === "function" ? settings.getVersion() : 0,
        pairCount: pairs.length,
        readyCount: Array.isArray(dNow.ready) ? dNow.ready.length : 0,
        activePairs: Array.isArray(cNow.pairs) ? cNow.pairs.length : 0,
        pairsKey: Array.isArray(cNow.pairs) ? cNow.pairs.join(",") : "",
        minC: Number(cNow.minC) || 30,
        maxC: Number(cNow.maxC) || 30,
        scanInt: Math.max(5, Number(cNow.scanInt) || 30),
        ssMin: sessionMin(),
        r0Only: !!cNow.r0Only,
        autoTrade: on(),
        stake: baseStake(),
        mgMult: Number(cNow.mgMult) || 2.3,
        mgWait: waitLosses(),
        mgSteps: lossCap(),
        mgPayout: minPay(),
        scanLv: scanLvNow(),
        minC1: minC1Now(),
        minPct: minPctNow(),
        sigDir: sigDirNow(),
        rankMode: rankModeNow(),
        phantomGreen: phantomGreenNow(),
        oddCycleSkip: oddCycleSkipNow(),
        preRollSec: preRollNow(),
        pinCap: pinCapNow(),
        maxAge: maxAgeSec(),
        earlySec: earlySec(),
        coolSec: coolSec(),
        lowPayWin: Math.round(lowPayWinMs() / 1000),
        quoteCache: Math.round(quoteCacheMs() / 1000),
        minDur: minDurSec(),
        inFlightExp: inFlightExpSec(),
        virtGrace: virtGraceSec(),
        pxLookback: pxLookbackSec(),
        priceSlip: priceSlipMult(),
        dailyTp: dailyTpNow(),
        dailySl: dailySlNow(),
        dayPnl: dayPnl(),
        riskBlock: riskBlocker(),
        inStreak: curStep > 0,
        lockedCount: all.length,
        topKey: tp ? (tp.pair + "|" + tp.type + "|" + tp.col + "|C" + tp.c + "|R" + tp.r + "|X" + tp.s1) : ""
      };
      return { bal, cur, stake: baseStake(), mg, auto: on(), trades: today().sort((a, b) => b.t - a.t), skips, sessions: daySessions(), top: tp ? toSig(tp) : null, locked: all.map(toSig), slots: locks2, pay, why: whyOut, runtime };
    }
  };
};
