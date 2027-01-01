// Scan logic synced 100% with public/index.html & index.html.
function _lsWorkerMain() {
var PRE = 900, LV = 1, MIN_MATURE_C1 = 10, bestSince = {}, rsig = "", lsess = -1;
function ssBounds(ssMin, sess) {
var w = ssMin > 0 ? ssMin : 1440, n = Math.max(1, Math.round(1440 / w)), ss = Math.round(86400 / n);
if (sess < 1 || sess > n) return { a: 0, b: 86401, n: n };
return { a: (sess - 1) * ss, b: sess === n ? 86401 : sess * ss + 1, n: n };
}
function matureOf(x) { return (+(x && x.c1) || 0) >= MIN_MATURE_C1 ? 0 : 1; }
function pctOf(x) { return +(x && x.pct) || 0; }
function scoreOf(x) { return (x && typeof x.sc === "number" && isFinite(x.sc)) ? x.sc : pctOf(x); }
function mrOf(x) { return (x && x.maxRed !== null && x.maxRed !== undefined && x.maxRed !== "" && typeof x.maxRed !== "boolean" && isFinite(Number(x.maxRed))) ? Number(x.maxRed) : 1e9; }
function hvOf(x) { return (x && x.hVal !== null && x.hVal !== undefined && x.hVal !== "" && typeof x.hVal !== "boolean" && isFinite(Number(x.hVal))) ? Number(x.hVal) : -1e9; }
function c2Of(x) { return x && x.type === "MOM" ? Math.max(0, (+x.c1 || 0) - (+x.c2 || 0)) : (+(x && x.c2) || 0); }
function firstOf(x) { return (x && (x.first || x.fs)) ? (x.first || x.fs) : Number.MAX_SAFE_INTEGER; }
function skey(x) { return x.pair + "|" + x.c + "|" + x.r + "|" + x.s1 + "|" + x.col + "|" + x.type + "|S" + (x.sess || 0); }
function wilsonLB(w, n) {
if (n <= 0) return 0;
var p = w / n, z = 1.645, z2 = z * z;
return Math.round(((p + z2 / (2 * n) - z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n)) / (1 + z2 / n)) * 10000) / 100;
}
function rankLim(a, b) {
return (matureOf(a) - matureOf(b)) || (mrOf(a) - mrOf(b)) || (hvOf(b) - hvOf(a)) || (scoreOf(b) - scoreOf(a)) || ((+b.c1 || 0) - (+a.c1 || 0)) || (c2Of(a) - c2Of(b)) || (firstOf(a) - firstOf(b)) || ((+a.c || 0) - (+b.c || 0)) || ((+a.r || 0) - (+b.r || 0)) || String(a.pair || "").localeCompare(String(b.pair || "")) || String(a.type || "").localeCompare(String(b.type || "")) || String(a.col || "").localeCompare(String(b.col || ""));
}
function rankHold(a, b) {
return rankLim(a, b);
}
function sinceOf(x) { var h = bestSince[skey(x)]; return h === undefined ? Number.MAX_SAFE_INTEGER : h; }
function rankPair(a, b) {
return (matureOf(a) - matureOf(b)) || (mrOf(a) - mrOf(b)) || (hvOf(b) - hvOf(a)) || (scoreOf(b) - scoreOf(a)) || ((+b.c1 || 0) - (+a.c1 || 0)) || (c2Of(a) - c2Of(b)) || (sinceOf(a) - sinceOf(b)) || rankLim(a, b);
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
var c, i, r, ci, p, prevP, pi, absPrev, pk, col, row, nc, ns, s, c1, c2, cc, fs, lv, fl, loopEnd, xArr, fArr, idx;
var rowColor = new Int8Array(maxC), rowStreak = new Int16Array(maxC), rowCol = new Int32Array(maxC);
var xG = new Int32Array((lvMax + 2) * maxC), xR = new Int32Array((lvMax + 2) * maxC);
var fG = new Float64Array((lvMax + 2) * maxC), fR = new Float64Array((lvMax + 2) * maxC);
var rkSize = (lvMax + 1) * maxC;
var gRevCur = new Int32Array(rkSize), gRevMax = new Int32Array(rkSize), gRevRec = new Int32Array(rkSize);
var gMomCur = new Int32Array(rkSize), gMomMax = new Int32Array(rkSize), gMomRec = new Int32Array(rkSize);
var rRevCur = new Int32Array(rkSize), rRevMax = new Int32Array(rkSize), rRevRec = new Int32Array(rkSize);
var rMomCur = new Int32Array(rkSize), rMomMax = new Int32Array(rkSize), rMomRec = new Int32Array(rkSize);
function recordRun(rc, sl, rw) {
var xA = rc === 1 ? xG : xR;
var rvC = rc === 1 ? gRevCur : rRevCur, rvM = rc === 1 ? gRevMax : rRevMax, rvH = rc === 1 ? gRevRec : rRevRec;
var mmC = rc === 1 ? gMomCur : rMomCur, mmM = rc === 1 ? gMomMax : rMomMax, mmH = rc === 1 ? gMomRec : rMomRec;
var qEnd = sl < lvMax + 1 ? sl : lvMax + 1, qi, ix, cv;
for (qi = 1; qi <= qEnd; qi++) {
ix = qi * maxC + rw;
xA[ix]++;
if (qi <= lvMax) {
if (sl >= qi + 1) {
cv = rvC[ix] + 1; rvC[ix] = cv;
if (cv > rvM[ix]) { rvM[ix] = cv; rvH[ix] = 0; }
cv = mmC[ix];
if (cv > 0) { if (cv === mmM[ix]) mmH[ix]++; mmC[ix] = 0; }
} else {
cv = rvC[ix];
if (cv > 0) { if (cv === rvM[ix]) rvH[ix]++; rvC[ix] = 0; }
cv = mmC[ix] + 1; mmC[ix] = cv;
if (cv > mmM[ix]) { mmM[ix] = cv; mmH[ix] = 0; }
}
}
}
}
function canBeat(cur, mr, hv, sc, loss) {
if (!cur) return true;
var mat = c1 >= MIN_MATURE_C1 ? 0 : 1, cmat = matureOf(cur);
if (mat !== cmat) return mat < cmat;
var cmr = mrOf(cur);
if (mr !== cmr) return mr < cmr;
var chv = hvOf(cur);
if (hv !== chv) return hv > chv;
var cp = scoreOf(cur);
if (sc !== cp) return sc > cp;
var cc1 = +cur.c1 || 0;
if (c1 !== cc1) return c1 > cc1;
var cl = c2Of(cur);
if (loss !== cl) return loss < cl;
return true;
}
function cons(type, pct, loss, sc, mr, hv) {
if (pct < minPct) return;
var k = type + "|" + cc, tb = pt[k], pb = hold.v, o;
if (!canBeat(tb, mr, hv, sc, loss) && !canBeat(pb, mr, hv, sc, loss)) return;
o = { pair: pair, c: c, r: r, s1: lv, s2: lv + 1, c1: c1, c2: c2, pct: pct, sc: sc, maxRed: mr, hVal: hv, col: cc, type: type, sess: sess, fs: fs };
if (!tb || rankHold(o, tb) < 0) pt[k] = o;
if (!pb || rankPair(o, pb) < 0) hold.v = o;
}
for (c = minC; c <= maxC; c++) {
if (oddSkip && (c % 2) && /^(R_|RDB)/.test(pair)) continue;
rowColor.fill(0, 0, c); rowStreak.fill(0, 0, c); rowCol.fill(-2, 0, c);
xG.fill(0); xR.fill(0); fG.fill(0); fR.fill(0);
gRevCur.fill(0); gRevMax.fill(0); gRevRec.fill(0);
gMomCur.fill(0); gMomMax.fill(0); gMomRec.fill(0);
rRevCur.fill(0); rRevMax.fill(0); rRevRec.fill(0);
rMomCur.fill(0); rMomMax.fill(0); rMomRec.fill(0);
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
recordRun(rowColor[row], rowStreak[row], row);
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
recordRun(rowColor[row], s, row);
}
for (r = 0; r < c; r++) {
if (r0Only && r !== 0) continue;
for (ci = 0; ci < 2; ci++) {
cc = ci === 0 ? "G" : "R";
xArr = ci === 0 ? xG : xR;
fArr = ci === 0 ? fG : fR;
for (lv = 1; lv <= lvMax; lv++) {
idx = lv * maxC + r;
c1 = xArr[idx];
if (c1 < 1) break;
if (c1 < minC1) continue;
c2 = xArr[(lv + 1) * maxC + r];
fs = fArr[idx] || 0;
var revPct = 100 - Math.round((c2 / c1) * 100);
var momPct = Math.round((c2 / c1) * 100);
var revSc = useWilson ? wilsonLB(Math.max(0, c1 - c2), c1) : revPct;
var momSc = useWilson ? wilsonLB(c2, c1) : momPct;
var revMr = (ci === 0 ? gRevMax : rRevMax)[idx];
var revHv = revMr === 0 ? c1 : (ci === 0 ? gRevRec : rRevRec)[idx];
var momMr = (ci === 0 ? gMomMax : rMomMax)[idx];
var momHv = momMr === 0 ? c1 : (ci === 0 ? gMomRec : rMomRec)[idx];
if (sigDir !== "MOM") cons("REV", revPct, c2, revSc, revMr, revHv);
if (sigDir !== "REV") cons("MOM", momPct, c1 > c2 ? c1 - c2 : 0, momSc, momMr, momHv);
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
var preLim = (typeof _preRollSec !== "undefined" && isFinite(+_preRollSec)) ? Math.max(0, Math.min(900, Math.round(+_preRollSec))) : 900;
var rr = _ssRow(sig.r, c, sig.sess), colCode = sig.col === "G" ? 1 : 2, color = 0, streak = 0, lastI = -1;
for (var i = rr; i <= lim; i += c) {
var p = prices[i], rel = i - SB.a, q = -1, nc, ns;
if (rel >= c) q = prices[i - c];
else if (c - rel <= preLim) q = i >= c ? prices[i - c] : _preRef(sig.pair, i - c);
if (q === -1) nc = ns = (p === -1 || rel < c || (typeof _phantomGreen !== "undefined" && !_phantomGreen)) ? 0 : 1;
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
function _lsRiskRank(a, b) {
var amMat = (+(a && a.c1) || 0) >= 10 ? 0 : 1;
var bmMat = (+(b && b.c1) || 0) >= 10 ? 0 : 1;
if (amMat !== bmMat) return amMat - bmMat;
var am = (a && a.maxRed !== null && a.maxRed !== undefined && a.maxRed !== "" && typeof a.maxRed !== "boolean" && isFinite(Number(a.maxRed))) ? Number(a.maxRed) : 1e9;
var bm = (b && b.maxRed !== null && b.maxRed !== undefined && b.maxRed !== "" && typeof b.maxRed !== "boolean" && isFinite(Number(b.maxRed))) ? Number(b.maxRed) : 1e9;
if (am !== bm) return am - bm;
var ah = (a && a.hVal !== null && a.hVal !== undefined && a.hVal !== "" && typeof a.hVal !== "boolean" && isFinite(Number(a.hVal))) ? Number(a.hVal) : -1e9;
var bh = (b && b.hVal !== null && b.hVal !== undefined && b.hVal !== "" && typeof b.hVal !== "boolean" && isFinite(Number(b.hVal))) ? Number(b.hVal) : -1e9;
if (ah !== bh) return bh - ah;
var pa = (a && typeof a.sc === "number" && isFinite(a.sc)) ? a.sc : (+(a && a.pct) || 0);
var pb = (b && typeof b.sc === "number" && isFinite(b.sc)) ? b.sc : (+(b && b.pct) || 0);
if (pa !== pb) return pb - pa;
var fa = (a && (a.first || a.fs)) ? (a.first || a.fs) : Number.MAX_SAFE_INTEGER;
var fb = (b && (b.first || b.fs)) ? (b.first || b.fs) : Number.MAX_SAFE_INTEGER;
return ((+(b && b.c1) || 0) - (+(a && a.c1) || 0)) || (_lsPbLoss(a) - _lsPbLoss(b)) || (fa - fb) || ((+(a && a.c) || 0) - (+(b && b.c) || 0)) || ((+(a && a.r) || 0) - (+(b && b.r) || 0)) || String((a && a.pair) || "").localeCompare(String((b && b.pair) || "")) || String((a && a.type) || "").localeCompare(String((b && b.type) || "")) || String((a && a.col) || "").localeCompare(String((b && b.col) || ""));
}
function _lsPbRank(a, b) {
return _lsRiskRank(a, b);
}
