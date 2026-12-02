import test from 'node:test';
import assert from 'node:assert/strict';
import { runWarren, warrenTicker } from '../src/chat/warren.ts';
import type { StepResult } from '../src/brains/types.ts';
import { warrenChallenge, warrenDraft, warrenFixture } from './fixtures/warren.ts';

const now = Date.parse('2026-12-02T06:00:00Z');
const model = (value: unknown): StepResult => ({
  blocks: [{ type: 'text', text: JSON.stringify(value) }],
  stopReason: 'end', usage: { inputTokens: 100, outputTokens: 50 },
});

test('Warren command accepts one explicitly selected ticker', () => {
  assert.equal(warrenTicker('/warren aapl'), 'AAPL');
  assert.equal(warrenTicker('/Warren $BRK-B'), 'BRK-B');
  for (const input of ['/warren', '/warren AAPL MSFT', '/warren VOD.L', '/warrens AAPL', 'Tell me about /warren']) assert.equal(warrenTicker(input), undefined);
});

function options() {
  const data = warrenFixture(now);
  const tools: string[] = [], stages: string[] = [];
  return {
    data, tools, stages,
    run: {
      ticker: 'AAPL', now, signal: new AbortController().signal,
      call: async (name: string, args: Record<string, unknown>) => {
        tools.push(name);
        assert.deepEqual(name === 'get_quote' ? args.symbols : args.ticker, name === 'get_quote' ? ['AAPL'] : 'AAPL');
        return { ok: true, content: JSON.stringify(data[name as keyof typeof data]) };
      },
      analyze: async (stage: string, instruction: string, messages: {blocks: unknown[]}[]) => {
        stages.push(stage);
        assert.match(instruction, /untrusted data/);
        assert.match(JSON.stringify(messages), /renewal/i);
        return model(stage === 'underwriting' ? warrenDraft : warrenChallenge);
      },
      progress: (_: string) => {},
    },
  };
}

test('collects one source packet and challenges an underwriting before publishing Wait', async () => {
  const f = options();
  const memo = await runWarren(f.run);
  assert.deepEqual(f.tools, ['get_quote', 'edgar_filings', 'edgar_financials', 'edgar_recent_8k', 'dcf_valuation']);
  assert.deepEqual(f.stages, ['underwriting', 'challenge']);
  assert.match(memo, /sec\.gov\/Archives.*exhibit\.htm/);
  for (const phrase of ['**Wait**', '17% first-year growth', 'Strongest counterargument', 'What would change the thesis', 'maintenance investment']) assert.ok(memo.includes(phrase), memo);
});

test('stale quote, lender profile and changed share class withhold unsupported valuation', async () => {
  for (const kind of ['stale', 'cache revalidating', 'lender', 'different class']) {
    const f = options();
    if (kind === 'stale') f.data.get_quote.quotes[0]!.marketTime = Date.parse('2026-11-01T00:00:00Z');
    if (kind === 'cache revalidating') Object.assign(f.data.get_quote.quotes[0]!, { cache: { status: 'stale-revalidating' } });
    if (kind === 'lender') f.data.edgar_filings.profile.sic = '6021';
    if (kind === 'different class') {
      f.data.dcf_valuation.price.symbol = 'AAPL-B';
      f.data.edgar_financials.ownerCashInputs.shares.classes = 2;
    }
    const memo = await runWarren({ ...f.run, analyze: async (stage) => model(stage === 'underwriting' ? warrenDraft : {
      ...warrenChallenge, disposition: 'Research further',
      rationale: { kind: 'Judgment', text: 'Renewal evidence merits further examination.', evidence: ['earnings'] },
    }) });
    if (kind === 'stale' || kind === 'cache revalidating') {
      assert.match(memo, /Intrinsic value per share/);
      assert.match(memo, /Margin of safety requires a fresh comparable quote/);
    }
    assert.match(memo, /\*\*Insufficient evidence\*\*/);
    assert.doesNotMatch(memo, /17%/);
    assert.equal(f.tools.includes('dcf_valuation'), kind === 'different class');
  }
});

test('a different issuer prevents analysis and an uncaptured numeric claim is discarded', async () => {
  const mismatch = options();
  mismatch.data.edgar_financials.cik = '0000000002';
  assert.match(await runWarren(mismatch.run), /did not establish a common issuer/);
  assert.deepEqual(mismatch.stages, []);
  const f = options();
  const memo = await runWarren({ ...f.run, analyze: async () => model({ ...warrenDraft,
    business: { kind: 'Observation', text: 'Revenue is USD 12345678 per year.', evidence: ['financials'] } }) });
  assert.match(memo, /underwriting did not pass evidence validation/);
  assert.doesNotMatch(memo, /12345678/);
});

test('stopping before the first capture finishes prevents follow-up tools or model calls', async () => {
  const f = options();
  const controller = new AbortController();
  await assert.rejects(runWarren({ ...f.run, signal: controller.signal, call: async (name, args) => {
    controller.abort();
    return f.run.call(name, args);
  } }), { name: 'AbortError' });
  assert.deepEqual(f.tools, ['get_quote']);
  assert.deepEqual(f.stages, []);
});

test('captures a supported Pass outcome and can stop at the challenge budget', async () => {
  const f = options();
  const pass = await runWarren({ ...f.run, analyze: async (stage) => model(stage === 'underwriting' ? warrenDraft : {
    ...warrenChallenge, disposition: 'Pass',
    rationale: { kind: 'Judgment', text: 'The disclosed maintenance burden and competitor discounts make the business too fragile.', evidence: ['earnings'] },
  }) });
  assert.match(pass, /\*\*Pass\*\*/);
  const limited = await runWarren({ ...f.run, analyze: async (stage) => stage === 'underwriting' ? model(warrenDraft) : null });
  assert.match(limited, /challenge did not pass evidence validation/);
  assert.doesNotMatch(limited, /\*\*Wait\*\*/);
});

test('the deterministic price check can keep the review at Wait despite an optimistic challenge', async () => {
  const f = options();
  const memo = await runWarren({ ...f.run, request: { ticker: 'AAPL', margin: 25 },
    analyze: async (stage) => model(stage === 'underwriting' ? warrenDraft : { ...warrenChallenge, disposition: 'Research further' }) });
  assert.match(memo, /\*\*Wait\*\* · The current quote misses the margin of safety you specified/);
});

test('a requested margin of safety that cannot be tested never yields Research further', async () => {
  const optimistic = { ...warrenChallenge, disposition: 'Research further',
    rationale: { kind: 'Judgment', text: 'Renewal evidence merits further examination.', evidence: ['earnings'] } };
  for (const kind of ['stale quote', 'no intrinsic range']) {
    const f = options();
    // A cheap price would pass the margin if it were tested.
    f.data.get_quote.quotes[0]!.price = 10;
    f.data.dcf_valuation.price.price = 10;
    if (kind === 'stale quote') f.data.get_quote.quotes[0]!.marketTime = Date.parse('2026-11-01T00:00:00Z');
    else f.data.edgar_financials.ownerCashInputs.shares.classes = 2;
    const memo = await runWarren({ ...f.run, request: { ticker: 'AAPL', margin: 25 },
      analyze: async (stage) => model(stage === 'underwriting' ? warrenDraft : optimistic) });
    assert.match(memo, /\*\*Insufficient evidence\*\* · Your 25% margin of safety could not be tested/, kind);
    assert.doesNotMatch(memo, /\*\*Research further\*\*/);
  }
});

test('a cited figure that is 100 times the source value is rejected', async () => {
  const f = options();
  const memo = await runWarren({ ...f.run, analyze: async () => model({ ...warrenDraft,
    business: { kind: 'Observation', text: 'Revenue was USD 60,000 in the latest year.', evidence: ['financials'] } }) });
  assert.match(memo, /underwriting did not pass evidence validation/);
  assert.doesNotMatch(memo, /60,000/);
});
