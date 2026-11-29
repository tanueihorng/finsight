// The FX-gap rule end to end: a real server whose book holds cash in a currency
// the fake market has no rate for (KRW). Theses, Event Radar and the digest must
// report no weight and name the currency; with the cash gone, weights come back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, setup, json } from './serverproc.ts';

test('/api/theses, /api/radar and /api/digest show no weights while a held currency has no rate', async (t) => {
  const s = await startServer(); t.after(() => s.stop());
  const c = await setup(s);
  for (const [symbol, quantity] of [['NVDA', 10], ['MSFT', 10]] as const) {
    const r = await s.req('POST', '/api/portfolio/buy?base=USD', json(c, { symbol, quantity, price: 100 }));
    assert.equal(r.status, 200, r.text);
  }
  const saved = await s.req('POST', '/api/theses/save?base=USD', json(c, { thesis: { symbol: 'NVDA', role: 'core', mechanism: 'm', triggers: [{ text: 't' }], maxWeightPct: 20 } }));
  assert.equal(saved.status, 200, saved.text);
  // KRW 1,000,000 is about USD 720, but with no rate it would count as USD 1,000,000
  // and make NVDA (about 25% of the real book) look like 0.2%.
  assert.equal((await s.req('POST', '/api/cash?base=USD', json(c, { ccy: 'KRW', amount: 1_000_000 }))).status, 200);
  assert.deepEqual((await s.req('GET', '/api/portfolio?base=USD', json(c))).json.fxMissing, ['KRW']);

  const th = (await s.req('GET', '/api/theses?base=USD', json(c))).json;
  assert.deepEqual(th.rows.map((r: { symbol: string; weightPct: number | null; overMaxWeight: boolean }) => [r.symbol, r.weightPct, r.overMaxWeight]).sort(),
    [['MSFT', null, false], ['NVDA', null, false]]);
  assert.deepEqual(th.notes, ['No exchange rate for KRW to USD, so weights and max-weight checks are not shown until it is available.']);
  const rd = (await s.req('GET', '/api/radar?base=USD', json(c))).json;
  assert.ok(rd.notes.some((n: string) => /No exchange rate for KRW to USD/.test(n)), rd.notes.join(' | '));
  assert.ok(rd.items.every((x: { weightPct: number | null; prompts: string[] }) => x.weightPct == null && !x.prompts.some((p) => /max weight/.test(p))));
  const dg = (await s.req('GET', '/api/digest?base=USD', json(c))).json;
  assert.match(dg.markdown, /No exchange rate for KRW to USD, so holding weights, guardrail readings and max-weight checks are left out/);
  const gr = (await s.req('GET', '/api/guardrails?base=USD', json(c))).json;
  assert.ok(gr.notes.some((n: string) => /KRW/.test(n)), gr.notes.join(' | '));

  // Without the KRW cash every rate is there: weights and the max-weight check return.
  assert.equal((await s.req('POST', '/api/cash?base=USD', json(c, { ccy: 'KRW', amount: 0 }))).status, 200);
  const ok = (await s.req('GET', '/api/theses?base=USD', json(c))).json;
  const nvda = ok.rows.find((r: { symbol: string }) => r.symbol === 'NVDA');
  assert.ok(nvda.weightPct > 20, String(nvda.weightPct)); // fake NVDA 182.4 vs MSFT 468.2: about 28%
  assert.equal(nvda.overMaxWeight, true);
  assert.deepEqual(ok.notes, []);
  assert.doesNotMatch((await s.req('GET', '/api/digest?base=USD', json(c))).json.markdown, /exchange rate/);
});
