import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { reconcileStatement } from '../lib/reconciliation.ts';
import { extractFiling, filingMetrics } from '../lib/filing-evidence.ts';
import { startServer, setup, json } from './serverproc.ts';
import { CUTOFF, EXECUTED, EXECUTED_RECORD, WAIT, WAIT_RECORD, statement } from './fixtures/review-workflows.ts';
import type { StoredAccount } from '../lib/model.ts';

function account(): StoredAccount {
  return { name: 'Test Broker', id: 'main', cash: { USD: 500, SGD: 100 }, dividends: [], transactions: [],
    positions: [{ symbol: 'AAPL', currency: 'USD', lots: [{ q: 10, px: 100, fxUsd: 1, t: null }], quantity: 10, avgCost: 100 }] };
}

test('IBKR closing quantity and native cash match without settled cash or converted totals', () => {
  const a = account(), before = structuredClone(a);
  const now = new Date('2025-07-01T04:00:00Z');
  const r = reconcileStatement(a, statement(), CUTOFF, true, now);
  assert.equal(r.status, 'compared');
  assert.deepEqual(r.positions.map((row) => [row.key, row.difference, row.status]), [['AAPL · USD', 0, 'match']]);
  assert.deepEqual(r.cash.map((row) => [row.key, row.broker, row.difference]), [['SGD', 100, 0], ['USD', 500, 0]]);
  assert.equal(r.positions[0]?.statementLine, 8);
  assert.deepEqual(reconcileStatement(a, statement(), CUTOFF, true, now), r);
  assert.deepEqual(a, before);
});

test('IBKR reports missing sides, differing quantities and distinct exchange listings', () => {
  const a = account();
  const csv = statement({ positionQuantity: '1e1', cash: '"1,234.56"',
    extraPositions: 'Open Positions,Data,Summary,Stocks,SGD,AAPL,2,1,50',
    extraInstruments: 'Financial Instrument Information,Data,Stocks,AAPL,Fictional,1,EXAMPLE,AAPL,SGX' });
  const ambiguous = reconcileStatement(a, csv, CUTOFF, true);
  assert.equal(ambiguous.status, 'partial');
  assert.equal(ambiguous.positions.length, 0);
  assert.equal(ambiguous.cash[1]?.broker, 1234.56);
  const clear = reconcileStatement(a, statement({ positionQuantity: '12', cash: '475',
    extraPositions: 'Open Positions,Data,Summary,Stocks,SGD,D05,200,1,50',
    extraInstruments: 'Financial Instrument Information,Data,Stocks,D05,Fictional,1,EXAMPLE,D05,SGX' }), CUTOFF, true);
  assert.deepEqual(clear.positions.map((row) => [row.key, row.difference, row.status]),
    [['AAPL · USD', -2, 'difference'], ['D05.SI · SGD', null, 'broker only']]);
  assert.equal(clear.cash[1]?.difference, 25);
});

test('IBKR refuses invalid dates and reports unavailable when the cutoff cannot be used', () => {
  const a = account();
  assert.throws(() => reconcileStatement(a, statement(), '2025-02-30', true), /Confirm the date/);
  assert.throws(() => reconcileStatement(a, statement(), CUTOFF, false), /Confirm the date/);
  assert.throws(() => reconcileStatement(a, statement().replace('June 30', 'June 31'), CUTOFF, true), /valid statement period/);
  assert.throws(() => reconcileStatement(a, statement().replace('U0000000', 'Consolidated'), CUTOFF, true), /individual IBKR/);
  assert.equal(reconcileStatement(a, statement(), '2025-06-29', true).status, 'unavailable');
  a.transactions.push({ id: 'later', type: 'BUY', symbol: 'AAPL', time: Date.parse('2025-07-01') });
  const later = reconcileStatement(a, statement(), CUTOFF, true);
  assert.equal(later.status, 'unavailable');
  assert.match(later.notes.join(' '), /later activity/);
});

test('malformed IBKR cells and missing cash avoid false matches', () => {
  const a = account();
  const bad = reconcileStatement(a, statement({ positionQuantity: '"1,2"', cash: 'invalid' }), CUTOFF, true);
  assert.equal(bad.status, 'partial');
  assert.equal(bad.positions.length, 0);
  assert.deepEqual(bad.cash.map((row) => row.key), ['SGD']);
  const missing = reconcileStatement(a, statement().replaceAll(/^Cash Report[^\n]*\n/gm, ''), CUTOFF, true);
  assert.equal(missing.status, 'partial');
  assert.deepEqual(missing.cash, []);
  const summary = reconcileStatement(a, statement().replace(/^Cash Report,Data,Ending Cash,USD.*\n/m, ''), CUTOFF, true);
  assert.equal(summary.status, 'partial');
  assert.deepEqual(summary.cash.map((row) => row.key), ['SGD']);
  assert.match(summary.notes.join(' '), /converted cash summary/);
});

test('IBKR cutoff catches activity on a later local or UTC day', () => {
  const tz = process.env.TZ;
  try {
    for (const [zone, time] of [['Asia/Singapore', '2025-06-30T23:00:00Z'], ['America/New_York', '2025-07-01T00:00:00Z']] as const) {
      process.env.TZ = zone;
      const a = account();
      a.positions[0]!.lots.push({ q: 5, px: 100, fxUsd: 1, t: Date.parse(time) });
      a.positions[0]!.quantity = 15;
      const r = reconcileStatement(a, statement(), CUTOFF, true, new Date('2025-07-05T00:00:00Z'));
      assert.equal(r.status, 'unavailable', zone);
      assert.match(r.notes.join(' '), /later activity/);
    }
  } finally { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz; }
});

test('IBKR base currency without a native row, and zero-balance rows, are not discrepancies', () => {
  const noSgd = statement().replace('Base Currency,USD', 'Base Currency,SGD').replace(/^Cash Report,Data,Ending Cash,SGD.*\n/m, '');
  const a = account();
  delete a.cash.SGD;
  const r = reconcileStatement(a, noSgd, CUTOFF, true);
  assert.equal(r.status, 'compared');
  assert.deepEqual(r.cash.map((row) => [row.key, row.status]), [['USD', 'match']]);
  const held = reconcileStatement(account(), noSgd, CUTOFF, true);
  assert.equal(held.status, 'partial');
  assert.match(held.notes.join(' '), /converted cash summary/);
  const zero = reconcileStatement(a, statement().replace('Ending Cash,SGD,100', 'Ending Cash,SGD,0'), CUTOFF, true);
  assert.equal(zero.status, 'compared');
  assert.deepEqual(zero.cash.map((row) => [row.key, row.finsight, row.status]), [['SGD', 0, 'match'], ['USD', 500, 'match']]);
});

test('EDGAR extracts only unambiguous discrete period facts from the selected accession', () => {
  const acc = '0000000001-25-000001', filed = '2025-07-30', end = '2025-06-30';
  const filing = extractFiling({ filings: { recent: { form: ['8-K', '10-Q'], accessionNumber: ['', acc],
    filingDate: ['', filed], reportDate: ['', end], primaryDocument: ['', 'sample-20250630.htm'] } } });
  const current = { accn: acc, form: '10-Q', start: '2025-04-01', end, filed, val: 95 };
  const raw = { facts: { 'us-gaap': { Revenues: { units: { USD: [
    { ...current, start: '2025-01-01', val: 150 }, { ...current, accn: 'other', val: 160 }, current,
  ] } }, OperatingIncomeLoss: { units: { USD: [current], SGD: [current] } } } } };
  const r = filingMetrics(filing, raw);
  assert.deepEqual(r.metrics.map((m) => [m.name, m.value, m.period]), [['Revenue', 95, 'Quarter']]);
  assert.match(r.notes.join(' '), /Operating income lacks an unambiguous/);
});

test('reconciliation HTTP is readonly, authenticated and scoped to an explicit account', async (t) => {
  const s = await startServer(); t.after(async () => { await s.stop(); fs.rmSync(s.dataDir, { recursive: true, force: true }); });
  const cookie = await setup(s);
  const ledger = path.join(s.dataDir, 'portfolio.json');
  fs.writeFileSync(ledger, JSON.stringify({ accounts: [account()], activeId: 'main' }));
  const before = fs.readFileSync(ledger, 'utf8');
  const body = { csv: statement(), cutoff: CUTOFF, confirmed: true };
  assert.equal((await s.req('POST', '/api/portfolio/reconcile?account=main', json(null, body))).status, 401);
  assert.equal((await s.req('POST', '/api/portfolio/reconcile?account=ALL', json(cookie, body))).status, 400);
  assert.equal((await s.req('POST', '/api/portfolio/reconcile?account=absent', json(cookie, body))).status, 404);
  const report = await s.req('POST', '/api/portfolio/reconcile?account=main', json(cookie, body));
  assert.equal(report.status, 200);
  assert.equal(report.json.positions[0].status, 'match');
  assert.equal(fs.readFileSync(ledger, 'utf8'), before);
  assert.equal(fs.existsSync(path.join(s.dataDir, 'undo.json')), false);
});

const evidence = (q: number, value: number, extras: Record<string, unknown> = {}, source: Record<string, unknown> = {}) => ({
  title: `Fictional Q${q}`, url: `https://example.test/filing/q${q}`, filed: q === 1 ? '2025-04-30' : q === 2 ? '2025-07-30' : '2025-10-30',
  metrics: [{ name: 'Revenue', value, unit: 'Currency', currency: 'USD', period: 'Quarter', assumption: 'Revenue should remain above 100',
    start: q === 1 ? '2025-01-01' : q === 2 ? '2025-04-01' : '2025-07-01',
    end: q === 1 ? '2025-03-31' : q === 2 ? '2025-06-30' : '2025-09-30', trigger: { op: '<=', value: 100 }, ...extras }], ...source,
});

test('thesis review computes the comparison, saves only on request, and retains sourced baselines', async (t) => {
  const s = await startServer(); t.after(async () => { await s.stop(); fs.rmSync(s.dataDir, { recursive: true, force: true }); });
  const cookie = await setup(s);
  assert.equal((await s.req('POST', '/api/theses/save', json(cookie, { thesis: { symbol: 'AAPL', role: 'unclassified' } }))).status, 200);
  const original = fs.readFileSync(path.join(s.dataDir, 'theses.json'), 'utf8');
  const root = '/api/thesis-reviews';
  const review = (action: string, data: unknown) => s.req('POST', root + action + '?symbol=AAPL', json(cookie, data));
  const first = await review('/save', { baselineId: null, evidence: evidence(1, 110, { concept: 'Revenues' }) });
  assert.equal(first.status, 200, first.text);
  const firstFile = fs.readFileSync(path.join(s.dataDir, 'thesis-reviews/AAPL.json'), 'utf8');
  for (const [ev, status, delta, reason] of [
    [evidence(2, 95), 'Trigger met', -15, /threshold/],
    [evidence(2, 110), 'No trigger crossed', 0, /threshold/],
    [evidence(2, 95, { currency: 'SGD' }), 'Insufficient evidence', null, /currencies/],
    [evidence(2, 95, { unit: 'Count' }), 'Insufficient evidence', null, /currencies|Units/],
    [evidence(2, 95, { concept: 'DifferentRevenueTag' }), 'Insufficient evidence', null, /concepts/],
    [evidence(2, 95, { start: '' }), 'Insufficient evidence', null, /period start/],
    [evidence(2, 95, {}, { restatement: true }), 'Insufficient evidence', null, /Restatement/],
    [evidence(2, 95, {}, { metrics: [] }), 'Insufficient evidence', null, /missing/],
  ] as const) {
    const draft = await review('/preview', { baselineId: 1, evidence: ev });
    assert.equal(draft.status, 200, draft.text);
    const row = draft.json.comparison[0];
    assert.equal(row.status, status); assert.equal(row.delta, delta); assert.match(row.reason, reason);
  }
  assert.equal(fs.readFileSync(path.join(s.dataDir, 'thesis-reviews/AAPL.json'), 'utf8'), firstFile);
  const saved = await review('/save', { baselineId: 1, evidence: evidence(2, 95), note: 'Verify again next quarter' });
  assert.equal(saved.status, 200, saved.text);
  assert.equal((await review('/save', { baselineId: 1, evidence: evidence(3, 115) })).status, 400);
  assert.match((await review('/save', { baselineId: 2, evidence: evidence(2, 95) })).json.error, /already/);
  const history = await s.req('GET', root + '?symbol=AAPL', json(cookie));
  assert.deepEqual(history.json.reviews.map((r: { id: number; filed: string }) => [r.id, r.filed]), [[1, '2025-04-30'], [2, '2025-07-30']]);
  assert.equal(history.json.reviews[1].comparison[0].delta, -15);
  assert.equal(fs.readFileSync(path.join(s.dataDir, 'theses.json'), 'utf8'), original);
});

test('decision follow-ups retain identity after reorder and source removal without editing decision or ledger', async (t) => {
  const s = await startServer(); t.after(async () => { await s.stop(); fs.rmSync(s.dataDir, { recursive: true, force: true }); });
  const cookie = await setup(s);
  const folder = path.join(s.dataDir, 'records'), file = path.join(folder, 'DECISION_LOG.md');
  fs.mkdirSync(folder); fs.writeFileSync(file, WAIT_RECORD + EXECUTED_RECORD);
  const save = (body: unknown) => s.req('POST', '/api/decision-followups', json(cookie, body));
  for (const [id, status] of [[WAIT, 'None.'], [EXECUTED, 'Recorded fill in the test ledger.']] as const) {
    const plan = await save({ id, action: 'plan', revision: 0, reviewDate: '2025-02-01', checks: ['Check the report', 'Check the guidance'] });
    assert.equal(plan.status, 200, plan.text); assert.equal(plan.json.decision.execution, status);
  }
  assert.equal(fs.readFileSync(file, 'utf8'), WAIT_RECORD + EXECUTED_RECORD);
  fs.writeFileSync(file, EXECUTED_RECORD + WAIT_RECORD);
  const choices = ['Supported', 'Contradicted', 'Insufficient evidence'];
  for (const [i, id] of [WAIT, EXECUTED].entries()) {
    const data = { id, action: 'review', revision: 1, checks: choices.slice(i, i + 2).map((outcome) => ({
      outcome, evidenceDate: '2025-03-01', evidence: 'Synthetic evidence reviewed by the owner',
    })) };
    const review = await save(data);
    assert.equal(review.status, 200, review.text); assert.equal(review.json.review.checks[0].outcome, choices[i]);
    assert.equal((await save(data)).status, 400);
  }
  assert.equal(fs.readFileSync(file, 'utf8'), EXECUTED_RECORD + WAIT_RECORD);
  fs.unlinkSync(file);
  const list = await s.req('GET', '/api/decision-followups', json(cookie));
  assert.deepEqual(list.json.entries.map((e: { id: string }) => e.id), [WAIT, EXECUTED]);
  assert.equal(fs.existsSync(path.join(s.dataDir, 'portfolio.json')), false);
});
