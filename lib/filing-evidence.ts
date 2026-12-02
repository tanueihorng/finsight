import fs from 'node:fs';
import path from 'node:path';
import { cached, cachedWithStatus } from './cache.ts';
import { DATA_DIR } from './config.ts';
import { isCalendarDate } from '../shared/lookthrough.ts';
import type { FilingEvidence, ReviewMetric } from '../shared/thesis-reviews.ts';

const HOUR = 3_600_000;
const FORM = /^10-[QK](?:\/A)?$/;
const CONCEPTS = [
  { name: 'Revenue', tags: ['RevenueFromContractWithCustomerExcludingAssessedTax', 'Revenues', 'SalesRevenueNet'], perShare: false },
  { name: 'Operating income', tags: ['OperatingIncomeLoss'], perShare: false },
  { name: 'Net income', tags: ['NetIncomeLoss'], perShare: false },
  { name: 'Diluted EPS', tags: ['EarningsPerShareDiluted'], perShare: true },
] as const;

// SEC network requests are spaced and capped, shared by calls to this workflow.
let nextRequest = 0;
async function sec(pathname: string, host = 'data.sec.gov'): Promise<unknown> {
  let userAgent = process.env.EDGAR_USER_AGENT;
  if (!userAgent) {
    try {
      const config = JSON.parse(fs.readFileSync(path.join(process.env.AGENT_HOME || path.join(DATA_DIR, 'agent'), 'config.json'), 'utf8'));
      if (typeof config?.edgarUserAgent === 'string') userAgent = config.edgarUserAgent;
    } catch { /* manual evidence remains available */ }
  }
  if (!userAgent || !/[^\s@]+@[^\s@]+\.[^\s@]+/.test(userAgent)) {
    throw new Error('Set EDGAR_USER_AGENT or Kestrel’s edgarUserAgent to a descriptive value with a contact email, or enter filing evidence manually.');
  }
  const turn = Math.max(nextRequest, Date.now());
  if (turn - Date.now() > 2000) throw new Error('EDGAR requests are busy. Try again shortly.');
  nextRequest = turn + 250;
  if (turn > Date.now()) await new Promise((resolve) => setTimeout(resolve, turn - Date.now()));
  const response = await fetch(`https://${host}${pathname}`, { headers: { 'User-Agent': userAgent, Accept: 'application/json' },
    signal: AbortSignal.timeout(15_000), redirect: 'error' });
  if (!response.ok) throw new Error(`EDGAR returned HTTP ${response.status}. You can enter the filing evidence manually.`);
  return response.json();
}

interface Filing { form: string; acc: string; filed: string; end: string; document: string }
export function extractFiling(submissions: unknown): Filing {
  const rows = (submissions as { filings?: { recent?: Record<string, unknown[]> } })?.filings?.recent;
  if (Array.isArray(rows?.form)) {
    const index = rows.form.findIndex((form) => typeof form === 'string' && FORM.test(form));
    if (index >= 0) {
      const form = rows.form[index] as string, acc = rows.accessionNumber?.[index];
      const filed = rows.filingDate?.[index], end = rows.reportDate?.[index], document = rows.primaryDocument?.[index];
      if (typeof acc === 'string' && /^\d{10}-\d{2}-\d{6}$/.test(acc) && isCalendarDate(filed) && isCalendarDate(end)
          && end <= filed && typeof document === 'string' && /^[A-Za-z0-9_-]+\.html?$/.test(document)) return { form, acc, filed, end, document };
    }
  }
  throw new Error('EDGAR did not return a usable recent 10-Q or 10-K for this ticker.');
}

export function filingMetrics(filing: Filing, raw: unknown): Pick<FilingEvidence, 'metrics' | 'notes'> {
  type Fact = { accn?: string; end?: string; start?: string; val?: number; form?: string; filed?: string };
  const facts = (raw as { facts?: { 'us-gaap'?: Record<string, { units?: Record<string, Fact[]> }> } })?.facts?.['us-gaap'];
  const metrics: ReviewMetric[] = [], notes: string[] = [];
  for (const { name, tags, perShare } of CONCEPTS) {
    let selected: ReviewMetric | undefined;
    for (const tag of tags) {
      const amounts = facts?.[tag]?.units;
      if (!amounts || typeof amounts !== 'object') continue;
      const candidates = new Map<string, ReviewMetric>();
      for (const [unit, rows] of Object.entries(amounts)) {
        if (!(perShare ? /^[A-Z]{3}\/shares$/ : /^[A-Z]{3}$/).test(unit) || !Array.isArray(rows)) continue;
        for (const row of rows) {
          if (row?.accn !== filing.acc || row.end !== filing.end || row.form !== filing.form || row.filed !== filing.filed || !isCalendarDate(row.start)
              || typeof row.val !== 'number' || !Number.isFinite(row.val) || Math.abs(row.val) > Number.MAX_SAFE_INTEGER) continue;
          const span = (Date.parse(filing.end) - Date.parse(row.start)) / 86_400_000;
          const annual = filing.form.startsWith('10-K');
          if (annual ? span < 350 || span > 380 : span < 75 || span > 105) continue;
          candidates.set(`${unit}:${row.start}:${row.val}`, { name, value: row.val, unit: perShare ? 'Currency/share' : 'Currency',
            currency: unit.slice(0, 3), start: row.start, end: filing.end, period: annual ? 'Fiscal year' : 'Quarter', concept: tag, assumption: '', trigger: null });
        }
      }
      if (candidates.size === 1) { selected = candidates.values().next().value; break; }
      if (candidates.size > 1) break; // Ambiguous preferred concept, never fall back silently.
    }
    if (selected) metrics.push(selected);
    else notes.push(`${name} lacks an unambiguous same-filing value for the reporting period.`);
  }
  return { metrics, notes };
}

export async function latestFiling(symbol: string): Promise<FilingEvidence> {
  // Offline browser runs never contact EDGAR.
  if (process.env.FINSIGHT_FAKE_MARKET === '1') {
    if (symbol !== 'AAPL') throw new Error('This offline fixture is available for AAPL only.');
    return { title: 'AAPL synthetic 10-Q', url: 'https://example.test/aapl/q2', filed: '2025-07-30', restatement: false,
      retrievedAt: new Date().toISOString(), notes: [],
      metrics: [{ name: 'Revenue', value: 95, unit: 'Currency', currency: 'USD', start: '2025-04-01', end: '2025-06-30',
        period: 'Quarter', concept: 'Revenues', assumption: '', trigger: null }] };
  }
  const result = await cachedWithStatus(`review-filing:${symbol}`, 15 * 60_000, async () => {
    const tickers = await cached('review-edgar-tickers', 24 * HOUR, () => sec('/files/company_tickers.json', 'www.sec.gov'));
    const entry = Object.values((tickers ?? {}) as Record<string, { ticker?: string; cik_str?: number }>).find((r) => typeof r?.ticker === 'string' && r.ticker.replace('.', '-') === symbol);
    if (!Number.isSafeInteger(entry?.cik_str) || entry!.cik_str! <= 0) throw new Error('No matching SEC registrant for this ticker.');
    const cik = String(entry!.cik_str).padStart(10, '0');
    const filing = extractFiling(await sec(`/submissions/CIK${cik}.json`));
    const data = await sec(`/api/xbrl/companyfacts/CIK${cik}.json`);
    return { title: `${symbol} ${filing.form}`, url: `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${filing.acc.replace(/-/g, '')}/${filing.document}`,
      filed: filing.filed, restatement: filing.form.endsWith('/A'), retrievedAt: new Date().toISOString(), ...filingMetrics(filing, data) };
  });
  if (result.cache.status === 'stale-fallback') {
    return { ...result.value, notes: ['EDGAR could not refresh. These figures came from the previous retrieval.', ...result.value.notes] };
  }
  return result.value;
}
