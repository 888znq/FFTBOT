"use strict";
// WallSpectrum Server entrypoint: wires config, devpatch, tick store, live feed, backfill, trader, and HTTP routes.
const path = require("path");
const http = require("http");
try { require("./config"); } catch (e) { if (e.code !== "MODULE_NOT_FOUND") throw e; }
delete process.env.ADMIN_KEY; /* DISABLE_ADMIN_KEY_CHECK */
try { require("./devpatch").attach(http); } catch (e) { console.error("[DEVPATCH] not loaded: " + e.message); }

const { PORT, ALL_PAIRS, log } = require("./src/constants");
const { createTickStore } = require("./src/tick-store");
const { createMarketHours } = require("./src/market-hours");
const { createBackfill } = require("./src/backfill");
const { createLiveFeed } = require("./src/live-feed");
const { createRequestHandler } = require("./src/http-routes");
const { createWsBridge } = require("./src/ws-bridge");
const { createEventBus } = require("./src/event-bus");
const { createSettings } = require("./settings");

const eventBus = createEventBus();
process.on("uncaughtException", e => {
  const msg = e && e.stack ? e.stack : String(e);
  log("UNCAUGHT_EXCEPTION", msg);
  eventBus.emit("SERVER_EXCEPTION", "P0", "SYSTEM", "Uncaught exception: " + String(e && e.message ? e.message : e).slice(0, 180), { kind: "uncaughtException", detail: msg.slice(0, 500) }, { dedupeKey: "srv_exc", dedupeMs: 10000 });
});
process.on("unhandledRejection", e => {
  const msg = e && e.stack ? e.stack : String(e);
  log("UNHANDLED_REJECTION", msg);
  eventBus.emit("SERVER_EXCEPTION", "P0", "SYSTEM", "Unhandled rejection: " + String(e && e.message ? e.message : e).slice(0, 180), { kind: "unhandledRejection", detail: msg.slice(0, 500) }, { dedupeKey: "srv_rej", dedupeMs: 10000 });
});

let shuttingDown = false;
const isShuttingDown = () => shuttingDown;

const store = createTickStore({ eventBus });
eventBus.setBootId(store.SERVER_BOOT_ID);
const marketHours = createMarketHours(store);
const backfill = createBackfill({ store, marketHours, isShuttingDown, eventBus });
const liveFeed = createLiveFeed({ store, marketHours, backfill, isShuttingDown, eventBus });
const settings = createSettings({ log, pairs: ALL_PAIRS, eventBus });

const trader = require("./autotrade").create({
  pairs: ALL_PAIRS,
  log,
  settings,
  eventBus,
  data: () => {
    store.checkRollover();
    return {
      day: store.activeDayEpoch,
      dayTicks: store.dayTicks,
      preTicks: store.preTicks,
      bfSeq: backfill.seq,
      ready: ALL_PAIRS.filter(p => !store.bfPending[p] && store.filled[p] > 0)
    };
  }
});

let bridge = null;
const handleRequest = createRequestHandler({
  store,
  marketHours,
  backfill,
  liveFeed,
  settings,
  trader,
  bridge: () => bridge,
  eventBus,
  publicDir: path.join(__dirname, "public")
});

const server = http.createServer(handleRequest);
bridge = createWsBridge({ server, log, bootId: store.SERVER_BOOT_ID, serviceName: "fftbot" });
eventBus.onEvent(ev => {
  try { if (bridge) bridge.broadcast("bot_event", ev); } catch {}
});
global.__DEV_BRIDGE_EMIT = (eventType, payload) => {
  try { if (bridge) bridge.broadcast(eventType, payload || {}); } catch {}
  try {
    const p = payload || {};
    if (eventType === "patch_applied") {
      eventBus.emit("PATCH_APPLIED", "P1", "PATCH", "Hot patch applied: " + (p.label || (Array.isArray(p.changed) ? p.changed.join(", ") : "")), p);
    } else if (eventType === "patch_pushed") {
      eventBus.emit("PATCH_PUSHED", "P2", "PATCH", "Patch pushed to GitHub (" + String(p.sha || "").slice(0, 7) + ")", p);
    }
  } catch {}
};
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

if (process.env.RENDER_EXTERNAL_URL && process.env.ENABLE_SELF_PING === "1") {
  setInterval(() => {
    fetch(process.env.RENDER_EXTERNAL_URL + "/ping", { method: "HEAD" }).catch(() => {});
  }, 12 * 60 * 1000).unref();
}

function shutdown(sig) {
  if (shuttingDown) return;
  shuttingDown = true;
  log("SHUTDOWN", `${sig} received`);
  eventBus.emit("SERVER_SHUTDOWN", "P0", "SYSTEM", `Server shutting down (${sig})`, { signal: sig });
  eventBus.close();
  if (bridge) bridge.close();
  liveFeed.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

server.listen(PORT, async () => {
  store.startLoadSampler();
  log("START", `WallSpectrum synthetic server on port ${PORT}, activeDayEpoch ${store.activeDayEpoch}, ${ALL_PAIRS.length} pairs`);
  await settings.load();
  if (settings.persistence() === "firebase") log("SETTINGS", "settings are saved to Firebase and survive restarts and redeploys");
  else log("SETTINGS", "WARNING storage=" + settings.persistence() + ": set SETTINGS_FB_URL (Firebase) so settings survive Render restarts and redeploys");
  if (!process.env.ADMIN_KEY) log("SETTINGS", "WARNING ADMIN_KEY not set: anyone with the URL can change settings");
  eventBus.emit("SERVER_BOOT", "P2", "SYSTEM", `FFTBOT online (boot ${store.SERVER_BOOT_ID}, ${ALL_PAIRS.length} pairs, storage=${settings.persistence()})`, { bootId: store.SERVER_BOOT_ID, pairs: ALL_PAIRS.length, storage: settings.persistence(), dayEpoch: store.activeDayEpoch });
  trader.start();
  liveFeed.connectLiveWs(false);
  backfill.runBackfill("startup", null);
});
