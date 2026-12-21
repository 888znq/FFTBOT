"use strict";
// FX weekly hours & Metals daily break / holiday detection.
const {
  DAY_SECS,
  FX_CLOSE_SEC,
  FX_OPEN_SUN_SEC,
  ALL_PAIRS,
  isFxPair
} = require("./constants");

const METAL_RE = /^frx(XAU|XAG|XPT)/i;
let NY_HOUR_FMT = null;
try {
  NY_HOUR_FMT = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour: "numeric",
    hourCycle: "h23"
  });
} catch {
  NY_HOUR_FMT = null;
}

function fxClosedAt(sec) {
  const d = new Date(sec * 1000);
  const dow = d.getUTCDay();
  const s = d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds();
  return dow === 6 || (dow === 5 && s >= FX_CLOSE_SEC) || (dow === 0 && s < FX_OPEN_SUN_SEC);
}

function fxFetchEnd(pair, endSec) {
  if (!isFxPair(pair) || !fxClosedAt(endSec)) return endSec;
  const dayStart = endSec - (endSec % DAY_SECS);
  if (new Date(endSec * 1000).getUTCDay() === 5) return Math.min(endSec, dayStart + FX_CLOSE_SEC);
  return -1;
}

function metalBreakAt(sec) {
  if (!NY_HOUR_FMT) return false;
  return Number(NY_HOUR_FMT.format(new Date(sec * 1000))) === 17;
}

function createMarketHours(store) {
  function metalsSilent(sec) {
    let fxLive = false;
    for (const p of ALL_PAIRS) {
      if (!isFxPair(p)) continue;
      const t = store.lastTickTime[p];
      if (METAL_RE.test(p)) {
        if (t != null && sec - t <= 300) return false;
      } else if (t != null && sec - t <= 90) {
        fxLive = true;
      }
    }
    return fxLive;
  }

  function pairClosedAt(pair, sec) {
    if (!isFxPair(pair)) return false;
    if (fxClosedAt(sec)) return true;
    if (!METAL_RE.test(pair)) return false;
    return metalBreakAt(sec) || metalsSilent(sec);
  }

  return { fxClosedAt, fxFetchEnd, metalBreakAt, metalsSilent, pairClosedAt };
}

module.exports = { createMarketHours, fxClosedAt, fxFetchEnd, metalBreakAt };
