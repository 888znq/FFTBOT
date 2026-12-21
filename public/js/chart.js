// Interactive canvas chart engine (TC / PRO): price plot, signal overlays, pan/zoom, and redraw loop.
var _tcCharts = [];
function _tcMake(wrapId, cvId, slotType) {
var TC = { W: 0, H: 0, dpr: 1, _rq: 0 };
var MONO = "'Roboto Mono',monospace";
TC.wrap = document.getElementById(wrapId);
TC.cv = document.getElementById(cvId);
TC.ctx = TC.cv.getContext("2d");
function tcOffset() { return (currentStartTsUtc % 86400) + 19800; }
function tcFmt(idx, sec) {
var ds = ((Math.floor(idx) + tcOffset()) % 86400 + 86400) % 86400, h = Math.floor(ds / 3600), m = Math.floor((ds % 3600) / 60), s = ds % 60;
return (h < 10 ? "0" : "") + h + ":" + (m < 10 ? "0" : "") + m + (sec ? ":" + (s < 10 ? "0" : "") + s : "");
}
function tcFmtIn(s) { if (s <= 0) return "NOW"; var m = Math.floor(s / 60), r = s % 60; return m > 0 ? m + "m" + (r < 10 ? "0" : "") + r + "s" : r + "s"; }
function tcRes(pr, i, c, p, nc, lr) {
var j = i + c; if (j > lr) return "pending";
var q = pr[j]; if (q === -1) return "none";
return ((nc === 1 && q > p) || (nc === 2 && q < p)) ? "cont" : "rev";
}
function tcWin(type, res) { return (res === "pending" || res === "none") ? res : (((type === "MOM") === (res === "cont")) ? "win" : "loss"); }
function tcProv(type, nc, p, q) {
if (q === undefined || q === -1) return "pending";
return tcWin(type, ((nc === 1 && q > p) || (nc === 2 && q < p)) ? "cont" : "rev");
}
function tcPlan(sig, prices, lim, sEnd, lastReal) {
var SB = _ssBounds(sig.sess), hist = [], c = sig.c, r = _ssRow(sig.r, c, sig.sess), colCode = sig.col === "G" ? 1 : 2, color = 0, streak = 0, lastI = -1;
lim = Math.min(lim, SB.b - 1, prices.length - 1); sEnd = Math.min(sEnd, SB.b);
for (var i = r; i <= lim; i += c) {
var p = prices[i], q = i >= c ? prices[i - c] : _preRef(sig.pair, i - c), nc, ns;
if (q === -1) nc = ns = (p === -1 || i - SB.a < c) ? 0 : 1;
else if (p === -1) nc = ns = 0;
else if (p > q) { nc = 1; ns = (color === 1 && streak > 0) ? streak + 1 : 1; }
else if (p < q) { nc = 2; ns = (color === 2 && streak > 0) ? streak + 1 : 1; }
else { nc = color; ns = 0; }
color = nc; streak = ns;
if (p !== -1 && ns === sig.s1 && nc === colCode) hist.push({ i: i, p: p, res: tcRes(prices, i, c, p, nc, lastReal) });
lastI = i;
}
if (color === colCode && streak === sig.s1 && lastI >= 0) return { kind: "FIRED", idx: lastI, need: 0, hist: hist };
if (color === colCode && streak > sig.s1) return { kind: "NONE", idx: -1, need: 0, hist: hist, missed: true };
var need = Math.max(1, sig.s1 - (color === colCode ? streak : 0)), idx = (lastI < 0 ? r : lastI + c) + (need - 1) * c;
if (idx >= sEnd) return { kind: "NONE", idx: -1, need: 0, hist: hist };
return { kind: "FUT", idx: idx, need: need, hist: hist };
}
function bxRR(ctx, x, y, w, h, r) {
r = Math.max(0, Math.min(r, w / 2, h / 2));
ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function tkMark(ctx, x, y, win, k, col) {
ctx.save(); ctx.strokeStyle = col; ctx.lineWidth = 1; ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.setLineDash([]); ctx.beginPath();
if (win) { ctx.moveTo(x - k * 0.9, y); ctx.lineTo(x - k * 0.2, y + k * 0.7); ctx.lineTo(x + k * 0.95, y - k * 0.65); }
else { ctx.moveTo(x - k * 0.7, y - k * 0.7); ctx.lineTo(x + k * 0.7, y + k * 0.7); ctx.moveTo(x + k * 0.7, y - k * 0.7); ctx.lineTo(x - k * 0.7, y + k * 0.7); }
ctx.stroke(); ctx.restore();
}
window._tcFocusPair = "";
window._tcFocusSig = null;
document.addEventListener("click", function (fe) {
if (fe.target && fe.target.closest && fe.target.closest("#rangePill")) return;
if (TC.wrap && TC.wrap.contains(fe.target) && ((fe.target.closest && fe.target.closest("[data-tcc]")) || Date.now() < (window._tcGestureUntil || 0))) return;
var fRow = fe.target && fe.target.closest ? fe.target.closest("tr.highlight-gem[data-k]") : null;
var inChartOrTbl = !!(fRow || (TC.wrap && TC.wrap.contains(fe.target)) || (fe.target && fe.target.closest && fe.target.closest(".tables-split")));
if (!inChartOrTbl) return;
tcDraw();
}, true);
var PRO = { follow: true, fit: false, span: 180, left: 0, yZ: 1, vel: 0, at: 0, view: null, yr: null, yk: "", sm: {}, dir: {}, hover: null, ses: "", g: null, ptr: {}, bLive: null, bSes: null, bs: "", pc: {}, plc: {}, plcN: 0 };
var PC = { bg: "#181D25", bar: "rgba(24,29,37,.96)", text: "#D5DBE3", mute: "#8B96A5", grid: "rgba(203,213,225,.07)", axis: "rgba(203,213,225,.22)", line: "#5BB4DC", up: "#5CBF84", dn: "#E8797C", gold: "#D6A35C", ink: "#12161C", panel: "rgba(30,36,45,.94)", btn: "#272F3A", border: "rgba(203,213,225,.14)" };
function proSet(kind) {
PRO.follow = true; PRO.fit = kind === "session"; PRO.span = 180; PRO.yZ = 1; PRO.vel = 0; PRO.yr = null; PRO.view = null; PRO.hover = null;
}
window._tcViewSet = proSet;
function proApply(span, tL, follow) {
var v = PRO.view;
if (!v) return;
span = Math.max(20, Math.min(v.maxSpan, span));
if (!follow) tL = Math.max(tL, v.sLo - span * 0.08);
if (follow || tL >= v.nowF - span - 0.5) { follow = true; tL = v.nowF - span; }
PRO.fit = false; PRO.follow = follow; PRO.span = span; PRO.left = tL;
v.follow = follow; v.span = span; v.tL = tL; v.pps = (v.x1 - v.x0) / (span * (1 + v.fr));
tcDraw();
}
function proZoom(f, x) {
var v = PRO.view;
if (!v) return;
var ax = Math.max(v.x0, Math.min(v.x1, x)), span = Math.max(20, Math.min(v.maxSpan, v.span * f));
var pps = (v.x1 - v.x0) / (span * (1 + v.fr));
proApply(span, v.tL + (ax - v.x0) / v.pps - (ax - v.x0) / pps, v.follow && ax >= v.x0 + (v.x1 - v.x0) * 0.65);
}
function proLast(ap, hi, lo) {
for (var i = Math.min(hi, ap.length - 1); i >= lo && i >= 0; i--) if (ap[i] !== -1) return i;
return -1;
}
function proLine(ctx, ax, ay, bx, by, col, dash, alpha) {
ctx.save(); ctx.strokeStyle = col; ctx.lineWidth = 1; ctx.globalAlpha = alpha === undefined ? 1 : alpha; ctx.setLineDash(dash || []);
ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke(); ctx.restore();
}
function proDot(ctx, x, y, r, col, alpha) {
ctx.save(); ctx.fillStyle = col; ctx.globalAlpha = alpha === undefined ? 1 : alpha;
ctx.beginPath(); ctx.arc(x, y, r, 0, 6.2832); ctx.fill(); ctx.restore();
}
function proChip(ctx, x, y, txt, fg, bg, align, border) {
ctx.save(); ctx.font = "700 10px " + MONO; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.setLineDash([]);
var w = ctx.measureText(txt).width + 12, lx = align === "left" ? x : (align === "right" ? x - w : x - w / 2);
bxRR(ctx, lx, y - 8, w, 16, 5); ctx.fillStyle = bg; ctx.fill();
if (border) { ctx.strokeStyle = border; ctx.lineWidth = 1; ctx.stroke(); }
ctx.fillStyle = fg; ctx.fillText(txt, lx + w / 2, y + 0.5); ctx.restore();
return w;
}
function proGlow(ctx, dpr, k, alpha) {
ctx.save(); ctx.globalAlpha = alpha; ctx.lineWidth = 1; ctx.setTransform(dpr * k, 0, 0, dpr * k, 0, 0); ctx.stroke(); ctx.restore();
}
function tcProDraw(ctx, W, H, dpr) {
var sc = srvState.scan || {}, all = window._drvPairs || [];
var topRows = Array.isArray(sc.pairBest) ? sc.pairBest.filter(function (x) { return !!x && !!x.pair; }) : [];
var topSig = topRows.filter(function (x) { return x.type === slotType && !!allPairData[x.pair]; })[0] || null;
var fcP = topSig ? String(topSig.pair) : "";
if (PRO.topP !== fcP) { PRO.topP = fcP; proSet(fcP ? "session" : "live"); }
if (slotType === "REV") { window._tcFocusPair = fcP; window._tcFocusSig = topSig; }
if (!topSig) {
PRO.view = null;
ctx.save();
ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
ctx.fillStyle = PC.bg; ctx.fillRect(0, 0, W, H);
ctx.fillStyle = PC.mute; ctx.font = "600 11px " + MONO; ctx.textAlign = "center"; ctx.textBaseline = "middle";
ctx.fillText("WAITING FOR " + slotType + " SIGNAL...", W / 2, H / 2);
ctx.restore();
return;
}
var focus = !!(fcP && allPairData[fcP]), list = focus ? [fcP] : all;
var nowF = Date.now() / 1000 - currentStartTsUtc, nowS = Math.floor(nowF), SB = _ssBounds(_ssSel);
var sA = Math.max(0, SB.a), end = Math.min(nowS, Math.min(86400, SB.b) - 1), sLo = sA;
var sesKey = currentStartTsUtc + "|" + _ssSel + "|" + _ssMin;
if (end - sLo < 60) sLo = Math.max(0, end - 182);
if (PRO.ses !== sesKey) {
if (PRO.ses) { window._tcFocusSig = null; proSet(focus ? "session" : "live"); }
PRO.ses = sesKey;
}
var narrow = W < 520, x0 = 6, y0 = 48, y1 = H - 22;
var axW = focus ? (narrow ? 68 : 80) : (narrow ? 56 : 98), x1 = W - axW, plotW = Math.max(40, x1 - x0), fr = focus ? 0.16 : 0.09;
var maxSpan = Math.max(180, (nowF - sLo) * 1.12);
var fz = topSig, fzOn = !!(focus && fz && fz.pair === fcP && fz.pk === "FIRED" && fz.boxEnd !== null && fz.boxEnd !== undefined && +fz.c > 0 && fz.boxEnd - nowF > -4);
if (fzOn) {
var fzK = _sigKey(fz) + "|" + fz.boxEnd;
if (PRO.fz !== fzK) {
PRO.fz = fzK; PRO.follow = true; PRO.fit = false; PRO.span = Math.max(90, +fz.c * 2.2); PRO.yZ = 1; PRO.vel = 0; PRO.yr = null;
PRO.fzFr = (+fz.c + 6) / PRO.span;
}
}
if (PRO.vel && PRO.view) {
var idt = Math.max(0, Math.min(80, Date.now() - PRO.at));
PRO.at = Date.now();
PRO.view.nowF = nowF;
proApply(PRO.view.span, PRO.view.tL - PRO.vel * idt / PRO.view.pps, false);
PRO.vel *= Math.pow(0.88, idt / 40);
if (Math.abs(PRO.vel) < 0.03 || PRO.follow) PRO.vel = 0;
}
if (PRO.fit) { PRO.follow = true; PRO.span = Math.max(60, (nowF - sLo) * 1.04); }
var span = Math.max(20, Math.min(maxSpan, PRO.span));
if (fzOn && PRO.follow) fr = Math.max(fr, PRO.fzFr);
var tL = PRO.follow ? nowF - span : PRO.left, pps = plotW / (span * (1 + fr)), tR = tL + plotW / pps;
PRO.view = { follow: PRO.follow, span: span, tL: tL, pps: pps, x0: x0, x1: x1, fr: fr, nowF: nowF, sLo: sLo, maxSpan: maxSpan };
ctx.save();
ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
ctx.setLineDash([]); ctx.globalAlpha = 1; ctx.lineJoin = "round"; ctx.lineCap = "round"; ctx.textBaseline = "middle"; ctx.textAlign = "left";
ctx.fillStyle = PC.bg; ctx.fillRect(0, 0, W, H);
var sv = function (s, v) { return focus ? v : (v - s.base) / s.base * 100; };
var i0 = Math.max(sLo, Math.floor(tL)), i1 = Math.min(end, Math.ceil(tR));
var stp = Math.max(1, Math.floor((i1 - i0) / (focus ? 2600 : Math.max(220, plotW * 0.8))));
var ser = [], serBy = {}, mn = Infinity, mx = -Infinity, i, k, j, q, p, ap, lr, sr, sm, pj, bj, pck, pc, baseVal, pts, bMn, bMx;
for (i = 0; i < list.length && end - sLo >= 5; i++) {
p = list[i];
ap = allPairData[p] ? allPairData[p].prices : null;
if (!ap) continue;
pck = (_pairVer[p] || 0) + "|" + currentStartTsUtc + "|" + (focus ? 1 : 0) + "|" + sLo + "|" + end + "|" + i0 + "|" + i1 + "|" + stp;
pc = PRO.pc[p];
if (!pc || pc.k !== pck) {
lr = proLast(ap, end, sLo);
if (lr < 0) { PRO.pc[p] = { k: pck, lr: -1 }; continue; }
pj = proLast(ap, lr - 1, Math.max(0, lr - 60));
if (pj >= 0 && ap[pj] !== ap[lr]) PRO.dir[p] = ap[lr] > ap[pj] ? 1 : -1;
bj = Math.max(0, Math.min(i0, lr));
while (bj < lr && ap[bj] === -1) bj++;
baseVal = ap[bj]; pts = []; bMn = Infinity; bMx = -Infinity;
for (k = Math.floor(i0 / stp); k * stp <= i1; k++) {
j = proLast(ap, Math.min(i1, k * stp + stp - 1, lr - 1), Math.max(i0, k * stp));
if (j >= 0) pts.push(j);
}
if (focus && stp > 1) {
for (j = i0; j < Math.min(i1, lr); j++) { q = ap[j]; if (q !== -1) { if (q < bMn) bMn = q; if (q > bMx) bMx = q; } }
}
for (k = 0; k < pts.length; k++) {
q = focus ? ap[pts[k]] : (ap[pts[k]] - baseVal) / baseVal * 100;
if (q < bMn) bMn = q;
if (q > bMx) bMx = q;
}
pc = { k: pck, lr: lr, base: baseVal, pts: pts, bMn: bMn, bMx: bMx };
PRO.pc[p] = pc;
} else if (pc.lr < 0) continue;
lr = pc.lr;
sm = PRO.sm[p];
sm = ap[lr];
PRO.sm[p] = sm;
sr = { p: p, ap: ap, lr: lr, sm: sm, dir: PRO.dir[p] || 1, base: pc.base, pts: pc.pts, head: lr <= tR && lr >= tL - 2, hx: null, hy: 0, ev: null, name: getPairDisplayName(p), col: focus ? PC.line : "hsl(" + Math.round((Math.max(0, all.indexOf(p)) * 137.508 + 212) % 360) + ",72%,40%)" };
if (pc.bMn < mn) mn = pc.bMn;
if (pc.bMx > mx) mx = pc.bMx;
if (sr.head) { q = sv(sr, sm); sr.ev = q; if (q < mn) mn = q; if (q > mx) mx = q; }
else if (sr.pts.length) sr.ev = sv(sr, ap[sr.pts[sr.pts.length - 1]]);
ser.push(sr); serBy[p] = sr;
}
if (!ser.length) {
q = 0;
ctx.strokeStyle = PC.line; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(W / 2, H / 2 - 20, 12, q, q + 4.4); ctx.stroke();
ctx.fillStyle = PC.mute; ctx.font = "600 11px " + MONO; ctx.textAlign = "center";
ctx.fillText(end - sLo < 5 ? "WAITING FOR TICKS..." : "SYNCING TICKS...", W / 2, H / 2 + 8);
ctx.restore();
return;
}
if (!(mx >= mn)) mn = mx = sv(ser[0], ser[0].sm);
var pad = (mx - mn) * 0.14 || (focus ? Math.abs(mx) * 0.0002 || 1 : 0.02), lo = mn - pad, hi = mx + pad;
var yk = focus ? fcP : "*", yr = PRO.yr;
if (!yr || PRO.yk !== yk || !isFinite(yr.lo + yr.hi) || yr.hi - yr.lo > (hi - lo) * 6 || hi - lo > (yr.hi - yr.lo) * 6) yr = { lo: lo, hi: hi };
else { yr.lo = lo; yr.hi = hi; }
PRO.yr = yr; PRO.yk = yk;
var mid = (yr.lo + yr.hi) / 2, half = Math.max(1e-9, (yr.hi - yr.lo) / 2 / PRO.yZ);
lo = mid - half; hi = mid + half;
var xOf = function (t) { return x0 + (t - tL) * pps; };
var yOf = function (v) { return y0 + (1 - (v - lo) / (hi - lo)) * (y1 - y0); };
ctx.fillStyle = "rgba(15,23,42,.045)"; ctx.textAlign = "center"; ctx.font = "700 " + (narrow ? 28 : 52) + "px " + MONO;
ctx.fillText(focus ? slotType + " " + getPairDisplayName(fcP) : "ALL MARKETS", x0 + plotW / 2, (y0 + y1) / 2);
var sx = xOf(sA);
if (sx > x0) { ctx.fillStyle = "rgba(15,23,42,.035)"; ctx.fillRect(x0, y0, Math.min(sx, x1) - x0, y1 - y0); }
var yRaw = (hi - lo) / Math.max(2, (y1 - y0) / 52), yMag = Math.pow(10, Math.floor(Math.log10(yRaw))), yNr = yRaw / yMag;
var yst = (yNr <= 1 ? 1 : (yNr <= 2 ? 2 : (yNr <= 5 ? 5 : 10))) * yMag;
var dec = Math.max(focus ? _pxDec(fcP) : 2, Math.min(6, Math.ceil(-Math.log10(yst) - 1e-9)));
var yl = [], xl = [], tsteps = [5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400], tst = 14400, off = tcOffset();
for (k = Math.ceil(lo / yst); k * yst <= hi && yl.length < 60; k++) {
yl.push({ v: k * yst, y: Math.round(yOf(k * yst)) + 0.5 });
proLine(ctx, x0, yl[yl.length - 1].y, x1, yl[yl.length - 1].y, PC.grid);
}
for (k = 0; k < tsteps.length; k++) if (tsteps[k] * pps >= (narrow ? 62 : 86)) { tst = tsteps[k]; break; }
for (q = Math.ceil((tL + off) / tst) * tst - off; q <= tR && xl.length < 80; q += tst) {
if (xOf(q) < x0 || xOf(q) > x1) continue;
xl.push({ t: q, x: Math.round(xOf(q)) + 0.5 });
proLine(ctx, xl[xl.length - 1].x, y0, xl[xl.length - 1].x, y1, PC.grid);
}
if (sx >= x0 && sx <= x1) proLine(ctx, sx, y0, sx, y1, PC.gold, [3, 4], 0.85);
ctx.save(); ctx.beginPath(); ctx.rect(x0, y0 - 4, plotW, y1 - y0 + 4); ctx.clip();
var XY, ag;
for (i = 0; i < ser.length; i++) {
sr = ser[i]; XY = [];
for (k = 0; k < sr.pts.length; k++) XY.push(xOf(sr.pts[k]), yOf(sv(sr, sr.ap[sr.pts[k]])));
if (sr.head) {
sr.hx = xOf(Math.max(sr.lr, Math.min(nowF, sr.lr + 1))); sr.hy = yOf(sv(sr, sr.sm));
XY.push(sr.hx, sr.hy);
q = xOf(Math.min(nowF, sr.lr + 30));
if (q > sr.hx) { sr.hx = q; XY.push(q, sr.hy); }
}
if (XY.length < 4) continue;
if (focus) {
ag = ctx.createLinearGradient(0, y0, 0, y1);
ag.addColorStop(0, "rgba(3,105,161,.20)"); ag.addColorStop(0.55, "rgba(3,105,161,.07)"); ag.addColorStop(1, "rgba(3,105,161,0)");
ctx.beginPath(); ctx.moveTo(XY[0], y1);
for (k = 0; k < XY.length; k += 2) ctx.lineTo(XY[k], XY[k + 1]);
ctx.lineTo(XY[XY.length - 2], y1); ctx.closePath(); ctx.fillStyle = ag; ctx.fill();
}
ctx.beginPath(); ctx.moveTo(XY[0], XY[1]);
for (k = 2; k < XY.length; k += 2) ctx.lineTo(XY[k], XY[k + 1]);
ctx.strokeStyle = sr.col; ctx.lineWidth = 1;
if (focus) { proGlow(ctx, dpr, 5, 0.1); proGlow(ctx, dpr, 2.6, 0.2); proGlow(ctx, dpr, 1.35, 1); }
else { ctx.globalAlpha = 0.88; ctx.stroke(); ctx.globalAlpha = 1; }
}
var fS = topSig, boxSrc, seen = {}, stat = null, sg;
if (focus && fS && fS.pair === fcP) boxSrc = [fS];
else boxSrc = (Array.isArray(sc.boxSigs) ? sc.boxSigs : []).filter(function (b) { return b && b.view && (!focus || b.pair === fcP); });
var drawSig = function (g, s) {
var c = +g.c;
var plk = _sigKey(g) + "|" + (_pairVer[g.pair] || 0) + "|" + nowS + "|" + s.lr + "|" + currentStartTsUtc + "|" + _ssMin + "|" + _ssSel;
var pl = PRO.plc[plk];
if (!pl) {
if (PRO.plcN > 32) { PRO.plc = {}; PRO.plcN = 0; }
pl = tcPlan(g, s.ap, Math.min(nowS - 1, s.ap.length - 1, 86399), 86400, s.lr);
PRO.plc[plk] = pl; PRO.plcN++;
}
var up = _isBuyDir(g), way = up ? PC.up : PC.dn;
var out = { sg: g, up: up, w: 0, l: 0 };
var n, h, ex, res, live, col, xs, xe, bl, bh, f, m, ms, ya, yb, ey, cx, ly, my, rr, lab, fx;
for (n = 0; n < pl.hist.length; n++) {
h = pl.hist[n]; res = tcWin(g.type, h.res); ex = h.i + c;
if (h.i >= sA) { if (res === "win") out.w++; else if (res === "loss") out.l++; }
if (ex < tL || h.i > tR) continue;
live = res === "pending";
col = res === "win" ? PC.up : (res === "loss" ? PC.dn : PC.gold);
if (live && s.lr > h.i && s.ap[s.lr] !== h.p) col = tcProv(g.type, g.col === "G" ? 1 : 2, h.p, s.ap[s.lr]) === "win" ? PC.up : PC.dn;
if (!focus) col = s.col;
bl = bh = h.p; ms = Math.max(1, Math.floor(c / Math.max(24, c * pps * 2)));
for (m = h.i; m <= Math.min(ex, s.lr); m += ms) { f = s.ap[m]; if (f !== -1) { if (f < bl) bl = f; if (f > bh) bh = f; } }
xs = xOf(h.i); xe = Math.max(xs + 3, xOf(ex)); cx = (xs + xe) / 2;
ya = yOf(sv(s, bh)) - 4; yb = yOf(sv(s, bl)) + 4; ey = yOf(sv(s, h.p));
if (yb - ya < 14) { ya -= 3; yb += 3; }
ctx.save(); ctx.fillStyle = col; ctx.strokeStyle = col; ctx.lineWidth = 1;
bxRR(ctx, xs, ya, xe - xs, yb - ya, 6);
ctx.globalAlpha = focus ? 0.16 : 0.09; ctx.fill();
ctx.globalAlpha = 0.95; ctx.setLineDash(live ? [4, 3] : []); ctx.stroke(); ctx.restore();
proLine(ctx, xs, ey, xe, ey, col, [2, 3], 0.95);
proDot(ctx, xs, ey, 4.5, col); proDot(ctx, xs, ey, 2.2, PC.ink);
if (!live && ex <= s.lr && s.ap[ex] !== -1) proDot(ctx, xe, yOf(sv(s, s.ap[ex])), 3.2, col);
if (live && focus && xe <= x1) {
proLine(ctx, xe, y0, xe, y1, col, [6, 4], 0.8);
proChip(ctx, xe, y0 + 30, "EXPIRY " + tcFmt(ex, true), col, PC.panel, "center", col);
}
if (xe - xs < 9) continue;
lab = (focus && xe - xs >= 56) ? (up ? "▲ BUY" : "▼ SELL") : (xe - xs >= 28 ? (up ? "BUY" : "SELL") : (up ? "▲" : "▼"));
ly = up ? yb + 11 : ya - 11;
if (ly > y1 - 9) ly = ya - 11; else if (ly < y0 + 9) ly = yb + 11;
proChip(ctx, cx, ly, lab, PC.ink, focus ? way : col);
my = Math.max(y0 + 10, Math.min(y1 - 10, up ? ya - 12 : yb + 12));
if (res === "win" || res === "loss") {
rr = Math.max(5, Math.min(8, (xe - xs) / 2));
proDot(ctx, cx, my, rr + 3, col, 0.25); proDot(ctx, cx, my, rr, col);
tkMark(ctx, cx, my, res === "win", rr * 0.55, PC.ink);
} else if (live) proChip(ctx, cx, my, tcFmtIn(Math.max(0, Math.ceil(ex - nowF))), PC.ink, col);
}
if (focus && pl.kind === "FUT") {
fx = xOf(pl.idx); lab = (up ? "▲ BUY IN " : "▼ SELL IN ") + tcFmtIn(Math.max(0, Math.ceil(pl.idx - nowF)));
if (fx >= x0 && fx <= x1) { proLine(ctx, fx, y0, fx, y1, way, [6, 4], 0.9); proChip(ctx, Math.min(fx, x1 - 54), y0 + 10, lab, PC.ink, way); }
else if (fx > x1) proChip(ctx, x1 - 4, y0 + 10, lab + " ▸", PC.ink, way, "right");
}
return out;
};
for (i = 0; i < boxSrc.length; i++) {
sg = boxSrc[i];
if (!sg || !serBy[sg.pair] || !(+sg.c > 0) || seen[_sigKey(sg)]) continue;
seen[_sigKey(sg)] = 1;
q = drawSig(sg, serBy[sg.pair]);
if (!stat) stat = q;
}
if (sx >= x0 && sx <= x1) proChip(ctx, sx + 4, y1 - 11, "S" + _ssSel + " START", PC.gold, PC.panel, "left", PC.gold);
ctx.restore();
var ph = 1;
for (i = 0; i < ser.length; i++) {
sr = ser[i];
if (sr.hx === null || sr.hx < x0 || sr.hx > x1 + 1 || sr.hy < y0 - 4 || sr.hy > y1 + 4) continue;
if (focus) {
proDot(ctx, sr.hx, sr.hy, 5 + ph * 16, sr.col, (1 - ph) * 0.38);
proDot(ctx, sr.hx, sr.hy, 5.5, "#FFFFFF"); proDot(ctx, sr.hx, sr.hy, 3.2, sr.col);
} else { proDot(ctx, sr.hx, sr.hy, 5 + ph * 9, sr.col, (1 - ph) * 0.35); proDot(ctx, sr.hx, sr.hy, 6, sr.col, 0.28); proDot(ctx, sr.hx, sr.hy, 2.8, sr.col); }
}
proLine(ctx, x1 + 0.5, y0, x1 + 0.5, y1, PC.axis);
ctx.font = "600 10px " + MONO; ctx.textAlign = "left"; ctx.fillStyle = PC.mute;
for (k = 0; k < yl.length; k++) {
if (yl[k].y < y0 + 10 || yl[k].y > y1 - 8) continue;
if (focus) ctx.fillText(yl[k].v.toFixed(dec), x1 + 8, yl[k].y);
else ctx.fillText((yl[k].v > 1e-9 ? "+" : "") + yl[k].v.toFixed(dec) + "%", x0 + 3, yl[k].y - 7);
}
var dirC = ser[0].dir >= 0 ? PC.up : PC.dn;
if (focus) {
q = yOf(ser[0].sm);
if (q >= y0 && q <= y1) proLine(ctx, x0, q, x1, q, dirC, [2, 4], 0.9);
q = Math.max(y0 + 10, Math.min(y1 - 10, q));
ctx.fillStyle = dirC; ctx.beginPath(); ctx.moveTo(x1, q); ctx.lineTo(x1 + 7, q - 10); ctx.lineTo(W - 2, q - 10); ctx.lineTo(W - 2, q + 10); ctx.lineTo(x1 + 7, q + 10); ctx.closePath(); ctx.fill();
ctx.fillStyle = PC.ink; ctx.font = "700 11px " + MONO; ctx.textAlign = "center"; ctx.fillText(ser[0].ap[ser[0].lr].toFixed(_pxDec(fcP)), (x1 + 5 + W - 2) / 2, q + 0.5);
} else {
var lb = ser.filter(function (s) { return s.ev !== null; }).map(function (s) { return { s: s, raw: Math.max(y0, Math.min(y1, yOf(s.ev))), y: 0 }; });
lb.sort(function (a, b) { return a.raw - b.raw; });
var gap = Math.max(7.5, Math.min(15, (y1 - y0) / Math.max(1, lb.length)));
for (k = 0; k < lb.length; k++) lb[k].y = Math.max(lb[k].raw, k ? lb[k - 1].y + gap : y0 + gap / 2);
for (k = lb.length - 1; k >= 0; k--) lb[k].y = Math.min(lb[k].y, k === lb.length - 1 ? y1 - gap / 2 : lb[k + 1].y - gap);
ctx.font = "700 " + Math.max(7, Math.min(10, Math.floor(gap - 1))) + "px " + MONO; ctx.textAlign = "left";
PRO.ly = PRO.ly || {};
for (k = 0; k < lb.length; k++) {
var lS = lb[k].s;
var lT = lS.name + (narrow ? "" : " " + (lS.ev >= 0 ? "+" : "") + lS.ev.toFixed(2));
var lW = Math.ceil(ctx.measureText(lT).width) + 8;
var lTip = (lS.hx !== null && lS.hx >= x0 && lS.hx <= x1 + 1);
var lAx = lTip ? lS.hx + 9 : x1 + 8;
var lSx = lTip ? lS.hx + 3 : x1;
if (lAx + lW > W - 2) lAx = Math.max(lSx + 2, W - 2 - lW);
var lCy = PRO.ly[lS.p];
lCy = lb[k].y;
PRO.ly[lS.p] = lCy;
proLine(ctx, lSx, lb[k].raw, lAx, lCy, lS.col, [], 0.8);
ctx.fillStyle = lS.col; bxRR(ctx, lAx, lCy - gap / 2 + 0.5, lW, gap - 1, 3); ctx.fill();
ctx.fillStyle = PC.ink; ctx.fillText(lT, lAx + 4, lCy + 0.5);
}
}
ctx.fillStyle = PC.bar; ctx.fillRect(0, y1, W, H - y1);
proLine(ctx, 0, y1 + 0.5, W, y1 + 0.5, PC.axis);
ctx.fillStyle = PC.mute; ctx.font = "600 10px " + MONO; ctx.textAlign = "center";
for (k = 0; k < xl.length; k++) if (xl[k].x > 26 && xl[k].x < x1 - 14) ctx.fillText(tcFmt(xl[k].t, tst < 60), xl[k].x, y1 + 11.5);
q = xOf(nowF);
if (q >= x0 && q <= x1) {
proLine(ctx, q, y0, q, y1, PC.line, [1, 5], 0.6);
proChip(ctx, Math.max(34, q), y1 + 11, tcFmt(nowS, true), "#FFFFFF", "#026FD3");
}
var hg = ctx.createLinearGradient(0, 0, 0, y0);
hg.addColorStop(0, "rgba(238,242,246,.97)"); hg.addColorStop(1, "rgba(238,242,246,.78)");
ctx.fillStyle = hg; ctx.fillRect(0, 0, W, y0 - 4);
var title = focus ? getPairDisplayName(fcP) : (narrow ? "ALL" : "ALL MARKETS"), hx = 10;
ctx.textAlign = "left"; ctx.font = "700 " + (narrow ? 12 : 15) + "px " + MONO; ctx.fillStyle = PC.text;
ctx.fillText(title, hx, 15); hx += ctx.measureText(title).width + 8;
if (focus) {
title = ser[0].ap[ser[0].lr].toFixed(_pxDec(fcP));
ctx.fillStyle = dirC; ctx.fillText(title, hx, 15); hx += ctx.measureText(title).width + 8;
bj = Math.min(sA, ser[0].lr);
while (bj < ser[0].lr && ser[0].ap[bj] === -1) bj++;
q = (ser[0].ap[ser[0].lr] - ser[0].ap[bj]) / ser[0].ap[bj] * 100;
if (!narrow) proChip(ctx, hx, 15, (q >= 0 ? "▲ +" : "▼ ") + q.toFixed(2) + "% SESSION", "#FFFFFF", q >= 0 ? PC.up : PC.dn, "left");
} else proChip(ctx, hx, 15, ser.length + " LINES", "#FFFFFF", "#026FD3", "left");
var cx2 = 8, chip2 = function (t, fg, bg, bd) {
ctx.font = "700 10px " + MONO;
if (cx2 + ctx.measureText(t).width + 12 > W - 4) return;
cx2 += proChip(ctx, cx2, 34, t, fg, bg, "left", bd) + 5;
};
if (focus && stat) {
chip2((stat.up ? "▲ BUY " : "▼ SELL ") + stat.sg.type + " C" + stat.sg.c + " R" + stat.sg.r + " X" + stat.sg.s1, "#FFFFFF", stat.up ? PC.up : PC.dn);
chip2("✓ " + stat.w + "  ✗ " + stat.l, PC.text, PC.panel, stat.w >= stat.l ? PC.up : PC.dn);
}
chip2(PRO.follow ? "● LIVE" : "◂ HISTORY " + tcFmt(Math.max(0, tL), true), PRO.follow ? PC.up : PC.gold, PC.panel, PRO.follow ? PC.up : PC.gold);
chip2("S" + _ssSel + "  " + tcFmt(sA) + " - " + tcFmt(Math.min(86400, SB.b - 1)), PC.text, PC.panel, PC.axis);
var bs = (PRO.follow ? "L" : "H") + (PRO.fit ? "F" : "");
if (PRO.bs !== bs && PRO.bLive && PRO.bSes) {
PRO.bs = bs;
PRO.bLive.style.background = PRO.follow ? PC.btn : PC.gold; PRO.bLive.style.color = PRO.follow ? PC.text : PC.ink;
PRO.bSes.style.background = PRO.fit ? "#026FD3" : PC.btn; PRO.bSes.style.color = "#FFFFFF";
}
var hv = PRO.hover;
if (hv && !PRO.g && hv.x >= x0 && hv.x <= x1 && hv.y >= y0 && hv.y <= y1) {
proLine(ctx, hv.x, y0, hv.x, y1, "rgba(15,23,42,.45)", [3, 3], 0.6);
proLine(ctx, x0, hv.y, x1, hv.y, "rgba(15,23,42,.45)", [3, 3], 0.6);
q = tL + (hv.x - x0) / pps;
proChip(ctx, Math.max(34, hv.x), y1 + 11, tcFmt(Math.max(0, q), true), "#FFFFFF", "#1E2631");
if (focus) proChip(ctx, x1 + 3, hv.y, (lo + (1 - (hv.y - y0) / (y1 - y0)) * (hi - lo)).toFixed(_pxDec(fcP)), "#FFFFFF", "#1E2631", "left");
else {
var near = null, nd = 14, hi2 = Math.min(end, Math.max(i0, Math.round(q)));
for (i = 0; i < ser.length; i++) {
j = proLast(ser[i].ap, Math.min(hi2, ser[i].lr), Math.max(i0, hi2 - 120));
if (j < 0) continue;
q = sv(ser[i], ser[i].ap[j]);
if (Math.abs(yOf(q) - hv.y) < nd) { nd = Math.abs(yOf(q) - hv.y); near = { s: ser[i], v: q }; }
}
if (near) {
proDot(ctx, hv.x, yOf(near.v), 4.5, near.s.col);
proChip(ctx, Math.max(x0, Math.min(hv.x + 10, x1 - 110)), Math.max(y0 + 9, yOf(near.v) - 14), near.s.name + " " + (near.v >= 0 ? "+" : "") + near.v.toFixed(3) + "%", PC.ink, near.s.col, "left");
}
}
}
ctx.strokeStyle = PC.border; ctx.lineWidth = 1; ctx.globalAlpha = 1;
bxRR(ctx, 1, 1, W - 2, H - 2, 12); ctx.stroke();
ctx.restore();
}
(function () {
var host = TC.wrap, box = document.createElement("div");
box.setAttribute("data-tcc", "1");
box.style.cssText = "position:absolute;top:4px;right:5px;z-index:31;display:flex;gap:3px;";
var mk = function (txt, fn) {
var b = document.createElement("button");
b.type = "button"; b.textContent = txt;
b.style.cssText = "height:22px;min-width:24px;padding:0 6px;border-radius:7px;border:1px solid " + PC.border + ";background:" + PC.btn + ";color:" + PC.text + ";font:700 10px 'Roboto Mono',monospace;cursor:pointer;outline:none;";
b.onclick = fn;
box.appendChild(b);
return b;
};
var step = function (f) { var v = PRO.view; if (v) proZoom(f, v.follow ? v.x1 : (v.x0 + v.x1) / 2); };
mk("−", function () { step(1.5); });
mk("+", function () { step(1 / 1.5); });
PRO.bSes = mk("SESSION", function () { proSet("session"); tcDraw(); });
PRO.bLive = mk("LIVE ▶", function () { proSet("live"); tcDraw(); });
host.appendChild(box);
var local = function (e) { var rc = TC.cv.getBoundingClientRect(); return { x: e.clientX - rc.left, y: e.clientY - rc.top }; };
var mine = function (e) { return e.target === TC.cv; };
var begin = function () {
var v = PRO.view, k = Object.keys(PRO.ptr), moved = !!(PRO.g && PRO.g.moved);
PRO.g = null;
if (!v || !k.length) return;
var a = PRO.ptr[k[0]], b = PRO.ptr[k[1]], left = TC.cv.getBoundingClientRect().left;
var cx = b ? (a.x + b.x) / 2 - left : 0;
if (b) PRO.g = { two: true, moved: true, d0: Math.max(24, Math.hypot(a.x - b.x, a.y - b.y)), cx: cx, span: v.span, tA: v.tL + (cx - v.x0) / v.pps, follow: v.follow };
else PRO.g = { two: false, moved: moved, pan: false, x: a.x, y: a.y, tL: v.tL, yZ: PRO.yZ, axis: a.x - left > v.x1, lx: a.x, lt: Date.now(), vx: 0 };
};
var finish = function (e) {
if (!PRO.ptr[e.pointerId]) return;
e.stopPropagation();
var g = PRO.g;
delete PRO.ptr[e.pointerId];
try { TC.cv.releasePointerCapture(e.pointerId); } catch (er) {}
if (g && g.moved) window._tcGestureUntil = Date.now() + 400;
if (Object.keys(PRO.ptr).length) { begin(); return; }
PRO.vel = 0;
PRO.g = null;
TC.cv.style.cursor = "crosshair";
tcDraw();
};
host.addEventListener("pointerdown", function (e) {
if (!mine(e)) return;
e.stopPropagation();
if (e.isPrimary) { PRO.ptr = {}; PRO.g = null; }
PRO.ptr[e.pointerId] = { x: e.clientX, y: e.clientY };
try { TC.cv.setPointerCapture(e.pointerId); } catch (er) {}
PRO.vel = 0; PRO.hover = null;
begin();
}, true);
host.addEventListener("pointermove", function (e) {
if (!mine(e)) return;
e.stopPropagation();
var p = PRO.ptr[e.pointerId], v = PRO.view, g, k, a, b, cx, span, dx, dy, now;
if (p && e.pointerType === "mouse" && !e.buttons) { PRO.ptr = {}; PRO.g = null; p = null; }
if (!p) { if (e.pointerType === "mouse") { PRO.hover = local(e); tcDraw(); } return; }
p.x = e.clientX; p.y = e.clientY;
g = PRO.g;
if (!g || !v) return;
if (g.two) {
k = Object.keys(PRO.ptr); a = PRO.ptr[k[0]]; b = PRO.ptr[k[1]];
if (!a || !b) return;
cx = (a.x + b.x) / 2 - TC.cv.getBoundingClientRect().left;
span = Math.max(20, Math.min(v.maxSpan, g.span * g.d0 / Math.max(24, Math.hypot(a.x - b.x, a.y - b.y))));
proApply(span, g.tA - (cx - v.x0) * span * (1 + v.fr) / (v.x1 - v.x0), g.follow && g.cx >= v.x0 + (v.x1 - v.x0) * 0.65 && Math.abs(cx - g.cx) < 30);
return;
}
dx = e.clientX - g.x; dy = e.clientY - g.y;
if (Math.abs(dx) > 4 || Math.abs(dy) > 4) g.moved = true;
if (!g.moved) return;
TC.cv.style.cursor = "grabbing";
if (g.axis) { PRO.yZ = Math.max(0.3, Math.min(12, g.yZ * Math.exp(-dy / 150))); tcDraw(); return; }
now = Date.now();
g.vx = g.vx * 0.35 + (e.clientX - g.lx) / Math.max(1, now - g.lt) * 0.65; g.lx = e.clientX; g.lt = now;
if (g.pan || Math.abs(dx) > 4) { g.pan = true; proApply(v.span, g.tL - dx / v.pps, false); }
}, true);
host.addEventListener("pointerup", finish, true);
host.addEventListener("pointercancel", finish, true);
host.addEventListener("wheel", function (e) {
if (!mine(e)) return;
e.preventDefault(); e.stopPropagation();
var v = PRO.view, m = e.deltaMode === 1 ? 16 : 1, dx = e.deltaX * m, dy = e.deltaY * m;
if (!v) return;
PRO.vel = 0;
if (Math.abs(dx) > Math.abs(dy)) proApply(v.span, v.tL + dx / v.pps, false);
else proZoom(Math.max(0.6, Math.min(1.6, Math.exp(dy / 400))), local(e).x);
}, { capture: true, passive: false });
host.addEventListener("dblclick", function (e) {
if (!mine(e)) return;
e.stopPropagation(); proSet(PRO.topP ? "session" : "live"); tcDraw();
}, true);
TC.cv.addEventListener("pointerleave", function () { PRO.hover = null; });
})();
function tcDrawNow() {
if (document.hidden) return;
var W = TC.wrap.clientWidth, H = TC.wrap.clientHeight;
if (W < 80 || H < 80) return;
var dpr = Math.min(window.devicePixelRatio || 1, 2);
if (TC.W !== W || TC.H !== H || TC.dpr !== dpr) {
TC.W = W; TC.H = H; TC.dpr = dpr;
TC.cv.width = Math.round(W * dpr); TC.cv.height = Math.round(H * dpr);
TC.cv.style.width = W + "px"; TC.cv.style.height = H + "px";
}
var ctx = TC.ctx;
ctx.save();
try {
ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
ctx.beginPath(); ctx.rect(0, 0, W, H); ctx.clip();
tcProDraw(ctx, W, H, dpr);
} finally { ctx.restore(); }
}
function tcDraw() { if (!TC._rq && !document.hidden) TC._rq = requestAnimationFrame(function () { TC._rq = 0; tcDrawNow(); }); }
window.tcRedraw = tcDraw;
setInterval(function () { if (!document.hidden) tcDraw(); }, 40);
window.addEventListener("resize", tcDraw);
window.addEventListener("orientationchange", function () { setTimeout(tcDraw, 120); });
if (window.ResizeObserver) new ResizeObserver(tcDraw).observe(TC.wrap);
_tcCharts.push({ set: proSet, draw: tcDraw });
}
_tcMake("tcWrap", "tcCanvas", "REV");
_tcMake("tcWrap2", "tcCanvas2", "MOM");
window._tcViewSet = function (kind) { _tcCharts.forEach(function (c) { c.set(kind); }); };
window.tcRedraw = function () { _tcCharts.forEach(function (c) { c.draw(); }); };
