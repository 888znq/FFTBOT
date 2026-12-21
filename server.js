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
const { createSettings } = require("./settings");

process.on("uncaughtException", e => log("UNCAUGHT_EXCEPTION", e && e.stack ? e.stack : String(e)));
process.on("unhandledRejection", e => log("UNHANDLED_REJECTION", e && e.stack ? e.stack : String(e)));

let shuttingDown = false;
const isShuttingDown = () => shuttingDown;

const store = createTickStore();
const marketHours = createMarketHours(store);
const backfill = createBackfill({ store, marketHours, isShuttingDown });
const liveFeed = createLiveFeed({ store, marketHours, backfill, isShuttingDown });
const settings = createSettings({ log, pairs: ALL_PAIRS });

const trader = require("./autotrade").create({
  pairs: ALL_PAIRS,
  log,
  settings,
  data: () => {
    store.checkRollover();
    return {
      day: store.activeDayEpoch,
      dayTicks: store.dayTicks,
      preTicks: store.preTicks,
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
  publicDir: path.join(__dirname, "public")
});

const server = http.createServer(handleRequest);
bridge = createWsBridge({ server, log, bootId: store.SERVER_BOOT_ID, serviceName: "fftbot" });
global.__DEV_BRIDGE_EMIT = (eventType, payload) => {
  try { if (bridge) bridge.broadcast(eventType, payload || {}); } catch {}
};
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

if (process.env.RENDER_EXTERNAL_URL) {
  setInterval(() => {
    fetch(process.env.RENDER_EXTERNAL_URL + "/ping").catch(() => {});
  }, 4 * 60 * 1000).unref();
}

function shutdown(sig) {
  if (shuttingDown) return;
  shuttingDown = true;
  log("SHUTDOWN", `${sig} received`);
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
  trader.start();
  liveFeed.connectLiveWs(false);
  backfill.runBackfill("startup", null);
});
