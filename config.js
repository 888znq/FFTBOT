"use strict";
// Secrets are supplied via Render Environment Variables (never committed to Git).
const C = {
  DERIV_APP_ID: "",
  API_TOKEN: "",
  AUTO_TRADE: "true",
  STAKE: "1",
  MAX_LOSS: "10",
  ADMIN_KEY: "",
  DEV_SECRET: "",
  FIREBASE: "",
  GH_TOKEN: "",
  GH_REPO: "",
  GH_BRANCH: "main"
};
if (process.env.FIREBASE && !process.env.SETTINGS_FB_URL) {
  const base = process.env.FIREBASE.replace(/\/+$/, "");
  process.env.SETTINGS_FB_URL = base + "/fft/settings.json";
  process.env.TRADE_FB_URL = base + "/fft/trade.json";
}
for (const k in C) if (process.env[k] === undefined && C[k]) process.env[k] = C[k];