// Parent /dev toolbar merge, unified bottom control bar (_uc*), inline editors, drag-reorder, and pairs modal.
(function () {
try {
if (window.parent === window) return;
var pd = window.parent.document;
if (!pd) return;
try {
pd.documentElement.style.setProperty("--k", PAL.k);
pd.documentElement.style.setProperty("--up", PAL.up);
pd.documentElement.style.setProperty("--bar-fill", "#2B3040");
} catch (e1) {}
if (!pd.getElementById("hideDevCtl")) {
var hs = pd.createElement("style");
hs.id = "hideDevCtl";
hs.textContent = "#bAuto,#bApply,#bUndo,#bRedo,#bMark,#bRestore,#bRestart,#bErr,#bLog,#status{display:none!important;}";
pd.head.appendChild(hs);
try {
if (window.parent.sessionStorage.getItem("dp-auto") === "0") {
var ab = pd.getElementById("bAuto");
if (ab) ab.click();
}
} catch (e2) {}
}
if (!pd.getElementById("mergeBarCtl")) {
var ps = pd.createElement("style");
ps.id = "mergeBarCtl";
ps.textContent = ":root{--bar:0px!important;}#bar{left:auto!important;right:5px!important;bottom:5px!important;width:clamp(180px,26vw,320px)!important;height:30px!important;padding:0!important;gap:0!important;flex-direction:row!important;background:#2B3040!important;border:0!important;border-left:var(--bw,1.5px) solid rgba(255,255,255,.15)!important;border-radius:0 12px 12px 0!important;box-shadow:none!important;overflow:hidden!important;}#bar .row{flex:1 1 auto!important;gap:0!important;min-width:0!important;align-items:stretch!important;}#ins{height:30px!important;border:0!important;border-radius:0!important;background:#2B3040!important;color:#FFFFFF!important;caret-color:#2B99FF!important;-webkit-text-fill-color:#FFFFFF!important;font-size:11px!important;font-weight:600!important;padding:0 8px!important;}#ins::placeholder{color:rgba(255,255,255,.50)!important;opacity:1!important;}#bar button{height:30px!important;min-width:30px!important;padding:0 6px!important;border:0!important;border-left:var(--bw,1.5px) solid rgba(255,255,255,.15)!important;border-radius:0!important;background:#353A4D!important;font-size:11px!important;font-weight:600!important;color:#FFFFFF!important;}#bar button *{color:#FFFFFF!important;font-size:11px!important;font-weight:600!important;}#toast,#pop{bottom:42px!important;}";
pd.head.appendChild(ps);
}
var ms = document.createElement("style");
ms.id = "mergeBarCtlIn";
ms.textContent = "#rangePill{align-self:stretch!important;width:100%!important;box-sizing:border-box!important;padding-right:calc(clamp(180px,26vw,320px) + 5px)!important;border:0!important;border-radius:12px!important;}#tradePill,#tradePill>*{height:30px!important;}";
document.head.appendChild(ms);
var yi = function () {
try {
if (pd.querySelector("#bar button[data-hid]")) return;
var bs = Array.prototype.filter.call(pd.querySelectorAll("#bar button"), function (b) {
return b.getClientRects().length > 0;
});
if (bs.length > 2) bs.slice(-2).forEach(function (b) {
b.setAttribute("data-hid", "1");
b.style.setProperty("display", "none", "important");
});
} catch (e3) {}
};
yi();
setInterval(yi, 700);
} catch (e) {}
})();
(function () {
var _ucSig = "", _ucErrKey = null, _ucErrTimer = null, _ucHold = null, _ucDrag = null, _ucSuppressClickUntil = 0;
var _ucOrderKey = "wsUnifiedBarOrderV4";
var _ucDefaultOrder = ["minC", "maxC", "scanInt", "ssMin", "r0Only", "auto", "pairs", "amt", "mgMult", "mgSteps", "mgPayout", "bal", "log"];
var _ucAllowed = { minC: 1, maxC: 1, scanInt: 1, ssMin: 1, r0Only: 1, auto: 1, pairs: 1, amt: 1, mgMult: 1, mgSteps: 1, mgPayout: 1, bal: 1, log: 1 };
var _ucHidden = { auto: 1, pairs: 1, log: 1 };
var _ucSessFallback = [
{ value: 10, label: "10m" }, { value: 15, label: "15m" }, { value: 20, label: "20m" },
{ value: 30, label: "30m" }, { value: 60, label: "1h" }, { value: 120, label: "2h" },
{ value: 180, label: "3h" }, { value: 240, label: "4h" }, { value: 360, label: "6h" },
{ value: 480, label: "8h" }, { value: 720, label: "12h" }, { value: 1440, label: "24h" }
];
function _ucLoadOrder() {
try {
var raw = localStorage.getItem(_ucOrderKey);
if (raw) {
var arr = JSON.parse(raw);
if (Array.isArray(arr) && arr.length) return arr.map(String);
}
} catch (e) {}
return _ucDefaultOrder.slice();
}
var _ucOrder = _ucLoadOrder();
function _ucSaveOrder() { try { localStorage.setItem(_ucOrderKey, JSON.stringify(_ucOrder)); } catch (e) {} }
function _ucStake() {
var s = srvState.settings && srvState.settings.stake;
if (s !== undefined && s !== null && isFinite(+s)) return +s;
return window._atAmt ? window._atAmt() : 0.35;
}
function _ucMg() { return (window._mg && window._mg()) || { mgMult: 2.3, mgSteps: 6, mgPayout: 88 }; }
function _ucNum(v) { return String(+(+v).toFixed(2)); }
function _ucFlashErr(key) {
_ucErrKey = key; clearTimeout(_ucErrTimer); _ucSig = ""; _ucRender();
_ucErrTimer = setTimeout(function () { if (_ucErrKey === key) { _ucErrKey = null; _ucSig = ""; _ucRender(); } }, 900);
}
function _ucParseVal(key, raw) {
var s = String(raw || "").trim();
if (!s) return null;
if (key === "minC" || key === "maxC") {
var cleanC = s.replace(/^[cC]+|[sS]+$/g, "").trim();
var rng = /^(\d+)\s*[-:, ]\s*(\d+)$/.exec(cleanC);
if (rng) return { minC: +rng[1], maxC: +rng[2] };
if (/^\d+$/.test(cleanC)) { var cp = {}; cp[key] = +cleanC; return cp; }
return null;
}
var n = Number(s.replace(/[$%xX]/g, "").replace(/[sS]+$/, "").trim());
if (!s || !Number.isFinite(n)) return null;
var patch = {}; patch[key] = n; return patch;
}
function _ucRestoreBtn(node, txt, attrName, attrVal) {
var btn = document.createElement("button");
btn.type = "button"; btn.className = "ucBtn";
btn.setAttribute("data-uc-id", node.getAttribute("data-uc-id") || attrVal || "");
btn.setAttribute(attrName, attrVal || "");
btn.title = node.title || ""; btn.textContent = txt;
if (node.parentNode) node.parentNode.replaceChild(btn, node);
return btn;
}
function _ucCommitInline(inp, cancel) {
if (!inp || inp._done) return;
inp._done = true;
var key = inp.getAttribute("data-uc-key") || "";
var initVal = inp.getAttribute("data-uc-init") || "";
var origTxt = inp.getAttribute("data-uc-txt") || initVal;
var raw = String(inp.value || "").trim();
if (cancel || !raw || raw === initVal) { _ucRestoreBtn(inp, origTxt, "data-uc-key", key); _ucSig = ""; return; }
if (key === "amt") {
var okAmt = !!(window._atSetAmt && window._atSetAmt(raw.replace(/\$/g, "")));
_ucRestoreBtn(inp, origTxt, "data-uc-key", key);
_ucSig = "";
if (okAmt) _ucRender(); else _ucFlashErr(key);
return;
}
var patch = _ucParseVal(key, raw);
if (!patch) { _ucRestoreBtn(inp, origTxt, "data-uc-key", key); _ucFlashErr(key); return; }
_ucRestoreBtn(inp, raw, "data-uc-key", key);
_ucSig = "";
srvControl({ action: "set_settings", patch: patch }).then(function (res) {
if (!res || !res.ok || res.saved === false) { _ucFlashErr(key); return; }
if (key.indexOf("mg") === 0) _ucMg()[key] = patch[key];
_ucSig = "";
_ucRender();
});
}
function _ucStartInline(btn, key) {
if (!btn || !btn.parentNode) return;
var initVal = key === "amt" ? String(_ucStake()) : (key.indexOf("mg") === 0 ? String(_ucMg()[key]) : String(_lpSettingVal(key) == null ? "" : _lpSettingVal(key)));
var inp = document.createElement("input");
inp.type = "text"; inp.className = "ucIn"; inp.value = initVal; inp.title = btn.title || "";
inp.setAttribute("autocomplete", "off"); inp.setAttribute("spellcheck", "false"); inp.setAttribute("inputmode", "decimal");
inp.setAttribute("data-uc-id", btn.getAttribute("data-uc-id") || key);
inp.setAttribute("data-uc-key", key); inp.setAttribute("data-uc-init", initVal); inp.setAttribute("data-uc-txt", btn.textContent || initVal);
inp.addEventListener("keydown", function (ev) {
if (ev.key === "Enter") { ev.preventDefault(); _ucCommitInline(inp, false); }
else if (ev.key === "Escape") { ev.preventDefault(); _ucCommitInline(inp, true); }
});
inp.addEventListener("blur", function () { _ucCommitInline(inp, false); });
btn.parentNode.replaceChild(inp, btn);
inp.focus();
try { inp.select(); } catch (e) {}
}
function _ucStartSelect(btn, key) {
if (!btn || !btn.parentNode) return;
var f = _lpFindField(key);
var opts = (key !== "ssMin" && f && Array.isArray(f.options) && f.options.length) ? f.options : _ucSessFallback;
var curVal = _lpSettingVal(key), origTxt = btn.textContent || "";
var sel = document.createElement("select");
sel.className = "ucSel"; sel.title = btn.title || "";
sel.setAttribute("data-uc-id", btn.getAttribute("data-uc-id") || key);
sel.setAttribute("data-uc-sel", key); sel.setAttribute("data-uc-txt", origTxt);
for (var i = 0; i < opts.length; i++) {
var o = opts[i], op = document.createElement("option");
op.value = String(o.value); op.textContent = String(o.label || o.value);
if (String(o.value) === String(curVal)) op.selected = true;
sel.appendChild(op);
}
var finishSel = function (commit) {
if (sel._done) return;
sel._done = true;
var chosenLbl = sel.options[sel.selectedIndex] ? sel.options[sel.selectedIndex].textContent : origTxt;
var chosenVal = sel.value;
_ucRestoreBtn(sel, commit ? chosenLbl : origTxt, "data-uc-sel", key);
_ucSig = "";
if (!commit || String(chosenVal) === String(curVal)) return;
var patch = {}; patch[key] = Number(chosenVal);
srvControl({ action: "set_settings", patch: patch }).then(function (res) {
if (!res || !res.ok || res.saved === false) _ucFlashErr(key);
else _ucRender();
});
};
sel.addEventListener("change", function () { finishSel(true); });
sel.addEventListener("blur", function () { finishSel(false); });
sel.addEventListener("keydown", function (ev) { if (ev.key === "Escape") { ev.preventDefault(); finishSel(false); } });
btn.parentNode.replaceChild(sel, btn);
sel.focus();
try { if (typeof sel.showPicker === "function") sel.showPicker(); } catch (e) {}
}
function _ucHasActiveEdit(container) {
var ae = document.activeElement;
return !!(container && ae && container.contains(ae) && (ae.tagName === "INPUT" || ae.tagName === "SELECT"));
}
function _ucOrderedIds() {
var out = [], seen = {}, i;
for (i = 0; i < _ucOrder.length; i++) if (_ucAllowed[_ucOrder[i]] && !_ucHidden[_ucOrder[i]] && !seen[_ucOrder[i]]) { seen[_ucOrder[i]] = 1; out.push(_ucOrder[i]); }
for (i = 0; i < _ucDefaultOrder.length; i++) if (!_ucHidden[_ucDefaultOrder[i]] && !seen[_ucDefaultOrder[i]]) { seen[_ucDefaultOrder[i]] = 1; out.push(_ucDefaultOrder[i]); }
return out;
}
function _ucSyncStat() {
var sy = srvState.sync || {}, bf = srvState.backfill || {};
var total = +sy.totalPairs || ALL_PAIRS.length || 29;
var nS = typeof sy.syncedCount === "number" ? sy.syncedCount : 0;
var ws = !!srvState.wsConnected;
var allOk = typeof sy.allSynced === "boolean" ? sy.allSynced : (total > 0 && nS === total && !bf.active);
return {
txt: "SYNC " + nS + "/" + total,
cls: !ws ? "lgSyncDown" : (allOk ? "lgSyncOk" : "lgSyncWarn"),
title: "Click: Rescan Now | Live Synced: " + nS + "/" + total + " (" + (allOk ? "ALL LIVE" : (ws ? "SYNCING" : "WS DOWN")) + ") | Hold: Move"
};
}
function _ucApplyLogBtn(btn, info) {
if (!btn || !info) return;
if (btn.textContent !== info.txt) btn.textContent = info.txt;
if (btn.title !== info.title) btn.title = info.title;
var wantCls = "ucBtn " + info.cls + (btn.classList.contains("ucDrag") ? " ucDrag" : "");
if (btn.className !== wantCls) btn.className = wantCls;
}
function _ucRender() {
var pillEl = document.getElementById("tradePill");
if (!pillEl) return;
_ucPairsRender();
var sc = srvState.scan || {}, logInfo = _ucSyncStat();
if (_ucHold || _ucDrag || _ucHasActiveEdit(pillEl)) {
_ucApplyLogBtn(document.getElementById("logBtn"), logInfo);
return;
}
var minC = Number(_lpSettingVal("minC")) || sc.minC || 30;
var maxC = Number(_lpSettingVal("maxC")) || sc.maxC || minC;
var scanInt = Number(_lpSettingVal("scanInt")) || sc.scanInt || 30;
var ssMin = Number(_lpSettingVal("ssMin"));
if (!Number.isFinite(ssMin)) ssMin = (sc.ssMin !== undefined && sc.ssMin !== null) ? +sc.ssMin : 1440;
var r0On = (sc.r0Only !== undefined && sc.r0Only !== null) ? !!sc.r0Only : !!_lpSettingVal("r0Only");
var bl = window._atBal ? window._atBal() : "...";
var amtV = _ucStake();
var mgV = _ucMg();
var autoOn = !!_lpSettingVal("autoTrade");
var pairsArr = _lpSettingVal("pairs");
if (!Array.isArray(pairsArr)) pairsArr = [];
var balHtml = _esc(bl);
var bi = window._atBalInfo ? window._atBalInfo() : null;
if (bi) {
var sfx = bi.cur === "USD" ? "$" : " " + bi.cur;
var dcol = bi.pnl > 0 ? "var(--sig-up)" : (bi.pnl < 0 ? "var(--sig-dn)" : "#FFFFFF");
balHtml = '<span style="color:' + dcol + '">' + (bi.pnl < 0 ? "-" : "+") + Math.abs(bi.pnl).toFixed(2) + sfx + '</span>';
}
var itemMap = {
minC: '<button type="button" class="ucBtn' + (_ucErrKey === "minC" ? " ucErr" : "") + '" data-uc-id="minC" data-uc-key="minC" title="Click: Edit Min Cycle | Hold: Move">C' + minC + '</button>',
maxC: '<button type="button" class="ucBtn' + (_ucErrKey === "maxC" ? " ucErr" : "") + '" data-uc-id="maxC" data-uc-key="maxC" title="Click: Edit Max Cycle | Hold: Move">C' + maxC + '</button>',
scanInt: '<button type="button" class="ucBtn' + (_ucErrKey === "scanInt" ? " ucErr" : "") + '" data-uc-id="scanInt" data-uc-key="scanInt" title="Click: Edit Scan Int | Hold: Move">' + scanInt + 's</button>',
ssMin: '<button type="button" class="ucBtn' + (_ucErrKey === "ssMin" ? " ucErr" : "") + '" data-uc-id="ssMin" data-uc-sel="ssMin" title="Click: Select Session | Hold: Move">' + _esc(_ssLbl(ssMin)) + '</button>',
r0Only: '<button type="button" class="ucBtn' + (r0On ? " on" : "") + '" data-uc-id="r0Only" data-uc-bool="r0Only" title="Click: Toggle R0 | Hold: Move">R0</button>',
amt: '<button type="button" class="ucBtn' + (_ucErrKey === "amt" ? " ucErr" : "") + '" data-uc-id="amt" data-uc-key="amt" title="Click: Edit Trade Amount | Hold: Move">' + Number(amtV).toFixed(2) + ' $</button>',
mgMult: '<button type="button" class="ucBtn' + (_ucErrKey === "mgMult" ? " ucErr" : "") + '" data-uc-id="mgMult" data-uc-key="mgMult" title="Click: Edit Multiplier | Hold: Move">' + _ucNum(mgV.mgMult) + 'x</button>',
mgSteps: '<button type="button" class="ucBtn' + (_ucErrKey === "mgSteps" ? " ucErr" : "") + '" data-uc-id="mgSteps" data-uc-key="mgSteps" title="Click: Edit Max Losses in a row (first 3 are waited, real bet starts on the 4th) | Hold: Move"><svg viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true" style="vertical-align:-1px;margin-right:4px;pointer-events:none"><path d="M3 1v10M9 1v10M3 3.5h6M3 6h6M3 8.5h6"/></svg>' + _ucNum(mgV.mgSteps) + '</button>',
mgPayout: '<button type="button" class="ucBtn' + (_ucErrKey === "mgPayout" ? " ucErr" : "") + '" data-uc-id="mgPayout" data-uc-key="mgPayout" title="Click: Edit Minimum Payout % to trade | Hold: Move">' + _ucNum(mgV.mgPayout) + '%</button>',
auto: '<button type="button" class="ucBtn' + (autoOn ? " on" : "") + '" data-uc-id="auto" data-uc-bool="autoTrade" title="Click: Auto Trade ' + (autoOn ? "ON (click to turn OFF)" : "OFF (click to turn ON)") + ' | Hold: Move">AUTO</button>',
pairs: '<button type="button" class="ucBtn" data-uc-id="pairs" data-uc-act="pairs" title="Click: Choose Trade Pairs (' + _esc(pairsArr.join(", ")) + ') | Hold: Move">P' + pairsArr.length + '</button>',
bal: '<button type="button" class="ucBtn" data-uc-id="bal" data-uc-act="bal" title="Profit or loss since the daily reset | Hold: Move">' + balHtml + '</button>',
log: '<button type="button" id="logBtn" class="ucBtn ' + logInfo.cls + '" data-uc-id="log" data-uc-act="log" title="' + _esc(logInfo.title) + '">' + _esc(logInfo.txt) + '</button>'
};
var ordered = _ucOrderedIds();
var structSig = ordered.join(",") + "|" + minC + "|" + maxC + "|" + scanInt + "|" + ssMin + "|" + (r0On ? 1 : 0) + "|" + (_ucErrKey || "") + "|" + balHtml + "|" + amtV + "|" + (autoOn ? 1 : 0) + "|" + pairsArr.join(",") + "|" + mgV.mgMult + "|" + mgV.mgSteps + "|" + mgV.mgPayout;
if (structSig !== _ucSig) {
_ucSig = structSig;
pillEl.innerHTML = ordered.map(function (id) { return itemMap[id]; }).join("");
} else {
_ucApplyLogBtn(document.getElementById("logBtn"), logInfo);
}
}
var pillEl = document.getElementById("tradePill");
if (pillEl) {
pillEl.addEventListener("contextmenu", function (ev) {
if (ev.target && ev.target.closest && ev.target.closest("button[data-uc-id]")) ev.preventDefault();
});
pillEl.addEventListener("pointerdown", function (ev) {
if (ev.button && ev.button !== 0) return;
var b = ev.target && ev.target.closest ? ev.target.closest("button[data-uc-id]") : null;
if (!b || _ucHasActiveEdit(pillEl)) return;
if (_ucHold) clearTimeout(_ucHold.timer);
_ucHold = {
id: b.getAttribute("data-uc-id"), btn: b, pid: ev.pointerId, x0: ev.clientX, y0: ev.clientY,
timer: setTimeout(function () {
if (!_ucHold || _ucHold.btn !== b || !b.isConnected) return;
_ucDrag = { id: _ucHold.id, btn: b, pid: _ucHold.pid };
_ucHold = null;
b.classList.add("ucDrag"); pillEl.classList.add("ucReordering");
try { pillEl.setPointerCapture(_ucDrag.pid); } catch (e) {}
try { if (navigator.vibrate) navigator.vibrate(18); } catch (e) {}
}, 260)
};
});
var _ucMoveDrag = function (ev) {
if (_ucHold && ev.pointerId === _ucHold.pid) {
if (Math.hypot(ev.clientX - _ucHold.x0, ev.clientY - _ucHold.y0) > 10) { clearTimeout(_ucHold.timer); _ucHold = null; }
return;
}
if (!_ucDrag || ev.pointerId !== _ucDrag.pid) return;
if (ev.cancelable) ev.preventDefault();
var pr = pillEl.getBoundingClientRect();
if (ev.clientX < pr.left + 24) pillEl.scrollLeft -= 10;
else if (ev.clientX > pr.right - 24) pillEl.scrollLeft += 10;
var items = Array.prototype.slice.call(pillEl.querySelectorAll("[data-uc-id]"));
if (items.length < 2) return;
var curIdx = items.indexOf(_ucDrag.btn);
if (curIdx < 0) return;
var targetIdx = -1, rFirst = items[0].getBoundingClientRect(), rLast = items[items.length - 1].getBoundingClientRect();
if (ev.clientX <= rFirst.left) targetIdx = 0;
else if (ev.clientX >= rLast.right) targetIdx = items.length - 1;
else {
for (var i = 0; i < items.length; i++) {
var rc = items[i].getBoundingClientRect();
if (ev.clientX >= rc.left && ev.clientX <= rc.right) { targetIdx = i; break; }
}
}
if (targetIdx >= 0 && targetIdx !== curIdx) {
if (targetIdx < curIdx) pillEl.insertBefore(_ucDrag.btn, items[targetIdx]);
else pillEl.insertBefore(_ucDrag.btn, items[targetIdx].nextSibling);
_ucOrder = Array.prototype.slice.call(pillEl.querySelectorAll("[data-uc-id]")).map(function (el) { return el.getAttribute("data-uc-id"); });
_ucSaveOrder();
}
};
var _ucEndDrag = function (ev) {
if (_ucHold && ev.pointerId === _ucHold.pid) { clearTimeout(_ucHold.timer); _ucHold = null; }
if (!_ucDrag || ev.pointerId !== _ucDrag.pid) return;
_ucDrag.btn.classList.remove("ucDrag"); pillEl.classList.remove("ucReordering");
try { pillEl.releasePointerCapture(_ucDrag.pid); } catch (e) {}
_ucDrag = null; _ucSuppressClickUntil = Date.now() + 350; _ucSig = ""; _ucRender();
};
document.addEventListener("pointermove", _ucMoveDrag, { passive: false });
document.addEventListener("pointerup", _ucEndDrag);
document.addEventListener("pointercancel", _ucEndDrag);
pillEl.addEventListener("click", function (ev) {
if (Date.now() < _ucSuppressClickUntil) { ev.preventDefault(); ev.stopPropagation(); return; }
var b = ev.target && ev.target.closest ? ev.target.closest("button[data-uc-id]") : null;
if (!b) return;
var key = b.getAttribute("data-uc-key"), selKey = b.getAttribute("data-uc-sel"), boolKey = b.getAttribute("data-uc-bool"), act = b.getAttribute("data-uc-act");
if (key) { _ucStartInline(b, key); return; }
if (selKey) { _ucStartSelect(b, selKey); return; }
if (boolKey) {
var scBool = srvState.scan || {};
var curBool = (scBool[boolKey] !== undefined && scBool[boolKey] !== null) ? !!scBool[boolKey] : !!_lpSettingVal(boolKey);
var patch = {}; patch[boolKey] = !curBool;
srvControl({ action: "set_settings", patch: patch });
return;
}
if (act === "bal") { if (window._atBalClick) window._atBalClick(); return; }
if (act === "pairs") { _ucPairsToggle(); return; }
if (act === "log") { _ls.nextAt = 0; _lsTick(); }
});
}
function _ucPairsField() { var f = _lpFindField("pairs"); return f && Array.isArray(f.options) && f.options.length ? f.options : (ALL_PAIRS || []); }
function _ucPairsRender() {
var box = document.getElementById("atPairs");
if (!box || box.style.display !== "flex" || box._busy) return;
var cur = _lpSettingVal("pairs"); if (!Array.isArray(cur)) cur = [];
var all = _ucPairsField().map(function (o) { return (o && typeof o === "object") ? o.value : o; });
var rows = all.map(function (p) {
return '<label class="atpItem"><span>' + _esc(getPairDisplayName(p)) + '</span><input type="checkbox" data-pp="' + _esc(p) + '"' + (cur.indexOf(p) >= 0 ? " checked" : "") + '></label>';
}).join("");
var html = '<div class="atpHead"><span>TRADE PAIRS ' + cur.length + '/' + all.length + '</span><span><button type="button" class="atpNav wide" data-pp-all="1" title="Select all pairs">ALL</button> <button type="button" class="atpNav" data-close="1" title="Close">\u2715</button></span></div><div class="atpPairs">' + rows + '</div>';
if (box._h === html) return;
var sc = box.querySelector(".atpPairs"), top = sc ? sc.scrollTop : 0;
box._h = html;
box.innerHTML = html;
sc = box.querySelector(".atpPairs"); if (sc) sc.scrollTop = top;
}
function _ucPairsSend(list) {
var box = document.getElementById("atPairs");
if (!box) return;
box._busy = true;
srvControl({ action: "set_settings", patch: { pairs: list } }).then(function (res) {
box._busy = false; box._h = "";
if (!res || !res.ok) _ucFlashErr("pairs");
_ucPairsRender();
});
}
function _ucPairsToggle() {
var box = document.getElementById("atPairs");
if (!box) {
var host = document.getElementById("main-container");
if (!host) return;
box = document.createElement("div");
box.id = "atPairs";
box.addEventListener("change", function (ev) {
var t = ev.target;
if (!t || !t.getAttribute || !t.getAttribute("data-pp")) return;
var picked = Array.prototype.map.call(box.querySelectorAll("input[data-pp]:checked"), function (i) { return i.getAttribute("data-pp"); });
_ucPairsSend(picked);
});
box.addEventListener("click", function (ev) {
var el = ev.target && ev.target.closest ? ev.target.closest("button") : null;
if (!el) return;
if (el.getAttribute("data-close")) { box.style.display = "none"; return; }
if (el.getAttribute("data-pp-all")) _ucPairsSend(_ucPairsField().map(function (o) { return (o && typeof o === "object") ? o.value : o; }));
});
host.appendChild(box);
}
box.style.display = box.style.display === "flex" ? "none" : "flex";
box._h = "";
_ucPairsRender();
}
window._ucFlashErr = _ucFlashErr;
window._ucRender = _ucRender;
_ucRender();
})();
