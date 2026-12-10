"use strict";
// WallSpectrum 29-Pair Server: 1s tick ingestion, backfill, Firebase settings sync, and client hosting.
const fs = require("fs");
const path = require("path");
const http = require("http");
try { require("./devpatch").attach(http); } catch (e) { console.error("[DEVPATCH] not loaded: " + e.message); }
const zlib = require("zlib");
const WebSocket = require("ws");
const { createSettings } = require("./settings");

const PORT = Number(process.env.PORT) || 3000;
const WS_URL = "wss://api.derivws.com/trading/v1/options/ws/public?app_id=1089";
const DAY_SECS = 86400, PRE_ROLL_SECS = 900, CHUNK_SECS = 4999, BACKFILL_CONCURRENCY = 3;
const WIN_A = 1800, WIN_LEN = 72000;
const FX_CLOSE_SEC = 20 * 3600 + 56 * 60, FX_OPEN_SUN_SEC = 86400;

const ALL_PAIRS = [
  "frxAUDCAD", "frxAUDCHF", "frxAUDJPY", "frxAUDNZD", "frxAUDUSD",
  "cryBTCUSD", "cryETHUSD",
  "frxEURAUD", "frxEURCAD", "frxEURCHF", "frxEURGBP", "frxEURJPY", "frxEURNZD", "frxEURUSD",
  "frxGBPAUD", "frxGBPCAD", "frxGBPCHF", "frxGBPJPY", "frxGBPNZD", "frxGBPUSD",
  "frxNZDJPY", "frxNZDUSD",
  "frxUSDCAD", "frxUSDCHF", "frxUSDJPY", "frxUSDMXN",
  "frxXAGUSD", "frxXAUUSD", "frxXPTUSD"
];
const PAIR_SET = new Set(ALL_PAIRS);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const nowSec = () => Math.floor(Date.now() / 1000);
const calcDayEpoch = sec => sec - (sec % DAY_SECS);
const isFxPair = p => /^frx/i.test(String(p));

function ssDefSel(nowEpoch, ssMin) {
  const w = ssMin > 0 ? ssMin : 1200;
  const n = Math.max(1, Math.round(1200 / w));
  const ss = Math.round(WIN_LEN / n);
  const ix = Math.floor(((nowEpoch % DAY_SECS) - WIN_A) / ss);
  return Math.max(1, Math.min(n, ix + 1));
}

const startedAtIso = new Date().toISOString(), startedAtEpoch = nowSec();
const recentEvents = [];
function log(type, reason) {
  const ts = new Date().toISOString();
  const e = { ts, epoch: nowSec(), type, reason };
  recentEvents.push(e);
  if (recentEvents.length > 120) recentEvents.shift();
  console.log(`[${ts}] [${type}] ${reason}`);
}
process.on("uncaughtException", e => log("UNCAUGHT_EXCEPTION", e && e.stack ? e.stack : String(e)));
process.on("unhandledRejection", e => log("UNHANDLED_REJECTION", e && e.stack ? e.stack : String(e)));

// ── buffers: one slot per second, -1 = empty ──
const SERVER_BOOT_ID = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const PAIR_INDEX = {};
for (let i = 0; i < ALL_PAIRS.length; i++) PAIR_INDEX[ALL_PAIRS[i]] = i;
const TICK_LOG_CAP = 65536, TICK_LOG_MASK = TICK_LOG_CAP - 1;
const tlSeq = new Float64Array(TICK_LOG_CAP), tlPair = new Uint8Array(TICK_LOG_CAP);
const tlIdx = new Int32Array(TICK_LOG_CAP), tlVal = new Float64Array(TICK_LOG_CAP);
let tickSeq = 0, dayStartSeq = 0;

let activeDayEpoch = calcDayEpoch(nowSec());
const dayTicks = {}, preTicks = {}, lastTickTime = {};
const filled = {}, liveN = {}, bfN = {}, bfPending = {}, maxIdxWritten = {}, hasPre = {};
let totalLive = 0, totalBf = 0;
for (const p of ALL_PAIRS) {
  dayTicks[p] = new Float64Array(DAY_SECS).fill(-1);
  preTicks[p] = new Float64Array(PRE_ROLL_SECS).fill(-1);
  lastTickTime[p] = null;
  filled[p] = liveN[p] = bfN[p] = bfPending[p] = 0;
  maxIdxWritten[p] = -1;
  hasPre[p] = false;
}

function checkRollover() {
  const cur = calcDayEpoch(nowSec());
  if (cur === activeDayEpoch) return;
  const adjacent = cur - activeDayEpoch === DAY_SECS;
  for (const p of ALL_PAIRS) {
    let preAny = false;
    if (adjacent) {
      preTicks[p].set(dayTicks[p].subarray(DAY_SECS - PRE_ROLL_SECS, DAY_SECS));
      for (let k = 0; k < PRE_ROLL_SECS; k++) { if (preTicks[p][k] !== -1) { preAny = true; break; } }
    } else preTicks[p].fill(-1);
    dayTicks[p].fill(-1);
    filled[p] = liveN[p] = bfN[p] = 0;
    maxIdxWritten[p] = -1;
    hasPre[p] = preAny;
  }
  totalLive = totalBf = 0;
  dayStartSeq = tickSeq;
  log("ROLLOVER", `05:30 IST rollover ${activeDayEpoch} -> ${cur}`);
  activeDayEpoch = cur;
}

function recordTick(pair, epochSec, price, src) {
  if (!PAIR_SET.has(pair)) return;
  const ts = Math.floor(Number(epochSec)), val = Number(price);
  if (!Number.isFinite(ts) || !Number.isFinite(val)) return;
  checkRollover();
  const idx = ts - activeDayEpoch;
  let wasEmpty, prevVal;
  if (idx >= 0 && idx < DAY_SECS) {
    prevVal = dayTicks[pair][idx];
    wasEmpty = prevVal === -1;
    if (wasEmpty) filled[pair]++;
    dayTicks[pair][idx] = val;
    if (val !== prevVal && idx > maxIdxWritten[pair]) maxIdxWritten[pair] = idx;
  } else if (idx >= -PRE_ROLL_SECS && idx < 0) {
    const pSlot = PRE_ROLL_SECS + idx;
    prevVal = preTicks[pair][pSlot];
    wasEmpty = prevVal === -1;
    preTicks[pair][pSlot] = val;
    if (val !== prevVal) hasPre[pair] = true;
  } else return;
  if (val !== prevVal) {
    tickSeq++;
    const slot = tickSeq & TICK_LOG_MASK;
    tlSeq[slot] = tickSeq;
    tlPair[slot] = PAIR_INDEX[pair];
    tlIdx[slot] = idx;
    tlVal[slot] = val;
  }
  lastTickTime[pair] = Math.max(lastTickTime[pair] || 0, ts);
  if (src === "L") { liveN[pair]++; totalLive++; } else if (src === "B" && wasEmpty) { bfN[pair]++; totalBf++; }
}

// ── load sampler & 1s rollover ticker ──
let cpuPct = 0, lagMs = 0, lagMax = 0, prevCpu = process.cpuUsage(), prevAt = Date.now(), lagPrev = Date.now();
setInterval(() => {
  const n = Date.now();
  lagMax = Math.max(lagMax, n - lagPrev - 1000);
  lagPrev = n;
  checkRollover();
}, 1000).unref();
setInterval(() => {
  const n = Date.now(), c = process.cpuUsage();
  cpuPct = ((c.user - prevCpu.user) + (c.system - prevCpu.system)) / ((n - prevAt) * 1000) * 100;
  prevCpu = c; prevAt = n; lagMs = lagMax; lagMax = 0;
}, 5000).unref();

// ── FX weekly hours & Metals daily break / holiday detection ──
function fxClosedAt(sec) {
  const d = new Date(sec * 1000), dow = d.getUTCDay();
  const s = d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds();
  return dow === 6 || (dow === 5 && s >= FX_CLOSE_SEC) || (dow === 0 && s < FX_OPEN_SUN_SEC);
}
function fxFetchEnd(pair, endSec) {
  if (!isFxPair(pair) || !fxClosedAt(endSec)) return endSec;
  const dayStart = endSec - (endSec % DAY_SECS);
  if (new Date(endSec * 1000).getUTCDay() === 5) return Math.min(endSec, dayStart + FX_CLOSE_SEC);
  return -1;
}

const METAL_RE = /^frx(XAU|XAG|XPT)/i;
let NY_HOUR_FMT = null;
try { NY_HOUR_FMT = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" }); } catch { NY_HOUR_FMT = null; }
function metalBreakAt(sec) {
  if (!NY_HOUR_FMT) return false;
  return Number(NY_HOUR_FMT.format(new Date(sec * 1000))) === 17;
}
function metalsSilent(sec) {
  let fxLive = false;
  for (const p of ALL_PAIRS) {
    if (!isFxPair(p)) continue;
    const t = lastTickTime[p];
    if (METAL_RE.test(p)) { if (t != null && sec - t <= 300) return false; }
    else if (t != null && sec - t <= 90) fxLive = true;
  }
  return fxLive;
}
function pairClosedAt(pair, sec) {
  if (!isFxPair(pair)) return false;
  if (fxClosedAt(sec)) return true;
  if (!METAL_RE.test(pair)) return false;
  return metalBreakAt(sec) || metalsSilent(sec);
}

// ── backfill from ticks_history ──
let backfillState = { active: false, pct: 100, doneChunks: 0, totalChunks: 0, currentPair: null, reason: null };
let queuedReason = null, queuedForce = null, queuedOnly = null, backfillSeq = 0, gapRetryCount = 0;
const preBackfillDay = {};

function createBackfillSlot() {
  let ws = null, nextReqId = 1;
  const closeWs = () => {
    if (ws) { try { ws.terminate(); } catch {} ws = null; }
  };
  const ensureOpen = () => {
    if (ws && ws.readyState === WebSocket.OPEN) return Promise.resolve(ws);
    closeWs();
    return new Promise((resolve, reject) => {
      let settled = false, sock = null;
      const fin = (err, s) => {
        if (settled) return;
        settled = true;
        clearTimeout(t);
        if (sock) {
          sock.removeListener("open", onOpen);
          sock.removeListener("error", onFail);
          sock.removeListener("close", onFail);
        }
        if (err) {
          try { if (sock) sock.terminate(); } catch {}
          if (ws === sock) ws = null;
          reject(err);
        } else {
          resolve(s);
        }
      };
      const onOpen = () => fin(null, sock);
      const onFail = () => fin(new Error("ws open failed"));
      const t = setTimeout(() => fin(new Error("ws open timeout")), 15000);
      try {
        sock = new WebSocket(WS_URL);
        ws = sock;
        sock.on("open", onOpen);
        sock.on("error", onFail);
        sock.on("close", onFail);
      } catch (e) { fin(e); }
    });
  };
  const fetch = async (pair, t0, t1) => {
    let sock;
    try { sock = await ensureOpen(); } catch { return { ok: false, closedMarket: false, rateLimited: false, times: null, prices: null }; }
    const reqId = nextReqId++;
    return new Promise(resolve => {
      let settled = false;
      const done = (ok, closedMarket, rateLimited, times, prices, dropSock) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        sock.removeListener("message", onMsg);
        sock.removeListener("error", onErr);
        sock.removeListener("close", onClose);
        if (dropSock) closeWs();
        resolve({ ok: !!ok, closedMarket: !!closedMarket, rateLimited: !!rateLimited, times: times || null, prices: prices || null });
      };
      const onMsg = raw => {
        try {
          const d = JSON.parse(raw.toString());
          if (d.req_id != null && Number(d.req_id) !== reqId) return;
          if (d.history && Array.isArray(d.history.times) && Array.isArray(d.history.prices)) {
            done(true, false, false, d.history.times, d.history.prices, false);
          } else if (d.error) {
            const code = d.error.code || "";
            const closedMkt = code === "MarketIsClosed" || code === "InvalidSymbol";
            const rateLim = code === "RateLimit";
            done(closedMkt, closedMkt, rateLim, null, null, !closedMkt && !rateLim);
          }
        } catch { done(false, false, false, null, null, true); }
      };
      const onErr = () => done(false, false, false, null, null, true);
      const onClose = () => done(false, false, false, null, null, true);
      const timer = setTimeout(() => done(false, false, false, null, null, true), 25000);
      sock.on("message", onMsg);
      sock.on("error", onErr);
      sock.on("close", onClose);
      try {
        sock.send(JSON.stringify({ ticks_history: pair, start: t0, end: t1, count: 5000, style: "ticks", req_id: reqId }));
      } catch { done(false, false, false, null, null, true); }
    });
  };
  return { fetch, close: closeWs };
}

function findPairGaps(pair, dayEpoch, endSec, forceFromSec) {
  const gapMin = /^cry/i.test(pair) ? 120 : 900;
  const gaps = [];
  let preMiss = 0;
  for (let i = 0; i < PRE_ROLL_SECS; i++) if (preTicks[pair][i] === -1) preMiss++;
  if (preMiss > 0 && preBackfillDay[pair] !== dayEpoch) gaps.push([dayEpoch - PRE_ROLL_SECS, dayEpoch - 1]);
  const maxIdx = Math.min(DAY_SECS - 1, Math.max(0, endSec - dayEpoch));
  const prices = dayTicks[pair];
  let gapStart = -1;
  for (let i = 0; i <= maxIdx; i++) {
    const ts = dayEpoch + i;
    if (prices[i] === -1) {
      if (gapStart === -1) gapStart = ts;
    } else if (gapStart !== -1) {
      const gapEnd = ts - 1;
      if (gapEnd - gapStart + 1 >= gapMin || (forceFromSec != null && gapEnd >= forceFromSec)) gaps.push([gapStart, gapEnd]);
      gapStart = -1;
    }
  }
  if (gapStart !== -1) gaps.push([gapStart, dayEpoch + maxIdx]);
  return gaps;
}

async function runBackfill(reason, forceFromSec, onlyPairs) {
  if (backfillState.active) {
    if (queuedReason) {
      queuedOnly = (queuedOnly && onlyPairs) ? queuedOnly.concat(onlyPairs) : null;
      queuedForce = (queuedForce != null && forceFromSec != null) ? Math.min(queuedForce, forceFromSec) : (queuedForce != null ? queuedForce : (forceFromSec != null ? forceFromSec : null));
    } else {
      queuedOnly = onlyPairs || null;
      queuedForce = forceFromSec != null ? forceFromSec : null;
    }
    queuedReason = reason;
    return;
  }
  checkRollover();
  if (reason !== "gap-retry") gapRetryCount = 0;
  const targetDay = activeDayEpoch, endSec = nowSec(), queue = [];
  for (const pair of ALL_PAIRS) {
    if (onlyPairs && onlyPairs.indexOf(pair) < 0) continue;
    const pairEnd = fxFetchEnd(pair, endSec);
    if (pairEnd < 0) continue;
    for (const [a, b] of findPairGaps(pair, targetDay, pairEnd, forceFromSec)) {
      for (let s = a; s <= b; s += CHUNK_SECS + 1) queue.push({ pair, s, e: Math.min(s + CHUNK_SECS, b) });
    }
  }
  if (!queue.length) {
    log("BACKFILL_COMPLETE", `complete (${reason}) - 0 missing chunks`);
    return;
  }
  backfillState = { active: true, pct: 0, doneChunks: 0, totalChunks: queue.length, currentPair: queue[0].pair, reason };
  log("BACKFILL_START", `start (${reason}): ${queue.length} chunks (concurrency ${BACKFILL_CONCURRENCY})`);
  for (const p of ALL_PAIRS) bfPending[p] = 0;
  for (const q of queue) bfPending[q.pair]++;
  const closed = {};
  let cursor = 0, failedChunks = 0;
  const slot = async n => {
    const conn = createBackfillSlot();
    try {
      if (n) await sleep(n * 450);
      while (activeDayEpoch === targetDay && !shuttingDown) {
        const t = queue[cursor++];
        if (!t) return;
        backfillState.currentPair = t.pair;
        if (!closed[t.pair]) {
          let res = { ok: false, closedMarket: false, rateLimited: false, times: null, prices: null };
          for (let tr = 0; tr <= 5; tr++) {
            if (tr) {
              const baseWait = res.rateLimited ? 3000 : 1500;
              await sleep(Math.min(20000, baseWait * Math.pow(2, tr - 1)));
            }
            res = await conn.fetch(t.pair, t.s, t.e);
            if (res.ok) break;
          }
          if (!res.ok) failedChunks++;
          if (res.closedMarket) closed[t.pair] = true;
          if (res.times && res.prices) {
            const len = Math.min(res.times.length, res.prices.length);
            for (let i = 0; i < len; i++) recordTick(t.pair, +res.times[i], +res.prices[i], "B");
          }
          if (res.ok && t.e < targetDay) preBackfillDay[t.pair] = targetDay;
          await sleep(150);
        }
        if (bfPending[t.pair] > 0) bfPending[t.pair]--;
        backfillState.doneChunks++;
        backfillState.pct = Math.min(100, Math.round(backfillState.doneChunks / backfillState.totalChunks * 100));
      }
    } finally {
      conn.close();
    }
  };
  await Promise.all(Array.from({ length: BACKFILL_CONCURRENCY }, (_, i) => slot(i)));
  backfillState = { active: false, pct: 100, doneChunks: backfillState.doneChunks, totalChunks: queue.length, currentPair: null, reason: null };
  backfillSeq++;
  for (const p of ALL_PAIRS) bfPending[p] = 0;
  log("BACKFILL_COMPLETE", `complete (${reason}) - ${backfillState.doneChunks}/${queue.length} chunks` + (failedChunks ? ` (${failedChunks} failed)` : ""));
  if (queuedReason) {
    const next = queuedReason, nextForce = queuedForce, nextOnly = queuedOnly;
    queuedReason = null; queuedForce = null; queuedOnly = null;
    runBackfill(next, nextForce, nextOnly);
  } else if (failedChunks > 0 && gapRetryCount < 2 && !shuttingDown) {
    gapRetryCount++;
    log("BACKFILL_RETRY", `scheduling gap-retry #${gapRetryCount} in 15s for ${failedChunks} missed chunks`);
    setTimeout(() => { if (!shuttingDown) runBackfill("gap-retry", null); }, 15000).unref();
  }
}

// ── live Deriv public tick socket ──
let liveWs = null, wsConnected = false, attempts = 0, reconnectTimer = null, pingTimer = null, resubTimer = null, downAt = null, shuttingDown = false;
const subscribed = new Set();
const feedState = () => (!wsConnected ? "RECONNECTING" : backfillState.active ? "BACKFILLING" : "LIVE");
function clearTimers() { clearInterval(pingTimer); clearInterval(resubTimer); pingTimer = resubTimer = null; }

async function subscribeAll(ws) {
  let id = 1;
  for (const pair of ALL_PAIRS) {
    if (ws !== liveWs || ws.readyState !== WebSocket.OPEN) return;
    if (subscribed.has(pair) || (isFxPair(pair) && fxClosedAt(nowSec()))) continue;
    try { ws.send(JSON.stringify({ ticks: pair, subscribe: 1, req_id: id++ })); } catch {}
    await sleep(45);
  }
}

function scheduleReconnect(reason) {
  if (shuttingDown || reconnectTimer) return;
  attempts++;
  const delay = Math.min(30000, 1000 * Math.pow(2, Math.min(attempts - 1, 5)));
  log("RECONNECTING", `in ${delay}ms (attempt ${attempts}): ${reason}`);
  reconnectTimer = setTimeout(() => { reconnectTimer = null; connectLiveWs(true); }, delay);
}

function connectLiveWs(isReconnect) {
  if (shuttingDown) return;
  clearTimers();
  subscribed.clear();
  let ws;
  try { ws = new WebSocket(WS_URL); } catch (err) { wsConnected = false; scheduleReconnect(err.message); return; }
  liveWs = ws;
  ws.on("open", () => {
    if (ws !== liveWs) return;
    wsConnected = true;
    const missedFrom = downAt;
    downAt = null;
    attempts = 0;
    log("DERIV_OPEN", `connected; subscribing to ${ALL_PAIRS.length} pairs`);
    subscribeAll(ws);
    pingTimer = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) { try { ws.ping(); ws.send(JSON.stringify({ ping: 1 })); } catch {} }
    }, 25000);
    let fxWasClosed = fxClosedAt(nowSec()), ticks = 0;
    resubTimer = setInterval(() => {
      if (ws.readyState !== WebSocket.OPEN) return;
      ticks++;
      const fxClosed = fxClosedAt(nowSec()), fxJustOpened = fxWasClosed && !fxClosed;
      fxWasClosed = fxClosed;
      if (fxClosed) for (const p of ALL_PAIRS) if (isFxPair(p)) subscribed.delete(p);
      if (fxJustOpened || (ticks % 10 === 0 && subscribed.size < ALL_PAIRS.length)) subscribeAll(ws);
      if (fxJustOpened) runBackfill("fx-open", activeDayEpoch, ALL_PAIRS.filter(isFxPair));
    }, 30000);
    if (isReconnect) runBackfill("reconnect-recovery", missedFrom || (nowSec() - 300));
  });
  ws.on("message", raw => {
    try {
      const msg = JSON.parse(raw.toString());
      if (msg.msg_type === "tick" && msg.tick) {
        subscribed.add(msg.tick.symbol);
        recordTick(msg.tick.symbol, msg.tick.epoch, msg.tick.quote, "L");
      } else if (msg.error && msg.echo_req && msg.echo_req.ticks && msg.error.code === "RateLimit") {
        const sym = msg.echo_req.ticks;
        setTimeout(() => {
          if (ws === liveWs && ws.readyState === WebSocket.OPEN) { try { ws.send(JSON.stringify({ ticks: sym, subscribe: 1 })); } catch {} }
        }, 3000);
      }
    } catch {}
  });
  ws.on("error", err => log("DERIV_ERROR", err && err.message ? err.message : String(err)));
  ws.on("close", (code, reasonBuf) => {
    if (ws !== liveWs) return;
    wsConnected = false;
    clearTimers();
    if (!downAt) downAt = nowSec();
    log("DERIV_CLOSED", `code ${code}${reasonBuf && reasonBuf.length ? " (" + reasonBuf.toString() + ")" : ""}`);
    scheduleReconnect(`closed with code ${code}`);
  });
}

// ── settings & /control handler ──
const settings = createSettings({ log });
const STATIC_SCHEMA = settings.getSchema();

async function handleControl(body) {
  const action = body && body.action;
  if (action === "set_settings") {
    const patch = (body.patch && typeof body.patch === "object") ? body.patch : ((body.settings && typeof body.settings === "object") ? body.settings : body);
    return await settings.apply(patch, { source: "control" });
  }
  if (action === "reset_settings") return await settings.reset({ source: "control" });
  if (action === "rescan") return { ok: true };
  return { ok: false, error: "Unknown action" };
}

// ── HTTP helpers ──
function sendJson(res, code, obj) {
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(obj));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", chunk => {
      data += chunk;
      if (data.length > 65536) { reject(new Error("Body too large")); req.destroy(); }
    });
    req.on("end", () => {
      if (!data.trim()) { resolve({}); return; }
      try { resolve(JSON.parse(data)); } catch { reject(new Error("Invalid JSON")); }
    });
    req.on("error", reject);
  });
}

const INDEX_HTML_PATH = path.join(__dirname, "public", "index.html");

let indexCache = null;
function getIndexCache() {
  try {
    const st = fs.statSync(INDEX_HTML_PATH);
    if (indexCache && indexCache.mtimeMs === st.mtimeMs && indexCache.size === st.size && indexCache.ino === st.ino) return indexCache;
    const raw = fs.readFileSync(INDEX_HTML_PATH);
    const gz = zlib.gzipSync(raw, { level: 6 });
    const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}-${(st.ino || 0).toString(16)}"`;
    indexCache = { mtimeMs: st.mtimeMs, size: st.size, ino: st.ino, raw, gz, etag };
    return indexCache;
  } catch {
    indexCache = null;
    return null;
  }
}

let stateCache = null;
function getStatePayload(slim) {
  checkRollover();
  const syncNow = nowSec();
  const sv = settings.getVersion();
  const key = `${syncNow}|${activeDayEpoch}|${sv}|${backfillSeq}|${wsConnected ? 1 : 0}|${backfillState.active ? 1 : 0}|${backfillState.doneChunks}|${subscribed.size}`;
  if (!stateCache || stateCache.key !== key) {
    const syncFxClosed = fxClosedAt(syncNow);
    const closedPairs = {};
    let syncedCount = 0;
    const readyPairs = [];
    for (let i = 0; i < ALL_PAIRS.length; i++) {
      const sp = ALL_PAIRS[i];
      const spClosed = pairClosedAt(sp, syncNow);
      if (spClosed) closedPairs[sp] = 1;
      const spPend = bfPending[sp] || 0;
      const spFill = filled[sp] || 0;
      if (spPend === 0 && spFill > 0) readyPairs.push(sp);
      const spBfOk = spPend === 0 && (spFill > 0 || spClosed);
      const spLast = lastTickTime[sp];
      const spLiveOk = spClosed || (wsConnected && spLast != null && (syncNow - spLast) <= 90);
      if (spBfOk && spLiveOk) syncedCount++;
    }
    const cfg = settings.getValues();
    const baseObj = {
      dayEpoch: activeDayEpoch,
      feedState: feedState(),
      wsConnected,
      backfill: backfillState,
      readyPairs,
      scan: {
        cycle: cfg.minC,
        minC: cfg.minC,
        maxC: cfg.maxC,
        scanInt: cfg.scanInt,
        ssMin: cfg.ssMin,
        ssSel: ssDefSel(syncNow, cfg.ssMin),
        r0Only: !!cfg.r0Only
      },
      settings: cfg,
      settingsVersion: sv,
      sync: {
        nowSec: syncNow,
        uptime: Math.floor(process.uptime()),
        subscribedCount: subscribed.size,
        totalPairs: ALL_PAIRS.length,
        syncedCount,
        allSynced: ALL_PAIRS.length > 0 && syncedCount === ALL_PAIRS.length && !backfillState.active,
        backfillSeq,
        elapsed: Math.min(DAY_SECS, syncNow - activeDayEpoch + 1),
        fxClosed: syncFxClosed,
        closedPairs,
        totalLive,
        totalBf
      }
    };
    stateCache = { key, baseObj, fullRaw: null, fullGz: null, slimRaw: null, slimGz: null };
  }
  if (slim) {
    if (!stateCache.slimRaw) {
      stateCache.slimRaw = Buffer.from(JSON.stringify(stateCache.baseObj));
      stateCache.slimGz = zlib.gzipSync(stateCache.slimRaw, { level: 1 });
    }
    return { raw: stateCache.slimRaw, gz: stateCache.slimGz };
  }
  if (!stateCache.fullRaw) {
    const fullSync = Object.assign({}, stateCache.baseObj.sync, { lastTickTime, filled, liveN, bfN, bfPending });
    const fullObj = Object.assign({}, stateCache.baseObj, { pairs: ALL_PAIRS, settingsSchema: STATIC_SCHEMA, sync: fullSync });
    stateCache.fullRaw = Buffer.from(JSON.stringify(fullObj));
    stateCache.fullGz = zlib.gzipSync(stateCache.fullRaw, { level: 1 });
  }
  return { raw: stateCache.fullRaw, gz: stateCache.fullGz };
}

function sendBinaryBatch(req, res, rawBuf, curDay, curSeq, mode) {
  const hdrs = {
    "Content-Type": "application/octet-stream",
    "Cache-Control": "no-store",
    "X-Day-Epoch": String(curDay),
    "X-Tick-Seq": String(curSeq),
    "X-Batch-Mode": mode,
    "X-Boot-Id": SERVER_BOOT_ID
  };
  const useGz = rawBuf.length >= 128 && /\bgzip\b/i.test(String(req.headers["accept-encoding"] || ""));
  if (!useGz) {
    res.writeHead(200, hdrs);
    res.end(rawBuf);
    return;
  }
  zlib.gzip(rawBuf, { level: 1 }, (err, gz) => {
    if (err) { sendJson(res, 500, { error: "Compression error" }); return; }
    hdrs["Content-Encoding"] = "gzip";
    res.writeHead(200, hdrs);
    res.end(gz);
  });
}

const MONITOR_PAGE = String.raw`<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>WallSpectrum Server Monitor</title>
<style>
*{box-sizing:border-box}
html,body{height:100%;margin:0;overflow:hidden;background:#0b0f1a;color:#dfe6ff;font:11px/1.3 ui-monospace,Menlo,Consolas,monospace}
body{display:grid;grid-template-columns:1fr 1fr;gap:6px;padding:6px;height:100vh;height:100dvh}
#pg{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:4px;min-height:0;min-width:0}
.p{border:1px solid #243056;background:#121a2e;border-radius:4px;padding:3px 7px;display:flex;flex-direction:column;justify-content:center;min-width:0;white-space:nowrap;overflow:hidden}
.p span{font-size:clamp(9px,.9vw,13px);opacity:.8;overflow:hidden;text-overflow:ellipsis}
.p b{font-size:clamp(14px,1.8vw,26px);line-height:1.2}
#lg{background:#121a2e;border:1px solid #243056;border-radius:6px;padding:6px 8px;overflow:auto;font-size:11px;min-height:0;min-width:0}
#lg div{white-space:nowrap}
#lg h6{margin:6px 0 2px;color:#8d9ac8;font-size:9px;letter-spacing:.08em}
.ok{color:#4ade80}.warn{color:#facc15}.bad{color:#f87171}.dim{color:#7d8ab5}
@media(max-width:600px){body{grid-template-columns:1fr;grid-template-rows:minmax(0,1fr) minmax(0,1fr)}}
</style>
<body><div id=pg></div><div id=lg></div>
<script>
let prev = null, lr = 0, br = 0, np = 29;
const f = n => Number(n).toLocaleString();
const esc = s => String(s).replace(/&/g, '&').replace(/</g, '<');
const dur = s => { s = Math.max(0, Math.round(s)); return Math.floor(s / 3600) + 'h ' + Math.floor(s % 3600 / 60) + 'm ' + (s % 60) + 's'; };
const ln = (k, v) => '<div><span class=dim>' + k + '</span> ' + v + '</div>';
function fit() {
  const r = pg.getBoundingClientRect();
  let best = 1, bs = -1e9, c, rows, cw, ch, sc;
  for (c = 1; c <= 10; c++) {
    rows = Math.ceil(np / c); cw = (r.width - (c - 1) * 4) / c; ch = (r.height - (rows - 1) * 4) / rows;
    sc = -Math.abs(Math.log(cw / ch / 2.2)) - (cw < 90 || ch < 32 ? 10 : 0);
    if (sc > bs) { bs = sc; best = c; }
  }
  pg.style.gridTemplateColumns = 'repeat(' + best + ',minmax(0,1fr))';
  pg.style.gridTemplateRows = 'repeat(' + Math.ceil(np / best) + ',minmax(0,1fr))';
}
addEventListener('resize', fit);
async function go() {
  try {
    const r = await fetch('/status', { cache: 'no-store' });
    const j = await r.json(), now = Date.now() / 1000, b = j.backfill, left = j.activeDayEpoch + 86400 - now, bp = j.bfPending || {};
    if (prev && now > prev.t) {
      const dt = now - prev.t, inst = Math.max(0, (b.doneChunks - prev.chunks) / dt);
      lr = Math.max(0, (j.totalLive - prev.live) / dt);
      br = br ? br * 0.7 + inst * 0.3 : inst;
    }
    prev = { t: now, live: j.totalLive, chunks: b.doneChunks };
    const st = j.feedState, sc = st === 'LIVE' ? 'ok' : st === 'BACKFILLING' ? 'warn' : 'bad';
    const eta = b.active && br > 0 ? dur((b.totalChunks - b.doneChunks) / br) : '-';
    let cells = '', rows = '';
    np = Object.keys(j.lastTickTime).length;
    for (const p in j.lastTickTime) {
      const a = j.lastTickTime[p], age = a ? now - a : null, pend = bp[p] || 0;
      const cov = j.elapsed ? Math.min(100, j.filled[p] / j.elapsed * 100) : 0;
      const ac = age === null ? 'dim' : age < 10 ? 'ok' : age < 60 ? 'warn' : 'bad';
      cells += '<div class="p ' + (!j.wsConnected || pend > 0 ? 'bad' : 'ok') + '"><span>' + p + '</span><b>' + f(j.filled[p]) + '</b></div>';
      rows += ln(p, '<span class=' + ac + '>' + (age === null ? '-' : Math.round(age) + 's') + '</span> L ' + f(j.liveN[p]) + ' B ' + f(j.bfN[p]) + ' pend ' + pend + ' cov ' + cov.toFixed(0) + '%');
    }
    pg.innerHTML = cells; fit();
    const cfg = j.settings || {};
    const cycTxt = (cfg.minC === cfg.maxC) ? (cfg.minC + 's') : (cfg.minC + '-' + cfg.maxC + 's');
    lg.innerHTML = '<h6>STATUS</h6>' +
      ln('UI', '<a href="/" style="color:#4ade80">OPEN WALLSPECTRUM DASHBOARD</a>') +
      ln('FEED', '<span class=' + sc + '>' + st + '</span> WS ' + (j.wsConnected ? 'up' : 'DOWN') + ' subs ' + j.subscribedCount + '/' + j.totalPairs) +
      ln('PARAMS', 'CYCLE:' + esc(cycTxt) + ' SCAN:' + esc(cfg.scanInt) + 's SESS:' + esc(cfg.ssMin) + 'm R0:' + (cfg.r0Only ? 'ON' : 'OFF')) +
      ln('UPTIME', dur(j.uptime) + ' backfill runs ' + j.backfillSeq) +
      ln('MEMORY', '<span class=' + (j.rssMB > 400 ? 'bad' : 'ok') + '>' + j.rssMB + ' MB</span> of 512 MB') +
      ln('CPU', '<span class=' + (j.cpuPct > 8 ? 'bad' : 'ok') + '>' + j.cpuPct + '%</span> lag ' + j.lagMs + 'ms') +
      ln('LIVE TICKS', f(j.totalLive) + ' (' + lr.toFixed(1) + ' / sec)') +
      ln('BACKFILLED TICKS', f(j.totalBf)) +
      ln('BACKFILL', b.active ? b.pct + '% ' + b.currentPair + ' ' + f(b.doneChunks) + '/' + f(b.totalChunks) + ' chunks ' + br.toFixed(1) + '/s ETA ' + eta : 'idle') +
      ln('DAY (05:30 IST)', Math.floor(j.elapsed / 864) + '% reset in ' + dur(left)) +
      '<h6>PAIRS</h6>' + rows +
      '<h6>EVENTS</h6>' + j.recentEvents.slice().reverse().map(e => ln(e.ts.slice(11, 19), esc(e.type) + ' ' + esc(e.reason))).join('');
  } catch (e) { lg.innerHTML = '<div class=bad>ERROR ' + esc(e.message) + '</div>'; }
}
go(); setInterval(go, 2000);
</script>`;

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, `http://${req.headers.host || "localhost"}`), pathname = u.pathname;
  if (req.headers.origin || req.method === "OPTIONS") {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Api-Token");
    res.setHeader("Access-Control-Expose-Headers", "X-Day-Epoch, X-From-Index, X-To-Index, X-Pre-Length, X-Tick-Seq, X-Batch-Mode, X-Boot-Id");
    res.setHeader("Access-Control-Max-Age", "86400");
  }
  if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }

  if (req.method === "POST" && pathname === "/control") {
    try {
      const body = await readJsonBody(req);
      sendJson(res, 200, await handleControl(body));
    } catch (e) {
      sendJson(res, 400, { ok: false, error: e && e.message ? e.message : "Bad request" });
    }
    return;
  }

  if (req.method !== "GET") { res.writeHead(404); res.end("Not found"); return; }

  if (pathname === "/") {
    const fetchDest = String(req.headers["sec-fetch-dest"] || "");
    if (fetchDest !== "iframe" && fetchDest !== "frame") {
      res.writeHead(302, { "Location": "/dev", "Cache-Control": "no-store" });
      res.end();
      return;
    }
  }

  if (pathname === "/" || pathname === "/index.html") {
    const ic = getIndexCache();
    if (!ic) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(MONITOR_PAGE);
      return;
    }
    if (req.headers["if-none-match"] === ic.etag) {
      res.writeHead(304, { "ETag": ic.etag, "Cache-Control": "no-cache", "Vary": "Accept-Encoding" });
      res.end();
      return;
    }
    const useGz = /\bgzip\b/i.test(String(req.headers["accept-encoding"] || ""));
    const hdrs = {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-cache",
      "ETag": ic.etag,
      "Vary": "Accept-Encoding"
    };
    if (useGz) hdrs["Content-Encoding"] = "gzip";
    res.writeHead(200, hdrs);
    res.end(useGz ? ic.gz : ic.raw);
    return;
  }

  if (pathname === "/monitor") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    res.end(MONITOR_PAGE);
    return;
  }

  if (pathname === "/ping") {
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    res.end("ok");
    return;
  }

  if (pathname === "/state") {
    const sp = getStatePayload(u.searchParams.get("slim") === "1");
    const useGz = /\bgzip\b/i.test(String(req.headers["accept-encoding"] || ""));
    const hdrs = {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Vary": "Accept-Encoding"
    };
    if (useGz) hdrs["Content-Encoding"] = "gzip";
    res.writeHead(200, hdrs);
    res.end(useGz ? sp.gz : sp.raw);
    return;
  }

  if (pathname === "/ticks-batch") {
    checkRollover();
    const curDay = activeDayEpoch, curSeq = tickSeq;
    const clientDay = Number(u.searchParams.get("day") || 0);
    const clientSince = Number(u.searchParams.get("since") || 0);
    const clientBoot = String(u.searchParams.get("boot") || "");
    const bootOk = clientBoot === SERVER_BOOT_ID && clientDay === curDay && Number.isFinite(clientSince) && clientSince >= dayStartSeq;
    if (bootOk && clientSince === curSeq) {
      res.writeHead(204, {
        "Cache-Control": "no-store",
        "X-Day-Epoch": String(curDay),
        "X-Tick-Seq": String(curSeq),
        "X-Batch-Mode": "none",
        "X-Boot-Id": SERVER_BOOT_ID
      });
      res.end();
      return;
    }
    if (bootOk && clientSince < curSeq && (curSeq - clientSince) <= TICK_LOG_CAP) {
      const firstSlot = (clientSince + 1) & TICK_LOG_MASK;
      if (tlSeq[firstSlot] === clientSince + 1) {
        const count = curSeq - clientSince;
        const rawBuf = Buffer.allocUnsafe(8 + count * 16);
        rawBuf.writeUInt32LE(0x57534244, 0);
        rawBuf.writeUInt32LE(count, 4);
        for (let k = 0; k < count; k++) {
          const s = clientSince + 1 + k;
          const slot = s & TICK_LOG_MASK;
          const off = 8 + k * 16;
          rawBuf.writeInt32LE(tlPair[slot], off);
          rawBuf.writeInt32LE(tlIdx[slot], off + 4);
          rawBuf.writeDoubleLE(tlVal[slot], off + 8);
        }
        sendBinaryBatch(req, res, rawBuf, curDay, curSeq, "delta");
        return;
      }
    }
    const items = [];
    let totalBytes = 8;
    for (let pi = 0; pi < ALL_PAIRS.length; pi++) {
      const p = ALL_PAIRS[pi];
      const pLen = hasPre[p] ? PRE_ROLL_SECS : 0;
      const dLen = maxIdxWritten[p] >= 0 ? (maxIdxWritten[p] + 1) : 0;
      if (pLen === 0 && dLen === 0) continue;
      items.push({ pi, p, pLen, dLen });
      totalBytes += 16 + (pLen + dLen) * 8;
    }
    const rawBuf = Buffer.allocUnsafe(totalBytes);
    rawBuf.writeUInt32LE(0x57534246, 0);
    rawBuf.writeUInt32LE(items.length, 4);
    let off = 8;
    for (let k = 0; k < items.length; k++) {
      const it = items[k];
      rawBuf.writeUInt32LE(it.pi, off);
      rawBuf.writeUInt32LE(it.pLen, off + 4);
      rawBuf.writeUInt32LE(it.dLen, off + 8);
      rawBuf.writeUInt32LE(0, off + 12);
      off += 16;
      if (it.pLen > 0) {
        const pb = Buffer.from(preTicks[it.p].buffer, preTicks[it.p].byteOffset, it.pLen * 8);
        pb.copy(rawBuf, off);
        off += it.pLen * 8;
      }
      if (it.dLen > 0) {
        const db = Buffer.from(dayTicks[it.p].buffer, dayTicks[it.p].byteOffset, it.dLen * 8);
        db.copy(rawBuf, off);
        off += it.dLen * 8;
      }
    }
    sendBinaryBatch(req, res, rawBuf, curDay, curSeq, "full");
    return;
  }

  if (pathname === "/status") {
    checkRollover();
    sendJson(res, 200, {
      uptime: Math.floor(process.uptime()), lastRestart: startedAtIso, lastRestartEpoch: startedAtEpoch,
      activeDayEpoch, feedState: feedState(), wsConnected, subscribedCount: subscribed.size, totalPairs: ALL_PAIRS.length,
      backfill: backfillState, backfillSeq, rssMB: Math.round(process.memoryUsage().rss / 1048576),
      lastTickTime, recentEvents, filled, liveN, bfN, bfPending, totalLive, totalBf,
      elapsed: Math.min(DAY_SECS, nowSec() - activeDayEpoch + 1), cpuPct: Math.round(cpuPct * 10) / 10, lagMs,
      settings: settings.getValues()
    });
    return;
  }

  if (pathname === "/ticks") {
    const pair = u.searchParams.get("pair") || "";
    if (!PAIR_SET.has(pair)) { sendJson(res, 400, { error: "Invalid pair" }); return; }
    checkRollover();
    const nowIdx = Math.max(0, Math.min(DAY_SECS - 1, nowSec() - activeDayEpoch));
    let from = parseInt(u.searchParams.get("from") || "0", 10);
    if (!Number.isFinite(from) || from < 0) from = 0;
    const clientDay = u.searchParams.get("day");
    if (clientDay && Number(clientDay) !== activeDayEpoch) from = 0;
    if (from > nowIdx) from = nowIdx;
    const preLen = from === 0 && u.searchParams.get("pre") === "1" ? PRE_ROLL_SECS : 0;
    const sliceLen = Math.max(0, nowIdx - from + 1);
    const out = new Float64Array(preLen + sliceLen);
    if (preLen) out.set(preTicks[pair], 0);
    if (sliceLen > 0) out.set(dayTicks[pair].subarray(from, nowIdx + 1), preLen);
    zlib.gzip(Buffer.from(out.buffer, out.byteOffset, out.byteLength), { level: 1 }, (err, gz) => {
      if (err) { sendJson(res, 500, { error: "Compression error" }); return; }
      res.writeHead(200, {
        "Content-Type": "application/octet-stream", "Content-Encoding": "gzip", "Cache-Control": "no-store",
        "X-Day-Epoch": String(activeDayEpoch), "X-From-Index": String(from), "X-To-Index": String(nowIdx), "X-Pre-Length": String(preLen)
      });
      res.end(gz);
    });
    return;
  }

  res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("Not found");
});
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

if (process.env.RENDER_EXTERNAL_URL) {
  setInterval(() => { fetch(process.env.RENDER_EXTERNAL_URL + "/ping").catch(() => {}); }, 4 * 60 * 1000).unref();
}

function shutdown(sig) {
  if (shuttingDown) return;
  shuttingDown = true;
  log("SHUTDOWN", `${sig} received`);
  clearTimers();
  clearTimeout(reconnectTimer);
  try { if (liveWs) liveWs.close(1000, "shutting down"); } catch {}
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

server.listen(PORT, async () => {
  log("START", `WallSpectrum 29-pair server on port ${PORT}, activeDayEpoch ${activeDayEpoch}, ${ALL_PAIRS.length} pairs`);
  await settings.load();
  connectLiveWs(false);
  runBackfill("startup", null);
});
