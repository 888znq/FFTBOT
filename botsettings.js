"use strict";
// FIRST-RUN DEFAULTS ONLY.
// Once you change anything on the bottom bar, the bar's values are saved and restored on every restart,
// and they win over this file. This file is used (a) the very first time the bot runs with nothing saved,
// and (b) when you send reset_settings (restores everything below).
module.exports = {
  scan: {
    minC: 30,          // cycle min, seconds (15-900)
    maxC: 30,          // cycle max, seconds (15-900, at most 300 above min)
    scanInt: 30,       // scan interval, seconds (5-600)
    ssMin: 1440,       // session, minutes: 10,15,20,30,60,120,180,240,360,480,720,1440
    r0Only: false      // true or false
  },
  trade: {
    autoTrade: true,   // false = scan only
    stake: 0.35,       // trade amount in $ (minimum 0.35)
    pairs: ["1HZ10V", "1HZ15V", "1HZ25V", "1HZ30V", "1HZ50V", "1HZ75V", "1HZ90V", "1HZ100V", "R_10", "R_25", "R_50", "R_75", "R_100", "JD10", "JD25", "JD50", "JD75", "JD100", "stpRNG", "stpRNG2", "stpRNG3", "stpRNG4", "stpRNG5", "BOOM99", "BOOM100", "CRASH99", "CRASH100", "RDBULL", "RDBEAR"], // pairs allowed to trade
    mgMult: 2.3,       // martingale multiplier
        mgWait: 3,         // losses to skip before the first real bet (lower than mgSteps)
    mgSteps: 6,        // max losses in a row, including skipped ones (1-12)
    mgPayout: 88       // minimum payout % to trade
  }
};
