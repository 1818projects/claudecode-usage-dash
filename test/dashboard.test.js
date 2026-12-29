'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { scan } = require('../src/parser');
const { build } = require('../src/aggregate');
const { requestCost, priceFor } = require('../src/pricing');
const { makeSnapshot, mergeSnapshots, writeSnapshot, readSnapshots } = require('../src/snapshot');
const { normalizeRemote } = require('../src/project');
const { loadDataset } = require('../src/load');

const ROOT = path.join(__dirname, 'fixtures', 'projects');
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

test('pricing matches list prices and cache multipliers', () => {
  const c = requestCost('claude-opus-5-5', { input: 1e6, cacheWrite5m: 1e6, cacheWrite1h: 1e6, cacheRead: 1e6, output: 1e6 });
  close(c.cost, 4 + 5 + 8 + 0.2 + 20);
  assert.equal(priceFor('claude-sonnet-5-5-20261001').label, 'Sonnet 5.5');
  assert.equal(priceFor('us.anthropic.claude-opus-4-1-20250805-v1:0').label, 'Opus 4/4.1');
  assert.equal(priceFor('claude-opus-4-8[1m]').label, 'Opus 4.5–4.8');
  assert.equal(priceFor('claude-opus-9').estimated, true);
  assert.equal(priceFor('gpt-x'), null);
  // 5.6 models have their own entries rather than matching the generic 5 ones.
  const mtok = { input: 1e6, cacheWrite5m: 1e6, cacheWrite1h: 1e6, cacheRead: 1e6, output: 1e6 };
  close(requestCost('claude-opus-5-6', mtok).cost, 4 + 5 + 8 + 0.2 + 20);
  close(requestCost('claude-opus-5-6', { ...mtok, fast: true }).cost, 2 * (4 + 5 + 8 + 0.2 + 20));
  close(requestCost('claude-sonnet-5-6', mtok).cost, 2 + 2.5 + 4 + 0.1 + 10);
  for (const [id, label, estimated] of [
    ['claude-opus-5-6[1m]', 'Opus 5.6', false],
    ['us.anthropic.claude-sonnet-5-6', 'Sonnet 5.6', false],
    ['claude-opus-5', 'Opus 5', false],
    ['claude-opus-5-20260401', 'Opus 5', false],
    ['claude-sonnet-5', 'Sonnet 5', false],
    ['claude-fable-5', 'Fable 5', false],
    // Unlisted point releases are estimated from the newest model in the family.
    ['claude-opus-5-9', 'Opus 5.6', true],
    ['claude-sonnet-5-9-20270101', 'Sonnet 5.6', true],
    ['claude-fable-5-9', 'Fable 5.2', true],
  ]) {
    assert.equal(priceFor(id).label, label, id);
    assert.equal(priceFor(id).estimated, estimated, id);
  }
  // Haiku 5.5 long-context tier.
  close(requestCost('claude-haiku-5-5', { input: 200000, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, output: 0 }).cost, 0.1);
});

test('scan de-duplicates streamed chunks and resumed copies', async () => {
  const r = await scan({ roots: [ROOT], useCache: false });
  const keys = r.requests.map((q) => q.key).sort();
  assert.deepStrictEqual(keys, ['msg_1:req_1', 'msg_2:req_2', 'msg_3:req_3', 'msg_4:req_4']);
  const m1 = r.requests.find((q) => q.key === 'msg_1:req_1');
  assert.equal(m1.output, 500, 'keeps the largest streamed count');
  assert.equal(m1.thinking, 300);
  assert.equal(m1.cw1, 20000);
  assert.deepStrictEqual(m1.tools, ['Read']);
  assert.equal(r.requests.find((q) => q.key === 'msg_3:req_3').sidechain, true);
  assert.equal(r.sessions.get('s1').title, 'Fix the login bug');
  assert.equal(r.sessions.get('s2').title, 'Resume work on beta', 'skips slash-command lines');
  assert.equal(r.tools.length, 1);
  assert.equal(r.tools[0].name, 'Read');
  assert.equal(r.tools[0].chars, 40);
});

test('dataset totals, big-context and fast-mode accounting', async () => {
  const r = await scan({ roots: [ROOT], useCache: false });
  const d = build(mergeSnapshots([makeSnapshot(r, 'laptop')]));
  const C = Object.fromEntries(d.cols.map((c, i) => [c, i]));
  const total = d.rows.reduce((a, row) => a + row[C.cost], 0);
  close(Math.round(total * 1e6) / 1e6, 0.17004 + 0.15004 + 0.0006 + 0.00445);
  const parts = d.rows.reduce((a, row) => a + row[C.cIn] + row[C.cCw] + row[C.cCr] + row[C.cOut] + row[C.cWeb], 0);
  close(Math.round(parts * 1e6) / 1e6, Math.round(total * 1e6) / 1e6);
  assert.equal(d.rows.reduce((a, row) => a + row[C.bigReq], 0), 1);
  close(d.rows.reduce((a, row) => a + row[C.fastCost], 0), 0.15004);
  assert.deepStrictEqual(d.projects.map((p) => p.name).sort(), ['alpha', 'beta']);
  assert.deepStrictEqual(d.devices, ['laptop']);
  const s1 = d.sessions.find((s) => s.id === 's1');
  assert.equal(s1.req, 3);
  close(s1.subCost, 0.0006);
});

test('snapshots from several devices merge without double counting', async () => {
  const r = await scan({ roots: [ROOT], useCache: false });
  const a = makeSnapshot(r, 'laptop');
  const b = makeSnapshot(r, 'desktop');
  b.requests.push({ ...b.requests[0], key: 'msg_9:req_9', device: 'desktop' });
  const merged = mergeSnapshots([a, b]);
  assert.equal(merged.requests.length, 5);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cctd-'));
  writeSnapshot(dir, b);
  assert.equal(readSnapshots(dir).length, 1);
  const d = await loadDataset({ roots: [ROOT], syncDir: dir, device: 'laptop', useCache: false, historyDir: fs.mkdtempSync(path.join(os.tmpdir(), 'cctd-h-')) });
  assert.equal(d.source.requests, 5);
  assert.deepStrictEqual(d.devices.sort(), ['desktop', 'laptop']);
  assert.ok(fs.existsSync(path.join(dir, 'laptop.json')));
});

test('git remotes normalize to a cross-machine project key', () => {
  assert.equal(normalizeRemote('git@github.com:Owner/Repo.git'), 'github.com/owner/repo');
  assert.equal(normalizeRemote('https://github.com/owner/repo'), 'github.com/owner/repo');
  assert.equal(normalizeRemote('ssh://git@gitlab.com:2222/grp/sub/repo.git'), 'gitlab.com/grp/sub/repo');
});

test('no-local mode reads only the sync folder and writes nothing', async () => {
  const r = await scan({ roots: [ROOT], useCache: false });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cctd-'));
  writeSnapshot(dir, makeSnapshot(r, 'desktop'));
  const before = fs.readdirSync(dir).sort();
  const d = await loadDataset({ syncDir: dir, noLocal: true });
  assert.deepStrictEqual(fs.readdirSync(dir).sort(), before);
  assert.deepStrictEqual(d.devices, ['desktop']);
  assert.equal(d.source.requests, 4);
  assert.equal(d.source.device, null);
  await assert.rejects(loadDataset({ noLocal: true }));
});

test('history survives Claude Code deleting old transcripts', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cctd-'));
  const root = path.join(tmp, 'projects');
  fs.cpSync(ROOT, root, { recursive: true });
  const opts = { roots: [root], device: 'laptop', useCache: false, historyDir: path.join(tmp, 'history') };
  const first = await loadDataset(opts);
  assert.equal(first.source.requests, 4);
  fs.rmSync(path.join(root, '-work-beta'), { recursive: true }); // transcript cleanup
  const second = await loadDataset(opts);
  assert.equal(second.source.requests, 4, 'old requests kept from history');
  assert.ok(second.projects.some((p) => p.name === 'beta'));
});
