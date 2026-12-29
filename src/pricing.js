'use strict';
// Equivalent Anthropic first-party API list prices, USD per million tokens.
// cacheRead is listed per model (it is not a fixed fraction on newer models).
// Cache writes are derived: 5-minute TTL = 1.25x input, 1-hour TTL = 2x input.
// Source: https://platform.claude.com/docs/en/about-claude/pricing
// Edit this table if prices change; `asOf` is shown in the dashboard.
const PRICING_AS_OF = '2026-12';

// Ordered: first matching pattern wins. Patterns run against a normalized id.
// The bare `-5` patterns accept a date suffix but not a point release, so an unlisted
// one (say, 5.7) uses FAMILY_FALLBACK and is marked as estimated, not billed as 5.
const MODELS = [
  { re: /^claude-(fable|mythos)-5-2/, label: 'Fable 5.2', input: 8, output: 40, cacheRead: 0.2 },
  { re: /^claude-(fable|mythos)-5-1/, label: 'Fable 5.1', input: 10, output: 50, cacheRead: 0.25 },
  { re: /^claude-(fable|mythos)-5(?!-\d(?!\d))/, label: 'Fable 5', input: 10, output: 50, cacheRead: 1.0 },
  { re: /^claude-opus-5-6/, label: 'Opus 5.6', input: 4, output: 20, cacheRead: 0.2 },
  { re: /^claude-opus-5-5/, label: 'Opus 5.5', input: 4, output: 20, cacheRead: 0.2 },
  { re: /^claude-opus-5(?!-\d(?!\d))/, label: 'Opus 5', input: 5, output: 25, cacheRead: 0.5 },
  { re: /^claude-opus-4-(8|7|6|5)/, label: 'Opus 4.5–4.8', input: 5, output: 25, cacheRead: 0.5 },
  { re: /^claude-opus-4/, label: 'Opus 4/4.1', input: 15, output: 75, cacheRead: 1.5 },
  { re: /^claude-3-opus/, label: 'Opus 3', input: 15, output: 75, cacheRead: 1.5 },
  { re: /^claude-sonnet-5-6/, label: 'Sonnet 5.6', input: 2, output: 10, cacheRead: 0.1 },
  { re: /^claude-sonnet-5-5/, label: 'Sonnet 5.5', input: 2, output: 10, cacheRead: 0.1 },
  { re: /^claude-sonnet-5(?!-\d(?!\d))/, label: 'Sonnet 5', input: 2, output: 10, cacheRead: 0.2 },
  { re: /^claude-sonnet-4/, label: 'Sonnet 4.x', input: 3, output: 15, cacheRead: 0.3 },
  { re: /^claude-3-[57]-sonnet/, label: 'Sonnet 3.x', input: 3, output: 15, cacheRead: 0.3 },
  // Haiku 5.5: prompts over 100K tokens bill at the higher tier.
  { re: /^claude-haiku-5-5/, label: 'Haiku 5.5', input: 0.1, output: 0.5, cacheRead: 0.01,
    longContext: { over: 100000, input: 0.5, output: 2.5, cacheRead: 0.05 } },
  { re: /^claude-haiku-4/, label: 'Haiku 4.5', input: 1, output: 5, cacheRead: 0.1 },
  { re: /^claude-3-5-haiku/, label: 'Haiku 3.5', input: 0.8, output: 4, cacheRead: 0.08 },
  { re: /^claude-3-haiku/, label: 'Haiku 3', input: 0.25, output: 1.25, cacheRead: 0.03 },
];

// Unknown future ids fall back to the newest price in their family.
const FAMILY_FALLBACK = [
  { re: /fable|mythos/, id: 'claude-fable-5-2' },
  { re: /opus/, id: 'claude-opus-5-6' },
  { re: /sonnet/, id: 'claude-sonnet-5-6' },
  { re: /haiku/, id: 'claude-haiku-5-5' },
];

const WEB_SEARCH_PER_REQUEST = 0.01; // $10 per 1,000 searches
const FAST_MODE_MULTIPLIER = 2;

function normalizeModel(model) {
  return String(model || '')
    .toLowerCase()
    .replace(/^(global\.|us\.|eu\.|apac\.)?anthropic\./, '')
    .replace(/\[.*?\]$/, '')
    .replace(/@.*$/, '')
    .replace(/-v\d+(:\d+)?$/, '');
}

const cache = new Map();
function priceFor(model) {
  if (cache.has(model)) return cache.get(model);
  const id = normalizeModel(model);
  let hit = MODELS.find((m) => m.re.test(id));
  let estimated = false;
  if (!hit) {
    const fb = FAMILY_FALLBACK.find((f) => f.re.test(id));
    if (fb) { hit = MODELS.find((m) => m.re.test(fb.id)); estimated = true; }
  }
  const out = hit ? { ...hit, estimated } : null;
  cache.set(model, out);
  return out;
}

/**
 * Cost in USD of one API request, total and split by token type.
 * u: { input, cacheWrite5m, cacheWrite1h, cacheRead, output, webSearches, fast }
 */
function requestCost(model, u) {
  const p = priceFor(model);
  const zero = { cost: 0, parts: { input: 0, cacheWrite: 0, cacheRead: 0, output: 0, web: 0 } };
  if (!p) return { ...zero, priced: false };
  const ctx = u.input + u.cacheWrite5m + u.cacheWrite1h + u.cacheRead;
  const r = p.longContext && ctx > p.longContext.over ? { ...p, ...p.longContext } : p;
  const k = (u.fast ? FAST_MODE_MULTIPLIER : 1) / 1e6;
  const parts = {
    input: u.input * r.input * k,
    cacheWrite: (u.cacheWrite5m * 1.25 + u.cacheWrite1h * 2) * r.input * k,
    cacheRead: u.cacheRead * r.cacheRead * k,
    output: u.output * r.output * k,
    web: (u.webSearches || 0) * WEB_SEARCH_PER_REQUEST,
  };
  const cost = parts.input + parts.cacheWrite + parts.cacheRead + parts.output + parts.web;
  return { cost, parts, priced: true, estimated: p.estimated };
}

// Plain table for the browser (used to price "what if" scenarios).
function pricingTable() {
  return MODELS.map((m) => ({ label: m.label, pattern: m.re.source, input: m.input, output: m.output, cacheRead: m.cacheRead }));
}

module.exports = { PRICING_AS_OF, priceFor, requestCost, normalizeModel, pricingTable, WEB_SEARCH_PER_REQUEST };
