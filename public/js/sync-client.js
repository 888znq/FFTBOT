// /state poller and binary delta/full /ticks-batch decoder.
var _bfSeqSeen = -1;
async function pollState() {
try {
var wantSlim = _staticPairs.length > 0 && _staticSchema.length > 0;
var r = await fetch(TICK_SERVER + (wantSlim ? "/state?slim=1" : "/state"), { cache: "no-store" });
if (!r.ok) return false;
var j = await r.json();
if (Array.isArray(j.pairs) && j.pairs.length) _staticPairs = j.pairs;
else if (_staticPairs.length) j.pairs = _staticPairs;
if (Array.isArray(j.settingsSchema) && j.settingsSchema.length) _staticSchema = j.settingsSchema;
else if (_staticSchema.length) j.settingsSchema = _staticSchema;
if (j.dayEpoch && j.dayEpoch !== currentStartTsUtc) {
currentStartTsUtc = j.dayEpoch;
_srvSeq = 0; _srvBoot = "";
initBuffers();
}
if (Array.isArray(j.pairs) && j.pairs.length) {
ALL_PAIRS = j.pairs;
ALL_PAIRS.forEach(function (p) {
if (!allPairData[p]) {
allPairData[p] = { prices: new Float64Array(86401).fill(-1.0) };
_preRoll[p] = { ts: currentStartTsUtc, a: new Float64Array(PRE_ROLL_SECS).fill(-1.0) };
_lmx[p] = 0; _srvFp[p] = 0; _pairVer[p] = 1;
}
});
}
if (window._drvInject) window._drvInject(j);
_lsPush(j);
_dropClosedSigs(j);
var bfChanged = false;
if (j.sync && typeof j.sync.backfillSeq === "number" && j.sync.backfillSeq !== _bfSeqSeen) {
if (_bfSeqSeen !== -1) { _bfNeedRescan = true; bfChanged = true; }
_bfSeqSeen = j.sync.backfillSeq;
}
srvState = j;
window._rxAt = Date.now();
_syncViewParams();
if (window._ucRender) window._ucRender();
renderTables();
if (window.tcRedraw) window.tcRedraw();
if (bfChanged) syncBatchTicks();
return true;
} catch (e) {
return false;
}
}
function _dropClosedSigs(j) {
var cp = (j && j.sync && j.sync.closedPairs) || null;
if (!cp || !j.scan) return;
var keep = function (x) { return !(x && cp[x.pair]); };
if (Array.isArray(j.scan.pairBest)) j.scan.pairBest = j.scan.pairBest.filter(keep);
if (Array.isArray(j.scan.boxSigs)) j.scan.boxSigs = j.scan.boxSigs.filter(keep);
}
function _applyBatchDelta(ab) {
if (ab.byteLength < 8) return false;
var dv = new DataView(ab), magic = dv.getUint32(0, true), count = dv.getUint32(4, true);
if (magic !== 0x57534244 || ab.byteLength < 8 + count * 16) return false;
var changed = false, touched = {}, k, off, pi, idx, val, p, pd, pr, pSlot;
for (k = 0; k < count; k++) {
off = 8 + k * 16;
pi = dv.getInt32(off, true);
idx = dv.getInt32(off + 4, true);
val = dv.getFloat64(off + 8, true);
p = ALL_PAIRS[pi];
if (!p || !allPairData[p] || val === -1) continue;
pd = allPairData[p];
if (idx >= 0 && idx < pd.prices.length) {
if (pd.prices[idx] !== val) { pd.prices[idx] = val; changed = true; touched[p] = 1; }
if (idx > _lmx[p]) _lmx[p] = idx;
} else if (idx >= -PRE_ROLL_SECS && idx < 0) {
pr = _preArr(p);
if (!pr) { _preRoll[p] = { ts: currentStartTsUtc, a: new Float64Array(PRE_ROLL_SECS).fill(-1.0) }; pr = _preRoll[p].a; }
pSlot = PRE_ROLL_SECS + idx;
if (pr[pSlot] !== val) { pr[pSlot] = val; changed = true; touched[p] = 1; }
}
}
for (p in touched) _pairVer[p] = (_pairVer[p] || 0) + 1;
return changed;
}
function _applyBatchFull(ab) {
if (ab.byteLength < 8) return false;
var dv = new DataView(ab), magic = dv.getUint32(0, true), nItems = dv.getUint32(4, true);
if (magic !== 0x57534246) return false;
var seen = {}, off = 8, k, pi, pLen, dLen, p, pd, pre, dayView, nowMs = Date.now();
for (k = 0; k < nItems; k++) {
if (off + 16 > ab.byteLength) break;
pi = dv.getUint32(off, true);
pLen = dv.getUint32(off + 4, true);
dLen = dv.getUint32(off + 8, true);
off += 16;
p = ALL_PAIRS[pi];
if (p && allPairData[p]) {
seen[p] = 1;
pd = allPairData[p];
if (pLen > 0) {
pre = new Float64Array(PRE_ROLL_SECS).fill(-1.0);
pre.set(new Float64Array(ab, off, Math.min(pLen, PRE_ROLL_SECS)), 0);
_preRoll[p] = { ts: currentStartTsUtc, a: pre };
} else {
_preRoll[p] = { ts: currentStartTsUtc, a: new Float64Array(PRE_ROLL_SECS).fill(-1.0) };
}
if (dLen > 0) {
dayView = new Float64Array(ab, off + pLen * 8, Math.min(dLen, pd.prices.length));
pd.prices.set(dayView, 0);
if (dayView.length < pd.prices.length) pd.prices.fill(-1.0, dayView.length);
_lmx[p] = dayView.length - 1;
} else {
pd.prices.fill(-1.0);
_lmx[p] = 0;
}
_pairVer[p] = (_pairVer[p] || 0) + 1;
}
off += (pLen + dLen) * 8;
}
for (k = 0; k < ALL_PAIRS.length; k++) {
p = ALL_PAIRS[k];
if (!seen[p] && allPairData[p]) {
allPairData[p].prices.fill(-1.0);
_preRoll[p] = { ts: currentStartTsUtc, a: new Float64Array(PRE_ROLL_SECS).fill(-1.0) };
_lmx[p] = 0;
_pairVer[p] = (_pairVer[p] || 0) + 1;
}
_srvFp[p] = nowMs;
}
return true;
}
async function syncBatchTicks() {
if (_srvBatchBusy || !ALL_PAIRS.length) return;
_srvBatchBusy = true;
try {
var url = TICK_SERVER + "/ticks-batch?day=" + currentStartTsUtc + "&since=" + _srvSeq + "&boot=" + encodeURIComponent(_srvBoot);
var r = await fetch(url, { cache: "no-store" });
if (!r.ok && r.status !== 204) return;
var rDay = Number(r.headers.get("X-Day-Epoch") || 0);
var rSeq = Number(r.headers.get("X-Tick-Seq") || 0);
var rMode = String(r.headers.get("X-Batch-Mode") || "");
var rBoot = String(r.headers.get("X-Boot-Id") || "");
if (rDay && rDay !== currentStartTsUtc) {
currentStartTsUtc = rDay;
_srvSeq = 0; _srvBoot = "";
initBuffers();
if (rMode !== "full") return;
}
if (r.status === 204 || rMode === "none") {
if (Number.isFinite(rSeq)) _srvSeq = rSeq;
if (rBoot) _srvBoot = rBoot;
if (_bfNeedRescan) { _bfNeedRescan = false; _ls.nextAt = 0; _lsTick(); }
return;
}
var ab = await r.arrayBuffer();
var changed = rMode === "delta" ? _applyBatchDelta(ab) : (rMode === "full" ? _applyBatchFull(ab) : false);
if (Number.isFinite(rSeq)) _srvSeq = rSeq;
if (rBoot) _srvBoot = rBoot;
if (_bfNeedRescan) { _bfNeedRescan = false; _ls.nextAt = 0; _lsTick(); }
if (changed && window.tcRedraw) window.tcRedraw();
} catch (e) {} finally {
_srvBatchBusy = false;
}
}
async function syncPair(pair) {
if (!pair || !allPairData[pair]) return;
await syncBatchTicks();
}
function syncActiveChartPairs() {
syncBatchTicks();
}
