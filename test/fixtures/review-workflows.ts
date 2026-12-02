export const CUTOFF = '2025-06-30';
export function statement({ positionQuantity = '10', cash = '500', extraPositions = '', extraInstruments = '' } = {}) {
  return [
    'Statement,Header,Field Name,Field Value',
    'Statement,Data,Title,Activity Statement',
    'Statement,Data,Period,"June 1, 2025 - June 30, 2025"',
    'Account Information,Header,Field Name,Field Value',
    'Account Information,Data,Account,U0000000',
    'Account Information,Data,Base Currency,USD',
    'Open Positions,Header,DataDiscriminator,Asset Category,Currency,Symbol,Quantity,Mult,Cost Price',
    `Open Positions,Data,Summary,Stocks,USD,AAPL,${positionQuantity},1,100`,
    extraPositions,
    'Cash Report,Header,Currency Summary,Currency,Total,Securities,Futures',
    'Cash Report,Data,Ending Cash,Base Currency Summary,10000,10000,0',
    `Cash Report,Data,Ending Cash,USD,${cash},0,0`,
    'Cash Report,Data,Ending Settled Cash,USD,123,123,0',
    'Cash Report,Data,Ending Cash,SGD,100,100,0',
    'Financial Instrument Information,Header,Asset Category,Symbol,Description,Conid,Security ID,Underlying,Listing Exch',
    'Financial Instrument Information,Data,Stocks,AAPL,Fictional Test Equity,0,EXAMPLE,AAPL,NASDAQ',
    extraInstruments,
  ].filter(Boolean).join('\n');
}

export const WAIT = 'D-20250101-001';
export const EXECUTED = 'D-20250102-001';
export const WAIT_RECORD = `## ${WAIT} — Wait for reporting\nUser decision: Keep waiting.\nExecution: None.\nRationale: Wait for a new period.\n`;
export const EXECUTED_RECORD = `## ${EXECUTED} — Synthetic execution\nUser decision: Buy test shares.\nExecution: Recorded fill in the test ledger.\nRationale: Check the next update.\n`;
