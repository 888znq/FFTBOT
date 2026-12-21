// Signal table builder, broker bridge (_brk*), champion plan, age refresher, and settings field helpers.
function _blankRowsHtml(n) {
var bh = "";
for (var i = 0; i < n; i++) {
bh += '<tr class="blankRow"><td style="width:34%;"></td><td style="width:9%;"></td><td style="width:9%;"></td><td style="width:15%;"></td><td style="width:11%;"></td><td style="width:11%;"></td><td style="width:11%;"></td></tr>';
}
return bh;
}
function buildRowsHtml(list, selSig) {
var sc0 = srvState.scan || {};
var totalSlots = (typeof ALL_PAIRS !== "undefined" && ALL_PAIRS.length) ? ALL_PAIRS.length : 29, rowSlots = 8;
if (!list || !list.length) {
var bf = srvState.backfill;
var rdy = srvState.readyPairs || [];
var msg = (bf && bf.active && rdy.length < totalSlots)
? ("BACKFILL " + bf.pct + "% (" + rdy.length + "/" + totalSlots + ") ...")
: ((+sc0.scannedPairs || 0) > 0 ? "NO SIGNAL FOUND" : "WAITING FOR SCAN...");
return '<tr><td colspan="7" style="text-align:center;padding:0;">' + msg + '</td></tr>' + _blankRowsHtml(rowSlots - 1);
}
var selKey = selSig ? _sigKey(selSig) : "";
return list.map(function (d) {
var k = _sigKey(d);
window._wpTmrMap[k] = d;
var isSel = !!(selKey && k === selKey);
var rowBuy = _isBuyDir(d);
var q = window._pay ? window._pay[d.pair] : null;
var payHtml = (q && q.pct !== null && q.type === (rowBuy ? "CALL" : "PUT")) ? ' <span style="font-size:11px;font-weight:600;opacity:.85;">' + q.pct + '%</span>' : "";
if (d.slot) payHtml = " \uD83D\uDD12" + payHtml;
return '<tr class="' + (rowBuy ? "row-green" : "row-red") + ' highlight-gem" data-k="' + k + '" data-sel="' + (isSel ? "1" : "0") + '" data-locked="' + (d.locked ? "1" : "0") + '">' +
'<td style="width:34%;text-align:left;padding-left:8px;white-space:nowrap;"><div style="display:flex;align-items:center;justify-content:space-between;gap:6px;"><div style="line-height:12px;white-space:nowrap;">' + _esc(getPairDisplayName(d.pair)) + payHtml + '</div><b class="ageT" style="font-size:11px;line-height:14px;font-weight:600;padding-right:4px;white-space:nowrap;" data-age="' + (+d.age || 0) + '">' + _fmtAge(d.age) + '</b></div></td>' +
'<td style="width:9%;text-align:center;">C' + d.c + '</td>' +
'<td style="width:9%;text-align:center;">R' + d.r + '</td>' +
'<td style="width:15%;text-align:center;">X' + d.s1 + '-X' + d.s2 + '</td>' +
'<td style="width:11%;text-align:center;">' + d.c1 + '</td>' +
'<td style="width:11%;text-align:center;">' + d.c2 + '</td>' +
'<td style="width:11%;text-align:center;">' + d.pct + '%</td></tr>';
}).join("") + _blankRowsHtml(Math.max(0, rowSlots - list.length));
}
function _sigEta(x) {
if (!x || x.eta === null || x.eta === undefined) return null;
var e = +x.eta;
if (!isFinite(e)) return null;
return e - Math.max(0, (Date.now() - (window._rxAt || Date.now())) / 1000);
}
function _sigBoxLeft(x) {
if (!x || x.pk !== "FIRED" || x.boxLeft === null || x.boxLeft === undefined) return null;
var l = +x.boxLeft;
if (!isFinite(l)) return null;
return l - Math.max(0, (Date.now() - (window._rxAt || Date.now())) / 1000);
}
function renderTables() {
var sc = srvState.scan || {};
window._wpTmrMap = {};
var pairRows = (Array.isArray(sc.pairBest) ? sc.pairBest : []).filter(function (x) { return !!x && !!x.pair; });
var cs = null;
if (_chartPick) {
var pk = _sigKey(_chartPick);
for (var i = 0; i < pairRows.length; i++) {
if (_sigKey(pairRows[i]) === pk) { cs = pairRows[i]; break; }
}
if (!cs) _chartPick = null;
}
var tb = document.getElementById("peaksTableBodyRev");
if (tb) tb.innerHTML = buildRowsHtml(pairRows, cs);
if (window._brkAuto) { try { window._brkAuto(pairRows); } catch (e) {} }
}
(function () {
var _brk = { last: "" };
var BRK_FRESH = 3;
var _brkDone = {}, _brkDoneN = 0;
var _brkSt = { until: 0, preKey: "", selPair: "" };
function _brkClean(p) { return String(p || "").replace(/^(frx|cry)/i, ""); }
function _brkCopyFb(txt) {
var ta = null, ae = document.activeElement;
if (!document.hasFocus() || (ae && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName))) return;
try {
ta = document.createElement("textarea");
ta.value = txt;
ta.setAttribute("readonly", "");
ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0;";
document.body.appendChild(ta);
ta.select();
document.execCommand("copy");
} catch (e) {}
if (ta && ta.parentNode) ta.parentNode.removeChild(ta);
}
function _brkCopy(txt) {
try {
if (window.AndroidClipboard) { window.AndroidClipboard.write(txt); return; }
if (navigator.clipboard && navigator.clipboard.writeText) {
navigator.clipboard.writeText(txt).catch(function () { _brkCopyFb(txt); });
return;
}
} catch (e) {}
_brkCopyFb(txt);
}
function _brkPost(msg) {
var tg = [window.opener, (window.parent !== window ? window.parent : null)], seen = [], i, w;
for (i = 0; i < tg.length; i++) {
w = tg[i];
if (!w || w === window || seen.indexOf(w) >= 0) continue;
try { if (w.closed) continue; } catch (e1) {}
seen.push(w);
try { w.postMessage(msg, "*"); } catch (e2) {}
}
}
function _brkBoxStart(x) {
if (!x) return null;
var be = x.boxEnd;
if (be === null || be === undefined || !isFinite(+be)) return null;
var c = +x.c || 0;
if (!(c > 0)) return null;
return currentStartTsUtc + (+be) - c;
}
function _brkManualId(sig) {
var bs = _brkBoxStart(sig);
return _sigKey(sig) + "|" + (bs === null ? 0 : bs) + "|M" + Date.now();
}
function _brkFocus(x) {
if (!x || !x.pair) return;
var p = String(x.pair), prev = window._tcFocusPair || "";
window._tcFocusSig = x;
window._tcFocusPair = p;
if (prev !== p && window._tcViewSet) window._tcViewSet("session");
syncPair(p);
if (window.tcRedraw) window.tcRedraw();
}
function _brkSend(sig, sigId) {
if (!sig || !sig.pair) return;
var clean = _brkClean(sig.pair);
if (!clean) return;
try { _brkFocus(sig); } catch (e) {}
var dir = _isBuyDir(sig) ? "BUY" : "SELL";
var id = String(sigId || _brkManualId(sig));
var alreadySel = (_brkSt.selPair === clean);
_brkSt.preKey = clean;
if (alreadySel) {
_brkPost({ trinityOS_dir: dir, forecast: dir, sigId: id });
return;
}
_brkSt.selPair = clean;
if (_brk.last !== clean) { _brk.last = clean; _brkCopy(clean); }
_brkPost({ trinityOS_pair: clean, trinityOS_dir: dir, forecast: dir, sigId: id });
}
function _brkPrune(nowS) {
for (var k in _brkDone) {
if (nowS - _brkDone[k] > 3600) { delete _brkDone[k]; _brkDoneN--; }
}
}
function _brkPre(x) {
var clean = x ? _brkClean(x.pair) : "";
if (!clean || _brkSt.preKey === clean) return;
_brkSt.preKey = clean;
try { _brkFocus(x); } catch (e) {}
if (_brkSt.selPair !== clean) {
_brkSt.selPair = clean;
_brkPost({ trinityOS_pair: clean });
}
}
function _brkAuto(rows) {
if (!Array.isArray(rows) || !rows.length) return;
var nowS = Math.floor(Date.now() / 1000), i, x, bs, lf, id, ae, tops, nx = null, nxEta = Infinity;
var tpl = _lpSettingVal("pairs");
if (!Array.isArray(tpl)) tpl = [];
if (_brkSt.until) {
if (nowS < _brkSt.until) return;
_brkSt.until = 0;
_brkSt.preKey = "";
}
tops = ["REV", "MOM"].map(function (type) {
return rows.find(function (r) { return r && r.pair && r.type === type && (!window._srvSlots || r.slot) && (!tpl.length || tpl.indexOf(r.pair) >= 0); });
}).filter(Boolean).sort(_lsPbRank);
for (i = 0; i < tops.length; i++) {
x = tops[i];
if (x.pk === "FUT") {
ae = _sigEta(x);
if (ae !== null && ae >= -2 && Math.max(0, ae) < nxEta) { nx = x; nxEta = Math.max(0, ae); }
continue;
}
if (x.pk !== "FIRED") continue;
bs = _brkBoxStart(x);
if (bs === null || nowS - bs > BRK_FRESH || nowS < bs - 2) continue;
lf = _sigBoxLeft(x);
if (lf === null || !(lf > 0)) continue;
id = _sigKey(x) + "|" + bs;
if (_brkDone[id]) continue;
_brkDone[id] = nowS;
_brkDoneN++;
_brkSt.until = bs + (+x.c || 0);
try { if (window._atTrade) window._atTrade(x); } catch (e) {}
try { _brkSend(x, id); } catch (e) {}
if (_brkDoneN > 1000) _brkPrune(nowS);
return;
}
if (nx) { try { _brkPre(nx); } catch (e) {} }
}
window._brkAuto = _brkAuto;
var tb = document.getElementById("peaksTableBodyRev");
if (tb) {
tb.addEventListener("click", function (ev) {
var tr = ev.target && ev.target.closest ? ev.target.closest("tr.highlight-gem[data-k]") : null;
if (!tr) return;
var k = tr.getAttribute("data-k");
var sig = k && window._wpTmrMap ? window._wpTmrMap[k] : null;
if (!sig) return;
try { _brkSend(sig, _brkManualId(sig)); } catch (e) {}
_chartPick = sig;
syncPair(sig.pair);
renderTables();
if (window.tcRedraw) window.tcRedraw();
});
}
})();
function _champPlan(sig) {
var pd = allPairData[sig.pair]; if (!pd || !pd.prices.length) return null;
var SB = _ssBounds(sig.sess), prices = pd.prices, len = prices.length, c = sig.c, nowSec = Math.floor(Date.now() / 1000) - currentStartTsUtc;
var lim = Math.min(nowSec - 1, len - 1, SB.b - 1, 86399); if (lim < 0) return null;
var rr = _ssRow(sig.r, c, sig.sess), colCode = sig.col === "G" ? 1 : 2, color = 0, streak = 0, lastI = -1;
for (var i = rr; i <= lim; i += c) {
var p = prices[i], q = i >= c ? prices[i - c] : _preRef(sig.pair, i - c), nc, ns;
if (q === -1) nc = ns = (p === -1 || i - SB.a < c) ? 0 : 1;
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
function _refreshAges() {
var base = window._rxAt || Date.now();
var el = (Date.now() - base) / 1000;
document.querySelectorAll("b.ageT").forEach(function (b) {
b.textContent = _fmtAge((+b.getAttribute("data-age") || 0) + el);
});
}
setInterval(function () {
if (document.hidden) return;
_refreshAges();
}, 500);
document.addEventListener("visibilitychange", function () {
if (!document.hidden) {
_refreshAges();
if (window.tcRedraw) window.tcRedraw();
}
});
var _wpEvPh = false;
setInterval(function () {
if (document.hidden) return;
_wpEvPh = !_wpEvPh;
document.querySelectorAll("tr.highlight-gem[data-k]").forEach(function (row) {
var d = window._wpTmrMap[row.getAttribute("data-k")], pl = d ? _champPlan(d) : null, ev = "";
if (pl) {
var c = d.c || 60, rem = pl.kind === "FIRED" ? pl.idx + c - pl.nowSec : (pl.kind === "FUT" ? pl.idx - pl.nowSec : 0);
if (pl.kind === "FIRED" && c - rem <= 10) ev = "HIT";
else if (pl.missed) ev = "MISS";
else if (pl.kind === "FUT" && rem <= 10) ev = "WARN";
}
if (ev) { row.setAttribute("data-wpe", ev); row.setAttribute("data-wph", _wpEvPh ? "1" : "0"); }
else { row.removeAttribute("data-wpe"); row.removeAttribute("data-wph"); }
});
}, 1000);
function _lpFindField(key) {
var sc = srvState.settingsSchema || [];
for (var i = 0; i < sc.length; i++) if (sc[i].key === key) return sc[i];
return null;
}
function _lpSettingVal(key) {
var s = srvState.settings || {}, sc = srvState.scan || {};
if (s[key] !== undefined) return s[key];
if (sc[key] !== undefined) return sc[key];
var f = _lpFindField(key);
return f ? f.default : "";
}
