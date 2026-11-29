// While a held currency has no exchange rate to base, its amount is counted
// one-for-one (JPY 10,000 as USD 10,000), so every weight is of a wrong total.
// Theses, Event Radar and the digest must then show no weight and no max-weight
// alert, and say which currency is missing, as guardrails do (AUDITFIX-003).
import './helpers.ts'; // isolated data dir before lib/ loads
import test from 'node:test';
import assert from 'node:assert/strict';
import { report, type Holding } from '../lib/theses.ts';
import { radar, type RadarInput } from '../lib/radar.ts';
import { compose, type DigestInput } from '../lib/digest.ts';
import { evaluate, cleanLimit } from '../lib/guardrails.ts';
import type { Thesis } from '../shared/theses.ts';

const NOW = Date.UTC(2026, 10, 7, 4), DAY = 864e5;
const USD_PER_JPY = 1 / 151.2;
const thesis = (symbol: string, maxWeightPct: number): Thesis => ({ symbol, role: 'core', mechanism: 'm', triggers: [{ text: 't', kind: 'business', urgent: false }],
  maxWeightPct, reviewEveryDays: 90, nextReview: '2027-01-01', checks: [], createdAt: 1, updatedAt: 1 });
// Weights as server.ts computes them: % of net worth, where the JPY amount went in unconverted.
const weigh = (rows: { symbol: string; value: number; currency: string }[], cash: number): Holding[] => {
  const nw = rows.reduce((s, r) => s + r.value, 0) + cash;
  return rows.map((r) => ({ symbol: r.symbol, weight: (r.value / nw) * 100, last: 1, currency: r.currency }));
};
const gap = { base: 'USD', missing: ['JPY'] };

// XJP is worth JPY 10,000 (about USD 66), counted as USD 10,000: 91% of the book instead of about 6%.
const falseAlert = weigh([{ symbol: 'XJP', value: 10_000, currency: 'JPY' }, { symbol: 'AAA', value: 1_000, currency: 'USD' }], 0);
// AAA is USD 600 beside JPY 100,000 of cash (about USD 661): 0.6% of the book instead of about 48%.
const hiddenAlert = weigh([{ symbol: 'AAA', value: 600, currency: 'USD' }], 100_000);

test('theses: a missing rate no longer raises a false max-weight alert', () => {
  assert.ok((10_000 * USD_PER_JPY) / (10_000 * USD_PER_JPY + 1_000) * 100 < 20, 'XJP is really under its 20% max');
  const before = report(falseAlert, [thesis('XJP', 20)], NOW);
  assert.equal(before.rows.find((r) => r.symbol === 'XJP')!.overMaxWeight, true, 'without the gap the partial total raises the alert');
  const r = report(falseAlert, [thesis('XJP', 20)], NOW, gap);
  assert.deepEqual(r.rows.map((x) => [x.symbol, x.weightPct, x.overMaxWeight]), [['XJP', null, false], ['AAA', null, false]]);
  assert.deepEqual(r.notes, ['No exchange rate for JPY to USD, so weights and max-weight checks are not shown until it is available.']);
});

test('theses: a missing rate no longer hides a real max-weight breach behind a small weight', () => {
  assert.ok(600 / (600 + 100_000 * USD_PER_JPY) * 100 > 30, 'AAA is really over its 30% max');
  const before = report(hiddenAlert, [thesis('AAA', 30)], NOW).rows[0]!;
  assert.deepEqual([before.weightPct, before.overMaxWeight], [0.6, false], 'without the gap a reassuring 0.6% is shown');
  const r = report(hiddenAlert, [thesis('AAA', 30)], NOW, gap);
  assert.deepEqual([r.rows[0]!.weightPct, r.rows[0]!.overMaxWeight], [null, false]);
  assert.match(r.notes.join(' '), /No exchange rate for JPY to USD/);
});

test('theses: every rate available keeps weights and alerts, with no note', () => {
  const r = report(falseAlert, [thesis('XJP', 20)], NOW, { base: 'USD', missing: [] });
  assert.equal(r.rows.find((x) => x.symbol === 'XJP')!.overMaxWeight, true);
  assert.deepEqual(r.notes, []);
});

const radarInput = (holdings: Holding[], theses: Thesis[], fx?: typeof gap): RadarInput => {
  const guard = evaluate({ base: 'USD', positions: holdings.map((h) => ({ symbol: h.symbol, currency: h.currency, marketValue: h.weight })), cash: [], accounts: [] },
    [cleanLimit({ kind: 'positionMax', pct: 25, status: 'accepted' })]).checks;
  return { now: NOW, horizonDays: 30, eventsOk: true, fomc: [],
    events: holdings.map((h) => ({ symbol: h.symbol, kind: 'EX-DIV' as const, t: NOW + 2 * DAY, estimated: false, amount: null, held: true })),
    weights: Object.fromEntries(holdings.map((h) => [h.symbol, h.weight])),
    // Rows built without the gap, as an older caller would: Radar must still not use them.
    theses: report(holdings, theses, NOW).rows, guardrails: guard, ...(fx ? { fx } : {}) };
};

test('radar: a missing rate shows no weight and raises no max-weight or guardrail prompt', () => {
  const before = radar(radarInput(falseAlert, [thesis('XJP', 20)]));
  const xjp = before.items.find((x) => x.symbol === 'XJP')!;
  assert.deepEqual([xjp.level, xjp.prompts], ['review', ['Above your intended max weight (20%).', 'Guardrail Largest single holding: breach.']]);
  const r = radar(radarInput(falseAlert, [thesis('XJP', 20)], gap));
  assert.deepEqual(r.items.map((x) => [x.symbol, x.weightPct, x.level, x.prompts]), [['XJP', null, 'info', []], ['AAA', null, 'info', []]]);
  assert.ok(r.notes.includes('No exchange rate for JPY to USD, so weights, max-weight and guardrail prompts are left out until it is available.'), r.notes.join(' | '));
  assert.equal(r.counts.review, 0);
});

const empty: DigestInput = { now: NOW, base: 'USD', week: null, guardrails: null, theses: null, decisions: null, radar: null, costReview: null };

test('digest: a missing rate is stated up front and no limit reads as all clear', () => {
  const g = evaluate({ base: 'USD', positions: [{ symbol: 'AAA', currency: 'USD', marketValue: 600 }], cash: [{ ccy: 'JPY', base: 100_000 }], accounts: [], fxMissing: ['JPY'] },
    [cleanLimit({ kind: 'positionMax', pct: 30, status: 'accepted' })]);
  const th = report(hiddenAlert, [thesis('AAA', 30)], NOW, gap);
  const rd = radar(radarInput(hiddenAlert, [thesis('AAA', 30)], gap));
  const d = compose({ ...empty, guardrails: g, theses: th, radar: rd, fx: gap });
  assert.match(d.markdown, /^> \*\*No exchange rate for JPY to USD, so holding weights, guardrail readings and max-weight checks are left out until it is available\.\*\*$/m);
  assert.match(d.markdown, /- 1 limit could not be checked \(no data\)\./);
  assert.doesNotMatch(d.markdown, /No limits set yet|No breaches or near readings/);
  assert.doesNotMatch(d.markdown, /max weight/i);
  // The same digest with every rate present has no warning line.
  assert.doesNotMatch(compose({ ...empty, fx: { base: 'USD', missing: [] } }).markdown, /exchange rate/);
});
