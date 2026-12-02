import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { fakeFinsight, testConfig, testCtx } from './helpers.ts';
import type { Fake } from './helpers.ts';
import { openDb } from '../src/store/db.ts';
import * as store from '../src/store/db.ts';
import { buildRegistry } from '../src/tools/index.ts';
import { finsightClient } from '../src/tools/finsight.ts';
import { EventBus } from '../src/chat/bus.ts';
import { ChatEngine } from '../src/chat/engine.ts';
import { checkAnswer } from '../src/chat/grounding.ts';
import { mockBrain } from '../src/brains/mock.ts';
import type { Script } from '../src/brains/mock.ts';
import { BrainManifest } from '../src/brains/types.ts';
import { toOpenAiMessages } from '../src/brains/openai.ts';
import { toAnthropicMessages } from '../src/brains/anthropic.ts';
import { AgentError } from '../src/types.ts';
import type { Msg } from '../src/types.ts';
import { bytes, contextSize } from '../src/chat/context.ts';

let fake: Fake;
before(async () => { fake = await fakeFinsight(); });
after(async () => { await fake.close(); });

const manifest = BrainManifest.parse({ apiVersion: 1, kind: 'brain', id: 'mock', label: 'Mock', transport: 'mock', model: 'm',
  pricing: { inputPerM: 1, outputPerM: 2, version: 't' }, capabilities: { tools: true, streaming: true, contextTokens: 100000 }, costTier: '$' });

function setup(script: Script, limits = {}) {
  const cfg = testConfig(fake); Object.assign(cfg.limits, limits); cfg.defaultBrain = 'mock';
  const db = openDb(':memory:'); const bus = new EventBus(db);
  const engine = new ChatEngine({ cfg, db, tools: buildRegistry(), brains: new Map(), finsight: finsightClient(cfg.finsightUrl, cfg.finsightDataDir), bus });
  engine.setBrain('mock', mockBrain(manifest, script));
  return { cfg, db, bus, engine };
}
async function waitTurn(db: any, turnId: string) {
  for (let i = 0; i < 400; i++) { const t = db.prepare('SELECT status FROM turns WHERE id = ?').get(turnId); if (t && t.status !== 'running') return t.status; await new Promise((r) => setTimeout(r, 10)); }
  throw new Error('turn did not finish');
}

test('tool loop: brain calls a tool, gets the real result, answers; events + trace + cost recorded', async () => {
  let sawResult = '';
  const { db, engine } = setup((req, step) => {
    if (step === 0) return [{ type: 'text', text: 'Checking. ' }, { type: 'tool_call', id: 'c1', name: 'get_cash', args: {} }];
    const last = req.messages[req.messages.length - 1]!;
    sawResult = (last.blocks[0] as any).content;
    return [{ type: 'text', text: 'You have S$4,350 cash.' }];
  });
  const t = store.createThread(db);
  const r = engine.send({ threadId: t.id, content: 'How much cash?', idempotencyKey: 'idem-000001' });
  assert.equal(await waitTurn(db, r.turnId), 'succeeded');
  assert.match(sawResult, /"totalBase":4350/);
  const types = store.eventsAfter(db, t.id, 0).map((e) => e.type);
  for (const ty of ['turn.started', 'message.delta', 'tool.started', 'tool.finished', 'turn.finished']) assert.ok(types.includes(ty), ty);
  assert.ok(!types.includes('answer.check'), 'S$4,350 traces to the tool result');
  assert.deepEqual((store.getTrace(db, r.turnId) as {kind: string}[]).map((s) => s.kind), ['brain', 'tool', 'brain']);
  assert.ok(store.spendSince(db, 0) > 0);
  const msgs = store.listMessages(db, t.id);
  assert.ok(msgs.some((m) => m.blocks.some((b) => b.type === 'notice' && b.kind === 'context_pack')), 'context snapshot attached');
  // same idempotency key: no second turn
  const again = engine.send({ threadId: t.id, content: 'How much cash?', idempotencyKey: 'idem-000001' });
  assert.equal(again.existing, true); assert.equal(again.turnId, r.turnId);
});

test('number check: figures that match no tool result are reported as unverified; rounding, dates and counts pass', async () => {
  const { db, engine } = setup((_req, step) => step === 0
    ? [{ type: 'tool_call', id: 'c1', name: 'get_cash', args: {} }]
    : [{ type: 'text', text: 'As of 2026-11-19 you hold about S$4.35K in 2 currencies, roughly 4,350. That is 12.5% of the S$31,200 book.' }]);
  const t = store.createThread(db);
  const r = engine.send({ threadId: t.id, content: 'How much cash?', idempotencyKey: 'idem-numcheck1' });
  assert.equal(await waitTurn(db, r.turnId), 'succeeded');
  const ev = store.eventsAfter(db, t.id, 0).find((e) => e.type === 'answer.check');
  assert.ok(ev, 'answer.check emitted');
  const d = ev!.payload as { untraced: string[]; checked: number };
  assert.deepEqual(d.untraced, ['12.5%', 'S$31,200']);
  assert.equal(d.checked, 4);
  const notice = store.listMessages(db, t.id).flatMap((m) => m.blocks).find((b) => b.type === 'notice' && b.kind === 'numbers');
  assert.match((notice as { text: string }).text, /2 of 4 figures .* \(12\.5%, S\$31,200\)/);
});

test('number check only scales fractions by 100 for percentages', () => {
  assert.deepEqual(checkAnswer('Revenue was $60,000.', ['{"revenue":600}']).untraced, ['$60,000']);
  assert.deepEqual(checkAnswer('Revenue was 60,000 dollars.', ['{"revenue":600}']).untraced, ['60,000']);
  assert.deepEqual(checkAnswer('The margin was 25%.', ['{"margin":0.25}']).untraced, []);
  assert.deepEqual(checkAnswer('Revenue was $600.', ['{"revenue":600}']).untraced, []);
});

test('number check reads each figure at its own position, not an earlier word with the same digits', async () => {
  // "500" inside "S&P500" is not a figure; the check used to find it anyway and crash on "500%".
  assert.deepEqual(checkAnswer('Compare S&P500 with a return of 500%.', []), { checked: 1, untraced: ['500%'] });
  assert.deepEqual(checkAnswer('An S&P500 fund costs $500.', []), { checked: 1, untraced: ['$500'] });
  assert.deepEqual(checkAnswer('An S&P500 fund costs $500.', ['{"price":500}']), { checked: 1, untraced: [] });
  const { db, engine } = setup(() => [{ type: 'text', text: 'Compare S&P500 with a return of 500%.' }]);
  const t = store.createThread(db);
  const r = engine.send({ threadId: t.id, content: 'Compare the index', idempotencyKey: 'idem-numcheck2' });
  assert.equal(await waitTurn(db, r.turnId), 'succeeded');
});

test('one running turn per thread; stale version is rejected', async () => {
  const { db, engine } = setup(async () => { await new Promise((r) => setTimeout(r, 150)); return [{ type: 'text', text: 'done' }]; });
  const t = store.createThread(db);
  const r = engine.send({ threadId: t.id, content: 'a', expectedVersion: 0 });
  assert.throws(() => engine.send({ threadId: t.id, content: 'b' }), (e: any) => e.code === 'CONFLICT');
  await waitTurn(db, r.turnId);
  assert.throws(() => engine.send({ threadId: t.id, content: 'c', expectedVersion: 0 }), (e: any) => e.code === 'CONFLICT' && /changed/.test(e.message));
});

test('step limit forces a tool-free final answer', async () => {
  let toolsOffered: number[] = [];
  const { db, engine } = setup((req) => {
    toolsOffered.push(req.tools.length);
    return req.tools.length ? [{ type: 'tool_call', id: 'x' + Math.random(), name: 'get_accounts', args: {} }] : [{ type: 'text', text: 'Final answer with what I have.' }];
  }, { turnSteps: 3 });
  const t = store.createThread(db);
  const r = engine.send({ threadId: t.id, content: 'loop forever' });
  assert.equal(await waitTurn(db, r.turnId), 'succeeded');
  assert.deepEqual(toolsOffered.map((n) => n > 0), [true, true, true, false]);
  assert.ok(store.eventsAfter(db, t.id, 0).some((e) => e.type === 'budget.warning'));
});

test('stop aborts the turn and keeps the partial reply', async () => {
  const { db, engine } = setup(async (req) => { req.onText('partial '); await new Promise((r, j) => { const id = setTimeout(r, 2000); req.signal.addEventListener('abort', () => { clearTimeout(id); j(Object.assign(new Error('aborted'), { name: 'AbortError' })); }); }); return []; });
  const t = store.createThread(db);
  const r = engine.send({ threadId: t.id, content: 'long one' });
  await new Promise((res) => setTimeout(res, 100));
  assert.equal(engine.stop(t.id), true);
  assert.equal(await waitTurn(db, r.turnId), 'stopped');
  const last = store.listMessages(db, t.id).pop()!;
  assert.ok(last.blocks.some((b) => b.type === 'notice' && b.kind === 'stopped'));
});

test('daily cap blocks API brains', () => {
  const { db, engine, cfg } = setup(() => [{ type: 'text', text: 'x' }]);
  store.addCost(db, { brain: 'mock', kind: 'tokens', units: 1, usd: cfg.limits.dayUsd + 0.01 });
  const t = store.createThread(db);
  assert.throws(() => engine.send({ threadId: t.id, content: 'hi' }), (e: any) => e.code === 'BUDGET_EXCEEDED');
});

test('SSE replay ordering: events have increasing ids and replay from any point', async () => {
  const { db, engine } = setup(() => [{ type: 'text', text: 'hello world, this is streamed' }]);
  const t = store.createThread(db);
  const r = engine.send({ threadId: t.id, content: 'hi' });
  await waitTurn(db, r.turnId);
  const all = store.eventsAfter(db, t.id, 0);
  const ids = all.map((e) => e.id);
  assert.deepEqual(ids, [...ids].sort((a, b) => a - b));
  const tail = store.eventsAfter(db, t.id, ids[1]!);
  assert.equal(tail.length, all.length - 2);
  const text = all.filter((e) => e.type === 'message.delta').map((e) => (e.payload as any).text).join('');
  assert.equal(text, 'hello world, this is streamed', 'coalesced deltas reassemble exactly');
});

test('provider-neutral history translates to OpenAI and Anthropic shapes (model switch keeps context)', () => {
  const h: Msg[] = [
    { role: 'user', blocks: [{ type: 'text', text: 'cash?' }] },
    { role: 'assistant', blocks: [{ type: 'tool_call', id: 'call:1/x', name: 'get_cash', args: {} }] },
    { role: 'tool', blocks: [{ type: 'tool_result', callId: 'call:1/x', name: 'get_cash', ok: true, content: '{"totalBase":1}' }] },
    { role: 'assistant', blocks: [{ type: 'text', text: 'S$1' }] },
  ];
  const o = toOpenAiMessages('sys', h);
  assert.equal(o[2].tool_calls[0].id, o[3].tool_call_id);
  const a = toAnthropicMessages('haiku', h) as any[];
  assert.equal(a[1].content[0].id, a[2].content[0].tool_use_id);
  assert.match(a[1].content[0].id, /^[A-Za-z0-9_-]+$/);
});

test('search provider is chosen per message, independent of the model; missing key is refused', async () => {
  const { clearSecretCache } = await import('../src/secrets.ts');
  const { searchProviders } = await import('../src/tools/web.ts');
  const saved = process.env.DEEPSEEK_API_KEY;
  try {
    delete process.env.DEEPSEEK_API_KEY; clearSecretCache();
    const { cfg, db, engine } = setup(() => [{ type: 'text', text: 'ok' }]);
    assert.equal(searchProviders(cfg).providers.find((p) => p.id === 'deepseek')!.available, false);
    const t = store.createThread(db);
    assert.throws(() => engine.send({ threadId: t.id, content: 'a', search: 'deepseek' }), (e: any) => e.code === 'SEARCH_NOT_CONFIGURED');
    const auto = engine.send({ threadId: t.id, content: 'b', search: 'auto' });
    await waitTurn(db, auto.turnId);
    process.env.DEEPSEEK_API_KEY = 'synthetic-deepseek-key'; clearSecretCache();
    const picked = engine.send({ threadId: t.id, content: 'c', search: 'deepseek' });
    await waitTurn(db, picked.turnId);
    const started = store.eventsAfter(db, t.id, 0).filter((e) => e.type === 'turn.started').map((e) => (e.payload as any).search);
    assert.deepEqual(started, [cfg.searchProvider, 'deepseek']);
    assert.notEqual(cfg.searchProvider, 'deepseek', 'the shared config is not changed by a per-message pick');
  } finally {
    if (saved === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = saved;
    clearSecretCache();
  }
});

test('chat list preview is the latest assistant text, plain', async () => {
  const { db, engine } = setup(() => [{ type: 'text', text: '## Summary\n**NVDA** beat   the midpoint.' }]);
  const t = store.createThread(db);
  assert.equal(store.threadPreview(db, t.id), '');
  const r = engine.send({ threadId: t.id, content: 'How did NVDA do?' });
  await waitTurn(db, r.turnId);
  assert.equal(store.threadPreview(db, t.id), 'Summary NVDA beat the midpoint.');
});

test('council gate rejects before mutation; enabled runs persist real activity and immutable lens', async () => {
  const { cfg, db, engine } = setup((req) => [{ type: 'text', text: JSON.stringify(req.system.startsWith('Research subject resolution.') ? { kind: 'reference', subjects: [], clarification: '' } : { findings: [], unresolvedQuestions: ['No policy or filings supplied'] }) }], { turnUsd: 2 });
  const t = store.createThread(db);
  assert.throws(() => engine.send({ threadId: t.id, content: '/committee synthetic company' }), (e: any) => e.code === 'FEATURE_DISABLED');
  assert.equal(store.listMessages(db, t.id).length, 0);
  cfg.council = true;
  cfg.limits.turnSteps = 1; // ordinary-chat setting must not cap Council
  assert.throws(() => engine.send({ threadId: t.id, content: '/committee' }), (e: any) => e.code === 'BAD_INPUT');
  const sent = engine.send({ threadId: t.id, content: '/committee review this stock', lens: 'growth', pageContext: { symbol: 'NVDA', account: 'main', base: 'SGD' } });
  assert.equal(await waitTurn(db, sent.turnId), 'succeeded');
  const events = store.eventsAfter(db, t.id, 0).filter((e) => e.type === 'council.progress');
  assert.equal(events.length, 15); // seven stages, each running then done, then research readiness
  assert.equal(JSON.parse(String((events.at(-1)!.payload as { text: string }).text)).kind, 'readiness');
  assert.ok(store.listMessages(db, t.id).some((m) => m.blocks.some((b) => b.type === 'notice' && b.kind === 'council_evidence' && b.text.includes('get_quote'))));
  assert.ok(store.listMessages(db, t.id).some((m) => m.blocks.some((b) => b.type === 'notice' && b.kind === 'lens' && b.text === 'growth:1')));
  assert.equal(store.getTrace(db, sent.turnId).length, 8);
  assert.ok(store.listMessages(db, t.id).filter((m) => m.role === 'assistant').some((m) => m.blocks.some((b) => b.type === 'text' && b.text.includes('No policy or filings supplied'))));
});

test('failed council provider calls retain daily reservations and report unknown cost', async () => {
  const { cfg, db, engine } = setup(() => { throw Error('provider disconnected after dispatch'); }, { turnUsd: 2 });
  cfg.council = true;
  const t = store.createThread(db);
  const sent = engine.send({ threadId: t.id, content: '/committee synthetic company' });
  await waitTurn(db, sent.turnId);
  const reserved = db.prepare("SELECT SUM(usd) total FROM cost_ledger WHERE kind='council-reserved'").get() as {total: number};
  assert.ok(reserved.total > 0);
  assert.ok(store.eventsAfter(db, t.id, 0).some((e) => e.type === 'turn.failed'), 'failed subject-resolution call fails the turn without fabricating completion');
});

test('unqualified council model is rejected before turn or message mutation', () => {
 const { cfg, db, engine } = setup(() => { throw Error('Must not dispatch'); }); cfg.council = true;
 engine.setBrain('unqualified', mockBrain({ ...manifest, id: 'unqualified', transport: 'openai-compatible' }, () => { throw Error('Must not dispatch'); }));
 const thread = store.createThread(db);
 assert.throws(() => engine.send({ threadId: thread.id, content: '/committee ACME', brain: 'unqualified' }), (e: any) => e.code === 'COUNCIL_MODEL_UNQUALIFIED');
 assert.equal(store.listMessages(db, thread.id).length, 0);
 assert.equal(store.getThread(db, thread.id)?.version, thread.version);
});

// ---- spending caps (FR-8.3): every model call is reserved before dispatch ----
const firstStepInputUsd = async () => {
  let usd = 0;
  const { db, engine } = setup((req) => { usd = (bytes(req.system) + bytes(req.tools) + contextSize(req.messages) + 1024) / 1e6; return [{ type: 'text', text: 'ok' }]; });
  const t = store.createThread(db); await waitTurn(db, engine.send({ threadId: t.id, content: 'measure' }).turnId);
  return usd;
};

test('caps that cannot cover the first call: no model call, no charge, a clear failure', async () => {
  let calls = 0;
  const { db, engine } = setup(() => { calls++; return [{ type: 'text', text: 'no' }]; }, { turnUsd: 0.0001, dayUsd: 0.0001 });
  const t = store.createThread(db);
  const r = engine.send({ threadId: t.id, content: 'test budget' });
  assert.equal(await waitTurn(db, r.turnId), 'failed');
  assert.equal(calls, 0);
  assert.equal(store.spendSince(db, 0), 0);
  assert.ok(store.eventsAfter(db, t.id, 0).some((e) => e.type === 'turn.failed' && (e.payload as { code?: string }).code === 'BUDGET_EXCEEDED'));
});

test('near the cap the output allowance shrinks, research gives way to a final answer, and spend stays under it', async () => {
  const cap = await firstStepInputUsd() + 0.002;
  const seen: { limit: number | undefined; tools: number }[] = [];
  const { db, engine } = setup((req) => {
    seen.push({ limit: req.maxOutputTokens, tools: req.tools.length });
    return req.tools.length ? [{ type: 'tool_call', id: 'c' + seen.length, name: 'get_cash', args: {} }] : [{ type: 'text', text: 'final' }];
  }, { turnUsd: cap, dayUsd: cap });
  const t = store.createThread(db);
  assert.equal(await waitTurn(db, engine.send({ threadId: t.id, content: 'test budget' }).turnId), 'succeeded');
  assert.ok(seen.filter((s) => s.tools).every((s) => s.limit! >= 512 && s.limit! < 8000), JSON.stringify(seen));
  assert.equal(seen.at(-1)!.tools, 0);
  assert.ok(store.spendSince(db, 0) <= cap);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM cost_ledger WHERE kind='model-reserved'").get() as any).n, 0, 'measured usage replaces each reservation');
});

test('when even a final answer no longer fits, the turn ends with a local message and no further call', async () => {
  let calls = 0;
  const { db, engine } = setup(() => {
    calls++;
    store.addCost(db, { brain: 'other', kind: 'tokens', units: 1, usd: 4.99999 }); // another chat uses up the day
    return [{ type: 'tool_call', id: 'c1', name: 'get_cash', args: {} }];
  }, { dayUsd: 5 });
  const t = store.createThread(db);
  assert.equal(await waitTurn(db, engine.send({ threadId: t.id, content: 'test budget' }).turnId), 'succeeded');
  assert.equal(calls, 1);
  const last = store.listMessages(db, t.id).at(-1)!;
  assert.equal(last.role, 'assistant'); assert.match((last.blocks[0] as any).text, /spending limit/);
});

test('two chats cannot spend the same daily allowance', async () => {
  const cap = await firstStepInputUsd() + 0.002;
  let calls = 0, release = () => {};
  const held = new Promise<void>((r) => { release = r; });
  const { db, engine } = setup(async () => { calls++; await held; return [{ type: 'text', text: 'ok' }]; }, { turnUsd: 1, dayUsd: cap });
  const a = store.createThread(db), b = store.createThread(db);
  const ra = engine.send({ threadId: a.id, content: 'first' }), rb = engine.send({ threadId: b.id, content: 'second' });
  assert.equal(await waitTurn(db, rb.turnId), 'failed');
  assert.equal(calls, 1);
  release();
  assert.equal(await waitTurn(db, ra.turnId), 'succeeded');
});

test('unknown usage and failed calls keep the reservation; a rate-limit refusal releases it', async () => {
  const { db, engine } = setup(() => [{ type: 'text', text: 'x' }]);
  let fail: Error | null = null;
  engine.setBrain('mock', { kind: 'api', manifest, step: async () => {
    if (fail) throw fail;
    return { blocks: [{ type: 'text', text: 'ok' }], usage: { inputTokens: null, outputTokens: null }, stopReason: 'end' };
  } });
  const held = () => (db.prepare("SELECT COUNT(*) n FROM cost_ledger WHERE kind='model-reserved' AND usd > 0").get() as { n: number }).n;
  const run = async () => { const t = store.createThread(db); await waitTurn(db, engine.send({ threadId: t.id, content: 'q' }).turnId); };
  await run(); assert.equal(held(), 1);
  fail = new Error('disconnected after dispatch'); await run(); assert.equal(held(), 2);
  fail = new AgentError('PROVIDER_INVALID', 'rejected', 502); await run(); assert.equal(held(), 3);
});

test('a rate-limited call is not charged', async () => {
  const { db, engine } = setup(() => [{ type: 'text', text: 'x' }]);
  engine.setBrain('mock', { kind: 'api', manifest, step: async (req) => { req.onText('partial'); throw new AgentError('PROVIDER_RATE_LIMIT', 'slow down', 429); } });
  const t = store.createThread(db);
  assert.equal(await waitTurn(db, engine.send({ threadId: t.id, content: 'q' }).turnId), 'failed');
  assert.equal(store.spendSince(db, 0), 0);
});

// ---- a message that cannot be admitted leaves nothing behind ----
test('a missing attachment refuses the message without locking the chat', async () => {
  const { db, engine } = setup(() => [{ type: 'text', text: 'fine' }]);
  const t = store.createThread(db);
  assert.throws(() => engine.send({ threadId: t.id, content: 'read this', attachmentIds: ['up_missing123'] }), (e: any) => e.code === 'NOT_FOUND');
  assert.equal(store.getThread(db, t.id)!.version, t.version);
  assert.equal((db.prepare('SELECT COUNT(*) n FROM turns').get() as any).n, 0);
  assert.equal(store.listMessages(db, t.id).length, 0);
  assert.equal(engine.isRunning(t.id), null);
  const again = engine.send({ threadId: t.id, content: 'retry without file' });
  assert.equal(await waitTurn(db, again.turnId), 'succeeded');
});

// ---- book identity: REAL and PAPER never pass for each other ----
const contextPacks = (db: any, id: string) => store.listMessages(db, id).flatMap((m) => m.blocks).filter((b: any) => b.type === 'notice' && b.kind === 'context_pack').map((b: any) => JSON.parse(b.text));

test('switching book replaces the context snapshot and labels the old one as history', async (t) => {
  fake.book = 'real'; t.after(() => { delete fake.book; });
  const seen: string[] = [];
  const { db, engine } = setup((req) => { seen.push(JSON.stringify(req.messages)); return [{ type: 'text', text: 'ok' }]; });
  const th = store.createThread(db);
  await waitTurn(db, engine.send({ threadId: th.id, content: 'review' }).turnId);
  assert.equal(contextPacks(db, th.id)[0].book, 'real');
  assert.match(seen[0]!, /Context snapshot from FinSight \(REAL book\), computed by code/);
  await waitTurn(db, engine.send({ threadId: th.id, content: 'same book, same snapshot' }).turnId);
  assert.equal(contextPacks(db, th.id).length, 1);

  fake.book = 'paper';
  await waitTurn(db, engine.send({ threadId: th.id, content: 'review again' }).turnId);
  const packs = contextPacks(db, th.id);
  assert.equal(packs.length, 2); assert.equal(packs[1].book, 'paper'); assert.equal(packs[1].bookChangedFrom, 'real');
  assert.match(seen[2]!, /\(REAL book\), historical only: the current book is PAPER/);
  assert.match(seen[2]!, /\(PAPER book\), computed by code.*switched from REAL to PAPER/);
});

test('a book switch during a turn stops it before the next paid call', async (t) => {
  fake.book = 'real'; t.after(() => { delete fake.book; });
  let calls = 0;
  const { db, engine } = setup(() => { calls++; fake.book = 'paper'; return [{ type: 'tool_call', id: 'c1', name: 'get_cash', args: {} }]; });
  const th = store.createThread(db);
  assert.equal(await waitTurn(db, engine.send({ threadId: th.id, content: 'review' }).turnId), 'failed');
  assert.equal(calls, 1);
  assert.ok(store.eventsAfter(db, th.id, 0).some((e) => e.type === 'turn.failed' && (e.payload as { code?: string }).code === 'BOOK_CHANGED'));
});

test('portfolio tool results name their book; market data does not', async (t) => {
  fake.book = 'paper'; t.after(() => { delete fake.book; });
  const cfg = testConfig(fake), ctx = testCtx(cfg), tools = buildRegistry();
  assert.equal(JSON.parse((await tools.execute('get_cash', {}, ctx)).content).book, 'paper');
  assert.equal(JSON.parse((await tools.execute('get_quote', { symbols: ['NVDA'] }, ctx)).content).book, undefined);
});
