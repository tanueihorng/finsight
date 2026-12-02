import { applyExchangeSuffix, isKnownListingExchange, parseNumberCell, splitCsvLine } from './csv.ts';
import type { StoredAccount } from './model.ts';
import { isCalendarDate } from '../shared/lookthrough.ts';
import { reviewToday } from './review-records.ts';
import type { Reconciliation, ReconciliationRow } from '../shared/reconciliation.ts';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const ASSET = /^(stocks|etfs|equities|adrs)$/i;
const SYMBOL = /^[A-Z0-9]+(?:[.-][A-Z0-9]+)*$/;
const CURRENCY = /^[A-Z]{3}$/;
const usableAmount = (n: number): boolean => Number.isFinite(n) && Math.abs(n) <= Number.MAX_SAFE_INTEGER;

type Balance = { amount: number; line: number };
type Section = { complete: boolean; values: Map<string, Balance> };

function periodDay(value: string): string | undefined {
  const last = value.trim().split(/\s+-\s+|\s+to\s+/i).at(-1) ?? '';
  if (isCalendarDate(last)) return last;
  const match = /^(\w+) (\d{1,2}),? (\d{4})$/.exec(last);
  if (!match) return;
  const month = MONTHS.findIndex((m) => m.toLowerCase() === match[1]!.toLowerCase()) + 1;
  if (!month) return;
  const day = `${match[3]}-${String(month).padStart(2, '0')}-${match[2]!.padStart(2, '0')}`;
  return isCalendarDate(day) ? day : undefined;
}

function parseStatement(csv: unknown) {
  if (typeof csv !== 'string' || !csv.trim() || csv.length > 8_000_000) throw new Error('Choose an IBKR Activity Statement CSV under 8 MB.');
  const rows = csv.replace(/^\uFEFF/, '').split(/\r?\n/).map((line) => splitCsvLine(line));
  const entries = (section: string) => rows.flatMap((row, i) => row[0] === section && row[1] === 'Data' ? [{ row, line: i + 1 }] : []);
  const header = (section: string) => rows.find((row) => row[0] === section && row[1] === 'Header');
  const statement = entries('Statement');
  const periods = statement.filter(({ row }) => row[2] === 'Period');
  const cutoff = periods.length === 1 ? periodDay(periods[0]!.row[3] ?? '') : undefined;
  if (!cutoff) throw new Error('A single, valid statement period is required. Export one English Activity Statement.');
  const accountInfo = entries('Account Information');
  const accounts = accountInfo.filter(({ row }) => row[2] === 'Account');
  const baseCurrency = accountInfo.find(({ row }) => row[2] === 'Base Currency')?.row[3]?.toUpperCase();
  if (accounts.length !== 1 || !/^U\d+$/i.test(accounts[0]!.row[3] ?? '')) {
    throw new Error('Export the Activity Statement for one individual IBKR account.');
  }
  const accountId = accounts[0]!.row[3]!.toUpperCase();
  for (const name of ['Open Positions', 'Cash Report']) {
    const accountCol = header(name)?.findIndex((v) => /^(account|account id)$/i.test(v)) ?? -1;
    if (accountCol >= 0 && entries(name).some(({ row }) => row[accountCol]?.toUpperCase() !== accountId)) {
      throw new Error('The statement includes rows outside its individual IBKR account.');
    }
  }
  const notes: string[] = [];
  const positionHeader = header('Open Positions');
  const cashHeader = header('Cash Report');
  const cashCols = ['Currency', 'Total'].map((name) => cashHeader?.indexOf(name) ?? -1);
  const positionCols = ['Asset Category', 'Currency', 'Symbol', 'Quantity'].map((name) => positionHeader?.indexOf(name) ?? -1);
  const positions: Section = { complete: positionCols.every((i) => i >= 0), values: new Map() };
  const cash: Section = { complete: cashCols.every((i) => i >= 0), values: new Map() };
  if (!positions.complete) notes.push('Open Positions section or required columns unavailable.');
  if (!cash.complete) notes.push('Cash Report section or native-currency total columns unavailable.');

  const instrumentHeader = header('Financial Instrument Information');
  const symbolCol = instrumentHeader?.indexOf('Symbol') ?? -1;
  const marketCol = instrumentHeader?.findIndex((v) => /^(listing exch|listing exchange)$/i.test(v)) ?? -1;
  const exchanges = new Map<string, Set<string>>();
  if (symbolCol >= 0 && marketCol >= 0) {
    for (const { row } of entries('Financial Instrument Information')) {
      const exchange = row[marketCol]?.toUpperCase() ?? '';
      for (const symbol of (row[symbolCol] ?? '').toUpperCase().split(/\s*,\s*/)) {
        if (!symbol || !exchange) continue;
        const values = exchanges.get(symbol) ?? new Set();
        values.add(exchange);
        exchanges.set(symbol, values);
      }
    }
  }
  const put = (section: Section, key: string, amount: number, line: number) => {
    const duplicateKey = key + '\0';
    if (section.values.has(duplicateKey)) return;
    if (section.values.has(key)) {
      section.values.delete(key);
      section.values.set(duplicateKey, { amount: 0, line });
      section.complete = false;
      notes.push(`Duplicate balance for ${key} at statement line ${line}.`);
    } else section.values.set(key, { amount, line });
  };
  if (positions.complete) {
    for (const { row, line } of entries('Open Positions')) {
      // A Summary is the closing position. Lot rows are its breakdown.
      if (row[2] === 'Lot') continue;
      const [asset, currency, rawSymbol, quantity] = positionCols.map((i) => row[i] ?? '');
      const amount = parseNumberCell(quantity);
      const symbol = rawSymbol!.toUpperCase(), ccy = currency!.toUpperCase();
      const listings = exchanges.get(symbol);
      const exchange = listings?.size === 1 ? [...listings][0] : undefined;
      const market = exchange && isKnownListingExchange(exchange);
      // Dotted/dashed IBKR tickers can be share classes or already-qualified
      // listings. Require a plain ticker and an explicit supported exchange.
      if (row[2] !== 'Summary' || !ASSET.test(asset!) || !SYMBOL.test(symbol) || /[.-]/.test(symbol) || !market
          || !CURRENCY.test(ccy) || !usableAmount(amount) || amount <= 0) {
        positions.complete = false;
        notes.push(`Unsupported or ambiguous open position at statement line ${line}.`);
        continue;
      }
      put(positions, `${applyExchangeSuffix(symbol, exchange)} · ${ccy}`, amount, line);
    }
  }
  if (cash.complete) {
    let convertedTotal = false;
    for (const { row, line } of entries('Cash Report')) {
      if (!row.slice(2, cashCols[0]).includes('Ending Cash')) continue;
      const ccy = (row[cashCols[0]!] ?? '').toUpperCase();
      if (ccy === 'BASE CURRENCY SUMMARY') { convertedTotal = true; continue; }
      const amount = parseNumberCell(row[cashCols[1]!]);
      if (!CURRENCY.test(ccy) || !usableAmount(amount)) {
        cash.complete = false;
        notes.push(`Unusable ending cash at statement line ${line}.`);
        continue;
      }
      put(cash, ccy, amount, line);
    }
    if (!cash.values.size) {
      cash.complete = false;
      notes.push('No native-currency Ending Cash totals were found.');
    } else if (convertedTotal && !baseCurrency) {
      cash.complete = false;
      notes.push('The converted cash summary cannot establish the native base-currency balance.');
    }
  }
  // IBKR lists every currency it holds. A missing base-currency row only matters
  // when FinSight holds that currency; reconcileStatement decides.
  const baseUnlisted = cash.complete && baseCurrency && CURRENCY.test(baseCurrency) && !cash.values.has(baseCurrency) ? baseCurrency : undefined;
  return { cutoff, positions, cash, notes, baseUnlisted };
}

function rowsFor(broker: Section, local: Map<string, number>, localComplete: boolean, tolerance: number, zeroWhenAbsent = false): ReconciliationRow[] {
  const keys = [...new Set([...broker.values.keys(), ...local.keys()])].sort();
  return keys.flatMap((key) => {
    if (key.endsWith('\0') || broker.values.has(key + '\0')) return [];
    const source = broker.values.get(key);
    const a = source?.amount ?? null;
    // FinSight drops a cash currency once it reaches zero; IBKR may still list it at 0.
    const b = local.get(key) ?? (zeroWhenAbsent && localComplete && a === 0 ? 0 : null);
    if ((a === null && !broker.complete) || (b === null && !localComplete)) return [];
    const difference = a !== null && b !== null ? b - a : null;
    const status = a === null ? 'FinSight only' : b === null ? 'broker only'
      : Math.abs(difference!) <= tolerance ? 'match' : 'difference';
    return [{ key, broker: a, finsight: b, difference, status, statementLine: source?.line ?? null }];
  });
}

export function reconcileStatement(account: StoredAccount, csv: unknown, localCutoff: unknown, confirmed: unknown, now = new Date()): Reconciliation {
  if (!isCalendarDate(localCutoff) || localCutoff > now.toISOString().slice(0, 10) || confirmed !== true) {
    throw new Error('Confirm the date your current FinSight balances represent.');
  }
  const statement = parseStatement(csv);
  const result: Reconciliation = {
    account: { id: account.id, name: account.name }, statementCutoff: statement.cutoff, localCutoff,
    comparedAt: now.toISOString(), status: 'unavailable', notes: statement.notes, positions: [], cash: [],
  };
  // Imports store UTC midnight; manual entries store the actual time. A time is
  // after the cutoff if its UTC or local calendar day is, so neither slips through.
  const after = (t: unknown) => typeof t === 'number' && Number.isFinite(t)
    && (new Date(t).toISOString().slice(0, 10) > localCutoff || reviewToday(new Date(t)) > localCutoff);
  const laterActivity = account.transactions.some(({ time }) => after(time))
    || account.positions.some(({ lots }) => lots.some(({ t }) => after(t)))
    || account.dividends.some(({ date }) => isCalendarDate(date) && date > localCutoff);
  if (localCutoff !== statement.cutoff || laterActivity) {
    result.notes.push(localCutoff !== statement.cutoff ? 'Statement cutoff does not match the confirmed FinSight cutoff.'
      : 'FinSight contains later activity. Historical positions and cash cannot be reconstructed for this cutoff.');
    return result;
  }
  const positions = new Map<string, number>(), cash = new Map<string, number>();
  let positionsComplete = true, cashComplete = true;
  for (const p of account.positions) {
    const key = `${p.symbol} · ${p.currency}`;
    if (!SYMBOL.test(p.symbol) || !CURRENCY.test(p.currency ?? '') || p.quantity <= 0 || !usableAmount(p.quantity)
        || p.lots.some(({ q }) => !Number.isFinite(q) || q <= 0) || positions.has(key)) {
      positionsComplete = false;
      // Any duplicate is ambiguous, including when one row was malformed.
      positions.set(key, NaN);
    } else positions.set(key, p.quantity);
  }
  for (const [key, value] of positions) if (!Number.isFinite(value)) positions.delete(key);
  for (const [ccy, value] of Object.entries(account.cash)) {
    if (!CURRENCY.test(ccy) || !usableAmount(value)) cashComplete = false;
    else cash.set(ccy, value);
  }
  if (statement.baseUnlisted && cash.has(statement.baseUnlisted)) {
    statement.cash.complete = false;
    result.notes.push('The converted cash summary cannot establish the native base-currency balance.');
  }
  if (!positionsComplete) result.notes.push('Some local positions lack a usable quantity or listing/currency identity.');
  if (!cashComplete) result.notes.push('Some local cash entries cannot be compared.');
  result.positions = rowsFor(statement.positions, positions, positionsComplete, 1e-8);
  result.cash = rowsFor(statement.cash, cash, cashComplete, 0.005, true);
  result.status = statement.positions.complete && statement.cash.complete && positionsComplete && cashComplete ? 'compared'
    : result.positions.length || result.cash.length || statement.positions.complete || statement.cash.complete ? 'partial' : 'unavailable';
  return result;
}
