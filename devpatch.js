'use strict';
/* devpatch.js - the in-app patch engine for WALLSPECTRUM (replaces patcher.py).
 *
 * Direct Modular File workflow: payload (auto-selected full modular files matching the prompt) ->
 * AI reply -> find-and-replace blocks -> guards -> atomic save + verify -> auto-push -> reload/restart -> undo.
 *
 * SAFETY RULES (do not weaken):
 *   - OFF unless DEV_PATCH=1. Needs a secret (DEV_SECRET, 16+ chars) sent as the x-dev-secret header.
 *   - Local only unless DEV_ALLOW_REMOTE=1 (set that on Render, together with a long DEV_SECRET).
 *   - This file, supervisor.js and public/dev.html are PROTECTED: the tool can never patch them.
 *     They are the recovery layer. Change them through git only.
 *   - Server-side patches must pass a boot canary (the patched server is started on a scratch port with
 *     the network and the trader switched off) before anything is written.
 *   - Front/back parity guard blocks one-sided patches that alter shared signal/lock/state logic.
 *   - Any parse, ambiguity, syntax, parity, reference, canary, or write/verify error rejects the patch
 *     completely and reverts instantly so only verified healthy code reaches disk or GitHub.
 *   - server.js loads this file inside try/catch, so a bug here can never stop the bot.
 *
 * Env: DEV_PATCH, DEV_SECRET, DEV_ALLOW_REMOTE, GH_TOKEN, GH_REPO (owner/repo), GH_BRANCH (default main),
 *      DEV_AUTO_PUSH=0 (turn off automatic push after a healthy patch; ON by default),
 *      DEV_AUTO_STABLE=0 (turn off the 10-minute auto "stable" mark), DEV_SKIP_CANARY=1 (tests only),
 *      DEV_SKIP_PARITY=1 (bypass dual-end parity guard if explicitly needed).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const vm = require('vm');
const cp = require('child_process');
let contextGraphMod = null;
try { contextGraphMod = require('./context-graph'); } catch (e) { contextGraphMod = null; }
let unifiedCodec = null;
try { unifiedCodec = require('./unified-codec'); } catch (e) { unifiedCodec = null; }

const ROOT = __dirname;
const ENABLED = process.env.DEV_PATCH !== '0';
const ALLOW_REMOTE = process.env.DEV_ALLOW_REMOTE !== '0';
const NO_SECRET = process.env.DEV_NO_SECRET !== '0';
const AUTO_PUSH = process.env.DEV_AUTO_PUSH !== '0';
const ON_RENDER = !!process.env.RENDER;
const SUPERVISED = process.env.DEV_SUPERVISED === '1';
const BOOT_ID = crypto.randomBytes(6).toString('hex');
const DIR = path.join(ROOT, '.devpatch');
const BLOBS = path.join(DIR, 'blobs');
const HIST_FILE = path.join(DIR, 'history.json');
const PENDING = path.join(DIR, 'pending.json');
const RESTART_FLAG = path.join(DIR, 'restart.flag');
const LAST_ERR = path.join(DIR, 'last-error.json');
const SECRET_FILE = path.join(DIR, 'secret.txt');
const KEYS_FILE = path.join(DIR, 'keys.json');
const DEFAULT_KEYS_FB_URL = 'https://system-data-bf026-default-rtdb.asia-southeast1.firebasedatabase.app/splitView/keys.json';
const KEYS_FB_URL = String(
  process.env.KEYS_FB_URL ||
  (process.env.FIREBASE ? String(process.env.FIREBASE).replace(/\/+$/, '') + '/splitView/keys.json' : DEFAULT_KEYS_FB_URL)
).trim();

let GH_TOKEN = String(process.env.GH_TOKEN || '').trim();
let GH_REPO = String(process.env.GH_REPO || '').trim();
let GH_BRANCH = String(process.env.GH_BRANCH || 'main').trim() || 'main';
const GH_API = String(process.env.GH_API_BASE || 'https://api.github.com').replace(/\/+$/, '');

// Files the tool may never create, overwrite or delete (the recovery layer + launchers + lock file + dot dirs)
const PROTECTED = /^(devpatch\.js|unified-codec\.js|supervisor\.js|public\/dev\.html|start\.(bat|sh)|start_patcher\.bat|patcher\.py|package-lock\.json|config\.js)$|^(\.|node_modules\/|backups\/|pull_backups\/|_to_delete\/)/;
const TEXT_RE = /\.(js|html|json|css)$/i;
const SKIP_DIRS = { '.git': 1, 'node_modules': 1, '.devpatch': 1, 'backups': 1, 'pull_backups': 1, '_to_delete': 1 };

const DEV_SPLIT = '===' + 'SPLIT' + '===';
const DEV_BLOCK = '===' + 'BLOCK' + '===';
const DEV_DELETE = '===' + 'DELETE' + '===';

const LOG = [];
function emitBridge(eventType, payload) {
  try {
    if (typeof global !== 'undefined' && typeof global.__DEV_BRIDGE_EMIT === 'function') {
      global.__DEV_BRIDGE_EMIT(eventType, payload || {});
    }
  } catch (e) { /* ignore */ }
}
function dlog(kind, msg) {
  const line = new Date().toTimeString().slice(0, 8) + ' ' + kind + ' ' + String(msg).slice(0, 400);
  LOG.push(line);
  if (LOG.length > 200) LOG.shift();
  try { console.log('[DEVPATCH] ' + kind + ' ' + String(msg).slice(0, 300)); } catch (e) { /* ignore */ }
}

// ---------- shared state used by the copied engine code ----------
let devWorkspace = {};
let devFailOld = '';
let devHist = { undo: [], redo: [] };
let CLIENT_ERRS = [];
function devSessionErrors() { return CLIENT_ERRS; }

// ---------- the patch-format prompt (Direct Modular File Mode â€” no indexing, no @parts) ----------
const SUPER_PROMPT = [
  '[Give me the result as Find-and-Replace blocks for a modular Node.js trading-data bot (server.js, src/*.js, engine.js, autotrade.js, settings.js, botsettings.js, public/index.html (all page code and styles are inside it), package.json).',
  'DIRECT MODULAR FILE MODE (NO INDEXING, NO @parts): the relevant modular files for this prompt are ALREADY attached in full below. Do NOT ask for @partN chunks and do NOT reply with an index step â€” write the complete Find-and-Replace patch directly in ONE pass.',
  'FORMAT: the WHOLE patch goes in ONE fenced code block (triple backticks). The first line inside the fence is the FILE header, and the fence contains ONLY headers, OLD code, ' + DEV_SPLIT + ' lines, NEW code and ' + DEV_BLOCK + ' lines, never a sentence:',
  '==== FILE: src/http-routes.js ====',
  '(OLD code, copied exactly from the code shown, unique inside that file, with 6-8 lines of unchanged context)',
  DEV_SPLIT,
  '(NEW code, same context lines kept)',
  'Several independent fixes: keep them all inside the same single fenced code block and separate the blocks with ' + DEV_BLOCK + ' on its own line. Every block needs its own FILE header. If any block fails, NOTHING is applied.',
  'New file: put its path in the FILE header, leave the OLD part empty and write the whole file after the ' + DEV_SPLIT + ' line. Delete a file: empty OLD and the single line ' + DEV_DELETE + ' after the split line. Files in subfolders are addressed by path, for example src/http-routes.js or public/index.html.',
  'The 11 Surgery Scenarios You Must Handle:',
  'Scenario 1 (The Swap): changing one value or line for another.',
  'Scenario 2 (The Excision): deleting code while keeping the rest of the file clean.',
  'Scenario 3 (The Injection): bolting new features onto existing code.',
  'Scenario 4 (The Interceptor): adding a safety check or a rule inside an existing process.',
  'Scenario 5 (The Migration): moving a button or a piece of logic from one place to another.',
  'Scenario 6 (The Refactor): rewriting a complex formula or loop to make it faster.',
  'Scenario 7 (The Sweep): renaming a word/variable everywhere it appears.',
  'Scenario 8 (The Database Bump): updating saved data settings so the app does not crash on old info.',
  'Scenario 9 (The Link Shift): changing where the app connects to (APIs, URLs, tokens).',
  'Scenario 10 (The Sync): when you change one side of a pair (server.js / src/*.js / engine.js / autotrade.js / settings.js and public/index.html / public/js/bridge-client.js, an endpoint or shared state/lock/signal contract), you MUST also update the other side in the SAME patch.',
  'Scenario 11 (The Layer Fix): fixing UI issues where things are hidden or unclickable.',
  'HARDCORE DUAL-END PARITY RULE (enforced by engine guard): whenever a request affects signal scanning, locking, lock slots (buy/buy2/sell/sell2), REV/MOM filtering, thresholds (80% / LOCK_MIN_PCT), persistence, table signal selection/caps, auto-trading rules, or /state /status /scan /control /ticks data, you MUST inspect and patch BOTH backend (server.js / src/*.js / engine.js / autotrade.js / settings.js) AND frontend (public/index.html / public/js/bridge-client.js) together in the SAME single patch. Never patch only one side. Only if a required file is NOT attached below, reply with ONLY its @filepath (for example @src/http-routes.js or @public/js/chart.js) and NO patch. Never emit a no-op block where NEW equals OLD (rejected by engine).',
  'If any variable is declared with const or let inside a function or block that gets re-executed, move the declaration outside or convert it to var. Never declare the same identifier twice in the same scope.',
  'Backend files (server.js, src/*.js, engine.js, autotrade.js, settings.js, package.json) need a server restart/redeploy (the tool tests them with a boot canary first). Frontend files (public/*) only reload the page. Never touch devpatch.js, supervisor.js or public/dev.html: they are protected. Never put a line longer than 3000 characters or a base64 blob in a patch.',
  'OUTPUT RULE (strict, the tool reads your reply by machine): your reply is exactly ONE fenced code block with the whole patch in it, preceded by at most ONE plain sentence naming the confirmed cause. Nothing at all after the fence and nothing between fences. Never put prose, comments about the patch, warnings, error messages or annotations inside the fence. A patch written outside a fenced code block is rejected. If you have a concern about the existing code, state it in that one plain sentence BEFORE the fence, never inside it.',
  'ROOT-CAUSE RULE: never patch from a guess. Before any patch, trace the cause end to end: what produces the behaviour, what calls, overrides, saves or restores it, and what runs it at startup. Only if a needed modular file is missing from the attached files, reply with ONLY its @filepath (never @partN) and NO patch. Once confirmed, give ONE definitive set of blocks (no alternatives, no apply-this-if options) and put one plain sentence naming the confirmed cause before the code.',
  'LIVE TRADER RULE: this server may place demo trades. Never change stake, account type, or anything that could place orders unless the request says so explicitly.',
  'Before you give me the solution, double-check that you have not left any bracket } or parenthesis ) unclosed.]'
].join('\n') + '\n';

function sha(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }

// =====================================================================================================
// The patch engine: block parser, find-and-replace matcher, direct modular file selector, labels.
// Pure functions over devWorkspace ({ 'path': 'text with \n line ends' }). No DOM, no network.
// =====================================================================================================
const MAX_DIRECT_CHARS = 85000;  // max total chars of auto-selected modular files in one payload (safe for AI editors & EXT OS)
const MAX_DIRECT_FILES = 4;      // max auto-selected modular files (explicitly requested files always included)

function normNL(s) { return String(s == null ? '' : s).replace(/\r\n?/g, '\n'); }
function trimBlankEdges(s) { return s.replace(/^(?:[ \t]*\n)+/, '').replace(/(?:\n[ \t]*)+$/, ''); }
function lineNorm(s) { return s.replace(/\s+/g, ' ').trim(); }
function countOcc(hay, needle) { let n = 0, i = 0; while ((i = hay.indexOf(needle, i)) >= 0) { n++; i += 1; } return n; }

// ---------- parsing ----------
function devFences(text) {
  const out = [];
  let cur = null;
  normNL(text).split('\n').forEach(function (ln) {
    const t = ln.trim();
    if (cur === null) { if (/^```/.test(t)) cur = []; return; }
    if (t === '```') { out.push(cur.join('\n')); cur = null; return; }
    cur.push(ln);
  });
  if (cur && cur.length) out.push(cur.join('\n'));   // fence never closed
  return out;
}

// Returns [{ filename, oldCode, newCode, error? }]. Accepts a whole AI reply (fenced) or the bare text a
// "copy code" button gives (no fences).
function parseAllBlocks(text) {
  text = normNL(text);
  let body;
  const fenced = devFences(text).filter(function (f) { return f.indexOf(DEV_SPLIT) >= 0; });
  if (fenced.length) body = fenced.join('\n' + DEV_BLOCK + '\n');
  else {
    body = text;
    const h = body.search(/^[ \t]*={2,}[ \t]*FILE:/mi);
    if (h > 0) body = body.slice(h);
  }
  const HDR = /^\s*={2,}\s*FILE:\s*(.+?)\s*={2,}\s*$/i;
  const blocks = [];
  let cur = null;
  function open(fn) { cur = { filename: fn || '', old: [], neu: [], split: false, error: '' }; }
  function flush() {
    if (!cur) return;
    const o = trimBlankEdges(cur.old.join('\n')), n = trimBlankEdges(cur.neu.join('\n'));
    if (cur.error) blocks.push({ filename: cur.filename, oldCode: o, newCode: n, error: cur.error });
    else if (cur.split) blocks.push({ filename: cur.filename, oldCode: o, newCode: n });
    else if (o.trim()) blocks.push({ filename: cur.filename, oldCode: o, newCode: '', error: 'This block has no ' + DEV_SPLIT + ' line.' });
    cur = null;
  }
  body.split('\n').forEach(function (ln) {
    const t = ln.trim();
    if (t === DEV_BLOCK) { flush(); return; }
    const m = HDR.exec(ln);
    if (m) { flush(); open(m[1].replace(/\\/g, '/').replace(/^\.?\//, '')); return; }
    if (t === DEV_SPLIT) {
      if (!cur) open('');
      if (cur.split) { cur.error = 'Malformed block: duplicate ' + DEV_SPLIT + ' line without a ' + DEV_BLOCK + ' separator.'; return; }
      cur.split = true;
      return;
    }
    if (!cur) { if (!t) return; open(''); }
    (cur.split ? cur.neu : cur.old).push(ln);
  });
  flush();
  return blocks;
}

// ---------- applying one block to devWorkspace ----------
function devFindFile(old) {
  const names = Object.keys(devWorkspace);
  if (names.length === 1) return { file: names[0] };
  const hits = names.filter(function (f) { return devWorkspace[f].indexOf(old) >= 0; });
  if (hits.length === 1) return { file: hits[0] };
  if (hits.length > 1) return { error: 'Ambiguous: the OLD code appears in several files (' + hits.join(', ') + '). Add a ==== FILE: name ==== header.', code: 'AMBIGUOUS' };
  return { error: 'Chunk not found: no file contains the OLD code. Add a ==== FILE: name ==== header and copy OLD exactly from the code shown.', code: 'NOT_FOUND' };
}

function devApplyBlock(b) {
  if (b.error) return { success: false, error: b.error, code: 'PARSE_ERROR' };
  const old = normNL(b.oldCode), neu = normNL(b.newCode);
  let f = b.filename || '';

  // new file / delete file: OLD is empty
  if (!old.trim()) {
    if (!f) return { success: false, error: 'A new-file or delete block needs a ==== FILE: name ==== header.', code: 'PARSE_ERROR' };
    if (!TEXT_RE.test(f) || PROTECTED.test(f) || !safeRel(f)) return { success: false, error: f + ' cannot be created or deleted by the tool (only .js .html .json .css files inside the project, never a protected file).', code: 'PROTECTED' };
    if (neu.trim() === DEV_DELETE) {
      if (!Object.prototype.hasOwnProperty.call(devWorkspace, f)) return { success: false, error: 'Cannot delete ' + f + ': file not found.', code: 'FILE_NOT_FOUND' };
      delete devWorkspace[f];
      return { success: true };
    }
    if (Object.prototype.hasOwnProperty.call(devWorkspace, f)) return { success: false, error: f + ' already exists: a new-file block must have an empty OLD. Use OLD code to edit an existing file.', code: 'FILE_EXISTS' };
    if (!neu.trim()) return { success: false, error: 'The new file ' + f + ' is empty.', code: 'PARSE_ERROR' };
    devWorkspace[f] = neu.replace(/\n*$/, '\n');
    return { success: true };
  }

  // edit
  if (!f) {
    const r = devFindFile(old);
    if (r.error) { devFailOld = old; return { success: false, error: r.error, code: r.code || 'NOT_FOUND' }; }
    f = r.file;
  }
  if (!Object.prototype.hasOwnProperty.call(devWorkspace, f)) return { success: false, error: 'File not found: ' + f + '. Files: ' + Object.keys(devWorkspace).join(', '), code: 'FILE_NOT_FOUND' };
  const text = devWorkspace[f];
  devFailOld = old;

  const n = countOcc(text, old);
  if (n === 1) {
    const i = text.indexOf(old);
    devWorkspace[f] = text.slice(0, i) + neu + text.slice(i + old.length);
    devFailOld = '';
    return { success: true };
  }
  if (n > 1) return { success: false, error: 'Ambiguous: the OLD code appears ' + n + ' times in ' + f + '. Add more unchanged context lines so it is unique.', code: 'AMBIGUOUS' };

  // forgiving pass: ignore indentation, trailing spaces and blank-line differences (still needs a unique match)
  const oL = old.split('\n'), tL = text.split('\n');
  const oS = oL.map(lineNorm).filter(Boolean);
  const tN = tL.map(lineNorm);
  const idx = [];
  tN.forEach(function (l, i) { if (l) idx.push(i); });
  if (oS.length) {
    const hits = [];
    for (let s = 0; s + oS.length <= idx.length; s++) {
      let ok = true;
      for (let k = 0; k < oS.length; k++) { if (tN[idx[s + k]] !== oS[k]) { ok = false; break; } }
      if (ok) hits.push(s);
    }
    if (hits.length > 1) return { success: false, error: 'Ambiguous: the OLD code (ignoring spaces) appears ' + hits.length + ' times in ' + f + '. Add more unchanged context lines so it is unique.', code: 'AMBIGUOUS' };
    if (hits.length === 1) {
      if (oS.length < 3 && oS.join('').length < 40) return { success: false, error: 'Low confidence: the OLD code in ' + f + ' only matches when spaces are ignored and it is too short to trust. Copy it exactly and add more unchanged context lines.', code: 'LOW_CONFIDENCE' };
      const a = idx[hits[0]], z = idx[hits[0] + oS.length - 1];
      let nl = neu.split('\n');
      const fi = /^[ \t]*/.exec(tL[a])[0];
      const oi = /^[ \t]*/.exec(oL.filter(function (l) { return l.trim(); })[0])[0];
      if (fi !== oi) {
        if (fi.slice(0, oi.length) === oi) { const add = fi.slice(oi.length); nl = nl.map(function (l) { return l.trim() ? add + l : l; }); }
        else if (oi.slice(0, fi.length) === fi) { const cut = oi.slice(fi.length); nl = nl.map(function (l) { return l.indexOf(cut) === 0 ? l.slice(cut.length) : l; }); }
      }
      tL.splice.apply(tL, [a, z - a + 1].concat(nl));
      devWorkspace[f] = tL.join('\n');
      devFailOld = '';
      return { success: true };
    }
    let near = -1;
    for (let i = 0; i < tN.length; i++) { if (tN[i] === oS[0]) { near = i; break; } }
    return { success: false, error: 'Chunk not found in ' + f + ': the OLD code does not match the file' + (near >= 0 ? ' (its first line is at line ' + (near + 1) + ', so a later line differs)' : ' (its first line is not in the file)') + '. Copy OLD exactly from the code shown.', code: 'NOT_FOUND' };
  }
  return { success: false, error: 'Chunk not found: the OLD code is empty.', code: 'NOT_FOUND' };
}

function devDescribe(f, a, b) {
  if (a == null) return 'new ' + f + ' (' + String(b).split('\n').length + ' lines)';
  if (b == null) return 'deleted ' + f;
  const x = a.split('\n'), y = b.split('\n');
  let p = 0;
  while (p < x.length && p < y.length && x[p] === y[p]) p++;
  let s = 0;
  while (s < x.length - p && s < y.length - p && x[x.length - 1 - s] === y[y.length - 1 - s]) s++;
  return f + ' (+' + (y.length - p - s) + ' -' + (x.length - p - s) + ', near line ' + (p + 1) + ')';
}

// ---------- direct modular file selector (replaces INDEX MODE & @parts) ----------
function sortFiles(list) {
  function rank(f) {
    if (f === 'server.js') return 0;
    if (f.indexOf('src/') === 0) return 1;
    if (f.indexOf('public/') !== 0) return 2;
    if (f === 'public/index.html') return 3;
    if (f.indexOf('public/css/') === 0) return 4;
    if (f.indexOf('public/js/') === 0) return 5;
    return 6;
  }
  return list.slice().sort(function (a, b) {
    return rank(a) - rank(b) || (a < b ? -1 : (a > b ? 1 : 0));
  });
}

function fileTopSymbols(text) {
  const out = [];
  const lines = String(text || '').split('\n');
  for (let i = 0; i < lines.length && out.length < 12; i++) {
    const m = /^\s{0,4}(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/.exec(lines[i])
      || /^(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/.exec(lines[i]);
    if (m && out.indexOf(m[1]) < 0) out.push(m[1]);
  }
  return out;
}

function fileSummary(f, text) {
  const lines = String(text || '').split('\n').length;
  const kb = (Math.round(String(text || '').length / 100) / 10).toFixed(1);
  const syms = fileTopSymbols(text);
  return '@' + f + ' (' + lines + 'L, ' + kb + 'k)' + (syms.length ? ' : ' + syms.slice(0, 8).join(', ') : '');
}

function fileTags(s) {
  const out = [];
  (String(s || '').match(/@[\w./$-]+/g) || []).forEach(function (t) {
    const n = t.slice(1).replace(/[.,;:!?)]+$/, '');
    if (n && out.indexOf(n) < 0) out.push(n);
  });
  return out;
}

function resolveTagToFiles(tag, allFiles) {
  const raw = String(tag || '').replace(/^@/, '').replace(/\\/g, '/').replace(/^\.?\//, '');
  const lo = raw.toLowerCase();
  if (!lo || lo === 'all' || lo === 'auto') return allFiles.slice();
  const exact = allFiles.filter(function (f) { return f.toLowerCase() === lo; });
  if (exact.length) return exact;
  const byBase = allFiles.filter(function (f) {
    const base = f.split('/').pop().toLowerCase();
    const stem = base.replace(/\.[^.]+$/, '');
    return lo === base || lo === stem || f.toLowerCase().endsWith('/' + lo) || f.toLowerCase().endsWith('/' + lo + '.js');
  });
  return byBase;
}

function devKnownTag(t) {
  const name = String(t || '').replace(/^@/, '').replace(/[.,;:!?)]+$/, '');
  const lo = name.toLowerCase();
  if (!lo || lo === 'all' || lo === 'auto') return true;
  return resolveTagToFiles(name, Object.keys(devWorkspace)).length > 0;
}

const DOMAIN_RULES = [
  { re: /\b(chart|canvas|tcpro|tc\b|pro\b|zoom|pan|crosshair|candle|plot|axis|gridline|redraw|price\s*line|marker)\b/i, files: ['public/index.html'] },
  { re: /\b(css|style|color|colour|theme|font|border|radius|layout|height|width|padding|margin|mobile|responsive|ui|look|design|background|dark|light|hide|show|overlap)\b/i, files: ['public/index.html'] },
  { re: /\b(table|row|rows|peak|peaks|rev\b|mom\b|badge|hit\s*soon|missed|broker|olymp|quotex|pocket|copy|signal\s*list|age|eta)\b/i, files: ['public/index.html', 'autotrade.js', 'engine.js'] },
  { re: /\b(scan|scanner|worker|cycle|minc|maxc|scanint|ssmin|r0|r0only|session|streak|rank|champion|_champplan|lock|pct|winrate|signal)\b/i, files: ['engine.js', 'autotrade.js', 'public/index.html', 'settings.js'] },
  { re: /\b(autotrade|auto\s*trade|trade|trader|stake|amount|balance|profit|loss|maxloss|mindur|minduration|buy|call|put|contract|pnl|day\s*history|atpanel|atday|atlive)\b/i, files: ['autotrade.js', 'public/index.html', 'settings.js', 'src/http-routes.js'] },
  { re: /\b(bar|pill|rangepill|tradepill|control|drag|reorder|inline|pairs?\s*modal|admin\s*key|button|toolbar|mergebar)\b/i, files: ['public/index.html', 'settings.js', 'src/http-routes.js'] },
  { re: /\b(setting|settings|default|defaults|botsettings|firebase|reset|schema|persist)\b/i, files: ['settings.js', 'botsettings.js', 'src/http-routes.js', 'public/index.html'] },
  { re: /\b(tick|ticks|batch|delta|sync|poll|state|rollover|buffer|preroll|pre-roll|seq|bootoverlay)\b/i, files: ['src/tick-store.js', 'src/http-routes.js', 'public/index.html'] },
  { re: /\b(backfill|gap|gaps|ticks_history|history\s*fetch|chunk|retry)\b/i, files: ['src/backfill.js', 'src/tick-store.js', 'src/market-hours.js'] },
  { re: /\b(ws|websocket|live\s*feed|deriv|reconnect|subscribe|ping|socket)\b/i, files: ['src/live-feed.js', 'src/constants.js', 'src/market-hours.js'] },
  { re: /\b(fx|forex|metal|gold|xau|xag|holiday|weekend|closed|market\s*hours)\b/i, files: ['src/market-hours.js', 'src/constants.js'] },
  { re: /\b(monitor|status|cpu|ram|rss|lag|uptime|events?)\b/i, files: ['src/monitor-page.js', 'src/http-routes.js', 'src/tick-store.js'] },
  { re: /\b(http|route|routes|endpoint|server|port|static|gzip|etag|cors|startup|shutdown|redirect|dev)\b/i, files: ['src/http-routes.js', 'server.js'] }
];

const PARITY_PAIRS = [
  ['engine.js', 'public/index.html'],
  ['autotrade.js', 'public/index.html'],
  ['settings.js', 'public/index.html'],
  ['src/http-routes.js', 'public/index.html']
];

const STOP_WORDS = {
  the: 1, and: 1, for: 1, with: 1, that: 1, this: 1, from: 1, into: 1, your: 1, our: 1,
  have: 1, has: 1, had: 1, are: 1, was: 1, were: 1, will: 1, would: 1, should: 1, could: 1,
  make: 1, fix: 1, add: 1, change: 1, update: 1, remove: 1, delete: 1, please: 1, want: 1,
  need: 1, only: 1, when: 1, where: 1, what: 1, how: 1, why: 1, also: 1, just: 1, like: 1,
  more: 1, less: 1, some: 1, all: 1, any: 1, not: 1, but: 1, can: 1, get: 1, set: 1, use: 1,
  file: 1, files: 1, code: 1, modular: 1, patch: 1, bot: 1
};

function selectFilesForPrompt(instruction, ws, flags) {
  flags = flags || {};
  const allFiles = sortFiles(Object.keys(ws || {}));
  if (!allFiles.length) return [];
  const text = String(instruction || '').trim();
  if (!text) {
    const coreEmpty = ['server.js', 'src/http-routes.js', 'public/index.html'];
    const basePicked = [];
    let baseChars = 0;
    coreEmpty.forEach(function (f) {
      if (f in ws && baseChars + ws[f].length <= MAX_DIRECT_CHARS) {
        basePicked.push(f);
        baseChars += ws[f].length;
      }
    });
    return basePicked.length ? sortFiles(basePicked) : allFiles.slice(0, MAX_DIRECT_FILES);
  }

  const tags = fileTags(text);
  if (tags.some(function (t) { const lo = t.toLowerCase(); return lo === 'all' || lo === 'auto'; })) {
    return allFiles;
  }

  const explicit = [];
  function addExplicit(f) {
    if (f && ws[f] != null && explicit.indexOf(f) < 0) explicit.push(f);
  }

  // 1. Explicit @file tags
  tags.forEach(function (t) {
    resolveTagToFiles(t, allFiles).forEach(addExplicit);
  });

  // 2. Plain filename / path mentions inside prompt text (e.g. "chart.js", "src/http-routes.js", "app.css")
  const loText = text.toLowerCase();
  allFiles.forEach(function (f) {
    const fLo = f.toLowerCase();
    const base = fLo.split('/').pop();
    if (loText.indexOf(fLo) >= 0 || loText.indexOf(base) >= 0) addExplicit(f);
  });

  // If this is a delta follow-up (AI requested specific @file(s)) or prompt is ONLY @file tags, return exact matches
  const stripped = text.replace(/@[\w./$-]+/g, ' ').trim();
  if (explicit.length && (flags.delta === true || !stripped)) {
    return sortFiles(explicit);
  }

  // 3. Score every file by domain rules + exact identifier/route/CSS-selector hits + keyword matches
  const scores = {};
  allFiles.forEach(function (f) { scores[f] = 0; });
  explicit.forEach(function (f) { scores[f] += 100; });

  DOMAIN_RULES.forEach(function (rule) {
    if (rule.re.test(text)) {
      rule.files.forEach(function (f, idx) {
        if (f in scores) scores[f] += (24 - idx * 3);
      });
    }
  });

  const exactTokens = (text.match(/(?:\/[a-z][\w-]*|[#.][A-Za-z_][\w-]*|\b[A-Za-z_][\w$]{2,}\b)/g) || [])
    .filter(function (tok, i, arr) { return arr.indexOf(tok) === i && !STOP_WORDS[tok.toLowerCase()]; })
    .slice(0, 24);

  allFiles.forEach(function (f) {
    const body = ws[f] || '';
    const bodyLo = body.toLowerCase();
    exactTokens.forEach(function (tok) {
      const tLo = tok.toLowerCase();
      if (tok.charAt(0) === '/' || tok.charAt(0) === '#' || tok.charAt(0) === '.' || /[A-Z_]/.test(tok)) {
        if (body.indexOf(tok) >= 0) scores[f] += 14;
        else if (bodyLo.indexOf(tLo) >= 0) scores[f] += 6;
      } else if (tLo.length >= 4 && bodyLo.indexOf(tLo) >= 0) {
        scores[f] += 4;
      }
    });
  });

  // 4. Pick explicit files first, then highest-scoring modular files within budget
  const picked = explicit.slice();
  let totalChars = picked.reduce(function (sum, f) { return sum + (ws[f] ? ws[f].length : 0); }, 0);

  const ranked = allFiles
    .filter(function (f) { return picked.indexOf(f) < 0 && scores[f] > 0; })
    .sort(function (a, b) { return scores[b] - scores[a] || (ws[a].length - ws[b].length); });

  for (let i = 0; i < ranked.length; i++) {
    const f = ranked[i];
    if (picked.length >= MAX_DIRECT_FILES) break;
    const len = ws[f].length;
    if (picked.length > 0 && totalChars + len > MAX_DIRECT_CHARS) continue;
    picked.push(f);
    totalChars += len;
  }

  // 5. Dual-end parity auto-pairing: if one end of a shared pair is selected, bring its counterpart along
  PARITY_PAIRS.forEach(function (pair) {
    const a = pair[0], b = pair[1];
    if (!(a in ws) || !(b in ws)) return;
    const hasA = picked.indexOf(a) >= 0, hasB = picked.indexOf(b) >= 0;
    if (hasA && !hasB && totalChars + ws[b].length <= MAX_DIRECT_CHARS + 20000) {
      picked.push(b); totalChars += ws[b].length;
    } else if (hasB && !hasA && totalChars + ws[a].length <= MAX_DIRECT_CHARS + 20000) {
      picked.push(a); totalChars += ws[a].length;
    }
  });

  // 6. Fallback if prompt had no recognizable keywords: attach core modular files directly (never INDEX MODE)
  if (!picked.length) {
    const core = ['server.js', 'src/http-routes.js', 'public/index.html'];
    core.forEach(function (f) {
      if (f in ws && picked.length < MAX_DIRECT_FILES && picked.indexOf(f) < 0 && totalChars + ws[f].length <= MAX_DIRECT_CHARS) {
        picked.push(f); totalChars += ws[f].length;
      }
    });
    if (!picked.length) return allFiles.slice(0, MAX_DIRECT_FILES);
  }

  return sortFiles(picked);
}

function selectFilesForOld(oldCode, ws) {
  const allFiles = sortFiles(Object.keys(ws || {}));
  const want = String(oldCode || '').split('\n')
    .map(function (l) { return l.trim(); })
    .filter(function (l, i, a) { return l.length >= 10 && a.indexOf(l) === i; })
    .sort(function (a, b) { return b.length - a.length; })
    .slice(0, 12);
  if (!want.length) return [];
  return allFiles
    .map(function (f) { return { f: f, s: want.filter(function (l) { return ws[f].indexOf(l) >= 0; }).length }; })
    .filter(function (x) { return x.s > 0; })
    .sort(function (a, b) { return b.s - a.s; })
    .slice(0, 3)
    .map(function (x) { return x.f; });
}

function formatDirectSource(selected, ws) {
  const allFiles = sortFiles(Object.keys(ws || {}));
  const sel = sortFiles((selected || []).filter(function (f) { return ws && ws[f] != null; }));
  if (!sel.length) return '(no project files)';
  let out = 'DIRECT MODULAR CODE (' + sel.length + ' of ' + allFiles.length + ' files attached in full â€” patch directly in one pass):\n\n';
  out += sel.map(function (f) { return '==== FILE: ' + f + ' ====\n' + ws[f]; }).join('\n\n');
  const rest = allFiles.filter(function (f) { return sel.indexOf(f) < 0; });
  if (rest.length) {
    out += '\n\nOTHER MODULAR FILES (not attached):\n' + rest.map(function (f) { return fileSummary(f, ws[f]); }).join('\n');
    out += '\nIf you need one of these files before patching, reply with ONLY its @filepath (e.g. @' + rest[0] + ') and NO patch.';
  }
  return out;
}

function devFmtErr(e) {
  let s = '- ' + String(e.m || e.message || '').slice(0, 300);
  if (e.f) s += ' [' + e.f + (e.l ? ':' + e.l + (e.c ? ':' + e.c : '') : '') + ']';
  return s;
}

const SHARED_SYMS = ['buyTop', 'sellTop', 'buy2', 'sell2', 'lockPct', 'LOCK_MIN_PCT', 'LOCK_SLOTS', 'evalSignalPlan', 'ssBounds', 'ssRow', 'handleControl', 'getSnapshot', 'payouts', 'consoleLogs', '_champPlan', '_lsWorkerMain'];
// server paths and shared contract symbols that both backend and frontend modules use
function devLinks(ws) {
  const re = /['"`](\/[A-Za-z][\w\-./]*)['"`]/g;
  const map = {};
  sortFiles(Object.keys(ws || {})).forEach(function (f) {
    const side = f.indexOf('public/') === 0 ? 'page' : (/\.js$/i.test(f) ? 'server' : '');
    if (!side) return;
    const t = ws[f] || '';
    let m;
    re.lastIndex = 0;
    while ((m = re.exec(t))) {
      const e = map[m[1]] || (map[m[1]] = { server: {}, page: {} });
      e[side][f] = 1;
    }
    SHARED_SYMS.forEach(function (sym) {
      if (new RegExp('\\b' + sym + '\\b').test(t)) {
        const e = map[sym] || (map[sym] = { server: {}, page: {} });
        e[side][f] = 1;
      }
    });
  });
  return Object.keys(map)
    .filter(function (p) { return Object.keys(map[p].server).length && Object.keys(map[p].page).length; })
    .slice(0, 20)
    .map(function (p) {
      const cut = function (o) { const k = Object.keys(o); return k.slice(0, 4).join(', ') + (k.length > 4 ? ' +' + (k.length - 4) : ''); };
      return p + '  server: ' + cut(map[p].server) + '  page: ' + cut(map[p].page);
    });
}

function devExtras(instruction, links) {
  const out = [];
  if (links && links.length) out.push('CROSS-FILE LINKS (paths and shared symbols used by both server and page):\n' + links.join('\n'));
  if (devHist && devHist.undo && devHist.undo.length) out.push('RECENT PATCHES (oldest first):\n' + devHist.undo.slice(-3).map(function (e) { return '- ' + e.label; }).join('\n'));
  if (CLIENT_ERRS.length) out.push('ERRORS SEEN IN THE PREVIEW:\n' + CLIENT_ERRS.map(function (e) { return devFmtErr(e); }).join('\n'));
  return out;
}

// =====================================================================================================
// Server-side glue: storage, history, guards, boot canary, transactional apply, auto-push, GitHub, HTTP
// =====================================================================================================

// ---------- workspace on disk ----------
function isPatchable(rel) { return TEXT_RE.test(rel) && !PROTECTED.test(rel); }
function isServerSide(f) { return f === 'package.json' || (/\.js$/i.test(f) && f.indexOf('public/') !== 0); }
function safeRel(rel) {
  const r = String(rel || '').replace(/\\/g, '/').replace(/^\.?\//, '');
  if (!r || r.split('/').indexOf('..') >= 0 || path.isAbsolute(r)) return '';
  const abs = path.resolve(ROOT, r);
  return abs.indexOf(ROOT + path.sep) === 0 ? r : '';
}
function scanWorkspace() {
  const ws = {}, crlf = {}, raw = {};
  (function walk(dir, prefix, depth) {
    if (depth > 4) return;
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    ents.forEach(function (en) {
      if (en.isDirectory()) {
        if (!SKIP_DIRS[en.name] && en.name.charAt(0) !== '.') walk(path.join(dir, en.name), prefix + en.name + '/', depth + 1);
        return;
      }
      const rel = prefix + en.name;
      if (!isPatchable(rel)) return;
      const abs = path.join(dir, en.name);
      let st;
      try { st = fs.statSync(abs); } catch (e) { return; }
      if (st.size > 3e6) return;
      const buf = fs.readFileSync(abs);
      const t = buf.toString('utf8');
      crlf[rel] = t.indexOf('\r\n') >= 0;
      ws[rel] = t.replace(/\r\n/g, '\n');
      raw[rel] = sha(buf);
    });
  })(ROOT, '', 0);
  return { ws: ws, crlf: crlf, raw: raw };
}
function writeAtomic(rel, text, useCrlf) {
  const abs = path.join(ROOT, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const data = Buffer.from(useCrlf ? text.replace(/\n/g, '\r\n') : text, 'utf8');
  const tmp = abs + '.devtmp';
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, abs);
  return data;
}
function readRaw(rel) { try { return fs.readFileSync(path.join(ROOT, rel)); } catch (e) { return null; } }
function readJson(p) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return null; } }
function writeJsonAtomic(p, obj) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = p + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj));
  fs.renameSync(tmp, p);
}
function restoreSnapshots(snaps) {
  const errs = [];
  for (let i = 0; i < snaps.length; i++) {
    const s = snaps[i];
    const abs = path.join(ROOT, s.file);
    try {
      if (!s.existed) {
        try { fs.unlinkSync(abs); } catch (e) { /* ignore */ }
      } else {
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        const tmp = abs + '.devtmp';
        fs.writeFileSync(tmp, s.raw);
        fs.renameSync(tmp, abs);
      }
    } catch (e) {
      errs.push(s.file + ': ' + e.message);
    }
  }
  return errs;
}

// ---------- history (undo / redo) with a blob store, survives restarts ----------
let hist = { undo: [], redo: [] };
(function histLoad() {
  const h = readJson(HIST_FILE);
  if (h && Array.isArray(h.undo) && Array.isArray(h.redo)) hist = h;
})();
function putBlob(buf) {
  const h = sha(buf);
  const p = path.join(BLOBS, h);
  if (!fs.existsSync(p)) { fs.mkdirSync(BLOBS, { recursive: true }); fs.writeFileSync(p, buf); }
  return h;
}
function getBlob(h) { return fs.readFileSync(path.join(BLOBS, h)); }
function histSave() {
  while (hist.undo.length > 15) hist.undo.shift();
  writeJsonAtomic(HIST_FILE, hist);
  const keep = {};
  hist.undo.concat(hist.redo).forEach(function (en) {
    Object.keys(en.files).forEach(function (f) { if (en.files[f].b) keep[en.files[f].b] = 1; if (en.files[f].a) keep[en.files[f].a] = 1; });
  });
  try { fs.readdirSync(BLOBS).forEach(function (n) { if (!keep[n]) { try { fs.unlinkSync(path.join(BLOBS, n)); } catch (e) { /* ignore */ } } }); } catch (e) { /* ignore */ }
}
function histView() {
  return {
    undo: hist.undo.map(function (en) {
      const files = {};
      Object.keys(en.files).forEach(function (f) {
        const o = { a: en.files[f].a };
        Object.defineProperty(o, 'b', { get: function () { const h = en.files[f].b; return h ? getBlob(h).toString('utf8').replace(/\r\n/g, '\n') : null; } });
        files[f] = o;
      });
      return { t: en.t, label: en.label, files: files };
    }),
    redo: []
  };
}

// ---------- syntax & structural guard (Node's own parser: nothing is executed) ----------
function jsProblem(name, text) {
  try {
    new vm.Script('(function (exports, require, module, __filename, __dirname) {' + text + '\n})', { filename: name });
    return '';
  } catch (e) {
    // ES module fallback (import/export syntax in browser modules like extos-voice-ai.js / intent-embed.js)
    if (/Cannot use import statement|Unexpected token 'export'|export declarations may only appear/i.test(String(e && e.message))) {
      const tmpEsm = path.join(DIR, '__esm-check-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.mjs');
      try {
        fs.mkdirSync(DIR, { recursive: true });
        fs.writeFileSync(tmpEsm, text, 'utf8');
        const chk = cp.spawnSync(process.execPath, ['--check', tmpEsm], { encoding: 'utf8', timeout: 5000 });
        try { fs.unlinkSync(tmpEsm); } catch (e2) {}
        if (chk.status === 0) return '';
        return String((chk.stderr || chk.stdout || e.message)).trim().split('\n').slice(0, 3).join(' | ');
      } catch (e3) {
        try { fs.unlinkSync(tmpEsm); } catch (e4) {}
      }
    }
    const m = /:(\d+)\b/.exec(String(e.stack || '').split('\n')[0]);
    return (m ? 'line ' + m[1] + ': ' : '') + e.name + ': ' + e.message;
  }
}
function htmlProblem(name, text) {
  const noComments = String(text || '').replace(/<!--[\s\S]*?-->/g, '');
  const withoutScripts = noComments.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  if (/<script\b/i.test(withoutScripts)) return 'has an unclosed <script> tag';
  if (/<\/script>/i.test(withoutScripts)) return 'has an unexpected closing </script> tag';
  const withoutStyles = withoutScripts.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');
  if (/<style\b/i.test(withoutStyles)) return 'has an unclosed <style> tag';
  if (/<\/style>/i.test(withoutStyles)) return 'has an unexpected closing </style> tag';
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(text))) {
    const attrs = m[1];
    if (/\bsrc\s*=/i.test(attrs)) continue;
    const ty = (/\btype\s*=\s*["']?([^"'\s>]*)/i.exec(attrs) || [0, ''])[1].toLowerCase();
    if (ty && ty !== 'text/javascript' && ty !== 'application/javascript') continue;
    try { new vm.Script(m[2], { filename: name }); } catch (e) {
      const off = text.slice(0, m.index + m[0].indexOf('>') + 1).split('\n').length - 1;
      const mm = /:(\d+)\b/.exec(String(e.stack || '').split('\n')[0]);
      return 'inline script' + (mm ? ' at line ' + (off + Number(mm[1])) : '') + ': ' + e.name + ': ' + e.message;
    }
  }
  return '';
}
function syntaxProblem(name, text) {
  if (/\.json$/i.test(name)) { try { JSON.parse(text); return ''; } catch (e) { return 'is not valid JSON: ' + e.message; } }
  if (/\.js$/i.test(name)) return jsProblem(name, text);
  if (/\.html?$/i.test(name)) return htmlProblem(name, text);
  return '';
}
// Strict guard: every changed file MUST parse cleanly before anything touches disk or GitHub.
function guardChanges(before, after) {
  for (const f of Object.keys(after)) {
    if (after[f] == null) continue;
    const why = syntaxProblem(f, after[f]);
    if (why) {
      return '\ud83d\uded1 SYNTAX GUARD: ' + f + ' ' + why + '\n\nThe patch was NOT applied and NOTHING WAS CHANGED. Check that every block closes its brackets and that OLD and NEW keep the same surrounding lines.';
    }
    if (/\.html?$/i.test(f) && before[f] && /<\/html>/i.test(before[f]) && !/<\/html>/i.test(after[f])) {
      return '\ud83d\uded1 HTML INTEGRITY GUARD: ' + f + ' lost its closing </html> tag.\n\nThe patch was NOT applied and NOTHING WAS CHANGED.';
    }
  }
  return '';
}
function refProblems(ws) {
  const out = [];
  Object.keys(ws).forEach(function (f) {
    if (!/\.js$/i.test(f) || f.indexOf('public/') === 0) return;
    const re = /require\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g;
    let m;
    while ((m = re.exec(ws[f]))) {
      const base = path.posix.normalize(path.posix.join(path.posix.dirname(f), m[1]));
      const ok = [base, base + '.js', base + '.json', base + '/index.js'].some(function (c) {
        return Object.prototype.hasOwnProperty.call(ws, c) || fs.existsSync(path.join(ROOT, c));
      });
      if (!ok) out.push(f + ' requires ' + m[1]);
    }
  });
  return out;
}

// ---------- dual-end parity guard: block one-sided patches on shared signal/lock/state logic ----------
const PARITY_RE = /\b(_lsWorkerMain|scanPair|rankByRisk|_lsRiskRank|_lsHoldRank|_lsPbRank|calcSigRisk|maxRed|hVal|lockSlots|topLock|SETTINGS_SCHEMA|buyTop|sellTop|buy2|sell2|lockPct|LOCK_MIN_PCT|LOCK_SLOTS|keepLock|holdMany|fillLocks|wsBuild|wsRank|wsTier|scanPairSlice|evalSignalPlan|_champPlan|tcPlan|_ssBounds|_ssRow|_lsSess|_isBuyDir|preRollSec|phantomGreen|renderTables|buildRowsHtml|_wsPersisted|pickTwo|syncActiveChartPairs|pollState|srvControl|handleControl|autoTick|getSnapshot|state\.lock|sc\.lock|lk\.buy|lk\.sell|peaksTableBodyRev|peaksTableBodyMom)\b|['"](REV|MOM|\/state|\/trade|\/board|\/status|\/scan|\/control|\/ticks|\/ticks-batch)['"]/g;

function diffLinesText(a, b) {
  const al = normNL(a == null ? '' : a).split('\n');
  const bl = normNL(b == null ? '' : b).split('\n');
  const ac = {}, bc = {};
  al.forEach(function (l) { const t = l.trim(); if (t) ac[t] = (ac[t] || 0) + 1; });
  bl.forEach(function (l) { const t = l.trim(); if (t) bc[t] = (bc[t] || 0) + 1; });
  const out = [];
  Object.keys(ac).forEach(function (k) { if (ac[k] !== (bc[k] || 0)) out.push(k); });
  Object.keys(bc).forEach(function (k) { if (!ac[k]) out.push(k); });
  return out.join('\n');
}
function parityMatches(text) {
  const hits = [];
  let m;
  PARITY_RE.lastIndex = 0;
  while ((m = PARITY_RE.exec(String(text || '')))) {
    const tok = m[1] || m[2] || m[0];
    if (hits.indexOf(tok) < 0) hits.push(tok);
    if (hits.length >= 6) break;
  }
  return hits;
}
function parityProblem(before, after, changed) {
  if (process.env.DEV_SKIP_PARITY === '1') return '';
  const backFiles = changed.filter(function (f) { return /^(server|scanner|trader|settings|engine|autotrade)\.js$/i.test(f) || /^src\/.*\.js$/i.test(f); });
  const frontFiles = changed.filter(function (f) { return f.indexOf('public/') === 0; });
  if ((backFiles.length && frontFiles.length) || (!backFiles.length && !frontFiles.length)) return '';
  const sideFiles = frontFiles.length ? frontFiles : backFiles;
  const diffTxt = sideFiles.map(function (f) { return diffLinesText(before[f], after[f]); }).join('\n');
  const hits = parityMatches(diffTxt);
  if (!hits.length) return '';
  if (frontFiles.length) {
    return '\ud83d\uded1 PARITY GUARD: Frontend-only patch blocked (' + sideFiles.join(', ') + ' modified shared signal/lock/state logic: ' + hits.join(', ') + ') with no matching backend change in engine.js, autotrade.js, settings.js, server.js, or src/*.js.\n\nThe patch was NOT applied and NOTHING WAS CHANGED. Patch BOTH backend and frontend together in ONE patch set so both ends stay in strict parity (or set DEV_SKIP_PARITY=1 to bypass).';
  }
  return '\ud83d\uded1 PARITY GUARD: Backend-only patch blocked (' + sideFiles.join(', ') + ' modified shared signal/lock/state logic: ' + hits.join(', ') + ') with no matching frontend change in public/index.html or public/js/bridge-client.js.\n\nThe patch was NOT applied and NOTHING WAS CHANGED. Patch BOTH backend and frontend together in ONE patch set so both ends stay in strict parity (or set DEV_SKIP_PARITY=1 to bypass).';
}

// ---------- boot canary: start the patched server for a few seconds, with network + trader OFF ----------
const STUB = [
  "const Module = require('module'); const EE = require('events');",
  "class FakeWS extends EE { constructor() { super(); this.readyState = 0; } send() {} close() { this.readyState = 3; } terminate() { this.readyState = 3; } ping() {} pong() {} }",
  "FakeWS.CONNECTING = 0; FakeWS.OPEN = 1; FakeWS.CLOSING = 2; FakeWS.CLOSED = 3; FakeWS.WebSocket = FakeWS;",
  "class FakeServer extends EE { constructor() { super(); this.clients = new Set(); } handleUpgrade() {} close(cb) { if (cb) cb(); } }",
  "FakeWS.Server = FakeServer; FakeWS.WebSocketServer = FakeServer;",
  "const orig = Module._load;",
  "Module._load = function (request) { if (request === 'ws') return FakeWS; return orig.apply(this, arguments); };",
  "globalThis.fetch = function () { return Promise.reject(new Error('network disabled in the boot canary')); };"
].join('\n');

function httpGet(port, p, ms) {
  return new Promise(function (resolve) {
    const req = require('http').get({ host: '127.0.0.1', port: port, path: p, timeout: ms || 2000 }, function (res) {
      let b = '';
      res.on('data', function (c) { b += c; });
      res.on('end', function () { resolve({ status: res.statusCode, body: b }); });
    });
    req.on('error', function () { resolve(null); });
    req.on('timeout', function () { req.destroy(); resolve(null); });
  });
}
async function bootCanary(ws) {
  if (process.env.DEV_SKIP_CANARY === '1') return '';
  const dir = path.join(DIR, 'canary-' + Date.now());
  const port = 20000 + Math.floor(Math.random() * 20000);
  let child = null, err = '', runtimeErr = '';
  const tail = [];
  try {
    Object.keys(ws).forEach(function (f) {
      const abs = path.join(dir, f);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, ws[f]);
    });
    if (!fs.existsSync(path.join(dir, 'server.js'))) return 'CANARY: server.js is missing in the patched project.';
    fs.writeFileSync(path.join(dir, '__stub.js'), STUB);
    const env = Object.assign({}, process.env, { PORT: String(port), AUTO_TRADE: 'false', DRV_AUTO: '0', DRV_LOG_FILE: 'off', API_TOKEN: '', ACCESS_TOKEN: '', DEV_PATCH: '0', DEV_SUPERVISED: '0', GH_TOKEN: '' });
    child = cp.spawn(process.execPath, ['--require', path.join(dir, '__stub.js'), 'server.js'], { cwd: dir, env: env, stdio: ['ignore', 'pipe', 'pipe'] });
    let dead = false;
    child.on('exit', function () { dead = true; });
    [child.stdout, child.stderr].forEach(function (s) {
      s.on('data', function (d) {
        String(d).split('\n').forEach(function (l) {
          if (l.trim() && !/\(node:|^\s+at .*node:internal|__stub\.js/.test(l)) {
            tail.push(l);
            if (tail.length > 16) tail.shift();
            if (!runtimeErr && /\[(UNCAUGHT_EXCEPTION|UNHANDLED_REJECTION|SCAN_ERR)\]/.test(l)) {
              runtimeErr = l.slice(0, 260);
            }
          }
        });
      });
    });
    let up = false;
    for (let i = 0; i < 70 && !dead && !runtimeErr; i++) {
      await new Promise(function (r) { setTimeout(r, 300); });
      const r = await httpGet(port, '/ping');
      if (r && r.status === 200) { up = true; break; }
    }
    if (runtimeErr) err = 'runtime exception during startup: ' + runtimeErr;
    else if (!up) err = dead ? 'the patched server exited during startup' : 'the patched server did not answer /ping within 20 s';
    if (!err) {
      const st = await httpGet(port, '/status');
      if (!st || st.status !== 200) err = '/status did not answer 200 on the patched server';
      else { try { JSON.parse(st.body); } catch (e) { err = '/status did not return valid JSON'; } }
    }
    if (!err) {
      const sn = await httpGet(port, '/state');
      if (!sn || sn.status !== 200) err = '/state did not answer 200 on the patched server';
      else { try { JSON.parse(sn.body); } catch (e) { err = '/state did not return valid JSON'; } }
    }
    if (!err) {
      await new Promise(function (r) { setTimeout(r, 2500); });
      if (runtimeErr) err = 'runtime exception after startup: ' + runtimeErr;
      else if (dead) err = 'the patched server crashed 2 s after it started';
    }
  } catch (e) { err = 'canary could not run: ' + e.message; }
  try { if (child && child.exitCode === null) child.kill('SIGTERM'); } catch (e) { /* ignore */ }
  await new Promise(function (r) { setTimeout(r, 400); });
  try { if (child && child.exitCode === null) child.kill('SIGKILL'); } catch (e) { /* ignore */ }
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  if (!err) return '';
  return '\ud83d\uded1 BOOT CANARY: ' + err + '.\n\n' + (tail.length ? 'Last output of the patched server:\n' + tail.slice(-10).join('\n') + '\n\n' : '') + 'The patch was NOT applied and NOTHING WAS CHANGED.';
}
// ===== END OF PART 1 (devpatch_part1.js) =====
// ===== START OF PART 2 (devpatch_part2.js) =====

// ---------- apply (strict validate -> transactional write + verify -> instant auto-push) ----------
let busy = false;
function patchErrorReport(msg) {
  let r = 'PATCH ERROR: your last patch was NOT applied and nothing was changed (all blocks are applied together or not at all).\n\nError: ' + msg;
  if (/^(Block \d+ of \d+ failed: )?(Chunk not found|Ambiguous|Low confidence)/.test(msg) && devFailOld) {
    try {
      const hitFiles = selectFilesForOld(devFailOld, devWorkspace);
      if (hitFiles.length) r += '\n\nCURRENT CODE (copy the OLD text from here exactly):\n\n' + formatDirectSource(hitFiles, devWorkspace);
    } catch (e) { /* ignore */ }
  }
  if (/PARITY GUARD/.test(msg)) {
    try {
      const allF = sortFiles(Object.keys(devWorkspace));
      if (allF.length) {
        r += '\n\nMODULAR FILES MAP (if you need the missing side first, reply with ONLY its @filepath and NO patch; otherwise send ONE patch updating BOTH backend and frontend):\n' + allF.map(function (f) { return fileSummary(f, devWorkspace[f]); }).join('\n');
        const lnk = devLinks(devWorkspace);
        if (lnk.length) r += '\n\nCROSS-FILE LINKS:\n' + lnk.join('\n');
      }
    } catch (e) { /* ignore */ }
  }
  r += '\n\nFix it and resend ALL blocks of the corrected patch in the same format: the WHOLE patch in ONE fenced code block (==== FILE: name ==== header, OLD' + DEV_SPLIT + 'NEW, ' + DEV_BLOCK + ' between blocks, no prose inside the fence), plus at most one plain sentence before the fence naming the confirmed cause. Nothing after the fence.';
  return r;
}
function fail(msg, reasonCode, reverted) {
  const code = reasonCode || 'PATCH_ERROR';
  dlog('PATCH', 'REJECTED [' + code + ']: ' + String(msg).slice(0, 200));
  return {
    ok: false,
    stage: 'rejected',
    reasonCode: code,
    reverted: reverted !== false,
    error: String(msg),
    report: patchErrorReport(String(msg))
  };
}

function scheduleRestart(entryId) {
  if (entryId) writeJsonAtomic(PENDING, { t: Date.now(), id: entryId });   // undo / redo restarts are never auto-rolled-back
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(RESTART_FLAG, String(Date.now()));
  dlog('RESTART', 'server restart requested (supervisor will start it again)');
  setTimeout(function () { try { process.kill(process.pid, 'SIGTERM'); } catch (e) { /* ignore */ } }, 700);
}
function afterChange(changed, entryId, pushed) {
  if (!changed.some(isServerSide)) return { kind: 'page', note: pushed ? 'Page updated & pushed. Preview reloaded.' : 'Page file saved: the preview reloads.' };
  if (ON_RENDER) return { kind: 'staged', note: pushed ? 'Pushed to GitHub: Render will redeploy and restart this server.' : 'Saved on this Render instance only (push to GitHub to deploy).' };
  if (SUPERVISED) { scheduleRestart(entryId); return { kind: 'restarting', note: 'Server files changed: restarting the server (auto-rollback if it dies in the first 30 s).' }; }
  return { kind: 'manual', note: 'Server files changed. Restart the server yourself (start.bat) to run them.' };
}

async function applyPatch(text, opts) {
  const _t0 = Date.now();
  opts = opts || {};
  const w = scanWorkspace();
  const _tScan = Date.now();
  const before = Object.assign({}, w.ws);
  devWorkspace = Object.assign({}, w.ws);
  devFailOld = '';
  if (!Object.keys(devWorkspace).length) return fail('No project files found next to devpatch.js.', 'WORKSPACE_EMPTY');
  const blocks = parseAllBlocks(String(text || ''));
  if (!blocks.length) return fail('No valid patch found.\nExpected:\n==== FILE: filename ====\nOLD code\n' + DEV_SPLIT + '\nNEW code\n\nSeparate several blocks with ' + DEV_BLOCK + '.', 'PARSE_ERROR');

  const MAX_LINE = 3000;
  for (let k = 0; k < blocks.length; k++) {
    let worst = 0;
    const newTxt = blocks[k].newCode || '';
    newTxt.split('\n').forEach(function (l) { if (l.length > worst) worst = l.length; });
    const b64 = /base64,[A-Za-z0-9+\/=]{2000,}/.test(newTxt);
    if (worst > MAX_LINE || b64) {
      return fail('\ud83d\udeab PATCH BLOCKED (block ' + (k + 1) + ')\n\n' + (b64 ? 'It contains an embedded base64 blob.' : 'It has a line of ' + worst + ' characters (limit ' + MAX_LINE + ').') + '\n\nNOTHING WAS CHANGED. Keep that data in a separate file or use a normal multi-line format.', 'BLOCKED_PAYLOAD');
    }
    if (/^(?:<<<<<<< |=======$|>>>>>>> )/m.test(newTxt)) {
      return fail('Block ' + (k + 1) + ' of ' + blocks.length + ' failed: contains git merge-conflict markers (<<<<<<< / ======= / >>>>>>>).\n\nNOTHING WAS CHANGED.', 'CONFLICT_MARKER');
    }
    const fnm = blocks[k].filename ? String(blocks[k].filename).replace(/\\/g, '/').replace(/^\.?\//, '') : '';
    if (fnm && (PROTECTED.test(fnm) || !safeRel(fnm))) {
      return fail('Block ' + (k + 1) + ' of ' + blocks.length + ' failed: ' + fnm + ' is protected or outside the project. devpatch.js, supervisor.js and public/dev.html can only be changed through git.\n\nNOTHING WAS CHANGED.', 'PROTECTED');
    }
    const oTxt = normNL(blocks[k].oldCode || ''), nTxt = normNL(blocks[k].newCode || '');
    if (oTxt.trim() && oTxt === nTxt) {
      return fail('Block ' + (k + 1) + ' of ' + blocks.length + ' failed: NO-OP BLOCK (NEW equals OLD' + (fnm ? ' in ' + fnm : '') + '). Remove dummy unchanged blocks and make the real edits required on both ends.\n\nNOTHING WAS CHANGED.', 'NOOP_BLOCK');
    }
  }

  dlog('PATCH', 'Validating ' + blocks.length + ' block(s)');
  for (let k = 0; k < blocks.length; k++) {
    const r = devApplyBlock(blocks[k]);
    if (!r.success) {
      devWorkspace = Object.assign({}, before);
      return fail('Block ' + (k + 1) + ' of ' + blocks.length + ' failed: ' + r.error + '\n\nNOTHING WAS CHANGED (all blocks are applied together or not at all).', r.code || 'APPLY_ERROR');
    }
  }

  const keys = Object.keys(devWorkspace).concat(Object.keys(before).filter(function (k) { return !(k in devWorkspace); }));
  const changed = keys.filter(function (f) { return devWorkspace[f] !== before[f]; });
  if (!changed.length) {
    return { ok: false, stage: 'noop', reasonCode: 'NOOP', reverted: true, error: 'The patch changed nothing (NEW equals OLD).', noop: true };
  }
  for (const f of changed) {
    if (PROTECTED.test(f) || !safeRel(f)) {
      devWorkspace = Object.assign({}, before);
      return fail(f + ' is protected or outside the project.\n\nNOTHING WAS CHANGED.', 'PROTECTED');
    }
  }

  const bMap = {}, aMap = {};
  changed.forEach(function (f) { bMap[f] = (f in before) ? before[f] : null; aMap[f] = (f in devWorkspace) ? devWorkspace[f] : null; });

  const parity = parityProblem(bMap, aMap, changed);
  if (parity) { devWorkspace = Object.assign({}, before); return fail(parity, 'PARITY_GUARD'); }

  const guard = guardChanges(bMap, aMap);
  if (guard) { devWorkspace = Object.assign({}, before); return fail(guard, 'SYNTAX_GUARD'); }

  const _tGuard = Date.now();
  const _hasServerJs = changed.some(function (f) { return /\.js$/i.test(f) && f.indexOf('public/') !== 0; });
  if (_hasServerJs) {
    const wasRef = {};
    refProblems(before).forEach(function (x) { wasRef[x] = 1; });
    const badRef = refProblems(devWorkspace).filter(function (x) { return !wasRef[x]; });
    if (badRef.length) {
      devWorkspace = Object.assign({}, before);
      return fail('\ud83d\uded1 REFERENCE CHECK: ' + badRef.join('; ') + '.\n\nThe patch was NOT applied and NOTHING WAS CHANGED. Create the file in the same patch (FILE header, empty OLD) or fix the reference.', 'REF_GUARD');
    }
  }

  const _isServerTouch = changed.some(isServerSide);
  if (_isServerTouch) {
    const cgCheck = getGraphInstance(false);
    if (cgCheck) {
      const cRes = cgCheck.checkContractIntegrity(cgCheck.discovery.selfLabel, aMap);
      if (!cRes.ok && cRes.violations && cRes.violations.length) {
        devWorkspace = Object.assign({}, before);
        return fail('\ud83d\uded1 CONTRACT INTEGRITY GATE: ' + cRes.violations.map(function (v) { return v.reason; }).join('; ') + '.\n\nThe patch was NOT applied and NOTHING WAS CHANGED.', 'CONTRACT_INTEGRITY');
      }
    }
  }
  const _tGraph = Date.now();

  if (changed.some(isServerSide)) {
    dlog('CANARY', 'booting the patched server on a scratch port...');
    const c = await bootCanary(devWorkspace);
    if (c) { devWorkspace = Object.assign({}, before); return fail(c, 'BOOT_CANARY'); }
    dlog('CANARY', 'passed');
  }

  // Transactional disk write: snapshot every touched file, write atomically, verify on disk, or revert all instantly
  const snaps = [];
  const files = {};
  changed.forEach(function (f) {
    const oldRaw = readRaw(f);
    snaps.push({ file: f, existed: oldRaw !== null, raw: oldRaw });
    files[f] = { b: oldRaw ? putBlob(oldRaw) : null, a: null };
  });

  try {
    changed.forEach(function (f) {
      if (aMap[f] == null) {
        try { fs.unlinkSync(path.join(ROOT, f)); } catch (e) { /* ignore */ }
        if (fs.existsSync(path.join(ROOT, f))) throw new Error('Could not delete ' + f);
        files[f].a = null;
        return;
      }
      const data = writeAtomic(f, aMap[f], !!w.crlf[f]);
      const expectedSha = putBlob(data);
      const verifyRaw = readRaw(f);
      if (!verifyRaw || sha(verifyRaw) !== expectedSha) {
        throw new Error('Post-write checksum mismatch on ' + f);
      }
      files[f].a = expectedSha;
    });
  } catch (writeErr) {
    const revErrs = restoreSnapshots(snaps);
    devWorkspace = Object.assign({}, before);
    return fail(
      'Disk write/verification failed (' + writeErr.message + '). All files were instantly reverted.' +
      (revErrs.length ? '\nRevert warnings: ' + revErrs.join('; ') : ''),
      'WRITE_REVERTED',
      true
    );
  }

  const label = changed.map(function (f) { return devDescribe(f, before[f] == null ? null : before[f], devWorkspace[f] == null ? null : devWorkspace[f]); }).join(' | ');
  const entry = { id: crypto.randomBytes(5).toString('hex'), t: Date.now(), label: label, files: files };
  hist.undo.push(entry);
  hist.redo = [];
  histSave();
  const _tWrite = Date.now();
  const _timing = { scan: _tScan - _t0, guard: _tGuard - _tScan, graph: _tGraph - _tGuard, write: _tWrite - _tGraph, total: _tWrite - _t0 };
  dlog('PATCH', 'OK ' + blocks.length + ' block(s) [' + _timing.total + 'ms scan=' + _timing.scan + ' guard=' + _timing.guard + ' graph=' + _timing.graph + ' write=' + _timing.write + ']: ' + label);
  emitThirdEye({ level: _timing.total <= 40 && _timing.graph === 0 ? 'OK' : 'DRIFT', loop: 'L4', quantumId: 'P19', edgeId: 'E06', nodeId: 'S3', ms: _timing.total, msg: 'Server apply ' + _timing.total + 'ms (' + changed.join(', ') + ')', payload: Object.assign({ changed: changed }, _timing) });
  setImmediate(function () { try { const _cg = getGraphInstance(false); if (_cg) _cg.build(false); } catch (e) {} });

  // Automatic zero-click push immediately after verified healthy patch (runs BEFORE any server restart)
  const wantAutoPush = AUTO_PUSH && opts.autoPush !== false && ghReady();
  let pushRes = null;
  if (wantAutoPush) {
    try {
      pushRes = await pushToGitHub();
    } catch (pe) {
      if (pe && pe.code === 'SYNTAX_PREPUSH') {
        restoreSnapshots(snaps);
        hist.undo = hist.undo.filter(function (e) { return e.id !== entry.id; });
        histSave();
        devWorkspace = Object.assign({}, before);
        return fail('Pre-push integrity check failed (' + pe.message + '). Local patch was instantly reverted so nothing unhealthy enters the repo.', 'PREPUSH_REVERTED', true);
      }
      dlog('PUSH', 'AUTO-PUSH FAILED: ' + ((pe && pe.message) || pe));
      pushRes = { ok: false, error: String((pe && pe.message) || pe) };
    }
  }

  const pushedOk = !!(pushRes && pushRes.ok);
  const next = afterChange(changed, entry.id, pushedOk);
  emitBridge('patch_applied', {
    entry: entry.id,
    label: label,
    changed: changed,
    kind: next.kind,
    pushed: pushedOk,
    sha: pushRes && pushRes.sha ? pushRes.sha : null,
    redeploy: !!(pushedOk && ON_RENDER)
  });
  return {
    ok: true,
    stage: wantAutoPush ? (pushedOk ? 'pushed' : 'push_failed') : 'patched',
    changed: changed,
    label: label,
    kind: next.kind,
    note: next.note,
    entry: entry.id,
    autoPush: wantAutoPush,
    push: pushRes,
    timing: _timing
  };
}

function buildSymbolIndexApi() {
  if (!unifiedCodec) return { ok: false, error: 'unified-codec.js unavailable' };
  const w = scanWorkspace();
  return unifiedCodec.buildSymbolIndex(w.ws);
}

function buildHashedSlicesApi(req) {
  if (!unifiedCodec) return { ok: false, error: 'unified-codec.js unavailable' };
  const w = scanWorkspace();
  return unifiedCodec.buildHashedSlices(w.ws, req || {});
}

function unifiedErrorReport(code, msg, freshContext, failFile) {
  let r = 'UNIFIED PATCH ERROR [' + code + ']: your last @OP patch was NOT applied and nothing was changed.\n\nError: ' + msg;
  if (freshContext && failFile) {
    r += '\n\nFRESH HASHED LINES FROM ' + failFile + ' (use these exact line:hash anchors):\n' + freshContext;
  }
  r += '\n\nResend the corrected @OP patch in ONE fenced code block ending with @END_UNIFIED (no OLD blocks needed; update both backend and frontend if shared logic changed).';
  return r;
}

async function applyUnifiedPatch(payload) {
  if (!unifiedCodec) return { ok: false, stage: 'rejected', reasonCode: 'NO_CODEC', error: 'unified-codec.js unavailable' };
  payload = payload || {};
  const opts = payload.opts || {};
  const patchText = String(payload.patch || '');
  const _t0 = Date.now();
  const w = scanWorkspace();
  const before = Object.assign({}, w.ws);
  if (!Object.keys(before).length) return fail('No project files found.', 'WORKSPACE_EMPTY');

  // Guard payload line lengths, base64 blobs, and conflict markers
  const MAX_LINE = 3000;
  let worst = 0;
  patchText.split('\n').forEach(function (l) { if (l.length > worst) worst = l.length; });
  if (worst > MAX_LINE || /base64,[A-Za-z0-9+\/=]{2000,}/.test(patchText)) {
    const em = 'Unified patch blocked: line exceeds ' + MAX_LINE + ' chars or contains base64 blob.';
    return { ok: false, stage: 'rejected', reasonCode: 'BLOCKED_PAYLOAD', reverted: true, error: em, report: unifiedErrorReport('BLOCKED_PAYLOAD', em) };
  }
  if (/^(?:<<<<<<< |=======$|>>>>>>> )/m.test(patchText)) {
    const em = 'Unified patch contains git merge-conflict markers.';
    return { ok: false, stage: 'rejected', reasonCode: 'CONFLICT_MARKER', reverted: true, error: em, report: unifiedErrorReport('CONFLICT_MARKER', em) };
  }

  const res = unifiedCodec.applyUnifiedOpsToWorkspace(before, patchText, opts);
  if (!res.ok) {
    dlog('UNIFIED', 'REJECTED [' + res.code + ']: ' + res.error);
    return {
      ok: false,
      stage: 'rejected',
      reasonCode: res.code || 'UNIFIED_ERROR',
      reverted: true,
      error: res.error,
      report: unifiedErrorReport(res.code || 'UNIFIED_ERROR', res.error, res.freshContext, res.failFile)
    };
  }

  const changed = res.changed || [];
  if (!changed.length) {
    return { ok: false, stage: 'noop', reasonCode: 'NOOP', reverted: true, noop: true, error: 'Unified patch changed nothing.' };
  }
  for (let i = 0; i < changed.length; i++) {
    const f = changed[i];
    if (PROTECTED.test(f) || !safeRel(f)) {
      const em = f + ' is protected or outside the project.';
      return { ok: false, stage: 'rejected', reasonCode: 'PROTECTED', reverted: true, error: em, report: unifiedErrorReport('PROTECTED', em) };
    }
  }

  const nextWs = res.nextWs;
  const bMap = {}, aMap = {};
  changed.forEach(function (f) { bMap[f] = (f in before) ? before[f] : null; aMap[f] = (f in nextWs) ? nextWs[f] : null; });

  const parity = parityProblem(bMap, aMap, changed);
  if (parity) {
    return { ok: false, stage: 'rejected', reasonCode: 'PARITY_GUARD', reverted: true, error: parity, report: unifiedErrorReport('PARITY_GUARD', parity) };
  }
  const guard = guardChanges(bMap, aMap);
  if (guard) {
    return { ok: false, stage: 'rejected', reasonCode: 'SYNTAX_GUARD', reverted: true, error: guard, report: unifiedErrorReport('SYNTAX_GUARD', guard) };
  }
  if (changed.some(function (f) { return /\.js$/i.test(f) && f.indexOf('public/') !== 0; })) {
    const wasRef = {};
    refProblems(before).forEach(function (x) { wasRef[x] = 1; });
    const badRef = refProblems(nextWs).filter(function (x) { return !wasRef[x]; });
    if (badRef.length) {
      const em = 'REFERENCE CHECK: ' + badRef.join('; ');
      return { ok: false, stage: 'rejected', reasonCode: 'REF_GUARD', reverted: true, error: em, report: unifiedErrorReport('REF_GUARD', em) };
    }
  }
  if (changed.some(isServerSide)) {
    const cgCheck = getGraphInstance(false);
    if (cgCheck) {
      const cRes = cgCheck.checkContractIntegrity(cgCheck.discovery.selfLabel, aMap);
      if (!cRes.ok && cRes.violations && cRes.violations.length) {
        const em = 'CONTRACT INTEGRITY GATE: ' + cRes.violations.map(function (v) { return v.reason; }).join('; ');
        return { ok: false, stage: 'rejected', reasonCode: 'CONTRACT_INTEGRITY', reverted: true, error: em, report: unifiedErrorReport('CONTRACT_INTEGRITY', em) };
      }
    }
    dlog('CANARY', 'booting unified-patched server on a scratch port...');
    const c = await bootCanary(nextWs);
    if (c) {
      return { ok: false, stage: 'rejected', reasonCode: 'BOOT_CANARY', reverted: true, error: c, report: unifiedErrorReport('BOOT_CANARY', c) };
    }
    dlog('CANARY', 'passed');
  }

  // Transactional atomic write + SHA-256 verification
  const snaps = [];
  const files = {};
  changed.forEach(function (f) {
    const oldRaw = readRaw(f);
    snaps.push({ file: f, existed: oldRaw !== null, raw: oldRaw });
    files[f] = { b: oldRaw ? putBlob(oldRaw) : null, a: null };
  });

  try {
    changed.forEach(function (f) {
      const data = writeAtomic(f, aMap[f], !!w.crlf[f]);
      const expectedSha = putBlob(data);
      const verifyRaw = readRaw(f);
      if (!verifyRaw || sha(verifyRaw) !== expectedSha) {
        throw new Error('Post-write checksum mismatch on ' + f);
      }
      files[f].a = expectedSha;
    });
  } catch (writeErr) {
    restoreSnapshots(snaps);
    const em = 'Disk write/verification failed (' + writeErr.message + '). Reverted all files.';
    return { ok: false, stage: 'rejected', reasonCode: 'WRITE_REVERTED', reverted: true, error: em, report: unifiedErrorReport('WRITE_REVERTED', em) };
  }

  const label = changed.map(function (f) { return devDescribe(f, before[f] == null ? null : before[f], nextWs[f]); }).join(' | ');
  const entry = { id: crypto.randomBytes(5).toString('hex'), t: Date.now(), label: label, files: files };
  hist.undo.push(entry);
  hist.redo = [];
  histSave();
  dlog('UNIFIED', 'OK ' + res.opCount + ' op(s) [' + (Date.now() - _t0) + 'ms]: ' + label);
  setImmediate(function () { try { const _cg = getGraphInstance(false); if (_cg) _cg.build(false); } catch (e) {} });

  const wantAutoPush = AUTO_PUSH && opts.autoPush !== false && ghReady();
  let pushRes = null;
  if (wantAutoPush) {
    try {
      pushRes = await pushToGitHub();
    } catch (pe) {
      if (pe && pe.code === 'SYNTAX_PREPUSH') {
        restoreSnapshots(snaps);
        hist.undo = hist.undo.filter(function (e) { return e.id !== entry.id; });
        histSave();
        const em = 'Pre-push syntax check failed (' + pe.message + '). Reverted locally.';
        return { ok: false, stage: 'rejected', reasonCode: 'PREPUSH_REVERTED', reverted: true, error: em, report: unifiedErrorReport('PREPUSH_REVERTED', em) };
      }
      dlog('PUSH', 'AUTO-PUSH FAILED: ' + ((pe && pe.message) || pe));
      pushRes = { ok: false, error: String((pe && pe.message) || pe) };
    }
  }

  const pushedOk = !!(pushRes && pushRes.ok);
  const next = afterChange(changed, entry.id, pushedOk);
  emitBridge('patch_applied', {
    entry: entry.id,
    label: label,
    changed: changed,
    kind: next.kind,
    pushed: pushedOk,
    sha: pushRes && pushRes.sha ? pushRes.sha : null,
    redeploy: !!(pushedOk && ON_RENDER)
  });
  return {
    ok: true,
    stage: wantAutoPush ? (pushedOk ? 'pushed' : 'push_failed') : 'patched',
    changed: changed,
    mirroredHtml: !!res.mirroredHtml,
    syncTouched: res.syncTouched || [],
    label: label,
    kind: next.kind,
    note: next.note,
    entry: entry.id,
    autoPush: wantAutoPush,
    push: pushRes
  };
}

async function stepHistory(mode, force) {
  const from = mode === 'undo' ? hist.undo : hist.redo;
  const to = mode === 'undo' ? hist.redo : hist.undo;
  if (!from.length) return { ok: false, error: 'Nothing to ' + mode + '.' };
  const en = from[from.length - 1];
  const names = Object.keys(en.files);
  const expect = mode === 'undo' ? 'a' : 'b', put = mode === 'undo' ? 'b' : 'a';
  const stale = names.filter(function (f) {
    const raw = readRaw(f);
    return (raw ? sha(raw) : null) !== (en.files[f][expect] || null);
  });
  if (stale.length && !force) return { ok: false, needConfirm: true, stale: stale, error: stale.join(', ') + ' changed since this patch (edited by hand or by another patch).' };
  names.forEach(function (f) {
    const h = en.files[f][put];
    if (!h) { try { fs.unlinkSync(path.join(ROOT, f)); } catch (e) { /* ignore */ } }
    else {
      const abs = path.join(ROOT, f);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs + '.devtmp', getBlob(h));
      fs.renameSync(abs + '.devtmp', abs);
    }
  });
  from.pop();
  to.push(en);
  histSave();
  dlog('PATCH', mode + ': ' + en.label);
  const next = afterChange(names, null, false);
  emitBridge('patch_applied', { mode: mode, label: en.label, changed: names, kind: next.kind });
  return { ok: true, label: en.label, kind: next.kind, note: next.note };
}

// ---------- payload (Direct Modular Mode: pastes needed full files directly, NEVER INDEX MODE / @parts) ----------
function makePayload(instruction, flags, errors) {
  flags = flags || {};
  CLIENT_ERRS = Array.isArray(errors) ? errors.slice(0, 6) : [];
  devWorkspace = scanWorkspace().ws;
  devHist = histView();
  const wantUser = flags.user !== false, wantSuper = flags.prompt !== false, wantSource = flags.source !== false;
  if (!Object.keys(devWorkspace).length && wantSource) return { ok: false, error: 'No project files found.' };
  const outParts = [];
  const tg = fileTags(instruction || '');
  const hasTags = tg.length > 0;
  const selected = wantSource ? selectFilesForPrompt(instruction || '', devWorkspace, flags) : [];
  if (wantSuper) outParts.push(SUPER_PROMPT);
  if (wantUser && instruction) outParts.push('User Instruction: ' + instruction);
  if (wantSource) {
    outParts.push(formatDirectSource(selected, devWorkspace));
    if (flags.delta !== true) {
      devExtras(instruction, devLinks(devWorkspace)).forEach(function (x) { if (x) outParts.push(x); });
    }
  }
  if (!outParts.length) return { ok: false, error: 'Nothing to copy.' };
  const payloadText = outParts.join('\n\n');
  return { ok: true, text: payloadText, chars: payloadText.length, oversize: payloadText.length > 120000, idx: false, big: false, hasTags: hasTags, files: selected };
}
function classify(text) {
  text = String(text || '');
  if (/Surgery Scenarios|^\s*(DIRECT MODULAR CODE|RUNTIME ERROR|PATCH ERROR)/.test(text)) return { kind: 'other' };
  if (text.indexOf(DEV_SPLIT) >= 0) return { kind: 'patch' };
  if (!text.trim() || text.length > 4000 || /^\s*PATCH ERROR/.test(text) || /DIRECT MODULAR CODE|Surgery Scenarios|RUNTIME ERROR/.test(text)) return { kind: 'other' };
  devWorkspace = scanWorkspace().ws;
  const found = (text.match(/@[\w./$-]+/g) || [])
    .map(function (t) { return t.replace(/[.,;:!?)]+$/, ''); })
    .filter(function (t, i, a) { return a.indexOf(t) === i && devKnownTag(t); });
  if (!found.length) return { kind: 'other' };
  return { kind: 'tags', tags: found, req: text.replace(/@[\w./$-]+/g, ' ').replace(/\s+/g, ' ').trim() };
}
function runtimeReport(errors) {
  devWorkspace = scanWorkspace().ws;
  CLIENT_ERRS = (Array.isArray(errors) ? errors : []).slice(0, 5);
  if (!CLIENT_ERRS.length) return { ok: false, error: 'No errors recorded.' };
  const txt = CLIENT_ERRS.map(function (e) { return devFmtErr(e); }).join('\n');
  let extra = '';
  const e1 = CLIENT_ERRS[0];
  if (e1 && e1.f) {
    let hitFile = devWorkspace[e1.f] != null ? e1.f : '';
    if (!hitFile) {
      const resolved = resolveTagToFiles(e1.f, Object.keys(devWorkspace));
      if (resolved.length === 1) hitFile = resolved[0];
    }
    if (hitFile && devWorkspace[hitFile] != null) {
      extra = '==== FILE: ' + hitFile + ' ====\n' + devWorkspace[hitFile];
    }
  }
  return {
    ok: true,
    text: 'RUNTIME ERROR after your last patch: the patch was applied and saved, but the page now throws.\n\n' + txt + '\n\n' + (extra ? 'FILE WITH THE ERROR:\n\n' + extra + '\n\n' : '') +
      'Find the cause and resend a corrected patch in the same format: the WHOLE patch in ONE fenced code block (==== FILE: name ==== header, OLD' + DEV_SPLIT + 'NEW, no prose inside the fence), plus at most one plain sentence before the fence naming the confirmed cause. Nothing after the fence.'
  };
}

// ---------- GitHub + Firebase Keys (shared with EXT OS at splitView/keys.json) ----------
function applyGhKeys(obj, persistLocal) {
  if (!obj || typeof obj !== 'object') return false;
  let changed = false;
  const tok = String(obj.ghToken || obj.token || '').trim();
  const repo = String(obj.fftbotRepo || process.env.GH_REPO || '888znq/FFTBOT').trim();
  const br = String(obj.branch || obj.ghBranch || '').trim();
  if (tok && tok !== GH_TOKEN) { GH_TOKEN = tok; changed = true; }
  if (repo && /^[\w.-]+\/[\w.-]+$/.test(repo) && repo !== GH_REPO) { GH_REPO = repo; changed = true; }
  if (br && br !== GH_BRANCH) { GH_BRANCH = br; changed = true; }
  if (persistLocal && (GH_TOKEN || GH_REPO)) {
    try {
      writeJsonAtomic(KEYS_FILE, { ghToken: GH_TOKEN, repo: GH_REPO, branch: GH_BRANCH, updatedAt: Date.now() });
    } catch (e) { /* ignore */ }
  }
  return changed;
}

function loadKeysLocal() {
  const k = readJson(KEYS_FILE);
  if (k && typeof k === 'object') applyGhKeys(k, false);
}

async function syncKeysFromFirebase() {
  if (!KEYS_FB_URL) return { ok: false, error: 'Firebase keys URL not configured.' };
  try {
    const res = await fetch(KEYS_FB_URL, { cache: 'no-store', signal: AbortSignal.timeout(10000) });
    if (!res.ok) return { ok: false, error: 'Firebase HTTP ' + res.status };
    const data = await res.json();
    if (!data || typeof data !== 'object') return { ok: false, error: 'No keys saved in Firebase yet.' };
    applyGhKeys(data, true);
    if (ghReady()) dlog('KEYS', 'synced from Firebase (' + GH_REPO + '@' + GH_BRANCH + ')');
    return { ok: true, configured: ghReady(), repo: GH_REPO, branch: GH_BRANCH, hasToken: !!GH_TOKEN };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

async function verifyGhCreds(token, repo) {
  if (!token) return { ok: false, status: 0, error: 'GitHub token is empty.' };
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo || '')) return { ok: false, status: 0, error: 'Repo must be owner/repo (for example 888znq/FFTBOT).' };
  try {
    const res = await fetch(GH_API + '/repos/' + repo, {
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'devpatch' },
      signal: AbortSignal.timeout(15000)
    });
    let data = null;
    try { data = await res.json(); } catch (e) { /* ignore */ }
    if (!res.ok) return { ok: false, status: res.status, error: 'GitHub HTTP ' + res.status + ' ' + ((data && data.message) || res.statusText) };
    const canPush = !(data && data.permissions && data.permissions.push === false);
    if (!canPush) return { ok: false, status: 403, error: 'Token can read ' + repo + ' but lacks contents:write (push) permission.' };
    return { ok: true, status: 200, defaultBranch: (data && data.default_branch) || '' };
  } catch (e) {
    return { ok: false, status: 0, error: String((e && e.message) || e) };
  }
}

async function handleKeysRoute(b) {
  b = b || {};
  const action = String(b.action || 'get').toLowerCase();
  if (action === 'get') {
    return {
      ok: true,
      gh: {
        configured: ghReady(),
        hasToken: !!GH_TOKEN,
        tokenHint: GH_TOKEN ? (GH_TOKEN.slice(0, 6) + '...' + GH_TOKEN.slice(-4)) : '',
        repo: GH_REPO,
        branch: GH_BRANCH
      },
      fbConfigured: !!KEYS_FB_URL
    };
  }
  if (action === 'sync') {
    const sr = await syncKeysFromFirebase();
    if (!sr.ok) return { ok: false, error: 'Firebase sync failed: ' + sr.error, gh: { configured: ghReady(), hasToken: !!GH_TOKEN, repo: GH_REPO, branch: GH_BRANCH } };
    const vr = ghReady() ? await verifyGhCreds(GH_TOKEN, GH_REPO) : { ok: false, error: 'Incomplete token or repo in Firebase.' };
    return {
      ok: vr.ok,
      fbOk: true,
      ghOk: vr.ok,
      msg: vr.ok ? ('Synced & verified ' + GH_REPO + '@' + GH_BRANCH) : ('Synced from Firebase, but GitHub check failed: ' + vr.error),
      error: vr.ok ? '' : vr.error,
      gh: { configured: ghReady(), hasToken: !!GH_TOKEN, repo: GH_REPO, branch: GH_BRANCH }
    };
  }
  if (action === 'save') {
    const nextTok = String(b.ghToken || '').trim() || GH_TOKEN;
    const nextRepo = String(b.repo || '').trim() || GH_REPO || '888znq/FFTBOT';
    const nextBranch = String(b.branch || '').trim() || GH_BRANCH || 'main';
    const vr = await verifyGhCreds(nextTok, nextRepo);
    if (!vr.ok) {
      return { ok: false, ghOk: false, fbOk: false, error: vr.error, gh: { configured: ghReady(), hasToken: !!GH_TOKEN, repo: GH_REPO, branch: GH_BRANCH } };
    }
    applyGhKeys({ ghToken: nextTok, fftbotRepo: nextRepo, branch: nextBranch }, true);
    let fbOk = false, fbErr = '';
    if (KEYS_FB_URL) {
      try {
        const patchBody = { ghToken: nextTok, repo: nextRepo, branch: nextBranch, updatedAt: Date.now() };
        const wr = await fetch(KEYS_FB_URL, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patchBody),
          cache: 'no-store',
          signal: AbortSignal.timeout(12000)
        });
        if (!wr.ok) throw new Error('Firebase HTTP ' + wr.status);
        const rd = await fetch(KEYS_FB_URL, { cache: 'no-store', signal: AbortSignal.timeout(12000) });
        const check = rd.ok ? await rd.json() : null;
        fbOk = !!(check && String(check.ghToken || '').trim() === nextTok && String(check.repo || '').trim() === nextRepo);
        if (!fbOk) fbErr = 'Firebase read-back verification mismatch.';
      } catch (e) {
        fbErr = String((e && e.message) || e);
      }
    }
    dlog('KEYS', 'saved & verified ' + GH_REPO + '@' + GH_BRANCH + ' (firebase ' + (fbOk ? 'OK' : ('WARN: ' + fbErr)) + ')');
    return {
      ok: true,
      ghOk: true,
      fbOk: fbOk,
      msg: fbOk
        ? ('Armed & verified in Firebase: ' + GH_REPO + '@' + GH_BRANCH)
        : ('Armed on server (Firebase sync warning: ' + (fbErr || 'not configured') + ')'),
      gh: {
        configured: ghReady(),
        hasToken: !!GH_TOKEN,
        tokenHint: GH_TOKEN ? (GH_TOKEN.slice(0, 6) + '...' + GH_TOKEN.slice(-4)) : '',
        repo: GH_REPO,
        branch: GH_BRANCH
      }
    };
  }
  return { ok: false, error: 'Unknown keys action.' };
}

loadKeysLocal();

// ---------- GitHub: push (one commit), mark stable, restore stable ----------
function ghReady() { return !!(GH_TOKEN && /^[\w.-]+\/[\w.-]+$/.test(GH_REPO)); }
async function gh(method, p, body) {
  const res = await fetch(GH_API + '/repos/' + GH_REPO + p, {
    method: method,
    headers: { Authorization: 'Bearer ' + GH_TOKEN, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'devpatch', 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30000)
  });
  let data = null;
  try { data = await res.json(); } catch (e) { /* ignore */ }
  if (!res.ok) { const er = new Error(method + ' ' + p.split('?')[0] + ' -> ' + res.status + ' ' + ((data && data.message) || res.statusText)); er.status = res.status; throw er; }
  return data;
}
function blobSha(buf) { return crypto.createHash('sha1').update(Buffer.concat([Buffer.from('blob ' + buf.length + '\0'), buf])).digest('hex'); }
const PUSH_BASE = ['server.js', 'engine.js', 'autotrade.js', 'settings.js', 'botsettings.js', 'package.json', 'package-lock.json', 'index.html', 'public/index.html', 'public/dev.html', 'public/js/bridge-client.js', 'src/ws-bridge.js', 'context-graph.js', 'unified-codec.js', 'devpatch.js', 'supervisor.js', 'start.bat', 'start.sh', 'README.md', 'DEVPATCH.md', '.gitignore'];

async function pushToGitHub() {
  if (!ghReady()) await syncKeysFromFirebase();
  if (!ghReady()) throw new Error('GitHub is not configured: tap the ðŸ”‘ button in the bottom bar to save your token & repo.');
  const names = PUSH_BASE.concat(Object.keys(scanWorkspace().ws)).filter(function (f, i, a) { return a.indexOf(f) === i && safeRel(f) && fs.existsSync(path.join(ROOT, f)); });
  const items = [];
  names.forEach(function (f) {
    const text = fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
    const bad = TEXT_RE.test(f) ? syntaxProblem(f, text) : '';
    if (bad) {
      const er = new Error('Not pushing: ' + f + ' ' + bad);
      er.code = 'SYNTAX_PREPUSH';
      throw er;
    }
    items.push({ f: f, buf: Buffer.from(text, 'utf8') });
  });
  let ref;
  try {
    ref = await gh('GET', '/git/ref/heads/' + GH_BRANCH);
  } catch (e) {
    if (e && e.status === 401) {
      const prevTok = GH_TOKEN;
      await syncKeysFromFirebase();
      if (GH_TOKEN && GH_TOKEN !== prevTok) {
        ref = await gh('GET', '/git/ref/heads/' + GH_BRANCH);
      } else {
        throw new Error('GitHub token rejected (401 Bad credentials). Tap ðŸ”‘ to save a fresh token.');
      }
    } else {
      throw e;
    }
  }
  const head = ref.object.sha;
  const commit = await gh('GET', '/git/commits/' + head);
  const tree = await gh('GET', '/git/trees/' + commit.tree.sha + '?recursive=1');
  if (tree.truncated) throw new Error('The repo tree is too large to compare in one request.');
  const remote = {};
  tree.tree.forEach(function (e) { if (e.type === 'blob') remote[e.path] = e; });
  const entries = [], changed = [];
  items.forEach(function (it) {
    const r = remote[it.f];
    if (r && r.sha === blobSha(it.buf)) return;
    changed.push(it.f);
    entries.push({ path: it.f, mode: r ? r.mode : '100644', type: 'blob', content: it.buf.toString('utf8') });
  });
  if (!entries.length) return { ok: true, nothing: true, msg: 'GitHub already matches this folder.' };
  const nt = await gh('POST', '/git/trees', { base_tree: commit.tree.sha, tree: entries });
  const msg = 'DevPatch: ' + changed.slice(0, 5).join(', ') + (changed.length > 5 ? ' +' + (changed.length - 5) + ' more' : '');
  const nc = await gh('POST', '/git/commits', { message: msg, tree: nt.sha, parents: [head] });
  await gh('PATCH', '/git/refs/heads/' + GH_BRANCH, { sha: nc.sha });
  dlog('PUSH', msg + ' | ' + nc.sha);
  emitBridge('patch_pushed', { sha: nc.sha, branch: GH_BRANCH, files: changed, redeploy: !!ON_RENDER });
  return { ok: true, sha: nc.sha, files: changed, msg: 'Pushed ' + changed.length + ' file(s) to ' + GH_BRANCH + ' (' + nc.sha.slice(0, 7) + ').' + (ON_RENDER ? ' Render will redeploy and restart this server.' : '') };
}
async function setStableRef(shaVal) {
  try { await gh('GET', '/git/ref/heads/stable'); await gh('PATCH', '/git/refs/heads/stable', { sha: shaVal, force: true }); }
  catch (e) {
    if (e.status === 404) await gh('POST', '/git/refs', { ref: 'refs/heads/stable', sha: shaVal });
    else throw e;
  }
}
async function stableAction(action) {
  if (!ghReady()) await syncKeysFromFirebase();
  if (!ghReady()) throw new Error('GitHub is not configured: tap ðŸ”‘ to set token & repo.');
  if (action === 'mark') {
    const shaVal = process.env.RENDER_GIT_COMMIT || (await gh('GET', '/git/ref/heads/' + GH_BRANCH)).object.sha;
    await setStableRef(shaVal);
    dlog('STABLE', 'marked ' + shaVal);
    return { ok: true, msg: 'Marked ' + shaVal.slice(0, 7) + ' as the stable version.' };
  }
  if (action === 'restore') {
    let st;
    try { st = await gh('GET', '/git/ref/heads/stable'); } catch (e) { if (e.status === 404) throw new Error('No stable version marked yet.'); throw e; }
    const head = (await gh('GET', '/git/ref/heads/' + GH_BRANCH)).object.sha;
    const sc = await gh('GET', '/git/commits/' + st.object.sha);
    const hc = await gh('GET', '/git/commits/' + head);
    if (sc.tree.sha === hc.tree.sha) return { ok: true, msg: GH_BRANCH + ' already matches the stable version.' };
    const nc = await gh('POST', '/git/commits', { message: 'DevPatch: restore stable ' + st.object.sha.slice(0, 7), tree: sc.tree.sha, parents: [head] });
    await gh('PATCH', '/git/refs/heads/' + GH_BRANCH, { sha: nc.sha });
    dlog('STABLE', 'restored ' + st.object.sha);
    return { ok: true, msg: 'Restored the stable version as a new commit (' + nc.sha.slice(0, 7) + ').' + (ON_RENDER ? ' Render will redeploy.' : '') };
  }
  throw new Error('Unknown action.');
}

// ---------- Stage 5: Pre-Apply Verification Gate, Contract Integrity & Atomic Dual-Repo Mirror-Sync ----------
if (contextGraphMod) {
  const _cgWarm = setTimeout(function () { try { getGraphInstance(false); } catch (e) {} }, 1500);
  if (_cgWarm && typeof _cgWarm.unref === 'function') _cgWarm.unref();
}
function getGraphInstance(force) {
  if (!contextGraphMod) return null;
  try {
    const cg = contextGraphMod.getContextGraph({ root: ROOT, fresh: !!force });
    if (force) cg.build(true);
    return cg;
  } catch (e) {
    dlog('GRAPH', 'init error: ' + e.message);
    return null;
  }
}

function getSurroundingLines(text, searchSnippet, radius) {
  const rad = radius || 8;
  const lines = String(text || '').split('\n');
  const firstLine = String(searchSnippet || '').split('\n').map(function (l) { return l.trim(); }).filter(Boolean)[0] || '';
  if (!firstLine) return lines.slice(0, Math.min(20, lines.length)).map(function (l, i) { return 'L' + (i + 1) + ': ' + l; }).join('\n');
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].indexOf(firstLine.slice(0, 48)) >= 0) {
      const a = Math.max(0, i - rad);
      const b = Math.min(lines.length - 1, i + rad);
      const out = [];
      for (let k = a; k <= b; k++) out.push('L' + (k + 1) + ': ' + lines[k]);
      return out.join('\n');
    }
  }
  return lines.slice(0, Math.min(20, lines.length)).map(function (l, i) { return 'L' + (i + 1) + ': ' + l; }).join('\n');
}

function writeAtomicInRoot(repoRoot, rel, text, useCrlf) {
  const abs = path.join(repoRoot, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const data = Buffer.from(useCrlf ? text.replace(/\n/g, '\r\n') : text, 'utf8');
  const tmp = abs + '.devtmp';
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, abs);
  return data;
}

function restoreDualSnapshots(dualSnaps) {
  const errs = [];
  for (let i = 0; i < dualSnaps.length; i++) {
    const s = dualSnaps[i];
    const abs = path.join(s.repoRoot, s.file);
    try {
      if (!s.existed) {
        try { fs.unlinkSync(abs); } catch (e) {}
      } else {
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        const tmp = abs + '.devtmp';
        fs.writeFileSync(tmp, s.raw);
        fs.renameSync(tmp, abs);
      }
    } catch (e) {
      errs.push(s.repo + ':' + s.file + ': ' + e.message);
    }
  }
  return errs;
}

/**
 * Structured PATCH_READY applier with 3 in-memory pre-apply gates:
 *   Gate 1: Unique Anchor Gate (0 or >1 matches rejected with surroundingLines)
 *   Gate 2: Syntax Gate (vm.Script + node --check ESM fallback + JSON.parse)
 *   Gate 3: Contract Integrity Gate (context-graph.js cross-boundary check)
 * Plus Atomic Mirror-Sync Policy:
 *   - If syncMirrors === true and mirrorStatus === 'MIRROR-SYNCED', writes atomically to BOTH repos (full rollback on failure).
 *   - If mirrorStatus === 'MIRROR-DRIFTED', NEVER blindly overwrites sibling unless explicit sibling edits exist.
 */
async function applyStructuredEdits(payload) {
  payload = payload || {};
  const edits = Array.isArray(payload.edits) ? payload.edits : [];
  const syncMirrors = !!payload.syncMirrors;
  const allowContractWarnings = payload.allowContractWarnings !== false;
  if (!edits.length) {
    return { ok: false, gate: 'INPUT', reasonCode: 'EMPTY_EDITS', error: 'No edits provided.' };
  }

  const cg = getGraphInstance(false);
  const selfRepo = cg ? cg.discovery.selfLabel : 'EXTOS';
  const reposMap = cg ? cg.discovery.repos : (function () { const m = {}; m[selfRepo] = ROOT; return m; })();

  // Load current buffers in memory per repo:file
  const beforeBuffers = {}; // "REPO:file" -> { repo, repoRoot, file, text, crlf, existed, raw }
  const afterBuffers = {};  // "REPO:file" -> string
  const explicitTargetKeys = new Set();

  for (let i = 0; i < edits.length; i++) {
    const ed = edits[i] || {};
    const repo = String(ed.repo || selfRepo).toUpperCase();
    const repoRoot = reposMap[repo];
    const rel = String(ed.file || '').replace(/\\/g, '/').replace(/^\.?\//, '');
    if (!repoRoot) {
      return {
        ok: false, gate: 'GATE_1_ANCHOR', reasonCode: 'UNKNOWN_REPO',
        error: 'Target repo "' + repo + '" is not mounted on local disk.',
        diagnostics: { failingEdit: ed, reason: 'Repo not found on disk: ' + repo, surroundingLines: '' }
      };
    }
    if (!rel || rel.split('/').indexOf('..') >= 0 || path.isAbsolute(rel) || PROTECTED.test(rel)) {
      return {
        ok: false, gate: 'GATE_1_ANCHOR', reasonCode: 'PROTECTED',
        error: 'Protected or invalid target path: ' + rel,
        diagnostics: { failingEdit: ed, reason: 'Path is protected or invalid: ' + rel, surroundingLines: '' }
      };
    }

    const key = repo + ':' + rel;
    explicitTargetKeys.add(key);
    if (!beforeBuffers[key]) {
      const abs = path.resolve(repoRoot, rel);
      if (abs.indexOf(repoRoot + path.sep) !== 0) {
        return { ok: false, gate: 'GATE_1_ANCHOR', reasonCode: 'PATH_ESCAPE', error: 'Path escapes repo root: ' + rel };
      }
      let raw = null;
      try { raw = fs.readFileSync(abs); } catch (e) { raw = null; }
      const rawTxt = raw ? raw.toString('utf8') : '';
      const normTxt = rawTxt.replace(/\r\n/g, '\n');
      beforeBuffers[key] = { repo: repo, repoRoot: repoRoot, file: rel, text: normTxt, crlf: rawTxt.indexOf('\r\n') >= 0, existed: raw !== null, raw: raw };
      afterBuffers[key] = normTxt;
    }

    // GATE 1: Unique Anchor Gate (in memory)
    const search = normNL(ed.search || '');
    const replace = normNL(ed.replace || '');
    const curText = afterBuffers[key];

    if (!search.trim()) {
      if (beforeBuffers[key].existed) {
        return {
          ok: false, gate: 'GATE_1_ANCHOR', reasonCode: 'EMPTY_SEARCH_ON_EXISTING',
          error: 'Empty search block on existing file ' + key,
          diagnostics: { failingEdit: ed, reason: 'Existing file requires exact unique search anchor.', surroundingLines: getSurroundingLines(curText, '', 10) }
        };
      }
      afterBuffers[key] = replace.replace(/\n*$/, '\n');
      continue;
    }

    const occ = countOcc(curText, search);
    if (occ === 0) {
      return {
        ok: false, gate: 'GATE_1_ANCHOR', reasonCode: 'ANCHOR_NOT_FOUND',
        error: 'Unique Anchor Gate failed: search block matched 0 times in ' + key,
        diagnostics: {
          failingEdit: { repo: repo, file: rel, symbol: ed.symbol || null, search: search.slice(0, 400) },
          reason: 'Search snippet matched 0 times in ' + key,
          surroundingLines: getSurroundingLines(curText, search, 10)
        }
      };
    }
    if (occ > 1) {
      return {
        ok: false, gate: 'GATE_1_ANCHOR', reasonCode: 'ANCHOR_AMBIGUOUS',
        error: 'Unique Anchor Gate failed: search block matched ' + occ + ' times in ' + key,
        diagnostics: {
          failingEdit: { repo: repo, file: rel, symbol: ed.symbol || null, search: search.slice(0, 400) },
          reason: 'Search snippet matched ' + occ + ' times (must be unique). Include more surrounding context lines.',
          surroundingLines: getSurroundingLines(curText, search, 10)
        }
      };
    }
    if (search === replace) {
      return {
        ok: false, gate: 'GATE_1_ANCHOR', reasonCode: 'NOOP_EDIT',
        error: 'No-op edit: replace equals search in ' + key,
        diagnostics: { failingEdit: ed, reason: 'Replace text is identical to search text.', surroundingLines: getSurroundingLines(curText, search, 6) }
      };
    }
    const idx = curText.indexOf(search);
    afterBuffers[key] = curText.slice(0, idx) + replace + curText.slice(idx + search.length);
  }

  // GATE 2: In-Memory Syntax Gate (vm.Script + node --check ESM fallback + JSON.parse)
  const touchedKeys = Object.keys(afterBuffers);
  for (let i = 0; i < touchedKeys.length; i++) {
    const k = touchedKeys[i];
    const meta = beforeBuffers[k];
    const why = syntaxProblem(meta.file, afterBuffers[k]);
    if (why) {
      return {
        ok: false, gate: 'GATE_2_SYNTAX', reasonCode: 'SYNTAX_GUARD',
        error: 'Syntax Gate failed on ' + k + ': ' + why,
        diagnostics: {
          failingEdit: { repo: meta.repo, file: meta.file },
          reason: why,
          surroundingLines: getSurroundingLines(afterBuffers[k], '', 15)
        }
      };
    }
  }

  // GATE 3: Contract Integrity Gate (via context-graph.js)
  const contractWarnings = [];
  if (cg) {
    const byRepoPatched = {};
    touchedKeys.forEach(function (k) {
      const m = beforeBuffers[k];
      if (!byRepoPatched[m.repo]) byRepoPatched[m.repo] = {};
      byRepoPatched[m.repo][m.file] = afterBuffers[k];
    });
    const repoNames = Object.keys(byRepoPatched);
    for (let i = 0; i < repoNames.length; i++) {
      const rName = repoNames[i];
      const chk = cg.checkContractIntegrity(rName, byRepoPatched[rName]);
      if (chk.warnings && chk.warnings.length) {
        chk.warnings.forEach(function (w) { contractWarnings.push(w); });
      }
      if (!chk.ok && chk.violations && chk.violations.length) {
        const v0 = chk.violations[0];
        return {
          ok: false, gate: 'GATE_3_CONTRACT', reasonCode: 'CONTRACT_INTEGRITY',
          error: 'Contract Integrity Gate blocked patch: ' + chk.violations.map(function (v) { return v.reason; }).join('; '),
          diagnostics: {
            failingEdit: { repo: rName, file: v0.file, contract: v0.contract },
            reason: v0.reason,
            violations: chk.violations,
            surroundingLines: getSurroundingLines(byRepoPatched[rName][v0.file] || '', v0.contract, 8)
          }
        };
      }
    }
  }

  // ATOMIC MIRROR-SYNC POLICY
  const mirrorActions = [];
  const mirrorSkippedDrifted = [];
  const writePlan = []; // [{ repo, repoRoot, file, text, crlf, existed, raw, mirrorPropagated }]

  for (let i = 0; i < touchedKeys.length; i++) {
    const k = touchedKeys[i];
    const m = beforeBuffers[k];
    writePlan.push({
      repo: m.repo, repoRoot: m.repoRoot, file: m.file, text: afterBuffers[k],
      crlf: m.crlf, existed: m.existed, raw: m.raw, mirrorPropagated: false
    });

    if (syncMirrors && cg && cg.discovery.siblingFound) {
      const siblingRepo = m.repo === 'EXTOS' ? 'FFTBOT' : 'EXTOS';
      const sibKey = siblingRepo + ':' + m.file;
      const sibRoot = reposMap[siblingRepo];
      if (sibRoot && !explicitTargetKeys.has(sibKey)) {
        const status = cg.getMirrorStatus(m.file);
        if (status === 'MIRROR-SYNCED') {
          const sibAbs = path.resolve(sibRoot, m.file);
          let sibRaw = null;
          try { sibRaw = fs.readFileSync(sibAbs); } catch (e) { sibRaw = null; }
          const sibStr = sibRaw ? sibRaw.toString('utf8') : '';
          writePlan.push({
            repo: siblingRepo, repoRoot: sibRoot, file: m.file, text: afterBuffers[k],
            crlf: sibStr.indexOf('\r\n') >= 0, existed: sibRaw !== null, raw: sibRaw, mirrorPropagated: true
          });
          mirrorActions.push(m.repo + ' -> ' + siblingRepo + ':' + m.file);
        } else if (status === 'MIRROR-DRIFTED') {
          mirrorSkippedDrifted.push({
            file: m.file,
            skippedRepo: siblingRepo,
            reason: 'MIRROR-DRIFTED: refused blind overwrite of ' + siblingRepo + ':' + m.file + ' without explicit repo-specific edits.'
          });
        }
      }
    }
  }

  // Transactional atomic write across all planned files (with full rollback on ANY failure)
  const applied = [];
  try {
    for (let i = 0; i < writePlan.length; i++) {
      const wp = writePlan[i];
      const data = writeAtomicInRoot(wp.repoRoot, wp.file, wp.text, wp.crlf);
      const expectedSha = sha(data);
      const verifyRaw = fs.readFileSync(path.join(wp.repoRoot, wp.file));
      if (!verifyRaw || sha(verifyRaw) !== expectedSha) {
        throw new Error('Post-write checksum mismatch on ' + wp.repo + ':' + wp.file);
      }
      const postSyntax = syntaxProblem(wp.file, verifyRaw.toString('utf8').replace(/\r\n/g, '\n'));
      if (postSyntax) {
        throw new Error('Post-write syntax verification failed on ' + wp.repo + ':' + wp.file + ': ' + postSyntax);
      }
      applied.push(wp.repo + ':' + wp.file + (wp.mirrorPropagated ? ' (mirror-synced)' : ''));
    }
  } catch (writeErr) {
    const revErrs = restoreDualSnapshots(writePlan);
    return {
      ok: false, gate: 'WRITE_ATOMIC', reasonCode: 'WRITE_REVERTED', reverted: true,
      error: 'Atomic write failed (' + writeErr.message + '). Rolled back all files across both repos.' +
        (revErrs.length ? ' Rollback warnings: ' + revErrs.join('; ') : '')
    };
  }

  // Refresh incremental context-graph cache so subsequent calls see updated hashes/symbols
  try { if (cg) cg.build(false); } catch (e) {}

  dlog('PATCH', 'STRUCTURED OK: ' + applied.join(', '));
  emitBridge('patch_applied', { structured: true, changed: applied, mirrorActions: mirrorActions });

  return {
    ok: true,
    stage: 'patched',
    applied: applied,
    mirrorActions: mirrorActions,
    mirrorSkippedDrifted: mirrorSkippedDrifted,
    contractWarnings: allowContractWarnings ? contractWarnings : [],
    summary: String(payload.summary || ('Applied ' + edits.length + ' verified edit(s).'))
  };
}

// ---------- HTTP ----------
function loopback(req) {
  const a = req.socket && req.socket.remoteAddress;
  return (a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1') && !req.headers['x-forwarded-for'];
}
const fails = {};
function clientKey(req) { return String(req.headers['x-forwarded-for'] || (req.socket && req.socket.remoteAddress) || '').split(',')[0].trim(); }
function secretOk(req, SECRET) {
  const k = clientKey(req), now = Date.now();
  const f = fails[k] || (fails[k] = { n: 0, t: now });
  if (now - f.t > 60000) { f.n = 0; f.t = now; }
  if (f.n >= 8) return 429;
  const got = String(req.headers['x-dev-secret'] || '');
  const a = crypto.createHash('sha256').update(got).digest(), b = crypto.createHash('sha256').update(SECRET).digest();
  if (crypto.timingSafeEqual(a, b)) return 200;
  f.n++;
  return 401;
}
function send(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(body);
}
function readBody(req, limit) {
  return new Promise(function (resolve, reject) {
    let n = 0;
    const ch = [];
    req.on('data', function (c) { n += c.length; if (n > limit) { reject(new Error('Request too large')); req.destroy(); return; } ch.push(c); });
    req.on('end', function () { resolve(Buffer.concat(ch).toString('utf8')); });
    req.on('error', reject);
  });
}
function stateObj() {
  const w = scanWorkspace();
  const le = readJson(LAST_ERR);
  return {
    ok: true,
    boot: BOOT_ID,
    uptime: Math.round(process.uptime()),
    mode: ON_RENDER ? 'render' : (SUPERVISED ? 'local' : 'local-unsupervised'),
    canRestart: SUPERVISED && !ON_RENDER,
    autoPush: AUTO_PUSH,
    commit: process.env.RENDER_GIT_COMMIT || '',
    files: Object.keys(w.ws).map(function (f) { return { path: f, lines: w.ws[f].split('\n').length }; }),
    undo: hist.undo.map(function (e) { return e.label; }).slice(-5),
    undoCount: hist.undo.length,
    redoCount: hist.redo.length,
    gh: { configured: ghReady(), hasToken: !!GH_TOKEN, tokenHint: GH_TOKEN ? (GH_TOKEN.slice(0, 6) + '...' + GH_TOKEN.slice(-4)) : '', repo: GH_REPO, branch: GH_BRANCH },
    lastError: le,
    log: LOG.slice(-30)
  };
}

function emitThirdEye(ev) {
  setImmediate(function () {
    try {
      const base = String(process.env.THIRD_EYE_FB_URL || (new URL(KEYS_FB_URL).origin + '/third_eye_audit/fft/events.json')).trim();
      if (!base || typeof fetch !== 'function') return;
      fetch(base, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.assign({ ts: Date.now(), workspace: 'fft' }, ev))
      }).catch(function () {});
    } catch (e) {}
  });
}

function makeHandler(SECRET) {
  const routes = {
    state: async function () { return stateObj(); },
    payload: async function (b) { return makePayload(String(b.instruction || '').trim(), b.flags, b.errors); },
    classify: async function (b) { return Object.assign({ ok: true }, classify(b.text)); },
    errreport: async function (b) { return runtimeReport(b.errors); },
    'symbol-index': async function () { return buildSymbolIndexApi(); },
    'hash-slice': async function (b) { return buildHashedSlicesApi(b); },
    apply: async function (b) { return applyPatch(b.patch, b.opts); },
    'apply-unified': async function (b) { return applyUnifiedPatch(b); },
    'apply-structured': async function (b) { return applyStructuredEdits(b); },
    undo: async function (b) { return stepHistory('undo', !!b.force); },
    redo: async function (b) { return stepHistory('redo', !!b.force); },
    restart: async function () {
      if (!(SUPERVISED && !ON_RENDER)) return { ok: false, error: ON_RENDER ? 'A restart on Render would wipe unpushed patches: push to deploy instead.' : 'The server was not started by supervisor.js (use start.bat / start.sh).' };
      fs.mkdirSync(DIR, { recursive: true });
      fs.writeFileSync(RESTART_FLAG, String(Date.now()));
      setTimeout(function () { try { process.kill(process.pid, 'SIGTERM'); } catch (e) { /* ignore */ } }, 500);
      return { ok: true, msg: 'Restarting...' };
    },
    keys: async function (b) { return handleKeysRoute(b); },
    push: async function () { const _pt0 = Date.now(); const r = await pushToGitHub(); emitThirdEye({ level: r && r.ok ? 'OK' : 'ERR', loop: 'L4', quantumId: 'P21', edgeId: 'E07', nodeId: 'S3', ms: Date.now() - _pt0, msg: r && r.ok ? ('BG push OK ' + String(r.sha || '').slice(0, 7)) : ('BG push failed: ' + (r && r.error || '')), payload: r }); return r; },
    stable: async function (b) { return stableAction(String(b.action || '')); },
    ackerror: async function () { try { fs.unlinkSync(LAST_ERR); } catch (e) { /* ignore */ } return { ok: true }; }
  };
  const locked = { apply: 1, 'apply-unified': 1, 'apply-structured': 1, undo: 1, redo: 1, push: 1, stable: 1, keys: 1 };
  return function handle(req, res, pathname) {
    if (!ENABLED) return false;
    if (!ALLOW_REMOTE && !loopback(req)) return false;
    // Stage 5: 4 Local Context Graph API Endpoints (with CORS for EXTOS Chrome extension & localhost)
    if (pathname === '/api/context-atlas' || pathname === '/api/context-preview' || pathname === '/api/context-slice' || pathname === '/api/context-grep') {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-dev-secret, X-Admin-Key');
      if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return true; }
      const cg = getGraphInstance(false);
      if (!cg) { send(res, 503, { ok: false, error: 'context-graph.js module unavailable' }); return true; }
      if (pathname === '/api/context-atlas') {
        if (req.method !== 'GET') { send(res, 405, { ok: false, error: 'Use GET for /api/context-atlas' }); return true; }
        try {
          const forceRefresh = String(req.url || '').indexOf('refresh=1') >= 0;
          if (forceRefresh) cg.build(true);
          else cg.build(false);
          send(res, 200, cg.getAtlas());
        } catch (e) {
          send(res, 500, { ok: false, error: String((e && e.message) || e) });
        }
        return true;
      }
      if (req.method !== 'POST') { send(res, 405, { ok: false, error: 'Use POST for ' + pathname }); return true; }
      readBody(req, 2 * 1024 * 1024).then(function (raw) {
        let b = {};
        try { b = raw ? JSON.parse(raw) : {}; } catch (e) { send(res, 400, { ok: false, error: 'Bad JSON' }); return; }
        try {
          if (pathname === '/api/context-preview') {
            send(res, 200, cg.getPreview(b.targets || b.files || []));
          } else if (pathname === '/api/context-slice') {
            send(res, 200, cg.getSliceBundle(b));
          } else if (pathname === '/api/context-grep') {
            send(res, 200, cg.grepRepos(b));
          }
        } catch (e2) {
          send(res, 500, { ok: false, error: String((e2 && e2.message) || e2) });
        }
      }).catch(function (e) {
        try { send(res, 500, { ok: false, error: String((e && e.message) || e) }); } catch (x) {}
      });
      return true;
    }
    if (pathname === '/dev' || pathname === '/dev/') {
      if (req.method !== 'GET') return false;
      fs.readFile(path.join(ROOT, 'public', 'dev.html'), function (err, buf) {
        if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('public/dev.html not found'); return; }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(buf);
      });
      return true;
    }
    if (pathname.indexOf('/dev/api/') !== 0) return false;
    const name = pathname.slice(9);
    const origin = req.headers.origin;
    const isTrustedCrossOrigin = (function () {
      if (!origin) return false;
      try {
        const ou = new URL(origin);
        if (ou.host === req.headers.host) return true;
        if (ou.protocol === 'chrome-extension:' && (loopback(req) || ALLOW_REMOTE)) return true;
        if (ALLOW_REMOTE && (/^[a-z0-9-]+\.onrender\.com$/i.test(ou.host))) return true;
        if (ALLOW_REMOTE && (/^(888znq\.github\.io|localhost|127\.0\.0\.1)$/i.test(ou.hostname))) return true;
        const extra = String(process.env.DEV_TRUSTED_ORIGINS || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
        if (extra.indexOf(origin) >= 0 || extra.indexOf(ou.host) >= 0) return true;
      } catch (e) { /* ignore */ }
      return false;
    })();
    if (req.method === 'OPTIONS' && isTrustedCrossOrigin) {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, x-dev-secret'
      });
      res.end();
      return true;
    }
    if (req.method !== 'POST' || !routes[name]) { send(res, 404, { ok: false, error: 'Not found' }); return true; }
    if (origin) {
      if (isTrustedCrossOrigin) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-dev-secret');
      } else {
        send(res, 403, { ok: false, error: 'Cross-origin request refused' });
        return true;
      }
    }
    const sc = NO_SECRET ? 200 : secretOk(req, SECRET);
    if (sc !== 200) { send(res, sc, { ok: false, error: sc === 429 ? 'Too many wrong secrets: wait a minute.' : 'Wrong or missing dev secret.' }); return true; }
    readBody(req, 3 * 1024 * 1024).then(function (raw) {
      let b = {};
      try { b = raw ? JSON.parse(raw) : {}; } catch (e) { send(res, 400, { ok: false, error: 'Bad JSON' }); return null; }
      if (locked[name]) {
        if (busy) { send(res, 409, { ok: false, error: 'Busy: another patch action is running.' }); return null; }
        busy = true;
      }
      return routes[name](b).then(function (r) { send(res, 200, r); }, function (e) { send(res, 200, { ok: false, error: String((e && e.message) || e) }); })
        .then(function () { if (locked[name]) busy = false; });
    }).catch(function (e) { busy = false; try { send(res, 500, { ok: false, error: String((e && e.message) || e) }); } catch (x) { /* ignore */ } });
    return true;
  };
}

// ---------- startup ----------
let handle = function () { return false; };
if (ENABLED) {
  let secret = String(process.env.DEV_SECRET || '');
  if (!secret && !ON_RENDER && !NO_SECRET) {
    try {
      secret = fs.existsSync(SECRET_FILE) ? fs.readFileSync(SECRET_FILE, 'utf8').trim() : '';
      if (!secret) { fs.mkdirSync(DIR, { recursive: true }); secret = crypto.randomBytes(12).toString('hex'); fs.writeFileSync(SECRET_FILE, secret); }
      dlog('SECRET', 'local dev secret is in .devpatch/secret.txt: ' + secret);
    } catch (e) { secret = ''; }
  }
  if (secret.length < 16 && !NO_SECRET) {
    dlog('OFF', 'DEV_PATCH=1 but DEV_SECRET is missing or shorter than 16 characters: the patch tool stays OFF.');
  } else {
    handle = makeHandler(secret);
    dlog('ON', 'patch tool at /dev (' + (ALLOW_REMOTE ? 'REMOTE ALLOWED' : 'local only') + ', ' + (ON_RENDER ? 'render' : (SUPERVISED ? 'supervised' : 'unsupervised')) + ', auto-push ' + (AUTO_PUSH ? 'ON' : 'OFF') + ', boot ' + BOOT_ID + ')');
    syncKeysFromFirebase().then(function () { emitThirdEye({ level: ghReady() ? 'OK' : 'DRIFT', loop: 'L1', quantumId: 'P02', edgeId: 'E01', nodeId: 'S3', msg: ghReady() ? ('Boot ' + BOOT_ID + ' Firebase keys hydrated') : ('Boot ' + BOOT_ID + ' missing GH key') }); }).catch(function () {});
    // a restart after a patch counts as healthy when it survives 20 s
    const pend = readJson(PENDING);
    if (pend && pend.t && Date.now() - pend.t < 180000) {
      setTimeout(function () { try { fs.unlinkSync(PENDING); } catch (e) { /* ignore */ } dlog('HEALTH', 'new version survived 20 s'); }, 20000).unref();
    } else if (pend) { try { fs.unlinkSync(PENDING); } catch (e) { /* ignore */ } }
    // on Render: a deploy that stays up 10 minutes without an uncaught exception becomes "stable"
    let crashed = false;
    process.on('uncaughtExceptionMonitor', function () { crashed = true; });
    if (ON_RENDER && ghReady() && process.env.RENDER_GIT_COMMIT && process.env.DEV_AUTO_STABLE !== '0') {
      setTimeout(function () {
        if (crashed) { dlog('STABLE', 'not marked: an uncaught exception happened'); return; }
        setStableRef(process.env.RENDER_GIT_COMMIT).then(function () { dlog('STABLE', 'auto-marked ' + process.env.RENDER_GIT_COMMIT); }, function (e) { dlog('STABLE', 'auto-mark failed: ' + e.message); });
      }, 10 * 60 * 1000).unref();
    }
  }
}

// One-line hook for server.js:  require('./devpatch').attach(require('http'));
// Wraps the HTTP 'request' event, so it works for plain http and for express alike. Does nothing unless DEV_PATCH=1.
function attach(httpMod) {
  if (!ENABLED || !httpMod || !httpMod.Server || httpMod.Server.prototype.__devpatch) return false;
  const orig = httpMod.Server.prototype.emit;
  httpMod.Server.prototype.emit = function (ev, req, res) {
    if (ev === 'request' && req && res) {
      try { if (handle(req, res, String(req.url || '/').split('?')[0])) return true; } catch (e) { dlog('ERR', 'handler: ' + e.message); }
    }
    return orig.apply(this, arguments);
  };
  httpMod.Server.prototype.__devpatch = true;
  return true;
}

module.exports = {
  attach: attach,
  handle: function (req, res, pathname) { return handle(req, res, pathname); },
  _test: { parseAllBlocks: parseAllBlocks, scanWorkspace: scanWorkspace, selectFilesForPrompt: selectFilesForPrompt, makePayload: makePayload, syntaxProblem: syntaxProblem, parityProblem: parityProblem, classify: classify, bootCanary: bootCanary, applyPatch: applyPatch, applyUnifiedPatch: applyUnifiedPatch, buildSymbolIndexApi: buildSymbolIndexApi, buildHashedSlicesApi: buildHashedSlicesApi, applyStructuredEdits: applyStructuredEdits, getGraphInstance: getGraphInstance }
};
// ===== END OF PART 2 (devpatch_part2.js) =====
