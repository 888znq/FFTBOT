"use strict";
// Single source of truth for EVERY bot setting (scan + trade).
// - The bottom bar edits these live through POST /control {action:"set_settings"}.
// - Every change is saved (Firebase if configured, plus a local file) and re-loaded on restart,
//   so the bar always reopens exactly where you left it.
// - botsettings.js only provides the FIRST-RUN defaults and the target of "reset".
const fs = require("fs");
const path = require("path");

let BOT = {};
try { BOT = require("./botsettings"); }
catch (e) {
  if (e.code !== "MODULE_NOT_FOUND") throw e;
  try { BOT = require("./Botsettings"); }          // tolerate a wrongly-cased file name on Linux
  catch (e2) { if (e2.code !== "MODULE_NOT_FOUND") throw e2; }
}
const BS = BOT.scan || {};
const BT = BOT.trade || {};

const FB_URL = process.env.SETTINGS_FB_URL || "";
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const DATA_FILE = path.join(DATA_DIR, "settings.json");
const SCHEMA_VER = 15;
const FALLBACK_PAIRS = ["1HZ10V", "1HZ15V", "1HZ25V", "1HZ30V", "1HZ50V", "1HZ75V", "1HZ90V", "1HZ100V", "R_10", "R_25", "R_50", "R_75", "R_100", "JD10", "JD25", "JD50", "JD75", "JD100", "stpRNG", "stpRNG2", "stpRNG3", "stpRNG4", "stpRNG5"];

const SESSION_OPTIONS = [
  { value: 10, label: "10m" }, { value: 15, label: "15m" }, { value: 20, label: "20m" },
  { value: 30, label: "30m" }, { value: 60, label: "1h" }, { value: 120, label: "2h" },
  { value: 180, label: "3h" }, { value: 240, label: "4h" }, { value: 360, label: "6h" },
  { value: 480, label: "8h" }, { value: 720, label: "12h" }, { value: 1440, label: "24h" }
];

// Safe built-in values, used if botsettings.js is missing or invalid.
const FACTORY = {
  minC: 30, maxC: 30, scanInt: 30, ssMin: 1440, r0Only: false,
  scanLv: 1, minC1: 1, minPct: 0, sigDir: "ALL", rankMode: "PCT",
  phantomGreen: true, oddCycleSkip: true, preRollSec: 900,
  autoTrade: true, stake: 0.35, pairs: FALLBACK_PAIRS.slice(),
  mgMult: 2.3, mgWait: 3, mgSteps: 6, mgPayout: 88,
  pinCap: 99, maxAge: 3, earlySec: 2, coolSec: 60, lowPayWin: 60,
  quoteCache: 15, minDur: 15, inFlightExp: 600, virtGrace: 1,
  pxLookback: 6, priceSlip: 2, dailyTp: 0, dailySl: 0
};

// What botsettings.js asks for (validated at start-up; falls back to FACTORY if rejected).
function botDefaults() {
  const d = {};
  const take = (src, k) => { if (src[k] !== undefined && src[k] !== null) d[k] = src[k]; };
  ["minC", "maxC", "scanInt", "ssMin", "r0Only", "scanLv", "minC1", "minPct", "sigDir", "rankMode", "phantomGreen", "oddCycleSkip", "preRollSec"].forEach(k => take(BS, k));
    ["autoTrade", "stake", "pairs", "mgMult", "mgWait", "mgSteps", "mgPayout", "pinCap", "maxAge", "earlySec", "coolSec", "lowPayWin", "quoteCache", "minDur", "inFlightExp", "virtGrace", "pxLookback", "priceSlip", "dailyTp", "dailySl"].forEach(k => take(BT, k));
  d.autoTrade = true;   // AUTO button is hidden in the UI, so Auto Trade is always on by default
  return d;
}

const SETTINGS_SCHEMA = [
  { key: "minC", label: "CYCLE MIN", type: "int", min: 15, max: 900, step: 1, unit: "s", default: FACTORY.minC, persist: true, editable: true },
  { key: "maxC", label: "CYCLE MAX", type: "int", min: 15, max: 900, step: 1, unit: "s", default: FACTORY.maxC, persist: true, editable: true },
  { key: "scanInt", label: "SCAN INT", type: "int", min: 5, max: 600, step: 1, unit: "s", default: FACTORY.scanInt, persist: true, editable: true },
  { key: "ssMin", label: "SESSION", type: "select", valueType: "int", options: SESSION_OPTIONS, min: 10, max: 1440, default: FACTORY.ssMin, persist: true, editable: true },
  { key: "r0Only", label: "R0 ONLY", type: "bool", default: FACTORY.r0Only, persist: true, editable: true },
  { key: "autoTrade", label: "AUTO TRADE", type: "bool", default: FACTORY.autoTrade, persist: true, editable: true },
  { key: "stake", label: "STAKE", type: "number", min: 0.35, max: 100000, decimals: 2, step: 0.01, unit: "$", default: FACTORY.stake, persist: true, editable: true },
  { key: "pairs", label: "TRADE PAIRS", type: "list", options: FALLBACK_PAIRS.slice(), default: FACTORY.pairs.slice(), persist: true, editable: true },
  { key: "mgMult", label: "MULTIPLIER", type: "number", min: 1, max: 10, decimals: 2, step: 0.01, unit: "x", default: FACTORY.mgMult, persist: true, editable: true },
    { key: "mgWait", label: "SKIP", type: "int", min: 0, max: 11, step: 1, default: FACTORY.mgWait, persist: true, editable: true },
  { key: "mgSteps", label: "MAX LOSS", type: "int", min: 1, max: 12, step: 1, default: FACTORY.mgSteps, persist: true, editable: true },
  { key: "mgPayout", label: "PAYOUT", type: "number", min: 1, max: 1000, decimals: 2, step: 0.01, unit: "%", default: FACTORY.mgPayout, persist: true, editable: true },
  { key: "scanLv", label: "STREAK LV", type: "int", min: 1, max: 5, step: 1, default: FACTORY.scanLv, persist: true, editable: true },
  { key: "minC1", label: "MIN FIRES", type: "int", min: 1, max: 500, step: 1, default: FACTORY.minC1, persist: true, editable: true },
  { key: "minPct", label: "MIN WIN%", type: "int", min: 0, max: 100, step: 1, unit: "%", default: FACTORY.minPct, persist: true, editable: true },
  { key: "sigDir", label: "SIG DIR", type: "select", options: [{ value: "ALL", label: "ALL" }, { value: "REV", label: "REV" }, { value: "MOM", label: "MOM" }], default: FACTORY.sigDir, persist: true, editable: true },
  { key: "rankMode", label: "RANK MODE", type: "select", options: [{ value: "PCT", label: "RAW PCT" }, { value: "WILSON", label: "WILSON LB" }], default: FACTORY.rankMode, persist: true, editable: true },
  { key: "phantomGreen", label: "MISS TICK=G", type: "bool", default: FACTORY.phantomGreen, persist: true, editable: true },
  { key: "oddCycleSkip", label: "ODD R_ SKIP", type: "bool", default: FACTORY.oddCycleSkip, persist: true, editable: true },
  { key: "preRollSec", label: "PRE-ROLL", type: "int", min: 0, max: 900, step: 1, unit: "s", default: FACTORY.preRollSec, persist: true, editable: true },
  { key: "pinCap", label: "PIN CAP", type: "int", min: 0, max: 99, step: 1, default: FACTORY.pinCap, persist: true, editable: true },
  { key: "maxAge", label: "MAX AGE", type: "int", min: 1, max: 15, step: 1, unit: "s", default: FACTORY.maxAge, persist: true, editable: true },
  { key: "earlySec", label: "EARLY TOL", type: "int", min: 0, max: 5, step: 1, unit: "s", default: FACTORY.earlySec, persist: true, editable: true },
  { key: "coolSec", label: "LOWPAY COOL", type: "int", min: 0, max: 600, step: 1, unit: "s", default: FACTORY.coolSec, persist: true, editable: true },
  { key: "lowPayWin", label: "LOWPAY WIN", type: "int", min: 5, max: 300, step: 1, unit: "s", default: FACTORY.lowPayWin, persist: true, editable: true },
  { key: "quoteCache", label: "QUOTE CACHE", type: "int", min: 3, max: 120, step: 1, unit: "s", default: FACTORY.quoteCache, persist: true, editable: true },
  { key: "minDur", label: "MIN Q DUR", type: "int", min: 5, max: 60, step: 1, unit: "s", default: FACTORY.minDur, persist: true, editable: true },
  { key: "inFlightExp", label: "OPEN GUARD", type: "int", min: 10, max: 1200, step: 1, unit: "s", default: FACTORY.inFlightExp, persist: true, editable: true },
  { key: "virtGrace", label: "VIRT GRACE", type: "int", min: 0, max: 10, step: 1, unit: "s", default: FACTORY.virtGrace, persist: true, editable: true },
  { key: "pxLookback", label: "PX LOOKBACK", type: "int", min: 1, max: 30, step: 1, unit: "s", default: FACTORY.pxLookback, persist: true, editable: true },
  { key: "priceSlip", label: "BUY SLIP X", type: "number", min: 1, max: 5, decimals: 2, step: 0.1, unit: "x", default: FACTORY.priceSlip, persist: true, editable: true },
  { key: "dailyTp", label: "DAILY TP", type: "number", min: 0, max: 100000, decimals: 2, step: 0.5, unit: "$", default: FACTORY.dailyTp, persist: true, editable: true },
  { key: "dailySl", label: "DAILY SL", type: "number", min: 0, max: 100000, decimals: 2, step: 0.5, unit: "$", default: FACTORY.dailySl, persist: true, editable: true }
];

function clone(v) { return Array.isArray(v) ? v.slice() : v; }
function same(a, b) {
  if (Array.isArray(a) || Array.isArray(b)) return JSON.stringify(a) === JSON.stringify(b);
  return a === b;
}

function coerceValue(field, raw) {
  if (field.type === "bool") {
    if (typeof raw === "boolean") return { ok: true, value: raw };
    if (raw === 1 || raw === "1" || raw === "true" || raw === "ON") return { ok: true, value: true };
    if (raw === 0 || raw === "0" || raw === "false" || raw === "OFF") return { ok: true, value: false };
    return { ok: false, error: field.label + " must be ON or OFF" };
  }
  if (field.type === "select") {
    const isInt = field.valueType === "int";
    const v = isInt ? Math.round(Number(raw)) : String(raw == null ? "" : raw).trim();
    if (isInt && !Number.isFinite(v)) return { ok: false, error: field.label + " must be a number" };
    if (Array.isArray(field.options) && field.options.length) {
      if (field.options.some(o => o.value === v)) return { ok: true, value: v };
      return { ok: false, error: "Invalid " + field.label };
    }
    return { ok: true, value: v };
  }
  if (field.type === "int" || field.type === "number") {
    if (raw === "" || raw === null || raw === undefined || typeof raw === "boolean") return { ok: false, error: field.label + " must be a valid number" };
    const n = Number(raw);
    if (!Number.isFinite(n)) return { ok: false, error: field.label + " must be a valid number" };
    let v = n;
    if (field.type === "int") v = Math.round(n);
    else if (typeof field.decimals === "number") { const m = Math.pow(10, field.decimals); v = Math.round(n * m) / m; }
    if (typeof field.min === "number" && v < field.min) return { ok: false, error: field.label + " min is " + field.min };
    if (typeof field.max === "number" && v > field.max) return { ok: false, error: field.label + " max is " + field.max };
    return { ok: true, value: v };
  }
  if (field.type === "list") {
    let arr = raw;
    if (typeof arr === "string") arr = arr.split(/[\s,|]+/).filter(Boolean);
    else if (arr && typeof arr === "object" && !Array.isArray(arr)) arr = Object.keys(arr).map(k => arr[k]); // Firebase may return {0:..,1:..}
    if (!Array.isArray(arr)) return { ok: false, error: field.label + " must be a list" };
    const allowed = (field.options || []).map(o => (o && typeof o === "object") ? o.value : o);
    const picked = [];
    for (let i = 0; i < arr.length; i++) {
      const x = String(arr[i]).trim();
      if (!x) continue;
      if (allowed.length && allowed.indexOf(x) < 0) return { ok: false, error: "Unknown pair " + x };
      if (picked.indexOf(x) < 0) picked.push(x);
    }
    if (!picked.length) return { ok: false, error: field.label + ": pick at least one" };
    return { ok: true, value: allowed.length ? allowed.filter(a => picked.indexOf(a) >= 0) : picked };
  }
  return { ok: true, value: String(raw == null ? "" : raw).trim() };
}

function createSettings(ctx) {
  const log = (ctx && typeof ctx.log === "function") ? ctx.log : () => {};
  const emitEv = (ctx && ctx.eventBus && typeof ctx.eventBus.emit === "function") ? ctx.eventBus.emit.bind(ctx.eventBus) : () => null;
  const fbUrl = (ctx && ctx.fbUrl) || FB_URL;

  // Per-instance schema so the pair list always matches the pairs the server really tracks.
  const schema = SETTINGS_SCHEMA.map(f => Object.assign({}, f));
  const schemaMap = {};
  for (const f of schema) schemaMap[f.key] = f;
  if (ctx && Array.isArray(ctx.pairs) && ctx.pairs.length) {
    schemaMap.pairs.options = ctx.pairs.slice();
    schemaMap.pairs.default = ctx.pairs.slice();
    FACTORY.pairs = ctx.pairs.slice();
  }

  const values = {};
  const listeners = [];
  let version = 1;
  let loaded = false;
  let storeReady = false;
  let retryTimer = null;
  let mode = "none";
  for (const f of schema) values[f.key] = clone(f.default);

  function getValues() {
    const out = {};
    for (const k in values) out[k] = clone(values[k]);
    return out;
  }
  function getSchema() { return schema.map(f => Object.assign({}, f)); }
  function get(key) { return clone(values[key]); }
  function getVersion() { return version; }
  function isLoaded() { return loaded; }
  function onChange(fn) { if (typeof fn === "function") listeners.push(fn); }
  function persistence() { return mode; }

  function validate(patch) {
    if (!patch || typeof patch !== "object") return { ok: false, error: "Invalid settings payload" };
    const cur = getValues();
    const next = Object.assign({}, cur);
    const touched = {};
    const keys = Object.keys(patch);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (k === "action" || k === "patch" || k === "settings" || k === "group") continue;
      const f = schemaMap[k];
      if (!f || f.editable === false) continue;
      const c = coerceValue(f, patch[k]);
      if (!c.ok) return { ok: false, error: c.error };
      next[k] = c.value;
      touched[k] = 1;
    }
    if (touched.minC && !touched.maxC && next.minC > next.maxC) next.maxC = next.minC;
    if (touched.maxC && !touched.minC && next.maxC < next.minC) next.minC = next.maxC;
    if (next.minC > next.maxC) { const t = next.minC; next.minC = next.maxC; next.maxC = t; }
        if (next.maxC - next.minC > 300) return { ok: false, error: "Cycle range span max is 300s" };
    if (next.mgWait >= next.mgSteps) return { ok: false, error: "SKIP must be lower than MAX LOSS" };
    const changed = {};
    for (const f of schema) {
      if (!same(next[f.key], cur[f.key])) changed[f.key] = next[f.key];
    }
    return { ok: true, next, changed };
  }

  // First-run defaults come from botsettings.js (validated; falls back to FACTORY values on error).
  (function seedDefaults() {
    const want = botDefaults();
    if (Array.isArray(want.pairs) && schemaMap.pairs.options.length) {
      const ok = want.pairs.filter(p => schemaMap.pairs.options.indexOf(p) >= 0);
      if (ok.length) want.pairs = ok; else delete want.pairs;
    }
    for (const f of schema) values[f.key] = clone(FACTORY[f.key] !== undefined ? FACTORY[f.key] : f.default);
    const v = validate(want);
    if (v.ok) Object.assign(values, v.next);
    else log("SETTINGS", "botsettings.js rejected (" + v.error + "), using safe defaults");
    for (const f of schema) f.default = clone(values[f.key]);
  })();

  function readFile() {
    try { return JSON.parse(fs.readFileSync(DATA_FILE, "utf8")); } catch { return null; }
  }
  function writeFile(payload) {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const tmp = DATA_FILE + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify(payload));
      fs.renameSync(tmp, DATA_FILE);
      return true;
    } catch (e) {
      log("SETTINGS", "file save failed: " + (e && e.message ? e.message : String(e)));
      return false;
    }
  }

  function scheduleLoadRetry() {
    if (retryTimer || storeReady || !fbUrl) return;
    retryTimer = setTimeout(() => { retryTimer = null; load(); }, 15000);
    if (retryTimer.unref) retryTimer.unref();
  }

  function save(attempt) {
    const cfg = {};
    for (const f of schema) if (f.persist) cfg[f.key] = clone(values[f.key]);
    const payload = { schemaVer: SCHEMA_VER, profiles: { DRV: cfg }, updatedAt: Date.now() };
    const fileOk = writeFile(payload);
    if (!fbUrl) return Promise.resolve(fileOk);
    if (!storeReady) {
      log("SETTINGS", "Firebase save skipped: stored settings not loaded yet, retrying load in 15s");
      scheduleLoadRetry();
      return Promise.resolve(false);
    }
    const retrySave = () => {
      if ((attempt || 0) < 3) {
        const rt = setTimeout(() => { save((attempt || 0) + 1); }, 5000);
        if (rt.unref) rt.unref();
      }
    };
    return fetch(fbUrl, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(6000)
    }).then(r => {
      if (!r.ok) { log("SETTINGS", "Firebase save failed: HTTP " + r.status); emitEv("SETTINGS_SAVE_ERR", "P0", "SETTINGS", "Settings Firebase save failed: HTTP " + r.status, { status: r.status }, { dedupeKey: "set_fb_err", dedupeMs: 30000 }); retrySave(); return false; }
      return true;
    }).catch(e => {
      const em = e && e.message ? e.message : String(e);
      log("SETTINGS", "Firebase save failed: " + em);
      emitEv("SETTINGS_SAVE_ERR", "P0", "SETTINGS", "Settings Firebase save failed: " + em, { error: em }, { dedupeKey: "set_fb_err", dedupeMs: 30000 });
      retrySave();
      return false;
    });
  }

  async function apply(patch, opts) {
    opts = opts || {};
    const v = validate(patch);
    if (!v.ok) return { ok: false, error: v.error };
    const changedKeys = Object.keys(v.changed);
    if (!changedKeys.length) return { ok: true, changed: {}, saved: true, settings: getValues(), version };
    const prev = getValues();
    Object.assign(values, v.next);
    try {
      for (let i = 0; i < listeners.length; i++) await listeners[i](v.changed, getValues(), prev, opts);
    } catch (e) {
      Object.assign(values, prev);
      return { ok: false, error: e && e.message ? e.message : String(e) };
    }
    version++;
    const shouldPersist = opts.persist !== false && changedKeys.some(k => schemaMap[k] && schemaMap[k].persist);
    const saved = shouldPersist ? await save() : true;
    const srcLabel = opts.source || "update";
    log("SETTINGS", srcLabel + ": " + changedKeys.map(k => k + "=" + JSON.stringify(values[k])).join(", "));
    const diffObj = {};
    for (const k of changedKeys) diffObj[k] = { from: prev[k], to: values[k] };
    const prio = (srcLabel === "control" || srcLabel === "reset" || srcLabel === "voice") ? "P1" : "P2";
    emitEv("SETTINGS_CHANGED", prio, "SETTINGS", `Settings changed (${srcLabel}): ${changedKeys.map(k => k + "=" + JSON.stringify(values[k])).join(", ")}`, { source: srcLabel, version, saved, diff: diffObj });
    return { ok: true, changed: v.changed, saved, settings: getValues(), version };
  }

  async function reset(opts) {
    opts = opts || {};
    const patch = {};
    for (const f of schema) if (f.editable !== false) patch[f.key] = clone(f.default);
    return apply(patch, Object.assign({ source: "reset" }, opts));
  }

  // Apply stored values; if one bad key blocks the whole patch, apply the good keys one by one.
  async function applyStored(stored, source) {
    const r = await apply(stored, { persist: false, source });
    if (r.ok) return;
    log("SETTINGS", source + " load: " + r.error + " (applying valid keys one by one)");
    for (const k of Object.keys(stored)) {
      const one = {}; one[k] = stored[k];
      const rr = await apply(one, { persist: false, source });
      if (!rr.ok) log("SETTINGS", "ignored stored " + k + ": " + rr.error);
    }
  }

  async function load() {
    loaded = true;
    let j = null, fromFb = false;
    if (fbUrl) {
      try {
        const r = await fetch(fbUrl, { signal: AbortSignal.timeout(8000) });
        if (r.ok) { j = await r.json(); storeReady = true; fromFb = !!(j && typeof j === "object"); }
        else scheduleLoadRetry();
      } catch { scheduleLoadRetry(); }
    }
    if (!j || typeof j !== "object") j = readFile();     // empty/unreachable Firebase, or no Firebase: use the local file
    mode = fbUrl ? (storeReady ? "firebase" : "file (Firebase unreachable)") : "file";
    if (!j || typeof j !== "object") {
      log("SETTINGS", "no saved settings yet, using botsettings.js defaults | storage: " + mode);
      return false;
    }
    const ver = Number(j.schemaVer) || 1;
    let loadedAny = false;
    if (j.profiles && j.profiles.DRV && typeof j.profiles.DRV === "object") {
      const stored = Object.assign({}, j.profiles.DRV);
      if (ver < 9) delete stored.ssMin;
      if (ver < 11) delete stored.pairs;   // pair list grew to 29 and the PAIRS button is hidden
      if (ver < 13) delete stored.mgSteps;   // max-loss cap is now 6 (3 waited + 3 real bets)
            if (ver < 12) delete stored.stake;   // trade amount default moved to 0.35
      if (ver < 15) { delete stored.pairs; delete stored.minPct; delete stored.rankMode; }   // lock 1HZ25V, 53% min win rate, highest raw pct first
      stored.autoTrade = true;   // AUTO button is hidden, so a previously saved OFF must not stick
      await applyStored(stored, fromFb ? "firebase" : "file");
      loadedAny = true;
    }
    log("SETTINGS", "restored saved settings | storage: " + mode);
    if (ver < SCHEMA_VER) save();
    return loadedAny;
  }

  return { values, schema, get, getValues, getSchema, getVersion, isLoaded, onChange, validate, apply, reset, load, save, persistence };
}

module.exports = { createSettings, SETTINGS_SCHEMA, FB_URL };
