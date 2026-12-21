// Auto-trade panel (#atPanel), day history modal (#atDay), live trade overlay (#atLive), and window.onload boot.
window._drvPairs = ["1HZ10V", "1HZ15V", "1HZ25V", "1HZ30V", "1HZ50V", "1HZ75V", "1HZ90V", "1HZ100V", "R_10", "R_25", "R_50", "R_75", "R_100", "JD10", "JD25", "JD50", "JD75", "JD100", "stpRNG", "stpRNG2", "stpRNG3", "stpRNG4", "stpRNG5", "BOOM99", "BOOM100", "CRASH99", "CRASH100", "RDBULL", "RDBEAR"];
(function () {
var APP_ID = "", BASE = "https://api.derivws.com", STAKE = 0.35, TOKEN = "";
var st = { on: true, token: TOKEN === "PASTE_TOKEN_HERE" ? "" : TOKEN, ws: null, ready: false, busy: false, cur: "USD", bal: null, pnl: 0, day: "", lbl: "", rid: 1, cb: {}, c: {}, q: [] };
function refresh() { if (window._ucRender) window._ucRender(); renderPanel(); }
var AMT_KEY = "wsTradeAmt", MIN_AMT = 0.35;
st.trades = [];
st.sessions = null;
st.dayOpen = false;
st.mg = { mgMult: 2.3, mgSteps: 6, mgWait: 3, mgPayout: 88, step: 0, ladder: [], virtual: [] };
st.mgOpen = false;
window._mg = function () { return st.mg; };
try {
var savedAmt = +localStorage.getItem(AMT_KEY);
if (isFinite(savedAmt) && savedAmt >= MIN_AMT) STAKE = savedAmt;
} catch (e) {}
function sessKey(sec) { return Math.floor(sec / 86400) + "|" + _lsSess(sec, +(srvState.scan || {}).ssMin || 0); }
function hm(sec) { return new Date(sec * 1000).toLocaleTimeString("en-GB").slice(0, 5); }
function money(v) {
var n = Math.round((+v || 0) * 100) / 100;
if (!n) n = 0;
return (n > 0 ? "+" : "") + n.toFixed(2);
}
function pnlColor(v) {
var n = Math.round((+v || 0) * 100) / 100;
return n < 0 ? "var(--sig-dn)" : (n > 0 ? "var(--sig-up)" : "var(--pf-text)");
}
function getDaySessions() {
var now = Math.floor(Date.now() / 1000), day = Math.floor(now / 86400), day0 = day * 86400;
var uiSsMin = +(srvState.scan || {}).ssMin || 0;
var cur = +sessKey(now).split("|")[1];
if (st.sessions && st.sessions.day0 === day0 && (!uiSsMin || st.sessions.ssMin === uiSsMin) && Array.isArray(st.sessions.list)) {
return st.sessions;
}
var by = {}, total = 0, wins = 0, losses = 0;
(st.trades || []).forEach(function (r) {
if (r.t < day0 * 1000) return;
if (r.status !== "WON" && r.status !== "LOST") return;
var sec = Math.max(day0, Math.min(day0 + 86399, Math.floor(r.t / 1000)));
var s = +sessKey(sec).split("|")[1];
if (!by[s]) {
var b = _ssBounds(s);
by[s] = { sess: s, from: day0 + b.a, to: day0 + b.b - 1, wins: 0, losses: 0, count: 0, pnl: 0, active: s === cur };
}
var p = +r.profit || 0;
if (r.status === "WON") { by[s].wins++; wins++; } else { by[s].losses++; losses++; }
by[s].count++;
by[s].pnl = Math.round((by[s].pnl + p) * 100) / 100;
total = Math.round((total + p) * 100) / 100;
});
var list = Object.keys(by).map(function (k) { return by[k]; }).sort(function (a, b) { return a.sess - b.sess; });
return { day0: day0, ssMin: uiSsMin || 1440, cur: cur, total: total, wins: wins, losses: losses, count: wins + losses, list: list };
}
function ensureDayStyle() {
if (document.getElementById("atDayStyle")) return;
var s = document.createElement("style");
s.id = "atDayStyle";
s.textContent =
":where(button.atpTotal){appearance:none;-webkit-appearance:none;width:100%;border:0;background:transparent;font:inherit;color:inherit;margin:0;}" +
".atpTotal[data-day]{cursor:pointer;transition:filter .12s ease;}" +
".atpTotal[data-day]:hover{filter:brightness(1.2);}" +
"#atDay{position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.72);display:none;align-items:center;justify-content:center;padding:12px;}" +
"#atDay.open{display:flex;}" +
"#atDay .atdCard{width:min(360px,100%);max-height:80vh;display:flex;flex-direction:column;background:var(--surf,#000432);border:var(--bw,1px) solid rgba(255,255,255,.18);border-radius:6px;overflow:hidden;color:#fff;font-family:inherit;box-shadow:0 12px 32px rgba(0,0,0,.6);}" +
"#atDay .atdHead{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;background:var(--surf2,rgba(255,255,255,.05));border-bottom:var(--bw,1px) solid rgba(255,255,255,.12);font-size:12px;font-weight:700;letter-spacing:.4px;}" +
"#atDay .atdClose{appearance:none;-webkit-appearance:none;border:0;background:transparent;color:#fff;font-size:16px;line-height:1;padding:2px 6px;cursor:pointer;opacity:.75;}" +
"#atDay .atdClose:hover{opacity:1;}" +
"#atDay .atdBody{flex:1 1 auto;overflow-y:auto;padding:4px 0;}" +
"#atDay .atdRow{display:grid;grid-template-columns:1fr auto auto;align-items:center;gap:10px;padding:7px 10px;border-bottom:var(--bw,1px) solid rgba(255,255,255,.07);font-size:12px;font-variant-numeric:tabular-nums;}" +
"#atDay .atdRow:last-child{border-bottom:0;}" +
"#atDay .atdSess{display:flex;align-items:center;gap:6px;white-space:nowrap;}" +
"#atDay .atdTag{font-size:9px;font-weight:700;padding:1px 4px;border-radius:3px;background:rgba(255,255,255,.14);color:#fff;letter-spacing:.3px;}" +
"#atDay .atdWL{font-size:11px;opacity:.75;white-space:nowrap;}" +
"#atDay .atdPnl{font-weight:700;text-align:right;min-width:68px;white-space:nowrap;}" +
"#atDay .atdEmpty{padding:20px 12px;text-align:center;font-size:12px;opacity:.65;letter-spacing:.4px;}" +
"#atDay .atdFoot{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:9px 10px;background:var(--surf2,rgba(255,255,255,.06));border-top:var(--bw,1px) solid rgba(255,255,255,.14);font-size:12px;font-weight:700;font-variant-numeric:tabular-nums;}" +
".atpDotsBtn{appearance:none;-webkit-appearance:none;flex:0 0 auto;width:100%;border:0;border-top:var(--bw,1px) solid rgba(255,255,255,.14);background:rgba(255,255,255,.08);color:#fff;font:inherit;font-size:11px;font-weight:700;letter-spacing:.4px;padding:6px 4px;cursor:pointer;}" +
".atpDotsBtn:hover{filter:brightness(1.25);}" +
"#atDay .atdGrid{display:flex;flex-wrap:wrap;gap:5px;padding:8px 10px;}" +
"#atDay .atdDot{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:50%;font-size:10px;font-weight:700;font-style:normal;color:#fff;}" +
"#atDay.full{padding:0;}" +
"#atDay.full .atdCard{width:100%;height:100%;max-height:none;border:0;border-radius:0;}" +
"#atDay.full .atdFoot{justify-content:flex-start;gap:16px;}" +
"#atDay .atdPairHead{display:flex;align-items:center;gap:14px;padding:8px 10px 0;border-top:var(--bw,1px) solid rgba(255,255,255,.14);font-size:12px;font-weight:700;font-variant-numeric:tabular-nums;}" +
"#atDay .atdPairHead:first-child{border-top:0;}" +
"#atDay .atdPairHead b{min-width:90px;}";
document.head.appendChild(s);
}
function ensureDayModal() {
ensureDayStyle();
var el = document.getElementById("atDay");
if (!el) {
el = document.createElement("div");
el.id = "atDay";
el.setAttribute("role", "dialog");
el.setAttribute("aria-modal", "true");
el.addEventListener("click", function (ev) {
if (ev.target === el || (ev.target && ev.target.closest && ev.target.closest("[data-atd-close]"))) closeDayModal();
});
document.body.appendChild(el);
}
return el;
}
function renderDayModal() {
if (!st.dayOpen) return;
var el = ensureDayModal();
var d = getDaySessions();
var rows = d.list.length ? d.list.map(function (s) {
var tag = s.active ? '<span class="atdTag">NOW</span>' : '';
return '<div class="atdRow"><span class="atdSess"><b>S' + s.sess + '</b> ' + hm(s.from) + ' - ' + hm(s.to) + tag + '</span>' +
'<span class="atdWL">' + s.wins + 'W ' + s.losses + 'L</span>' +
'<span class="atdPnl" style="color:' + pnlColor(s.pnl) + '">' + money(s.pnl) + ' $</span></div>';
}).join("") : '<div class="atdEmpty">NO COMPLETED SESSIONS</div>';
var headMeta = 'DAILY SESSIONS (FROM ' + hm(d.day0) + ')';
var footLeft = 'DAILY TOTAL' + (d.count ? ' \u00B7 ' + d.wins + 'W ' + d.losses + 'L' : '');
var total = d.total;
if (st.dayView === "dots") {
var seq = daySeq(), wins = 0, byPair = {};
total = 0;
seq.forEach(function (r) {
var won = r.status === "WON", p = +r.profit || 0;
var g = byPair[r.sym] || (byPair[r.sym] = { wins: 0, losses: 0, pnl: 0, dots: "" });
if (won) { wins++; g.wins++; } else g.losses++;
total = Math.round((total + p) * 100) / 100;
g.pnl = Math.round((g.pnl + p) * 100) / 100;
g.dots += '<i class="atdDot" style="background:var(' + (won ? '--sig-up' : '--sig-dn') + ')" title="' + hm(r.exp || r.t / 1000) + ' ' + _esc(getPairDisplayName(r.sym)) + ' ' + money(r.profit) + ' | BET ' + (+r.amt || 0).toFixed(2) + '">' + mgStepOf(+r.amt) + '</i>';
});
var order = window._drvPairs.filter(function (s) { return byPair[s]; }).concat(Object.keys(byPair).filter(function (s) { return window._drvPairs.indexOf(s) < 0; }));
var blocks = order.map(function (s) {
var g = byPair[s];
var sv = (st.mg.steps || {})[s] || 0, ix = sv - (+st.mg.mgWait || 0), bet = ix >= 0 ? (st.mg.ladder || [])[ix] : undefined;
return '<div class="atdPairHead"><b>' + _esc(getPairDisplayName(s)) + '</b><span>' + g.wins + 'W ' + g.losses + 'L</span><span style="color:' + pnlColor(g.pnl) + '">' + money(g.pnl) + ' $</span>' +
'<span>' + (ix >= 0 ? 'NEXT STEP ' + (ix + 1) + (bet ? ' \u00B7 ' + bet.toFixed(2) + ' $' : '') : 'WAIT ' + sv + '/' + (+st.mg.mgWait || 0)) + '</span></div>' +
'<div class="atdGrid">' + g.dots + '</div>';
}).join("");
headMeta = 'TODAY DOTS ' + hm(d.day0) + ' - ' + hm(d.day0);
footLeft = 'TOTAL' + (seq.length ? ' \u00B7 ' + wins + 'W ' + (seq.length - wins) + 'L' : '');
rows = seq.length ? blocks : '<div class="atdEmpty">NO COMPLETED TRADES TODAY</div>';
}
var html = '<div class="atdCard">' +
'<div class="atdHead"><span>' + headMeta + '</span><button type="button" class="atdClose" data-atd-close="1" title="Close">\u00D7</button></div>' +
'<div class="atdBody">' + rows + '</div>' +
'<div class="atdFoot"><span>' + footLeft + '</span><span style="color:' + pnlColor(total) + '">' + money(total) + ' $</span></div>' +
'</div>';
if (el._h !== html) {
var prev = el.querySelector(".atdBody");
var sc = prev ? prev.scrollTop : 0;
el._h = html;
el.innerHTML = html;
var next = el.querySelector(".atdBody");
if (next) next.scrollTop = sc;
}
el.classList.toggle("full", st.dayView === "dots");
el.classList.add("open");
}
function daySeq() {
var from = Math.floor(Date.now() / 86400000) * 86400000;
return (st.trades || []).filter(function (r) {
return r.t >= from && (r.status === "WON" || r.status === "LOST");
}).sort(function (a, b) { return ((a.exp || a.t / 1000) - (b.exp || b.t / 1000)) || (a.t - b.t); });
}
function openDayModal(view) {
st.dayView = view || "sess";
st.dayOpen = true;
renderDayModal();
}
function closeDayModal() {
st.dayOpen = false;
var el = document.getElementById("atDay");
if (el) el.classList.remove("open");
}
document.addEventListener("keydown", function (ev) {
if (ev.key === "Escape" && st.dayOpen) closeDayModal();
});
function col(title, list, color) {
var items = list.map(function (r) {
return '<div class="atpItem"><span>' + hm(r.t / 1000) + '</span><span>' + _esc(getPairDisplayName(r.sym)) + '</span><span style="color:' + color + '">' + money(r.profit) + '</span></div>';
}).join("");
return '<div class="atpCol"><div class="atpTitle" style="color:' + color + '">' + title + ' ' + list.length + '</div>' + items + '</div>';
}
window._atBalInfo = function () {
if (st.lbl || st.bal === null || !isFinite(st.bal)) return null;
var from = Math.floor(Date.now() / 86400000) * 86400000, pnl = 0;
st.trades.forEach(function (r) {
if (r.t >= from && (r.status === "WON" || r.status === "LOST")) pnl += +r.profit || 0;
});
return { cur: st.cur, pnl: Math.round(pnl * 100) / 100 };
};
function renderLive() {
var box = document.getElementById("atLive");
if (!box) {
var host = document.getElementById("canvas-viewport");
if (!host) return;
box = document.createElement("div");
box.id = "atLive";
host.appendChild(box);
}
var now = Math.floor(Date.now() / 1000);
var html = st.trades.filter(function (r) { return r.status === "OPEN" && r.exp && now < r.exp + 30; }).map(function (r) {
var left = r.exp - now, has = typeof r.live === "number" && isFinite(r.live);
var color = !has ? "var(--warn)" : (r.live > 0 ? "var(--sig-up)" : "var(--sig-dn)");
var side = r.type === "CALL" ? "\u25B2 BUY" : (r.type === "PUT" ? "\u25BC SELL" : _esc(r.type));
return '<div class="atlRow" style="border-color:' + color + '"><span>' + side + '</span><span>' + _esc(getPairDisplayName(r.sym)) + '</span><span>' + r.amt.toFixed(2) + ' $</span><span>' + (left > 0 ? left + 's' : 'SETTLE') + '</span><span style="color:' + color + '">' + (has ? money(r.live) : '...') + '</span></div>';
}).join("");
(st.mg.virtual || []).forEach(function (v) {
var vleft = v.end - now;
if (vleft < -5) return;
html += '<div class="atlRow" style="border-color:var(--warn)"><span>' + (v.up ? "\u25B2 BUY" : "\u25BC SELL") + '</span><span>' + _esc(getPairDisplayName(v.pair)) + '</span><span>WAIT ' + v.step + '/' + (+st.mg.mgWait || 0) + '</span><span>' + (vleft > 0 ? vleft + 's' : 'SETTLE') + '</span><span>VIRTUAL</span></div>';
});
var whyNow = window._srvWhy || {};
Object.keys(whyNow).forEach(function (k) {
var w = whyNow[k];
if (!w || Date.now() - (window._srvWhyAt || 0) > 5000) return;
html += '<div class="atlRow" style="border-color:var(--warn)"><span>' + _esc(k) + '</span><span>' + _esc(getPairDisplayName(w.pair)) + '</span><span>BLOCKED</span><span>' + _esc(w.why) + '</span><span></span></div>';
});
if (box._h !== html) { box._h = html; box.innerHTML = html; }
}
function mgPlan() {
var rate = (+st.mg.mgPayout || 88) / 100, need = 0;
var rows = (st.mg.ladder || []).map(function (bet) {
need = Math.round((need + bet) * 100) / 100;
var ret = Math.round(bet * (1 + rate) * 100) / 100;
return { bet: bet, ret: ret, need: need, profit: Math.round((ret - need) * 100) / 100 };
});
return { rows: rows, next: (+st.mg.step || 0) - (+st.mg.mgWait || 0) };
}
function mgStepOf(amt) {
var lad = st.mg.ladder || [];
for (var i = 0; i < lad.length; i++) if (Math.abs(lad[i] - amt) < 0.005) return i + 1;
return "";
}
function mgStrip(strip, dots, mg) {
var chips = mg.rows.map(function (x, i) {
return '<span class="mgChip' + (i === mg.next ? " now" : "") + '"><b>' + (i + 1) + '</b> ' + x.bet.toFixed(2) + '</span>';
}).join("");
var last = mg.rows[mg.rows.length - 1], nx = mg.rows[mg.next];
var html = '<div class="mgDots">' + dots + '</div><button type="button" class="mgRow" title="Open full calculator table">' + chips +
'<span class="mgChip">NEED ' + (last ? last.need.toFixed(2) : "0.00") + '$</span>' +
'<span class="mgChip now">NEXT ' + (st.mg.pair ? _esc(getPairDisplayName(st.mg.pair)) + ' ' : '') + (nx ? nx.bet.toFixed(2) + '$' : (mg.next < 0 ? 'WAIT ' + (+st.mg.step || 0) + '/' + (+st.mg.mgWait || 0) : '...')) + '</span></button>';
if (strip._h === html) return;
var oldRow = strip.querySelector(".mgRow"), left = oldRow ? oldRow.scrollLeft : 0;
strip._h = html;
strip.innerHTML = html;
strip.querySelector(".mgRow").scrollLeft = left;
var list = strip.querySelector(".mgDots");
list.scrollTop = list.scrollHeight;
}
function mgModal(mg) {
var el = document.getElementById("atMg");
if (!el) {
el = document.createElement("div");
el.id = "atMg";
el.addEventListener("click", function (ev) {
if (ev.target === el || (ev.target && ev.target.closest && ev.target.closest("[data-mg-close]"))) {
st.mgOpen = false;
el.classList.remove("open");
}
});
document.body.appendChild(el);
}
var body = mg.rows.map(function (x, i) {
return '<tr' + (i === mg.next ? ' class="now"' : '') + '><td>' + (i + 1) + '</td><td>' + x.bet.toFixed(2) + '</td><td>' + x.ret.toFixed(2) + '</td><td>' + x.need.toFixed(2) + '</td><td style="color:' + pnlColor(x.profit) + '">' + money(x.profit) + '</td></tr>';
}).join("");
var html = '<div class="mgCard"><div class="mgHead"><span>MARTINGALE ' + (+st.mg.mgMult) + 'x | ' + (+st.mg.mgPayout) + '%</span><button type="button" class="atpNav" data-mg-close="1" title="Close">\u00D7</button></div>' +
'<div class="mgBody"><table><thead><tr><th>STEP</th><th>BET</th><th>PAYOUT</th><th>NEEDED</th><th>PROFIT</th></tr></thead><tbody>' + body + '</tbody></table></div></div>';
if (el._h !== html) {
var prev = el.querySelector(".mgBody"), top = prev ? prev.scrollTop : 0;
el._h = html;
el.innerHTML = html;
el.querySelector(".mgBody").scrollTop = top;
}
el.classList.add("open");
}
function renderPanel() {
ensureDayStyle();
renderLive();
var box = document.getElementById("atPanel");
if (!box) return;
var now = Math.floor(Date.now() / 1000), day = Math.floor(now / 86400), cur = +sessKey(now).split("|")[1];
var sess = (st.pick && st.pickDay === day && st.pick < cur) ? st.pick : cur, key = day + "|" + sess;
var bounds = _ssBounds(sess), day0 = day * 86400;
box._sess = sess;
box._cur = cur;
box._day = day;
var won = [], lost = [], open = 0, total = 0, seq = [];
st.trades.forEach(function (r) {
if (sessKey(Math.floor(r.t / 1000)) !== key) return;
if (r.status === "OPEN") open++;
if (r.status === "WON" || r.status === "LOST") seq.push(r);
if (r.status !== "WON" && r.status !== "LOST") return;
total = Math.round((total + (+r.profit || 0)) * 100) / 100;
(r.status === "WON" ? won : lost).push(r);
});
var totalColor = pnlColor(total);
var html = '<div class="atpHead"><button type="button" class="atpNav" data-nav="-1" title="Previous Session"' + (sess <= 1 ? ' disabled' : '') + '>\u25C0\uFE0E</button>' +
'<span>S' + sess + ' ' + hm(day0 + bounds.a) + ' - ' + hm(day0 + bounds.b - 1) + (open ? ' | OPEN ' + open : '') + '</span>' +
'<button type="button" class="atpNav" data-nav="1" title="Next Session"' + (sess >= cur ? ' disabled' : '') + '>\u25B6\uFE0E</button></div>' +
'<div class="atpCols">' + col("WIN", won, "var(--sig-up)") + col("LOSS", lost, "var(--sig-dn)") + '</div>' +
'<button type="button" class="atpTotal" data-day="1" title="Daily session breakdown (from ' + hm(day0) + ')" style="color:' + totalColor + '">TOTAL ' + money(total) + ' $</button>' +
'<button type="button" class="atpDotsBtn" data-dots="1" title="All results of today in order (resets at ' + hm(day0) + ')">\u25CF TODAY DOTS ' + daySeq().length + '</button>';
if (box._h !== html) {
var pt = Array.prototype.map.call(box.querySelectorAll(".atpCol"), function (c) { return c.scrollTop; });
box._h = html;
box.innerHTML = html;
Array.prototype.forEach.call(box.querySelectorAll(".atpCol"), function (c, i) { c.scrollTop = pt[i] || 0; });
}
seq.sort(function (a, b) { return ((a.exp || a.t / 1000) - (b.exp || b.t / 1000)) || (a.t - b.t); });
var mg = mgPlan();
var dots = seq.map(function (r) {
return '<i class="atDot ' + (r.status === "WON" ? "g" : "r") + '" title="' + hm(r.exp || r.t / 1000) + ' ' + _esc(getPairDisplayName(r.sym)) + ' ' + money(r.profit) + ' | BET ' + (+r.amt || 0).toFixed(2) + '">' + mgStepOf(+r.amt) + '</i>';
}).join("");
var strip = document.getElementById("atStrip");
if (strip) mgStrip(strip, dots, mg);
if (st.mgOpen) mgModal(mg);
if (st.dayOpen) renderDayModal();
}
setInterval(renderPanel, 1000);
var mgHost = document.getElementById("atStrip");
if (mgHost) mgHost.addEventListener("click", function (ev) {
if (!(ev.target && ev.target.closest && ev.target.closest(".mgRow"))) return;
st.mgOpen = true;
renderPanel();
});
var navBox = document.getElementById("atPanel");
if (navBox) navBox.addEventListener("click", function (ev) {
var dy = ev.target && ev.target.closest ? ev.target.closest("[data-day]") : null;
if (dy) { openDayModal(); return; }
if (ev.target && ev.target.closest && ev.target.closest("[data-dots]")) { openDayModal("dots"); return; }
var b = ev.target && ev.target.closest ? ev.target.closest("button[data-nav]") : null;
if (!b || b.disabled) return;
var next = Math.max(1, Math.min(navBox._cur, navBox._sess + Number(b.getAttribute("data-nav"))));
st.pick = next < navBox._cur ? next : 0;
st.pickDay = navBox._day;
renderPanel();
});
function merge(x) {
if (!x || !x.contract_id) return;
var r = st.trades.filter(function (q) { return q.id !== null && String(q.id) === String(x.contract_id); })[0];
if (!r) {
var code = String(x.shortcode || ""), span = /_(\d{10})F?_(\d{10})F?_/.exec(code), sm = window._drvPairs.filter(function (p) { return code.toUpperCase().indexOf("_" + p.toUpperCase() + "_") >= 0; })[0];
r = {
id: x.contract_id,
t: x.purchase_time * 1000,
sym: x.underlying_symbol || sm || "-",
type: x.contract_type || code.split("_")[0],
amt: +x.buy_price || 0,
dur: span ? span[2] - span[1] : Math.max(0, (x.sell_time || x.purchase_time) - x.purchase_time)
};
st.trades.push(r);
}
r.profit = Math.round(((+x.sell_price || 0) - (+x.buy_price || 0)) * 100) / 100;
r.status = r.profit > 0 ? "WON" : "LOST";
}
function history(offset) {
var skip = offset || 0, from = Math.floor(Date.now() / 86400000) * 86400;
if (!st.ws || !st.ready) return;
send({ profit_table: 1, description: 1, sort: "DESC", limit: 500, offset: skip, date_from: String(from) }, function (m) {
if (m.error || !m.profit_table) {
try { console.warn("HISTORY", m.error && m.error.message); } catch (e) {}
return;
}
var list = m.profit_table.transactions || [];
st.trades = st.trades.filter(function (q) { return q.status === "OPEN" || q.t >= from * 1000; });
list.forEach(merge);
st.trades.sort(function (a, b) { return b.t - a.t; });
refresh();
if (list.length === 500) history(skip + 500);
});
}
setInterval(function () { history(); }, 60000);
function track(c) {
var hit = st.trades.filter(function (q) { return q.id !== null && String(q.id) === String(c.contract_id); })[0];
var over = !!(c.is_sold || c.is_expired || c.status === "won" || c.status === "lost");
if (!hit && !over && c.underlying_symbol) {
var born = +c.purchase_time || +c.date_start || Math.floor(Date.now() / 1000);
hit = { id: c.contract_id, t: born * 1000, sym: c.underlying_symbol, type: c.contract_type, amt: +c.buy_price || 0, dur: Math.max(0, (+c.date_expiry || born) - born), status: "OPEN", profit: null };
st.trades.unshift(hit);
}
if (hit && hit.status === "OPEN") {
if (+c.date_expiry) hit.exp = +c.date_expiry;
if (c.profit !== undefined && c.profit !== null) hit.live = +c.profit;
}
if (c.is_sold || c.status === "won" || c.status === "lost") {
clearTimeout(st.ht);
st.ht = setTimeout(function () { history(); }, 2000);
}
st.trades.forEach(function (r) {
if (r.id === null || String(r.id) !== String(c.contract_id) || r.profit !== null) return;
if (!(c.is_sold || c.status === "won" || c.status === "lost")) return;
r.profit = +c.profit || 0;
r.status = r.profit > 0 ? "WON" : "LOST";
});
renderPanel();
}
window._atAmt = function () { return STAKE; };
window._atSetAmt = function (v) {
var n = Math.round(Number(v) * 100) / 100;
if (!isFinite(n) || n < MIN_AMT) return false;
STAKE = n;
try { localStorage.setItem(AMT_KEY, String(n)); } catch (e) {}
return true;
};
function flash(t) {
st.lbl = t; refresh();
setTimeout(function () { if (st.lbl === t) { st.lbl = ""; refresh(); } }, 3000);
}
function rollDay() {
var d = new Date().toISOString().slice(0, 10);
if (st.day !== d) { st.day = d; st.pnl = 0; st.on = true; }
}
function send(o, cb) {
if (!st.ws || st.ws.readyState !== 1) return false;
o.req_id = st.rid++;
if (cb) st.cb[o.req_id] = cb;
st.ws.send(JSON.stringify(o));
return true;
}
function flushQ(ok) {
var q = st.q;
st.q = [];
q.forEach(function (f) { f(ok); });
}
function onPoc(c) {
if (!c || !c.contract_id) return;
track(c);
if (!(c.is_sold || c.is_expired || c.status === "won" || c.status === "lost")) { st.c[c.contract_id] = 1; return; }
if (!st.c[c.contract_id]) return;
delete st.c[c.contract_id];
refresh();
}
function connect() {
if (st.ws || st.conn || !st.token) return;
st.conn = true;
var hd = { "Deriv-App-ID": APP_ID, "Authorization": "Bearer " + st.token };
fetch(BASE + "/trading/v1/options/accounts", { headers: hd }).then(function (r) { return r.json(); }).then(function (j) {
var a = (j.data || []).filter(function (q) { return q.account_type === "demo"; })[0];
if (!a) throw new Error("no demo account");
return fetch(BASE + "/trading/v1/options/accounts/" + a.account_id + "/otp", { method: "POST", headers: hd });
}).then(function (r) { return r.json(); }).then(function (j) {
st.conn = false;
openWs(j.data.url);
}).catch(function () {
st.conn = false;
flushQ(false);
flash("AUTH");
if (st.on) setTimeout(connect, 5000);
});
}
function openWs(url) {
var w = new WebSocket(url);
st.ws = w;
st.ready = false;
w.onopen = function () {
st.ready = true;
send({ balance: 1, subscribe: 1 });
send({ proposal_open_contract: 1, subscribe: 1 });
st.trades.forEach(function (r) { if (r.status === "OPEN" && r.id !== null) send({ proposal_open_contract: 1, contract_id: r.id }); });
history();
flushQ(true);
refresh();
};
w.onmessage = function (ev) {
var m, f;
try { m = JSON.parse(ev.data); } catch (e) { return; }
if (m.msg_type === "proposal_open_contract") onPoc(m.proposal_open_contract);
if (m.balance && m.balance.balance !== undefined) {
st.bal = +m.balance.balance;
if (m.balance.currency) st.cur = m.balance.currency;
refresh();
}
f = m.req_id ? st.cb[m.req_id] : null;
if (f) { delete st.cb[m.req_id]; f(m); }
};
w.onclose = function () {
if (st.ws === w) { st.ws = null; st.ready = false; st.bal = null; }
flushQ(false);
if (st.on && st.token) setTimeout(connect, 3000);
};
}
function ready(cb) {
if (st.ws && st.ready) { cb(true); return; }
st.q.push(cb);
connect();
setTimeout(function () {
var i = st.q.indexOf(cb);
if (i >= 0) { st.q.splice(i, 1); cb(false); }
}, 8000);
}
window._atTrade = function (x) {
if (st.busy || !x) return;
rollDay();
if (!st.on) return;
if (Object.keys(st.c).length) return;
var sym = String(x.pair), type = _isBuyDir(x) ? "CALL" : "PUT";
if (window._drvPairs.indexOf(sym) < 0) return;
st.busy = true;
setTimeout(function () { st.busy = false; }, 10000);
ready(function (ok) {
var lf = _sigBoxLeft(x), dur = lf === null ? 0 : Math.floor(lf);
if (!ok || !st.on || dur <= 0) { st.busy = false; return; }
var amt = STAKE, rec = { id: null, t: Date.now(), sym: sym, type: type, amt: amt, dur: dur, status: "OPEN", profit: null };
var sent = send({
buy: "1", price: amt * 2,
parameters: { amount: amt, basis: "stake", contract_type: type, currency: st.cur, duration: dur, duration_unit: "s", underlying_symbol: sym }
}, function (m) {
st.busy = false;
if (m.error || !m.buy) {
try { console.warn("AUTO BUY", m.error && m.error.message); } catch (e) {}
rec.status = "ERR";
st.trades.unshift(rec);
flash("ERR");
return;
}
rec.id = m.buy.contract_id;
rec.exp = Math.floor(Date.now() / 1000) + dur;
st.trades = st.trades.filter(function (q) { return String(q.id) !== String(rec.id); });
st.trades.unshift(rec);
st.c[m.buy.contract_id] = 1;
setTimeout(function () { delete st.c[m.buy.contract_id]; }, (dur + 30) * 1000);
send({ proposal_open_contract: 1, contract_id: m.buy.contract_id, subscribe: 1 });
refresh();
});
if (!sent) st.busy = false;
});
};
window._atBal = function () { return st.lbl || "..."; };
window._atBalClick = function () {
if (!st.token) {
var t = window.prompt("Deriv API token");
if (!t || !t.trim()) return;
st.token = t.trim();
connect();
refresh();
return;
}
if (st.ws && st.ready) send({ balance: 1 });
else connect();
};
setInterval(function () { if (st.ws && st.ready) send({ ping: 1 }); }, 30000);
window._atTrade = function () {};
window._atBalClick = function () {};
window._atSetAmt = function (v) {
var n = Math.round(Number(v) * 100) / 100;
if (!isFinite(n) || n < MIN_AMT) return false;
srvControl({ action: "set_amount", amount: n }).then(function (res) {
if (res && res.ok) STAKE = n; else if (window._ucFlashErr) window._ucFlashErr("amt");
poll();
});
STAKE = n;
return true;
};
function poll() {
fetch("/trade", { cache: "no-store" }).then(function (r) { return r.json(); }).then(function (j) {
st.trades = Array.isArray(j.trades) ? j.trades : [];
st.sessions = j.sessions || null;
st.bal = j.bal; st.cur = j.cur; STAKE = j.stake;
if (j.mg) st.mg = j.mg;
window._srvTop = j.top || null; window._srvTopAt = Date.now();
window._srvLocks = Array.isArray(j.locked) ? j.locked : []; window._srvLocksAt = Date.now();
window._srvSlots = j.slots || null; window._srvSlotsAt = Date.now();
window._pay = j.pay || {};
window._srvWhy = j.why || {}; window._srvWhyAt = Date.now();
refresh();
}).catch(function () {});
}
setInterval(poll, 1000);
})();
window.onload = async function () {
bootLog("Connecting to server: " + TICK_SERVER);
var ok = await pollState();
bootLog(ok ? ("Connected — Feed: " + srvState.feedState + " | Pairs: " + ALL_PAIRS.length) : "Server waking up (retrying...)");
syncActiveChartPairs();
setInterval(pollState, 1000);
setInterval(syncActiveChartPairs, 1000);
setTimeout(function () {
var o = document.getElementById("bootOverlay");
if (o) o.style.display = "none";
}, ok ? 350 : 1800);
};
