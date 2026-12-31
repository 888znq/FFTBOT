"use strict";
// In-memory 1s tick buffers, delta ring log, daily rollover, and CPU/event-loop lag sampler.
const {
  DAY_SECS,
  PRE_ROLL_SECS,
  ALL_PAIRS,
  PAIR_SET,
  PAIR_INDEX,
  nowSec,
  calcDayEpoch,
  log
} = require("./constants");

function createTickStore(opts) {
  const emitEv = (opts && opts.eventBus && typeof opts.eventBus.emit === "function") ? opts.eventBus.emit.bind(opts.eventBus) : () => null;
  const SERVER_BOOT_ID = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const TICK_LOG_CAP = 65536;
  const TICK_LOG_MASK = TICK_LOG_CAP - 1;
  const tlSeq = new Float64Array(TICK_LOG_CAP);
  const tlPair = new Uint8Array(TICK_LOG_CAP);
  const tlIdx = new Int32Array(TICK_LOG_CAP);
  const tlVal = new Float64Array(TICK_LOG_CAP);
  let tickSeq = 0;
  let dayStartSeq = 0;

  let activeDayEpoch = calcDayEpoch(nowSec());
  const dayTicks = {};
  const preTicks = {};
  const lastTickTime = {};
  const filled = {};
  const liveN = {};
  const bfN = {};
  const bfPending = {};
  const maxIdxWritten = {};
  const hasPre = {};
  let totalLive = 0;
  let totalBf = 0;

  for (const p of ALL_PAIRS) {
    dayTicks[p] = new Float64Array(DAY_SECS).fill(-1);
    preTicks[p] = new Float64Array(PRE_ROLL_SECS).fill(-1);
    lastTickTime[p] = null;
    filled[p] = liveN[p] = bfN[p] = bfPending[p] = 0;
    maxIdxWritten[p] = -1;
    hasPre[p] = false;
  }

  function checkRollover() {
    const cur = calcDayEpoch(nowSec());
    if (cur === activeDayEpoch) return;
    const adjacent = cur - activeDayEpoch === DAY_SECS;
    for (const p of ALL_PAIRS) {
      let preAny = false;
      if (adjacent) {
        preTicks[p].set(dayTicks[p].subarray(DAY_SECS - PRE_ROLL_SECS, DAY_SECS));
        for (let k = 0; k < PRE_ROLL_SECS; k++) {
          if (preTicks[p][k] !== -1) { preAny = true; break; }
        }
      } else {
        preTicks[p].fill(-1);
      }
      dayTicks[p].fill(-1);
      filled[p] = liveN[p] = bfN[p] = 0;
      maxIdxWritten[p] = -1;
      hasPre[p] = preAny;
    }
    totalLive = totalBf = 0;
    dayStartSeq = tickSeq;
    const prevDay = activeDayEpoch;
    log("ROLLOVER", `05:30 IST rollover ${prevDay} -> ${cur}`);
    activeDayEpoch = cur;
    emitEv("DAY_ROLLOVER", "P1", "SYSTEM", `05:30 IST UTC day rollover (${prevDay} -> ${cur})`, { prevDay, newDay: cur });
  }

  function recordTick(pair, epochSec, price, src) {
    if (!PAIR_SET.has(pair)) return;
    const ts = Math.floor(Number(epochSec));
    const val = Number(price);
    if (!Number.isFinite(ts) || !Number.isFinite(val)) return;
    checkRollover();
    const idx = ts - activeDayEpoch;
    let wasEmpty, prevVal;
    if (idx >= 0 && idx < DAY_SECS) {
      prevVal = dayTicks[pair][idx];
      wasEmpty = prevVal === -1;
      if (wasEmpty) filled[pair]++;
      dayTicks[pair][idx] = val;
      if (val !== prevVal && idx > maxIdxWritten[pair]) maxIdxWritten[pair] = idx;
    } else if (idx >= -PRE_ROLL_SECS && idx < 0) {
      const pSlot = PRE_ROLL_SECS + idx;
      prevVal = preTicks[pair][pSlot];
      wasEmpty = prevVal === -1;
      preTicks[pair][pSlot] = val;
      if (val !== prevVal) hasPre[pair] = true;
    } else {
      return;
    }
    if (val !== prevVal) {
      tickSeq++;
      const slot = tickSeq & TICK_LOG_MASK;
      tlSeq[slot] = tickSeq;
      tlPair[slot] = PAIR_INDEX[pair];
      tlIdx[slot] = idx;
      tlVal[slot] = val;
    }
    lastTickTime[pair] = Math.max(lastTickTime[pair] || 0, ts);
    if (src === "L") { liveN[pair]++; totalLive++; }
    else if (src === "B" && wasEmpty) { bfN[pair]++; totalBf++; }
  }

  let cpuPct = 0;
  let lagMs = 0;
  let lagMax = 0;
  let prevCpu = process.cpuUsage();
  let prevAt = Date.now();
  let lagPrev = Date.now();
  let samplerStarted = false;

  function startLoadSampler() {
    if (samplerStarted) return;
    samplerStarted = true;
    setInterval(() => {
      const n = Date.now();
      lagMax = Math.max(lagMax, n - lagPrev - 1000);
      lagPrev = n;
      checkRollover();
    }, 1000).unref();
    setInterval(() => {
      const n = Date.now();
      const c = process.cpuUsage();
      cpuPct = ((c.user - prevCpu.user) + (c.system - prevCpu.system)) / ((n - prevAt) * 1000) * 100;
      prevCpu = c;
      prevAt = n;
      lagMs = lagMax;
      lagMax = 0;
      const rssMB = Math.round(process.memoryUsage().rss / 1048576);
      if (process.uptime() >= 30 && (lagMs >= 1500 || rssMB >= 430)) {
        emitEv("SERVER_LOAD_HIGH", "P0", "SYSTEM", `Render server load high: lag=${lagMs}ms rss=${rssMB}MB cpu=${Math.round(cpuPct * 10) / 10}%`, { lagMs, rssMB, cpuPct: Math.round(cpuPct * 10) / 10 }, { dedupeKey: "srv_load", dedupeMs: 60000 });
      }
    }, 5000).unref();
  }

  return {
    SERVER_BOOT_ID,
    TICK_LOG_CAP,
    TICK_LOG_MASK,
    tlSeq,
    tlPair,
    tlIdx,
    tlVal,
    dayTicks,
    preTicks,
    lastTickTime,
    filled,
    liveN,
    bfN,
    bfPending,
    maxIdxWritten,
    hasPre,
    get activeDayEpoch() { return activeDayEpoch; },
    get tickSeq() { return tickSeq; },
    get dayStartSeq() { return dayStartSeq; },
    get totalLive() { return totalLive; },
    get totalBf() { return totalBf; },
    get cpuPct() { return cpuPct; },
    get lagMs() { return lagMs; },
    checkRollover,
    recordTick,
    startLoadSampler
  };
}

module.exports = { createTickStore };
