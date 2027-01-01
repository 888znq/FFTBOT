// Live Cloud WebSocket Bridge client for WallSpectrum UI & Thin Bridge Shell.
(function () {
  var ws = null;
  var retryMs = 1500;
  var bootIdSeen = "";
  var reconnectTimer = null;
  var pingTimer = null;

  function wsUrl() {
    var base = window.FFTBOT_API || "";
    var proto = base ? (base.indexOf("https:") === 0 ? "wss:" : "ws:") : (location.protocol === "https:" ? "wss:" : "ws:");
    var host = base ? base.replace(/^https?:\/\//i, "").replace(/\/.*$/, "") : location.host;
    var token = "";
    try { token = localStorage.getItem("wsBridgeToken") || ""; } catch (e) {}
    var qs = "?role=ui" + (token ? "&token=" + encodeURIComponent(token) : "");
    return proto + "//" + host + "/ws-bridge" + qs;
  }

  function showToast(text, color) {
    try {
      var id = "wsBridgeToast";
      var el = document.getElementById(id);
      if (!el) {
        el = document.createElement("div");
        el.id = id;
        el.style.cssText =
          "position:fixed;top:10px;right:10px;z-index:99999;padding:6px 11px;border-radius:8px;" +
          "font:600 11px/1.3 'Roboto Mono',monospace;color:#fff;background:rgba(18,22,33,.94);" +
          "border:1px solid rgba(255,255,255,.16);box-shadow:0 6px 20px rgba(0,0,0,.45);" +
          "transition:opacity .25s ease;pointer-events:none;";
        document.body.appendChild(el);
      }
      el.style.borderColor = color || "#2B99FF";
      el.textContent = text;
      el.style.opacity = "1";
      clearTimeout(el._t);
      el._t = setTimeout(function () { el.style.opacity = "0"; }, 4200);
    } catch (e) {}
  }

  function notifyParent(msg) {
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage(msg, "*");
      }
    } catch (e) {}
  }

  function handleMessage(ev) {
    var msg;
    try { msg = JSON.parse(ev.data); } catch (e) { return; }
    if (!msg || typeof msg !== "object") return;

    if (msg.type === "welcome") {
      if (bootIdSeen && msg.bootId && msg.bootId !== bootIdSeen) {
        showToast("Cloud server redeployed — syncing latest UI...", "#00D68F");
        setTimeout(function () { location.reload(); }, 900);
      }
      if (msg.bootId) bootIdSeen = msg.bootId;
      return;
    }

    if (msg.type === "patch_applied" || msg.type === "patch_pushed") {
      var p = msg.payload || {};
      var label = p.label || (Array.isArray(p.files) ? p.files.join(", ") : "cloud update");
      showToast("Live Patch: " + String(label).slice(0, 60), "#00D68F");
      notifyParent({ __drvBridgeEvent: msg.type, payload: p });
      // Instant UI reload for client-side asset patches (devpatch.js returns kind === "page")
      if (msg.type === "patch_applied" && (p.kind === "page" || p.kind === "client") && !p.redeploy) {
        setTimeout(function () { location.reload(); }, 650);
      }
      return;
    }

    if (msg.type === "reload_ui") {
      showToast("Hot-reloading cloud UI...", "#2B99FF");
      setTimeout(function () { location.reload(); }, 350);
      return;
    }

    if (msg.type === "broker_signal" || msg.type === "extos_event") {
      try {
        window.dispatchEvent(new CustomEvent("drv-bridge-event", { detail: msg }));
      } catch (e) {}
    }
  }

  function connect() {
    clearTimeout(reconnectTimer);
    clearInterval(pingTimer);
    try { ws = new WebSocket(wsUrl()); } catch (e) { scheduleReconnect(); return; }
    ws.onopen = function () {
      retryMs = 1500;
      pingTimer = setInterval(function () {
        if (ws && ws.readyState === 1) {
          try { ws.send(JSON.stringify({ type: "ping", ts: Date.now() })); } catch (e) {}
        }
      }, 25000);
    };
    ws.onmessage = handleMessage;
    ws.onclose = function () { clearInterval(pingTimer); scheduleReconnect(); };
    ws.onerror = function () { try { ws.close(); } catch (e) {} };
  }

  function scheduleReconnect() {
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(connect, retryMs);
    retryMs = Math.min(15000, Math.round(retryMs * 1.5));
  }

  window.DRVBridge = {
    send: function (type, payload) {
      if (ws && ws.readyState === 1) {
        try { ws.send(JSON.stringify({ type: type, payload: payload || {} })); return true; } catch (e) {}
      }
      return false;
    },
    sendBrokerSignal: function (sig) { return this.send("broker_signal", sig); }
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", connect);
  } else {
    connect();
  }
})();
