"use strict";
// HTTP request handler: /control, /state, /ticks-batch, /ticks, /status, /trade, /ping, /monitor, and static public/ assets.
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const crypto = require("crypto");
const {
  DAY_SECS,
  PRE_ROLL_SECS,
  ALL_PAIRS,
  PAIR_SET,
  nowSec,
  ssDefSel,
  startedAtIso,
  startedAtEpoch,
  recentEvents
} = require("./constants");
const { MONITOR_PAGE } = require("./monitor-page");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8"
};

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

function createRequestHandler({ store, marketHours, backfill, liveFeed, settings, trader, bridge, eventBus, publicDir }) {
  const STATIC_SCHEMA = settings.getSchema();
  const ADMIN_KEY = String(process.env.ADMIN_KEY || "");
  const PUBLIC_ROOT = path.resolve(publicDir);
  const assetCache = new Map();
  let authFails = [];
  let stateCache = null;

  function adminOk(req) {
    if (!ADMIN_KEY) return { ok: true };
    const now = Date.now();
    authFails = authFails.filter(t => now - t < 60000);
    if (authFails.length >= 20) return { ok: false, code: 429, error: "Too many wrong keys, wait a minute" };
    const got = Buffer.from(String(req.headers["x-admin-key"] || ""));
    const want = Buffer.from(ADMIN_KEY);
    if (got.length === want.length && crypto.timingSafeEqual(got, want)) return { ok: true };
    authFails.push(now);
    return { ok: false, code: 401, error: "Admin key required" };
  }

  async function handleControl(body) {
    const action = body && body.action;
    if (action === "set_amount") return await settings.apply({ stake: body.amount }, { source: "control" });
    if (action === "set_settings") {
      const patch = (body.patch && typeof body.patch === "object")
        ? body.patch
        : ((body.settings && typeof body.settings === "object") ? body.settings : body);
      return await settings.apply(patch, { source: "control" });
    }
    if (action === "reset_settings") return await settings.reset({ source: "control" });
    if (action === "rescan") { if (trader && typeof trader.rescan === "function") trader.rescan(); return { ok: true }; }
    if (action === "emit_test_event") {
      const ev = eventBus ? eventBus.emit("SYSTEM_TEST", "P1", "SYSTEM", String(body.note || "Forced SSE verification event"), { source: "control" }) : null;
      return { ok: true, event: ev };
    }
    return { ok: false, error: "Unknown action" };
  }

  function getCachedAsset(absPath) {
    try {
      const st = fs.statSync(absPath);
      if (!st.isFile()) return null;
      const hit = assetCache.get(absPath);
      if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size && hit.ino === st.ino) return hit;
      const raw = fs.readFileSync(absPath);
      const gz = zlib.gzipSync(raw, { level: 6 });
      const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}-${(st.ino || 0).toString(16)}"`;
      const entry = { mtimeMs: st.mtimeMs, size: st.size, ino: st.ino, raw, gz, etag };
      assetCache.set(absPath, entry);
      return entry;
    } catch {
      assetCache.delete(absPath);
      return null;
    }
  }

  function serveStaticAsset(req, res, relPath) {
    const cleanRel = String(relPath || "").replace(/^\/+/, "");
    if (!cleanRel || cleanRel === "dev.html") return false;
    const absPath = path.resolve(PUBLIC_ROOT, cleanRel);
    if (absPath !== PUBLIC_ROOT && !absPath.startsWith(PUBLIC_ROOT + path.sep)) return false;
    const ext = path.extname(absPath).toLowerCase();
    const mime = MIME_TYPES[ext];
    if (!mime) return false;
    const item = getCachedAsset(absPath);
    if (!item) return false;
    if (req.headers["if-none-match"] === item.etag) {
      res.writeHead(304, { "ETag": item.etag, "Cache-Control": "no-cache", "Vary": "Accept-Encoding" });
      res.end();
      return true;
    }
    const useGz = item.raw.length >= 256 && /\bgzip\b/i.test(String(req.headers["accept-encoding"] || ""));
    const hdrs = {
      "Content-Type": mime,
      "Cache-Control": "no-cache",
      "ETag": item.etag,
      "Vary": "Accept-Encoding"
    };
    if (useGz) hdrs["Content-Encoding"] = "gzip";
    res.writeHead(200, hdrs);
    res.end(useGz ? item.gz : item.raw);
    return true;
  }

  function getStatePayload(slim) {
    store.checkRollover();
    const syncNow = nowSec();
    const sv = settings.getVersion();
    const bfState = backfill.state;
    const bfSeq = backfill.seq;
    const key = `${syncNow}|${store.activeDayEpoch}|${sv}|${bfSeq}|${liveFeed.wsConnected ? 1 : 0}|${bfState.active ? 1 : 0}|${bfState.doneChunks}|${liveFeed.subscribed.size}`;
    if (!stateCache || stateCache.key !== key) {
      const syncFxClosed = marketHours.fxClosedAt(syncNow);
      const closedPairs = {};
      let syncedCount = 0;
      const readyPairs = [];
      for (let i = 0; i < ALL_PAIRS.length; i++) {
        const sp = ALL_PAIRS[i];
        const spClosed = marketHours.pairClosedAt(sp, syncNow);
        if (spClosed) closedPairs[sp] = 1;
        const spPend = store.bfPending[sp] || 0;
        const spFill = store.filled[sp] || 0;
        if (spPend === 0 && spFill > 0) readyPairs.push(sp);
        const spBfOk = spPend === 0 && (spFill > 0 || spClosed);
        const spLast = store.lastTickTime[sp];
        const spLiveOk = spClosed || (liveFeed.wsConnected && spLast != null && (syncNow - spLast) <= 90);
        if (spBfOk && spLiveOk) syncedCount++;
      }
      const cfg = settings.getValues();
      const baseObj = {
        dayEpoch: store.activeDayEpoch,
        feedState: liveFeed.feedState(),
        wsConnected: liveFeed.wsConnected,
        backfill: bfState,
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
          subscribedCount: liveFeed.subscribed.size,
          totalPairs: ALL_PAIRS.length,
          syncedCount,
          allSynced: ALL_PAIRS.length > 0 && syncedCount === ALL_PAIRS.length && !bfState.active,
          backfillSeq: bfSeq,
          elapsed: Math.min(DAY_SECS, syncNow - store.activeDayEpoch + 1),
          fxClosed: syncFxClosed,
          closedPairs,
          totalLive: store.totalLive,
          totalBf: store.totalBf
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
      const fullSync = Object.assign({}, stateCache.baseObj.sync, {
        lastTickTime: store.lastTickTime,
        filled: store.filled,
        liveN: store.liveN,
        bfN: store.bfN,
        bfPending: store.bfPending
      });
      const fullObj = Object.assign({}, stateCache.baseObj, {
        pairs: ALL_PAIRS,
        settingsSchema: STATIC_SCHEMA,
        sync: fullSync
      });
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
      "X-Boot-Id": store.SERVER_BOOT_ID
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

  return async function handleRequest(req, res) {
    const u = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    const pathname = u.pathname;
    if (req.headers.origin || req.method === "OPTIONS") {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Api-Token, X-Admin-Key, X-Bridge-Secret, Last-Event-ID");
      res.setHeader("Access-Control-Expose-Headers", "X-Day-Epoch, X-From-Index, X-To-Index, X-Pre-Length, X-Tick-Seq, X-Batch-Mode, X-Boot-Id");
      res.setHeader("Access-Control-Max-Age", "86400");
    }
    if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }

    if (req.method === "POST" && pathname === "/control") {
      try {
        const auth = adminOk(req);
        if (!auth.ok) { sendJson(res, auth.code, { ok: false, error: auth.error, auth: true }); return; }
        const body = await readJsonBody(req);
        sendJson(res, 200, await handleControl(body));
      } catch (e) {
        sendJson(res, 400, { ok: false, error: e && e.message ? e.message : "Bad request" });
      }
      return;
    }

    if (req.method === "POST" && pathname === "/bridge/dispatch") {
      try {
        const auth = adminOk(req);
        if (!auth.ok) { sendJson(res, auth.code, { ok: false, error: auth.error, auth: true }); return; }
        const body = await readJsonBody(req);
        const br = typeof bridge === "function" ? bridge() : bridge;
        if (!br) { sendJson(res, 503, { ok: false, error: "Bridge unavailable" }); return; }
        const resBc = br.broadcast(String(body.type || "extos_event"), body.payload || {}, { role: body.role || null });
        sendJson(res, 200, { ok: true, ...resBc });
      } catch (e) {
        sendJson(res, 400, { ok: false, error: e && e.message ? e.message : "Bad request" });
      }
      return;
    }

    if ((req.method === "GET" || req.method === "HEAD") && pathname === "/ping") {
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
      res.end(req.method === "HEAD" ? undefined : "ok");
      return;
    }
    if (req.method === "HEAD" && (pathname === "/" || pathname === "/index.html")) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end();
      return;
    }

    if (req.method !== "GET") { res.writeHead(404); res.end("Not found"); return; }

    // Root "/" serves public/index.html directly; /dev remains at /dev

    if (pathname === "/" || pathname === "/index.html") {
      if (serveStaticAsset(req, res, "index.html")) return;
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(MONITOR_PAGE);
      return;
    }

    if (pathname === "/monitor") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      res.end(MONITOR_PAGE);
      return;
    }

    if (pathname === "/events") {
      if (!eventBus) return sendJson(res, 503, { ok: false, error: "Event bus unavailable" });
      eventBus.attachSse(req, res, u);
      return;
    }
    if (pathname === "/events/recent") {
      if (!eventBus) return sendJson(res, 503, { ok: false, error: "Event bus unavailable" });
      const lim = Number(u.searchParams.get("limit") || 50);
      const afterId = Number(u.searchParams.get("afterId") || 0);
      const prioRaw = String(u.searchParams.get("priority") || "").trim();
      const prios = prioRaw ? prioRaw.split(",").filter(Boolean) : null;
      const stats = eventBus.getStats();
      const events = eventBus.getRecent(lim, afterId, prios);
      return sendJson(res, 200, { ok: true, bootId: stats.bootId, lastId: stats.lastId, sseClients: stats.sseClients, count: events.length, events });
    }
    if (pathname === "/trade") return sendJson(res, 200, trader.view());
    if (pathname === "/board") return sendJson(res, 200, trader.board());
    if (pathname === "/telemetry/snapshot") {
            const v = trader.view(), c = settings.getValues(), list = trader.journal();
      if (!list) return sendJson(res, 200, { ok: false, error: "History not loaded" });
      const fmt = (ms, off) => new Date(ms + off).toISOString().slice(0, 19).replace("T", " ");
      const state = { autoTrade: v.auto, stake: v.stake, mgSteps: v.mg.mgSteps, mgMult: v.mg.mgMult, mgWait: v.mg.mgWait, mgPayout: v.mg.mgPayout, minC: c.minC, maxC: c.maxC, scanInt: c.scanInt, ssMin: c.ssMin, r0Only: !!c.r0Only };
      if (v.bal !== null) state.balance = v.bal;
      const trades = list.map(t => ({
                contract_id: String(t.id), timestamp_utc: fmt(t.t, 0) + " UTC", timestamp_ist: fmt(t.t, 19800000) + " IST",
        day_epoch: Math.floor(t.t / 86400000) * 86400, pair: t.sym, direction: t.type, stake: t.amt, mg_level: t.mg, mg: t.mg, outcome: t.status, profit: t.profit
      }));
      return sendJson(res, 200, { ok: true, state, trades });
    }

    if (pathname === "/bridge/status") {
      const br = typeof bridge === "function" ? bridge() : bridge;
      return sendJson(res, 200, br ? br.getStatus() : { ok: false, connected: 0 });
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
      store.checkRollover();
      const curDay = store.activeDayEpoch;
      const curSeq = store.tickSeq;
      const clientDay = Number(u.searchParams.get("day") || 0);
      const clientSince = Number(u.searchParams.get("since") || 0);
      const clientBoot = String(u.searchParams.get("boot") || "");
      const bootOk = clientBoot === store.SERVER_BOOT_ID && clientDay === curDay && Number.isFinite(clientSince) && clientSince >= store.dayStartSeq;
      if (bootOk && clientSince === curSeq) {
        res.writeHead(204, {
          "Cache-Control": "no-store",
          "X-Day-Epoch": String(curDay),
          "X-Tick-Seq": String(curSeq),
          "X-Batch-Mode": "none",
          "X-Boot-Id": store.SERVER_BOOT_ID
        });
        res.end();
        return;
      }
      if (bootOk && clientSince < curSeq && (curSeq - clientSince) <= store.TICK_LOG_CAP) {
        const firstSlot = (clientSince + 1) & store.TICK_LOG_MASK;
        if (store.tlSeq[firstSlot] === clientSince + 1) {
          const count = curSeq - clientSince;
          const rawBuf = Buffer.allocUnsafe(8 + count * 16);
          rawBuf.writeUInt32LE(0x57534244, 0);
          rawBuf.writeUInt32LE(count, 4);
          for (let k = 0; k < count; k++) {
            const s = clientSince + 1 + k;
            const slot = s & store.TICK_LOG_MASK;
            const off = 8 + k * 16;
            rawBuf.writeInt32LE(store.tlPair[slot], off);
            rawBuf.writeInt32LE(store.tlIdx[slot], off + 4);
            rawBuf.writeDoubleLE(store.tlVal[slot], off + 8);
          }
          sendBinaryBatch(req, res, rawBuf, curDay, curSeq, "delta");
          return;
        }
      }
      const items = [];
      let totalBytes = 8;
      for (let pi = 0; pi < ALL_PAIRS.length; pi++) {
        const p = ALL_PAIRS[pi];
        const pLen = store.hasPre[p] ? PRE_ROLL_SECS : 0;
        const dLen = store.maxIdxWritten[p] >= 0 ? (store.maxIdxWritten[p] + 1) : 0;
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
          const pb = Buffer.from(store.preTicks[it.p].buffer, store.preTicks[it.p].byteOffset, it.pLen * 8);
          pb.copy(rawBuf, off);
          off += it.pLen * 8;
        }
        if (it.dLen > 0) {
          const db = Buffer.from(store.dayTicks[it.p].buffer, store.dayTicks[it.p].byteOffset, it.dLen * 8);
          db.copy(rawBuf, off);
          off += it.dLen * 8;
        }
      }
      sendBinaryBatch(req, res, rawBuf, curDay, curSeq, "full");
      return;
    }

    if (pathname === "/status") {
      store.checkRollover();
      sendJson(res, 200, {
        uptime: Math.floor(process.uptime()),
        lastRestart: startedAtIso,
        lastRestartEpoch: startedAtEpoch,
        activeDayEpoch: store.activeDayEpoch,
        feedState: liveFeed.feedState(),
        wsConnected: liveFeed.wsConnected,
        subscribedCount: liveFeed.subscribed.size,
        totalPairs: ALL_PAIRS.length,
        backfill: backfill.state,
        backfillSeq: backfill.seq,
        rssMB: Math.round(process.memoryUsage().rss / 1048576),
        lastTickTime: store.lastTickTime,
        recentEvents,
        filled: store.filled,
        liveN: store.liveN,
        bfN: store.bfN,
        bfPending: store.bfPending,
        totalLive: store.totalLive,
        totalBf: store.totalBf,
        elapsed: Math.min(DAY_SECS, nowSec() - store.activeDayEpoch + 1),
        cpuPct: Math.round(store.cpuPct * 10) / 10,
        lagMs: store.lagMs,
        bridge: (typeof bridge === "function" ? bridge() : bridge) ? (typeof bridge === "function" ? bridge() : bridge).getStatus() : null,
        eventBus: eventBus ? eventBus.getStats() : null,
        settings: settings.getValues()
      });
      return;
    }

    if (pathname === "/ticks") {
      const pair = u.searchParams.get("pair") || "";
      if (!PAIR_SET.has(pair)) { sendJson(res, 400, { error: "Invalid pair" }); return; }
      store.checkRollover();
      const nowIdx = Math.max(0, Math.min(DAY_SECS - 1, nowSec() - store.activeDayEpoch));
      let from = parseInt(u.searchParams.get("from") || "0", 10);
      if (!Number.isFinite(from) || from < 0) from = 0;
      const clientDay = u.searchParams.get("day");
      if (clientDay && Number(clientDay) !== store.activeDayEpoch) from = 0;
      if (from > nowIdx) from = nowIdx;
      const preLen = from === 0 && u.searchParams.get("pre") === "1" ? PRE_ROLL_SECS : 0;
      const sliceLen = Math.max(0, nowIdx - from + 1);
      const out = new Float64Array(preLen + sliceLen);
      if (preLen) out.set(store.preTicks[pair], 0);
      if (sliceLen > 0) out.set(store.dayTicks[pair].subarray(from, nowIdx + 1), preLen);
      zlib.gzip(Buffer.from(out.buffer, out.byteOffset, out.byteLength), { level: 1 }, (err, gz) => {
        if (err) { sendJson(res, 500, { error: "Compression error" }); return; }
        res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Encoding": "gzip",
          "Cache-Control": "no-store",
          "X-Day-Epoch": String(store.activeDayEpoch),
          "X-From-Index": String(from),
          "X-To-Index": String(nowIdx),
          "X-Pre-Length": String(preLen)
        });
        res.end(gz);
      });
      return;
    }

    if (serveStaticAsset(req, res, pathname)) return;

    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
  };
}

module.exports = { createRequestHandler };
