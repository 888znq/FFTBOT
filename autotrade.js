"use strict";
// Server-side scanner and DEMO-account trader.
// Every trade setting (autoTrade, stake, pairs, mgMult, mgSteps, mgPayout) is read LIVE from the settings store,
// so a change made on the bottom bar applies on the very next tick.
// PARITY RULE for every future patch: any trade control or trade figure added to the page must be applied here on the server in the same patch.
// Never ship a display-only or simulated trading feature.
const fs = require("fs"), path = require("path"), vm = require("vm"), WebSocket = require("ws");
const BASE = "https://api.derivws.com", MIN_AMT = 0.35, MAX_AGE = 3;

exports.create = function ({ pairs, log, settings, data }) {
  const APP_ID = process.env.DERIV_APP_ID || "", TOKEN = process.env.API_TOKEN || "";
  const cfg = () => settings.getValues();
  const on = () => cfg().autoTrade === true;
  const baseStake = () => { const s = Number(cfg().stake); return s >= MIN_AMT ? s : MIN_AMT; };
  const minPay = () => Number(cfg().mgPayout) || 88;
  let ws = null, bal = null, cur = "USD", rid = 1;
  let loaded = false, res = null, nextScan = 0, sig = "";
  const trades = new Map(), cb = {}, done = new Set(), busy = new Set(), locks = new Map(), pairLocks = new Map(), pays = new Map();
  const slots = { REV: null, MOM: null }, cooled = new Map();
  const whyMap = {}, warned = new Set();
  let hfail = 0;
  const virt = [], vpend = [];
  const self = {};
  const ctx = vm.createContext({ self, allPairData: {}, _preRoll: {}, currentStartTsUtc: 0, _ssMin: 1440, _ssSel: 1 });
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
  const lowPay = x => { const q = pays.get(x.pair); return !!q && Date.now() - q.at < lowPayWinMs() && q.type === (ctx._isBuyDir(x) ? "CALL" : "PUT") && q.pct !== null && q.pct < minPay(); };
  const heldSlots = () => [slots.REV, slots.MOM].filter(Boolean).sort(ctx._lsPbRank);
  const freshFire = (pl, day, now) => !!pl && pl.kind === "FIRED" && now - (day + pl.idx) <= maxAgeSec();
  const isX1X2 = x => {
    if (!x) return false;
    const lv = scanLvNow(), dir = sigDirNow();
    return Number(x.s1) >= 1 && Number(x.s1) <= lv && Number(x.s2) === Number(x.s1) + 1 && (dir === "ALL" || x.type === dir);
  };
  // Strict single-signal lock: hold ONLY the single overall #1 top signal so Martingale focuses on one sequence.
  function armPairs(day, now) {
    const ok = cfg().pairs;
    for (const [p, s] of pairLocks) {
      if (s.until) {
        if (now >= s.until && !busy.has(p) && !open(p) && !virtOpen(p)) {
          if (!keepPinned(s)) { pairLocks.delete(p); continue; }
          delete s.until;
        } else {
          continue;
        }
      }
      const pl = ctx._champPlan(s);
      if (!isX1X2(s) || lowPay(s) || !ok.includes(p)) pairLocks.delete(p);
      else if (freshFire(pl, day, now)) s.until = day + pl.idx + Number(s.c);
      else if (!pl || pl.kind !== "FUT") pairLocks.delete(p);
    }
    const pinnedList = [...pairLocks.entries()]
      .filter(([p, s]) => s.until || busy.has(p) || open(p) || virtOpen(p) || keepPinned(s))
      .sort((a, b) => ctx._lsPbRank(a[1], b[1]));
    if (pinnedList.length > 0) {
      const keepPair = pinnedList[0][0];
      for (const p of [...pairLocks.keys()]) if (p !== keepPair) pairLocks.delete(p);
      return;
    }
    const pool = res && Array.isArray(res.cand) ? res.cand : [];
    const cands = [];
    for (const x of pool) {
      if (!(x.c > 0) || !isX1X2(x) || !ok.includes(x.pair) || lowPay(x)) continue;
      if (now < (cooled.get(x.pair + "|" + ctx._isBuyDir(x)) || 0) || now < (locks.get(x.pair) || 0) || busy.has(x.pair) || open(x.pair) || virtOpen(x.pair)) continue;
      const pl = ctx._champPlan(x), fired = freshFire(pl, day, now);
      if (fired || (pl && pl.kind === "FUT")) cands.push({ x, pl, fired, held: false });
    }
    for (const [, s] of pairLocks) cands.push({ x: s, pl: null, fired: false, held: true });
    cands.sort((a, b) => ctx._lsPbRank(a.x, b.x));
    const best = cands[0] || null;
    if (!best) { pairLocks.clear(); return; }
    for (const p of [...pairLocks.keys()]) if (p !== best.x.pair) pairLocks.delete(p);
    if (!best.held) {
      pairLocks.set(best.x.pair, Object.assign({}, best.x, { since: now }, best.fired ? { until: day + best.pl.idx + Number(best.x.c) } : null));
    }
  }
  // Single active top slot across REV/MOM: follows the 1 locked top signal exclusively.
  function holdSlots(day, now) {
    const ok = cfg().pairs, types = ["REV", "MOM"];
    for (const type of types) {
      const s = slots[type];
      if (!s) continue;
      if (s.until) {
        if (now >= s.until && !busy.has(s.pair) && !open(s.pair) && !virtOpen(s.pair)) {
          if (!keepPinned(s)) { slots[type] = null; continue; }
          delete s.until;
        } else {
          continue;
        }
      }
      const pl = ctx._champPlan(s);
      if (lowPay(s)) { cooled.set(s.pair + "|" + ctx._isBuyDir(s), now + coolSec()); slots[type] = null; }
      else if (!ok.includes(s.pair) || !isX1X2(s)) slots[type] = null;
      else if (!["c", "r", "type", "col", "s1"].every(k => (pairLocks.get(s.pair) || {})[k] === s[k])) slots[type] = null;
      else if (freshFire(pl, day, now)) s.until = day + pl.idx + Number(s.c);
      else if (!pl || pl.kind !== "FUT") slots[type] = null;
    }
    const active = heldSlots();
    if (active.length > 0) {
      const keep = active[0];
      slots[keep.type === "REV" ? "MOM" : "REV"] = null;
      return;
    }
    const top = [...pairLocks.values()].sort(ctx._lsPbRank)[0] || null;
    if (!top || !(top.c > 0) || !ok.includes(top.pair) || lowPay(top) || !isX1X2(top)) return;
    if (now < (cooled.get(top.pair + "|" + ctx._isBuyDir(top)) || 0) || now < (locks.get(top.pair) || 0) || busy.has(top.pair) || open(top.pair) || virtOpen(top.pair)) return;
    const pl = ctx._champPlan(top), fired = freshFire(pl, day, now);
    if (!fired && !(pl && pl.kind === "FUT")) return;
    slots[top.type] = Object.assign({}, top, fired ? { until: day + pl.idx + Number(top.c) } : null);
    slots[top.type === "REV" ? "MOM" : "REV"] = null;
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
    trades.set(c.contract_id, {
      id: c.contract_id, t, sym: c.underlying_symbol || old.sym || pairs.find(p => String(c.shortcode || "").toUpperCase().includes("_" + p.toUpperCase() + "_")) || "-",
      type: c.contract_type || old.type || String(c.shortcode || "").split("_")[0],
      amt: Number(c.buy_price || old.amt || 0), exp: Number(c.date_expiry || old.exp || c.sell_time || 0),
      live: Number(c.profit || 0), profit, status: over ? (profit > 0 ? "WON" : "LOST") : "OPEN"
    });
  }
  function history(to) {
    var req = { profit_table: 1, description: 1, sort: "DESC", limit: 500, date_from: String(histFrom()) };
    if (to) req.date_to = String(to);
    send(req, m => {
      if (!m.profit_table) {
        log("HISTORY_ERR", m.error && m.error.message ? m.error.message : "no profit_table");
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
      else loaded = true;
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
      ws.on("open", () => { send({ balance: 1, subscribe: 1 }); send({ proposal_open_contract: 1, subscribe: 1 }); history(); });
      ws.on("message", raw => {
        let m; try { m = JSON.parse(raw); } catch { return; }
        if (m.balance) { bal = Number(m.balance.balance); cur = m.balance.currency || cur; }
        if (m.proposal_open_contract) track(m.proposal_open_contract);
        const f = cb[m.req_id]; if (f) { delete cb[m.req_id]; f(m); }
      });
      ws.on("error", e => log("TRADE_WS", e.message));
      ws.on("close", () => { ws = null; bal = null; loaded = false; hfail = 0; busy.clear(); pays.clear(); setTimeout(connect, 3000); });
    } catch (e) { log("TRADE_AUTH", e.message); setTimeout(connect, 10000); }
  }
  function quote() {
    const now = Date.now(), lad = ladder(), steps = stepsNow();
    const held = heldSlots(), used = new Set(held.map(s => s.pair));
    let n = 0;
    for (const x of held.concat([...pairLocks.values()].filter(s => !used.has(s.pair)))) {
      if (n >= 4) break;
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
        }
      });
      if (!asked) return;
      pays.set(x.pair, rec);
      n++;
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
    whyMap[x.type] = { pair: x.pair, why: why, at: Date.now() };
    const wk = "S|" + id + "|" + why;
    if (warned.has(wk)) return;
    warned.add(wk);
    if (warned.size > 500) warned.delete(warned.values().next().value);
    log("SKIP", x.pair + " " + x.type + " " + why);
  }
  function buy(x, dur) {
    if (blocker()) return false;
    const type = ctx._isBuyDir(x) ? "CALL" : "PUT", amt = stake(x.pair);
    const sent = send({ buy: "1", price: Math.round(amt * priceSlipMult() * 100) / 100, parameters: { amount: amt, basis: "stake", contract_type: type, currency: cur, duration: dur, duration_unit: "s", underlying_symbol: x.pair } }, m => {
      busy.delete(x.pair);
      if (m.error || !m.buy) return log("BUY_ERR", m.error && m.error.message);
      track({ contract_id: m.buy.contract_id, underlying_symbol: x.pair, contract_type: type, buy_price: amt, date_expiry: Math.floor(Date.now() / 1000) + dur });
      send({ proposal_open_contract: 1, contract_id: m.buy.contract_id, subscribe: 1 });
      log("BUY", `${x.pair} ${type} ${amt} for ${dur}s`);
    });
    if (sent) busy.add(x.pair);
    return !!sent;
  }
  function tick() {
    const d = data(), c = settings.getValues(), now = Math.floor(Date.now() / 1000);
    ctx.currentStartTsUtc = d.day; ctx._ssMin = Number(c.ssMin); ctx._phantomGreen = phantomGreenNow();
    for (const p of pairs) { ctx.allPairData[p] = { prices: d.dayTicks[p] }; ctx._preRoll[p] = { ts: d.day, a: d.preTicks[p] }; }
    const sess = ctx._lsSess(now, Number(c.ssMin));
    const opt = {
      scanLv: scanLvNow(), minC1: minC1Now(), minPct: minPctNow(),
      sigDir: sigDirNow(), rankMode: rankModeNow(),
      phantomGreen: phantomGreenNow(), oddCycleSkip: oddCycleSkipNow(), preRollSec: preRollNow()
    };
    const rsig = [c.minC, c.maxC, c.ssMin, c.r0Only ? 1 : 0, opt.scanLv, opt.minC1, opt.minPct, opt.sigDir, opt.rankMode, opt.phantomGreen ? 1 : 0, opt.oddCycleSkip ? 1 : 0, opt.preRollSec, d.day].join("|"), key = rsig + "|" + sess;
    if (d.ready.length && (key !== sig || now >= nextScan)) {
      var reset = key !== sig;
      sig = key; res = null; nextScan = now + Math.max(5, Number(c.scanInt) || 30);
      if (reset) { pairLocks.clear(); cooled.clear(); slots.REV = null; slots.MOM = null; }
      const n = Math.min(86400, now - d.day + 1);
      self.onmessage({ data: { id: 1, pairs: d.ready.map(p => ({ pair: p, day: d.dayTicks[p].subarray(0, n), off: 0, pre: d.preTicks[p] })), dayEpoch: d.day, minC: Number(c.minC), maxC: Number(c.maxC), ssMin: Number(c.ssMin), sess, r0Only: !!c.r0Only, rsig, nowS: now, opt } });
    }
    armPairs(d.day, now);
    holdSlots(d.day, now);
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
        delete whyMap[x.type];
        done.add(id); if (done.size > 1000) done.delete(done.values().next().value);
        locks.set(x.pair, start + Number(x.c));
        log("VIRTUAL", id + " wait " + (sc + 1) + "/" + waitLosses());
        continue;
      }
      var dir = ctx._isBuyDir(x) ? "CALL" : "PUT", q = pays.get(x.pair), why = "";
      if (!q || q.type !== dir) why = "WAIT QUOTE";
      else if (!(q.pct >= minPay())) why = q.pct === null ? "QUOTE ERR" : "PAYOUT " + q.pct + "% < " + minPay() + "%";
      else why = blocker();
      if (why) { note(x, id, why); continue; }
      if (!buy(x, Math.floor(left))) { note(x, id, "BUY NOT SENT"); continue; }
      delete whyMap[x.type];
      done.add(id); if (done.size > 1000) done.delete(done.values().next().value);
      locks.set(x.pair, start + Number(x.c));
      log("SIGNAL", id);
    }
  }
  return {
    start() {
      if (TOKEN && APP_ID) connect(); else log("TRADE", "API_TOKEN / DERIV_APP_ID not set: scan only");
      setInterval(() => { try { tick(); quote(); } catch (e) { log("SCAN_ERR", e.message); } }, 1000);
      setInterval(() => send({ ping: 1 }), 30000);
      setInterval(history, 60000);
    },
    setStake(v) { return settings.apply({ stake: v }, { source: "control" }); },
        journal: () => {
      if (!loaded) return null;
      const base = baseStake(), mult = Number(cfg().mgMult) || 2.3, cut = day0() * 1000;
      const level = amt => amt > base && mult > 1 ? Math.round(Math.log(amt / base) / Math.log(mult)) : 0;
      return [...trades.values()].filter(t => t.t >= cut && (t.status === "WON" || t.status === "LOST"))
        .sort((a, b) => a.t - b.t).map(t => Object.assign({ mg: level(t.amt) }, t));
    },
    view: () => {
      const all = [...pairLocks.values()].sort(ctx._lsPbRank);
      const tp = heldSlots()[0] || all[0] || null;
      const toSig = s => ({ pair: s.pair, c: s.c, r: s.r, s1: s.s1, s2: s.s2, c1: s.c1, c2: s.c2, pct: s.pct, sc: s.sc, col: s.col, type: s.type, sess: s.sess, first: s.first, since: s.since, locked: true });
      const pay = Object.fromEntries([...pays].map(([p, q]) => [p, { type: q.type, pct: q.pct, low: q.pct !== null && q.pct < minPay() }]));
      const lad = ladder(), curStep = stepNow(), steps = stepsNow();
      const live = today().find(t => t.status === "OPEN" && Date.now() / 1000 < t.exp + 30);
      const mgPair = live ? live.sym : (tp ? tp.pair : "");
      const vOut = vpend.map(v => ({ pair: v.pair, up: v.up, end: v.day + v.xi, step: v.n || (curStep + 1) }));
      const mg = { mgMult: Number(cfg().mgMult), mgSteps: lossCap(), mgWait: waitLosses(), mgPayout: minPay(), ladder: lad, steps, pair: mgPair, step: curStep, virtual: vOut };
      const locks2 = { REV: slots.REV ? toSig(slots.REV) : null, MOM: slots.MOM ? toSig(slots.MOM) : null };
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
