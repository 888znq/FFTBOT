"use strict";

const FB_URL = process.env.SETTINGS_FB_URL || "https://system-data-bf026-default-rtdb.asia-southeast1.firebasedatabase.app/wallspectrum_1s_settings.json";
const SCHEMA_VER = 9;

const SESSION_OPTIONS = [
  { value: 60, label: "1h" },
  { value: 120, label: "2h" },
  { value: 240, label: "4h" },
  { value: 300, label: "5h" },
  { value: 600, label: "10h" },
  { value: 1200, label: "20h" }
];

const SETTINGS_SCHEMA = [
  { key: "minC", label: "CYCLE MIN", type: "int", min: 15, max: 900, step: 1, unit: "s", default: 30, persist: true, editable: true },
  { key: "maxC", label: "CYCLE MAX", type: "int", min: 15, max: 900, step: 1, unit: "s", default: 30, persist: true, editable: true },
  { key: "scanInt", label: "SCAN INT", type: "int", min: 5, max: 600, step: 1, unit: "s", default: 30, persist: true, editable: true },
  { key: "ssMin", label: "SESSION", type: "select", valueType: "int", options: SESSION_OPTIONS, min: 60, max: 1200, default: 1200, persist: true, editable: true },
  { key: "r0Only", label: "R0 ONLY", type: "bool", default: false, persist: true, editable: true }
];

const SCHEMA_MAP = {};
for (let i = 0; i < SETTINGS_SCHEMA.length; i++) {
  SCHEMA_MAP[SETTINGS_SCHEMA[i].key] = SETTINGS_SCHEMA[i];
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
    const n = Number(raw);
    if (!Number.isFinite(n)) return { ok: false, error: field.label + " must be a valid number" };
    let v = field.type === "int" ? Math.round(n) : n;
    if (typeof field.min === "number" && v < field.min) return { ok: false, error: field.label + " min is " + field.min };
    if (typeof field.max === "number" && v > field.max) return { ok: false, error: field.label + " max is " + field.max };
    return { ok: true, value: v };
  }
  return { ok: true, value: String(raw == null ? "" : raw).trim() };
}

function createSettings(ctx) {
  const log = (ctx && typeof ctx.log === "function") ? ctx.log : () => {};
  const fbUrl = (ctx && ctx.fbUrl) || FB_URL;
  const values = {};
  const listeners = [];
  let version = 1;
  let loaded = false;
  let storeReady = false;
  let retryTimer = null;

  for (let i = 0; i < SETTINGS_SCHEMA.length; i++) {
    values[SETTINGS_SCHEMA[i].key] = SETTINGS_SCHEMA[i].default;
  }

  function getValues() { return Object.assign({}, values); }
  function getSchema() { return SETTINGS_SCHEMA.map(f => Object.assign({}, f)); }
  function get(key) { return values[key]; }
  function getVersion() { return version; }
  function isLoaded() { return loaded; }
  function onChange(fn) { if (typeof fn === "function") listeners.push(fn); }

  function validate(patch) {
    if (!patch || typeof patch !== "object") return { ok: false, error: "Invalid settings payload" };
    const cur = getValues();
    const next = Object.assign({}, cur);
    const touched = {};
    const keys = Object.keys(patch);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (k === "action" || k === "patch" || k === "settings" || k === "group") continue;
      const f = SCHEMA_MAP[k];
      if (!f || f.editable === false) continue;
      const c = coerceValue(f, patch[k]);
      if (!c.ok) return { ok: false, error: c.error };
      next[k] = c.value;
      touched[k] = 1;
    }

    if (touched.minC && !touched.maxC && next.minC > next.maxC) next.maxC = next.minC;
    if (touched.maxC && !touched.minC && next.maxC < next.minC) next.minC = next.maxC;
    if (next.minC > next.maxC) {
      const tmp = next.minC;
      next.minC = next.maxC;
      next.maxC = tmp;
    }
    if (next.maxC - next.minC > 300) return { ok: false, error: "Cycle range span max is 300s" };

    const changed = {};
    for (let j = 0; j < SETTINGS_SCHEMA.length; j++) {
      const key = SETTINGS_SCHEMA[j].key;
      if (next[key] !== cur[key]) changed[key] = next[key];
    }
    return { ok: true, next, changed };
  }

  function scheduleLoadRetry() {
    if (retryTimer || storeReady) return;
    retryTimer = setTimeout(() => { retryTimer = null; load(); }, 15000);
    if (retryTimer.unref) retryTimer.unref();
  }

  function save(attempt) {
    if (!storeReady) {
      log("SETTINGS", "save skipped: stored settings not loaded yet, retrying load in 15s");
      scheduleLoadRetry();
      return Promise.resolve(false);
    }
    const cfg = {};
    for (let i = 0; i < SETTINGS_SCHEMA.length; i++) {
      const f = SETTINGS_SCHEMA[i];
      if (f.persist) cfg[f.key] = values[f.key];
    }
    // Keep writing under profiles.DRV so existing Firebase settings remain intact
    const payload = {
      schemaVer: SCHEMA_VER,
      profiles: { DRV: cfg },
      updatedAt: Date.now()
    };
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
      if (!r.ok) {
        log("SETTINGS", "save failed: HTTP " + r.status);
        retrySave();
        return false;
      }
      return true;
    }).catch(e => {
      log("SETTINGS", "save failed: " + (e && e.message ? e.message : String(e)));
      retrySave();
      return false;
    });
  }

  async function apply(patch, opts) {
    opts = opts || {};
    const v = validate(patch);
    if (!v.ok) return { ok: false, error: v.error };
    const changedKeys = Object.keys(v.changed);
    if (!changedKeys.length) return { ok: true, changed: {}, settings: getValues(), version };
    const prev = getValues();
    Object.assign(values, v.next);
    try {
      for (let i = 0; i < listeners.length; i++) {
        await listeners[i](v.changed, values, prev, opts);
      }
    } catch (e) {
      Object.assign(values, prev);
      return { ok: false, error: e && e.message ? e.message : String(e) };
    }
    version++;
    const shouldPersist = opts.persist !== false && changedKeys.some(k => SCHEMA_MAP[k] && SCHEMA_MAP[k].persist);
    const saved = shouldPersist ? await save() : true;
    const summary = changedKeys.map(k => k + "=" + values[k]).join(", ");
    log("SETTINGS", (opts.source || "update") + ": " + summary);
    return { ok: true, changed: v.changed, saved, settings: getValues(), version };
  }

  async function reset(opts) {
    opts = opts || {};
    const patch = {};
    for (let i = 0; i < SETTINGS_SCHEMA.length; i++) {
      const f = SETTINGS_SCHEMA[i];
      if (f.editable !== false) patch[f.key] = f.default;
    }
    return apply(patch, Object.assign({ source: "reset" }, opts));
  }

  async function load() {
    loaded = true;
    try {
      const r = await fetch(fbUrl, { signal: AbortSignal.timeout(8000) });
      if (!r.ok) { scheduleLoadRetry(); return false; }
      const j = await r.json();
      storeReady = true;
      if (!j || typeof j !== "object") return false;
      const ver = Number(j.schemaVer) || 1;
      let loadedAny = false;
      if (j.profiles && j.profiles.DRV && typeof j.profiles.DRV === "object") {
        const stored = Object.assign({}, j.profiles.DRV);
        if (ver < 9) delete stored.ssMin;
        await apply(stored, { persist: false, source: "firebase" });
        loadedAny = true;
      }
      if (ver < SCHEMA_VER) save();
      return loadedAny;
    } catch {}
    if (!storeReady) scheduleLoadRetry();
    return false;
  }

  return { values, schema: SETTINGS_SCHEMA, get, getValues, getSchema, getVersion, isLoaded, onChange, validate, apply, reset, load, save };
}

module.exports = { createSettings, SETTINGS_SCHEMA, FB_URL };
