"use strict";
// Shared constants, pair configuration, session math, and bounded event logger.

const PORT = Number(process.env.PORT) || 3000;
const WS_URL = "wss://api.derivws.com/trading/v1/options/ws/public?app_id=1089";
const DAY_SECS = 86400;
const PRE_ROLL_SECS = 900;
const CHUNK_SECS = 4999;
const BACKFILL_CONCURRENCY = 3;
const WIN_A = 0;
const WIN_LEN = 86400;
const FX_CLOSE_SEC = 20 * 3600 + 56 * 60;
const FX_OPEN_SUN_SEC = 86400;

const ALL_PAIRS = ["1HZ10V", "1HZ15V", "1HZ25V", "1HZ30V", "1HZ50V", "1HZ75V", "1HZ90V", "1HZ100V", "R_10", "R_25", "R_50", "R_75", "R_100", "JD10", "JD25", "JD50", "JD75", "JD100", "stpRNG", "stpRNG2", "stpRNG3", "stpRNG4", "stpRNG5", "BOOM99", "BOOM100", "CRASH99", "CRASH100", "RDBULL", "RDBEAR"];
const PAIR_SET = new Set(ALL_PAIRS);
const PAIR_INDEX = {};
for (let i = 0; i < ALL_PAIRS.length; i++) PAIR_INDEX[ALL_PAIRS[i]] = i;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const nowSec = () => Math.floor(Date.now() / 1000);
const calcDayEpoch = sec => sec - (sec % DAY_SECS);
const isFxPair = p => /^frx/i.test(String(p));

function ssDefSel(nowEpoch, ssMin) {
  const w = ssMin > 0 ? ssMin : 1440;
  const n = Math.max(1, Math.round(1440 / w));
  const ss = Math.round(WIN_LEN / n);
  const ix = Math.floor(((nowEpoch % DAY_SECS) - WIN_A) / ss);
  return Math.max(1, Math.min(n, ix + 1));
}

const startedAtIso = new Date().toISOString();
const startedAtEpoch = nowSec();
const recentEvents = [];

function log(type, reason) {
  const ts = new Date().toISOString();
  const e = { ts, epoch: nowSec(), type, reason };
  recentEvents.push(e);
  if (recentEvents.length > 120) recentEvents.shift();
  console.log(`[${ts}] [${type}] ${reason}`);
}

module.exports = {
  PORT,
  WS_URL,
  DAY_SECS,
  PRE_ROLL_SECS,
  CHUNK_SECS,
  BACKFILL_CONCURRENCY,
  WIN_A,
  WIN_LEN,
  FX_CLOSE_SEC,
  FX_OPEN_SUN_SEC,
  ALL_PAIRS,
  PAIR_SET,
  PAIR_INDEX,
  sleep,
  nowSec,
  calcDayEpoch,
  isFxPair,
  ssDefSel,
  startedAtIso,
  startedAtEpoch,
  recentEvents,
  log
};
