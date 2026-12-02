import test from 'node:test';
import assert from 'node:assert/strict';
import { annualOwnerInputs, estimateOwnerValue, parseWarrenRequest } from '../src/chat/warren-value.ts';
import { warrenFixture } from './fixtures/warren.ts';

const now = Date.parse('2026-12-02T06:00:00Z');
const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-7, `${a} != ${b}`);
const fixture = () => {
  const data = warrenFixture(now);
  return { units: data.edgar_financials.ownerCashInputs, filings: data.edgar_filings.filings, now, price: 150 };
};

test('accepts optional hurdle and margin, and requires complete bounded owner inputs', () => {
  assert.deepEqual(parseWarrenRequest('/warren AAPL --margin 25 --hurdle 12.5'), { ticker: 'AAPL', margin: 25, hurdle: 12.5 });
  for (const s of ['--margin 91', '--hurdle 4', '--margin 0 --margin 25', '--maintenance 8:12', '--margin NaN', '--margin 1e1', '--unknown 4']) {
    assert.equal(parseWarrenRequest('/warren AAPL ' + s), undefined, s);
  }
  const { filings } = fixture();
  const option = `--filing ${filings[0]!.url}`;
  assert.equal(parseWarrenRequest(`/warren AAPL --maintenance 12:8 --working-capital 0:2 ${option}`), undefined);
  assert.deepEqual(parseWarrenRequest(`/warren AAPL --maintenance 8:12 --working-capital 1:3 ${option}`)?.owner?.maintenance, [8e6, 12e6]);
});

test('steady-state USD equity scenarios use aligned three-year FCF, not enterprise adjustments', () => {
  const f = fixture();
  const value = estimateOwnerValue({ ...f, request: { ticker: 'AAPL', margin: 25 } });
  assert.ok('basis' in value);
  assert.equal(value.basis, 'Reported cash-flow proxy');
  assert.deepEqual(value.scenarios.map((s) => s.annualCash), [90e6, 100e6, 100e6]);
  assert.deepEqual(value.scenarios.map((s) => s.requiredReturn), [13, 11, 9]);
  close(value.scenarios[0]!.perShare, 69.23076923);
  close(value.scenarios[1]!.perShare, 90.909090909);
  close(value.scenarios[2]!.perShare, 111.11111111);
  close(value.marginOfSafety!, -116.666666667);
  assert.equal(value.reviewPrice, 51.92);
  assert.ok(value.reviewPrice! <= value.scenarios[0]!.perShare * .75);
  const noQuote = estimateOwnerValue({ ...f, price: undefined, request: { ticker: 'AAPL' } });
  assert.ok('basis' in noQuote);
  assert.equal(noQuote.marginOfSafety, null);
  const ownerReturn = estimateOwnerValue({ ...f, request: { ticker: 'AAPL', hurdle: 12 } });
  assert.ok('basis' in ownerReturn);
  assert.deepEqual(ownerReturn.scenarios.map((s) => s.requiredReturn), [14, 12, 10]);
});

test('only filing-linked maintenance and working capital activate owner earnings', () => {
  const f = fixture(), filing = f.filings[0]!.url;
  const assumptions = parseWarrenRequest(`/warren AAPL --maintenance 8:12 --working-capital 1:3 --filing ${filing}`)!;
  const value = estimateOwnerValue({ ...f, request: assumptions });
  assert.ok('basis' in value);
  assert.equal(value.basis, 'Owner earnings estimate');
  assert.deepEqual(value.scenarios.map((s) => s.annualCash), [95e6, 98e6, 101e6]);
  close(value.scenarios[0]!.perShare, 73.0769230769);
  assert.equal(value.ownerAssumptions?.filing, filing);
  const wrong = estimateOwnerValue({ ...f, request: { ticker: 'AAPL', owner: { ...assumptions.owner!, filing: filing.replace('example', 'other') } } });
  assert.ok('gap' in wrong);
  assert.match(wrong.gap, /source did not match/);
  f.units.annual[0]!.capex = 9e6;
  const tooHigh = estimateOwnerValue({ ...f, request: assumptions });
  assert.ok('gap' in tooHigh);
  assert.match(tooHigh.gap, /do not support|supports?|maintenance inputs/);
});

test('a newer annual report missing from the financial data withholds the estimate', () => {
  const f = fixture();
  const filing = f.filings[0]!.url;
  const year = Number(f.units.annual[0]!.end.slice(0, 4)) + 1;
  const filings = [{ form: '10-K', filed: `${year + 1}-02-10`, period: `${year}-12-31`, url: filing.replace('000000000125000001', '000000000126000001') }, ...f.filings];
  const owner = parseWarrenRequest(`/warren AAPL --maintenance 8:12 --working-capital 1:3 --filing ${filing}`)!;
  for (const request of [{ ticker: 'AAPL' }, owner]) {
    const value = estimateOwnerValue({ ...f, filings, now: Date.parse(`${year + 1}-02-20T00:00:00Z`), request });
    assert.ok('gap' in value);
    assert.match(value.gap, new RegExp(`newer annual report \\(period ended ${year}-12-31\\)`));
  }
  // An amendment to an older year does not block the current one.
  const amended = [{ form: '10-K/A', filed: f.units.annual[0]!.filed, period: f.units.annual[1]!.end, url: filing }, ...f.filings];
  assert.ok('basis' in estimateOwnerValue({ ...f, filings: amended, request: { ticker: 'AAPL' } }));
});

test('missing years, weak cash flow and incomparable shares withhold the price range', () => {
  const request = { ticker: 'AAPL' };
  const f = fixture();
  f.units.annual[1]!.operatingCash = 1e6;
  const loss = estimateOwnerValue({ ...f, request });
  assert.ok('gap' in loss);
  assert.match(loss.gap, /non-positive/);
  const gap = fixture();
  gap.units.annual.splice(1, 1);
  assert.ok('gap' in estimateOwnerValue({ ...gap, request }));
  const shares = fixture();
  shares.units.shares.classes = 2;
  assert.ok('gap' in estimateOwnerValue({ ...shares, request }));
});

test('annual extraction rejects different accession, wrong currency, stub and ambiguous same-report amounts', () => {
  const source = fixture();
  const r = source.units.annual[0]!;
  const fact = { start: r.start, end: r.end, filed: r.filed, accn: r.accession, form: '10-K', val: r.operatingCash };
  const gaap = {
    NetCashProvidedByUsedInOperatingActivities: { units: { USD: [fact, { ...fact, start: '2025-06-30' }] } },
    PaymentsToAcquirePropertyPlantAndEquipment: { units: { USD: [{ ...fact, val: 20e6, accn: '0000000001-25-000002' }], CAD: [{ ...fact, val: 1e6 }] } },
    ShareBasedCompensation: { units: { USD: [{ ...fact, val: 10e6 }, { ...fact, val: 11e6 }] } },
    DepreciationDepletionAndAmortization: { units: { USD: [{ ...fact, val: 20e6 }] } },
  };
  const out = annualOwnerInputs(gaap, source.units.shares, now);
  assert.equal(out.annual.length, 1);
  assert.equal(out.annual[0]!.capex, null);
  assert.equal(out.annual[0]!.stockComp, null);
  assert.equal(out.annual[0]!.depreciation, 20e6);
});

test('aggregate productive capex takes precedence over separately reported spending', () => {
  const { units } = fixture();
  const r = units.annual[0]!;
  const ref = { start: r.start, end: r.end, filed: r.filed, accn: r.accession, form: '10-K' };
  const entry = (val: number) => ({ units: { USD: [{ ...ref, val }] } });
  const gaap = {
    NetCashProvidedByUsedInOperatingActivities: entry(r.operatingCash),
    PaymentsToAcquirePropertyPlantAndEquipment: entry(20e6),
    PaymentsToAcquireIntangibleAssets: entry(5e6),
  };
  assert.equal(annualOwnerInputs(gaap, units.shares, now).annual[0]!.capex, 25e6);
  assert.equal(annualOwnerInputs({ ...gaap, PaymentsToAcquireProductiveAssets: entry(28e6) }, units.shares, now).annual[0]!.capex, 28e6);
});
