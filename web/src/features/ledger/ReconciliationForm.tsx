import { useState } from 'react';
import styles from '../../ui/review.module.css';
import { api } from '../../api/client.ts';
import { useAccounts } from '../../api/queries.ts';
import type { Reconciliation, ReconciliationRow } from '../../../../shared/reconciliation.ts';

const show = (v: number | null) => v === null ? '—' : v.toLocaleString(undefined, { maximumFractionDigits: 8 });
const message = { compared: 'Comparison complete', partial: 'Partial comparison', unavailable: 'Comparison unavailable' };

function Balances({ title, rows }: { title: string; rows: ReconciliationRow[] }) {
  return <section aria-label={title}>
    <h3 className="fxr-sub">{title}</h3>
    {rows.length ? <div className={`${styles.scroll} ${styles.responsive}`}><table className={`tbl ${styles.table}`} role="table"><thead role="rowgroup"><tr role="row">
      <th scope="col">Balance</th><th scope="col">IBKR</th><th scope="col">FinSight</th>
      <th scope="col">FinSight − IBKR</th><th scope="col">Result</th>
    </tr></thead><tbody role="rowgroup">{rows.map((row) => <tr key={row.key} role="row">
      <th scope="row" role="rowheader">{row.key}</th>
      <td role="cell"><span aria-hidden="true" className={styles.cellLabel}>IBKR</span>
        <span>{show(row.broker)}{row.statementLine !== null && <small className="dim"> · line {row.statementLine}</small>}</span>
      </td>
      <td role="cell"><span aria-hidden="true" className={styles.cellLabel}>FinSight</span><span>{show(row.finsight)}</span></td>
      <td role="cell"><span aria-hidden="true" className={styles.cellLabel}>Difference</span><span>{show(row.difference)}</span></td>
      <td role="cell" className={row.status === 'match' ? 'up' : 'warn'}>
        <span aria-hidden="true" className={styles.cellLabel}>Result</span><span>{row.status}</span>
      </td>
    </tr>)}</tbody></table></div> : <p className="muted">No rows to compare.</p>}
  </section>;
}

export default function ReconciliationForm() {
  const q = useAccounts();
  const [account, setAccount] = useState('');
  const [file, setFile] = useState<File>();
  const [cutoff, setCutoff] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<Reconciliation>();
  const reset = () => { setResult(undefined); setError(''); setConfirmed(false); };
  async function compare() {
    if (busy || !file || !account || !cutoff || !confirmed) return;
    setError(''); setResult(undefined); setBusy(true);
    try {
      if (file.size > 8_000_000) throw new Error('Choose a statement under 8 MB.');
      const csv = await file.text();
      setResult(await api<Reconciliation>('/api/portfolio/reconcile?account=' + encodeURIComponent(account),
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ csv, cutoff, confirmed }) }));
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  return <form className={styles.editor} onSubmit={(e) => { e.preventDefault(); void compare(); }}>
    <p className="muted">Upload an English IBKR Activity Statement for one account with Open Positions, Financial Instrument Information and Cash Report. Compare against the current FinSight balances.</p>
    <div className={styles.fields}>
      <label>FinSight account<select required value={account} disabled={busy} onChange={(e) => { setAccount(e.target.value); reset(); }}>
        <option value="">Choose an account</option>{q.data?.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
      </select></label>
      <label>FinSight balance date<input required type="date" value={cutoff} disabled={busy} onChange={(e) => { setCutoff(e.target.value); reset(); }} /></label>
    </div>
    <label>IBKR Activity Statement CSV<input required type="file" accept=".csv,text/csv" disabled={busy}
      onChange={(e) => { setFile(e.target.files?.[0]); reset(); }} /></label>
    <label className={styles.check}><input required type="checkbox" checked={confirmed} disabled={busy} onChange={(e) => {
      setConfirmed(e.target.checked); setResult(undefined);
    }} /><span>I confirm the selected account and its current positions and cash reflect this date.</span></label>
    <div className={styles.actions}><button className="mini-btn solid" disabled={!file || !account || !cutoff || !confirmed || busy}>
      {busy ? 'Comparing…' : 'Compare balances'}</button></div>
    {q.isError && <p role="alert" className="down">{q.error.message}</p>}
    {error && <p role="alert" className="down">{error}</p>}
    {result && <div aria-label="Reconciliation report">
      <p role="status"><strong>{message[result.status]}</strong> · {result.account.name}</p>
      <p className="dim">IBKR cutoff {result.statementCutoff} · Confirmed FinSight cutoff {result.localCutoff} · Compared {new Date(result.comparedAt).toLocaleString()}</p>
      {result.notes.length > 0 && <ul className="warn">{result.notes.map((note, i) => <li key={i}>{note}</li>)}</ul>}
      {result.status !== 'unavailable' && <><Balances title="Positions (shares)" rows={result.positions} /><Balances title="Cash by currency" rows={result.cash} /></>}
    </div>}
  </form>;
}
