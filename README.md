# WallSpectrum Auto (server-side fetch, scan, demo trade)

## Setup
1. Deriv: revoke the old token, create a new one (and an App ID).
2. Firebase: new project, Realtime Database. Keep the rules locked and use a database secret in the URLs.
3. GitHub: new PRIVATE repo, push these files.
4. Render: new Web Service, build `npm install`, start `npm start`.
5. Cron job: GET `https://YOUR-APP.onrender.com/ping` every 5 minutes.

## Render environment variables
- `ADMIN_KEY` long random string; the UI asks for it when you change settings or amount
- `DERIV_APP_ID`, `API_TOKEN` Deriv credentials (demo account is the only one used)
- `AUTO_TRADE` `true` to place trades; leave unset for the first test
- `STAKE` (default 1), `MAX_LOSS` daily limit (default 10)
- `SETTINGS_FB_URL` `https://YOUR-DB.firebaseio.com/settings.json?auth=SECRET`
- `TRADE_FB_URL` `https://YOUR-DB.firebaseio.com/trade.json?auth=SECRET`
- `DEV_SECRET` 16+ characters, for the patch tool at `/dev`
- `GH_TOKEN`, `GH_REPO` (owner/repo), `GH_BRANCH` so patches survive redeploys

`engine.js` is a copy of the UI's scan logic: change both together.

## Modular Structure
- `server.js` — thin entrypoint wiring config, devpatch, settings, autotrade, and `src/*`
- `src/constants.js` — ports, Deriv WS URL, pair list, session math, event logger
- `src/tick-store.js` — Float64Array day/pre-roll tick buffers, delta ring log, rollover, CPU/lag sampler
- `src/market-hours.js` — FX weekend & metals break / holiday detection
- `src/backfill.js` — concurrent `ticks_history` gap scanner and backfill worker pool
- `src/live-feed.js` — Deriv live tick WebSocket with auto-reconnect and resubscribe
- `src/monitor-page.js` — `/monitor` server diagnostics HTML page
- `src/http-routes.js` — HTTP API routes (`/control`, `/state`, `/ticks-batch`, `/ticks`, `/status`, `/trade`, `/ping`, `/monitor`) and cached static serving for `public/`
- `public/index.html` — slim dashboard shell
- `public/css/app.css` — dashboard styles
- `public/js/admin-fetch.js` — `x-admin-key` fetch interceptor and DPI hairline border helper
- `public/js/state.js` — shared state, tick buffers, pair formatting helpers, `/control` client
- `public/js/worker-scanner.js` — Web Worker pool scanner (`_lsWorkerMain`) and ranking/merge engine
- `public/js/sync-client.js` — `/state` poller and binary delta/full `/ticks-batch` decoder
- `public/js/tables-broker.js` — signal table renderer, broker bridge, champion plan, age refresher
- `public/js/chart.js` — interactive canvas chart (`TC` / `PRO`) with pan/zoom and markers
- `public/js/control-bar.js` — `/dev` toolbar merge, unified bottom pill bar, inline editors, pairs modal
- `public/js/autotrade-ui.js` — live trade panel, day history modal, trade polling, `window.onload` boot

## Cloud Thin-Bridge WebSocket (`/ws-bridge`)
- Optional env var: `BRIDGE_SECRET` (shared secret sent via `x-bridge-secret` header or `?token=` query param). If unset, `/ws-bridge` accepts connections openly.
- Endpoints:
  - `wss://YOUR-FFTBOT.onrender.com/ws-bridge?role=thin-bridge` — real-time bridge for the Titanium Thin Bridge extension & UI tabs.
  - `GET /bridge/status` — connected clients count & roles.
  - `POST /bridge/dispatch` — admin-authenticated broadcast (`{ "type": "reload_ui", "payload": {} }`).
- `devpatch.js` automatically broadcasts `patch_applied` and `patch_pushed` over `/ws-bridge` so connected Thin Bridge shells hot-reload immediately with zero manual refresh.
