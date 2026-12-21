// Shared client state, tick buffers, pair formatting helpers, boot log, and /control helper.
var TICK_SERVER = "";
var ALL_PAIRS = [];
var PRE_ROLL_SECS = 900;
var currentStartTsUtc = Math.floor(Date.now() / 1000) - (Math.floor(Date.now() / 1000) % 86400);
var _ssMin = 1440, _ssSel = 1;
var _chartPick = null;
var allPairData = {};
var _lmx = {}, _preRoll = {}, _srvFp = {}, _pairVer = {};
var _srvSeq = 0, _srvBoot = "", _srvBatchBusy = false, _bfNeedRescan = false;
var _staticPairs = [], _staticSchema = [];
var srvState = {
feedState: "CONNECTING",
wsConnected: false,
backfill: { active: true, pct: 0 },
pairs: [],
readyPairs: [],
scan: { cycle: 30, minC: 30, maxC: 30, scanInt: 30, ssMin: 1440, ssSel: 1, r0Only: false, countdownSec: 30, pending: false, pairBest: [], boxSigs: [] },
settings: {},
settingsSchema: [],
settingsVersion: 0,
sync: null
};
var PAL = { k: "#1C1F2D", up: "#2B99FF", dn: "#FF6251", sUp: "#0FAF59", sDn: "#FF6251" };
window._wpTmrMap = {};
function _syncViewParams() {
var sc = srvState.scan || {};
_ssMin = (sc.ssMin !== undefined && sc.ssMin !== null) ? +sc.ssMin : 1440;
_ssSel = (sc.ssSel !== undefined && sc.ssSel !== null) ? +sc.ssSel : 1;
}
function initBuffers() {
ALL_PAIRS.forEach(function (p) {
allPairData[p] = { prices: new Float64Array(86401).fill(-1.0) };
_preRoll[p] = { ts: currentStartTsUtc, a: new Float64Array(PRE_ROLL_SECS).fill(-1.0) };
_lmx[p] = 0;
_srvFp[p] = 0;
_pairVer[p] = (_pairVer[p] || 0) + 1;
});
}
function _preArr(p) { return (_preRoll[p] && _preRoll[p].ts === currentStartTsUtc) ? _preRoll[p].a : null; }
function _preRef(p, k) { var a = _preArr(p); if (!a) return -1; var j = a.length + k; return (j >= 0 && j < a.length) ? a[j] : -1; }
function getPairDisplayName(p) { var s = String(p), v = /^1HZ(\d+)V$/.exec(s), m = /^(frx|cry)([A-Z]{3})([A-Z]{3})$/.exec(s); if (v) return "V" + v[1] + " 1s"; var n = /^(R_|JD|BOOM|CRASH)(\d+)$/.exec(s), st = /^stpRNG(\d*)$/.exec(s); if (n) return ({ "R_": "V", JD: "Jump ", BOOM: "Boom ", CRASH: "Crash " })[n[1]] + n[2]; if (st) return "Step " + (+st[1] || 1) * 100; if (s === "RDBULL") return "Bull"; if (s === "RDBEAR") return "Bear"; return m ? m[2] + "/" + m[3] : s; }
function _pxDec(p) { p = String(p); if (/JPY$/.test(p)) return 3; if (/^frx(XAU|XPT)/.test(p)) return 2; if (/^frxXAG/.test(p)) return 4; if (/^frx/.test(p)) return 5; if (/^1HZ/.test(p)) return 2; return _seenDec(p); }
// Other indices have different price precision: read it from the latest ticks.
function _seenDec(p) { var a = allPairData[p] && allPairData[p].prices, d = 2, n = 0, i, v; if (!a) return d; for (i = Math.min(a.length - 1, _lmx[p] || 0); i >= 0 && n < 100; i--) { v = a[i]; if (v === -1) continue; n++; while (d < 5 && Math.abs(v * Math.pow(10, d) - Math.round(v * Math.pow(10, d))) > 1e-6) d++; } return d; }
function _esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { "&": "\x26amp;", "<": "\x26lt;", ">": "\x26gt;", '"': "\x26quot;" }[c]; }); }
function _ssLbl(m) { m = +m; if (!(m > 0)) return "24h"; if (m < 60) return m + "m"; return (m % 60 === 0 ? (m / 60) : (Math.round(m / 6) / 10)) + "h"; }
function _ssBounds(sess) {
var w = _ssMin > 0 ? _ssMin : 1440, n = Math.max(1, Math.round(1440 / w)), s = sess === undefined ? _ssSel : sess, ss = Math.round(86400 / n);
if (s < 1 || s > n) return { a: 0, b: 86401, n: n };
return { a: (s - 1) * ss, b: s === n ? 86401 : s * ss + 1, n: n };
}
function _ssRow(r, c, sess) {
var a = _ssBounds(sess).a;
return a + ((((r - ((currentStartTsUtc || 0) + a)) % c) + c) % c);
}
function _sigKey(d) {
return d ? (d.pair + "|" + d.c + "|" + d.r + "|" + d.s1 + "|" + d.s2 + "|" + d.col + "|" + d.type + "|S" + (d.sess || 0)) : "";
}
function _fmtAge(s) {
s = Math.max(0, Math.floor(+s || 0));
var h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), ss = s % 60;
return (h ? h + ":" + (m < 10 ? "0" : "") + m : "" + m) + ":" + (ss < 10 ? "0" : "") + ss;
}
function _isBuyDir(x) {
return !!x && ((x.type === "REV" && x.col === "R") || (x.type === "MOM" && x.col === "G"));
}
function bootLog(msg) {
var b = document.getElementById("bootLogLines");
if (!b) return;
var d = document.createElement("div");
d.textContent = "[" + new Date().toLocaleTimeString("en-GB", { hour12: false }) + "] " + msg;
b.appendChild(d);
b.parentElement.scrollTop = b.parentElement.scrollHeight;
}
async function srvControl(payload) {
var rp = document.getElementById("rangePill");
try {
var r = null, j = null;
for (var tryN = 0; tryN < 2; tryN++) {
var hd = { "Content-Type": "application/json" }, ak = "";
try { ak = localStorage.getItem("wsAdminKey") || ""; } catch (e0) {}
if (ak) hd["x-admin-key"] = ak;
r = await fetch(TICK_SERVER + "/control", { method: "POST", headers: hd, body: JSON.stringify(payload) });
j = await r.json();
if (r.status !== 401) break;
try { localStorage.removeItem("wsAdminKey"); } catch (e1) {}
if (tryN === 1) break;
var nk = window.prompt("Admin key (ADMIN_KEY on the server)");
if (!nk || !nk.trim()) break;
try { localStorage.setItem("wsAdminKey", nk.trim()); } catch (e2) {}
}
if (rp) {
rp.style.borderColor = j.ok ? PAL.up : PAL.dn;
setTimeout(function () { rp.style.borderColor = ""; }, 900);
}
await pollState();
return j;
} catch (e) {
if (rp) {
rp.style.borderColor = PAL.dn;
setTimeout(function () { rp.style.borderColor = ""; }, 900);
}
return { ok: false };
}
}
