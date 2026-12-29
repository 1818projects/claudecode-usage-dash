#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const { loadDataset } = require('../src/load');

const HELP = `claudecode-usage-dash — local dashboard for Claude Code token usage

Usage: claudecode-usage-dash [options]

  --port <n>          Port for the local server (default 3737)
  --host <addr>       Address to listen on (default 127.0.0.1, this machine only).
                      Use 0.0.0.0 inside a container; keep it off untrusted networks
  --refresh <every>   Reload the data on this interval and update open pages,
                      e.g. 30s, 15m, 1h (default: off; manual Refresh button)
  --open              Open the dashboard in your browser
  --dir <path>        Transcript folder(s) to read instead of the defaults
                      (repeatable). Defaults: ~/.claude/projects,
                      ~/.config/claude/projects and $CLAUDE_CONFIG_DIR/projects
  --sync-dir <path>   Shared folder (Dropbox, iCloud Drive, Syncthing, a git repo…)
                      for combining devices: writes this machine's snapshot there
                      and merges every other device's snapshot it finds
  --device <name>     Name for this machine in the sync folder (default: hostname)
  --export <file>     Write a self-contained HTML snapshot and exit
  --snapshot          Only write this machine's snapshot to --sync-dir and exit
                      (handy from cron or a Claude Code SessionEnd hook)
  --no-local          Don't read this machine's logs or write a snapshot; only show
                      the snapshots in --sync-dir (for a server)
  --no-cache          Re-parse every transcript instead of using the parse cache
  -h, --help          Show this help

Env: CC_TOKEN_DASH_SYNC_DIR, CC_TOKEN_DASH_DEVICE, CC_TOKEN_DASH_REFRESH, CC_TOKEN_DASH_HOST
and CC_TOKEN_DASH_PORT set defaults for the matching options.
`;

function parseArgs(argv) {
  const env = process.env;
  const o = { port: Number(env.CC_TOKEN_DASH_PORT) || 3737, host: env.CC_TOKEN_DASH_HOST || '127.0.0.1',
    refresh: env.CC_TOKEN_DASH_REFRESH || null, dirs: [], open: false, cache: true, noLocal: false,
    syncDir: env.CC_TOKEN_DASH_SYNC_DIR || null, device: null, exportFile: null, snapshotOnly: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]; const next = () => { if (i + 1 >= argv.length) die(`${a} needs a value`); return argv[++i]; };
    if (a === '--port') o.port = Number(next());
    else if (a === '--host') o.host = next();
    else if (a === '--refresh') o.refresh = next();
    else if (a === '--no-local') o.noLocal = true;
    else if (a === '--dir') o.dirs.push(path.resolve(expand(next())));
    else if (a === '--sync-dir') o.syncDir = next();
    else if (a === '--device') o.device = next();
    else if (a === '--export') o.exportFile = path.resolve(next());
    else if (a === '--snapshot') o.snapshotOnly = true;
    else if (a === '--open') o.open = true;
    else if (a === '--no-cache') o.cache = false;
    else if (a === '-h' || a === '--help') { process.stdout.write(HELP); process.exit(0); }
    else die(`Unknown option: ${a}\n\n${HELP}`);
  }
  if (o.syncDir) o.syncDir = path.resolve(expand(o.syncDir));
  if (o.snapshotOnly && !o.syncDir) die('--snapshot needs --sync-dir (or CC_TOKEN_DASH_SYNC_DIR)');
  if (o.noLocal && !o.syncDir) die('--no-local needs --sync-dir (or CC_TOKEN_DASH_SYNC_DIR)');
  if (o.noLocal && o.snapshotOnly) die('--snapshot and --no-local cannot be combined');
  if (!(o.port > 0 && o.port < 65536)) die('--port must be 1-65535');
  o.refreshSeconds = o.refresh && !/^(0|off|none)$/i.test(o.refresh) ? parseInterval(o.refresh) : 0;
  return o;
}
function parseInterval(v) {
  const m = String(v).trim().match(/^(\d+(?:\.\d+)?)\s*(s|sec|m|min|h|hr|d)?$/i);
  if (!m) die(`Can't read interval "${v}": use e.g. 30s, 15m, 1h`);
  const mult = { s: 1, sec: 1, m: 60, min: 60, h: 3600, hr: 3600, d: 86400 }[(m[2] || 's').toLowerCase()];
  const secs = Math.round(Number(m[1]) * mult);
  if (secs < 10) die('--refresh must be at least 10s');
  return secs;
}
function expand(p) { return p.replace(/^~(?=$|[\\/])/, require('os').homedir()); }
function die(msg) { process.stderr.write(msg + '\n'); process.exit(1); }

const PUBLIC = path.join(__dirname, '..', 'public');

function inlinePage(data) {
  const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(PUBLIC, 'style.css'), 'utf8');
  const js = fs.readFileSync(path.join(PUBLIC, 'app.js'), 'utf8');
  const json = JSON.stringify(data).replace(/</g, '\\u003c');
  return html
    .replace('<link rel="stylesheet" href="style.css">', () => `<style>${css}</style>`)
    .replace('<script src="app.js"></script>', () => `<script>window.__DATA__=${json};</script><script>${js}</script>`);
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const load = async () => {
    const d = await loadDataset({ roots: o.dirs, syncDir: o.syncDir, device: o.device, useCache: o.cache, noLocal: o.noLocal });
    d.refreshSeconds = o.refreshSeconds;
    return d;
  };

  if (o.snapshotOnly) {
    const d = await load();
    console.log(`Wrote ${d.source.snapshotFile} (${d.source.devices[0].requests} requests)`);
    return;
  }
  if (o.exportFile) {
    const d = await load();
    fs.writeFileSync(o.exportFile, inlinePage(d));
    console.log(`Wrote ${o.exportFile}`);
    return;
  }

  let data = await load();
  let loading = null;
  const reload = () => {
    loading = loading || load().then((d) => { data = d; return d; }).finally(() => { loading = null; });
    return loading;
  };
  if (o.refreshSeconds) {
    setInterval(() => reload().catch((e) => console.error(`Reload failed: ${e.message}`)), o.refreshSeconds * 1000).unref();
  }
  const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript' };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname === '/api/meta') {
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        return res.end(JSON.stringify({ generatedAt: data.generatedAt, refreshSeconds: o.refreshSeconds }));
      }
      if (url.pathname === '/api/data') {
        if (url.searchParams.get('refresh')) await reload();
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        return res.end(JSON.stringify(data));
      }
      const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      if (!/^[\w.-]+$/.test(file) || !types[path.extname(file)]) { res.writeHead(404); return res.end(); }
      const body = fs.readFileSync(path.join(PUBLIC, file));
      res.writeHead(200, { 'content-type': types[path.extname(file)], 'cache-control': 'no-store' });
      res.end(body);
    } catch (e) {
      res.writeHead(500, { 'content-type': 'text/plain' }); res.end(String(e && e.message));
    }
  });
  server.on('error', (e) => die(`Can't listen on ${o.host}:${o.port}: ${e.message}`));
  server.listen(o.port, o.host, () => {
    const u = `http://${o.host === '0.0.0.0' || o.host === '::' || o.host === '127.0.0.1' ? 'localhost' : o.host}:${o.port}`;
    const s = data.source;
    if (o.noLocal) console.log(`claudecode-usage-dash: ${s.requests} requests from ${s.devices.length} device snapshot(s) in ${s.syncDir}`);
    else console.log(`claudecode-usage-dash: ${s.requests} requests from ${s.files} transcript files on ${s.device}` +
      (s.syncDir ? `, merged with ${s.devices.length - 1} other device(s) from ${s.syncDir}` : ''));
    if (o.refreshSeconds) console.log(`Reloading data every ${o.refreshSeconds}s`);
    if (o.host !== '127.0.0.1' && o.host !== 'localhost' && o.host !== '::1') console.log(`Listening on ${o.host}: reachable from other machines. Expose it only on a trusted network or VPN.`);
    console.log(`Dashboard: ${u}  (Ctrl+C to stop)`);
    if (o.open) {
      const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start ""' : 'xdg-open';
      require('child_process').exec(`${cmd} ${u}`);
    }
  });
}

main().catch((e) => die(e.stack || String(e)));
