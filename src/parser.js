'use strict';
// Reads Claude Code session transcripts (~/.claude/projects/**/*.jsonl) and
// turns them into de-duplicated per-request usage records.
//
// Two kinds of duplication are handled:
//  - streaming: one API response is written as several lines (one per content
//    block) that repeat the same message.id/requestId and usage;
//  - resume/fork: resuming a session copies earlier messages into a new file.
// Records are therefore keyed by message.id + requestId across all files.

const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');

const CACHE_VERSION = 3;

function defaultRoots() {
  const roots = [];
  if (process.env.CLAUDE_CONFIG_DIR) {
    for (const d of process.env.CLAUDE_CONFIG_DIR.split(path.delimiter)) roots.push(path.join(d, 'projects'));
  }
  roots.push(path.join(os.homedir(), '.claude', 'projects'));
  roots.push(path.join(os.homedir(), '.config', 'claude', 'projects'));
  return [...new Set(roots)].filter((r) => fs.existsSync(r));
}

function listJsonl(dir, out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) listJsonl(p, out);
    else if (e.isFile() && e.name.endsWith('.jsonl')) out.push(p);
  }
  return out;
}

function localDate(ts) {
  const d = new Date(ts);
  if (isNaN(d)) return null;
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function contentChars(c) {
  if (c == null) return 0;
  if (typeof c === 'string') return c.length;
  if (Array.isArray(c)) {
    let n = 0;
    for (const b of c) {
      if (typeof b === 'string') n += b.length;
      else if (b && b.type === 'text') n += (b.text || '').length;
      else if (b && b.type === 'image') n += 6000; // ~1.5K tokens, rough
      else if (b) n += JSON.stringify(b).length;
    }
    return n;
  }
  return JSON.stringify(c).length;
}

function promptText(content) {
  let t = '';
  if (typeof content === 'string') t = content;
  else if (Array.isArray(content)) {
    const b = content.find((x) => x && x.type === 'text' && x.text);
    if (b) t = b.text;
  }
  t = t.trim();
  if (!t || t.startsWith('<') || t.startsWith('Caveat:') || t.startsWith('[Request interrupted')) return null;
  return t.replace(/\s+/g, ' ').slice(0, 140);
}

/** Parse one transcript file into raw records (no cross-file dedupe yet). */
async function parseFile(file) {
  const requests = new Map(); // key -> record
  const toolNames = new Map(); // tool_use_id -> name
  const toolResults = new Map(); // tool_use_id -> { chars, date }
  const sessions = new Map(); // sessionId -> { title, cwd }
  const rl = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  const isSubagentFile = /[\\/]subagents[\\/]/.test(file) || path.basename(file).startsWith('agent-');

  for await (const line of rl) {
    if (!line || line[0] !== '{') continue;
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    const sid = d.sessionId;
    if (sid && !sessions.has(sid)) sessions.set(sid, { title: null, cwd: d.cwd || null });
    if (sid && d.cwd && !sessions.get(sid).cwd) sessions.get(sid).cwd = d.cwd;

    if (d.type === 'summary' && d.summary && d.leafUuid) continue;

    const msg = d.message;
    if (d.type === 'user' && msg) {
      if (sid && !d.isSidechain && !d.isMeta && !sessions.get(sid).title) {
        const t = promptText(msg.content);
        if (t) sessions.get(sid).title = t;
      }
      if (Array.isArray(msg.content)) {
        for (const b of msg.content) {
          if (b && b.type === 'tool_result' && b.tool_use_id) {
            toolResults.set(b.tool_use_id, { chars: contentChars(b.content), date: localDate(d.timestamp), cwd: d.cwd || null });
          }
        }
      }
      continue;
    }

    if (d.type !== 'assistant' || !msg || !msg.usage) continue;
    if (!msg.model || msg.model === '<synthetic>') continue;
    const u = msg.usage;
    const key = `${msg.id || d.uuid}:${d.requestId || ''}`;
    const cc = u.cache_creation || {};
    const cw1 = cc.ephemeral_1h_input_tokens || 0;
    const cwTotal = u.cache_creation_input_tokens || 0;
    const cw5 = cc.ephemeral_5m_input_tokens != null ? cc.ephemeral_5m_input_tokens : Math.max(0, cwTotal - cw1);
    const rec = {
      key,
      ts: d.timestamp,
      date: localDate(d.timestamp),
      session: sid || path.basename(file, '.jsonl'),
      cwd: d.cwd || null,
      branch: d.gitBranch || null,
      model: msg.model,
      sidechain: !!(d.isSidechain || isSubagentFile),
      input: u.input_tokens || 0,
      cw5,
      cw1,
      cacheRead: u.cache_read_input_tokens || 0,
      output: u.output_tokens || 0,
      thinking: (u.output_tokens_details && u.output_tokens_details.thinking_tokens) || 0,
      web: (u.server_tool_use && u.server_tool_use.web_search_requests) || 0,
      fast: u.speed === 'fast',
      tools: [],
    };
    const prev = requests.get(key);
    if (prev) {
      // Later stream chunks may carry larger counts; keep the max of each.
      for (const f of ['input', 'cw5', 'cw1', 'cacheRead', 'output', 'thinking', 'web']) prev[f] = Math.max(prev[f], rec[f]);
      rec.tools = prev.tools;
    }
    const target = prev || rec;
    if (Array.isArray(msg.content)) {
      for (const b of msg.content) {
        if (b && b.type === 'tool_use') {
          toolNames.set(b.id, b.name);
          if (!target.tools.includes(b.name)) target.tools.push(b.name);
        }
      }
    }
    if (!prev) requests.set(key, rec);
  }

  const tools = [];
  for (const [id, r] of toolResults) tools.push({ id, name: toolNames.get(id) || null, chars: r.chars, date: r.date, cwd: r.cwd });
  return {
    requests: [...requests.values()],
    tools,
    sessions: [...sessions.entries()].map(([id, s]) => ({ id, ...s })),
  };
}

function cachePath() {
  const base = process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
  return path.join(base, 'cc-token-dash', 'parse-cache.json');
}

function loadCache(file) {
  try {
    const c = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (c.version === CACHE_VERSION) return c;
  } catch {}
  return { version: CACHE_VERSION, files: {} };
}

/**
 * Scan all roots and return merged, de-duplicated records.
 * opts: { roots?: string[], useCache?: boolean, onProgress?: fn }
 */
async function scan(opts = {}) {
  const roots = opts.roots && opts.roots.length ? opts.roots : defaultRoots();
  const useCache = opts.useCache !== false;
  const cfile = opts.cacheFile || cachePath();
  const cache = useCache ? loadCache(cfile) : { version: CACHE_VERSION, files: {} };
  const files = roots.flatMap((r) => listJsonl(r));
  const fresh = {};
  let parsed = 0;

  for (const f of files) {
    let st;
    try { st = fs.statSync(f); } catch { continue; }
    const sig = `${st.size}:${st.mtimeMs}`;
    const hit = cache.files[f];
    if (hit && hit.sig === sig) { fresh[f] = hit; continue; }
    try {
      fresh[f] = { sig, ...(await parseFile(f)) };
      parsed++;
      if (opts.onProgress) opts.onProgress(parsed, files.length);
    } catch (e) {
      // Unreadable file: skip it rather than failing the whole scan.
    }
  }

  if (useCache) {
    try {
      fs.mkdirSync(path.dirname(cfile), { recursive: true });
      fs.writeFileSync(cfile, JSON.stringify({ version: CACHE_VERSION, files: fresh }));
    } catch {}
  }

  // Merge across files with global dedupe.
  const requests = new Map();
  const tools = new Map();
  const sessions = new Map();
  for (const f of Object.keys(fresh).sort()) {
    const r = fresh[f];
    for (const q of r.requests) {
      const prev = requests.get(q.key);
      if (!prev) requests.set(q.key, q);
      else if (q.output > prev.output) requests.set(q.key, { ...q, sidechain: prev.sidechain && q.sidechain });
    }
    for (const t of r.tools) if (!tools.has(t.id)) tools.set(t.id, t);
    for (const s of r.sessions) {
      const prev = sessions.get(s.id);
      if (!prev) sessions.set(s.id, s);
      else { prev.title = prev.title || s.title; prev.cwd = prev.cwd || s.cwd; }
    }
  }
  return {
    roots,
    fileCount: files.length,
    parsedFiles: parsed,
    requests: [...requests.values()],
    tools: [...tools.values()],
    sessions,
  };
}

module.exports = { scan, parseFile, defaultRoots, localDate, listJsonl };
