// Scan logic copied unchanged from the UI. Patch together with public/index.html.
function _lsWorkerMain() {
var PRE = 900, LV = 1, bestSince = {}, rsig = "", lsess = -1;
function ssBounds(ssMin, sess) {
var w = ssMin > 0 ? ssMin : 1440, n = Math.max(1, Math.round(1440 / w)), ss = Math.round(86400 / n);
if (sess < 1 || sess > n) return { a: 0, b: 86401, n: n };
return { a: (sess - 1) * ss, b: sess === n ? 86401 : sess * ss + 1, n: n };
}
function pctOf(x) { return +(x && x.pct) || 0; }
function scoreOf(x) { return (x && typeof x.sc === "number") ? x.sc : pctOf(x); }
function c2Of(x) { return x.type === "MOM" ? Math.max(0, (+x.c1 || 0) - (+x.c2 || 0)) : (+x.c2 || 0); }
function firstOf(x) { return (x && (x.first || x.fs)) ? (x.first || x.fs) : Number.MAX_SAFE_INTEGER; }
function skey(x) { return x.pair + "|" + x.c + "|" + x.r + "|" + x.s1 + "|" + x.col + "|" + x.type + "|S" + (x.sess || 0); }
function wilsonLB(w, n) {
if (n <= 0) return 0;
var p = w / n, z = 1.645, z2 = z * z;
return Math.round(((p + z2 / (2 * n) - z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n)) / (1 + z2 / n)) * 10000) / 100;
}
function rankLim(a, b) {
return ((+b.c1 || 0) - (+a.c1 || 0)) || (c2Of(a) - c2Of(b)) || (scoreOf(b) - scoreOf(a)) || (firstOf(a) - firstOf(b)) || ((+a.c || 0) - (+b.c || 0)) || ((+a.r || 0) - (+b.r || 0)) || String(a.pair || "").localeCompare(String(b.pair || "")) || String(a.type || "").localeCompare(String(b.type || "")) || String(a.col || "").localeCompare(String(b.col || ""));
}
function rankHold(a, b) {
return ((+b.c1 || 0) - (+a.c1 || 0)) || (c2Of(a) - c2Of(b)) || (scoreOf(b) - scoreOf(a)) || (firstOf(a) - firstOf(b)) || rankLim(a, b);
}
function sinceOf(x) { var h = bestSince[skey(x)]; return h === undefined ? Number.MAX_SAFE_INTEGER : h; }
function rankPair(a, b) {
return ((+b.c1 || 0) - (+a.c1 || 0)) || (c2Of(a) - c2Of(b)) || (scoreOf(b) - scoreOf(a)) || (sinceOf(a) - sinceOf(b)) || rankLim(a, b);
}
function scanPair(pair, dayArr, dayOff, preArr, dayEpoch, minC, maxC, ssMin, sess, r0Only, pt, hold, opt) {
opt = opt || {};
var lvMax = Math.max(1, Math.min(5, Math.round(+opt.scanLv) || LV));
var minC1 = Math.max(1, Math.round(+opt.minC1) || 1);
var minPct = Math.max(0, Math.min(100, Math.round(+opt.minPct) || 0));
var sigDir = (opt.sigDir === "REV" || opt.sigDir === "MOM") ? opt.sigDir : "ALL";
var useWilson = opt.rankMode === "WILSON";
var pg = opt.phantomGreen !== false;
var oddSkip = opt.oddCycleSkip !== false;
var preLim = (opt.preRollSec !== undefined && opt.preRollSec !== null && isFinite(+opt.preRollSec)) ? Math.max(0, Math.min(PRE, Math.round(+opt.preRollSec))) : PRE;
var SB = ssBounds(ssMin, sess), len = SB.b - SB.a, dayEnd = dayOff + dayArr.length;
if (dayEnd <= SB.a) return;
var copyLen = Math.min(SB.b, dayEnd) - SB.a, baseOff = SB.a - dayOff, lastNe = copyLen - 1;
while (lastNe >= 0 && dayArr[baseOff + lastNe] === -1.0) lastNe--;
if (lastNe < 0) return;
var validLen = lastNe + 1, baseTs = dayEpoch + SB.a, preLen = preArr ? preArr.length : 0;
var c, i, r, ci, p, prevP, pi, absPrev, pk, col, row, nc, ns, s, c1, c2, cc, fs, lv, q, fl, loopEnd, xArr, fArr;
var rowColor = new Int8Array(maxC), rowStreak = new Int16Array(maxC), rowCol = new Int32Array(maxC);
var xG = new Int32Array((lvMax + 2) * maxC), xR = new Int32Array((lvMax + 2) * maxC);
var fG = new Float64Array((lvMax + 2) * maxC), fR = new Float64Array((lvMax + 2) * maxC);
function canBeat(cur, sc, loss) {
if (!cur) return true;
var cc1 = +cur.c1 || 0;
if (c1 !== cc1) return c1 > cc1;
var cl = cur.type === "MOM" ? Math.max(0, cc1 - (+cur.c2 || 0)) : (+cur.c2 || 0);
if (loss !== cl) return loss < cl;
var cp = scoreOf(cur);
return sc >= cp;
}
function cons(type, pct, loss, sc) {
if (pct < minPct) return;
var k = type + "|" + cc, tb = pt[k], pb = hold.v, o;
if (!canBeat(tb, sc, loss) && !canBeat(pb, sc, loss)) return;
o = { pair: pair, c: c, r: r, s1: lv, s2: lv + 1, c1: c1, c2: c2, pct: pct, sc: sc, col: cc, type: type, sess: sess, fs: fs };
if (!tb || rankHold(o, tb) < 0) pt[k] = o;
if (!pb || rankPair(o, pb) < 0) hold.v = o;
}
for (c = minC; c <= maxC; c++) {
if (oddSkip && (c % 2) && /^(R_|RDB)/.test(pair)) continue;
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
} else if (c - i <= preLim) {
absPrev = SB.a + i - c;
if (absPrev >= 0) {
if (absPrev >= dayOff && absPrev < dayEnd) prevP = dayArr[absPrev - dayOff];
} else if (preArr) {
pk = PRE + absPrev;
if (pk >= 0 && pk < preLen) prevP = preArr[pk];
}
}
if (prevP === -1.0) { nc = (p === -1.0 || i < c || !pg) ? 0 : 1; ns = nc; }
else if (p === -1.0) { nc = 0; ns = 0; }
else if (p > prevP) { nc = 1; ns = (rowCol[row] === col - 1 && rowColor[row] === 1 && rowStreak[row] > 0) ? rowStreak[row] + 1 : 1; }
else if (p < prevP) { nc = 2; ns = (rowCol[row] === col - 1 && rowColor[row] === 2 && rowStreak[row] > 0) ? rowStreak[row] + 1 : 1; }
else { nc = rowColor[row]; ns = 0; fl = true; }
if ((ns === 1 || fl) && rowStreak[row] > 0 && rowColor[row] !== 0 && rowCol[row] === col - 1) {
s = rowStreak[row];
for (q = 1; q <= lvMax + 1 && q <= s; q++) {
if (rowColor[row] === 1) xG[q * maxC + row]++; else xR[q * maxC + row]++;
}
}
if (ns >= 1 && ns <= lvMax + 1 && nc !== 0) {
if (nc === 1) { if (fG[ns * maxC + row] === 0) fG[ns * maxC + row] = baseTs + i; }
else if (fR[ns * maxC + row] === 0) fR[ns * maxC + row] = baseTs + i;
}
rowColor[row] = nc; rowStreak[row] = ns; rowCol[row] = col;
if (++row === c) { row = 0; col++; }
}
for (row = 0; row < c; row++) {
s = rowStreak[row];
if (s < 1 || rowColor[row] === 0) continue;
for (q = 1; q <= lvMax + 1 && q <= s; q++) {
if (rowColor[row] === 1) xG[q * maxC + row]++; else xR[q * maxC + row]++;
}
}
for (r = 0; r < c; r++) {
if (r0Only && r !== 0) continue;
for (ci = 0; ci < 2; ci++) {
cc = ci === 0 ? "G" : "R";
xArr = ci === 0 ? xG : xR;
fArr = ci === 0 ? fG : fR;
for (lv = 1; lv <= lvMax; lv++) {
c1 = xArr[lv * maxC + r];
if (c1 < 1) break;
if (c1 < minC1) continue;
c2 = xArr[(lv + 1) * maxC + r];
fs = fArr[lv * maxC + r] || 0;
var revPct = 100 - Math.round((c2 / c1) * 100);
var momPct = Math.round((c2 / c1) * 100);
var revSc = useWilson ? wilsonLB(Math.max(0, c1 - c2), c1) : revPct;
var momSc = useWilson ? wilsonLB(c2, c1) : momPct;
if (sigDir !== "MOM") cons("REV", revPct, c2, revSc);
if (sigDir !== "REV") cons("MOM", momPct, c1 > c2 ? c1 - c2 : 0, momSc);
}
}
}
}
}
self.onmessage = function (e) {
var m = e.data, t0 = Date.now(), now = m.nowS, ptAll = { REV: [], MOM: [] }, pbMap = [], pbNew = {}, pbList = [], all, cnt = { REV: 0, MOM: 0 }, used = {}, bx = [], i, k, kk, pr, o, x, pt, hold;
var opt = m.opt || {};
try {
if (!(m.minC >= 1) || !(m.maxC >= m.minC)) throw new Error("bad cycle range");
if (m.rsig !== rsig) { rsig = m.rsig; bestSince = {}; lsess = m.sess; }
else if (m.sess !== lsess) { lsess = m.sess; bestSince = {}; }
for (i = 0; i < m.pairs.length; i++) {
pr = m.pairs[i]; pt = {}; hold = { v: null };
scanPair(pr.pair, pr.day, pr.off || 0, pr.pre, m.dayEpoch, m.minC, m.maxC, m.ssMin, m.sess, m.r0Only, pt, hold, opt);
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
function _lsSess(nowS, ssMin) {
var w = ssMin > 0 ? ssMin : 1440, n = Math.max(1, Math.round(1440 / w)), ss = Math.round(86400 / n), ix = Math.floor((nowS % 86400) / ss);
return Math.max(1, Math.min(n, ix + 1));
}
function _champPlan(sig) {
var pd = allPairData[sig.pair]; if (!pd || !pd.prices.length) return null;
var SB = _ssBounds(sig.sess), prices = pd.prices, len = prices.length, c = sig.c, nowSec = Math.floor(Date.now() / 1000) - currentStartTsUtc;
var lim = Math.min(nowSec - 1, len - 1, SB.b - 1, 86399); if (lim < 0) return null;
var rr = _ssRow(sig.r, c, sig.sess), colCode = sig.col === "G" ? 1 : 2, color = 0, streak = 0, lastI = -1;
for (var i = rr; i <= lim; i += c) {
var p = prices[i], q = i >= c ? prices[i - c] : _preRef(sig.pair, i - c), nc, ns;
if (q === -1) nc = ns = (p === -1 || i - SB.a < c || (typeof _phantomGreen !== "undefined" && !_phantomGreen)) ? 0 : 1;
else if (p === -1) nc = ns = 0;
else if (p > q) { nc = 1; ns = (color === 1 && streak > 0) ? streak + 1 : 1; }
else if (p < q) { nc = 2; ns = (color === 2 && streak > 0) ? streak + 1 : 1; }
else { nc = color; ns = 0; }
color = nc; streak = ns; lastI = i;
}
var kind = "NONE", need = 0, idx = -1;
if (color === colCode && streak === sig.s1 && lastI >= 0) { kind = "FIRED"; idx = lastI; }
else if (!(color === colCode && streak > sig.s1)) {
need = Math.max(1, sig.s1 - (color === colCode ? streak : 0));
var iNext = lastI < 0 ? rr : lastI + c;
if (iNext + (need - 1) * c < Math.min(86400, SB.b)) { kind = "FUT"; idx = iNext + (need - 1) * c; }
}
return { kind: kind, need: need, idx: idx, missed: (kind === "NONE" && color === colCode && streak > sig.s1), nowSec: nowSec };
}
function _ssBounds(sess) {
var w = _ssMin > 0 ? _ssMin : 1440, n = Math.max(1, Math.round(1440 / w)), s = sess === undefined ? _ssSel : sess, ss = Math.round(86400 / n);
if (s < 1 || s > n) return { a: 0, b: 86401, n: n };
return { a: (s - 1) * ss, b: s === n ? 86401 : s * ss + 1, n: n };
}
function _ssRow(r, c, sess) {
var a = _ssBounds(sess).a;
return a + ((((r - ((currentStartTsUtc || 0) + a)) % c) + c) % c);
}
function _preArr(p) { return (_preRoll[p] && _preRoll[p].ts === currentStartTsUtc) ? _preRoll[p].a : null; }
function _preRef(p, k) { var a = _preArr(p); if (!a) return -1; var j = a.length + k; return (j >= 0 && j < a.length) ? a[j] : -1; }
function _brkBoxStart(x) {
if (!x) return null;
var be = x.boxEnd;
if (be === null || be === undefined || !isFinite(+be)) return null;
var c = +x.c || 0;
if (!(c > 0)) return null;
return currentStartTsUtc + (+be) - c;
}
function _isBuyDir(x) {
return !!x && ((x.type === "REV" && x.col === "R") || (x.type === "MOM" && x.col === "G"));
}
function _lsPbLoss(x) { return x.type === "MOM" ? Math.max(0, (+x.c1 || 0) - (+x.c2 || 0)) : (+x.c2 || 0); }
function _lsPbRank(a, b) {
var sa = (a.since === undefined || a.since === null) ? Number.MAX_SAFE_INTEGER : +a.since;
var sb = (b.since === undefined || b.since === null) ? Number.MAX_SAFE_INTEGER : +b.since;
var pa = typeof a.sc === "number" ? a.sc : (+a.pct || 0), pb = typeof b.sc === "number" ? b.sc : (+b.pct || 0);
return ((+b.c1 || 0) - (+a.c1 || 0)) || (_lsPbLoss(a) - _lsPbLoss(b)) || (pb - pa) || (sa - sb) || String(a.pair || "").localeCompare(String(b.pair || ""));
}
