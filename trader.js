"use strict";

const WebSocket = require("ws");

const PUBLIC_WS_URL = "wss://api.derivws.com/trading/v1/options/ws/public?app_id=1089";
const FB_URL = "https://system-data-bf026-default-rtdb.asia-southeast1.firebasedatabase.app/wallspectrum_1s_settings.json";

const DV_APP = (process.env.DERIV_APP_ID || "33VdMoKptaW40mOpanwBg").trim();
const DV_TOK = (process.env.DERIV_API_TOKEN || "pat_4b2171c2b96c25dd073fe246d5111b37325fb67a07b50aa887c384b7c181175f").trim();

// Master switch: set to true to re-enable DRV/MTL auto-trading (placing orders).
const AUTO_TRADE_ENABLED = true;

const TR_FB_BASE = (process.env.SESSIONS_FB_URL || "https://system-data-bf026-default-rtdb.asia-southeast1.firebasedatabase.app/wallspectrum_1s_sessions") + "/TRADES/DRV";

function pairDisp(p) {
  const m = /^(frx|cry)([A-Z]{3})([A-Z]{3})$/.exec(String(p));
  return m ? m[2] + "/" + m[3] : String(p);
}

function fmtIstTime(ms) {
  const d = new Date((ms || Date.now()) + 19800000);
  const p2 = n => (n < 10 ? "0" + n : "" + n);
  return p2(d.getUTCHours()) + ":" + p2(d.getUTCMinutes()) + ":" + p2(d.getUTCSeconds());
}

function createTrader(ctx) {
  const sv = (ctx.settings && ctx.settings.values) || {};
  const dv = {
    mode: (sv.mode === "real" || sv.mode === "demo") ? sv.mode : ((process.env.TRADE_MODE === "real") ? "real" : "demo"),
    auto: sv.auto != null ? !!sv.auto : (process.env.AUTO_TRADE !== "false"),
    stake: sv.stake != null ? Number(sv.stake) : (Number(process.env.TRADE_STAKE) || 0.35),
    ws: null,
    ready: false,
    bal: { demo: null, real: null },
    cur: { demo: "USD", real: "USD" },
    acc: {},
    rid: 10,
    pend: {},
    pingTimer: null,
    reconnTimer: null
  };

  const trades = [];
  const consoleLogs = [];
  const payouts = {};
  const firedKeys = new Set();
  const inFlightKeys = new Set();
  let lastDayEpoch = ctx.getDayEpoch();
  let shuttingDown = false;

  function addLog(msg, forceCat) {
    const s = String(msg);
    let cat = forceCat || "SYS";
    if (!forceCat) {
      if (/^(ERR\b|ERROR\b)/i.test(s) || /\b(LOST|FAILED|OFFLINE)\b/i.test(s)) cat = "ERR";
      else if (/^OK\s+/i.test(s) || /\b(WON|BUY|SELL)\b/.test(s)) cat = "TRADE";
    }
    consoleLogs.push({ t: fmtIstTime(Date.now()), c: cat, m: s });
    if (consoleLogs.length > 400) consoleLogs.shift();
    ctx.log("TRADER_" + cat, s);
  }

  function clearLogs() {
    consoleLogs.length = 0;
  }

  const trSent = {};
  const trLatest = {};

  function trSsMin() {
    const c = ctx.scanner && ctx.scanner.cfg ? ctx.scanner.cfg : null;
    return (c && c.ssMin != null) ? Math.round(Number(c.ssMin) || 0) : 60;
  }

  function trSessOf(t0, day, ssMin) {
    const n = ssMin > 0 ? Math.max(1, Math.round(1440 / ssMin)) : 1;
    const len = Math.round(86400 / n);
    return Math.max(1, Math.min(n, Math.floor((t0 - day) / len) + 1));
  }

  function trFbPut(path, obj, attempt) {
    trLatest[path] = obj;
    fetch(TR_FB_BASE + "/" + path + ".json", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(obj),
      signal: AbortSignal.timeout(8000)
    }).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      if (trLatest[path] === obj) delete trLatest[path];
    }).catch(function (e) {
      const n = attempt || 0;
      if (n < 4 && !shuttingDown) {
        const t = setTimeout(function () { if (trLatest[path]) trFbPut(path, trLatest[path], n + 1); }, 5000 * (n + 1));
        if (t.unref) t.unref();
      } else {
        ctx.log("TRADE_REPORT", "save failed " + path + ": " + (e && e.message ? e.message : String(e)));
      }
    });
  }

  function trRec(tr) {
    return {
      id: tr.id, pair: tr.pair, dir: tr.dir, amt: tr.amt, dur: tr.dur,
      t0: tr.t0, exp: tr.exp, placedAt: tr.placedAt || 0,
      entry: tr.entry, exit: tr.exitPx || null, hi: tr.hi, lo: tr.lo,
      payout: tr.payout, pnl: tr.pnl, status: tr.status, mode: tr.mode,
      sess: tr.sess, ssMin: tr.ssMin, day: tr.day, sig: tr.sig || null
    };
  }

  function trSave(tr) {
    try {
      if (!tr || !tr.id) return;
      const key = tr.day + "_S" + tr.sess + "_M" + tr.ssMin;
      if (!trSent[key]) {
        trSent[key] = 1;
        const sg = (ctx.scanner && ctx.scanner.cfg) ? ctx.scanner.cfg : {};
        trFbPut(key + "/meta", {
          group: "DRV", day: tr.day, sess: tr.sess, ssMin: tr.ssMin,
          minC: sg.minC, maxC: sg.maxC, scanInt: sg.scanInt, lockMinPct: sg.lockMinPct,
          topLimit: sg.topLimit, mode: tr.mode, updatedAt: Date.now()
        });
      }
      trFbPut(key + "/trades/" + tr.id, trRec(tr));
    } catch (e) {}
  }

  function trFillExit(tr) {
    try {
      if (ctx.getDayEpoch() !== tr.day) return;
      const ap = ctx.dayTicks[tr.pair];
      if (!ap || !ap.length) return;
      const ei = tr.t0 - tr.day;
      const xi = (tr.exp || (tr.t0 + tr.dur)) - tr.day;
      if (!tr.entry && ei >= 0 && ei < ap.length) {
        const ri = ctx.scanner.tcLastReal(ap, ei);
        if (ri >= 0) tr.entry = ap[ri];
      }
      if (!tr.exitPx && xi >= 0 && xi < ap.length) {
        const rx = ctx.scanner.tcLastReal(ap, xi);
        if (rx >= 0) tr.exitPx = ap[rx];
      }
      let hi = null, lo = null;
      const e1 = Math.min(xi, ap.length - 1);
      for (let i = Math.max(0, ei); i <= e1; i++) {
        const v = ap[i];
        if (v === -1) continue;
        if (hi === null || v > hi) hi = v;
        if (lo === null || v < lo) lo = v;
      }
      tr.hi = hi;
      tr.lo = lo;
    } catch (e) {}
  }

  function trFinal(tr) {
    trFillExit(tr);
    trSave(tr);
  }

  async function rptFetch(suffix) {
    const r = await fetch(TR_FB_BASE + suffix, { signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error("HTTP " + r.status);
    return r.json();
  }

  function curRng() {
    const c = ctx.scanner && ctx.scanner.cfg ? ctx.scanner.cfg : null;
    return c ? (Math.round(+c.minC) + "-" + Math.round(+c.maxC)) : "";
  }

  function rptBuild(rec, key, rng) {
    if (!rec || typeof rec !== "object") return null;
    const meta = rec.meta || {};
    const tm = (rec.trades && typeof rec.trades === "object") ? rec.trades : {};
    const rngOf = function (x) {
      const sg0 = (x.sig && typeof x.sig === "object") ? x.sig : {};
      return sg0.rng || ((meta.minC != null && meta.maxC != null) ? (Math.round(+meta.minC) + "-" + Math.round(+meta.maxC)) : "");
    };
    const list = Object.keys(tm).map(function (k) { return tm[k]; }).filter(function (x) { return x && x.id && (!rng || rngOf(x) === rng); });
    list.sort(function (a, b) { return ((+a.t0 || 0) - (+b.t0 || 0)) || (String(a.id) < String(b.id) ? -1 : 1); });
    const km = /^(\d+)_S(\d+)_M(\d+)$/.exec(key || "");
    const day = +meta.day || (km ? +km[1] : 0);
    const sess = +meta.sess || (km ? +km[2] : 1);
    const ssMin = meta.ssMin != null ? +meta.ssMin : (km ? +km[3] : 60);
    const nSes = ssMin > 0 ? Math.max(1, Math.round(1440 / ssMin)) : 1;
    const len = Math.round(86400 / nSes);
    const a = day + (sess - 1) * len;
    const r2 = function (v) { return Math.round(v * 100) / 100; };
    const gm = { type: {}, dir: {}, cyc: {}, pair: {}, slot: {} };
    const put = function (g, k, win, p) {
      const m = gm[g];
      const e = m[k] || (m[k] = { k: String(k), n: 0, w: 0, l: 0, net: 0 });
      e.n++;
      if (win) e.w++; else e.l++;
      e.net += p;
    };
    let w = 0, l = 0, o = 0, net = 0, run = 0, peak = 0, dd = 0, ls = 0, cs = 0, dsum = 0, dn = 0;
    const rows = list.map(function (t, i) {
      const sg = (t.sig && typeof t.sig === "object") ? t.sig : {};
      const win = t.status === "won";
      const closed = win || t.status === "lost";
      let p = null, res = "O";
      if (closed) {
        p = (t.pnl != null) ? +t.pnl : (win ? (+t.payout || 0) - (+t.amt || 0) : -(+t.amt || 0));
        res = win ? "W" : "L";
        if (win) { w++; cs = 0; } else { l++; cs++; if (cs > ls) ls = cs; }
        net += p;
        run += p;
        if (run > peak) peak = run;
        if (peak - run > dd) dd = peak - run;
        put("type", sg.type || "?", win, p);
        put("dir", t.dir || "?", win, p);
        put("cyc", "C" + (sg.c != null ? sg.c : t.dur), win, p);
        put("pair", String(t.pair).replace(/^1HZ(\d+)V$/, "V$1"), win, p);
        put("slot", sg.slot ? "SLOT " + sg.slot : "--", win, p);
      } else {
        o++;
      }
      const dl = sg.fireAt ? (+t.t0 - +sg.fireAt) : null;
      if (dl !== null) { dsum += dl; dn++; }
      const hasPx = t.entry != null && t.exit != null;
      return {
        n: i + 1, id: t.id, pair: t.pair, dir: t.dir, dur: t.dur, t0: t.t0, exp: t.exp, amt: t.amt, payout: t.payout,
        entry: t.entry != null ? t.entry : null, exit: t.exit != null ? t.exit : null,
        hi: t.hi != null ? t.hi : null, lo: t.lo != null ? t.lo : null,
        mv: hasPx ? (t.dir === "BUY" ? t.exit - t.entry : t.entry - t.exit) : null,
        status: t.status, res: res, p: p === null ? null : r2(p), run: closed ? r2(run) : null,
        delay: dl, age: sg.first ? (+t.t0 - +sg.first) : null, sig: sg
      };
    });
    const arr = function (m) {
      return Object.keys(m).map(function (k) { const e = m[k]; e.net = r2(e.net); return e; })
        .sort(function (x, y) { return x.k.localeCompare(y.k, undefined, { numeric: true }); });
    };
    const head = {
      key: key, day: day, sess: sess, ssMin: ssMin, a: a, b: a + len,
      date: new Date((a + 19800) * 1000).toISOString().slice(0, 10),
      n: rows.length, w: w, l: l, o: o, net: r2(net),
      firstT: rows.length ? rows[0].t0 : 0, lastT: rows.length ? rows[rows.length - 1].t0 : 0,
      avgDly: dn ? Math.round(dsum / dn * 10) / 10 : null, dd: r2(dd), ls: ls,
      seq: rows.map(function (rw) { return rw.res; }).join(""),
      rng: rng || ""
    };
    const skips = (rec.skips && typeof rec.skips === "object") ? rec.skips : {};
    const firedAt = function (rw) { return +(rw.sig.fireAt || rw.t0) || 0; };
    const marks = rows.map(function (rw) { return { t: firedAt(rw), o: 0, ch: rw.res }; });
    Object.keys(skips).forEach(function (k) {
      const x = skips[k];
      if (!x || (x.res !== "W" && x.res !== "L") || (rng && x.rng !== rng)) return;
      const ignored = rows.some(function (rw) {
        return rw.res === "L" && +x.t0 >= firedAt(rw) && +x.t0 < firedAt(rw) + (+rw.dur || 0);
      });
      const ch = ignored ? (x.res === "W" ? "a" : "b") : (x.res === "W" ? "w" : "l");
      marks.push({ t: +x.t0 || 0, o: 1, ch: ch });
    });
    marks.sort(function (p, q) { return (p.t - q.t) || (p.o - q.o); });
    head.dots = marks.map(function (m) { return m.ch; }).join("");
    return { key: key, head: head, meta: meta, trades: rows, by: { type: arr(gm.type), dir: arr(gm.dir), cyc: arr(gm.cyc), pair: arr(gm.pair), slot: arr(gm.slot) } };
  }

  async function reportList() {
    const lj = await rptFetch(".json?shallow=true");
    const keys = Object.keys(lj && typeof lj === "object" ? lj : {}).filter(function (k) { return /^\d+_S\d+_M\d+$/.test(k); });
    const kn = function (k) { const m = /^(\d+)_S(\d+)_M(\d+)$/.exec(k); return [+m[1], +m[2]]; };
    keys.sort(function (x, y) { const p = kn(x), q = kn(y); return (q[0] - p[0]) || (q[1] - p[1]); });
    const top = keys.slice(0, 30);
    const recs = await Promise.all(top.map(function (k) { return rptFetch("/" + k + ".json").catch(function () { return null; }); }));
    const out = [];
    const rngNow = curRng();
    for (let i = 0; i < top.length; i++) {
      const b = rptBuild(recs[i], top[i], rngNow);
      if (b && (b.head.n > 0 || b.head.dots)) out.push(b.head);
    }
    out.sort(function (x, y) { return (y.a - x.a) || (y.lastT - x.lastT); });
    return out;
  }

  async function reportGet(key) {
    if (!/^\d+_S\d+_M\d+$/.test(String(key || ""))) return null;
    return rptBuild(await rptFetch("/" + key + ".json"), key);
  }

  function reportCsv(b) {
    const q = function (v) { return (v === null || v === undefined) ? "" : String(v); };
    const wr = function (w, l) { return (w + l) > 0 ? Math.round(w / (w + l) * 100) + "%" : ""; };
    const L = ["n,time_ist,pair,dir,type,col,cycle,row,c1,c2,pct,lock_slot,sig_age_s,entry_delay_s,entry,exit,move_for_us,high,low,stake,payout,status,pnl,running_pnl"];
    b.trades.forEach(function (t) {
      const sg = t.sig || {};
      L.push([
        t.n, t.t0 ? fmtIstTime(t.t0 * 1000) : "", t.pair, t.dir, q(sg.type), q(sg.col), q(sg.c != null ? sg.c : t.dur), q(sg.r),
        q(sg.c1), q(sg.c2), q(sg.pct), q(sg.slot), q(t.age), q(t.delay), q(t.entry), q(t.exit),
        q(t.mv == null ? null : Math.round(t.mv * 100000) / 100000), q(t.hi), q(t.lo), q(t.amt), q(t.payout), t.status, q(t.p), q(t.run)
      ].join(","));
    });
    const h = b.head;
    L.push("");
    L.push("SUMMARY,key,date,session,window_ist,trades,wins,losses,open,win_rate,net_pnl,max_drawdown,longest_loss_streak,first_trade_ist,last_trade_ist");
    L.push(["SUMMARY", h.key, h.date, "S" + h.sess, fmtIstTime(h.a * 1000) + "-" + fmtIstTime(h.b * 1000), h.n, h.w, h.l, h.o, wr(h.w, h.l), h.net, h.dd, h.ls,
      h.firstT ? fmtIstTime(h.firstT * 1000) : "", h.lastT ? fmtIstTime(h.lastT * 1000) : ""].join(","));
    L.push("");
    L.push("group,value,trades,wins,losses,win_rate,net_pnl");
    [["TYPE", "type"], ["DIR", "dir"], ["CYCLE", "cyc"], ["PAIR", "pair"], ["SLOT", "slot"]].forEach(function (g) {
      b.by[g[1]].forEach(function (e) {
        L.push([g[0], e.k, e.n, e.w, e.l, wr(e.w, e.l), e.net].join(","));
      });
    });
    return L.join("\n");
  }

  const TRADABLE_GROUPS = ["DRV"];

  function getGroupCfg(grp) {
    if (ctx.settings && typeof ctx.settings.getGroupValues === "function") {
      return ctx.settings.getGroupValues(grp);
    }
    return { auto: false, stake: 0.50 };
  }

  async function onSettingsChanged(changed, vals, prev, opts) {
    if (!vals) return;
    var grp = "DRV";
    const silent = !!(opts && (opts.source === "firebase" || opts.source === "firebase-inherit" || opts.rollback));
    if (Object.prototype.hasOwnProperty.call(changed, "auto") && grp !== "ALL") {
      dv.auto = !!vals.auto;
      if (!silent) addLog("[" + grp + "] Auto-trade set to " + (vals.auto ? "ON" : "OFF"), "SYS");
    }
    if (Object.prototype.hasOwnProperty.call(changed, "stake") && grp !== "ALL") {
      const stVal = Math.round(Number(vals.stake) * 100) / 100;
      dv.stake = stVal;
      if (!silent) addLog("[" + grp + "] Stake updated to " + stVal.toFixed(2), "SYS");
    }
    if (Object.prototype.hasOwnProperty.call(changed, "mode")) {
      if (silent) {
        dv.mode = vals.mode === "real" ? "real" : "demo";
      } else {
        const ok = await connect(vals.mode);
        if (!ok) throw new Error("Failed to connect " + String(vals.mode).toUpperCase() + " account");
      }
    }
    if (Object.prototype.hasOwnProperty.call(changed, "minC") && !silent && grp !== "ALL") {
      fetchPayouts();
    }
    if (!silent) {
      const other = Object.keys(changed).filter(k => k !== "auto" && k !== "stake" && k !== "mode");
      if (other.length) {
        addLog("[" + grp + "] Settings updated: " + other.map(k => k + "=" + vals[k]).join(", "), "SYS");
      }
    }
  }

  if (ctx.settings && typeof ctx.settings.onChange === "function") {
    ctx.settings.onChange(onSettingsChanged);
  }

  function dvSend(obj) {
    return new Promise((res, rej) => {
      if (!dv.ready || !dv.ws || dv.ws.readyState !== WebSocket.OPEN) {
        rej(new Error("not connected"));
        return;
      }
      const id = ++dv.rid;
      obj.req_id = id;
      const t = setTimeout(() => {
        delete dv.pend[id];
        rej(new Error("timeout"));
      }, 15000);
      dv.pend[id] = d => {
        clearTimeout(t);
        delete dv.pend[id];
        if (d.error) rej(new Error(d.error.message || "error"));
        else res(d);
      };
      try {
        dv.ws.send(JSON.stringify(obj));
      } catch (e) {
        clearTimeout(t);
        delete dv.pend[id];
        rej(e);
      }
    });
  }

  async function loadAccounts() {
    try {
      const r = await fetch("https://api.derivws.com/trading/v1/options/accounts", {
        headers: { "Authorization": "Bearer " + DV_TOK, "Deriv-App-ID": DV_APP },
        signal: AbortSignal.timeout(12000)
      });
      const j = await r.json();
      const L = j && j.data ? (Array.isArray(j.data) ? j.data : [j.data]) : [];
      for (const a of L) {
        if (!a || a.status === "inactive") continue;
        const t = a.account_type === "real" ? "real" : "demo";
        if (dv.acc[t]) continue;
        dv.acc[t] = a.account_id;
        dv.bal[t] = +a.balance;
        dv.cur[t] = a.currency || "USD";
      }
      if (!L.length) addLog("ERR accounts: " + (j && j.errors ? JSON.stringify(j.errors) : r.status), "ERR");
    } catch (e) {
      addLog("ERR accounts failed: " + (e && e.message ? e.message : String(e)), "ERR");
    }
  }

  function clearWsTimers() {
    clearInterval(dv.pingTimer);
    clearTimeout(dv.reconnTimer);
    dv.pingTimer = null;
    dv.reconnTimer = null;
  }

  function onPoc(p) {
    for (let i = 0; i < trades.length; i++) {
      if (trades[i].id !== String(p.contract_id)) continue;
      const tr = trades[i];
      const en = +p.entry_spot || +p.entry_tick || 0;
      if (en) tr.entry = en;
      if (+p.date_start) tr.t0 = +p.date_start;
      if (+p.date_expiry) tr.exp = +p.date_expiry;
      if (+p.exit_tick || +p.sell_spot) tr.exitPx = +p.exit_tick || +p.sell_spot;
      if (+p.payout) tr.payout = +p.payout;
      if (p.profit !== undefined && p.profit !== null) tr.pnl = +p.profit;
      if (p.is_sold || p.status === "won" || p.status === "lost") {
        tr.status = (p.status === "won" || +p.profit > 0) ? "won" : "lost";
        if (!tr._lg) {
          tr._lg = 1;
          addLog(
            pairDisp(tr.pair) + " " + tr.dir + " " + tr.amt.toFixed(2) + " " + tr.status.toUpperCase() +
            (tr.pnl !== null ? " " + (tr.pnl >= 0 ? "+" : "") + tr.pnl.toFixed(2) : ""),
            tr.status === "won" ? "TRADE" : "ERR"
          );
          trFinal(tr);
        } else if (tr._fb) {
          tr._fb = 0;
          addLog(pairDisp(tr.pair) + " " + tr.dir + " result confirmed by Deriv: " + tr.status.toUpperCase(), "SYS");
          trFinal(tr);
        }
      }
    }
  }

  async function connect(mode) {
    if (shuttingDown) return false;
    mode = mode === "real" ? "real" : "demo";
    if (!dv.acc[mode]) await loadAccounts();
    if (!dv.acc[mode]) {
      addLog("ERR no " + mode + " account found", "ERR");
      return false;
    }
    clearWsTimers();
    const old = dv.ws;
    dv.ws = null;
    dv.ready = false;
    dv.mode = mode;
    if (old) {
      try { old.removeAllListeners(); old.close(); } catch {}
    }

    try {
      const r = await fetch(
        "https://api.derivws.com/trading/v1/options/accounts/" + encodeURIComponent(dv.acc[mode]) + "/otp",
        {
          method: "POST",
          headers: { "Authorization": "Bearer " + DV_TOK, "Deriv-App-ID": DV_APP },
          signal: AbortSignal.timeout(12000)
        }
      );
      const j = await r.json();
      if (!j || !j.data || !j.data.url) throw new Error("OTP rejected");

      const ws = new WebSocket(j.data.url);
      dv.ws = ws;

      ws.on("message", raw => {
        let d;
        try { d = JSON.parse(raw.toString()); } catch { return; }
        if (d.msg_type === "balance" && d.balance) {
          dv.bal[mode] = +d.balance.balance;
          dv.cur[mode] = d.balance.currency || "USD";
        }
        if (d.proposal_open_contract) onPoc(d.proposal_open_contract);
        if (d.req_id && dv.pend[d.req_id]) dv.pend[d.req_id](d);
      });

      ws.on("close", () => {
        if (dv.ws !== ws) return;
        dv.ready = false;
        clearInterval(dv.pingTimer);
        dv.pingTimer = null;
        if (!shuttingDown) {
          addLog("Trading WS closed (" + mode.toUpperCase() + "), reconnecting in 5s", "SYS");
          dv.reconnTimer = setTimeout(() => {
            if (dv.ws === ws) connect(dv.mode);
          }, 5000);
        }
      });

      ws.on("error", err => {
        addLog("ERR trading WS: " + (err && err.message ? err.message : String(err)), "ERR");
      });

      await new Promise((res, rej) => {
        const tm = setTimeout(() => rej(new Error("socket open timeout")), 12000);
        ws.once("open", () => { clearTimeout(tm); res(); });
        ws.once("error", () => { clearTimeout(tm); rej(new Error("socket error")); });
      });

      if (dv.ws !== ws) return false;
      dv.ready = true;
      ws.send(JSON.stringify({ balance: 1, subscribe: 1 }));
      dv.pingTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          try { ws.ping(); ws.send(JSON.stringify({ ping: 1 })); } catch {}
        }
      }, 25000);

      // Resubscribe any currently open contracts after reconnect
      for (const tr of trades) {
        if (tr.status === "open" || tr._fb) {
          try { ws.send(JSON.stringify({ proposal_open_contract: 1, contract_id: Number(tr.id), subscribe: 1 })); } catch {}
        }
      }

      addLog("Connected Deriv " + mode.toUpperCase() + " (" + dv.acc[mode] + ")", "SYS");
      return true;
    } catch (e) {
      addLog("ERR connect failed: " + (e && e.message ? e.message : String(e)), "ERR");
      if (!shuttingDown) {
        dv.reconnTimer = setTimeout(() => connect(dv.mode), 8000);
      }
      return false;
    }
  }

  async function placeTrade(dir, amt, dur, pair, group, sig, fe) {
    var grp = "DRV";
    try {
      if (!dv.ready && !(await connect(dv.mode))) return false;
      const pr = await dvSend({
        proposal: 1,
        amount: amt,
        basis: "stake",
        contract_type: dir === "BUY" ? "CALL" : "PUT",
        currency: dv.cur[dv.mode] || "USD",
        duration: dur,
        duration_unit: "s",
        underlying_symbol: pair
      });
      const by = await dvSend({ buy: pr.proposal.id, price: +pr.proposal.ask_price || amt });
      if (by.buy) {
        const tr = {
          pair,
          group: grp,
          id: String(by.buy.contract_id),
          dir,
          amt: +by.buy.buy_price || amt,
          dur,
          t0: +by.buy.start_time || +by.buy.purchase_time || ctx.nowSec(),
          exp: (+by.buy.start_time || +by.buy.purchase_time || ctx.nowSec()) + dur,
          payout: +by.buy.payout || +(pr.proposal && pr.proposal.payout) || 0,
          entry: null,
          pnl: null,
          status: "open",
          mode: dv.mode,
          day: ctx.getDayEpoch(),
          placedAt: ctx.nowSec(),
          sig: sig || null
        };
        tr.ssMin = trSsMin();
        tr.sess = trSessOf(tr.t0, tr.day, tr.ssMin);
        trades.push(tr);
        if (fe) fe.tr = tr;
        if (trades.length > 50) trades.shift();
        trSave(tr);
        try {
          if (dv.ws && dv.ready) {
            dv.ws.send(JSON.stringify({ proposal_open_contract: 1, contract_id: by.buy.contract_id, subscribe: 1 }));
          }
        } catch {}
      }
      addLog("OK  [" + grp + "] " + pairDisp(pair) + " " + dir + " " + amt.toFixed(2) + " " + dur + "s #" + (by.buy ? by.buy.contract_id : ""), "TRADE");
      return true;
    } catch (e) {
      addLog("ERR [" + grp + "] " + pairDisp(pair) + " " + dir + " failed: " + (e && e.message ? e.message : String(e)), "ERR");
      return false;
    }
  }

  function settleFallback() {
    const nowS = ctx.nowSec();
    const dayEpoch = ctx.getDayEpoch();
    for (const tr of trades) {
      if (tr.status !== "open") continue;
      const ex = tr.exp || (tr.t0 + tr.dur);
      if (nowS <= ex + 4) continue;
      const ap = ctx.dayTicks[tr.pair];
      if (!ap) continue;
      const ei = tr.t0 - dayEpoch;
      const xi = ex - dayEpoch;
      let en = tr.entry;
      if (!en && ei >= 0 && ei < ap.length) {
        const ri = ctx.scanner.tcLastReal(ap, ei);
        if (ri >= 0) en = ap[ri];
      }
      if (!en) continue;
      const rx = (xi >= 0 && xi < ap.length) ? ctx.scanner.tcLastReal(ap, xi) : -1;
      if (rx >= 0) {
        const won = tr.dir === "BUY" ? ap[rx] > en : ap[rx] < en;
        tr.entry = en;
        tr.status = won ? "won" : "lost";
        tr.pnl = won ? (tr.payout - tr.amt) : -tr.amt;
        if (!tr._lg) {
          tr._lg = 1;
          tr._fb = 1;
          addLog(
            pairDisp(tr.pair) + " " + tr.dir + " " + tr.amt.toFixed(2) + " " + tr.status.toUpperCase() +
            " " + (tr.pnl >= 0 ? "+" : "") + tr.pnl.toFixed(2),
            won ? "TRADE" : "ERR"
          );
          trFinal(tr);
        }
      }
    }
  }

  const fireLog = [];

  function skipSave() {
    for (let i = 0; i < fireLog.length; i++) {
      const f = fireLog[i];
      if (!f.skip || f.saved) continue;
      const r = feRes(f);
      if (r === null) continue;
      f.saved = true;
      const t0 = f.day + f.idx;
      const ssMin = trSsMin();
      const key = f.day + "_S" + trSessOf(t0, f.day, ssMin) + "_M" + ssMin;
      trFbPut(key + "/skips/" + f.id, { id: f.id, pair: f.pair, t0: t0, dur: f.c, res: r, rng: f.rng });
    }
  }

  function feRes(fe) {
    if (fe.real) {
      if (!fe.tr) return null;
      if (fe.tr.status === "won") fe.res = "W";
      else if (fe.tr.status === "lost") fe.res = "L";
      return fe.res;
    }
    if (fe.res) return fe.res;
    const ap = ctx.dayTicks[fe.pair];
    if (!ap || ctx.getDayEpoch() !== fe.day) return null;
    const xi = fe.idx + fe.c;
    if (ctx.nowSec() - fe.day <= xi + 2 || xi >= ap.length) return null;
    const ei = ctx.scanner.tcLastReal(ap, fe.idx);
    const rx = ctx.scanner.tcLastReal(ap, xi);
    if (ei < 0 || rx <= ei) return null;
    fe.res = (fe.up ? ap[rx] > ap[ei] : ap[rx] < ap[ei]) ? "W" : "L";
    return fe.res;
  }

  function gateOpen(waitL) {
    if (!(waitL > 0)) return true;
    const done = [];
    for (let i = 0; i < fireLog.length; i++) {
      const f = fireLog[i];
      const r = feRes(f);
      if (r === null) {
        if (f.real) return false;
        continue;
      }
      done.push(f);
    }
    done.sort(function (a, b) { return (a.idx + a.c) - (b.idx + b.c); });
    var lastTraded = null;
    for (var k = 0; k < done.length; k++) {
      if (done[k].real) lastTraded = done[k];
    }
    var fresh = done;
    if (lastTraded && lastTraded.res === "L") {
      var endIdx = lastTraded.idx + lastTraded.c;
      fresh = done.filter(function (d) { return d !== lastTraded && d.idx >= endIdx; });
    }
    if (fresh.length < waitL) return false;
    for (let j = fresh.length - waitL; j < fresh.length; j++) {
      if (fresh[j].res !== "L") return false;
    }
    return true;
  }

  function autoTick() {
    const dayEpoch = ctx.getDayEpoch();
    if (dayEpoch !== lastDayEpoch) {
      firedKeys.clear();
      inFlightKeys.clear();
      fireLog.length = 0;
      lastDayEpoch = dayEpoch;
    }
    settleFallback();
    skipSave();

    if (!AUTO_TRADE_ENABLED) return;
    if (!dv.ready) return;
    if (!ctx.isWsConnected()) return;

    const nowSec = ctx.nowSec() - dayEpoch;
    if (nowSec < 0 || nowSec >= 86400) return;

    var openPairs = {};
    for (var ti = 0; ti < trades.length; ti++) {
      if (trades[ti] && trades[ti].status === "open") openPairs[trades[ti].pair] = 1;
    }

    for (var gi = 0; gi < TRADABLE_GROUPS.length; gi++) {
      var grp = TRADABLE_GROUPS[gi];
      var gCfg = getGroupCfg(grp);
      var gStake = Math.round(Number(gCfg && gCfg.stake || 0) * 100) / 100;
      if (!gCfg || !gCfg.auto || !(gStake > 0)) continue;

      var sc = (ctx.scanners && ctx.scanners[grp]) || (grp === "DRV" ? ctx.scanner : null);
      var lk = sc && sc.state && sc.state.lock;
      if (!lk) continue;

      var lockLimit = Number(sc.cfg && sc.cfg.lockSlots) || 32;
      var tableLocks = [];
      var lockPairSeen = {};
      var pushLock = function (lx) {
        var lxk = lx && lx.pair ? (lx.pair + "|" + lx.type + "|" + lx.col) : "";
        if (lxk && !lockPairSeen[lxk]) { lockPairSeen[lxk] = 1; tableLocks.push(lx); }
      };
      (Array.isArray(lk.buys) && lk.buys.length ? lk.buys : [lk.buy]).forEach(pushLock);
      (Array.isArray(lk.sells) && lk.sells.length ? lk.sells : [lk.sell]).forEach(pushLock);
      var sides = tableLocks.length
        ? tableLocks.slice(0, lockLimit)
        : (Array.isArray(lk.topLocks) ? lk.topLocks.filter(Boolean).slice(0, lockLimit) : []);
      var sidePairs = {};
      sides.forEach(function (sx) { if (sx && sx.pair) sidePairs[sx.pair] = 1; });
      if (sc.cfg && sc.cfg.enabled !== false && Array.isArray(sc.state.allSigs)) {
        sc.state.allSigs.forEach(function (ax) {
          if (!ax || !ax.pair || !ax.locked || sidePairs[ax.pair]) return;
          sidePairs[ax.pair] = 1;
          sides.push(ax);
        });
      }
      if (sc.cfg && sc.cfg.enabled !== false && sc.state.pairTop) {
        var ptKeyOf = function (q) { return q.pair + "|" + q.type + "|" + q.c + "|" + q.r + "|" + q.s1 + "|" + q.col; };
        ["REV", "MOM"].forEach(function (ptT) {
          var ptL = sc.state.pairTop[ptT];
          var ptX = (Array.isArray(ptL) && ptL.length) ? ptL[0] : null;
          if (!ptX || !ptX.pair || !ptX.locked) return;
          var ptK = ptKeyOf(ptX);
          for (var pti = 0; pti < sides.length; pti++) {
            if (sides[pti] && ptKeyOf(sides[pti]) === ptK) return;
          }
          sides.push(ptX);
        });
      }

      var tkOf = function (z) {
        var c1 = +z.c1 || 0, c2 = +z.c2 || 0;
        var win = z.type === "MOM" ? c2 : Math.max(0, c1 - c2);
        var lose = z.type === "MOM" ? Math.max(0, c1 - c2) : c2;
        var fst = (z.first || z.fs) ? +(z.first || z.fs) : Number.MAX_SAFE_INTEGER;
        return { c1: c1, lose: lose, pct: +z.pct || 0, win: win, net: win - lose, fst: fst };
      };
      var topFirst = function (a, b) {
        var A = tkOf(a), B = tkOf(b);
        var dd = (A.lose - B.lose) || (B.c1 - A.c1) || (B.pct - A.pct) || (B.net - A.net) || (B.win - A.win) || (A.fst - B.fst);
        return dd < 0;
      };
      sides = sides.filter(Boolean).sort(function (a, b) { return topFirst(a, b) ? -1 : (topFirst(b, a) ? 1 : 0); });

      for (var s = 0; s < sides.length; s++) {
        var x = sides[s];
        if (!x) continue;
        if (x.type !== "MOM" && x.type !== "REV") continue;
        var pair = x.pair;
        if (ctx.bfPending[pair] > 0) continue;
        var ap = ctx.dayTicks[pair];
        var pre = ctx.preTicks[pair];
        if (!ap || !ap.length) continue;

        var lim = Math.min(nowSec, ap.length - 1, 86399);
        var pl = sc.evalSignalPlan(x, ap, pre, lim, 86400, dayEpoch, sc.cfg.ssMin);
        if (pl.kind !== "FIRED" || nowSec - pl.idx > 3) continue;

        var key = grp + "|" + pair + "|" + x.type + "|" + x.c + "|" + x.r + "|" + x.s1 + "|" + x.col + "|" + pl.idx;
        if (firedKeys.has(key) || inFlightKeys.has(key)) continue;

        var up = x.type === "REV" ? x.col === "R" : x.col === "G";
        var waitL = Math.max(0, Math.round(Number(gCfg.waitLoss) || 0));
        var fe = { pair: pair, day: dayEpoch, idx: pl.idx, c: +x.c, up: up, real: false, tr: null, res: null };
        var gateOk = gateOpen(waitL);
        fe.real = gateOk;
        fe.skip = !gateOk;
        fe.id = pl.idx + "_" + pair + "_" + x.type + "_" + x.c + "_" + x.r + "_" + x.col;
        fe.rng = Math.round(+sc.cfg.minC) + "-" + Math.round(+sc.cfg.maxC);
        fireLog.push(fe);
        if (fireLog.length > 300) fireLog.shift();
        firedKeys.add(key);
        if (!gateOk) continue;
        inFlightKeys.add(key);
        var sigMeta = { rng: Math.round(+sc.cfg.minC) + "-" + Math.round(+sc.cfg.maxC), type: x.type, col: x.col, c: x.c, r: x.r, c1: +x.c1 || 0, c2: +x.c2 || 0, pct: +x.pct || 0, slot: s + 1, fireAt: dayEpoch + pl.idx, first: +(x.first || x.fs) || 0 };
        (function (k, stAmt, durSec, sym, gName, isUp, sm, f) {
          placeTrade(isUp ? "BUY" : "SELL", stAmt, durSec, sym, gName, sm, f).then(function (ok) {
            if (!ok) f.real = false;
          }).finally(() => {
            inFlightKeys.delete(k);
          });
        })(key, gStake, x.c, pair, grp, up, sigMeta, fe);
      }
    }
  }

  function fetchPayouts() {
    var allSc = (ctx.scanners && ctx.scanners.DRV) || ctx.scanner;
    var allDur = Math.round(allSc && allSc.cfg ? allSc.cfg.minC : 60) || 60;
    const pl = ctx.pairs.slice();
    const got = {};
    let nGot = 0, done = false, ws = null, t = null;

    function fin() {
      if (done) return;
      done = true;
      clearTimeout(t);
      if (ws) { try { ws.close(); } catch {} }
    }

    try { ws = new WebSocket(PUBLIC_WS_URL); } catch { fin(); return; }
    t = setTimeout(fin, 15000);
    ws.on("open", () => {
      for (let i = 0; i < pl.length; i++) {
        const p = pl[i];
        var dur = allDur;
        ws.send(JSON.stringify({
          proposal: 1, amount: 1, basis: "stake", contract_type: "CALL",
          currency: "USD", duration: dur, duration_unit: "s",
          underlying_symbol: p, req_id: i + 1
        }));
      }
    });
    ws.on("message", raw => {
      let d;
      try { d = JSON.parse(raw.toString()); } catch { return; }
      const k = d.req_id ? pl[d.req_id - 1] : null;
      if (!k || got[k]) return;
      got[k] = 1;
      nGot++;
      if (d.error) payouts[k] = "N/A";
      else if (d.proposal) {
        const ap = +d.proposal.ask_price, po = +d.proposal.payout;
        payouts[k] = (ap > 0 && po > 0) ? Math.round((po / ap - 1) * 100) + "%" : "--%";
      }
      if (nGot >= pl.length) fin();
    });
    ws.on("error", fin);
    ws.on("close", fin);
  }

  async function start() {
    if (ctx.settings) {
      if (!ctx.settings.isLoaded()) await ctx.settings.load();
      var drvVals = ctx.settings.getGroupValues("DRV");
      dv.mode = drvVals.mode === "real" ? "real" : "demo";
      dv.auto = !!drvVals.auto;
      dv.stake = Math.round(Number(drvVals.stake || 0.35) * 100) / 100;
      addLog("Active settings loaded (" + dv.mode.toUpperCase() + ", stake " + dv.stake.toFixed(2) + ")", "SYS");
    }
    await connect(dv.mode);
    fetchPayouts();
    setInterval(autoTick, 500).unref();
    setInterval(fetchPayouts, 60000).unref();
  }

  async function handleControl(body) {
    const action = body && body.action;
    var group = "DRV";
    if (action === "set_settings") {
      if (!ctx.settings) return { ok: false, error: "Settings engine unavailable" };
      const patch = (body.patch && typeof body.patch === "object") ? body.patch : ((body.settings && typeof body.settings === "object") ? body.settings : body);
      return await ctx.settings.apply(patch, { source: "control", group });
    }
    if (action === "reset_settings") {
      if (!ctx.settings) return { ok: false, error: "Settings engine unavailable" };
      return await ctx.settings.reset({ source: "control", group });
    }
    if (action === "toggle_mode") {
      const next = dv.mode === "demo" ? "real" : "demo";
      const out = ctx.settings ? await ctx.settings.apply({ mode: next }, { source: "control", group: "DRV" }) : { ok: await connect(next) };
      return Object.assign({}, out, { mode: dv.mode });
    }
    if (action === "set_mode" && (body.mode === "demo" || body.mode === "real")) {
      const out = ctx.settings ? await ctx.settings.apply({ mode: body.mode }, { source: "control", group: "DRV" }) : { ok: await connect(body.mode) };
      return Object.assign({}, out, { mode: dv.mode });
    }
    if (action === "set_auto") {
      if (!AUTO_TRADE_ENABLED) return { ok: false, error: "Auto trading is disabled on the server" };
      const out = ctx.settings ? await ctx.settings.apply({ auto: !!body.auto }, { source: "control", group }) : { ok: true };
      if (!ctx.settings && group === "DRV") dv.auto = !!body.auto;
      const gCfg = getGroupCfg(group);
      return Object.assign({}, out, { group, auto: !!gCfg.auto });
    }
    if (action === "set_stake") {
      const v = Number(body.stake);
      if (ctx.settings) {
        const out = await ctx.settings.apply({ stake: v }, { source: "control", group });
        const gCfg = getGroupCfg(group);
        return Object.assign({}, out, { group, stake: Number(gCfg.stake || 0.35) });
      }
      if (Number.isFinite(v) && v >= 0.35) {
        dv.stake = Math.round(v * 100) / 100;
        addLog("[" + group + "] Stake updated to " + dv.stake.toFixed(2), "SYS");
        return { ok: true, group, stake: dv.stake };
      }
      return { ok: false, error: "Invalid stake" };
    }
    if (action === "rescan") {
      const sc = (ctx.scanners && ctx.scanners[group]) || ctx.scanner;
      if (sc) sc.runScan("manual");
      return { ok: true, group };
    }
    if (action === "clear_logs") {
      clearLogs();
      return { ok: true };
    }
    return { ok: false, error: "Unknown action" };
  }

  function shutdown() {
    shuttingDown = true;
    clearWsTimers();
    try { if (dv.ws) dv.ws.close(1000, "shutting down"); } catch {}
  }

  function getSnapshot() {
    var drvCfg = getGroupCfg("DRV");
    return {
      ready: dv.ready,
      mode: dv.mode,
      autoEnabled: AUTO_TRADE_ENABLED,
      auto: AUTO_TRADE_ENABLED && !!drvCfg.auto,
      stake: Number(drvCfg.stake || 0.35),
      groups: {
        DRV: { canTrade: true, auto: AUTO_TRADE_ENABLED && !!drvCfg.auto, stake: Number(drvCfg.stake || 0.35) }
      },
      bal: dv.bal,
      cur: dv.cur,
      accountId: dv.acc[dv.mode] || null
    };
  }

  return { start, shutdown, handleControl, getSnapshot, trades, consoleLogs, payouts, addLog, reportList, reportGet, reportCsv };
}

module.exports = { createTrader };
