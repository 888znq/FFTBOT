"use strict";
// Real-time WebSocket Cloud Bridge for Thin Bridge Extension, EXTOS, and live FFTBOT UI tabs.
// Uses the already-installed "ws" dependency and attaches to http.Server at /ws-bridge.
const crypto = require("crypto");
const WebSocket = require("ws");

function safeEqual(a, b) {
  const ba = Buffer.from(String(a || ""), "utf8");
  const bb = Buffer.from(String(b || ""), "utf8");
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function createWsBridge({ server, log, bootId, serviceName }) {
  const BRIDGE_SECRET = String(process.env.BRIDGE_SECRET || "").trim();
  const wss = new WebSocket.Server({ noServer: true, maxPayload: 512 * 1024 });
  const clients = new Map();
  let seq = 0;

  function authOk(req, u) {
    if (!BRIDGE_SECRET) return true;
    const hdr = req.headers["x-bridge-secret"] || "";
    const tok = u.searchParams.get("token") || "";
    return safeEqual(hdr, BRIDGE_SECRET) || safeEqual(tok, BRIDGE_SECRET);
  }

  function sendOne(ws, msg) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  function broadcast(type, payload, opts) {
    const options = opts || {};
    const targetRole = options.role || null;
    const excludeId = options.excludeId || null;
    const frame = {
      type: String(type || "event"),
      service: serviceName || "cloud",
      seq: ++seq,
      ts: Date.now(),
      bootId: bootId || "",
      payload: payload === undefined ? {} : payload
    };
    const raw = JSON.stringify(frame);
    let sent = 0;
    for (const [id, info] of clients.entries()) {
      if (excludeId && id === excludeId) continue;
      if (targetRole && info.role !== targetRole) continue;
      if (info.ws.readyState === WebSocket.OPEN) {
        try {
          info.ws.send(raw);
          sent++;
        } catch {
          /* ignore dead socket */
        }
      }
    }
    return { sent, seq };
  }

  function handleClientMessage(info, rawStr) {
    let msg;
    try { msg = JSON.parse(rawStr); } catch { return; }
    if (!msg || typeof msg !== "object") return;
    const type = String(msg.type || "");

    if (type === "ping") {
      info.lastPong = Date.now();
      sendOne(info.ws, { type: "pong", service: serviceName || "cloud", ts: Date.now(), bootId: bootId || "" });
      return;
    }

    if (type === "hello") {
      if (typeof msg.role === "string" && msg.role.trim()) {
        info.role = msg.role.trim().slice(0, 32);
      }
      sendOne(info.ws, {
        type: "welcome",
        service: serviceName || "cloud",
        clientId: info.id,
        role: info.role,
        bootId: bootId || "",
        ts: Date.now(),
        clients: clients.size
      });
      return;
    }

    if (type === "broker_signal" || type === "trinity_signal") {
      broadcast("broker_signal", msg.payload || msg, { excludeId: info.id });
      return;
    }

    if (type === "patch_applied" || type === "patch_pushed" || type === "reload_ui") {
      broadcast(type, msg.payload || {}, { excludeId: info.id });
      return;
    }

    if (type === "tab_rpc") {
      broadcast("tab_rpc", {
        from: info.id,
        reqId: msg.reqId || null,
        action: msg.action || "",
        payload: msg.payload || {}
      }, { role: "thin-bridge", excludeId: info.id });
      return;
    }

    if (type === "tab_rpc_result") {
      const targetId = msg.to || (msg.payload && msg.payload.to);
      if (targetId && clients.has(targetId)) {
        sendOne(clients.get(targetId).ws, {
          type: "tab_rpc_result",
          reqId: msg.reqId || null,
          ok: !!msg.ok,
          data: msg.data,
          error: msg.error || null,
          ts: Date.now()
        });
      } else {
        broadcast("tab_rpc_result", msg, { excludeId: info.id });
      }
      return;
    }

    if (type === "extos_event") {
      broadcast("extos_event", msg.payload || {}, { excludeId: info.id });
    }
  }

  server.on("upgrade", (req, socket, head) => {
    let u;
    try {
      u = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    } catch {
      socket.destroy();
      return;
    }
    if (u.pathname !== "/ws-bridge") {
      socket.destroy();
      return;
    }
    if (!authOk(req, u)) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, ws => {
      wss.emit("connection", ws, req, u);
    });
  });

  wss.on("connection", (ws, req, u) => {
    const id = crypto.randomBytes(6).toString("hex");
    const role = String((u && u.searchParams.get("role")) || "client").slice(0, 32);
    const remote = String(req.headers["x-forwarded-for"] || (req.socket && req.socket.remoteAddress) || "").split(",")[0].trim();
    const info = { ws, id, role, connectedAt: Date.now(), lastPong: Date.now(), remote };
    clients.set(id, info);
    if (log) log("BRIDGE", `connected id=${id} role=${role} total=${clients.size}`);

    sendOne(ws, {
      type: "welcome",
      service: serviceName || "cloud",
      clientId: id,
      role,
      bootId: bootId || "",
      ts: Date.now(),
      clients: clients.size
    });

    ws.on("pong", () => { info.lastPong = Date.now(); });
    ws.on("message", buf => { handleClientMessage(info, String(buf || "")); });
    ws.on("close", () => {
      clients.delete(id);
      if (log) log("BRIDGE", `disconnected id=${id} role=${role} total=${clients.size}`);
    });
    ws.on("error", () => { clients.delete(id); });
  });

  const hbTimer = setInterval(() => {
    const now = Date.now();
    for (const [id, info] of clients.entries()) {
      if (now - info.lastPong > 75000) {
        try { info.ws.terminate(); } catch {}
        clients.delete(id);
        continue;
      }
      if (info.ws.readyState === WebSocket.OPEN) {
        try {
          info.ws.ping();
          sendOne(info.ws, { type: "heartbeat", service: serviceName || "cloud", ts: now, bootId: bootId || "" });
        } catch {
          clients.delete(id);
        }
      }
    }
  }, 25000);
  if (hbTimer.unref) hbTimer.unref();

  function getStatus() {
    const byRole = {};
    for (const info of clients.values()) {
      byRole[info.role] = (byRole[info.role] || 0) + 1;
    }
    return {
      ok: true,
      service: serviceName || "cloud",
      path: "/ws-bridge",
      authRequired: !!BRIDGE_SECRET,
      bootId: bootId || "",
      connected: clients.size,
      roles: byRole,
      seq
    };
  }

  function close() {
    clearInterval(hbTimer);
    for (const info of clients.values()) {
      try { info.ws.close(1001, "Server shutting down"); } catch {}
    }
    clients.clear();
    try { wss.close(); } catch {}
  }

  return { broadcast, getStatus, close };
}

module.exports = { createWsBridge };
