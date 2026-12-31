"use strict";
// Live Deriv public tick WebSocket connection, keepalive, and reconnect manager.
const WebSocket = require("ws");
const {
  WS_URL,
  ALL_PAIRS,
  sleep,
  nowSec,
  isFxPair,
  log
} = require("./constants");

function createLiveFeed({ store, marketHours, backfill, isShuttingDown, eventBus }) {
  const emitEv = (eventBus && typeof eventBus.emit === "function") ? eventBus.emit.bind(eventBus) : () => null;
  let liveWs = null;
  let wsConnected = false;
  let attempts = 0;
  let reconnectTimer = null;
  let pingTimer = null;
  let resubTimer = null;
  let downAt = null;
  const subscribed = new Set();

  const feedState = () => (!wsConnected ? "RECONNECTING" : backfill.state.active ? "BACKFILLING" : "LIVE");

  function clearTimers() {
    clearInterval(pingTimer);
    clearInterval(resubTimer);
    pingTimer = resubTimer = null;
  }

  async function subscribeAll(ws) {
    let id = 1;
    for (const pair of ALL_PAIRS) {
      if (ws !== liveWs || ws.readyState !== WebSocket.OPEN) return;
      if (subscribed.has(pair) || (isFxPair(pair) && marketHours.fxClosedAt(nowSec()))) continue;
      try { ws.send(JSON.stringify({ ticks: pair, subscribe: 1, req_id: id++ })); } catch {}
      await sleep(45);
    }
  }

  function scheduleReconnect(reason) {
    if (isShuttingDown() || reconnectTimer) return;
    attempts++;
    const delay = Math.min(30000, 1000 * Math.pow(2, Math.min(attempts - 1, 5)));
    log("RECONNECTING", `in ${delay}ms (attempt ${attempts}): ${reason}`);
    reconnectTimer = setTimeout(() => { reconnectTimer = null; connectLiveWs(true); }, delay);
  }

  function connectLiveWs(isReconnect) {
    if (isShuttingDown()) return;
    clearTimers();
    subscribed.clear();
    let ws;
    try { ws = new WebSocket(WS_URL); } catch (err) {
      wsConnected = false;
      scheduleReconnect(err.message);
      return;
    }
    liveWs = ws;
    ws.on("open", () => {
      if (ws !== liveWs) return;
      wsConnected = true;
      const missedFrom = downAt;
      downAt = null;
      attempts = 0;
      const downSec = missedFrom ? Math.max(0, nowSec() - missedFrom) : 0;
      log("DERIV_OPEN", `connected; subscribing to ${ALL_PAIRS.length} pairs`);
      emitEv("FEED_WS_UP", isReconnect ? "P1" : "P2", "FEED", isReconnect ? `Deriv tick feed reconnected (down ${downSec}s)` : `Deriv tick feed connected (${ALL_PAIRS.length} pairs)`, { reconnected: !!isReconnect, downSec, pairs: ALL_PAIRS.length });
      subscribeAll(ws);
      pingTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          try { ws.ping(); ws.send(JSON.stringify({ ping: 1 })); } catch {}
        }
      }, 25000);
      let fxWasClosed = marketHours.fxClosedAt(nowSec());
      let ticks = 0;
      resubTimer = setInterval(() => {
        if (ws.readyState !== WebSocket.OPEN) return;
        ticks++;
        const fxClosed = marketHours.fxClosedAt(nowSec());
        const fxJustOpened = fxWasClosed && !fxClosed;
        fxWasClosed = fxClosed;
        if (fxClosed) for (const p of ALL_PAIRS) if (isFxPair(p)) subscribed.delete(p);
        if (fxJustOpened || (ticks % 10 === 0 && subscribed.size < ALL_PAIRS.length)) subscribeAll(ws);
        if (fxJustOpened) {
          emitEv("FX_MARKET_OPEN", "P2", "FEED", "FX markets reopened; starting FX backfill", {});
          backfill.runBackfill("fx-open", store.activeDayEpoch, ALL_PAIRS.filter(isFxPair));
        }
      }, 30000);
      if (isReconnect) backfill.runBackfill("reconnect-recovery", missedFrom || (nowSec() - 300));
    });
    ws.on("message", raw => {
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.msg_type === "tick" && msg.tick) {
          subscribed.add(msg.tick.symbol);
          store.recordTick(msg.tick.symbol, msg.tick.epoch, msg.tick.quote, "L");
        } else if (msg.error && msg.echo_req && msg.echo_req.ticks && msg.error.code === "RateLimit") {
          const sym = msg.echo_req.ticks;
          setTimeout(() => {
            if (ws === liveWs && ws.readyState === WebSocket.OPEN) {
              try { ws.send(JSON.stringify({ ticks: sym, subscribe: 1 })); } catch {}
            }
          }, 3000);
        }
      } catch {}
    });
    ws.on("error", err => {
      const msg = err && err.message ? err.message : String(err);
      log("DERIV_ERROR", msg);
      emitEv("FEED_WS_ERROR", "P0", "FEED", "Deriv tick feed WS error: " + msg, { error: msg }, { dedupeKey: "feed_ws_err", dedupeMs: 15000 });
    });
    ws.on("close", (code, reasonBuf) => {
      if (ws !== liveWs) return;
      wsConnected = false;
      clearTimers();
      if (!downAt) downAt = nowSec();
      const reasonStr = reasonBuf && reasonBuf.length ? reasonBuf.toString() : "";
      log("DERIV_CLOSED", `code ${code}${reasonStr ? " (" + reasonStr + ")" : ""}`);
      emitEv("FEED_WS_DOWN", "P0", "FEED", `Deriv tick feed disconnected (code ${code}${reasonStr ? ": " + reasonStr : ""})`, { code, reason: reasonStr }, { dedupeKey: "feed_ws_down", dedupeMs: 10000 });
      scheduleReconnect(`closed with code ${code}`);
    });
  }

  function close() {
    clearTimers();
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
    try { if (liveWs) liveWs.close(1000, "shutting down"); } catch {}
  }

  return {
    connectLiveWs,
    feedState,
    close,
    get wsConnected() { return wsConnected; },
    get subscribed() { return subscribed; }
  };
}

module.exports = { createLiveFeed };
