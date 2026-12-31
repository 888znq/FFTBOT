"use strict";
// Historical ticks_history gap scanner and concurrent backfill worker pool.
const WebSocket = require("ws");
const {
  WS_URL,
  DAY_SECS,
  PRE_ROLL_SECS,
  CHUNK_SECS,
  BACKFILL_CONCURRENCY,
  ALL_PAIRS,
  sleep,
  nowSec,
  log
} = require("./constants");

function createBackfillSlot() {
  let ws = null;
  let nextReqId = 1;
  const closeWs = () => {
    if (ws) { try { ws.terminate(); } catch {} ws = null; }
  };
  const ensureOpen = () => {
    if (ws && ws.readyState === WebSocket.OPEN) return Promise.resolve(ws);
    closeWs();
    return new Promise((resolve, reject) => {
      let settled = false;
      let sock = null;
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
    try { sock = await ensureOpen(); } catch {
      return { ok: false, closedMarket: false, rateLimited: false, times: null, prices: null };
    }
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
        resolve({
          ok: !!ok,
          closedMarket: !!closedMarket,
          rateLimited: !!rateLimited,
          times: times || null,
          prices: prices || null
        });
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

function createBackfill({ store, marketHours, isShuttingDown, eventBus }) {
  const emitEv = (eventBus && typeof eventBus.emit === "function") ? eventBus.emit.bind(eventBus) : () => null;
  let backfillState = { active: false, pct: 100, doneChunks: 0, totalChunks: 0, currentPair: null, reason: null };
  let queuedReason = null;
  let queuedForce = null;
  let queuedOnly = null;
  let backfillSeq = 0;
  let gapRetryCount = 0;
  const preBackfillDay = {};

  function findPairGaps(pair, dayEpoch, endSec, forceFromSec) {
    const gapMin = /^cry/i.test(pair) ? 120 : 900;
    const gaps = [];
    let preMiss = 0;
    for (let i = 0; i < PRE_ROLL_SECS; i++) if (store.preTicks[pair][i] === -1) preMiss++;
    if (preMiss > 0 && preBackfillDay[pair] !== dayEpoch) gaps.push([dayEpoch - PRE_ROLL_SECS, dayEpoch - 1]);
    const maxIdx = Math.min(DAY_SECS - 1, Math.max(0, endSec - dayEpoch));
    const prices = store.dayTicks[pair];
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
    const joined = [];
    for (const g of gaps) {
      const last = joined[joined.length - 1];
      if (last && last[0] >= dayEpoch && g[0] - last[1] <= 60) last[1] = g[1];
      else joined.push(g);
    }
    return joined;
  }

  async function runBackfill(reason, forceFromSec, onlyPairs) {
    if (backfillState.active) {
      if (queuedReason) {
        queuedOnly = (queuedOnly && onlyPairs) ? queuedOnly.concat(onlyPairs) : null;
        queuedForce = (queuedForce != null && forceFromSec != null)
          ? Math.min(queuedForce, forceFromSec)
          : (queuedForce != null ? queuedForce : (forceFromSec != null ? forceFromSec : null));
      } else {
        queuedOnly = onlyPairs || null;
        queuedForce = forceFromSec != null ? forceFromSec : null;
      }
      queuedReason = reason;
      return;
    }
    store.checkRollover();
    if (reason !== "gap-retry") gapRetryCount = 0;
    const targetDay = store.activeDayEpoch;
    const endSec = nowSec();
    const queue = [];
    for (const pair of ALL_PAIRS) {
      if (onlyPairs && onlyPairs.indexOf(pair) < 0) continue;
      const pairEnd = marketHours.fxFetchEnd(pair, endSec);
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
    emitEv("BACKFILL_START", "P2", "BACKFILL", `Backfill started (${reason}): ${queue.length} chunks`, { reason, chunks: queue.length });
    for (const p of ALL_PAIRS) store.bfPending[p] = 0;
    for (const q of queue) store.bfPending[q.pair]++;
    const closed = {};
    let cursor = 0;
    let failedChunks = 0;

    const slot = async n => {
      const conn = createBackfillSlot();
      try {
        if (n) await sleep(n * 450);
        while (store.activeDayEpoch === targetDay && !isShuttingDown()) {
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
              for (let i = 0; i < len; i++) store.recordTick(t.pair, +res.times[i], +res.prices[i], "B");
            }
            if (res.ok && t.e < targetDay) preBackfillDay[t.pair] = targetDay;
            await sleep(150);
          }
          if (store.bfPending[t.pair] > 0) store.bfPending[t.pair]--;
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
    for (const p of ALL_PAIRS) store.bfPending[p] = 0;
    log("BACKFILL_COMPLETE", `complete (${reason}) - ${backfillState.doneChunks}/${queue.length} chunks` + (failedChunks ? ` (${failedChunks} failed)` : ""));
    emitEv("BACKFILL_COMPLETE", failedChunks > 0 ? "P1" : "P2", "BACKFILL", `Backfill complete (${reason}): ${backfillState.doneChunks}/${queue.length} chunks${failedChunks ? " (" + failedChunks + " failed)" : ""}`, { reason, done: backfillState.doneChunks, total: queue.length, failed: failedChunks, seq: backfillSeq });
    if (queuedReason) {
      const next = queuedReason, nextForce = queuedForce, nextOnly = queuedOnly;
      queuedReason = null; queuedForce = null; queuedOnly = null;
      runBackfill(next, nextForce, nextOnly);
    } else if (failedChunks > 0 && gapRetryCount < 2 && !isShuttingDown()) {
      gapRetryCount++;
      log("BACKFILL_RETRY", `scheduling gap-retry #${gapRetryCount} in 15s for ${failedChunks} missed chunks`);
      setTimeout(() => { if (!isShuttingDown()) runBackfill("gap-retry", null); }, 15000).unref();
    }
  }

  return {
    runBackfill,
    get state() { return backfillState; },
    get seq() { return backfillSeq; }
  };
}

module.exports = { createBackfill };
