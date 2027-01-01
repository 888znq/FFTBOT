'use strict';
/**
 * unified-codec.js — Deterministic Line-Hash Slicer, Deep JS/HTML Symbol Indexer,
 * and Unified @OP Patch Compiler for FFTBOT <-> QEXT V8.
 * Pure Node.js built-ins only. Protected recovery-layer module.
 */
const crypto = require('crypto');

const TOK_END_UNIFIED = '@' + 'END_UNIFIED';

const SHARED_SYNC_FNS = {
  _lsWorkerMain: ['engine.js', 'public/index.html'],
  _champPlan: ['engine.js', 'public/index.html'],
  _lsRiskRank: ['engine.js', 'public/index.html'],
  _ssBounds: ['engine.js', 'public/index.html'],
  _ssRow: ['engine.js', 'public/index.html'],
  _lsSess: ['engine.js', 'public/index.html'],
  _isBuyDir: ['engine.js', 'public/index.html']
};

const PARITY_GROUPS = {
  SCANNER_CORE: ['engine.js::_lsWorkerMain', 'public/index.html::_lsWorkerMain', 'autotrade.js::calcSigRisk', 'autotrade.js::enrichCandRisk'],
  RANK_LOCK: ['autotrade.js::rankByRisk', 'autotrade.js::lockSlots', 'autotrade.js::board', 'public/index.html::_lsRiskRank', 'public/index.html::fft-board-js', 'public/index.html::buildRowsHtml', 'public/index.html::renderTables'],
  SIGNAL_PLAN: ['engine.js::_champPlan', 'public/index.html::_champPlan', 'public/index.html::tcPlan', 'public/index.html::_brkAuto'],
  SETTINGS_CTL: ['settings.js::SETTINGS_SCHEMA', 'botsettings.js::module', 'autotrade.js::view', 'public/index.html::fft-ctl-js'],
  TRADE_MG: ['autotrade.js::stepNow', 'autotrade.js::ladder', 'autotrade.js::buy', 'autotrade.js::tick', 'public/index.html::mgStrip', 'public/index.html::dayRuns', 'public/index.html::renderPanel'],
  CHART_UI: ['public/index.html::tcProDraw', 'public/index.html::tcPlan', 'public/index.html::fft-5color-lock'],
  SYNC_TICKS: ['src/tick-store.js::createTickStore', 'src/http-routes.js::createRequestHandler', 'public/index.html::pollState', 'public/index.html::syncBatchTicks']
};

function normNL(s) {
  return String(s == null ? '' : s).replace(/\r\n?/g, '\n');
}

function normPath(p) {
  return String(p || '').trim().replace(/\\/g, '/').replace(/^\.?\//, '');
}

function lineHash(line) {
  const s = String(line == null ? '' : line).trim();
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return (h & 0xffff).toString(16).padStart(4, '0');
}

function formatHashedLines(lines, startLine, endLine) {
  const a = Math.max(1, startLine | 0);
  const b = Math.min(lines.length, endLine | 0);
  const out = [];
  for (let ln = a; ln <= b; ln++) {
    out.push(ln + ':' + lineHash(lines[ln - 1]) + ' | ' + lines[ln - 1]);
  }
  return out.join('\n');
}

function computeBraceTimeline(text) {
  const s = String(text || '');
  const n = s.length;
  const lineStartDepth = [0];
  const lineEndDepth = [];
  let depth = 0, i = 0, prev = '';
  const tplStack = [];

  function pushLine() {
    lineEndDepth.push(depth);
    lineStartDepth.push(depth);
  }

  while (i < n) {
    const c = s[i], d = s[i + 1];
    if (c === '\n') { pushLine(); i++; continue; }
    if (c === '/' && d === '/') { i += 2; while (i < n && s[i] !== '\n') i++; continue; }
    if (c === '/' && d === '*') {
      i += 2;
      while (i < n && !(s[i] === '*' && s[i + 1] === '/')) { if (s[i] === '\n') pushLine(); i++; }
      i += 2; continue;
    }
    if (c === '"' || c === "'") {
      const q = c; i++;
      while (i < n && s[i] !== q) {
        if (s[i] === '\\') { if (s[i + 1] === '\n') pushLine(); i += 2; continue; }
        if (s[i] === '\n') break;
        i++;
      }
      if (i < n && s[i] === q) i++;
      prev = q; continue;
    }
    if (c === '`') {
      i++;
      while (i < n) {
        if (s[i] === '\\') { if (s[i + 1] === '\n') pushLine(); i += 2; continue; }
        if (s[i] === '\n') { pushLine(); i++; continue; }
        if (s[i] === '`') { i++; break; }
        if (s[i] === '$' && s[i + 1] === '{') { tplStack.push(depth); depth++; i += 2; break; }
        i++;
      }
      prev = '`'; continue;
    }
    if (c === '/') {
      let isRx = prev === '' || /[(,=:\[!&|?{};+\-*%<>~^]/.test(prev);
      if (!isRx && /[A-Za-z]/.test(prev)) {
        isRx = /(?:^|[^\w$.])(?:return|typeof|case|in|of|void|delete|throw|new|else|do)\s*$/.test(s.slice(Math.max(0, i - 14), i));
      }
      if (isRx) {
        let j = i + 1, inCls = false, closed = false;
        while (j < n && s[j] !== '\n') {
          if (s[j] === '\\') { j += 2; continue; }
          if (s[j] === '[') inCls = true;
          else if (s[j] === ']') inCls = false;
          else if (s[j] === '/' && !inCls) { closed = true; break; }
          j++;
        }
        if (closed) {
          i = j + 1; while (i < n && /[a-z]/i.test(s[i])) i++; prev = ')'; continue;
        }
      }
      prev = '/'; i++; continue;
    }
    if (c === '{') { depth++; prev = '{'; i++; continue; }
    if (c === '}') {
      depth = Math.max(0, depth - 1);
      if (tplStack.length && tplStack[tplStack.length - 1] === depth) {
        tplStack.pop(); i++;
        while (i < n) {
          if (s[i] === '\\') { if (s[i + 1] === '\n') pushLine(); i += 2; continue; }
          if (s[i] === '\n') { pushLine(); i++; continue; }
          if (s[i] === '`') { i++; break; }
          if (s[i] === '$' && s[i + 1] === '{') { tplStack.push(depth); depth++; i += 2; break; }
          i++;
        }
        prev = '`'; continue;
      }
      prev = '}'; i++; continue;
    }
    if (!/\s/.test(c)) prev = c;
    i++;
  }
  lineEndDepth.push(depth);
  return { lineStartDepth, lineEndDepth };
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

function extractJsSymbolsFromBlock(text, lineOffset, maxDepth) {
  const lines = normNL(text).split('\n');
  const tl = computeBraceTimeline(text);
  const out = [];
  const seen = new Set();
  const limDepth = maxDepth != null ? maxDepth : 3;

  function add(name, kind, sIdx, eLine, sig) {
    if (!name) return;
    const startLine = lineOffset + sIdx + 1;
    const endLine = lineOffset + Math.max(sIdx + 1, eLine);
    const key = name + '@' + startLine;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ name, kind, startLine, endLine, sig: String(sig || '').trim().slice(0, 140) });
  }

  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (!t || t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) continue;
    const d = tl.lineStartDepth[i] || 0;
    if (d > limDepth) continue;
    let m;
    if ((m = /^(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(([^)]*)\)/.exec(t))) {
      add(m[1], 'function', i, findBlockEndLine(lines, i, tl), t.replace(/\{[\s\S]*$/, '').trim());
      continue;
    }
    if ((m = /^(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:\([^)]*\)\s*=>|function\s*\*?\s*\([^)]*\)|[A-Za-z_$][\w$]*\s*=>)/.exec(t))) {
      add(m[1], 'function', i, findBlockEndLine(lines, i, tl), t.replace(/\{[\s\S]*$/, '').trim());
      continue;
    }
    if ((m = /^(?:exports\.([A-Za-z_$][\w$]*)|module\.exports)\s*=/.exec(t)) && d <= 1) {
      add(m[1] || 'module', 'export', i, findBlockEndLine(lines, i, tl), t.slice(0, 120));
      continue;
    }
    if ((m = /^([a-zA-Z_$][\w$]*)\s*:\s*(?:\([^)]*\)\s*=>|(?:async\s+)?function\s*\([^)]*\))/.exec(t)) && d <= 2) {
      add(m[1], 'method', i, findBlockEndLine(lines, i, tl), t.replace(/\{[\s\S]*$/, '').trim());
      continue;
    }
    if ((m = /^([A-Z][A-Z0-9_]{2,})\s*=/.exec(t.replace(/^(?:const|let|var)\s+/, ''))) && d <= 1) {
      const endL = findBlockEndLine(lines, i, tl);
      if (endL - (i + 1) >= 1) add(m[1], 'const', i, endL, t.slice(0, 120));
      continue;
    }
    if ((m = /^if\s*\([^)]*pathname\s*===\s*['"`](\/[^'"`]+)['"`]/.exec(t))) {
      add('route:' + m[1], 'route', i, findBlockEndLine(lines, i, tl), t.slice(0, 120));
    }
  }
  return out;
}

function extractHtmlDeepSymbols(text) {
  const norm = normNL(text);
  const lines = norm.split('\n');
  const out = [];
  const seen = new Set();

  function add(name, kind, startLine, endLine, sig) {
    const k = name + '@' + startLine;
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ name, kind, startLine, endLine, sig: String(sig || '').trim().slice(0, 140) });
  }

  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    let m;
    if ((m = /<style\b[^>]*>/i.exec(ln))) {
      const idM = /\bid=["']([^"']+)["']/i.exec(ln);
      let end = i + 1;
      for (let j = i; j < lines.length; j++) { if (/<\/style>/i.test(lines[j])) { end = j + 1; break; } }
      add(idM ? idM[1] : ('style@' + (i + 1)), 'style', i + 1, end, ln.trim());
      i = end - 1;
      continue;
    }
    if ((m = /<script\b([^>]*)>/i.exec(ln))) {
      if (/\bsrc=/i.test(m[1] || '')) continue;
      const idM = /\bid=["']([^"']+)["']/i.exec(m[1] || '');
      let end = i + 1;
      for (let j = i; j < lines.length; j++) { if (/<\/script>/i.test(lines[j])) { end = j + 1; break; } }
      const sName = idM ? idM[1] : ('script@' + (i + 1));
      add(sName, 'script', i + 1, end, ln.trim());
      const bodyStart = i + 1;
      const bodyEnd = end - 1;
      if (bodyEnd > bodyStart) {
        const innerJs = lines.slice(bodyStart, bodyEnd).join('\n');
        const jsSyms = extractJsSymbolsFromBlock(innerJs, bodyStart, 2);
        for (let k = 0; k < jsSyms.length; k++) {
          const s = jsSyms[k];
          add(s.name, s.kind, s.startLine, s.endLine, s.sig);
        }
      }
      i = end - 1;
    }
  }
  return out;
}

function parityGroupFor(symId) {
  const keys = Object.keys(PARITY_GROUPS);
  const groups = [];
  for (let i = 0; i < keys.length; i++) {
    if (PARITY_GROUPS[keys[i]].indexOf(symId) >= 0) groups.push(keys[i]);
  }
  return groups;
}

function tokenizeSnippet(text) {
  const raw = String(text || '').match(/[A-Za-z_][A-Za-z0-9_$-]{1,32}|\/[a-z][\w/-]{1,24}/g) || [];
  const freq = Object.create(null);
  for (let i = 0; i < raw.length; i++) {
    const t = raw[i];
    if (t.length < 2) continue;
    freq[t] = (freq[t] || 0) + 1;
  }
  return Object.keys(freq)
    .sort((a, b) => freq[b] - freq[a])
    .slice(0, 28);
}

function buildSymbolIndex(ws) {
  const files = Object.keys(ws || {}).sort();
  const hasBothHtml = !!(ws['public/index.html'] && ws['index.html']);
  const fileCards = [];
  const symbols = [];
  const hashAcc = crypto.createHash('sha256');

  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    const txt = normNL(ws[f]);
    const fSha = crypto.createHash('sha256').update(txt).digest('hex').slice(0, 12);
    hashAcc.update(f + ':' + fSha + ';');
    const lines = txt.split('\n');
    fileCards.push({ file: f, lines: lines.length, bytes: txt.length, sha: fSha });

    // Root index.html is an exact mirror of public/index.html — don't duplicate symbols in router index
    if (f === 'index.html' && hasBothHtml) continue;
    if (/\.json$/i.test(f) && f !== 'package.json' && f !== 'data/settings.json') continue;

    let syms = [];
    if (/\.html?$/i.test(f)) syms = extractHtmlDeepSymbols(txt);
    else if (/\.(js|mjs|cjs)$/i.test(f)) syms = extractJsSymbolsFromBlock(txt, 0, 2);

    if (!syms.length) {
      syms = [{ name: 'module', kind: 'file', startLine: 1, endLine: Math.min(lines.length, 160), sig: f }];
    }

    for (let j = 0; j < syms.length; j++) {
      const s = syms[j];
      const id = f + '::' + s.name;
      const span = lines.slice(Math.max(0, s.startLine - 1), Math.min(lines.length, s.startLine + 35)).join('\n');
      symbols.push({
        id,
        file: f,
        name: s.name,
        kind: s.kind,
        startLine: s.startLine,
        endLine: s.endLine,
        lineCount: Math.max(1, s.endLine - s.startLine + 1),
        sig: s.sig,
        tokens: tokenizeSnippet(s.name + ' ' + s.sig + ' ' + span),
        parityGroups: parityGroupFor(id),
        syncFn: !!SHARED_SYNC_FNS[s.name]
      });
    }
  }

  return {
    ok: true,
    workspaceHash: hashAcc.digest('hex').slice(0, 16),
    hasBothHtml,
    fileCount: fileCards.length,
    symbolCount: symbols.length,
    files: fileCards,
    symbols,
    parityGroups: PARITY_GROUPS,
    syncFns: Object.keys(SHARED_SYNC_FNS)
  };
}

function buildHashedSlices(ws, req) {
  req = req || {};
  const targets = Array.isArray(req.targets) ? req.targets : [];
  const maxChars = Math.max(4000, Math.min(90000, Number(req.maxChars) || 42000));
  const idx = buildSymbolIndex(ws);
  const byFileSyms = Object.create(null);
  idx.symbols.forEach((s) => {
    if (!byFileSyms[s.file]) byFileSyms[s.file] = [];
    byFileSyms[s.file].push(s);
  });

  const slices = [];
  const seen = new Set();
  let usedChars = 0;

  for (let i = 0; i < targets.length; i++) {
    const t = targets[i] || {};
    const file = normPath(t.file);
    if (!file || ws[file] == null) continue;
    const lines = normNL(ws[file]).split('\n');

    let startLine = Number(t.startLine) || 0;
    let endLine = Number(t.endLine) || 0;
    let symName = String(t.symbol || '').trim();

    if (!(startLine > 0 && endLine >= startLine) && symName) {
      const fSyms = byFileSyms[file] || [];
      const hit = fSyms.find((s) => s.name === symName) ||
        fSyms.find((s) => s.name.toLowerCase() === symName.toLowerCase());
      if (hit) {
        startLine = hit.startLine;
        endLine = hit.endLine;
        symName = hit.name;
      }
    }

    if (!(startLine > 0 && endLine >= startLine)) {
      if (lines.length <= 220) {
        startLine = 1;
        endLine = lines.length;
        symName = symName || 'full';
      } else {
        startLine = 1;
        endLine = 80;
        symName = symName || 'header';
      }
    }

    // Pad 2 lines of context when slicing a sub-range
    const padA = startLine > 1 ? Math.max(1, startLine - 2) : 1;
    const padB = endLine < lines.length ? Math.min(lines.length, endLine + 2) : lines.length;
    const dedupeK = file + ':' + padA + '-' + padB;
    if (seen.has(dedupeK)) continue;
    seen.add(dedupeK);

    const header = '==== SLICE ' + file + (symName ? (' :: ' + symName) : '') + ' (L' + padA + '-L' + padB + ' of ' + lines.length + ') ====';
    const body = formatHashedLines(lines, padA, padB);
    const block = header + '\n' + body;
    if (slices.length > 0 && usedChars + block.length > maxChars) continue;

    usedChars += block.length + 2;
    slices.push({
      file,
      symbol: symName || null,
      startLine: padA,
      endLine: padB,
      totalLines: lines.length,
      text: block
    });
  }

  return {
    ok: true,
    workspaceHash: idx.workspaceHash,
    hasBothHtml: idx.hasBothHtml,
    sliceCount: slices.length,
    totalChars: usedChars,
    slices,
    bundleText: slices.map((s) => s.text).join('\n\n')
  };
}

function extractFences(text) {
  const out = [];
  let cur = null;
  normNL(text).split('\n').forEach((ln) => {
    const t = ln.trim();
    if (cur === null) { if (/^```/.test(t)) cur = []; return; }
    if (t === '```') { out.push(cur.join('\n')); cur = null; return; }
    cur.push(ln);
  });
  if (cur && cur.length) out.push(cur.join('\n'));
  return out;
}

function parseUnifiedOps(text) {
  const raw = normNL(text);
  const fenced = extractFences(raw).filter((f) => /^\s*@OP\s+/m.test(f));
  let body = fenced.length ? fenced.join('\n') : raw;
  const firstOp = body.search(/^[ \t]*@OP\s+/m);
  if (firstOp > 0) body = body.slice(firstOp);
  const endIdx = body.indexOf(TOK_END_UNIFIED);
  if (endIdx >= 0) body = body.slice(0, endIdx);

  const lines = body.split('\n');
  const ops = [];
  let cur = null;

  function flush() {
    if (!cur) return;
    while (cur.body.length && cur.body[cur.body.length - 1].trim() === '' && cur.kind !== 'DELETE') {
      cur.body.pop();
    }
    ops.push(cur);
    cur = null;
  }

  const OP_HDR = /^\s*@OP\s+(REPLACE|INSERT_AFTER|INSERT_BEFORE|DELETE|SYNC_FN|NEW_FILE)\s+(.+?)\s*$/i;
  const ANCHOR_RANGE = /^(\d+):([0-9a-f]{4})(?:\.\.(\d+):([0-9a-f]{4}))?$/i;

  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (ln.trim() === TOK_END_UNIFIED) { flush(); break; }
    const m = OP_HDR.exec(ln);
    if (m) {
      flush();
      const kind = m[1].toUpperCase();
      const rest = m[2].trim();
      if (kind === 'SYNC_FN') {
        const fnName = rest.split(/\s+/)[0];
        cur = { kind, fnName, file: '', body: [] };
      } else if (kind === 'NEW_FILE') {
        cur = { kind, file: normPath(rest.split(/\s+/)[0]), body: [] };
      } else {
        const parts = rest.split(/\s+/);
        const file = normPath(parts[0] || '');
        const spec = parts[1] || '';
        const am = ANCHOR_RANGE.exec(spec);
        if (!am) {
          cur = { kind, file, error: 'Invalid line:hash anchor "' + spec + '" (expected e.g. 120:a3f9..128:0e2b)', body: [] };
        } else {
          cur = {
            kind,
            file,
            startLine: Number(am[1]),
            startHash: am[2].toLowerCase(),
            endLine: am[3] ? Number(am[3]) : Number(am[1]),
            endHash: (am[4] || am[2]).toLowerCase(),
            body: []
          };
        }
      }
      continue;
    }
    if (cur) cur.body.push(ln);
  }
  flush();
  return ops;
}

function resolveAnchor(lines, targetLine, targetHash, radius) {
  const rad = radius || 80;
  if (targetLine >= 1 && targetLine <= lines.length && lineHash(lines[targetLine - 1]) === targetHash) {
    return { ok: true, line: targetLine };
  }
  const lo = Math.max(1, targetLine - rad);
  const hi = Math.min(lines.length, targetLine + rad);
  const hits = [];
  for (let ln = lo; ln <= hi; ln++) {
    if (lineHash(lines[ln - 1]) === targetHash) hits.push(ln);
  }
  if (hits.length === 1) return { ok: true, line: hits[0] };
  if (hits.length > 1) return { ok: false, code: 'HASH_AMBIGUOUS', error: 'Hash ' + targetLine + ':' + targetHash + ' matched ' + hits.length + ' lines nearby (' + hits.join(', ') + ')' };
  return { ok: false, code: 'HASH_NOT_FOUND', error: 'Anchor ' + targetLine + ':' + targetHash + ' does not match current file' };
}

function resolveRange(lines, startLine, startHash, endLine, endHash) {
  if (startLine === endLine && startHash === endHash) {
    const r = resolveAnchor(lines, startLine, startHash, 80);
    if (!r.ok) return r;
    return { ok: true, start: r.line, end: r.line };
  }
  // Direct exact match
  if (startLine >= 1 && endLine <= lines.length && endLine >= startLine &&
      lineHash(lines[startLine - 1]) === startHash &&
      lineHash(lines[endLine - 1]) === endHash) {
    return { ok: true, start: startLine, end: endLine };
  }
  // Shifted pair match preserving exact span length
  const span = endLine - startLine;
  const lo = Math.max(1, startLine - 120);
  const hi = Math.min(lines.length - span, startLine + 120);
  const hits = [];
  for (let s = lo; s <= hi; s++) {
    const e = s + span;
    if (e >= 1 && e <= lines.length && lineHash(lines[s - 1]) === startHash && lineHash(lines[e - 1]) === endHash) {
      hits.push({ start: s, end: e });
    }
  }
  if (hits.length === 1) return { ok: true, start: hits[0].start, end: hits[0].end };
  if (hits.length > 1) {
    return { ok: false, code: 'HASH_AMBIGUOUS', error: 'Range ' + startLine + ':' + startHash + '..' + endLine + ':' + endHash + ' matched ' + hits.length + ' positions' };
  }
  // Independent boundary resolution if span changed slightly
  const a = resolveAnchor(lines, startLine, startHash, 60);
  const b = resolveAnchor(lines, endLine, endHash, 60);
  if (a.ok && b.ok && b.line >= a.line) return { ok: true, start: a.line, end: b.line };
  return { ok: false, code: 'HASH_NOT_FOUND', error: 'Range ' + startLine + ':' + startHash + '..' + endLine + ':' + endHash + ' not found in current file' };
}

function findFunctionSpanInText(text, fnName) {
  const norm = normNL(text);
  const lines = norm.split('\n');
  const rx = new RegExp('^\\s*(?:async\\s+)?function\\s+' + fnName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\(');

  // If HTML, inspect inline <script> blocks so braces in CSS/HTML cannot confuse depth
  if (/<html\b|<script\b/i.test(norm)) {
    for (let i = 0; i < lines.length; i++) {
      if (!/<script\b([^>]*)>/i.test(lines[i]) || /\bsrc=/i.test(lines[i])) continue;
      let end = i + 1;
      for (let j = i; j < lines.length; j++) { if (/<\/script>/i.test(lines[j])) { end = j + 1; break; } }
      const bodyStart = i + 1;
      const bodyLines = lines.slice(bodyStart, end - 1);
      const tl = computeBraceTimeline(bodyLines.join('\n'));
      for (let k = 0; k < bodyLines.length; k++) {
        if (rx.test(bodyLines[k])) {
          const endRel = findBlockEndLine(bodyLines, k, tl);
          return { ok: true, start: bodyStart + k + 1, end: bodyStart + endRel };
        }
      }
      i = end - 1;
    }
    return { ok: false, error: 'Function ' + fnName + ' not found in inline scripts' };
  }

  const tl = computeBraceTimeline(norm);
  for (let i = 0; i < lines.length; i++) {
    if (rx.test(lines[i])) {
      const endLine = findBlockEndLine(lines, i, tl);
      return { ok: true, start: i + 1, end: endLine };
    }
  }
  return { ok: false, error: 'Function ' + fnName + ' not found' };
}

function applyUnifiedOpsToWorkspace(ws, patchText, opts) {
  opts = opts || {};
  const ops = parseUnifiedOps(patchText);
  if (!ops.length) {
    return { ok: false, code: 'PARSE_ERROR', error: 'No @OP directives found in unified patch.' };
  }

  const nextWs = Object.assign({}, ws);
  const perFilePlan = Object.create(null);
  const createdFiles = Object.create(null);
  const syncTouched = [];

  function pushOp(file, op) {
    if (!perFilePlan[file]) perFilePlan[file] = [];
    perFilePlan[file].push(op);
  }

  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    if (op.error) {
      return { ok: false, code: 'PARSE_ERROR', error: 'Op #' + (i + 1) + ': ' + op.error };
    }
    if (op.kind === 'NEW_FILE') {
      if (!op.file) return { ok: false, code: 'PARSE_ERROR', error: 'Op #' + (i + 1) + ': NEW_FILE requires a path.' };
      if (ws[op.file] != null) return { ok: false, code: 'FILE_EXISTS', error: 'NEW_FILE ' + op.file + ' already exists.' };
      if (!op.body.length) return { ok: false, code: 'PARSE_ERROR', error: 'NEW_FILE ' + op.file + ' body is empty.' };
      createdFiles[op.file] = op.body.join('\n').replace(/\n*$/, '\n');
      continue;
    }
    if (op.kind === 'SYNC_FN') {
      const targets = SHARED_SYNC_FNS[op.fnName];
      if (!targets) {
        return { ok: false, code: 'UNKNOWN_SYNC_FN', error: '@OP SYNC_FN ' + op.fnName + ' is not a registered shared function (' + Object.keys(SHARED_SYNC_FNS).join(', ') + ').' };
      }
      if (!op.body.length) {
        return { ok: false, code: 'PARSE_ERROR', error: '@OP SYNC_FN ' + op.fnName + ' has an empty body.' };
      }
      for (let t = 0; t < targets.length; t++) {
        const tf = targets[t];
        if (ws[tf] == null) continue;
        const span = findFunctionSpanInText(ws[tf], op.fnName);
        if (!span.ok) {
          return { ok: false, code: 'SYNC_FN_NOT_FOUND', error: '@OP SYNC_FN ' + op.fnName + ' failed on ' + tf + ': ' + span.error, failFile: tf, failLine: 1 };
        }
        pushOp(tf, { kind: 'REPLACE', start: span.start, end: span.end, body: op.body.slice(), label: 'SYNC_FN ' + op.fnName });
      }
      syncTouched.push(op.fnName);
      continue;
    }

    if (!op.file || ws[op.file] == null) {
      return { ok: false, code: 'FILE_NOT_FOUND', error: 'Op #' + (i + 1) + ': File not found: ' + op.file };
    }
    const lines = normNL(ws[op.file]).split('\n');
    if (op.kind === 'REPLACE' || op.kind === 'DELETE') {
      const r = resolveRange(lines, op.startLine, op.startHash, op.endLine, op.endHash);
      if (!r.ok) {
        return {
          ok: false,
          code: r.code || 'HASH_NOT_FOUND',
          error: 'Op #' + (i + 1) + ' (' + op.file + '): ' + r.error,
          failFile: op.file,
          failLine: op.startLine,
          freshContext: formatHashedLines(lines, Math.max(1, op.startLine - 10), Math.min(lines.length, op.endLine + 10))
        };
      }
      pushOp(op.file, { kind: op.kind, start: r.start, end: r.end, body: op.kind === 'DELETE' ? [] : op.body.slice() });
    } else if (op.kind === 'INSERT_AFTER' || op.kind === 'INSERT_BEFORE') {
      const r = resolveAnchor(lines, op.startLine, op.startHash, 80);
      if (!r.ok) {
        return {
          ok: false,
          code: r.code || 'HASH_NOT_FOUND',
          error: 'Op #' + (i + 1) + ' (' + op.file + '): ' + r.error,
          failFile: op.file,
          failLine: op.startLine,
          freshContext: formatHashedLines(lines, Math.max(1, op.startLine - 10), Math.min(lines.length, op.startLine + 10))
        };
      }
      pushOp(op.file, { kind: op.kind, start: r.line, end: r.line, body: op.body.slice() });
    }
  }

  // Apply per-file edits in descending line order so earlier edits never shift later line numbers
  const touchedFiles = Object.keys(perFilePlan);
  for (let i = 0; i < touchedFiles.length; i++) {
    const f = touchedFiles[i];
    const list = perFilePlan[f].slice().sort((a, b) => (b.start - a.start) || (b.end - a.end));
    for (let k = 1; k < list.length; k++) {
      if (list[k].end >= list[k - 1].start && !(list[k].kind.indexOf('INSERT_') === 0 && list[k - 1].kind.indexOf('INSERT_') === 0 && list[k].start !== list[k - 1].start)) {
        if (list[k].kind !== 'INSERT_BEFORE' && list[k - 1].kind !== 'INSERT_AFTER') {
          return { ok: false, code: 'OVERLAPPING_OPS', error: 'Overlapping line ranges in ' + f + ' (L' + list[k].start + '-L' + list[k].end + ' vs L' + list[k - 1].start + '-L' + list[k - 1].end + ')' };
        }
      }
    }
    const lines = normNL(ws[f]).split('\n');
    for (let k = 0; k < list.length; k++) {
      const it = list[k];
      if (it.kind === 'REPLACE' || it.kind === 'DELETE') {
        lines.splice(it.start - 1, it.end - it.start + 1, ...it.body);
      } else if (it.kind === 'INSERT_AFTER') {
        lines.splice(it.start, 0, ...it.body);
      } else if (it.kind === 'INSERT_BEFORE') {
        lines.splice(it.start - 1, 0, ...it.body);
      }
    }
    nextWs[f] = lines.join('\n');
  }

  Object.keys(createdFiles).forEach((cf) => { nextWs[cf] = createdFiles[cf]; });

  // Automatic HTML Mirror Parity: public/index.html <-> index.html
  let mirroredHtml = false;
  const hasBothHtml = ws['public/index.html'] != null && ws['index.html'] != null;
  if (hasBothHtml) {
    const pubChanged = nextWs['public/index.html'] !== ws['public/index.html'];
    const rootChanged = nextWs['index.html'] !== ws['index.html'];
    if (pubChanged && !rootChanged) {
      nextWs['index.html'] = nextWs['public/index.html'];
      mirroredHtml = true;
    } else if (rootChanged && !pubChanged) {
      nextWs['public/index.html'] = nextWs['index.html'];
      mirroredHtml = true;
    } else if (pubChanged && rootChanged && nextWs['public/index.html'] !== nextWs['index.html']) {
      return {
        ok: false,
        code: 'HTML_MIRROR_DRIFT',
        error: 'public/index.html and index.html diverged after applying unified ops. Edit only public/index.html (auto-mirrored) or apply identical ops.'
      };
    }
  }

  const allKeys = Object.keys(nextWs);
  const changed = allKeys.filter((k) => nextWs[k] !== ws[k]);
  return {
    ok: true,
    nextWs,
    changed,
    mirroredHtml,
    syncTouched,
    opCount: ops.length
  };
}

module.exports = {
  TOK_END_UNIFIED,
  SHARED_SYNC_FNS,
  PARITY_GROUPS,
  lineHash,
  formatHashedLines,
  buildSymbolIndex,
  buildHashedSlices,
  parseUnifiedOps,
  findFunctionSpanInText,
  applyUnifiedOpsToWorkspace
};