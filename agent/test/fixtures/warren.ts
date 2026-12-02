// Fictional data for the Kestrel unit and real-backend browser tests.
const CIK = '0000000001';
export const warrenFixture = (now: number, symbol = 'AAPL') => {
  const stamp = new Date(now).toISOString();
  const date = new Date(now);
  const lastYear = date.getUTCFullYear() - (date.getUTCMonth() >= 2 ? 1 : 2);
  const accession = '0000000001-25-000001';
  const annual = [130e6, 140e6, 120e6].map((operatingCash, i) => ({
    start: `${lastYear - i}-01-01`, end: `${lastYear - i}-12-31`, filed: `${lastYear - i + 1}-02-15`, accession,
    operatingCash, capex: 20e6, stockComp: 10e6, netIncome: 90e6, depreciation: 20e6,
  }));
  return {
    get_quote: { asOf: stamp, quotes: [{ symbol, type: 'EQUITY', currency: 'USD', price: 150, marketTime: now }] },
    edgar_filings: { cik: CIK, retrievedAt: stamp, profile: { sic: '3571', exchanges: ['Nasdaq'], tickers: [symbol] },
      filings: [{ form: '10-K', filed: annual[0]!.filed, period: annual[0]!.end, url: 'https://www.sec.gov/Archives/edgar/data/1/000000000125000001/example.htm' }] },
    edgar_financials: { cik: CIK, taxonomy: 'us-gaap', retrievedAt: stamp, ownerCashInputs: {
      unit: 'USD', annual, shares: { value: 10_000_000, classes: 1, filed: stamp.slice(0, 10), asOf: stamp.slice(0, 10) },
    },
      concepts: { Revenues: { unit: 'USD', annual: [{ value: 600, end: '2024-12-31' }] } } },
    edgar_recent_8k: { cik: CIK, retrievedAt: stamp, reports: [{ form: '8-K', filed: '2025-05-01', url: 'https://www.sec.gov/Archives/edgar/data/1/000000000125000002/exhibit.htm', text:
      'Renewal revenue remained stable. Management disclosed higher spending on maintenance and warned that competitors are discounting.' }] },
    dcf_valuation: { cik: CIK, status: 'ok', price: { symbol, price: 150, currency: 'USD', marketTime: stamp }, retrievedAt: stamp,
      inputs: { shares: { classes: 1 }, discountRatePct: 9, terminalGrowthPct: 2.5, years: 10 }, reverseDcf: { impliedFirstYearGrowthPct: 17 } },
  };
};

export const warrenDraft = {
  business: { kind: 'Observation', text: 'Recurring renewals support the operating business.', evidence: ['earnings'] },
  moat: { kind: 'Judgment', text: 'Stable renewals suggest customer retention. Competitor discounting makes the durability uncertain.', evidence: ['earnings'] },
  management: { kind: 'Evidence gap', text: 'Management disclosed rising maintenance spending. Its returns on new investment need more evidence.', evidence: ['earnings'] },
  resilience: { kind: 'Evidence gap', text: 'The captured revenue record offers limited evidence about debt resilience.', evidence: ['financials'] },
};
export const warrenChallenge = {
  rationale: { kind: 'Judgment', text: 'Stable renewals alone do not justify the growth the current quote implies.', evidence: ['earnings', 'valuation'] },
  counterargument: { kind: 'Judgment', text: 'Higher maintenance spending and competing discounts could impair cash generation.', evidence: ['earnings'] },
  disposition: 'Wait',
  changeMind: 'Reassess when the issuer discloses renewal rates and maintenance investment separately.',
};
