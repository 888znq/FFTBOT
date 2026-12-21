"use strict";
// Server monitor HTML page served at /monitor (and fallback when public/index.html is missing).

const MONITOR_PAGE = String.raw`<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>WallSpectrum Server Monitor</title>
<style>
*{box-sizing:border-box}
html,body{height:100%;margin:0;overflow:hidden;background:#0b0f1a;color:#dfe6ff;font:11px/1.3 ui-monospace,Menlo,Consolas,monospace}
body{display:grid;grid-template-columns:1fr 1fr;gap:6px;padding:6px;height:100vh;height:100dvh}
#pg{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:4px;min-height:0;min-width:0}
.p{border:1px solid #243056;background:#121a2e;border-radius:4px;padding:3px 7px;display:flex;flex-direction:column;justify-content:center;min-width:0;white-space:nowrap;overflow:hidden}
.p span{font-size:clamp(9px,.9vw,13px);opacity:.8;overflow:hidden;text-overflow:ellipsis}
.p b{font-size:clamp(14px,1.8vw,26px);line-height:1.2}
#lg{background:#121a2e;border:1px solid #243056;border-radius:6px;padding:6px 8px;overflow:auto;font-size:11px;min-height:0;min-width:0}
#lg div{white-space:nowrap}
#lg h6{margin:6px 0 2px;color:#8d9ac8;font-size:9px;letter-spacing:.08em}
.ok{color:#4ade80}.warn{color:#facc15}.bad{color:#f87171}.dim{color:#7d8ab5}
@media(max-width:600px){body{grid-template-columns:1fr;grid-template-rows:minmax(0,1fr) minmax(0,1fr)}}
</style>
<body><div id=pg></div><div id=lg></div>
<script>
let prev = null, lr = 0, br = 0, np = 29;
const f = n => Number(n).toLocaleString();
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const dur = s => { s = Math.max(0, Math.round(s)); return Math.floor(s / 3600) + 'h ' + Math.floor(s % 3600 / 60) + 'm ' + (s % 60) + 's'; };
const ln = (k, v) => '<div><span class=dim>' + k + '</span> ' + v + '</div>';
function fit() {
  const r = pg.getBoundingClientRect();
  let best = 1, bs = -1e9, c, rows, cw, ch, sc;
  for (c = 1; c <= 10; c++) {
    rows = Math.ceil(np / c); cw = (r.width - (c - 1) * 4) / c; ch = (r.height - (rows - 1) * 4) / rows;
    sc = -Math.abs(Math.log(cw / ch / 2.2)) - (cw < 90 || ch < 32 ? 10 : 0);
    if (sc > bs) { bs = sc; best = c; }
  }
  pg.style.gridTemplateColumns = 'repeat(' + best + ',minmax(0,1fr))';
  pg.style.gridTemplateRows = 'repeat(' + Math.ceil(np / best) + ',minmax(0,1fr))';
}
addEventListener('resize', fit);
async function go() {
  try {
    const r = await fetch('/status', { cache: 'no-store' });
    const j = await r.json(), now = Date.now() / 1000, b = j.backfill, left = j.activeDayEpoch + 86400 - now, bp = j.bfPending || {};
    if (prev && now > prev.t) {
      const dt = now - prev.t, inst = Math.max(0, (b.doneChunks - prev.chunks) / dt);
      lr = Math.max(0, (j.totalLive - prev.live) / dt);
      br = br ? br * 0.7 + inst * 0.3 : inst;
    }
    prev = { t: now, live: j.totalLive, chunks: b.doneChunks };
    const st = j.feedState, sc = st === 'LIVE' ? 'ok' : st === 'BACKFILLING' ? 'warn' : 'bad';
    const eta = b.active && br > 0 ? dur((b.totalChunks - b.doneChunks) / br) : '-';
    let cells = '', rows = '';
    np = Object.keys(j.lastTickTime).length;
    for (const p in j.lastTickTime) {
      const a = j.lastTickTime[p], age = a ? now - a : null, pend = bp[p] || 0;
      const cov = j.elapsed ? Math.min(100, j.filled[p] / j.elapsed * 100) : 0;
      const ac = age === null ? 'dim' : age < 10 ? 'ok' : age < 60 ? 'warn' : 'bad';
      cells += '<div class="p ' + (!j.wsConnected || pend > 0 ? 'bad' : 'ok') + '"><span>' + p + '</span><b>' + f(j.filled[p]) + '</b></div>';
      rows += ln(p, '<span class=' + ac + '>' + (age === null ? '-' : Math.round(age) + 's') + '</span> L ' + f(j.liveN[p]) + ' B ' + f(j.bfN[p]) + ' pend ' + pend + ' cov ' + cov.toFixed(0) + '%');
    }
    pg.innerHTML = cells; fit();
    const cfg = j.settings || {};
    const cycTxt = (cfg.minC === cfg.maxC) ? (cfg.minC + 's') : (cfg.minC + '-' + cfg.maxC + 's');
    lg.innerHTML = '<h6>STATUS</h6>' +
      ln('UI', '<a href="/" style="color:#4ade80">OPEN WALLSPECTRUM DASHBOARD</a>') +
      ln('FEED', '<span class=' + sc + '>' + st + '</span> WS ' + (j.wsConnected ? 'up' : 'DOWN') + ' subs ' + j.subscribedCount + '/' + j.totalPairs) +
      ln('PARAMS', 'CYCLE:' + esc(cycTxt) + ' SCAN:' + esc(cfg.scanInt) + 's SESS:' + esc(cfg.ssMin) + 'm R0:' + (cfg.r0Only ? 'ON' : 'OFF')) +
      ln('UPTIME', dur(j.uptime) + ' backfill runs ' + j.backfillSeq) +
      ln('MEMORY', '<span class=' + (j.rssMB > 400 ? 'bad' : 'ok') + '>' + j.rssMB + ' MB</span> of 512 MB') +
      ln('CPU', '<span class=' + (j.cpuPct > 8 ? 'bad' : 'ok') + '>' + j.cpuPct + '%</span> lag ' + j.lagMs + 'ms') +
      ln('LIVE TICKS', f(j.totalLive) + ' (' + lr.toFixed(1) + ' / sec)') +
      ln('BACKFILLED TICKS', f(j.totalBf)) +
      ln('BACKFILL', b.active ? b.pct + '% ' + b.currentPair + ' ' + f(b.doneChunks) + '/' + f(b.totalChunks) + ' chunks ' + br.toFixed(1) + '/s ETA ' + eta : 'idle') +
      ln('DAY (05:30 IST)', Math.floor(j.elapsed / 864) + '% reset in ' + dur(left)) +
      '<h6>PAIRS</h6>' + rows +
      '<h6>EVENTS</h6>' + j.recentEvents.slice().reverse().map(e => ln(e.ts.slice(11, 19), esc(e.type) + ' ' + esc(e.reason))).join('');
  } catch (e) { lg.innerHTML = '<div class=bad>ERROR ' + esc(e.message) + '</div>'; }
}
go(); setInterval(go, 2000);
</script>`;

module.exports = { MONITOR_PAGE };
