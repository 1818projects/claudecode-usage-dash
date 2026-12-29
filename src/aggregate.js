'use strict';
// Turns merged, de-duplicated request records into the compact dataset the
// dashboard filters and charts in the browser.

const { requestCost, PRICING_AS_OF, pricingTable, priceFor } = require('./pricing');

const BIG_CONTEXT = 150000; // prompt tokens above which a request counts as "large context"

// Column order of dataset.rows (one row per date x project x model x subagent x device).
const COLS = ['date', 'p', 'm', 'sc', 'dev', 'req', 'input', 'cw5', 'cw1', 'cacheRead', 'output', 'thinking', 'web', 'cost', 'bigReq', 'bigCost', 'fastCost', 'cIn', 'cCw', 'cCr', 'cOut', 'cWeb'];
const C = Object.fromEntries(COLS.map((c, i) => [c, i]));

function indexer() {
  const list = []; const idx = new Map();
  return {
    list,
    get(key, make) {
      if (!idx.has(key)) { idx.set(key, list.length); list.push(make()); }
      return idx.get(key);
    },
  };
}

function build(merged, meta = {}) {
  const { requests, tools, sessions } = merged;
  const projects = indexer(); const models = indexer(); const devices = indexer(); const toolNames = indexer();
  const projectOf = (key, name) => projects.get(key || '(unknown)', () => ({ key: key || '(unknown)', name: name || '(unknown)' }));
  const modelOf = (m) => models.get(m, () => {
    const p = priceFor(m);
    return { id: m, label: p ? p.label : m, priced: !!p, estimated: !!(p && p.estimated) };
  });
  const deviceOf = (d) => devices.get(d || 'this-device', () => d || 'this-device');

  const rows = new Map(); const sess = new Map();
  let unpriced = 0; let minDate = null; let maxDate = null;

  for (const r of requests) {
    if (!r.date) continue;
    const p = projectOf(r.project, r.projectName);
    const m = modelOf(r.model);
    const dev = deviceOf(r.device);
    const sc = r.sidechain ? 1 : 0;
    const ctx = r.input + r.cw5 + r.cw1 + r.cacheRead;
    const { cost, parts, priced } = requestCost(r.model, {
      input: r.input, cacheWrite5m: r.cw5, cacheWrite1h: r.cw1, cacheRead: r.cacheRead,
      output: r.output, webSearches: r.web, fast: r.fast,
    });
    if (!priced) unpriced++;
    const k = `${r.date}|${p}|${m}|${sc}|${dev}`;
    let row = rows.get(k);
    if (!row) { row = [r.date, p, m, sc, dev, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]; rows.set(k, row); }
    row[C.req] += 1; row[C.input] += r.input; row[C.cw5] += r.cw5; row[C.cw1] += r.cw1;
    row[C.cacheRead] += r.cacheRead; row[C.output] += r.output; row[C.thinking] += r.thinking;
    row[C.web] += r.web; row[C.cost] += cost;
    if (ctx > BIG_CONTEXT) { row[C.bigReq] += 1; row[C.bigCost] += cost; }
    if (r.fast) row[C.fastCost] += cost;
    row[C.cIn] += parts.input; row[C.cCw] += parts.cacheWrite; row[C.cCr] += parts.cacheRead;
    row[C.cOut] += parts.output; row[C.cWeb] += parts.web;
    if (!minDate || r.date < minDate) minDate = r.date;
    if (!maxDate || r.date > maxDate) maxDate = r.date;

    let s = sess.get(r.session);
    if (!s) {
      const sm = sessions.get(r.session) || {};
      s = { id: r.session, p, dev, title: sm.title || null, start: r.ts, end: r.ts, date: r.date,
        req: 0, tokens: 0, cost: 0, subCost: 0, maxCtx: 0, ctxSum: 0, cacheWrite: 0, cacheRead: 0, output: 0, modelCost: {} };
      sess.set(r.session, s);
    }
    if (r.ts < s.start) { s.start = r.ts; s.date = r.date; }
    if (r.ts > s.end) s.end = r.ts;
    s.req++; s.tokens += ctx + r.output; s.cost += cost;
    if (r.sidechain) s.subCost += cost;
    s.maxCtx = Math.max(s.maxCtx, ctx); s.ctxSum += ctx;
    s.cacheWrite += r.cw5 + r.cw1; s.cacheRead += r.cacheRead; s.output += r.output;
    s.modelCost[m] = (s.modelCost[m] || 0) + cost;
  }

  const toolRows = new Map();
  for (const t of tools) {
    if (!t.date) continue;
    const p = projectOf(t.project, t.projectName);
    const dev = deviceOf(t.device);
    const ti = toolNames.get(t.name || '(unknown)', () => t.name || '(unknown)');
    const k = `${t.date}|${p}|${ti}|${dev}`;
    let row = toolRows.get(k);
    if (!row) { row = [t.date, p, ti, dev, 0, 0]; toolRows.set(k, row); }
    row[4] += 1; row[5] += t.chars;
  }

  const sessionList = [...sess.values()].map((s) => {
    const top = Object.entries(s.modelCost).sort((a, b) => b[1] - a[1])[0];
    return {
      id: s.id, p: s.p, dev: s.dev, title: s.title, date: s.date, start: s.start, end: s.end,
      req: s.req, tokens: s.tokens, cost: round(s.cost), subCost: round(s.subCost),
      maxCtx: s.maxCtx, avgCtx: Math.round(s.ctxSum / s.req),
      cacheWrite: s.cacheWrite, cacheRead: s.cacheRead, output: s.output,
      m: top ? Number(top[0]) : null,
    };
  });

  return {
    generatedAt: new Date().toISOString(),
    pricingAsOf: PRICING_AS_OF,
    pricing: pricingTable(),
    bigContext: BIG_CONTEXT,
    cols: COLS,
    toolCols: ['date', 'p', 'tool', 'dev', 'calls', 'chars'],
    source: { ...meta, requests: requests.length, unpriced },
    range: { min: minDate, max: maxDate },
    projects: projects.list, models: models.list, devices: devices.list, toolNames: toolNames.list,
    rows: [...rows.values()].map((r) => { for (const c of ['cost', 'bigCost', 'fastCost', 'cIn', 'cCw', 'cCr', 'cOut', 'cWeb']) r[C[c]] = round(r[C[c]]); return r; }),
    tools: [...toolRows.values()],
    sessions: sessionList,
  };
}

function round(x) { return Math.round(x * 1e6) / 1e6; }

module.exports = { build, COLS, BIG_CONTEXT };
