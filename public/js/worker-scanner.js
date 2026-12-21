// Web Worker pool scanner (_lsWorkerMain), chunk merge, ranking, and 1s scan loop.
function _lsWorkerMain() {
var PRE = 900, LV = 6, bestSince = {}, rsig = "", lsess = -1;
function ssBounds(ssMin, sess) {
var w = ssMin > 0 ? ssMin : 1440, n = Math.max(1, Math.round(1440 / w)), ss = Math.round(86400 / n);
if (sess < 1 || sess > n) return { a: 0, b: 86401, n: n };
return { a: (sess - 1) * ss, b: sess === n ? 86401 : sess * ss + 1, n: n };
}
function pctOf(x) { return +(x && x.pct) || 0; }
function c2Of(x) { return x.type === "MOM" ? Math.max(0, (+x.c1 || 0) - (+x.c2 || 0)) : (+x.c2 || 0); }
function firstOf(x) { return (x && (x.first || x.fs)) ? (x.first || x.fs) : Number.MAX_SAFE_INTEGER; }
function skey(x) { return x.pair + "|" + x.c + "|" + x.r + "|" + x.s1 + "|" + x.col + "|" + x.type + "|S" + (x.sess || 0); }
function rankLim(a, b) {
return (pctOf(b) - pctOf(a)) || ((+b.c1 || 0) - (+a.c1 || 0)) || (c2Of(a) - c2Of(b)) || (firstOf(a) - firstOf(b)) || ((+a.c || 0) - (+b.c || 0)) || ((+a.r || 0) - (+b.r || 0)) || String(a.pair || "").localeCompare(String(b.pair || "")) || String(a.type || "").localeCompare(String(b.type || "")) || String(a.col || "").localeCompare(String(b.col || ""));
}
function rankHold(a, b) {
return (pctOf(b) - pctOf(a)) || ((+b.c1 || 0) - (+a.c1 || 0)) || (c2Of(a) - c2Of(b)) || (firstOf(a) - firstOf(b)) || rankLim(a, b);
}
function sinceOf(x) { var h = bestSince[skey(x)]; return h === undefined ? Number.MAX_SAFE_INTEGER : h; }
function rankPair(a, b) {
return (pctOf(b) - pctOf(a)) || ((+b.c1 || 0) - (+a.c1 || 0)) || (c2Of(a) - c2Of(b)) || (sinceOf(a) - sinceOf(b)) || rankLim(a, b);
}
function scanPair(pair, dayArr, dayOff, preArr, dayEpoch, minC, maxC, ssMin, sess, r0Only, pt, hold) {
var SB = ssBounds(ssMin, sess), len = SB.b - SB.a, dayEnd = dayOff + dayArr.length;
if (dayEnd <= SB.a) return;
var copyLen = Math.min(SB.b, dayEnd) - SB.a, baseOff = SB.a - dayOff, lastNe = copyLen - 1;
while (lastNe >= 0 && dayArr[baseOff + lastNe] === -1.0) lastNe--;
if (lastNe < 0) return;
var validLen = lastNe + 1, baseTs = dayEpoch + SB.a, preLen = preArr ? preArr.length : 0;
var c, i, r, ci, p, prevP, pi, absPrev, pk, col, row, nc, ns, s, c1, c2, cc, fs, lv, q, fl, loopEnd, xArr, fArr;
var rowColor = new Int8Array(maxC), rowStreak = new Int16Array(maxC), rowCol = new Int32Array(maxC);
var xG = new Int32Array((LV + 2) * maxC), xR = new Int32Array((LV + 2) * maxC);
var fG = new Float64Array((LV + 2) * maxC), fR = new Float64Array((LV + 2) * maxC);
function canBeat(cur, pct, loss) {
if (!cur) return true;
var cp = +cur.pct || 0;
if (pct !== cp) return pct > cp;
var cc1 = +cur.c1 || 0;
if (c1 !== cc1) return c1 > cc1;
var cl = cur.type === "MOM" ? Math.max(0, cc1 - (+cur.c2 || 0)) : (+cur.c2 || 0);
return loss <= cl;
}
function cons(type, pct, loss) {
var k = type + "|" + cc, tb = pt[k], pb = hold.v, o;
if (!canBeat(tb, pct, loss) && !canBeat(pb, pct, loss)) return;
o = { pair: pair, c: c, r: r, s1: lv, s2: lv + 1, c1: c1, c2: c2, pct: pct, col: cc, type: type, sess: sess, fs: fs };
if (!tb || rankHold(o, tb) < 0) pt[k] = o;
if (!pb || rankPair(o, pb) < 0) hold.v = o;
}
for (c = minC; c <= maxC; c++) {
if (c % 2 && /^(R_|RDB)/.test(pair)) continue;
rowColor.fill(0, 0, c); rowStreak.fill(0, 0, c); rowCol.fill(-2, 0, c);
xG.fill(0); xR.fill(0); fG.fill(0); fR.fill(0);
row = baseTs % c; col = Math.floor(baseTs / c);
loopEnd = validLen + c;
if (loopEnd > len) loopEnd = len;
for (i = 0; i < loopEnd; i++) {
p = i < validLen ? dayArr[baseOff + i] : -1.0; prevP = -1.0; fl = false;
if (i >= c) {
pi = i - c;
if (pi < validLen) prevP = dayArr[baseOff + pi];
} else if (c - i <= PRE) {
absPrev = SB.a + i - c;
if (absPrev >= 0) {
if (absPrev >= dayOff && absPrev < dayEnd) prevP = dayArr[absPrev - dayOff];
} else if (preArr) {
pk = PRE + absPrev;
if (pk >= 0 && pk < preLen) prevP = preArr[pk];
}
}
if (prevP === -1.0) { nc = (p === -1.0 || i < c) ? 0 : 1; ns = nc; }
else if (p === -1.0) { nc = 0; ns = 0; }
else if (p > prevP) { nc = 1; ns = (rowCol[row] === col - 1 && rowColor[row] === 1 && rowStreak[row] > 0) ? rowStreak[row] + 1 : 1; }
else if (p < prevP) { nc = 2; ns = (rowCol[row] === col - 1 && rowColor[row] === 2 && rowStreak[row] > 0) ? rowStreak[row] + 1 : 1; }
else { nc = rowColor[row]; ns = 0; fl = true; }
if ((ns === 1 || fl) && rowStreak[row] > 0 && rowColor[row] !== 0 && rowCol[row] === col - 1) {
s = rowStreak[row];
for (q = 1; q <= LV + 1 && q <= s; q++) {
if (rowColor[row] === 1) xG[q * maxC + row]++; else xR[q * maxC + row]++;
}
}
if (ns >= 1 && ns <= LV + 1 && nc !== 0) {
if (nc === 1) { if (fG[ns * maxC + row] === 0) fG[ns * maxC + row] = baseTs + i; }
else if (fR[ns * maxC + row] === 0) fR[ns * maxC + row] = baseTs + i;
}
rowColor[row] = nc; rowStreak[row] = ns; rowCol[row] = col;
if (++row === c) { row = 0; col++; }
}
for (row = 0; row < c; row++) {
s = rowStreak[row];
if (s < 1 || rowColor[row] === 0) continue;
for (q = 1; q <= LV + 1 && q <= s; q++) {
if (rowColor[row] === 1) xG[q * maxC + row]++; else xR[q * maxC + row]++;
}
}
for (r = 0; r < c; r++) {
if (r0Only && r !== 0) continue;
for (ci = 0; ci < 2; ci++) {
cc = ci === 0 ? "G" : "R";
xArr = ci === 0 ? xG : xR;
fArr = ci === 0 ? fG : fR;
for (lv = 1; lv <= LV; lv++) {
c1 = xArr[lv * maxC + r];
if (c1 < 1) break;
c2 = xArr[(lv + 1) * maxC + r];
fs = fArr[lv * maxC + r] || 0;
cons("REV", 100 - Math.round((c2 / c1) * 100), c2);
cons("MOM", Math.round((c2 / c1) * 100), c1 > c2 ? c1 - c2 : 0);
}
}
}
}
}
self.onmessage = function (e) {
var m = e.data, t0 = Date.now(), now = m.nowS, ptAll = { REV: [], MOM: [] }, pbMap = [], pbNew = {}, pbList = [], all, cnt = { REV: 0, MOM: 0 }, used = {}, bx = [], i, k, kk, pr, o, x, pt, hold;
try {
if (!(m.minC >= 1) || !(m.maxC >= m.minC)) throw new Error("bad cycle range");
if (m.rsig !== rsig) { rsig = m.rsig; bestSince = {}; lsess = m.sess; }
else if (m.sess !== lsess) { lsess = m.sess; bestSince = {}; }
for (i = 0; i < m.pairs.length; i++) {
pr = m.pairs[i]; pt = {}; hold = { v: null };
scanPair(pr.pair, pr.day, pr.off || 0, pr.pre, m.dayEpoch, m.minC, m.maxC, m.ssMin, m.sess, m.r0Only, pt, hold);
for (k in pt) { o = pt[k]; ptAll[o.type].push(Object.assign({}, o, { first: o.fs || now })); }
if (hold.v) pbMap.push(hold.v);
}
for (i = 0; i < pbMap.length; i++) {
x = pbMap[i]; kk = skey(x); pbNew[kk] = 1;
if (bestSince[kk] === undefined) bestSince[kk] = now;
pbList.push(Object.assign({}, x, { first: x.fs || now, since: bestSince[kk], locked: true }));
}
Object.keys(bestSince).forEach(function (bk) { if (!pbNew[bk]) delete bestSince[bk]; });
pbList.sort(rankPair);
all = ptAll.REV.concat(ptAll.MOM).sort(rankHold);
for (i = 0; i < all.length; i++) {
x = all[i];
if (!x || !x.pair || used[x.pair]) continue;
used[x.pair] = 1; cnt[x.type]++; bx.push(x);
}
self.postMessage({ id: m.id, ok: true, dayEpoch: m.dayEpoch, sess: m.sess, rsig: m.rsig, scanned: m.pairs.length, ms: Date.now() - t0, pairBest: pbList, best: bx, cand: all });
} catch (err) {
self.postMessage({ id: m.id, ok: false, err: String(err && err.message ? err.message : err) });
}
};
}
var _ls = { ws: [], url: "", asg: {}, parts: null, left: 0, pending: false, id: 0, t0: 0, res: null, ms: 0, nextAt: 0, rsig: "", sess: -1, bf: -2, waitAt: 0, req: null };
function _lsSess(nowS, ssMin) {
var w = ssMin > 0 ? ssMin : 1440, n = Math.max(1, Math.round(1440 / w)), ss = Math.round(86400 / n), ix = Math.floor((nowS % 86400) / ss);
return Math.max(1, Math.min(n, ix + 1));
}
function _lsRsig(sc, day) {
return [+sc.minC || 0, +sc.maxC || 0, +sc.ssMin || 0, sc.r0Only ? 1 : 0, day].join("|");
}
function _lsCores() {
var hc = 0;
try { hc = +navigator.hardwareConcurrency || 0; } catch (e) {}
return Math.max(1, (hc || 2) - 1);
}
function _lsKill() {
for (var i = 0; i < _ls.ws.length; i++) {
try { _ls.ws[i].terminate(); } catch (e) {}
}
_ls.ws = [];
_ls.asg = {};
}
function _lsOnErr() {
_lsKill();
_ls.parts = null;
_ls.pending = false;
_ls.nextAt = Date.now() + 5000;
}
function _lsPool(n) {
n = Math.max(1, Math.min(_lsCores(), n || 1));
if (!_ls.url) {
try { _ls.url = URL.createObjectURL(new Blob(["(" + _lsWorkerMain.toString() + ")();"], { type: "text/javascript" })); } catch (e) { return _ls.ws; }
}
while (_ls.ws.length < n) {
try {
var w = new Worker(_ls.url);
w.onmessage = _lsPart;
w.onerror = _lsOnErr;
_ls.ws.push(w);
} catch (e) { break; }
}
return _ls.ws;
}
function _lsPart(e) {
var m = e.data || {}, ps = _ls.parts;
if (!ps || !_ls.pending || m.id !== _ls.id) return;
if (!m.ok) { _ls.parts = null; _lsOnMsg({ data: m }); return; }
ps.push(m);
if (ps.length < _ls.left) return;
_ls.parts = null;
_lsOnMsg({ data: _lsMerge(ps) });
}
function _lsPbLoss(x) { return x.type === "MOM" ? Math.max(0, (+x.c1 || 0) - (+x.c2 || 0)) : (+x.c2 || 0); }
function _lsHoldRank(a, b) {
var fa = (a.first || a.fs) || Number.MAX_SAFE_INTEGER, fb = (b.first || b.fs) || Number.MAX_SAFE_INTEGER;
return ((+b.pct || 0) - (+a.pct || 0)) || ((+b.c1 || 0) - (+a.c1 || 0)) || (_lsPbLoss(a) - _lsPbLoss(b)) || (fa - fb) || ((+a.c || 0) - (+b.c || 0)) || ((+a.r || 0) - (+b.r || 0)) || String(a.pair || "").localeCompare(String(b.pair || "")) || String(a.type || "").localeCompare(String(b.type || "")) || String(a.col || "").localeCompare(String(b.col || ""));
}
function _lsMerge(ps) {
var pbMap = {}, pb = [], cd = [], bx = [], used = {}, cnt = {}, sc = 0, i, j, q, a1, a2, x, cur;
for (i = 0; i < ps.length; i++) {
q = ps[i]; a1 = q.pairBest || []; a2 = q.cand || [];
for (j = 0; j < a1.length; j++) {
x = a1[j];
if (!x || !x.pair) continue;
cur = pbMap[x.pair];
if (!cur || _lsPbRank(x, cur) < 0) pbMap[x.pair] = x;
}
for (j = 0; j < a2.length; j++) cd.push(a2[j]);
sc += +q.scanned || 0;
}
for (x in pbMap) pb.push(pbMap[x]);
pb.sort(_lsPbRank);
cd.sort(_lsHoldRank);
for (i = 0; i < cd.length; i++) {
x = cd[i];
if (!x || !x.pair || used[x.pair]) continue;
used[x.pair] = 1; cnt[x.type] = (cnt[x.type] || 0) + 1; bx.push(x);
}
return { id: ps[0].id, ok: true, dayEpoch: ps[0].dayEpoch, sess: ps[0].sess, rsig: ps[0].rsig, scanned: sc, ms: Date.now() - _ls.t0, pairBest: pb, best: bx };
}
function _lsPbRank(a, b) {
var sa = (a.since === undefined || a.since === null) ? Number.MAX_SAFE_INTEGER : +a.since;
var sb = (b.since === undefined || b.since === null) ? Number.MAX_SAFE_INTEGER : +b.since;
return ((+b.pct || 0) - (+a.pct || 0)) || ((+b.c1 || 0) - (+a.c1 || 0)) || (_lsPbLoss(a) - _lsPbLoss(b)) || (sa - sb) || String(a.pair || "").localeCompare(String(b.pair || ""));
}
function _payOk(x) {
var q = window._pay ? window._pay[x.pair] : null;
return !(q && q.low && q.type === (_isBuyDir(x) ? "CALL" : "PUT"));
}
function _lsPush(j) {
if (!j || !j.scan) return;
var sc0 = j.scan, nowS = Math.floor(Date.now() / 1000), r = _ls.res, pb = [], bx = [];
var ageOf = function (x, extra) {
var pl = null, pkV = null, etaV = null, blV = null, beV = null, msV = false, cV = +x.c || 0;
try { pl = (x && x.pair && cV > 0) ? _champPlan(x) : null; } catch (ePl) { pl = null; }
if (pl && pl.kind === "FIRED") { pkV = "FIRED"; beV = pl.idx + cV; blV = Math.max(0, beV - pl.nowSec); }
else if (pl && pl.kind === "FUT") { pkV = "FUT"; etaV = Math.max(0, pl.idx - pl.nowSec); }
else if (pl) { pkV = "NONE"; msV = !!pl.missed; }
return Object.assign({}, x, { age: Math.max(0, nowS - (x.first || nowS)), eta: etaV, pk: pkV, boxLeft: blV, boxEnd: beV, miss: msV }, extra || {});
};
if (r && r.dayEpoch === currentStartTsUtc && r.rsig === _lsRsig(sc0, currentStartTsUtc)) {
var srvByPair = {}, srvList = window._srvLocks, si, sl;
if (Array.isArray(srvList) && srvList.length && Date.now() - (window._srvLocksAt || 0) < 5000) {
for (si = 0; si < srvList.length; si++) {
sl = srvList[si];
if (!sl || !sl.pair) continue;
if (+sl.sess !== +r.sess || +sl.c < +sc0.minC || +sl.c > +sc0.maxC || (sc0.r0Only && +sl.r !== 0)) continue;
srvByPair[sl.pair] = sl;
}
}
pb = (r.pairBest || []).map(function (x) {
var sv = x && x.pair ? srvByPair[x.pair] : null;
return ageOf(sv ? Object.assign({}, x, sv, { locked: true }) : x, { locked: true });
}).filter(_payOk).sort(_lsPbRank);
bx = (r.best || []).map(function (x) { return ageOf(x, { view: true, locked: true }); }).filter(_payOk);
}
var held = [], heldPair = {}, slotMap = window._srvSlots;
if (slotMap && Date.now() - (window._srvSlotsAt || 0) < 5000) {
["REV", "MOM"].forEach(function (t) {
var s = slotMap[t];
if (!s || !s.pair || +s.c < +sc0.minC || +s.c > +sc0.maxC || (sc0.r0Only && +s.r !== 0) || +s.sess !== _lsSess(nowS, +sc0.ssMin)) return;
heldPair[s.pair] = 1;
held.push(ageOf(s, { locked: true, slot: t }));
});
}
held.sort(_lsPbRank);
pb = held.concat(pb.filter(function (x) { return !heldPair[x.pair]; }));
Object.assign(sc0, {
pairBest: pb,
boxSigs: bx,
scannedPairs: r ? (+r.scanned || 0) : 0,
pending: !!_ls.pending,
countdownSec: Math.max(0, Math.ceil((_ls.nextAt - Date.now()) / 1000)),
lastDurationMs: _ls.ms || 0,
ssSel: _lsSess(nowS, +sc0.ssMin)
});
}
function _lsOnMsg(e) {
var m = e.data || {}, rq = _ls.req || {}, sc = srvState.scan || {};
_ls.pending = false;
if (!m.ok) { _ls.nextAt = Date.now() + 5000; return; }
if (m.dayEpoch !== currentStartTsUtc) { _ls.nextAt = 0; return; }
_ls.res = m; _ls.rsig = m.rsig; _ls.sess = m.sess; _ls.bf = rq.bf; _ls.ms = m.ms;
_ls.nextAt = Date.now() + Math.max(5, +sc.scanInt || 30) * 1000;
_lsPush(srvState);
_dropClosedSigs(srvState);
renderTables();
if (window.tcRedraw) window.tcRedraw();
}
function _lsRun() {
var sc = srvState.scan || {}, ws, nw, cl = (srvState.sync && srvState.sync.closedPairs) || {}, rdy = srvState.readyPairs || [];
var nowS = Math.floor(Date.now() / 1000), nIdx = Math.min(86400, nowS - currentStartTsUtc + 1), use = [], grp = [], trs = [], cnt = [], miss = 0, i, k, p, d, pre, pr, wi, rid;
if (_ls.pending || nIdx < 1) return;
for (i = 0; i < rdy.length; i++) {
p = rdy[i];
if (cl[p] || !allPairData[p]) continue;
if (!_srvFp[p]) { miss++; continue; }
use.push(p);
}
if (!use.length) return;
if (miss > 0) {
if (!_ls.waitAt) _ls.waitAt = Date.now();
if (Date.now() - _ls.waitAt < 20000) return;
}
ws = _lsPool(use.length);
nw = ws.length;
if (!nw) return;
var ssMinVal = +sc.ssMin, sessVal = _lsSess(nowS, ssMinVal);
var sbW = ssMinVal > 0 ? ssMinVal : 1440, sbN = Math.max(1, Math.round(1440 / sbW)), sbS = Math.round(86400 / sbN);
var sbA = (sessVal < 1 || sessVal > sbN) ? 0 : (sessVal - 1) * sbS;
var sbB = (sessVal < 1 || sessVal > sbN || sessVal === sbN) ? 86401 : sessVal * sbS + 1;
var sliceStart = Math.max(0, sbA - PRE_ROLL_SECS), sliceEnd = Math.min(nIdx, sbB), needPre = sbA < PRE_ROLL_SECS;
for (wi = 0; wi < nw; wi++) { cnt[wi] = 0; grp[wi] = []; trs[wi] = []; }
for (i = 0; i < use.length; i++) {
wi = _ls.asg[use[i]];
if (wi !== undefined && wi < nw) cnt[wi]++;
}
for (i = 0; i < use.length; i++) {
p = use[i];
wi = _ls.asg[p];
if (wi === undefined || wi >= nw) {
wi = 0;
for (k = 1; k < nw; k++) { if (cnt[k] < cnt[wi]) wi = k; }
_ls.asg[p] = wi;
cnt[wi]++;
}
d = sliceEnd > sliceStart ? allPairData[p].prices.slice(sliceStart, sliceEnd) : new Float64Array(0);
pre = needPre ? _preArr(p) : null;
pr = pre ? pre.slice() : null;
grp[wi].push({ pair: p, day: d, off: sliceStart, pre: pr });
trs[wi].push(d.buffer);
if (pr) trs[wi].push(pr.buffer);
}
_ls.waitAt = 0;
_ls.pending = true;
_ls.t0 = Date.now();
_ls.req = { rsig: _lsRsig(sc, currentStartTsUtc), sess: sessVal, bf: (srvState.sync && typeof srvState.sync.backfillSeq === "number") ? srvState.sync.backfillSeq : -1 };
rid = ++_ls.id;
_ls.parts = [];
_ls.left = 0;
for (wi = 0; wi < nw; wi++) { if (grp[wi].length) _ls.left++; }
try {
for (wi = 0; wi < nw; wi++) {
if (!grp[wi].length) continue;
ws[wi].postMessage({ id: rid, pairs: grp[wi], dayEpoch: currentStartTsUtc, minC: +sc.minC, maxC: +sc.maxC, ssMin: +sc.ssMin, sess: _ls.req.sess, r0Only: !!sc.r0Only, rsig: _ls.req.rsig, nowS: nowS }, trs[wi]);
}
} catch (e) { _lsKill(); _ls.parts = null; _ls.pending = false; _ls.nextAt = Date.now() + 5000; }
}
function _lsTick() {
var sc = srvState.scan || {}, nowS, rs, ss, bf;
if (_ls.pending) {
if (Date.now() - _ls.t0 > 240000) { _lsKill(); _ls.parts = null; _ls.pending = false; }
return;
}
if (!(+sc.minC > 0)) return;
nowS = Math.floor(Date.now() / 1000);
rs = _lsRsig(sc, currentStartTsUtc);
ss = _lsSess(nowS, +sc.ssMin);
bf = (srvState.sync && typeof srvState.sync.backfillSeq === "number") ? srvState.sync.backfillSeq : -1;
if (_ls.res && _ls.rsig !== rs) _ls.res = null;
if (!_ls.res || rs !== _ls.rsig || ss !== _ls.sess || bf !== _ls.bf || Date.now() >= _ls.nextAt) _lsRun();
}
setInterval(_lsTick, 1000);
