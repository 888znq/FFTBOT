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
    r0Only: false,     // true or false
    scanLv: 1,         // streak depth LV (1=X1-X2 .. 5=X5-X6)
    minC1: 1,          // minimum streak fires c1 to qualify (1-500)
    minPct: 0,         // minimum signal win % to qualify (0-100)
    sigDir: "ALL",     // signal direction filter: ALL, REV, MOM
    rankMode: "PCT",   // ranking formula: PCT or WILSON
    phantomGreen: true,// treat missing prev tick (-1) as Green candle
    oddCycleSkip: true,// skip odd cycles on 2s R_* pairs
    preRollSec: 900    // prior-day pre-roll lookback seconds (0-900)
  },
  trade: {
    autoTrade: true,   // false = scan only
    stake: 0.35,       // trade amount in $ (minimum 0.35)
    pairs: ["1HZ10V", "1HZ15V", "1HZ25V", "1HZ30V", "1HZ50V", "1HZ75V", "1HZ90V", "1HZ100V", "R_10", "R_25", "R_50", "R_75", "R_100", "JD10", "JD25", "JD50", "JD75", "JD100", "stpRNG", "stpRNG2", "stpRNG3", "stpRNG4", "stpRNG5"], // pairs allowed to trade
    mgMult: 2.3,       // martingale multiplier
        mgWait: 3,         // losses to skip before the first real bet (lower than mgSteps)
    mgSteps: 6,        // max losses in a row, including skipped ones (1-12)
    mgPayout: 88,      // minimum payout % to trade
    pinCap: 99,        // streak pin loss cap (0=off, 1..20=losses, 99=pin-while-alive)
    maxAge: 3,         // max fire age in seconds (1-15)
    earlySec: 2,       // early entry tolerance seconds (0-5)
    coolSec: 60,       // low-payout cooldown seconds (0-600)
    lowPayWin: 60,     // cached quote low-payout validity seconds (5-300)
    quoteCache: 15,    // proposal quote cache seconds (3-120)
    minDur: 15,        // minimum quote duration seconds (5-60)
    inFlightExp: 600,  // open-trade mutex expiry guard seconds (10-1200)
    virtGrace: 1,      // virtual skip settlement grace seconds (0-10)
    pxLookback: 6,     // virtual entry/exit tick lookback seconds (1-30)
    priceSlip: 2,      // max buy price slippage multiplier (1-5)
    dailyTp: 0,        // daily UTC take-profit in $ (0 = off)
    dailySl: 0         // daily UTC stop-loss in $ (0 = off)
  }
};
