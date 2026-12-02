import { z } from 'zod';

const dayMs = 86_400_000;
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((date) => {
  const ms = Date.parse(date);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === date;
});
const amount = z.number().finite().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER);
const nonnegative = amount.min(0);
const annualRow = z.object({ start: day, end: day, filed: day, accession: z.string().regex(/^\d{10}-\d{2}-\d{6}$/),
  operatingCash: amount, capex: nonnegative.nullable(), stockComp: nonnegative.nullable(), netIncome: amount.nullable(), depreciation: nonnegative.nullable() });
const inputsSchema = z.object({ unit: z.literal('USD'), annual: z.array(annualRow).max(3),
  shares: z.object({ value: nonnegative.positive(), asOf: day, filed: day.nullable(), classes: z.number().int().nonnegative(), basis: z.string().optional() }).nullable() });

type Fact = { start?: string; end: string; filed?: string; accn?: string; form?: string; val: number };
type Facts = Record<string, { units?: Record<string, Fact[]> }>;
export type FilingAssumptions = { maintenance: [number, number]; workingCapital: [number, number]; filing: string };
export type WarrenRequest = { ticker: string; margin?: number; hurdle?: number; owner?: FilingAssumptions };

export function secDocument(x: unknown): string {
  return typeof x === 'string' && /^https:\/\/www\.sec\.gov\/Archives\/edgar\/data\/\d+\/\d+\/[A-Za-z0-9_.-]+$/.test(x) ? x : '';
}

const numeric = (raw: string | undefined) => raw && /^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(raw) ? Number(raw) : NaN;
function range(raw?: string): [number, number] | undefined {
  const pair = raw?.split(':').map(numeric);
  return pair?.length === 2 && Number.isFinite(pair[0]) && Number.isFinite(pair[1]) && pair[0]! <= pair[1]!
    && pair[1]! * 1e6 <= Number.MAX_SAFE_INTEGER ? [pair[0]! * 1e6, pair[1]! * 1e6] : undefined;
}

export function parseWarrenRequest(content: string): WarrenRequest | undefined {
  const [command, symbol, ...args] = content.trim().split(/\s+/);
  if (command?.toLowerCase() !== '/warren' || !/^\$?[A-Z]{1,6}(?:-[A-Z])?$/i.test(symbol ?? '') || args.length % 2) return;
  const options = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i]!, value = args[i + 1]!;
    if (!['--margin', '--hurdle', '--maintenance', '--working-capital', '--filing'].includes(flag) || options.has(flag)) return;
    options.set(flag, value);
  }
  const margin = numeric(options.get('--margin')), hurdle = numeric(options.get('--hurdle'));
  if ((options.has('--margin') && !(margin >= 0 && margin <= 90)) || (options.has('--hurdle') && !(hurdle >= 5 && hurdle <= 25))) return;
  const ownerFlags = ['--maintenance', '--working-capital', '--filing'].some((f) => options.has(f));
  const maintenance = range(options.get('--maintenance')), workingCapital = range(options.get('--working-capital'));
  const filing = secDocument(options.get('--filing'));
  if (ownerFlags && (!maintenance || !workingCapital || !filing)) return;
  return { ticker: symbol!.replace(/^\$/, '').toUpperCase(),
    ...(options.has('--margin') ? { margin } : {}), ...(options.has('--hurdle') ? { hurdle } : {}),
    ...(ownerFlags && maintenance && workingCapital ? { owner: { maintenance, workingCapital, filing } } : {}) };
}

const match = (a: Fact, b: Fact) => a.start === b.start && a.end === b.end && a.accn === b.accn && a.filed === b.filed && a.form === b.form;
const allFacts = (gaap: Facts, name: string): Fact[] => {
  const values = gaap[name]?.units?.USD;
  return Array.isArray(values) ? values.filter((v) => v && typeof v === 'object') : [];
};
function valueFrom(gaap: Facts, names: string[], reference: Fact) {
  // Different tags can represent different scopes. Prefer the first complete
  // reported concept; never guess if that concept conflicts within the filing.
  for (const name of names) {
    const values = new Set(allFacts(gaap, name).filter((v) => match(v, reference)).map((v) => v.val));
    if (values.size) return values.size === 1 ? [...values][0]! : null;
  }
  return null;
}

function reportedCapex(gaap: Facts, reference: Fact): number | null {
  const aggregate = 'PaymentsToAcquireProductiveAssets';
  if (allFacts(gaap, aggregate).some((v) => match(v, reference))) return valueFrom(gaap, [aggregate], reference);
  const physical = valueFrom(gaap, ['PaymentsToAcquirePropertyPlantAndEquipment'], reference);
  const intangible = 'PaymentsToAcquireIntangibleAssets';
  const other = allFacts(gaap, intangible).some((v) => match(v, reference)) ? valueFrom(gaap, [intangible], reference) : 0;
  return physical === null || physical < 0 || other === null || other < 0 ? null : physical + other;
}

export function annualOwnerInputs(gaap: Facts, shares: z.input<typeof inputsSchema>['shares'], now = Date.now()) {
  const facts = allFacts(gaap, 'NetCashProvidedByUsedInOperatingActivities')
    .filter((r) => (r.form === '10-K' || r.form === '10-K/A') && day.safeParse(r.start).success
      && day.safeParse(r.end).success && day.safeParse(r.filed).success
      && /^\d{10}-\d{2}-\d{6}$/.test(r.accn ?? '')
      && Date.parse(r.filed!) <= now && r.filed! >= r.end
      && (Date.parse(r.end) - Date.parse(r.start!)) / dayMs >= 350
      && (Date.parse(r.end) - Date.parse(r.start!)) / dayMs <= 378)
    .sort((a, b) => b.end.localeCompare(a.end) || b.filed!.localeCompare(a.filed!));
  const periods = [...new Set(facts.map((f) => f.end))].slice(0, 3);
  const annual: z.infer<typeof annualRow>[] = [];
  for (const period of periods) {
    const same = facts.filter((f) => f.end === period);
    const reference = same[0]!;
    const onLatestFiling = same.filter((f) => f.filed === reference.filed);
    if (onLatestFiling.some((f) => !match(f, reference) || f.val !== reference.val)) continue;
    const parsed = annualRow.safeParse({ start: reference.start, end: reference.end, filed: reference.filed, accession: reference.accn, operatingCash: reference.val,
      capex: reportedCapex(gaap, reference),
      stockComp: valueFrom(gaap, ['ShareBasedCompensation', 'AllocatedShareBasedCompensationExpense'], reference),
      netIncome: valueFrom(gaap, ['NetIncomeLoss'], reference),
      depreciation: valueFrom(gaap, ['DepreciationDepletionAndAmortization', 'DepreciationDepletionAndAmortizationExpense'], reference),
    });
    if (parsed.success) annual.push(parsed.data);
  }
  return { unit: 'USD', annual, shares };
}

type Filing = { form?: unknown; period?: unknown; url?: unknown };
type ValuationArgs = { units: unknown; request: WarrenRequest; filings: Filing[]; now: number; price?: number };
type OwnerCash = { maintenance: [number, number]; workingCapital: [number, number]; filing: string; netIncome: number; depreciation: number };
type CashYear = { period: string; operatingCash: number; capex: number; stockComp: number; afterCapex: number };
type OwnerValue = {
  basis: 'Owner earnings estimate' | 'Reported cash-flow proxy'; currency: 'USD'; period: string;
  shares: NonNullable<z.infer<typeof inputsSchema>['shares']>;
  scenarios: { name: string; annualCash: number; requiredReturn: number; perShare: number }[];
  cashHistory: CashYear[]; ownerAssumptions?: OwnerCash; terminalGrowthPct: 0; netBorrowing: 0;
  marginOfSafety: number | null; targetMargin: number | null; reviewPrice: number | null;
};
export function estimateOwnerValue({ units, request, filings, now, price }: ValuationArgs): OwnerValue | { gap: string } {
  const captured = inputsSchema.safeParse(units);
  if (!captured.success) return { gap: 'Comparable USD annual cash flow and cover-page shares were unavailable.' } as const;
  const { annual, shares } = captured.data;
  const latest = annual[0];
  if (!shares || shares.classes !== 1 || shares.basis || !shares.filed ||
    shares.filed < shares.asOf || Date.parse(shares.filed) > now || Date.parse(shares.asOf) < now - 240 * dayMs
    || !latest || Date.parse(latest.filed) > now || latest.end > latest.filed || Date.parse(latest.end) < now - 548 * dayMs
    || latest.end > shares.asOf) return { gap: 'A recent annual period and a recent matching single-class cover-page share count were required.' } as const;
  // Company facts can lag the filing index. Never price a business on an older
  // fiscal year once a newer annual report has been filed.
  const newer = filings.filter((f) => (f.form === '10-K' || f.form === '10-K/A') && typeof f.period === 'string' && day.safeParse(f.period).success && f.period > latest.end)
    .map((f) => f.period as string).sort().at(-1);
  if (newer) return { gap: `A newer annual report (period ended ${newer}) is not yet in the SEC financial data. The estimate would use fiscal ${latest.end}.` } as const;
  const hurdle = request.hurdle ?? 11;
  let cash: [number, number, number];
  let basis: 'Owner earnings estimate' | 'Reported cash-flow proxy';
  let cashHistory: CashYear[] = [];
  let ownerAssumptions: OwnerCash | undefined;
  if (request.owner) {
    const { maintenance, workingCapital, filing } = request.owner;
    const accession = latest.accession.replace(/-/g, '');
    if (!filings.some((f) => (f.form === '10-K' || f.form === '10-K/A') && f.period === latest.end && secDocument(f.url) === filing)
      || !filing.includes('/' + accession + '/')) return { gap: 'The input source did not match the captured annual filing and period.' } as const;
    if (latest.netIncome === null || latest.depreciation === null || latest.capex === null || maintenance[1] > latest.capex) {
      return { gap: 'The annual filing did not provide aligned earnings, depreciation and total capex that support the maintenance inputs.' } as const;
    }
    const gross = latest.netIncome + latest.depreciation;
    const low = gross - maintenance[1] - workingCapital[1], high = gross - maintenance[0] - workingCapital[0];
    cash = [low, (low + high) / 2, high];
    ownerAssumptions = { maintenance, workingCapital, filing, netIncome: latest.netIncome, depreciation: latest.depreciation };
    basis = 'Owner earnings estimate';
  } else {
    if (annual.length !== 3 || annual.some((r, i) => r.capex === null || r.stockComp === null || r.filed < r.end || Date.parse(r.filed) > now ||
        (i > 0 && Math.abs(Date.parse(annual[i - 1]!.start) - Date.parse(r.end) - dayMs) > 7 * dayMs))) {
      return { gap: 'The proxy needs three consecutive fiscal years with aligned reported cash flow, total capex and stock compensation.' } as const;
    }
    cashHistory = annual.map((r) => ({ period: r.end, operatingCash: r.operatingCash, capex: r.capex!, stockComp: r.stockComp!, afterCapex: r.operatingCash - r.capex! - r.stockComp! }));
    const ordered = cashHistory.map((r) => r.afterCapex).sort((a, b) => a - b);
    cash = [ordered[0]!, Math.min(cashHistory[0]!.afterCapex, ordered[1]!), ordered[1]!];
    basis = 'Reported cash-flow proxy';
  }
  if (cash.some((v) => !Number.isFinite(v) || v <= 0)) return { gap: 'One or more cash-flow scenarios are non-positive. A steady-state range would be misleading.' } as const;
  // Steady-state equity capitalization. Interest is already in the selected
  // equity cash flow; never add enterprise cash or subtract debt again.
  const labels = ['Conservative', 'Central', 'Upper'] as const;
  const scenarios = [hurdle + 2, hurdle, hurdle - 2].map((requiredReturn, i) => ({
    name: labels[i]!, annualCash: cash[i]!, requiredReturn,
    perShare: cash[i]! / (requiredReturn / 100) / shares.value,
  }));
  if (scenarios.some((s) => !Number.isFinite(s.perShare) || s.perShare <= 0)) return { gap: 'The steady-state estimate could not be computed reliably.' } as const;
  const conservative = scenarios[0]!.perShare;
  const marginOfSafety = price !== undefined && Number.isFinite(price) && price > 0 ? 100 * (1 - price / conservative) : null;
  return { basis, currency: 'USD', period: latest.end,
    shares, scenarios, cashHistory, ownerAssumptions, terminalGrowthPct: 0, netBorrowing: 0,
    marginOfSafety: marginOfSafety !== null && Number.isFinite(marginOfSafety) ? marginOfSafety : null,
    targetMargin: request.margin ?? null,
    reviewPrice: request.margin === undefined ? null : Math.floor(conservative * (1 - request.margin / 100) * 100) / 100 } as const;
}
