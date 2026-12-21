// Admin key fetch interceptor and DPI hairline border helper.
(function () {
var f = window.fetch.bind(window);
window.fetch = async function (u, o) {
if (!/\/control$/.test(String(u))) return f(u, o);
var go = function () { return f(u, Object.assign({}, o, { headers: Object.assign({}, o.headers, { "x-admin-key": localStorage.getItem("adminKey") || "" }) })); };
var r = await go();
if (r.status === 401) { var k = prompt("Admin key"); if (k) { localStorage.setItem("adminKey", k.trim()); r = await go(); } }
return r;
};
})();

(function () {
var root = document.documentElement, BASE = 1.5, bw = BASE, last = 0;
try { BASE = parseFloat(getComputedStyle(root).getPropertyValue("--bw")) || 1.5; bw = BASE; } catch (e) {}
function fit() {
var dpr = window.devicePixelRatio || 1;
var n = Math.max(1, Math.round(BASE * dpr - 0.001));
var v = Math.ceil(n / dpr * 64) / 64;
if (v === last) return;
last = v; bw = v;
try { root.style.setProperty("--bw", v + "px"); } catch (e1) {}
try { if (window.parent && window.parent !== window) window.parent.document.documentElement.style.setProperty("--bw", v + "px"); } catch (e2) {}
if (window.tcRedraw) window.tcRedraw();
}
fit();
window.addEventListener("resize", fit);
var d = window.CanvasRenderingContext2D && Object.getOwnPropertyDescriptor(CanvasRenderingContext2D.prototype, "lineWidth");
if (d && d.set) {
Object.defineProperty(CanvasRenderingContext2D.prototype, "lineWidth", {
configurable: true, enumerable: d.enumerable, get: d.get,
set: function () { d.set.call(this, bw); }
});
}
})();
