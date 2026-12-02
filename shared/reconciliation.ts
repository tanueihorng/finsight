export interface ReconciliationRow {
  key: string;
  broker: number | null;
  finsight: number | null;
  difference: number | null;
  status: 'match' | 'difference' | 'broker only' | 'FinSight only';
  statementLine: number | null;
}
export interface Reconciliation {
  account: { id: string; name: string };
  statementCutoff: string;
  localCutoff: string;
  comparedAt: string;
  status: 'compared' | 'partial' | 'unavailable';
  notes: string[];
  positions: ReconciliationRow[];
  cash: ReconciliationRow[];
}
