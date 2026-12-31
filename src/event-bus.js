"use strict";
// Unified 360-degree real-time Event Bus, 300-event ring buffer, and SSE (/events) stream for FFTBOT -> FFT.
const RING_CAP = 300;
const HB_MS = 15000;

function fmtIstTime(ms) {
  const d = new Date(ms + 19800000);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  const ss = String(d.getUTCSeconds()).padStart(2, "0");
  return hh + ":" + mm + ":" + ss + " IST";
}

function createEventBus(opts) {
  opts = opts || {};
  let bootId = String(opts.bootId || "");
  let seq = 0;
  const ring = [];
  const sseClients = new Set();
  const listeners = new Set();
  const dedupeMap = new Map();

  function setBootId(id) {
    bootId = String(id || "");
  }

  function onEvent(fn) {
    if (typeof fn === "function") listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function writeSse(res, block) {
    try {
      res.write(block);
      return true;
    } catch {
      sseClients.delete(res);
      try { res.end(); } catch {}
      return false;
    }
  }

  function formatSseEvent(ev) {
    return "id: " + ev.id + "\nevent: " + ev.type + "\ndata: " + JSON.stringify(ev) + "\n\n";
  }

  function emit(type, priority, category, summary, data, meta) {
    const now = Date.now();
    const m = meta || {};
    if (m.dedupeKey && m.dedupeMs > 0) {
      const prevAt = dedupeMap.get(m.dedupeKey) || 0;
      if (now - prevAt < m.dedupeMs) return null;
      dedupeMap.set(m.dedupeKey, now);
      if (dedupeMap.size > 400) {
        const firstK = dedupeMap.keys().next().value;
        if (firstK !== undefined) dedupeMap.delete(firstK);
      }
    }
    const ev = {
      id: ++seq,
      bootId,
      ts: now,
      tsIst: fmtIstTime(now),
      type: String(type || "EVENT"),
      priority: (priority === "P0" || priority === "P1" || priority === "P2") ? priority : "P2",
      category: String(category || "SYSTEM"),
      summary: String(summary || "").slice(0, 320),
      data: (data && typeof data === "object") ? data : {}
    };
    ring.push(ev);
    if (ring.length > RING_CAP) ring.shift();
    if (sseClients.size > 0) {
      const frame = formatSseEvent(ev);
      for (const res of Array.from(sseClients)) writeSse(res, frame);
    }
    for (const fn of listeners) {
      try { fn(ev); } catch {}
    }
    return ev;
  }

  function getRecent(limit, afterId, priorities) {
    const lim = Math.max(1, Math.min(RING_CAP, Number(limit) || 50));
    const after = Number(afterId) || 0;
    const pSet = (Array.isArray(priorities) && priorities.length)
      ? new Set(priorities.map(p => String(p).trim().toUpperCase()))
      : null;
    const filtered = ring.filter(ev => ev.id > after && (!pSet || pSet.has(ev.priority)));
    return filtered.slice(-lim);
  }

  function attachSse(req, res, u) {
    try { req.setTimeout(0); } catch {}
    try { res.setTimeout(0); } catch {}
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no",
      "Access-Control-Allow-Origin": "*"
    });
    if (typeof res.flushHeaders === "function") {
      try { res.flushHeaders(); } catch {}
    }

    const hdrId = Number(req.headers["last-event-id"] || 0);
    const qsId = Number((u && u.searchParams.get("since")) || 0);
    const since = Math.max(Number.isFinite(hdrId) ? hdrId : 0, Number.isFinite(qsId) ? qsId : 0);
    const clientBoot = String((u && u.searchParams.get("boot")) || "");
    const noReplay = (u && u.searchParams.get("replay") === "0");

    writeSse(res, "event: hello\ndata: " + JSON.stringify({
      ok: true,
      bootId,
      lastId: seq,
      ts: Date.now(),
      clients: sseClients.size + 1
    }) + "\n\n");

    if (!noReplay) {
      if (clientBoot && bootId && clientBoot !== bootId) {
        writeSse(res, "event: reset\ndata: " + JSON.stringify({
          reason: "boot_changed",
          bootId,
          lastId: seq
        }) + "\n\n");
        const tail = ring.slice(-10);
        for (const ev of tail) writeSse(res, formatSseEvent(ev));
      } else if (since > 0) {
        for (const ev of ring) {
          if (ev.id > since) writeSse(res, formatSseEvent(ev));
        }
      } else {
        const tail = ring.slice(-8);
        for (const ev of tail) writeSse(res, formatSseEvent(ev));
      }
    }

    sseClients.add(res);
    const cleanup = () => { sseClients.delete(res); };
    req.on("close", cleanup);
    res.on("close", cleanup);
    res.on("error", cleanup);
  }

  const hbTimer = setInterval(() => {
    if (!sseClients.size) return;
    const hb = ": hb " + Math.floor(Date.now() / 1000) + "\n\n";
    for (const res of Array.from(sseClients)) writeSse(res, hb);
  }, HB_MS);
  if (hbTimer.unref) hbTimer.unref();

  function getStats() {
    return { bootId, lastId: seq, buffered: ring.length, sseClients: sseClients.size };
  }

  function close() {
    clearInterval(hbTimer);
    for (const res of Array.from(sseClients)) {
      try { res.end(); } catch {}
    }
    sseClients.clear();
  }

  return { setBootId, onEvent, emit, getRecent, attachSse, getStats, close };
}

module.exports = { createEventBus };
