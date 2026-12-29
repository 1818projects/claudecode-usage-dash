'use strict';
/* global window, document, localStorage, fetch */
(function () {
  const $ = (id) => document.getElementById(id);
  const tip = $('tip');
  const STATIC = !!window.__DATA__;
  let D = null; let C = null; // dataset, column index
  const state = Object.assign(
    { range: 'year', project: 'all', model: 'all', device: 'all', sub: true, metric: 'cost', day: null, theme: 'auto' },
    safeJSON(localStorage.getItem('cc-token-dash')) || {}
  );
  state.day = null;

  // ---------- formatting ----------
  const fmtInt = new Intl.NumberFormat();
  function fmtTok(n) {
    if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e8 ? 0 : 1) + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e5 ? 0 : 1) + 'K';
    return String(Math.round(n));
  }
  function fmtUSD(n) {
    if (n === 0) return '$0';
    if (Math.abs(n) < 0.01) return '<$0.01';
    if (Math.abs(n) < 100) return '$' + n.toFixed(2);
    return '$' + fmtInt.format(Math.round(n));
  }
  const fmtPct = (x) => (isFinite(x) ? (x * 100).toFixed(x < 0.1 ? 1 : 0) + '%' : '–');
  const fmtMetric = (v) => (state.metric === 'cost' ? fmtUSD(v) : fmtTok(v));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function safeJSON(s) { try { return JSON.parse(s); } catch { return null; } }
  function save() { const { day, ...rest } = state; localStorage.setItem('cc-token-dash', JSON.stringify(rest)); }

  // ---------- dates ----------
  function parseDay(s) { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); }
  function dayStr(dt) { return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`; }
  function addDays(dt, n) { const x = new Date(dt); x.setDate(x.getDate() + n); return x; }
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const prettyDay = (s) => { const d = parseDay(s); return `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()]} ${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`; };

  function rangeBounds() {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    // Days are dated in the timezone of whatever read the logs. If that is ahead of this
    // browser's (a container on UTC), the newest requests are dated "tomorrow" here.
    const newest = D.range.max ? parseDay(D.range.max) : today;
    const end = newest > today ? newest : today;
    let start;
    if (state.range === 'week') start = addDays(end, -6);
    else if (state.range === 'month') start = addDays(end, -29);
    else if (state.range === 'year') start = addDays(end, -364);
    else start = D.range.min ? parseDay(D.range.min) : addDays(end, -364);
    if (start > end) start = end;
    return { start: dayStr(start), end: dayStr(end), startD: start, endD: end };
  }

  // ---------- filtering ----------
  function passDims(p, m, sc, dev) {
    if (state.project !== 'all' && p !== +state.project) return false;
    if (state.model !== 'all' && m !== +state.model) return false;
    if (state.device !== 'all' && dev !== +state.device) return false;
    if (!state.sub && sc) return false;
    return true;
  }
  function filteredRows(b) {
    return D.rows.filter((r) => r[C.date] >= b.start && r[C.date] <= b.end && passDims(r[C.p], r[C.m], r[C.sc], r[C.dev]));
  }
  const tokTotal = (r) => r[C.input] + r[C.cw5] + r[C.cw1] + r[C.cacheRead] + r[C.output];
  function metricOf(r) {
    if (state.metric === 'cost') return r[C.cost];
    if (state.metric === 'output') return r[C.output];
    return tokTotal(r);
  }
  function sum(rows, f) { let s = 0; for (const r of rows) s += f(r); return s; }

  // Segments of the stacked bar, per metric.
  function segments() {
    if (state.metric === 'cost') {
      return [
        { key: 'cIn', label: 'Input', color: 'var(--s1)', get: (r) => r[C.cIn] },
        { key: 'cCw', label: 'Cache write', color: 'var(--s2)', get: (r) => r[C.cCw] },
        { key: 'cCr', label: 'Cache read', color: 'var(--s3)', get: (r) => r[C.cCr] },
        { key: 'cOut', label: 'Output', color: 'var(--s4)', get: (r) => r[C.cOut] },
        { key: 'cWeb', label: 'Web search', color: 'var(--s5)', get: (r) => r[C.cWeb], optional: true },
      ];
    }
    if (state.metric === 'output') {
      return [
        { key: 'think', label: 'Thinking', color: 'var(--s1)', get: (r) => Math.min(r[C.thinking], r[C.output]) },
        { key: 'text', label: 'Text & tool calls', color: 'var(--s4)', get: (r) => Math.max(0, r[C.output] - r[C.thinking]) },
      ];
    }
    return [
      { key: 'in', label: 'Input', color: 'var(--s1)', get: (r) => r[C.input] },
      { key: 'cw', label: 'Cache write', color: 'var(--s2)', get: (r) => r[C.cw5] + r[C.cw1] },
      { key: 'cr', label: 'Cache read', color: 'var(--s3)', get: (r) => r[C.cacheRead] },
      { key: 'out', label: 'Output', color: 'var(--s4)', get: (r) => r[C.output] },
    ];
  }

  // ---------- tooltip ----------
  function showTip(html, ev) {
    tip.innerHTML = html; tip.hidden = false;
    const pad = 14; const w = tip.offsetWidth; const h = tip.offsetHeight;
    let x = ev.clientX + pad; let y = ev.clientY + pad;
    if (x + w > window.innerWidth - 8) x = ev.clientX - w - pad;
    if (y + h > window.innerHeight - 8) y = ev.clientY - h - pad;
    tip.style.left = Math.max(8, x) + 'px'; tip.style.top = Math.max(8, y) + 'px';
  }
  function hideTip() { tip.hidden = true; }

  // ---------- controls ----------
  function setupControls() {
    for (const segId of ['range', 'metric']) {
      $(segId).addEventListener('click', (e) => {
        const b = e.target.closest('button'); if (!b) return;
        state[segId] = b.dataset.v; state.day = null; save(); render();
      });
    }
    for (const [id, key] of [['f-project', 'project'], ['f-model', 'model'], ['f-device', 'device']]) {
      $(id).addEventListener('change', (e) => { state[key] = e.target.value; state.day = null; save(); render(); });
    }
    $('f-sub').addEventListener('change', (e) => { state.sub = e.target.checked; save(); render(); });
    $('theme').addEventListener('click', () => {
      state.theme = { auto: 'light', light: 'dark', dark: 'auto' }[state.theme] || 'auto'; save(); applyTheme();
    });
    if (STATIC) $('refresh').hidden = true;
    else $('refresh').addEventListener('click', () => load(true));
    applyTheme();
  }
  function applyTheme() {
    if (state.theme === 'auto') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', state.theme);
    $('theme').textContent = 'Theme: ' + state.theme;
  }
  function fillSelect(sel, items, value, allLabel) {
    sel.innerHTML = `<option value="all">${esc(allLabel)}</option>` + items.map((it) => `<option value="${it.v}">${esc(it.label)}</option>`).join('');
    sel.value = items.some((it) => String(it.v) === String(value)) ? value : 'all';
    return sel.value;
  }
  function syncControls() {
    for (const segId of ['range', 'metric']) {
      for (const b of $(segId).querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.v === state[segId]));
    }
    // Disambiguate same-named projects with their key.
    const nameCount = {};
    D.projects.forEach((p) => { nameCount[p.name] = (nameCount[p.name] || 0) + 1; });
    const projItems = D.projects.map((p, i) => ({ v: i, label: nameCount[p.name] > 1 ? `${p.name} (${p.key})` : p.name }))
      .sort((a, b) => a.label.localeCompare(b.label));
    state.project = fillSelect($('f-project'), projItems, state.project, 'All projects');
    const labelCount = {};
    D.models.forEach((m) => { labelCount[m.label] = (labelCount[m.label] || 0) + 1; });
    state.model = fillSelect($('f-model'), D.models.map((m, i) => ({ v: i, label: labelCount[m.label] > 1 ? m.id : m.label })), state.model, 'All models');
    state.device = fillSelect($('f-device'), D.devices.map((d, i) => ({ v: i, label: d })), state.device, 'All devices');
    $('f-device-wrap').hidden = D.devices.length < 2;
    $('f-sub').checked = state.sub;
  }

  // ---------- KPIs ----------
  function renderKpis(rows, b) {
    const cost = sum(rows, (r) => r[C.cost]);
    const toks = sum(rows, tokTotal);
    const req = sum(rows, (r) => r[C.req]);
    const ctxIn = sum(rows, (r) => r[C.input] + r[C.cw5] + r[C.cw1] + r[C.cacheRead]);
    const hit = ctxIn ? sum(rows, (r) => r[C.cacheRead]) / ctxIn : NaN;
    const days = new Set(rows.map((r) => r[C.date]));
    const sess = D.sessions.filter((s) => s.date >= b.start && s.date <= b.end && passDims(s.p, s.m, 0, s.dev));
    const out = sum(rows, (r) => r[C.output]);
    const tiles = [
      ['Est. API cost', fmtUSD(cost), days.size ? `${fmtUSD(cost / days.size)} per active day` : 'no activity'],
      ['Total tokens', fmtTok(toks), `${fmtTok(out)} output`],
      ['Requests', fmtInt.format(req), `${fmtInt.format(sess.length)} sessions`],
      ['Active days', fmtInt.format(days.size), `of ${Math.round((b.endD - b.startD) / 864e5) + 1} in range`],
      ['Cache hit rate', fmtPct(hit), 'share of prompt tokens read from cache'],
    ];
    $('kpis').innerHTML = tiles.map(([l, v, n]) => `<div class="kpi"><div class="label">${l}</div><div class="value">${v}</div><div class="note">${n}</div></div>`).join('');
  }

  // ---------- heatmap ----------
  function renderHeatmap(rows, b) {
    const byDay = new Map();
    for (const r of rows) {
      const d = r[C.date]; const e = byDay.get(d) || { v: 0, cost: 0, tok: 0, req: 0 };
      e.v += metricOf(r); e.cost += r[C.cost]; e.tok += tokTotal(r); e.req += r[C.req];
      byDay.set(d, e);
    }
    // GitHub-style levels: quartiles of non-zero days.
    const vals = [...byDay.values()].map((e) => e.v).filter((v) => v > 0).sort((a, c) => a - c);
    const q = (p) => vals.length ? vals[Math.min(vals.length - 1, Math.floor(p * vals.length))] : 0;
    const cuts = [q(0.25), q(0.5), q(0.75)];
    const level = (v) => (v <= 0 ? 0 : v <= cuts[0] ? 1 : v <= cuts[1] ? 2 : v <= cuts[2] ? 3 : 4);

    const first = addDays(b.startD, -b.startD.getDay()); // back to Sunday
    const weeks = Math.ceil((Math.round((b.endD - first) / 864e5) + 1) / 7);
    const gap = weeks > 20 ? 3 : 4;
    const left = 30; const top = 18;
    // Fill the card width, within readable bounds (scrolls for very long "All" ranges).
    const avail = Math.max(300, ($('heatmap').clientWidth || 900) - left - 4);
    const cell = Math.max(10, Math.min(weeks > 20 ? 20 : 36, Math.floor(avail / weeks) - gap));
    const W = left + weeks * (cell + gap); const H = top + 7 * (cell + gap);
    let svg = `<svg width="${W}" height="${H}" role="img" aria-label="Daily ${state.metric} heatmap">`;
    ['Mon', 'Wed', 'Fri'].forEach((lbl, i) => { svg += `<text x="0" y="${top + (2 * i + 1) * (cell + gap) + cell * 0.8}">${lbl}</text>`; });
    let lastMonth = -1;
    for (let w = 0; w < weeks; w++) {
      for (let dow = 0; dow < 7; dow++) {
        const dt = addDays(first, w * 7 + dow);
        if (dt < b.startD || dt > b.endD) continue;
        const ds = dayStr(dt);
        if (dt.getDate() <= 7 && dow === 0 || (w === 0 && dow === b.startD.getDay())) {
          if (dt.getMonth() !== lastMonth) { lastMonth = dt.getMonth(); svg += `<text x="${left + w * (cell + gap)}" y="11">${MONTHS[lastMonth]}</text>`; }
        }
        const e = byDay.get(ds);
        const lv = level(e ? e.v : 0);
        svg += `<rect class="heat-cell${state.day === ds ? ' sel' : ''}" data-d="${ds}" x="${left + w * (cell + gap)}" y="${top + dow * (cell + gap)}" width="${cell}" height="${cell}" rx="${cell > 14 ? 4 : 2}" fill="var(--heat-${lv})" tabindex="-1"></rect>`;
      }
    }
    svg += '</svg>';
    const wrap = $('heatmap');
    wrap.innerHTML = svg;
    wrap.onmousemove = (ev) => {
      const t = ev.target.closest('.heat-cell'); if (!t) return hideTip();
      const e = byDay.get(t.dataset.d);
      showTip(`<b>${prettyDay(t.dataset.d)}</b>` + (e
        ? `<div class="row"><span>Est. cost</span><span>${fmtUSD(e.cost)}</span></div><div class="row"><span>Tokens</span><span>${fmtTok(e.tok)}</span></div><div class="row"><span>Requests</span><span>${fmtInt.format(e.req)}</span></div><div class="muted" style="margin-top:4px;color:#9c9c9c">Click to see that day's sessions</div>`
        : '<div>No usage</div>'), ev);
    };
    wrap.onmouseleave = hideTip;
    wrap.onclick = (ev) => {
      const t = ev.target.closest('.heat-cell'); if (!t) return;
      state.day = state.day === t.dataset.d ? null : t.dataset.d; render();
    };
    $('heat-title').textContent = `Daily ${state.metric === 'cost' ? 'estimated API cost' : state.metric === 'output' ? 'output tokens' : 'tokens'}`;
    $('heat-legend').innerHTML = 'Less ' + [0, 1, 2, 3, 4].map((l) => `<i style="background:var(--heat-${l})"></i>`).join('') + ' More';
    const banner = $('day-banner');
    if (state.day) {
      banner.hidden = false;
      banner.innerHTML = `Sessions and tools below show <b>${prettyDay(state.day)}</b>. <button type="button" id="clear-day">Show whole range</button>`;
      $('clear-day').onclick = () => { state.day = null; render(); };
    } else banner.hidden = true;
  }

  // ---------- stacked bars ----------
  function renderBars(rows, b) {
    const segs = segments().filter((s) => !s.optional || rows.some((r) => s.get(r) > 0));
    const totalDays = Math.round((b.endD - b.startD) / 864e5) + 1;
    const weekly = totalDays > 120;
    // Buckets: one per day, or per week (starting Sunday) for long ranges.
    const buckets = [];
    const idx = new Map();
    let cur = weekly ? addDays(b.startD, -b.startD.getDay()) : new Date(b.startD);
    while (cur <= b.endD) {
      const key = dayStr(cur);
      idx.set(key, buckets.length);
      buckets.push({ key, vals: segs.map(() => 0), req: 0 });
      cur = addDays(cur, weekly ? 7 : 1);
    }
    for (const r of rows) {
      let k = r[C.date];
      if (weekly) { const d = parseDay(k); k = dayStr(addDays(d, -d.getDay())); }
      const bk = buckets[idx.get(k)]; if (!bk) continue;
      segs.forEach((s, i) => { bk.vals[i] += s.get(r); });
      bk.req += r[C.req];
    }
    $('bars-title').textContent = `${weekly ? 'Weekly' : 'Daily'} ${state.metric === 'cost' ? 'estimated API cost' : state.metric === 'output' ? 'output tokens' : 'tokens'} by type`;
    $('bars-legend').innerHTML = segs.map((s) => `<span><i style="background:${s.color}"></i>${s.label}</span>`).join('');

    const el = $('bars');
    const W = Math.max(320, el.clientWidth || 800); const H = 240;
    const m = { l: 56, r: 8, t: 8, b: 24 };
    const iw = W - m.l - m.r; const ih = H - m.t - m.b;
    const max = Math.max(0, ...buckets.map((bk) => bk.vals.reduce((a, c) => a + c, 0)));
    if (!max) { el.innerHTML = '<div class="empty">No usage in this range.</div>'; renderDailyTable(buckets, segs, weekly); return; }
    const ticks = niceTicks(max, 4); const top = ticks[ticks.length - 1];
    const y = (v) => m.t + ih - (v / top) * ih;
    const slot = iw / buckets.length; const bw = Math.max(1, Math.min(28, slot - (slot > 6 ? 2 : 0.5)));
    let svg = `<svg width="${W}" height="${H}" role="img" aria-label="${esc($('bars-title').textContent)}">`;
    for (const t of ticks) svg += `<line class="gridline" x1="${m.l}" x2="${W - m.r}" y1="${y(t)}" y2="${y(t)}"></line><text x="${m.l - 6}" y="${y(t) + 4}" text-anchor="end">${fmtMetric(t)}</text>`;
    const labelEvery = Math.ceil(buckets.length / Math.floor(iw / 64));
    buckets.forEach((bk, i) => {
      const x = m.l + i * slot + (slot - bw) / 2;
      let acc = 0; const parts = [];
      bk.vals.forEach((v, si) => { if (v > 0) parts.push({ v, si }); });
      parts.forEach((p, pi) => {
        const y0 = y(acc); const y1 = y(acc + p.v); acc += p.v;
        const h = Math.max(0, y0 - y1 - (pi < parts.length - 1 && y0 - y1 > 3 ? 1 : 0));
        const isTop = pi === parts.length - 1;
        svg += isTop ? `<path d="${topRounded(x, y1, bw, y0 - y1, Math.min(4, bw / 2))}" fill="${segs[p.si].color}"></path>`
          : `<rect x="${x}" y="${y0 - h}" width="${bw}" height="${h}" fill="${segs[p.si].color}"></rect>`;
      });
      if (i % labelEvery === 0) {
        const d = parseDay(bk.key);
        svg += `<text x="${x + bw / 2}" y="${H - 6}" text-anchor="middle">${MONTHS[d.getMonth()]} ${d.getDate()}</text>`;
      }
      svg += `<rect class="hit" data-i="${i}" x="${m.l + i * slot}" y="${m.t}" width="${slot}" height="${ih}"></rect>`;
    });
    svg += '</svg>';
    el.innerHTML = svg;
    el.onmousemove = (ev) => {
      const t = ev.target.closest('.hit'); if (!t) return hideTip();
      const bk = buckets[+t.dataset.i];
      const tot = bk.vals.reduce((a, c) => a + c, 0);
      showTip(`<b>${weekly ? 'Week of ' : ''}${prettyDay(bk.key)}</b>` +
        segs.map((s, i) => `<div class="row"><span><i style="background:${s.color}"></i>${s.label}</span><span>${fmtMetric(bk.vals[i])}</span></div>`).reverse().join('') +
        `<div class="row" style="border-top:1px solid #444;margin-top:3px;padding-top:3px"><span>Total</span><span>${fmtMetric(tot)}</span></div><div class="row"><span>Requests</span><span>${fmtInt.format(bk.req)}</span></div>`, ev);
    };
    el.onmouseleave = hideTip;
    renderDailyTable(buckets, segs, weekly);
  }
  function topRounded(x, y, w, h, r) {
    if (h <= 0) return '';
    r = Math.min(r, h);
    return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
  }
  function niceTicks(max, n) {
    const step0 = max / n; const mag = Math.pow(10, Math.floor(Math.log10(step0)));
    const step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((s) => s >= step0) || 10 * mag;
    const out = []; for (let v = 0; v <= max + step * 0.999; v += step) out.push(v);
    return out;
  }
  function renderDailyTable(buckets, segs, weekly) {
    const rows = buckets.filter((bk) => bk.vals.some((v) => v > 0)).reverse();
    $('daily-table').innerHTML = rows.length ? `<table><thead><tr><th>${weekly ? 'Week of' : 'Date'}</th>${segs.map((s) => `<th class="r">${s.label}</th>`).join('')}<th class="r">Total</th><th class="r">Requests</th></tr></thead><tbody>` +
      rows.map((bk) => `<tr><td>${bk.key}</td>${bk.vals.map((v) => `<td class="r">${fmtMetric(v)}</td>`).join('')}<td class="r">${fmtMetric(bk.vals.reduce((a, c) => a + c, 0))}</td><td class="r">${fmtInt.format(bk.req)}</td></tr>`).join('') +
      '</tbody></table>' : '<div class="empty">No usage in this range.</div>';
  }

  // ---------- breakdown tables ----------
  function groupBy(rows, col) {
    const g = new Map();
    for (const r of rows) {
      const k = r[col]; let e = g.get(k);
      if (!e) { e = { k, req: 0, tok: 0, cost: 0, cr: 0, ctx: 0, out: 0 }; g.set(k, e); }
      e.req += r[C.req]; e.tok += tokTotal(r); e.cost += r[C.cost]; e.out += r[C.output];
      e.cr += r[C.cacheRead]; e.ctx += r[C.input] + r[C.cw5] + r[C.cw1] + r[C.cacheRead];
    }
    return [...g.values()].sort((a, b) => b.cost - a.cost || b.tok - a.tok);
  }
  function breakdownTable(groups, nameOf, opts = {}) {
    if (!groups.length) return '<div class="empty">No usage in this range.</div>';
    const totalCost = groups.reduce((a, g) => a + g.cost, 0) || 1;
    return `<table><thead><tr><th>${opts.label}</th><th class="r">Requests</th><th class="r">Tokens</th><th class="r">Cache hit</th><th>Est. cost</th></tr></thead><tbody>` +
      groups.map((g) => `<tr class="${opts.click ? 'click' : ''}${opts.active === g.k ? ' active' : ''}" data-k="${g.k}" ${opts.click ? 'tabindex="0"' : ''}>
        <td title="${esc(opts.title ? opts.title(g.k) : '')}">${esc(nameOf(g.k))}</td><td class="r">${fmtInt.format(g.req)}</td><td class="r">${fmtTok(g.tok)}</td>
        <td class="r">${fmtPct(g.ctx ? g.cr / g.ctx : NaN)}</td>
        <td><span class="share" style="width:${Math.round((g.cost / totalCost) * 90)}px"></span>${fmtUSD(g.cost)} <span class="muted">${fmtPct(g.cost / totalCost)}</span></td></tr>`).join('') +
      '</tbody></table>';
  }
  function renderBreakdowns(rows) {
    const pEl = $('projects');
    pEl.innerHTML = breakdownTable(groupBy(rows, C.p), (k) => D.projects[k].name, { label: 'Project', click: true, active: state.project === 'all' ? null : +state.project, title: (k) => D.projects[k].key });
    const pick = (ev) => {
      const tr = ev.target.closest('tr.click'); if (!tr) return;
      if (ev.type === 'keydown' && ev.key !== 'Enter' && ev.key !== ' ') return;
      ev.preventDefault();
      state.project = state.project === tr.dataset.k ? 'all' : tr.dataset.k; state.day = null; save(); render();
    };
    pEl.onclick = pick; pEl.onkeydown = pick;
    $('models').innerHTML = breakdownTable(groupBy(rows, C.m), (k) => D.models[k].label + (D.models[k].estimated ? ' *' : ''), { label: 'Model', title: (k) => D.models[k].id });
    $('devices-card').hidden = D.devices.length < 2;
    if (D.devices.length > 1) $('devices').innerHTML = breakdownTable(groupBy(rows, C.dev), (k) => D.devices[k], { label: 'Device' });
  }

  function renderSessions(b) {
    const lo = state.day || b.start; const hi = state.day || b.end;
    const list = D.sessions.filter((s) => s.date >= lo && s.date <= hi && passDims(s.p, s.m, 0, s.dev))
      .sort((a, c) => c.cost - a.cost).slice(0, 15);
    $('sessions-title').textContent = state.day ? `Sessions started ${prettyDay(state.day)}` : 'Most expensive sessions';
    $('sessions').innerHTML = list.length ? `<table><thead><tr><th>Started</th><th>First prompt</th><th>Project</th><th class="r">Requests</th><th class="r">Peak context</th><th class="r">Avg context</th><th class="r">Subagents</th><th class="r">Est. cost</th></tr></thead><tbody>` +
      list.map((s) => `<tr><td>${s.date}</td><td class="wrap" title="${esc(s.id)}">${esc(s.title || '(no prompt text)')}</td><td>${esc(D.projects[s.p].name)}</td>
        <td class="r">${fmtInt.format(s.req)}</td><td class="r">${fmtTok(s.maxCtx)}</td><td class="r">${fmtTok(s.avgCtx)}</td><td class="r">${s.cost ? fmtPct(s.subCost / s.cost) : '–'}</td><td class="r">${fmtUSD(s.cost)}</td></tr>`).join('') +
      '</tbody></table>' : '<div class="empty">No sessions in this range.</div>';
  }

  function toolGroups(b) {
    const lo = state.day || b.start; const hi = state.day || b.end;
    const g = new Map();
    for (const t of D.tools) {
      if (t[0] < lo || t[0] > hi) continue;
      if (state.project !== 'all' && t[1] !== +state.project) continue;
      if (state.device !== 'all' && t[3] !== +state.device) continue;
      const e = g.get(t[2]) || { k: t[2], calls: 0, chars: 0 };
      e.calls += t[4]; e.chars += t[5]; g.set(t[2], e);
    }
    return [...g.values()].sort((a, c) => c.chars - a.chars);
  }
  function renderTools(groups) {
    const total = groups.reduce((a, g) => a + g.chars, 0) || 1;
    $('tools').innerHTML = groups.length ? `<table><thead><tr><th>Tool</th><th class="r">Calls</th><th class="r">≈ Tokens returned</th><th class="r">≈ Tokens / call</th><th>Share</th></tr></thead><tbody>` +
      groups.slice(0, 12).map((g) => `<tr><td>${esc(D.toolNames[g.k])}</td><td class="r">${fmtInt.format(g.calls)}</td><td class="r">${fmtTok(g.chars / 4)}</td><td class="r">${fmtTok(g.chars / 4 / g.calls)}</td>
        <td><span class="share" style="width:${Math.round((g.chars / total) * 90)}px;background:var(--s2)"></span>${fmtPct(g.chars / total)}</td></tr>`).join('') +
      '</tbody></table><p class="hint">Token counts are estimated from characters (≈4 per token). Model filter does not apply to this table.</p>' : '<div class="empty">No tool calls in this range.</div>';
  }

  // ---------- insights ----------
  function priceEntry(label) { return D.pricing.find((p) => p.label === label); }
  function repriceAt(rows, p) {
    return sum(rows, (r) => (r[C.input] * p.input + r[C.cw5] * p.input * 1.25 + r[C.cw1] * p.input * 2 + r[C.cacheRead] * p.cacheRead + r[C.output] * p.output) / 1e6);
  }
  function renderInsights(rows, b, tools) {
    const out = [];
    const cost = sum(rows, (r) => r[C.cost]);
    if (!rows.length || cost <= 0) { $('insights').innerHTML = '<div class="empty">No usage in this range.</div>'; return; }
    const pct = (x) => fmtPct(x / cost);

    // 1. Large contexts.
    const bigCost = sum(rows, (r) => r[C.bigCost]); const bigReq = sum(rows, (r) => r[C.bigReq]);
    const req = sum(rows, (r) => r[C.req]);
    if (bigCost / cost > 0.15) {
      out.push({ sev: bigCost / cost > 0.4 ? 'high' : 'med', save: bigCost * 0.4,
        title: 'Long conversations are re-reading huge contexts',
        body: `<p>${fmtInt.format(bigReq)} of ${fmtInt.format(req)} requests (${fmtPct(bigReq / req)}) sent more than ${fmtTok(D.bigContext)} tokens of context, and they account for <b>${fmtUSD(bigCost)}</b> (${pct(bigCost)}) of spend. Every turn re-sends the whole conversation, so cost per turn grows as a session gets longer.</p>
          <ul><li>Run <code>/clear</code> when you switch to an unrelated task instead of continuing the same session.</li>
          <li>Run <code>/compact</code> at natural breakpoints (after a feature lands) so later turns start from a summary.</li>
          <li>Hand broad searches to a subagent so only its summary lands in the main context.</li></ul>
          <p class="save">Potential: ~${fmtUSD(bigCost * 0.4)} if those turns ran at roughly 60% of their context (rough estimate).</p>` });
    }

    // 2. Model mix.
    const sonnet = priceEntry('Sonnet 5.6');
    const pricey = (mi) => /opus|fable|mythos/i.test(D.models[mi].id);
    const subRows = rows.filter((r) => r[C.sc] && pricey(r[C.m]));
    const mainPricey = rows.filter((r) => !r[C.sc] && pricey(r[C.m]));
    if (sonnet) {
      const subCost = sum(subRows, (r) => r[C.cost]);
      const subSave = subCost - repriceAt(subRows, sonnet);
      if (subSave > cost * 0.03) {
        out.push({ sev: subSave / cost > 0.15 ? 'med' : 'low', save: subSave,
          title: 'Subagents run on a top-tier model',
          body: `<p>Subagent work on Opus/Fable models cost <b>${fmtUSD(subCost)}</b> (${pct(subCost)}). Exploration, search and summarizing subagents rarely need the top model.</p>
            <ul><li>Set <code>model: sonnet</code> (or <code>haiku</code>) in the frontmatter of custom agents in <code>.claude/agents/</code>.</li></ul>
            <p class="save">Potential: ~${fmtUSD(subSave)} at Sonnet 5.6 list prices.</p>` });
      }
      const mainCost = sum(mainPricey, (r) => r[C.cost]);
      const mainSave = mainCost - repriceAt(mainPricey, sonnet);
      if (mainSave > cost * 0.1) {
        out.push({ sev: 'low', save: mainSave * 0.3,
          title: 'Most work runs on the most expensive model tier',
          body: `<p>${pct(mainCost)} of spend (<b>${fmtUSD(mainCost)}</b>) is main-thread work on Opus/Fable. Running everything on Sonnet 5.6 would have cost ${fmtUSD(mainCost - mainSave)} — an upper bound, since hard tasks may need more turns on a smaller model.</p>
            <ul><li>Switch with <code>/model</code> for routine edits, renames, test fixes and docs; keep the top model for design and tricky debugging.</li></ul>
            <p class="save">Potential: ~${fmtUSD(mainSave * 0.3)} if about a third of that work moved to Sonnet.</p>` });
      }
    }

    // 3. Cache writes (re-caching).
    const cwCost = sum(rows, (r) => r[C.cCw]);
    const cw1 = sum(rows, (r) => r[C.cw1]); const cwAll = sum(rows, (r) => r[C.cw5] + r[C.cw1]);
    if (cwCost / cost > 0.25) {
      out.push({ sev: cwCost / cost > 0.45 ? 'med' : 'low', save: cwCost * 0.3,
        title: 'Context keeps getting re-cached',
        body: `<p>Cache writes cost <b>${fmtUSD(cwCost)}</b> (${pct(cwCost)}). Writes cost ${cw1 / cwAll > 0.5 ? '2×' : '1.25×'} the input price; reads cost a small fraction of it. Heavy writes mean the cached prefix is being rebuilt — typically after an idle gap longer than the cache lifetime, a model switch mid-session, or edits to <code>CLAUDE.md</code>, MCP servers or settings mid-session.</p>
          <ul><li>Avoid resuming long, stale sessions — start fresh with a short summary instead.</li>
          <li>Avoid switching <code>/model</code> back and forth inside one long session.</li>
          <li>Settle <code>CLAUDE.md</code> and MCP config before long sessions rather than during them.</li></ul>
          <p class="save">Potential: ~${fmtUSD(cwCost * 0.3)} if a third of the re-caching is avoidable (rough estimate).</p>` });
    }

    // 4. Tool output volume.
    const totalChars = tools.reduce((a, g) => a + g.chars, 0);
    if (totalChars > 0) {
      const top = tools.slice(0, 3);
      const tips = { Read: 'Ask for specific line ranges or functions instead of whole large files.', Bash: 'Trim command output (<code>| tail -50</code>, <code>--quiet</code>, narrower test runs).', Grep: 'Use narrower patterns or file globs; prefer listing files before printing matches.', WebFetch: 'Ask for a specific section instead of whole pages.', Glob: 'Scope globs to a folder.' };
      const lines = top.map((g) => { const n = D.toolNames[g.k]; return `<li><b>${esc(n)}</b>: ≈${fmtTok(g.chars / 4)} tokens over ${fmtInt.format(g.calls)} calls (${fmtPct(g.chars / totalChars)}). ${tips[n] || (n.startsWith('mcp__') ? 'Check whether this MCP server returns more than you need.' : '')}</li>`; }).join('');
      out.push({ sev: 'info', save: 0,
        title: 'Biggest sources of tool output in context',
        body: `<p>Tool results stay in the conversation and are re-read (from cache) on every later turn, so large outputs early in a session keep costing.</p><ul>${lines}</ul>` });
    }

    // 5. Thinking share.
    const outTok = sum(rows, (r) => r[C.output]); const think = sum(rows, (r) => r[C.thinking]);
    const outCost = sum(rows, (r) => r[C.cOut]);
    if (think > 0 && think / outTok > 0.5 && outCost / cost > 0.15) {
      const save = outCost * (think / outTok) * 0.3;
      out.push({ sev: 'low', save,
        title: 'Thinking is most of the output',
        body: `<p>${fmtPct(think / outTok)} of output tokens were thinking; output costs <b>${fmtUSD(outCost)}</b> (${pct(outCost)}).</p>
          <ul><li>Lower the effort level for routine tasks (Claude Code's model/effort setting) and raise it only for hard problems.</li></ul>
          <p class="save">Potential: ~${fmtUSD(save)} if routine turns thought ~30% less (rough estimate).</p>` });
    }

    // 6. Fast mode.
    const fastCost = sum(rows, (r) => r[C.fastCost]);
    if (fastCost > 0) {
      out.push({ sev: fastCost / cost > 0.2 ? 'med' : 'low', save: fastCost / 2,
        title: 'Fast mode doubles the price',
        body: `<p>Fast-mode requests cost <b>${fmtUSD(fastCost)}</b> (${pct(fastCost)}); at standard speed they would have cost ${fmtUSD(fastCost / 2)}.</p>
          <ul><li>Use <code>/fast</code> only when you are actively waiting on output.</li></ul>
          <p class="save">Potential: ~${fmtUSD(fastCost / 2)}.</p>` });
    }

    // 7. Healthy signals.
    const ctxIn = sum(rows, (r) => r[C.input] + r[C.cw5] + r[C.cw1] + r[C.cacheRead]);
    const hit = ctxIn ? sum(rows, (r) => r[C.cacheRead]) / ctxIn : 0;
    if (hit >= 0.85) out.push({ sev: 'ok', save: 0, title: `Cache hit rate is healthy (${fmtPct(hit)})`, body: '<p>Most prompt tokens are served from cache at a fraction of the input price. Keep sessions continuous to keep it that way.</p>' });

    const sevRank = { high: 0, med: 1, low: 2, info: 3, ok: 4 };
    out.sort((a, c) => sevRank[a.sev] - sevRank[c.sev] || c.save - a.save);
    const sevLabel = { high: '● High impact', med: '▲ Medium impact', low: '◆ Low impact', info: 'ℹ Info', ok: '✓ Good' };
    $('insights').innerHTML = out.map((i) => `<article class="insight" data-sev="${i.sev}"><div class="sev">${sevLabel[i.sev]}</div><h3>${i.title}</h3>${i.body}</article>`).join('') ||
      '<div class="empty">Nothing stands out for this selection.</div>';
  }

  // ---------- footer ----------
  function renderFooter() {
    const s = D.source;
    const updated = new Date(D.generatedAt);
    $('source-line').textContent = `${fmtInt.format(s.requests)} API requests · ${D.range.min || '–'} to ${D.range.max || '–'} · ${D.devices.length} device${D.devices.length === 1 ? '' : 's'} · updated ${updated.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` +
      (D.refreshSeconds && !STATIC ? ` · auto-refresh every ${fmtEvery(D.refreshSeconds)}` : '');
    const dev = (s.devices || []).map((d) => `${esc(d.name)} (${fmtInt.format(d.requests)} requests, snapshot ${esc((d.generatedAt || '').slice(0, 16).replace('T', ' '))})`).join(', ');
    const est = D.models.filter((m) => m.estimated).map((m) => m.id);
    const unp = D.models.filter((m) => !m.priced).map((m) => m.id);
    const where = s.device
      ? `Read from ${esc((s.roots || []).join(', ') || 'no log folders found')} on <b>${esc(s.device)}</b> (${fmtInt.format(s.files || 0)} transcript files)${s.syncDir ? `, merged via sync folder ${esc(s.syncDir)}: ${dev}` : '. Only this machine\'s sessions are included — use <code>--sync-dir</code> to merge other devices.'}`
      : `Snapshots from ${esc(s.syncDir)}: ${dev || 'none found yet'}`;
    $('footer').innerHTML = `<p>${where}</p>
      <p>Cost is the equivalent Anthropic API list price (prices as of ${esc(D.pricingAsOf)}; cache writes at 1.25× input for 5-minute and 2× for 1-hour TTL). It is not what a Pro/Max subscription charges.${est.length ? ` * Priced by model family: ${esc(est.join(', '))}.` : ''}${unp.length ? ` Not priced: ${esc(unp.join(', '))}.` : ''}</p>
      <p>Generated ${esc(D.generatedAt.slice(0, 16).replace('T', ' '))} UTC${STATIC ? ' (static export)' : ''}.</p>`;
  }

  // ---------- main ----------
  function render() {
    if (!D) return;
    renderedDay = dayStr(new Date());
    syncControls();
    const b = rangeBounds();
    const rows = filteredRows(b);
    renderKpis(rows, b);
    renderHeatmap(rows, b);
    renderBars(rows, b);
    const tg = toolGroups(b);
    renderInsights(rows, b, toolGroups({ start: b.start, end: b.end }));
    renderBreakdowns(rows);
    renderSessions(b);
    renderTools(tg);
    renderFooter();
  }

  async function load(refresh) {
    if (STATIC) { D = window.__DATA__; }
    else {
      $('refresh').disabled = true; $('refresh').textContent = 'Reading logs…';
      try {
        const res = await fetch('/api/data' + (refresh ? '?refresh=1' : ''));
        if (!res.ok) throw new Error(await res.text());
        D = await res.json();
      } catch (e) {
        $('source-line').textContent = 'Could not load data: ' + e.message;
        return;
      } finally { $('refresh').disabled = false; $('refresh').textContent = 'Refresh'; }
    }
    C = Object.fromEntries(D.cols.map((c, i) => [c, i]));
    render();
    startAutoRefresh();
  }

  // When the server runs with --refresh, it reloads on its own schedule; the page
  // checks the cheap /api/meta endpoint and re-fetches only when the data changed.
  let pollTimer = null;
  function startAutoRefresh() {
    if (STATIC || pollTimer || !D.refreshSeconds) return;
    const every = Math.min(D.refreshSeconds, 60) * 1000;
    pollTimer = setInterval(async () => {
      if (document.hidden) return;
      try {
        const meta = await (await fetch('/api/meta')).json();
        if (meta.generatedAt !== D.generatedAt) load(false);
      } catch { /* server unreachable; try again next tick */ }
    }, every);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) fetch('/api/meta').then((r) => r.json()).then((m) => { if (m.generatedAt !== D.generatedAt) load(false); }).catch(() => {}); });
  }
  function fmtEvery(sec) { return sec % 3600 === 0 ? `${sec / 3600}h` : sec % 60 === 0 ? `${sec / 60} min` : `${sec}s`; }

  // "Today" is fixed when the page renders. Without this check, a tab left open past
  // midnight would show no cell for the new day until new data happened to arrive.
  let renderedDay = dayStr(new Date());
  setInterval(() => { const t = dayStr(new Date()); if (t !== renderedDay && D) { renderedDay = t; render(); } }, 60e3);

  setupControls();
  let rt; window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(render, 150); });
  load(false);
})();
