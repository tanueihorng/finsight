// FEAT-025 done check: fixtures with a failing tool, a missing ticker, a
// two-part question with one part unanswered, and a fully answered question.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { fakeFinsight, testConfig } from './helpers.ts';
import type { Fake } from './helpers.ts';
import { openDb } from '../src/store/db.ts';
import * as store from '../src/store/db.ts';
import { buildRegistry } from '../src/tools/index.ts';
import { finsightClient } from '../src/tools/finsight.ts';
import { EventBus } from '../src/chat/bus.ts';
import { ChatEngine } from '../src/chat/engine.ts';
import { mockBrain } from '../src/brains/mock.ts';
import type { Script } from '../src/brains/mock.ts';
import type { StepRequest } from '../src/brains/types.ts';
import { BrainManifest } from '../src/brains/types.ts';
import { admitsGap, codeFacts, dataText, decodeDoneCheck, doneNote, labelFor, namedTickers } from '../src/chat/done-check.ts';
import type { Block } from '../src/types.ts';

let fake: Fake;
before(async () => { fake = await fakeFinsight(); });
after(async () => { await fake.close(); });

const manifest = BrainManifest.parse({ apiVersion: 1, kind: 'brain', id: 'mock', label: 'Mock', transport: 'mock', model: 'm',
  pricing: { inputPerM: 1, outputPerM: 2, version: 't' }, capabilities: { tools: true, streaming: true, contextTokens: 100000 }, costTier: '$' });

const isCheck = (req: StepRequest) => req.system.startsWith('Done check contract');
type Part = { part: string; status: 'answered' | 'partial' | 'unanswered'; evidence: string[]; missing: string };
const verdict = (...parts: Part[]): Block[] => [{ type: 'text', text: JSON.stringify({ parts }) }];
const answered = (part: string, ...evidence: string[]): Part => ({ part, status: 'answered', evidence, missing: '' });

/** A research script plus a check script; counts the calls of each. */
function setup(research: (req: StepRequest, n: number) => Block[] | Promise<Block[]>, check: (req: StepRequest, n: number) => Block[] | Promise<Block[]>, o: { limits?: object; doneCheck?: boolean } = {}) {
  const cfg = testConfig(fake); Object.assign(cfg.limits, o.limits ?? {}); cfg.defaultBrain = 'mock'; cfg.doneCheck = o.doneCheck ?? true;
  const db = openDb(':memory:'); const bus = new EventBus(db);
  const engine = new ChatEngine({ cfg, db, tools: buildRegistry(), brains: new Map(), finsight: finsightClient(cfg.finsightUrl, cfg.finsightDataDir), bus });
  const calls = { research: 0, check: 0, requests: [] as StepRequest[] };
  const script: Script = (req) => isCheck(req) ? check(req, calls.check++) : (calls.requests.push(req), research(req, calls.research++));
  engine.setBrain('mock', mockBrain(manifest, script));
  return { db, engine, calls };
}
async function waitTurn(db: ReturnType<typeof openDb>, turnId: string) {
  for (let i = 0; i < 400; i++) { const t = db.prepare('SELECT status FROM turns WHERE id = ?').get(turnId) as { status: string } | undefined; if (t && t.status !== 'running') return t.status; await new Promise((r) => setTimeout(r, 10)); }
  throw new Error('turn did not finish');
}
async function ask(s: ReturnType<typeof setup>, content: string) {
  const t = store.createThread(s.db);
  const r = s.engine.send({ threadId: t.id, content });
  const status = await waitTurn(s.db, r.turnId);
  const events = store.eventsAfter(s.db, t.id, 0);
  const done = events.filter((e) => e.type === 'answer.done').map((e) => e.payload as { label: string; missing: string[]; note: string });
  const notices = store.listMessages(s.db, t.id).flatMap((m) => m.blocks).filter((b) => b.type === 'notice' && b.kind === 'done_check') as { text: string }[];
  return { status, done, final: done.at(-1), notices, trace: store.getTrace(s.db, r.turnId) as { kind: string; name: string; resultSummary: string }[] };
}

test('a fully answered question is labelled Complete without an extra round', async () => {
  const s = setup((_req, n) => n === 0 ? [{ type: 'tool_call', id: 'c1', name: 'get_cash', args: {} }] : [{ type: 'text', text: 'You have S$4,350 cash.' }],
    () => verdict(answered('How much cash do I have', 'c1')));
  const r = await ask(s, 'How much cash do I have?');
  assert.equal(r.status, 'succeeded');
  assert.equal(s.calls.research, 2); assert.equal(s.calls.check, 1);
  assert.equal(r.final?.label, 'complete');
  assert.deepEqual(r.done.map((d) => d.label), ['complete']);
  assert.match(r.notices[0]!.text, /^Done check: Complete/);
  assert.ok(r.trace.some((x) => x.kind === 'check' && x.name === 'done_check'), 'saved in the trace');
  assert.ok(r.trace.some((x) => x.kind === 'brain' && x.name === 'done_check'), 'the check call is costed in the trace');
});

test('a tool that failed and was not retried is never Complete, even when the model says so; one extra round at most', async () => {
  const s = setup((_req, n) => n === 0 ? [{ type: 'tool_call', id: 'c1', name: 'get_quote', args: { symbols: 'not-a-list' } }] : [{ type: 'text', text: 'Nvidia looks fine.' }],
    () => verdict(answered('What is the NVDA price', 'c1')));
  const r = await ask(s, 'What is the NVDA price?');
  assert.equal(r.status, 'succeeded');
  assert.equal(s.calls.check, 2, 'checked before and after the extra round');
  assert.equal(s.calls.research, 3, 'tool step, draft, one extra round');
  assert.match(JSON.stringify(s.calls.requests[2]!.messages), /\[Done check, by code\]/, 'the gap goes to the model');
  assert.deepEqual(r.done.map((d) => d.label), ['researching', 'partial']);
  assert.match(r.final!.note, /get_quote failed \(TOOL_INPUT_INVALID/);
  assert.equal(r.notices.length, 1);
});

test('a ticker no tool returned data for makes the answer Partial; no extra round when the step limit leaves no room', async () => {
  const s = setup((_req, n) => n === 0 ? [{ type: 'tool_call', id: 'c1', name: 'get_quote', args: { symbols: ['NVDA'] } }] : [{ type: 'text', text: 'NVDA is up; ZZQX too.' }],
    () => verdict(answered('NVDA price', 'c1'), answered('ZZQX price', 'c1')), { limits: { turnSteps: 2 } });
  const r = await ask(s, 'Compare NVDA with ZZQX today.');
  assert.equal(s.calls.research, 2); assert.equal(s.calls.check, 1);
  assert.equal(r.final?.label, 'partial');
  assert.deepEqual(r.final?.missing, ['no tool returned data for ZZQX']);
});

test('a quote batch where one ticker has only an error entry flags that ticker (live finding on PR #28)', async () => {
  const s = setup((_req, n) => n === 0 ? [{ type: 'tool_call', id: 'c1', name: 'get_quote', args: { symbols: ['NVDA', 'QZXV'] } }] : [{ type: 'text', text: 'NVDA is up; QZXV has no quote.' }],
    () => verdict(answered('NVDA price', 'c1'), answered('QZXV price', 'c1')), { limits: { turnSteps: 2 } });
  const r = await ask(s, 'What are NVDA and QZXV trading at?');
  assert.equal(r.final?.label, 'partial');
  assert.ok(r.final?.missing.includes('no tool returned data for QZXV'), JSON.stringify(r.final));
  assert.ok(!r.final?.missing.some((m) => m.includes('NVDA')));
});

test('an answer that says data is not available is Partial, not Complete', async () => {
  const s = setup((_req, n) => n === 0 ? [{ type: 'tool_call', id: 'c1', name: 'get_cash', args: {} }] : [{ type: 'text', text: 'You have S$4,350 cash. Your loan rate is not available in FinSight.' }],
    () => verdict(answered('cash', 'c1'), answered('loan rate', 'user')));
  const r = await ask(s, 'How much cash do I have, and what is my loan rate?');
  assert.equal(r.final?.label, 'partial');
  assert.deepEqual(r.final?.missing, ['the answer says some of the data is not available']);
});

test('a two-part question with one part unanswered gets one extra round, then names the gap', async () => {
  const s = setup((_req, n) => n === 0 ? [{ type: 'tool_call', id: 'c1', name: 'get_cash', args: {} }] : [{ type: 'text', text: 'You have S$4,350 cash. I have no data on your loan.' }],
    () => verdict(answered('cash balance', 'c1'), { part: 'loan rate', status: 'unanswered', evidence: [], missing: 'the loan interest rate' }));
  const r = await ask(s, 'How much cash do I have, and what is my loan rate?');
  assert.equal(s.calls.research, 3); assert.equal(s.calls.check, 2);
  assert.equal(r.final?.label, 'partial');
  assert.deepEqual(r.final?.missing, ['the loan interest rate']);
  assert.equal(r.notices[0]!.text, 'Done check: Partial. Missing: the loan interest rate.');
});

test('an invalid check is repaired once, then the answer is labelled Couldn\'t verify', async () => {
  const s = setup((_req, n) => n === 0 ? [{ type: 'tool_call', id: 'c1', name: 'get_cash', args: {} }] : [{ type: 'text', text: 'S$4,350.' }],
    () => verdict(answered('cash', 'c99')));
  const r = await ask(s, 'How much cash?');
  assert.equal(s.calls.check, 2, 'one repair attempt');
  assert.equal(r.final?.label, 'unverified');
  assert.match(r.final!.note, /Couldn't verify \(the check returned an invalid result\)/);
});

test('a repaired check is accepted', async () => {
  const s = setup((_req, n) => n === 0 ? [{ type: 'tool_call', id: 'c1', name: 'get_cash', args: {} }] : [{ type: 'text', text: 'S$4,350.' }],
    (req, n) => {
      if (n === 1) assert.match(JSON.stringify(req.messages.at(-1)), /rejected/);
      return n === 0 ? [{ type: 'text', text: 'All good!' }] : verdict(answered('cash', 'c1'));
    });
  const r = await ask(s, 'How much cash?');
  assert.equal(r.final?.label, 'complete');
});

test('skipped for replies that used no tools', async () => {
  const s = setup(() => [{ type: 'text', text: 'Hello!' }], () => { throw new Error('no check expected'); });
  const r = await ask(s, 'hi');
  assert.equal(r.status, 'succeeded'); assert.equal(s.calls.check, 0); assert.equal(r.done.length, 0);
});

test('stopping the reply stops the check', async () => {
  let started!: () => void;
  const checking = new Promise<void>((res) => { started = res; });
  // The check waits until the reply is stopped, then returns as a provider would after an abort.
  const s = setup((_req, n) => n === 0 ? [{ type: 'tool_call', id: 'c1', name: 'get_cash', args: {} }] : [{ type: 'text', text: 'S$4,350.' }],
    async (req) => { started(); await new Promise((res) => req.signal.addEventListener('abort', res, { once: true })); return verdict(answered('cash', 'c1')); });
  const t = store.createThread(s.db);
  const r = s.engine.send({ threadId: t.id, content: 'How much cash?' });
  await checking;
  assert.equal(s.calls.check, 1);
  assert.ok(s.engine.stop(t.id));
  assert.equal(await waitTurn(s.db, r.turnId), 'stopped');
  assert.ok(!store.eventsAfter(s.db, t.id, 0).some((e) => e.type === 'answer.done'));
});

test('with the model check off, code facts alone label the answer and no model call is made', async () => {
  const failing = setup((_req, n) => n === 0 ? [{ type: 'tool_call', id: 'c1', name: 'get_quote', args: { symbols: 'x' } }] : [{ type: 'text', text: 'Unknown.' }],
    () => { throw new Error('no check expected'); }, { doneCheck: false });
  const r = await ask(failing, 'What is NVDA at?');
  assert.equal(failing.calls.check, 0); assert.equal(failing.calls.research, 2);
  assert.equal(r.final?.label, 'unverified');
  const clean = setup((_req, n) => n === 0 ? [{ type: 'tool_call', id: 'c1', name: 'get_cash', args: {} }] : [{ type: 'text', text: 'S$4,350.' }],
    () => { throw new Error('no check expected'); }, { doneCheck: false });
  const c = await ask(clean, 'How much cash?');
  assert.equal(c.done.length, 0, 'nothing to report without facts');
});

test('named tickers: upper-case symbols and $tickers, not common acronyms', () => {
  assert.deepEqual(namedTickers('Compare NVDA, $amd? no: $AMD and BRK.B vs the S&P 500 ETF on a P/E basis, YTD in USD for Q3 FY25'), ['NVDA', 'AMD', 'BRK.B']);
  assert.deepEqual(namedTickers('WHAT IS GOING ON WITH MY PORTFOLIO'), [], 'shouting is not a ticker list');
  assert.deepEqual(namedTickers('is D05.SI cheap'), ['D05.SI']);
});

test('code facts: a retried tool is not a failure; a symbol in the context snapshot counts as data', () => {
  const r = (callId: string, name: string, ok: boolean, content: string) => ({ type: 'tool_result' as const, callId, name, ok, content });
  const facts = codeFacts({ question: 'How are NVDA and VOO doing?', limitNotices: [], context: ['{"top":[{"symbol":"VOO"}]}'],
    results: [r('a', 'get_quote', false, '{"error":{"code":"X","message":"bad"}}'), r('b', 'get_quote', true, '{"quotes":[{"symbol":"NVDA"}]}'), r('c', 'get_history', true, '{"error":{"code":"Y","message":"down"}}')] });
  assert.deepEqual(facts, { missingTickers: [], failedTools: ['get_history failed (Y: down)'], limits: [] });
  assert.equal(labelFor(facts, { parts: [answered('q', 'b')] }).label, 'partial', 'code facts outrank the model');
  assert.equal(labelFor({ missingTickers: [], failedTools: [], limits: [] }, { parts: [answered('q', 'b')] }).label, 'complete');
  assert.throws(() => decodeDoneCheck('{"parts":[]}', new Set()), /too_small|>=1/);
  assert.equal(doneNote({ label: 'unverified', missing: [], reason: undefined }), "Done check: Couldn't verify.");
  assert.equal(dataText('{"quotes":[{"symbol":"NVDA","price":1},{"symbol":"QZXV","error":"No quote"}],"error":null}'), '{"quotes":[{"symbol":"NVDA","price":1}],"error":null}');
  assert.deepEqual(codeFacts({ question: 'NVDA or QZXV?', limitNotices: [], context: [], results: [r('a', 'get_quote', true, '{"quotes":[{"symbol":"NVDA","price":1},{"symbol":"QZXV","error":"No quote"}]}')] }).missingTickers, ['QZXV']);
  assert.ok(admitsGap("I couldn't find a dividend history.") && admitsGap('No data for QZXV.') && !admitsGap('Cash is S$4,350.'));
});
