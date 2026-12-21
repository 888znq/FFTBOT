'use strict';
/**
 * context-graph.js — Deterministic Dual-Repo Atlas, 3-Tier Code Slicer,
 * Unified Cross-Boundary Contract Index, Bidirectional Contract Auto-Completer,
 * and Token Budget Governor for EXTOS-main <-> FFTBOT-main.
 *
 * Pure Node.js built-ins only (zero external dependencies).
 * Identical drop-in copy in BOTH EXTOS-main/context-graph.js and FFTBOT-main/context-graph.js.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SCHEMA_VERSION = 1;
const SLICE_FULL_THRESHOLD_BYTES = 10 * 1024; // 10 KB
const DEFAULT_TOKEN_BUDGET = 22000;
const CHARS_PER_TOKEN = 3.8;
const MAX_FILE_BYTES = 3 * 1024 * 1024;

const IGNORE_DIRS = new Set([
  '.git',
  '.github',
  'node_modules',
  '.devpatch',
  'backups',
  'pull_backups',
  '_to_delete'
]);

const IGNORE_FILES = new Set([
  'package-lock.json',
  'adblock_rules.json',
  '.gitignore',
  '.env',
  '.DS_Store'
]);

const INDEXABLE_EXT_RE = /\.(js|mjs|cjs|html|htm|css|json|md)$/i;

const SHARED_STATE_FILES = new Set([
  'public/js/state.js',
  'settings.js',
  'botsettings.js',
  'src/constants.js'
]);

function estimateTokens(str) {
  if (!str) return 0;
  return Math.ceil(String(str).length / CHARS_PER_TOKEN);
}

function sha256Buf(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sha256Str(str) {
  return crypto.createHash('sha256').update(String(str || ''), 'utf8').digest('hex');
}

function normRel(rel) {
  return String(rel || '').replace(/\\/g, '/').replace(/^\.?\//, '');
}

function detectRepoLabel(dirPath) {
  const base = path.basename(dirPath).toLowerCase();
  if (fs.existsSync(path.join(dirPath, 'extos-server.js')) || fs.existsSync(path.join(dirPath, 'manifest.json'))) {
    return 'EXTOS';
  }
  if (base.indexOf('extos') >= 0) return 'EXTOS';
  if (base.indexOf('fftbot') >= 0 || fs.existsSync(path.join(dirPath, 'server.js'))) {
    return 'FFTBOT';
  }
  return 'EXTOS';
}

function looksLikeRepoDir(dirPath) {
  try {
    if (!fs.existsSync(dirPath) || !fs.statSync(dirPath).isDirectory()) return false;
    return (
      fs.existsSync(path.join(dirPath, 'package.json')) ||
      fs.existsSync(path.join(dirPath, 'server.js')) ||
      fs.existsSync(path.join(dirPath, 'extos-server.js')) ||
      fs.existsSync(path.join(dirPath, 'index.html'))
    );
  } catch (e) {
    return false;
  }
}

function discoverRepos(primaryRoot, opts) {
  opts = opts || {};
  const rootAbs = path.resolve(primaryRoot || __dirname);
  const selfLabel = opts.selfLabel || detectRepoLabel(rootAbs);
  const siblingLabel = selfLabel === 'EXTOS' ? 'FFTBOT' : 'EXTOS';
  const parentDir = path.dirname(rootAbs);

  let siblingAbs = null;
  const envSibling = String(opts.siblingDir || process.env.SIBLING_REPO_DIR || '').trim();
  if (envSibling) {
    const resolvedEnv = path.resolve(rootAbs, envSibling);
    if (resolvedEnv !== rootAbs && looksLikeRepoDir(resolvedEnv)) {
      siblingAbs = resolvedEnv;
    }
  }

  if (!siblingAbs) {
    const candidates = selfLabel === 'EXTOS'
      ? ['FFTBOT-main', 'FFTBOT', 'fftbot-main', 'fftbot']
      : ['EXTOS-main', 'EXTOS', 'extos-main', 'extos'];
    for (let i = 0; i < candidates.length; i++) {
      const cand = path.resolve(parentDir, candidates[i]);
      if (cand !== rootAbs && looksLikeRepoDir(cand)) {
        siblingAbs = cand;
        break;
      }
    }
  }

  const repos = {};
  if (selfLabel === 'EXTOS') {
    repos.EXTOS = rootAbs;
    if (siblingAbs) repos.FFTBOT = siblingAbs;
  } else {
    if (siblingAbs) repos.EXTOS = siblingAbs;
    repos.FFTBOT = rootAbs;
  }

  return {
    selfLabel: selfLabel,
    primaryRoot: rootAbs,
    siblingLabel: siblingAbs ? siblingLabel : null,
    siblingRoot: siblingAbs,
    siblingFound: !!siblingAbs,
    repos: repos,
    repoOrder: Object.keys(repos).sort(function (a, b) {
      if (a === 'EXTOS') return -1;
      if (b === 'EXTOS') return 1;
      return a < b ? -1 : (a > b ? 1 : 0);
    })
  };
}

function walkRepoFiles(repoRoot) {
  const out = [];
  function walk(dir, prefix, depth) {
    if (depth > 8) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (e) {
      return;
    }
    entries.sort(function (a, b) {
      return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0);
    });
    for (let i = 0; i < entries.length; i++) {
      const ent = entries[i];
      if (ent.isDirectory()) {
        if (IGNORE_DIRS.has(ent.name) || ent.name.charAt(0) === '.') continue;
        walk(path.join(dir, ent.name), prefix + ent.name + '/', depth + 1);
        continue;
      }
      if (!ent.isFile()) continue;
      const rel = prefix + ent.name;
      if (IGNORE_FILES.has(ent.name) || IGNORE_FILES.has(rel)) continue;
      if (/\.devtmp$|\.tmp$/i.test(ent.name)) continue;
      if (!INDEXABLE_EXT_RE.test(ent.name)) continue;
      const abs = path.join(dir, ent.name);
      let st;
      try {
        st = fs.statSync(abs);
      } catch (e) {
        continue;
      }
      if (st.size > MAX_FILE_BYTES) continue;
      out.push({ rel: rel, abs: abs, size: st.size, mtimeMs: Math.floor(st.mtimeMs) });
    }
  }
  walk(repoRoot, '', 0);
  out.sort(function (a, b) {
    return a.rel < b.rel ? -1 : (a.rel > b.rel ? 1 : 0);
  });
  return out;
}

function inferRoleFromHeader(rel, text, symbols) {
  const lines = String(text || '').split('\n').slice(0, 12);
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i].trim();
    if (!ln || ln === "'use strict';" || ln === '"use strict";' || ln === '<!DOCTYPE html>') continue;
    const cm = /^\/\/\s*(.+)$/.exec(ln);
    if (cm && cm[1].length >= 10 && !/^[=\-*#]+$/.test(cm[1])) {
      return cm[1].replace(/\s+/g, ' ').trim().slice(0, 110);
    }
    const bm = /^\/\*\*?\s*\*?\s*(.+?)(?:\*\/)?$/.exec(ln);
    if (bm && bm[1].length >= 10 && !/^AI-NOTES$/i.test(bm[1].trim())) {
      return bm[1].replace(/^\*+\s*/, '').replace(/\s+/g, ' ').trim().slice(0, 110);
    }
    const tm = /<title>([^<]+)<\/title>/i.exec(ln);
    if (tm) return 'HTML page: ' + tm[1].trim().slice(0, 90);
    if (/^\s*#\s+(.+)$/.exec(ln) && /\.md$/i.test(rel)) {
      return 'Doc: ' + ln.replace(/^#+\s*/, '').trim().slice(0, 90);
    }
  }
  const base = path.basename(rel);
  if (/\.css$/i.test(rel)) return 'Stylesheet for ' + base.replace(/\.css$/i, '');
  if (/\.json$/i.test(rel)) return 'JSON config (' + base + ')';
  if (/\.html?$/i.test(rel)) return 'HTML UI (' + base + ')';
  if (symbols && symbols.length) {
    return 'JS module (' + symbols.slice(0, 4).map(function (s) { return s.name; }).join(', ') + ')';
  }
  return 'Module ' + rel;
}

function computeBraceTimeline(text) {
  const s = String(text || '');
  const n = s.length;
  const lineStartDepth = [0];
  const lineEndDepth = [];
  let depth = 0;
  let i = 0;
  let prev = '';
  const tplStack = [];

  function pushLine() {
    lineEndDepth.push(depth);
    lineStartDepth.push(depth);
  }

  while (i < n) {
    const c = s[i];
    const d = s[i + 1];
    if (c === '\n') {
      pushLine();
      i++;
      continue;
    }
    if (c === '/' && d === '/') {
      i += 2;
      while (i < n && s[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && d === '*') {
      i += 2;
      while (i < n && !(s[i] === '*' && s[i + 1] === '/')) {
        if (s[i] === '\n') pushLine();
        i++;
      }
      i += 2;
      continue;
    }
    if (c === '"' || c === "'") {
      const q = c;
      i++;
      while (i < n && s[i] !== q) {
        if (s[i] === '\\') {
          if (s[i + 1] === '\n') pushLine();
          i += 2;
          continue;
        }
        if (s[i] === '\n') break;
        i++;
      }
      if (i < n && s[i] === q) i++;
      prev = q;
      continue;
    }
    if (c === '`') {
      i++;
      while (i < n) {
        if (s[i] === '\\') {
          if (s[i + 1] === '\n') pushLine();
          i += 2;
          continue;
        }
        if (s[i] === '\n') {
          pushLine();
          i++;
          continue;
        }
        if (s[i] === '`') {
          i++;
          break;
        }
        if (s[i] === '$' && s[i + 1] === '{') {
          tplStack.push(depth);
          depth++;
          i += 2;
          break;
        }
        i++;
      }
      prev = '`';
      continue;
    }
    if (c === '/') {
      let isRx = prev === '' || /[(,=:\[!&|?{};+\-*%<>~^]/.test(prev);
      if (!isRx && /[A-Za-z]/.test(prev)) {
        isRx = /(?:^|[^\w$.])(?:return|typeof|case|in|of|void|delete|throw|new|else|do)\s*$/.test(
          s.slice(Math.max(0, i - 14), i)
        );
      }
      if (isRx) {
        let j = i + 1;
        let inCls = false;
        let closed = false;
        while (j < n && s[j] !== '\n') {
          if (s[j] === '\\') { j += 2; continue; }
          if (s[j] === '[') inCls = true;
          else if (s[j] === ']') inCls = false;
          else if (s[j] === '/' && !inCls) { closed = true; break; }
          j++;
        }
        if (closed) {
          i = j + 1;
          while (i < n && /[a-z]/i.test(s[i])) i++;
          prev = ')';
          continue;
        }
      }
      prev = '/';
      i++;
      continue;
    }
    if (c === '{') {
      depth++;
      prev = '{';
      i++;
      continue;
    }
    if (c === '}') {
      depth = Math.max(0, depth - 1);
      if (tplStack.length && tplStack[tplStack.length - 1] === depth) {
        tplStack.pop();
        i++;
        while (i < n) {
          if (s[i] === '\\') {
            if (s[i + 1] === '\n') pushLine();
            i += 2;
            continue;
          }
          if (s[i] === '\n') { pushLine(); i++; continue; }
          if (s[i] === '`') { i++; break; }
          if (s[i] === '$' && s[i + 1] === '{') {
            tplStack.push(depth);
            depth++;
            i += 2;
            break;
          }
          i++;
        }
        prev = '`';
        continue;
      }
      prev = '}';
      i++;
      continue;
    }
    if (!/\s/.test(c)) prev = c;
    i++;
  }
  lineEndDepth.push(depth);
  return { lineStartDepth: lineStartDepth, lineEndDepth: lineEndDepth };
}

function findBlockEndLine(lines, startIdx, timeline) {
  const startDepth = timeline.lineStartDepth[startIdx] || 0;
  let opened = false;
  for (let i = startIdx; i < lines.length; i++) {
    const endD = timeline.lineEndDepth[i] != null ? timeline.lineEndDepth[i] : startDepth;
    const stD = timeline.lineStartDepth[i] != null ? timeline.lineStartDepth[i] : startDepth;
    if (endD > startDepth || (i > startIdx && stD > startDepth)) opened = true;
    if (opened && endD <= startDepth) return i + 1;
    if (!opened && i > startIdx + 3 && /;\s*$/.test(lines[i])) return i + 1;
  }
  return Math.min(lines.length, startIdx + 1);
}

function parseJsSymbols(text) {
  const lines = String(text || '').split('\n');
  const timeline = computeBraceTimeline(text);
  const symbols = [];
  const seenKey = new Set();

  function addSym(name, kind, startLine, endLine, sig) {
    if (!name) return;
    const key = name + '@' + startLine;
    if (seenKey.has(key)) return;
    seenKey.add(key);
    symbols.push({
      name: name,
      kind: kind,
      startLine: startLine,
      endLine: Math.max(startLine, endLine),
      signature: String(sig || '').trim().slice(0, 140)
    });
  }

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) continue;
    const depth = timeline.lineStartDepth[i] || 0;
    if (depth > 2) continue;

    let m;
    m = /^(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(([^)]*)\)/.exec(trimmed);
    if (m) {
      addSym(m[1], 'function', i + 1, findBlockEndLine(lines, i, timeline), trimmed.replace(/\{[\s\S]*$/, '').trim());
      continue;
    }
    m = /^(?:export\s+(?:default\s+)?)?class\s+([A-Za-z_$][\w$]*)(?:\s+extends\s+[\w$.]+)?/.exec(trimmed);
    if (m) {
      addSym(m[1], 'class', i + 1, findBlockEndLine(lines, i, timeline), trimmed.replace(/\{[\s\S]*$/, '').trim());
      continue;
    }
    m = /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:\([^)]*\)\s*=>|function\s*\*?\s*\([^)]*\)|[A-Za-z_$][\w$]*\s*=>)/.exec(trimmed);
    if (m) {
      addSym(m[1], 'function', i + 1, findBlockEndLine(lines, i, timeline), trimmed.replace(/\{[\s\S]*$/, '').trim());
      continue;
    }
    m = /^(?:window|globalThis|global|self)\.([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:function|\(|\{)/.exec(trimmed);
    if (m && depth <= 1) {
      addSym('window.' + m[1], 'export', i + 1, findBlockEndLine(lines, i, timeline), trimmed.replace(/\{[\s\S]*$/, '').trim());
      continue;
    }
    m = /^if\s*\([^)]*pathname\s*===\s*['"`](\/[^'"`]+)['"`]/.exec(trimmed);
    if (m) {
      addSym('route:' + m[1], 'route', i + 1, findBlockEndLine(lines, i, timeline), trimmed.slice(0, 120));
      continue;
    }
    if (depth === 2) {
      m = /^([a-zA-Z_$][\w$]*)\s*:\s*(?:async\s+)?function\s*\(([^)]*)\)/.exec(trimmed);
      if (m) {
        addSym(m[1], 'handler', i + 1, findBlockEndLine(lines, i, timeline), trimmed.replace(/\{[\s\S]*$/, '').trim());
        continue;
      }
    }
    m = /^(?:window|document|chrome\.runtime\.onMessage)\.(?:addEventListener|addListener)\(\s*['"`]?([A-Za-z0-9_-]+)?/.exec(trimmed);
    if (m && depth <= 1) {
      const evName = m[1] || 'listener';
      addSym('on:' + evName + '@' + (i + 1), 'listener', i + 1, findBlockEndLine(lines, i, timeline), trimmed.slice(0, 120));
      continue;
    }
    if (depth <= 1) {
      m = /^(?:export\s+)?(?:const|let|var)\s+([A-Z][A-Z0-9_]{2,}|[A-Za-z_$][\w$]*)\s*=\s*(\{|\[)/.exec(trimmed);
      if (m) {
        const endLine = findBlockEndLine(lines, i, timeline);
        if (endLine - (i + 1) >= 2 || /^[A-Z0-9_]+$/.test(m[1])) {
          addSym(m[1], 'const', i + 1, endLine, trimmed.slice(0, 110));
        }
      }
    }
  }

  let headerEndLine = Math.min(lines.length, 45);
  for (let i = 0; i < symbols.length; i++) {
    if (symbols[i].kind === 'function' || symbols[i].kind === 'class' || symbols[i].kind === 'route') {
      headerEndLine = Math.max(1, Math.min(90, symbols[i].startLine - 1));
      break;
    }
  }

  return { symbols: symbols, headerEndLine: headerEndLine };
}

function parseHtmlSymbols(text) {
  const lines = String(text || '').split('\n');
  const symbols = [];
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    let m;
    if ((m = /<style\b[^>]*>/i.exec(ln))) {
      let end = i + 1;
      for (let j = i; j < lines.length; j++) {
        if (/<\/style>/i.test(lines[j])) { end = j + 1; break; }
      }
      symbols.push({ name: 'style@' + (i + 1), kind: 'html-style', startLine: i + 1, endLine: end, signature: '<style> block' });
    } else if ((m = /<script\b([^>]*)>/i.exec(ln))) {
      const attrs = m[1] || '';
      const srcM = /\bsrc=["']([^"']+)["']/i.exec(attrs);
      if (srcM) {
        symbols.push({ name: 'script:' + srcM[1], kind: 'html-script-ref', startLine: i + 1, endLine: i + 1, signature: '<script src="' + srcM[1] + '">' });
      } else {
        let end = i + 1;
        for (let j = i; j < lines.length; j++) {
          if (/<\/script>/i.test(lines[j])) { end = j + 1; break; }
        }
        symbols.push({ name: 'inline-script@' + (i + 1), kind: 'html-script', startLine: i + 1, endLine: end, signature: 'inline <script> block' });
      }
    } else if ((m = /<(div|section|nav|header|footer|main|form|iframe|aside)\b[^>]*\bid=["']([^"']+)["']/i.exec(ln))) {
      const tag = m[1].toLowerCase();
      const id = m[2];
      let end = Math.min(lines.length, i + 12);
      const closeRe = new RegExp('</' + tag + '>', 'i');
      for (let j = i; j < Math.min(lines.length, i + 120); j++) {
        if (closeRe.test(lines[j])) { end = j + 1; break; }
      }
      symbols.push({ name: '#' + id, kind: 'html-id', startLine: i + 1, endLine: end, signature: '<' + tag + ' id="' + id + '">' });
    }
  }
  return { symbols: symbols, headerEndLine: Math.min(lines.length, 25) };
}

function parseCssSymbols(text) {
  const lines = String(text || '').split('\n');
  const timeline = computeBraceTimeline(text);
  const symbols = [];
  for (let i = 0; i < lines.length; i++) {
    const depth = timeline.lineStartDepth[i] || 0;
    if (depth !== 0) continue;
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith('/*') || trimmed.startsWith('*') || trimmed.startsWith('*/')) continue;
    if (trimmed.indexOf('{') >= 0 || (i + 1 < lines.length && lines[i + 1].trim().startsWith('{'))) {
      const sel = trimmed.replace(/\{[\s\S]*$/, '').trim();
      if (!sel) continue;
      const endLine = findBlockEndLine(lines, i, timeline);
      const shortName = sel.split(',')[0].trim().slice(0, 64);
      symbols.push({
        name: shortName,
        kind: sel.startsWith('@') ? 'css-at' : 'css-rule',
        startLine: i + 1,
        endLine: endLine,
        signature: sel.slice(0, 120)
      });
    }
  }
  return { symbols: symbols, headerEndLine: Math.min(lines.length, 25) };
}

function parseJsonSymbols(text) {
  const lines = String(text || '').split('\n');
  const symbols = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^  "([^"]+)"\s*:/.exec(lines[i]);
    if (m) {
      symbols.push({ name: m[1], kind: 'json-key', startLine: i + 1, endLine: i + 1, signature: '"' + m[1] + '"' });
    }
  }
  return { symbols: symbols, headerEndLine: Math.min(lines.length, 30) };
}

function parseFileStructure(rel, text) {
  if (/\.(js|mjs|cjs)$/i.test(rel)) return parseJsSymbols(text);
  if (/\.html?$/i.test(rel)) return parseHtmlSymbols(text);
  if (/\.css$/i.test(rel)) return parseCssSymbols(text);
  if (/\.json$/i.test(rel)) return parseJsonSymbols(text);
  const lines = String(text || '').split('\n');
  const symbols = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(#{1,3})\s+(.+)$/.exec(lines[i]);
    if (m) symbols.push({ name: m[2].trim().slice(0, 60), kind: 'heading', startLine: i + 1, endLine: i + 1, signature: lines[i].trim() });
  }
  return { symbols: symbols, headerEndLine: Math.min(lines.length, 20) };
}

function findOwnerSymbol(symbols, lineNo) {
  let owner = null;
  for (let i = 0; i < symbols.length; i++) {
    const s = symbols[i];
    if (lineNo >= s.startLine && lineNo <= s.endLine) {
      if (!owner || (s.endLine - s.startLine) <= (owner.endLine - owner.startLine)) {
        owner = s;
      }
    }
  }
  return owner ? owner.name : null;
}

const KNOWN_HTTP_ROUTES_RE = /['"`](\/(?:api\/[\w\-./]+|dev\/api\/[\w\-]+|bridge\/[\w\-]+|control|state|ticks-batch|ticks|status|trade|ping|monitor|health|dev|extos))['"`]/g;
const KNOWN_MSG_KEYS = [
  'sendToAI', 'aiReply', 'aiFinal', 'aiCode', 'aiError', 'nutsMode',
  'extVoiceResult', 'extTriggerPayload', 'extVoiceState',
  'trinityOS_pair', 'trinityOS_dir', 'trinityOS_trade',
  'splitViewReady', 'splitViewMenu', 'splitViewTap',
  'voice-scan', 'voice-scan-result', 'voice-act', 'voice-click', 'voice-click-result',
  'voice-type', 'voice-scroll', 'extos-url-update',
  'patch_applied', 'patch_pushed', 'extos_event',
  'RELOAD_APP', 'GET_ACTIVE_DOWNLOADS', 'DOWNLOAD_UPDATE', 'SHOW_DOWNLOAD', 'OPEN_DOWNLOAD', 'CANCEL_DOWNLOAD'
];
const DOM_ID_IGNORE = new Set(['utf-8', 'viewport', 'en', 'text', 'button', 'checkbox', 'password', 'hidden', 'none', 'auto']);

function extractFileContracts(rel, text, symbols) {
  const contracts = {
    httpDefined: [],
    httpCalled: [],
    msgEmit: [],
    msgListen: [],
    domHtml: [],
    domCss: [],
    domJs: [],
    stateWrite: [],
    stateRead: []
  };

  const lines = String(text || '').split('\n');
  const isHtml = /\.html?$/i.test(rel);
  const isCss = /\.css$/i.test(rel);
  const isJs = /\.(js|mjs|cjs)$/i.test(rel);
  const seen = new Set();

  function pushUnique(arr, key, lineNo) {
    const dk = arr === contracts.httpDefined ? 'hd:' :
      arr === contracts.httpCalled ? 'hc:' :
      arr === contracts.msgEmit ? 'me:' :
      arr === contracts.msgListen ? 'ml:' :
      arr === contracts.domHtml ? 'dh:' :
      arr === contracts.domCss ? 'dc:' :
      arr === contracts.domJs ? 'dj:' :
      arr === contracts.stateWrite ? 'sw:' : 'sr:';
    const fullK = dk + key;
    if (seen.has(fullK)) return;
    seen.add(fullK);
    arr.push({ key: key, line: lineNo, symbol: findOwnerSymbol(symbols, lineNo) });
  }

  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    const lineNo = i + 1;
    let m;

    if (isJs || isHtml) {
      KNOWN_HTTP_ROUTES_RE.lastIndex = 0;
      while ((m = KNOWN_HTTP_ROUTES_RE.exec(ln))) {
        const route = m[1];
        const isDef = /(?:pathname\s*===|pathname\.indexOf|app\.(?:get|post|put|delete)|router\.(?:get|post))/.test(ln) ||
          (rel === 'devpatch.js' && /\/dev\/api\/|\/api\/context-/.test(ln));
        if (isDef) pushUnique(contracts.httpDefined, route, lineNo);
        else pushUnique(contracts.httpCalled, route, lineNo);
      }
      if (rel === 'devpatch.js') {
        const dm = /^\s+(state|payload|classify|errreport|apply|applyStructured|undo|redo|restart|keys|push|stable|ackerror)\s*:\s*async\s+function/.exec(ln);
        if (dm) pushUnique(contracts.httpDefined, '/dev/api/' + dm[1], lineNo);
      }
      if (isHtml && /api\(['"`]([a-z-]+)['"`]/i.test(ln)) {
        const am = /api\(['"`]([a-z-]+)['"`]/i.exec(ln);
        if (am) pushUnique(contracts.httpCalled, '/dev/api/' + am[1], lineNo);
      }
    }

    if (isJs || isHtml) {
      if (/(?:postMessage|sendMessage|broadcast|emitBridge)\s*\(/.test(ln)) {
        const tm = /type\s*:\s*['"`]([A-Za-z0-9_.:-]+)['"`]/.exec(ln);
        if (tm) pushUnique(contracts.msgEmit, tm[1], lineNo);
        const bm = /(?:broadcast|emitBridge)\(\s*['"`]([A-Za-z0-9_.:-]+)['"`]/.exec(ln);
        if (bm) pushUnique(contracts.msgEmit, bm[1], lineNo);
        for (let k = 0; k < KNOWN_MSG_KEYS.length; k++) {
          const mk = KNOWN_MSG_KEYS[k];
          if (ln.indexOf(mk) >= 0) pushUnique(contracts.msgEmit, mk, lineNo);
        }
      }
      if (/(?:\.type\s*===|case\s+['"`]|onMessage|addEventListener\s*\(\s*['"`]message['"`])/.test(ln)) {
        const lm = /(?:type\s*===|case)\s*['"`]([A-Za-z0-9_.:-]+)['"`]/.exec(ln);
        if (lm) pushUnique(contracts.msgListen, lm[1], lineNo);
      }
      for (let k = 0; k < KNOWN_MSG_KEYS.length; k++) {
        const mk = KNOWN_MSG_KEYS[k];
        if (ln.indexOf(mk) >= 0) {
          if (/(?:postMessage|sendMessage|broadcast|emitBridge)/.test(ln)) {
            pushUnique(contracts.msgEmit, mk, lineNo);
          } else if (/(?:\bd\.|\bmsg\.|\bdata\.|\be\.data|===)/.test(ln)) {
            pushUnique(contracts.msgListen, mk, lineNo);
          }
        }
      }
    }

    if (isHtml) {
      const idRe = /\bid=["']([A-Za-z][A-Za-z0-9_-]{1,48})["']/g;
      while ((m = idRe.exec(ln))) {
        if (!DOM_ID_IGNORE.has(m[1])) pushUnique(contracts.domHtml, '#' + m[1], lineNo);
      }
      const dataRe = /\b(data-[a-z][a-z0-9-]{1,32})=/g;
      while ((m = dataRe.exec(ln))) pushUnique(contracts.domHtml, m[1], lineNo);
    }
    if (isCss) {
      const cssIdRe = /(?:^|[\s,>+~])#([A-Za-z][A-Za-z0-9_-]{1,48})\b/g;
      while ((m = cssIdRe.exec(ln))) {
        if (!/^[0-9a-f]{3,8}$/i.test(m[1])) pushUnique(contracts.domCss, '#' + m[1], lineNo);
      }
      const cssDataRe = /\[(data-[a-z][a-z0-9-]{1,32})/g;
      while ((m = cssDataRe.exec(ln))) pushUnique(contracts.domCss, m[1], lineNo);
    }
    if (isJs || isHtml) {
      const jsIdRe = /(?:getElementById|\$|querySelector(?:All)?)\(\s*['"`]#?([A-Za-z][A-Za-z0-9_-]{1,48})['"`]\s*\)/g;
      while ((m = jsIdRe.exec(ln))) {
        if (!DOM_ID_IGNORE.has(m[1])) pushUnique(contracts.domJs, '#' + m[1], lineNo);
      }
      const jsDataRe = /(?:getAttribute|setAttribute|closest)\(\s*['"`](?:[^'"`]*\[)?(data-[a-z][a-z0-9-]{1,32})/g;
      while ((m = jsDataRe.exec(ln))) pushUnique(contracts.domJs, m[1], lineNo);
    }

    if (isJs || isHtml) {
      const stRe = /\b(state|botsettings|settings|cfg)\.([A-Za-z_$][\w$]{1,36})\b/g;
      while ((m = stRe.exec(ln))) {
        const key = m[1] + '.' + m[2];
        const afterIdx = m.index + m[0].length;
        const tail = ln.slice(afterIdx, afterIdx + 12);
        const isWrite = /^\s*(?:=[^=]|\+=|-=|\+\+|--)/.test(tail);
        if (isWrite) pushUnique(contracts.stateWrite, key, lineNo);
        else pushUnique(contracts.stateRead, key, lineNo);
      }
      const lsRe = /localStorage\.(getItem|setItem)\(\s*['"`](split-view:[^'"`]+|extos-[^'"`]+)['"`]/g;
      while ((m = lsRe.exec(ln))) {
        const key = 'ls:' + m[2];
        if (m[1] === 'setItem') pushUnique(contracts.stateWrite, key, lineNo);
        else pushUnique(contracts.stateRead, key, lineNo);
      }
    }
  }

  return contracts;
}

class ContextGraph {
  constructor(opts) {
    opts = opts || {};
    this.opts = opts;
    this.discovery = discoverRepos(opts.root || __dirname, opts);
    this.cachePath = opts.cachePath || path.join(this.discovery.primaryRoot, '.devpatch', 'repo-atlas.json');
    this.files = {};
    this.contracts = { http: {}, msg: {}, dom: {}, state: {} };
    this.mirrorReport = { synced: [], drifted: [], codeDrifted: [], extosOnly: [], fftbotOnly: [] };
    this.atlasText = '';
    this.atlasHash = '';
    this.atlasTokens = 0;
    this.lastBuiltAt = 0;
  }

  _loadCache() {
    try {
      const raw = fs.readFileSync(this.cachePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && parsed.schemaVersion === SCHEMA_VERSION && parsed.files) {
        return parsed.files;
      }
    } catch (e) { /* cache miss */ }
    return {};
  }

  _saveCache() {
    try {
      const dir = path.dirname(this.cachePath);
      fs.mkdirSync(dir, { recursive: true });
      const payload = {
        schemaVersion: SCHEMA_VERSION,
        atlasHash: this.atlasHash,
        repos: this.discovery.repos,
        files: this.files
      };
      const tmp = this.cachePath + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(payload));
      fs.renameSync(tmp, this.cachePath);
    } catch (e) { /* non-fatal */ }
  }

  build(forceRebuild) {
    this.discovery = discoverRepos(this.opts.root || __dirname, this.opts);
    const cachedFiles = forceRebuild ? {} : this._loadCache();
    const nextFiles = {};
    let dirty = false;

    const repoOrder = this.discovery.repoOrder;
    for (let rIdx = 0; rIdx < repoOrder.length; rIdx++) {
      const repoName = repoOrder[rIdx];
      const repoRoot = this.discovery.repos[repoName];
      const diskFiles = walkRepoFiles(repoRoot);

      for (let i = 0; i < diskFiles.length; i++) {
        const df = diskFiles[i];
        const key = repoName + ':' + df.rel;
        const prev = cachedFiles[key];

        if (prev && prev.mtimeMs === df.mtimeMs && prev.size === df.size && prev.sha256) {
          nextFiles[key] = prev;
          continue;
        }

        let buf;
        try {
          buf = fs.readFileSync(df.abs);
        } catch (e) {
          continue;
        }
        const hash = sha256Buf(buf);
        if (prev && prev.sha256 === hash) {
          nextFiles[key] = Object.assign({}, prev, { mtimeMs: df.mtimeMs, size: df.size });
          dirty = true;
          continue;
        }

        const text = buf.toString('utf8').replace(/\r\n/g, '\n');
        const linesCount = text.split('\n').length;
        const parsed = parseFileStructure(df.rel, text);
        const role = inferRoleFromHeader(df.rel, text, parsed.symbols);
        const fileContracts = extractFileContracts(df.rel, text, parsed.symbols);

        nextFiles[key] = {
          repo: repoName,
          path: df.rel,
          bytes: df.size,
          lines: linesCount,
          mtimeMs: df.mtimeMs,
          size: df.size,
          sha256: hash,
          mirrorStatus: repoName + '-ONLY',
          role: role,
          headerEndLine: parsed.headerEndLine,
          symbols: parsed.symbols,
          contracts: fileContracts
        };
        dirty = true;
      }
    }

    if (Object.keys(nextFiles).length !== Object.keys(cachedFiles).length) dirty = true;

    this.files = nextFiles;
    this._computeMirrorStatuses();
    this._buildContractIndex();
    this._serializeDeterministicAtlas();
    this.lastBuiltAt = Date.now();

    if (dirty || !fs.existsSync(this.cachePath)) {
      this._saveCache();
    }
    return this;
  }

  _computeMirrorStatuses() {
    const byPath = {};
    const keys = Object.keys(this.files).sort();
    for (let i = 0; i < keys.length; i++) {
      const rec = this.files[keys[i]];
      if (!byPath[rec.path]) byPath[rec.path] = {};
      byPath[rec.path][rec.repo] = rec;
    }

    const synced = [];
    const drifted = [];
    const codeDrifted = [];
    const extosOnly = [];
    const fftbotOnly = [];

    const paths = Object.keys(byPath).sort();
    for (let i = 0; i < paths.length; i++) {
      const p = paths[i];
      const pair = byPath[p];
      if (pair.EXTOS && pair.FFTBOT) {
        if (pair.EXTOS.sha256 === pair.FFTBOT.sha256) {
          pair.EXTOS.mirrorStatus = 'MIRROR-SYNCED';
          pair.FFTBOT.mirrorStatus = 'MIRROR-SYNCED';
          synced.push(p);
        } else {
          pair.EXTOS.mirrorStatus = 'MIRROR-DRIFTED';
          pair.FFTBOT.mirrorStatus = 'MIRROR-DRIFTED';
          drifted.push({
            path: p,
            extosBytes: pair.EXTOS.bytes,
            fftbotBytes: pair.FFTBOT.bytes,
            byteDiff: pair.EXTOS.bytes - pair.FFTBOT.bytes
          });
          if (/\.(js|css|html)$/i.test(p)) codeDrifted.push(p);
        }
      } else if (pair.EXTOS) {
        pair.EXTOS.mirrorStatus = 'EXTOS-ONLY';
        extosOnly.push(p);
      } else if (pair.FFTBOT) {
        pair.FFTBOT.mirrorStatus = 'FFTBOT-ONLY';
        fftbotOnly.push(p);
      }
    }

    this.mirrorReport = {
      synced: synced,
      drifted: drifted,
      codeDrifted: codeDrifted,
      extosOnly: extosOnly,
      fftbotOnly: fftbotOnly
    };
  }

  _buildContractIndex() {
    const http = {};
    const msg = {};
    const dom = {};
    const state = {};

    function ensure(map, key, factory) {
      if (!map[key]) map[key] = factory();
      return map[key];
    }

    const keys = Object.keys(this.files).sort();
    for (let i = 0; i < keys.length; i++) {
      const rec = this.files[keys[i]];
      const c = rec.contracts || {};
      const mkRef = function (item) {
        return { repo: rec.repo, file: rec.path, line: item.line, symbol: item.symbol || null };
      };

      (c.httpDefined || []).forEach(function (it) {
        ensure(http, it.key, function () { return { definedIn: [], calledBy: [] }; }).definedIn.push(mkRef(it));
      });
      (c.httpCalled || []).forEach(function (it) {
        ensure(http, it.key, function () { return { definedIn: [], calledBy: [] }; }).calledBy.push(mkRef(it));
      });
      (c.msgEmit || []).forEach(function (it) {
        ensure(msg, it.key, function () { return { emitters: [], listeners: [] }; }).emitters.push(mkRef(it));
      });
      (c.msgListen || []).forEach(function (it) {
        ensure(msg, it.key, function () { return { emitters: [], listeners: [] }; }).listeners.push(mkRef(it));
      });
      (c.domHtml || []).forEach(function (it) {
        ensure(dom, it.key, function () { return { html: [], css: [], js: [] }; }).html.push(mkRef(it));
      });
      (c.domCss || []).forEach(function (it) {
        ensure(dom, it.key, function () { return { html: [], css: [], js: [] }; }).css.push(mkRef(it));
      });
      (c.domJs || []).forEach(function (it) {
        ensure(dom, it.key, function () { return { html: [], css: [], js: [] }; }).js.push(mkRef(it));
      });
      (c.stateWrite || []).forEach(function (it) {
        ensure(state, it.key, function () { return { writers: [], readers: [] }; }).writers.push(mkRef(it));
      });
      (c.stateRead || []).forEach(function (it) {
        ensure(state, it.key, function () { return { writers: [], readers: [] }; }).readers.push(mkRef(it));
      });
    }

    function sortKeysObj(obj) {
      const out = {};
      Object.keys(obj).sort().forEach(function (k) { out[k] = obj[k]; });
      return out;
    }

    this.contracts = {
      http: sortKeysObj(http),
      msg: sortKeysObj(msg),
      dom: sortKeysObj(dom),
      state: sortKeysObj(state)
    };
  }

  _serializeDeterministicAtlas() {
    const lines = [];
    lines.push('=== DUAL-REPO STATIC ATLAS (DETERMINISTIC FOLD) ===');
    lines.push('REPOS: ' + this.discovery.repoOrder.join(', '));
    lines.push('DRIFTED_MIRRORS: ' + (this.mirrorReport.drifted.map(function (d) {
      return d.path + '(EXTOS:' + d.extosBytes + 'B/FFTBOT:' + d.fftbotBytes + 'B)';
    }).join(', ') || 'none'));
    lines.push('SYNCED_MIRRORS_COUNT: ' + this.mirrorReport.synced.length);
    lines.push('');

    const repoOrder = this.discovery.repoOrder;
    for (let r = 0; r < repoOrder.length; r++) {
      const repoName = repoOrder[r];
      lines.push('## REPO: ' + repoName);
      const repoKeys = Object.keys(this.files)
        .filter(function (k) { return k.indexOf(repoName + ':') === 0; })
        .sort();

      for (let i = 0; i < repoKeys.length; i++) {
        const rec = this.files[repoKeys[i]];
        const symNames = [];
        for (let s = 0; s < rec.symbols.length && symNames.length < 18; s++) {
          const sn = rec.symbols[s].name;
          if (symNames.indexOf(sn) < 0) symNames.push(sn);
        }
        const kb = (rec.bytes / 1024).toFixed(1) + 'KB';
        const modeHint = rec.bytes > SLICE_FULL_THRESHOLD_BYTES ? 'SLICE' : 'FULL';
        lines.push(
          '[' + rec.repo + '] ' + rec.path +
          ' | ' + kb + ' (' + rec.lines + 'L, ' + modeHint + ')' +
          ' | ' + rec.mirrorStatus +
          ' | ' + rec.role +
          (symNames.length ? ' | syms: ' + symNames.join(', ') : '')
        );
      }
      lines.push('');
    }

    lines.push('## CROSS-BOUNDARY CONTRACTS');
    const httpKeys = Object.keys(this.contracts.http);
    lines.push('HTTP_ROUTES (' + httpKeys.length + '):');
    httpKeys.forEach(function (k) {
      const c = this.contracts.http[k];
      const def = c.definedIn.map(function (x) { return x.repo + ':' + x.file; }).filter(uniq).slice(0, 4).join(',');
      const cal = c.calledBy.map(function (x) { return x.repo + ':' + x.file; }).filter(uniq).slice(0, 4).join(',');
      lines.push('  http:' + k + ' | def=' + (def || '-') + ' | call=' + (cal || '-'));
    }, this);

    const msgKeys = Object.keys(this.contracts.msg);
    lines.push('MSG_EVENTS (' + msgKeys.length + '):');
    msgKeys.slice(0, 45).forEach(function (k) {
      const c = this.contracts.msg[k];
      const em = c.emitters.map(function (x) { return x.repo + ':' + x.file; }).filter(uniq).slice(0, 4).join(',');
      const li = c.listeners.map(function (x) { return x.repo + ':' + x.file; }).filter(uniq).slice(0, 4).join(',');
      lines.push('  msg:' + k + ' | emit=' + (em || '-') + ' | listen=' + (li || '-'));
    }, this);

    const linkedDom = Object.keys(this.contracts.dom).filter(function (k) {
      const d = this.contracts.dom[k];
      return ((d.html.length ? 1 : 0) + (d.css.length ? 1 : 0) + (d.js.length ? 1 : 0)) >= 2;
    }, this);
    lines.push('LINKED_DOM_HOOKS (' + linkedDom.length + '):');
    linkedDom.slice(0, 80).forEach(function (k) {
      const d = this.contracts.dom[k];
      const files = d.html.concat(d.css, d.js).map(function (x) { return x.repo + ':' + x.file; }).filter(uniq).slice(0, 5).join(',');
      lines.push('  dom:' + k + ' | ' + files);
    }, this);

    const linkedState = Object.keys(this.contracts.state).filter(function (k) {
      const s = this.contracts.state[k];
      return s.writers.length > 0 && s.readers.length > 0;
    }, this);
    lines.push('SHARED_STATE_KEYS (' + linkedState.length + '):');
    linkedState.slice(0, 60).forEach(function (k) {
      const s = this.contracts.state[k];
      const w = s.writers.map(function (x) { return x.repo + ':' + x.file; }).filter(uniq).slice(0, 3).join(',');
      const r = s.readers.map(function (x) { return x.repo + ':' + x.file; }).filter(uniq).slice(0, 3).join(',');
      lines.push('  state:' + k + ' | write=' + w + ' | read=' + r);
    }, this);

    this.atlasText = lines.join('\n');
    this.atlasHash = sha256Str(this.atlasText);
    this.atlasTokens = estimateTokens(this.atlasText);
  }

  _readFileText(repoName, relPath) {
    const repoRoot = this.discovery.repos[repoName];
    if (!repoRoot) return null;
    const clean = normRel(relPath);
    if (!clean || clean.split('/').indexOf('..') >= 0) return null;
    const abs = path.resolve(repoRoot, clean);
    if (abs.indexOf(repoRoot + path.sep) !== 0) return null;
    try {
      return fs.readFileSync(abs, 'utf8').replace(/\r\n/g, '\n');
    } catch (e) {
      return null;
    }
  }

  _resolveTarget(t) {
    const cleanFile = normRel((t && (t.file || t.path)) || '');
    if (!cleanFile) return null;
    let repo = String((t && t.repo) || '').toUpperCase();
    if (repo !== 'EXTOS' && repo !== 'FFTBOT') {
      if (this.files[this.discovery.selfLabel + ':' + cleanFile]) repo = this.discovery.selfLabel;
      else if (this.files['EXTOS:' + cleanFile]) repo = 'EXTOS';
      else if (this.files['FFTBOT:' + cleanFile]) repo = 'FFTBOT';
      else repo = this.discovery.selfLabel;
    }
    return this.files[repo + ':' + cleanFile] || null;
  }

  getAtlas() {
    if (!this.lastBuiltAt) this.build(false);
    const cards = Object.keys(this.files).sort().map(function (k) {
      const f = this.files[k];
      return {
        repo: f.repo,
        path: f.path,
        bytes: f.bytes,
        lines: f.lines,
        mirrorStatus: f.mirrorStatus,
        role: f.role,
        modeHint: f.bytes > SLICE_FULL_THRESHOLD_BYTES ? 'slice' : 'full',
        symbols: f.symbols.slice(0, 20).map(function (s) { return s.name; })
      };
    }, this);

    return {
      ok: true,
      schemaVersion: SCHEMA_VERSION,
      selfRepo: this.discovery.selfLabel,
      siblingFound: this.discovery.siblingFound,
      repos: this.discovery.repoOrder,
      fileCount: cards.length,
      atlasHash: this.atlasHash,
      estimatedTokens: this.atlasTokens,
      mirrorReport: this.mirrorReport,
      atlas: this.atlasText,
      files: cards,
      contracts: this.contracts,
      contractCounts: {
        http: Object.keys(this.contracts.http).length,
        msg: Object.keys(this.contracts.msg).length,
        dom: Object.keys(this.contracts.dom).length,
        state: Object.keys(this.contracts.state).length
      }
    };
  }

  getPreview(targets) {
    if (!this.lastBuiltAt) this.build(false);
    const list = Array.isArray(targets) ? targets : [];
    const previews = [];

    for (let i = 0; i < list.length; i++) {
      const rec = this._resolveTarget(list[i]);
      if (!rec) {
        previews.push({
          ok: false,
          repo: (list[i] && list[i].repo) || null,
          file: (list[i] && (list[i].file || list[i].path)) || null,
          error: 'File not found in Dual-Repo Atlas'
        });
        continue;
      }
      const text = this._readFileText(rec.repo, rec.path) || '';
      const lines = text.split('\n');
      const headerSlice = lines.slice(0, Math.min(rec.headerEndLine || 35, 60))
        .map(function (ln, idx) { return 'L' + (idx + 1) + ': ' + ln; })
        .join('\n');

      const skeleton = rec.symbols.map(function (s) {
        return '  [L' + s.startLine + '-L' + s.endLine + '] (' + s.kind + ') ' + s.name + ' :: ' + s.signature;
      });

      const warn = rec.mirrorStatus === 'MIRROR-DRIFTED'
        ? '[MIRROR-DRIFTED WARNING: ' + rec.path + ' differs between EXTOS and FFTBOT — verify target repo before editing]\n'
        : '';

      const rendered =
        warn +
        '==== PREVIEW [' + rec.repo + '] ' + rec.path + ' (' + rec.bytes + 'B, ' + rec.lines + 'L, ' + rec.mirrorStatus + ') ====\n' +
        '-- Header / Imports / Globals (L1-L' + Math.min(rec.headerEndLine || 35, 60) + ') --\n' +
        headerSlice + '\n' +
        '-- Symbols (' + rec.symbols.length + ') --\n' +
        (skeleton.length ? skeleton.join('\n') : '  (no top-level symbols detected)');

      previews.push({
        ok: true,
        repo: rec.repo,
        file: rec.path,
        bytes: rec.bytes,
        lines: rec.lines,
        mirrorStatus: rec.mirrorStatus,
        symbols: rec.symbols,
        estimatedTokens: estimateTokens(rendered),
        text: rendered
      });
    }

    return { ok: true, previews: previews };
  }

  _renderSingleFileSlice(rec, reqSymbols, forceMode, extraLines) {
    const text = this._readFileText(rec.repo, rec.path);
    if (text == null) return null;
    const lines = text.split('\n');
    const warn = rec.mirrorStatus === 'MIRROR-DRIFTED'
      ? '[MIRROR-DRIFTED WARNING: ' + rec.path + ' differs between EXTOS and FFTBOT — edit ONLY [' + rec.repo + '] unless sibling edits are explicitly planned!]\n'
      : '';

    const isSmall = rec.bytes <= SLICE_FULL_THRESHOLD_BYTES;
    const effectiveMode = forceMode === 'preview' ? 'preview' : (isSmall || forceMode === 'full' ? 'full' : 'slice');

    if (effectiveMode === 'preview') {
      const pv = this.getPreview([{ repo: rec.repo, file: rec.path }]).previews[0];
      return {
        repo: rec.repo,
        file: rec.path,
        mode: 'preview',
        mirrorStatus: rec.mirrorStatus,
        bytes: rec.bytes,
        estimatedTokens: pv ? pv.estimatedTokens : 0,
        text: pv ? pv.text : '',
        rawCode: ''
      };
    }

    if (effectiveMode === 'full') {
      const numbered = lines.map(function (ln, idx) { return 'L' + (idx + 1) + ': ' + ln; }).join('\n');
      const fullText = warn + '==== FULL [' + rec.repo + '] ' + rec.path + ' (' + rec.bytes + 'B, ' + rec.lines + 'L, ' + rec.mirrorStatus + ') ====\n' + numbered;
      return {
        repo: rec.repo,
        file: rec.path,
        mode: 'full',
        mirrorStatus: rec.mirrorStatus,
        bytes: rec.bytes,
        estimatedTokens: estimateTokens(fullText),
        text: fullText,
        rawCode: text
      };
    }

    const wantedNames = Array.isArray(reqSymbols)
      ? reqSymbols.map(function (s) { return String(s || '').trim().toLowerCase(); }).filter(Boolean)
      : [];
    const matchedSyms = [];
    const stubSyms = [];

    for (let i = 0; i < rec.symbols.length; i++) {
      const s = rec.symbols[i];
      const sLo = s.name.toLowerCase();
      const hitByName = wantedNames.some(function (w) {
        return sLo === w || sLo.indexOf(w) >= 0 || w.indexOf(sLo) >= 0;
      });
      const hitByLine = Array.isArray(extraLines) && extraLines.some(function (ln) {
        return ln >= s.startLine && ln <= s.endLine;
      });
      if (hitByName || hitByLine) matchedSyms.push(s);
      else stubSyms.push(s);
    }

    const parts = [];
    const rawParts = [];
    const headerEnd = Math.min(rec.headerEndLine || 45, 70, lines.length);
    const headerCode = lines.slice(0, headerEnd);
    parts.push('-- Header / Imports / Globals (L1-L' + headerEnd + ') --');
    parts.push(headerCode.map(function (ln, idx) { return 'L' + (idx + 1) + ': ' + ln; }).join('\n'));
    rawParts.push(headerCode.join('\n'));

    const ranges = [];
    matchedSyms.forEach(function (s) {
      ranges.push({ start: Math.max(headerEnd + 1, s.startLine), end: Math.min(lines.length, s.endLine), label: s.name });
    });
    if (Array.isArray(extraLines)) {
      extraLines.forEach(function (ln) {
        const covered = ranges.some(function (r) { return ln >= r.start && ln <= r.end; });
        if (!covered && ln > headerEnd) {
          ranges.push({ start: Math.max(headerEnd + 1, ln - 12), end: Math.min(lines.length, ln + 18), label: 'line:' + ln });
        }
      });
    }
    ranges.sort(function (a, b) { return a.start - b.start; });
    const merged = [];
    for (let i = 0; i < ranges.length; i++) {
      const cur = ranges[i];
      if (!merged.length || cur.start > merged[merged.length - 1].end + 3) {
        merged.push({ start: cur.start, end: cur.end, labels: [cur.label] });
      } else {
        merged[merged.length - 1].end = Math.max(merged[merged.length - 1].end, cur.end);
        if (merged[merged.length - 1].labels.indexOf(cur.label) < 0) merged[merged.length - 1].labels.push(cur.label);
      }
    }

    for (let i = 0; i < merged.length; i++) {
      const rg = merged[i];
      parts.push('-- Slice [' + rg.labels.join(', ') + '] (L' + rg.start + '-L' + rg.end + ') --');
      const block = [];
      for (let ln = rg.start; ln <= rg.end; ln++) {
        block.push('L' + ln + ': ' + (lines[ln - 1] != null ? lines[ln - 1] : ''));
      }
      parts.push(block.join('\n'));
      rawParts.push(lines.slice(rg.start - 1, rg.end).join('\n'));
    }

    if (stubSyms.length) {
      parts.push('-- Untouched Sibling Symbol Stubs (' + stubSyms.length + ') --');
      stubSyms.slice(0, 60).forEach(function (s) {
        parts.push('// [stub L' + s.startLine + '-L' + s.endLine + '] ' + s.name + ' :: ' + s.signature);
      });
    }

    const sliceText = warn + '==== SLICE [' + rec.repo + '] ' + rec.path + ' (' + rec.bytes + 'B, ' + rec.lines + 'L, ' + rec.mirrorStatus + ') ====\n' + parts.join('\n');
    return {
      repo: rec.repo,
      file: rec.path,
      mode: 'slice',
      mirrorStatus: rec.mirrorStatus,
      bytes: rec.bytes,
      matchedSymbols: matchedSyms.map(function (s) { return s.name; }),
      estimatedTokens: estimateTokens(sliceText),
      text: sliceText,
      rawCode: rawParts.join('\n')
    };
  }

  _discoverContractCounterparts(p0Items, explicitContracts) {
    const counterparts = {};
    const discoveredContracts = new Set();

    function addCounterpart(ref, reason) {
      const k = ref.repo + ':' + ref.file;
      if (!counterparts[k]) {
        counterparts[k] = { repo: ref.repo, file: ref.file, symbols: new Set(), lines: new Set(), reasons: new Set() };
      }
      if (ref.symbol) counterparts[k].symbols.add(ref.symbol);
      if (ref.line) counterparts[k].lines.add(ref.line);
      counterparts[k].reasons.add(reason);
    }

    const p0Keys = new Set(p0Items.map(function (it) { return it.repo + ':' + it.file; }));
    const combinedRaw = p0Items.map(function (it) { return it.rawCode || ''; }).join('\n');

    const scanHttp = new Set();
    const scanMsg = new Set();
    const scanDom = new Set();
    const scanState = new Set();

    (Array.isArray(explicitContracts) ? explicitContracts : []).forEach(function (ec) {
      const s = String(ec || '').trim();
      if (s.indexOf('http:') === 0) scanHttp.add(s.slice(5));
      else if (s.indexOf('msg:') === 0) scanMsg.add(s.slice(4));
      else if (s.indexOf('dom:') === 0) scanDom.add(s.slice(4));
      else if (s.indexOf('state:') === 0) scanState.add(s.slice(6));
    });

    Object.keys(this.contracts.http).forEach(function (r) {
      if (combinedRaw.indexOf(r) >= 0) scanHttp.add(r);
    });
    Object.keys(this.contracts.msg).forEach(function (m) {
      if (combinedRaw.indexOf(m) >= 0) scanMsg.add(m);
    });
    Object.keys(this.contracts.dom).forEach(function (d) {
      const bare = d.charAt(0) === '#' ? d.slice(1) : d;
      if (bare.length >= 4 && combinedRaw.indexOf(bare) >= 0) scanDom.add(d);
    });
    Object.keys(this.contracts.state).forEach(function (st) {
      if (combinedRaw.indexOf(st.replace(/^ls:/, '')) >= 0) scanState.add(st);
    });

    scanHttp.forEach(function (route) {
      const entry = this.contracts.http[route];
      if (!entry) return;
      discoveredContracts.add('http:' + route);
      entry.definedIn.concat(entry.calledBy).forEach(function (ref) {
        if (!p0Keys.has(ref.repo + ':' + ref.file)) addCounterpart(ref, 'http:' + route);
      });
    }, this);

    scanMsg.forEach(function (ev) {
      const entry = this.contracts.msg[ev];
      if (!entry) return;
      discoveredContracts.add('msg:' + ev);
      entry.emitters.concat(entry.listeners).forEach(function (ref) {
        if (!p0Keys.has(ref.repo + ':' + ref.file)) addCounterpart(ref, 'msg:' + ev);
      });
    }, this);

    scanDom.forEach(function (domK) {
      const entry = this.contracts.dom[domK];
      if (!entry) return;
      const allRefs = entry.html.concat(entry.css, entry.js);
      if (allRefs.length > 6) return;
      discoveredContracts.add('dom:' + domK);
      allRefs.forEach(function (ref) {
        if (!p0Keys.has(ref.repo + ':' + ref.file)) addCounterpart(ref, 'dom:' + domK);
      });
    }, this);

    scanState.forEach(function (stK) {
      const entry = this.contracts.state[stK];
      if (!entry) return;
      const allRefs = entry.writers.concat(entry.readers);
      if (allRefs.length > 6) return;
      discoveredContracts.add('state:' + stK);
      allRefs.forEach(function (ref) {
        if (!p0Keys.has(ref.repo + ':' + ref.file)) addCounterpart(ref, 'state:' + stK);
      });
    }, this);

    return {
      counterparts: Object.keys(counterparts).sort().map(function (k) {
        const cp = counterparts[k];
        return {
          repo: cp.repo,
          file: cp.file,
          symbols: Array.from(cp.symbols),
          lines: Array.from(cp.lines),
          reasons: Array.from(cp.reasons)
        };
      }),
      contracts: Array.from(discoveredContracts).sort()
    };
  }

  getSliceBundle(req) {
    if (!this.lastBuiltAt) this.build(false);
    req = req || {};
    const tokenBudget = Number(req.tokenBudget) > 2000 ? Number(req.tokenBudget) : DEFAULT_TOKEN_BUDGET;
    const rawTargets = Array.isArray(req.targets) ? req.targets : [];
    const expectedContracts = Array.isArray(req.expected_contracts || req.expectedContracts)
      ? (req.expected_contracts || req.expectedContracts)
      : [];
    const autoComplete = req.autoComplete !== false;

    const p0Queue = [];
    const p3Queue = [];
    const seenKeys = new Set();

    for (let i = 0; i < rawTargets.length; i++) {
      const t = rawTargets[i] || {};
      const rec = this._resolveTarget(t);
      if (!rec) continue;
      const k = rec.repo + ':' + rec.path;
      if (seenKeys.has(k)) continue;
      seenKeys.add(k);
      const item = {
        rec: rec,
        symbols: Array.isArray(t.symbols) ? t.symbols : (t.symbol ? [t.symbol] : []),
        lines: Array.isArray(t.lines) ? t.lines : [],
        mode: t.mode || (rec.bytes > SLICE_FULL_THRESHOLD_BYTES ? 'slice' : 'full'),
        role: t.role === 'verifyOnly' ? 'verifyOnly' : 'edit'
      };
      if (item.role === 'verifyOnly' || item.mode === 'preview') p3Queue.push(item);
      else p0Queue.push(item);
    }

    const p0Rendered = [];
    for (let i = 0; i < p0Queue.length; i++) {
      const it = p0Queue[i];
      const rendered = this._renderSingleFileSlice(it.rec, it.symbols, it.mode, it.lines);
      if (rendered) {
        rendered.priority = 'P0';
        rendered.role = 'edit';
        p0Rendered.push(rendered);
      }
    }

    const p1Queue = [];
    const p2Queue = [];
    let autoCompletedContracts = [];

    if (autoComplete && p0Rendered.length) {
      const disc = this._discoverContractCounterparts(p0Rendered, expectedContracts);
      autoCompletedContracts = disc.contracts;
      for (let i = 0; i < disc.counterparts.length; i++) {
        const cp = disc.counterparts[i];
        const rec = this._resolveTarget(cp);
        if (!rec) continue;
        const k = rec.repo + ':' + rec.path;
        if (seenKeys.has(k)) continue;
        seenKeys.add(k);
        const entry = {
          rec: rec,
          symbols: cp.symbols,
          lines: cp.lines,
          reasons: cp.reasons,
          mode: rec.bytes > SLICE_FULL_THRESHOLD_BYTES ? 'slice' : 'full'
        };
        if (SHARED_STATE_FILES.has(rec.path)) p2Queue.push(entry);
        else p1Queue.push(entry);
      }
    }

    let usedTokens = 0;
    const included = [];
    const downgraded = [];
    const dropped = [];

    function tryAddRendered(rendered, priority, reasonList) {
      if (!rendered) return;
      rendered.priority = priority;
      if (reasonList && reasonList.length) rendered.reasons = reasonList;

      if (usedTokens + rendered.estimatedTokens <= tokenBudget) {
        usedTokens += rendered.estimatedTokens;
        included.push(rendered);
        return;
      }
      if (rendered.mode !== 'preview') {
        const rec = this.files[rendered.repo + ':' + rendered.file];
        const pv = rec ? this._renderSingleFileSlice(rec, [], 'preview', []) : null;
        if (pv && (usedTokens + pv.estimatedTokens <= tokenBudget || (priority === 'P0' && included.length === 0))) {
          pv.priority = priority;
          pv.reasons = reasonList || [];
          usedTokens += pv.estimatedTokens;
          included.push(pv);
          downgraded.push({ repo: rendered.repo, file: rendered.file, priority: priority, from: rendered.mode, to: 'preview' });
          return;
        }
      }
      if (priority === 'P0' && included.length === 0) {
        usedTokens += rendered.estimatedTokens;
        included.push(rendered);
        return;
      }
      dropped.push({ repo: rendered.repo, file: rendered.file, priority: priority, estimatedTokens: rendered.estimatedTokens });
    }

    for (let i = 0; i < p0Rendered.length; i++) {
      tryAddRendered.call(this, p0Rendered[i], 'P0', ['direct-target']);
    }
    for (let i = 0; i < p1Queue.length; i++) {
      const it = p1Queue[i];
      tryAddRendered.call(this, this._renderSingleFileSlice(it.rec, it.symbols, it.mode, it.lines), 'P1', it.reasons);
    }
    for (let i = 0; i < p2Queue.length; i++) {
      const it = p2Queue[i];
      tryAddRendered.call(this, this._renderSingleFileSlice(it.rec, it.symbols, it.mode, it.lines), 'P2', it.reasons);
    }
    for (let i = 0; i < p3Queue.length; i++) {
      const it = p3Queue[i];
      tryAddRendered.call(this, this._renderSingleFileSlice(it.rec, it.symbols, it.mode, it.lines), 'P3', ['verifyOnly']);
    }

    const bundleText = included.map(function (it) {
      const meta = '[' + it.priority + (it.reasons && it.reasons.length ? ' | ' + it.reasons.slice(0, 4).join(', ') : '') + ']';
      return meta + '\n' + it.text;
    }).join('\n\n');

    return {
      ok: true,
      estimatedTokens: usedTokens,
      tokenBudget: tokenBudget,
      withinBudget: usedTokens <= tokenBudget,
      autoCompletedContracts: autoCompletedContracts,
      budgetReport: {
        included: included.map(function (x) {
          return { repo: x.repo, file: x.file, priority: x.priority, mode: x.mode, mirrorStatus: x.mirrorStatus, tokens: x.estimatedTokens };
        }),
        downgraded: downgraded,
        dropped: dropped
      },
      slices: included.map(function (x) {
        return {
          repo: x.repo,
          file: x.file,
          priority: x.priority,
          mode: x.mode,
          mirrorStatus: x.mirrorStatus,
          estimatedTokens: x.estimatedTokens,
          reasons: x.reasons || [],
          text: x.text
        };
      }),
      bundleText: bundleText
    };
  }

  grepRepos(opts) {
    if (!this.lastBuiltAt) this.build(false);
    opts = opts || {};
    const query = String(opts.query || opts.pattern || '').trim();
    if (!query) return { ok: false, error: 'Missing grep query' };

    const isRegex = !!opts.regex;
    const contextLines = Number.isFinite(Number(opts.contextLines)) ? Math.max(0, Math.min(30, Number(opts.contextLines))) : 15;
    const maxMatches = Number.isFinite(Number(opts.maxMatches)) ? Math.max(1, Math.min(50, Number(opts.maxMatches))) : 20;
    const filterRepo = String(opts.repo || '').toUpperCase();
    const filterFiles = Array.isArray(opts.files) ? new Set(opts.files.map(normRel)) : null;

    let rx;
    try {
      rx = isRegex ? new RegExp(query, 'i') : new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    } catch (e) {
      return { ok: false, error: 'Invalid regex: ' + e.message };
    }

    const matches = [];
    const keys = Object.keys(this.files).sort();

    for (let i = 0; i < keys.length && matches.length < maxMatches; i++) {
      const rec = this.files[keys[i]];
      if (filterRepo && filterRepo !== 'BOTH' && rec.repo !== filterRepo) continue;
      if (filterFiles && !filterFiles.has(rec.path)) continue;
      const text = this._readFileText(rec.repo, rec.path);
      if (!text) continue;
      const lines = text.split('\n');

      for (let lnIdx = 0; lnIdx < lines.length && matches.length < maxMatches; lnIdx++) {
        if (!rx.test(lines[lnIdx])) continue;
        const start = Math.max(0, lnIdx - contextLines);
        const end = Math.min(lines.length - 1, lnIdx + contextLines);
        const winLines = [];
        for (let k = start; k <= end; k++) {
          winLines.push((k === lnIdx ? '> ' : '  ') + 'L' + (k + 1) + ': ' + lines[k]);
        }
        matches.push({
          repo: rec.repo,
          file: rec.path,
          mirrorStatus: rec.mirrorStatus,
          line: lnIdx + 1,
          symbol: findOwnerSymbol(rec.symbols, lnIdx + 1),
          window: winLines.join('\n')
        });
        lnIdx = end;
      }
    }

    const formatted = matches.map(function (m) {
      return '==== GREP [' + m.repo + '] ' + m.file + ':' + m.line + (m.symbol ? ' (' + m.symbol + ')' : '') + ' ====\n' + m.window;
    }).join('\n\n');

    return {
      ok: true,
      query: query,
      matchCount: matches.length,
      estimatedTokens: estimateTokens(formatted),
      matches: matches,
      text: formatted
    };
  }

  checkContractIntegrity(repoName, patchedFilesMap) {
    if (!this.lastBuiltAt) this.build(false);
    const repo = String(repoName || this.discovery.selfLabel).toUpperCase();
    const touched = Object.keys(patchedFilesMap || {}).map(normRel);
    const touchedSet = new Set(touched.map(function (f) { return repo + ':' + f; }));
    const violations = [];
    const warnings = [];

    for (let i = 0; i < touched.length; i++) {
      const rel = touched[i];
      const beforeRec = this.files[repo + ':' + rel];
      const afterText = patchedFilesMap[rel];
      if (!beforeRec || typeof afterText !== 'string') continue;

      const parsedAfter = parseFileStructure(rel, afterText);
      const afterC = extractFileContracts(rel, afterText, parsedAfter.symbols);
      const beforeC = beforeRec.contracts || {};

      const afterHttpDefs = new Set((afterC.httpDefined || []).map(function (x) { return x.key; }));
      (beforeC.httpDefined || []).forEach(function (it) {
        if (afterHttpDefs.has(it.key)) return;
        const idx = this.contracts.http[it.key];
        const callers = (idx && idx.calledBy || []).filter(function (c) { return !touchedSet.has(c.repo + ':' + c.file); });
        if (callers.length) {
          violations.push({
            kind: 'http',
            contract: it.key,
            file: rel,
            reason: 'HTTP route "' + it.key + '" removed in ' + repo + ':' + rel + ' but still called by ' +
              callers.map(function (c) { return c.repo + ':' + c.file; }).filter(uniq).join(', ')
          });
        }
      }, this);

      const afterMsgListen = new Set((afterC.msgListen || []).map(function (x) { return x.key; }));
      (beforeC.msgListen || []).forEach(function (it) {
        if (afterMsgListen.has(it.key)) return;
        const idx = this.contracts.msg[it.key];
        const emitters = (idx && idx.emitters || []).filter(function (c) { return !touchedSet.has(c.repo + ':' + c.file); });
        if (emitters.length) {
          warnings.push({
            kind: 'msg',
            contract: it.key,
            file: rel,
            reason: 'Message listener "' + it.key + '" removed in ' + repo + ':' + rel + ' while emitted by ' +
              emitters.map(function (c) { return c.repo + ':' + c.file; }).filter(uniq).join(', ')
          });
        }
      }, this);

      const afterDomHtml = new Set((afterC.domHtml || []).map(function (x) { return x.key; }));
      (beforeC.domHtml || []).forEach(function (it) {
        if (afterDomHtml.has(it.key)) return;
        const idx = this.contracts.dom[it.key];
        const jsRefs = (idx && idx.js || []).filter(function (c) { return !touchedSet.has(c.repo + ':' + c.file); });
        if (jsRefs.length) {
          violations.push({
            kind: 'dom',
            contract: it.key,
            file: rel,
            reason: 'DOM hook "' + it.key + '" removed from ' + repo + ':' + rel + ' but still referenced in ' +
              jsRefs.map(function (c) { return c.repo + ':' + c.file; }).filter(uniq).join(', ')
          });
        }
      }, this);
    }

    return {
      ok: violations.length === 0,
      violations: violations,
      warnings: warnings
    };
  }

  getMirrorStatus(relPath) {
    if (!this.lastBuiltAt) this.build(false);
    const clean = normRel(relPath);
    const e = this.files['EXTOS:' + clean];
    const d = this.files['FFTBOT:' + clean];
    if (e && d) return e.sha256 === d.sha256 ? 'MIRROR-SYNCED' : 'MIRROR-DRIFTED';
    if (e) return 'EXTOS-ONLY';
    if (d) return 'FFTBOT-ONLY';
    return 'NEW';
  }
}

function uniq(val, idx, arr) {
  return arr.indexOf(val) === idx;
}

let _singleton = null;
function getContextGraph(opts) {
  if (!_singleton || (opts && opts.fresh)) {
    _singleton = new ContextGraph(opts || {});
    _singleton.build(false);
  }
  return _singleton;
}

module.exports = {
  ContextGraph: ContextGraph,
  getContextGraph: getContextGraph,
  discoverRepos: discoverRepos,
  estimateTokens: estimateTokens,
  SLICE_FULL_THRESHOLD_BYTES: SLICE_FULL_THRESHOLD_BYTES,
  DEFAULT_TOKEN_BUDGET: DEFAULT_TOKEN_BUDGET
};
