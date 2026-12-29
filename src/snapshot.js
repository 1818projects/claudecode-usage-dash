'use strict';
// Snapshots make usage portable between machines. Each device writes its own
// de-duplicated records (with the project already resolved, since another
// machine cannot resolve this machine's paths) to <sync-dir>/<device>.json.
// Merging snapshots is safe: records are keyed by message id + request id.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { projectInfo } = require('./project');

const SNAPSHOT_VERSION = 1;

function deviceName(explicit) {
  return (explicit || process.env.CC_TOKEN_DASH_DEVICE || os.hostname() || 'this-device')
    .replace(/\.local$/, '');
}

function makeSnapshot(scanResult, device) {
  const sessCwd = new Map();
  for (const [id, s] of scanResult.sessions) if (s.cwd) sessCwd.set(id, s.cwd);
  const proj = (cwd) => projectInfo(cwd);
  return {
    version: SNAPSHOT_VERSION,
    device,
    generatedAt: new Date().toISOString(),
    requests: scanResult.requests.map((r) => {
      const p = proj(r.cwd || sessCwd.get(r.session));
      const { cwd, branch, tools, ...rest } = r; // paths and per-request tool lists stay on this machine
      return { ...rest, project: p.key, projectName: p.name, device };
    }),
    tools: scanResult.tools.map((t) => {
      const p = proj(t.cwd);
      return { id: t.id, name: t.name, chars: t.chars, date: t.date, project: p.key, projectName: p.name, device };
    }),
    sessions: [...scanResult.sessions.values()].map((s) => {
      const p = proj(s.cwd);
      return { id: s.id, title: s.title, project: p.key, projectName: p.name, device };
    }),
  };
}

function safeFileName(device) {
  return device.replace(/[^A-Za-z0-9._-]+/g, '_') + '.json';
}

function writeSnapshot(dir, snap) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, safeFileName(snap.device));
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(snap));
  fs.renameSync(tmp, file);
  return file;
}

function readSnapshots(dir) {
  const out = [];
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return out; }
  for (const n of names) {
    if (!n.endsWith('.json')) continue;
    try {
      const s = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'));
      if (s && s.version === SNAPSHOT_VERSION && Array.isArray(s.requests)) out.push(s);
    } catch {}
  }
  return out;
}

/**
 * Keep history that is no longer in the transcripts. Claude Code deletes old
 * transcripts (setting `cleanupPeriodDays`, 30 days by default), so each new
 * snapshot is merged into the previous one for the same device.
 */
function unionSnapshot(prev, cur) {
  if (!prev || prev.version !== SNAPSHOT_VERSION || prev.device !== cur.device) return cur;
  const requests = new Map(prev.requests.map((r) => [r.key, r]));
  for (const r of cur.requests) requests.set(r.key, r);
  const tools = new Map(prev.tools.map((t) => [t.id, t]));
  for (const t of cur.tools) tools.set(t.id, t);
  const sessions = new Map(prev.sessions.map((x) => [x.id, x]));
  for (const x of cur.sessions) sessions.set(x.id, { ...x, title: x.title || (sessions.get(x.id) || {}).title || null });
  return { ...cur, requests: [...requests.values()], tools: [...tools.values()], sessions: [...sessions.values()] };
}

function readSnapshotFile(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function historyDir() {
  const base = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'cc-token-dash');
}

/** Merge snapshots; the same request seen on two devices is counted once. */
function mergeSnapshots(snaps) {
  const requests = new Map();
  const tools = new Map();
  const sessions = new Map();
  for (const s of snaps) {
    for (const r of s.requests) {
      const prev = requests.get(r.key);
      if (!prev || r.output > prev.output) requests.set(r.key, r);
    }
    for (const t of s.tools) if (!tools.has(t.id)) tools.set(t.id, t);
    for (const x of s.sessions) {
      const prev = sessions.get(x.id);
      if (!prev) sessions.set(x.id, { ...x });
      else prev.title = prev.title || x.title;
    }
  }
  return {
    devices: snaps.map((s) => ({ name: s.device, generatedAt: s.generatedAt, requests: s.requests.length })),
    requests: [...requests.values()],
    tools: [...tools.values()],
    sessions,
  };
}

module.exports = { makeSnapshot, writeSnapshot, readSnapshots, mergeSnapshots, unionSnapshot, readSnapshotFile, historyDir, safeFileName, deviceName, SNAPSHOT_VERSION };
