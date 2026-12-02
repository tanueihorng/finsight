import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client.ts';
import styles from '../../ui/review.module.css';
import { PERIODS, UNITS } from '../../../../shared/thesis-reviews.ts';
import type { FilingEvidence, MetricComparison, ReviewEvidence, ReviewMetric, SavedThesisReview, ThesisReviewDraft, ThesisReviewHistory } from '../../../../shared/thesis-reviews.ts';

type MetricDraft = Omit<ReviewMetric, 'value' | 'trigger'> & { value: string; op: '' | '<=' | '>='; threshold: string };
type EvidenceDraft = Omit<ReviewEvidence, 'metrics'> & { metrics: MetricDraft[] };
const blank = (assumption = ''): MetricDraft => ({ name: '', value: '', currency: 'USD', unit: 'Currency', period: 'Quarter', start: '', end: '', assumption, op: '', threshold: '' });
const asDraft = ({ value, trigger, ...rest }: ReviewMetric): MetricDraft => ({ ...rest, value: String(value), op: trigger?.op ?? '', threshold: trigger ? String(trigger.value) : '' });
const clean = (value: string) => value.trim() ? Number(value) : NaN;
const number = (n: number) => n.toLocaleString(undefined, { maximumSignificantDigits: 14 });
const metricValue = (metric: ReviewMetric | null) => metric
  ? `${number(metric.value)}${metric.unit === 'Percent' ? '%' : ''} ${metric.currency}${metric.unit === 'Currency/share' ? '/share' : ''}`.trim() : '—';
const filingLink = (e: Pick<ReviewEvidence, 'url' | 'title' | 'filed'>) => <><a href={e.url} target="_blank" rel="noreferrer">{e.title}</a> · {e.filed}</>;
const reviewUrl = (symbol: string, action = '') => '/api/thesis-reviews' + action + '?symbol=' + encodeURIComponent(symbol);

function MetricEditor({ row, i, assumptions, change, remove }: { row: MetricDraft; i: number; assumptions: string[];
  change: (v: Partial<MetricDraft>) => void; remove: () => void }) {
  return <fieldset className={styles.editor}><legend>Metric {i + 1}</legend>
    {row.concept && <p className="dim">SEC concept · {row.concept}</p>}
    <div className={styles.fields}>
      <label>Metric name {i + 1}<input required maxLength={100} value={row.name} onChange={(e) => change({ name: e.target.value })} /></label>
      <label>Reported value {i + 1}<input type="number" step="any" required value={row.value} onChange={(e) => change({ value: e.target.value })} /></label>
      <label>Unit {i + 1}<select value={row.unit} onChange={(e) => change({ unit: e.target.value as MetricDraft['unit'] })}>
        {UNITS.map((unit) => <option key={unit}>{unit}</option>)}</select></label>
      {row.unit.startsWith('Currency') && <label>Reporting currency {i + 1}<input required pattern="[A-Za-z]{3}" maxLength={3}
        value={row.currency} onChange={(e) => change({ currency: e.target.value.toUpperCase() })} /></label>}
      <label>Period type {i + 1}<select value={row.period} onChange={(e) => change({ period: e.target.value as MetricDraft['period'] })}>
        {PERIODS.map((period) => <option key={period}>{period}</option>)}</select></label>
      {row.period !== 'Point in time' && <label>Period start {i + 1}<input type="date" value={row.start} onChange={(e) => change({ start: e.target.value })} /></label>}
      <label>Period end {i + 1}<input type="date" required value={row.end} onChange={(e) => change({ end: e.target.value })} /></label>
    </div>
    <label>Assumption or invalidation condition {i + 1}
      <input list="thesis-review-assumptions" maxLength={500} value={row.assumption} onChange={(e) => change({ assumption: e.target.value })} />
    </label>
    {i === 0 && <datalist id="thesis-review-assumptions">{assumptions.map((text) => <option key={text} value={text} />)}</datalist>}
    <div className={styles.fields}>
      <label>Trigger direction {i + 1}<select value={row.op} onChange={(e) => change({ op: e.target.value as MetricDraft['op'] })}>
        <option value="">No numeric threshold</option><option value="&lt;=">At or below</option><option value="&gt;=">At or above</option></select></label>
      {row.op && <label>Trigger threshold {i + 1}<input type="number" step="any" required value={row.threshold} onChange={(e) => change({ threshold: e.target.value })} /></label>}
    </div>
    <div className={styles.actions}><button type="button" className="mini-btn" onClick={remove}>Remove metric {i + 1}</button></div>
  </fieldset>;
}

function Comparison({ rows }: { rows: MetricComparison[] }) {
  if (!rows.length) return <p>First baseline. Save it to compare a later filing.</p>;
  return <div className={`${styles.scroll} ${styles.responsive}`}><table className={`tbl ${styles.table}`} role="table" aria-label="Metric changes">
    <thead role="rowgroup"><tr role="row">{['Metric', 'Baseline', 'Current filing', 'Change', 'Assessment'].map((key) =>
      <th scope="col" key={key}>{key}</th>)}</tr></thead>
    <tbody role="rowgroup">{rows.map((row) => <tr key={row.name} role="row">
      <th scope="row" role="rowheader"><strong>{row.name}</strong>{row.baseline?.assumption && <div className="dim">{row.baseline.assumption}</div>}</th>
      {[row.baseline, row.current].map((m, i) => <td key={i} role="cell">
        <span aria-hidden="true" className={styles.cellLabel}>{i ? 'Current filing' : 'Baseline'}</span>
        <div>{metricValue(m)}{m && <div className="dim">{m.period} · {m.start ? `${m.start} to ` : ''}{m.end}</div>}</div>
      </td>)}
      <td role="cell"><span aria-hidden="true" className={styles.cellLabel}>Change</span>
        <span>{row.delta === null ? '—' : `${row.delta > 0 ? '+' : ''}${number(row.delta)}${row.current?.unit === 'Percent' ? ' pp' : ''}`}</span>
      </td>
      <td role="cell" className={row.status === 'Trigger met' || row.status === 'Insufficient evidence' ? 'warn' : ''}>
        <span aria-hidden="true" className={styles.cellLabel}>Assessment</span><div><strong>{row.status}</strong><div className="dim">{row.reason}</div></div>
      </td>
    </tr>)}</tbody>
  </table></div>;
}

function ReviewForm({ symbol, baseline: latest, assumptions, close }: { symbol: string; baseline?: SavedThesisReview; assumptions: string[]; close: () => void }) {
  const client = useQueryClient();
  const [baseline] = useState(latest);
  const [draft, setDraft] = useState<EvidenceDraft>(() => ({
    title: '', url: '', filed: '', restatement: false,
    metrics: baseline?.metrics.length ? baseline.metrics.map((m) => ({ ...asDraft(m), value: '', concept: undefined, start: '', end: '' })) : [blank(assumptions[0])],
  }));
  const [note, setNote] = useState('');
  const [preview, setPreview] = useState<ThesisReviewDraft>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [filingStatus, setFilingStatus] = useState<string[]>([]);
  const [copy, setCopy] = useState('');
  const change = (fields: Partial<EvidenceDraft>) => setDraft((old) => ({ ...old, ...fields }));
  async function fetchFiling() {
    setBusy(true); setError(''); setFilingStatus([]);
    try {
      const { metrics, notes, retrievedAt, ...evidence } = await api<FilingEvidence>(reviewUrl(symbol, '/filing'));
      if (baseline && baseline.url === evidence.url && baseline.filed === evidence.filed) {
        setFilingStatus(['The latest EDGAR filing is already saved as the baseline.']); return;
      }
      change({ ...evidence, retrievedAt, metrics: metrics.map((m, i) => {
        const previous = baseline?.metrics.find((b) => b.name.toLowerCase() === m.name.toLowerCase());
        return { ...asDraft(m), assumption: previous?.assumption ?? (!baseline && i === 0 ? assumptions[0] ?? '' : ''),
          op: previous?.unit === m.unit && previous.currency === m.currency && previous.period === m.period ? previous.trigger?.op ?? '' : '',
          threshold: previous?.trigger ? String(previous.trigger.value) : '' };
      }) });
      setFilingStatus([`EDGAR retrieved ${new Date(retrievedAt).toLocaleString()}.`, ...notes]);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  async function request(action: '/preview' | '/save') {
    if (busy) return;
    setBusy(true); setError('');
    const evidence = action === '/save' && preview ? preview.evidence : {
      ...draft, metrics: draft.metrics.map(({ value, op, threshold, ...m }) => ({ ...m, value: clean(value), trigger: op ? { op, value: clean(threshold) } : null })),
    };
    const init = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ evidence, baselineId: baseline?.id ?? null, note }) };
    try {
      if (action === '/preview') setPreview(await api<ThesisReviewDraft>(reviewUrl(symbol, action), init));
      else {
        const result = await api<ThesisReviewHistory>(reviewUrl(symbol, action), init);
        client.setQueryData(['thesis-reviews', symbol], result);
        close();
      }
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  async function copyPrompt() {
    if (!baseline || !preview) return;
    const values = preview.comparison.map((row) => `${row.name}: ${metricValue(row.baseline)} → ${metricValue(row.current)}; computed change ${row.delta ?? 'unavailable'}. ${row.status}. ${row.reason} Assumption: ${row.baseline?.assumption || 'none'}.`);
    try {
      await navigator.clipboard.writeText([
        `Draft an evidence-bound thesis review for ${symbol}. Distinguish threshold results from judgments, keep gaps explicit, and make no changes to my records. Use the supplied deterministic changes.`,
        `Baseline filed ${baseline.filed}: ${baseline.url}`, `New evidence filed ${preview.evidence.filed}: ${preview.evidence.url}`, ...values,
      ].join('\n'));
      setCopy('Prompt copied. Paste it into Kestrel to request a draft.');
    } catch { setCopy('Clipboard unavailable. Copy the displayed evidence manually.'); }
  }
  return <form onSubmit={(e) => { e.preventDefault(); void request(preview ? '/save' : '/preview'); }}>
    <fieldset className={styles.editor} disabled={busy}>
      <legend>{preview ? 'Review comparison' : baseline ? 'New filing evidence' : 'First baseline'}</legend>
      {baseline && <p>Saved baseline · {filingLink(baseline)}</p>}
      {preview ? <>
        <p>Current evidence · {filingLink(preview.evidence)}</p>
        {baseline && !preview.comparison.length ? <p>Insufficient evidence. No comparable metrics were recorded.</p> : <Comparison rows={preview.comparison} />}
        <label>Review note (optional)<textarea value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} rows={2} /></label>
        {baseline && <div className={styles.actions}><button type="button" className="mini-btn" onClick={() => void copyPrompt()}>Copy Kestrel prompt</button><span role="status">{copy}</span></div>}
      </> : <>
        <div className={styles.actions}><button type="button" className="mini-btn" onClick={() => void fetchFiling()}>Load latest SEC filing</button>
          <span className="dim">Or enter figures from a filing or issuer release.</span></div>
        {!!filingStatus.length && <ul>{filingStatus.map((n) => <li key={n}>{n}</li>)}</ul>}
        <div className={styles.fields}>
          <label>Filing title<input required maxLength={250} value={draft.title} onChange={(e) => change({ title: e.target.value })} /></label>
          <label>Filing URL<input type="url" required maxLength={2000} value={draft.url} onChange={(e) => { change({ url: e.target.value, retrievedAt: undefined, metrics: draft.metrics.map((m) => ({ ...m, concept: undefined })) }); setFilingStatus([]); }} /></label>
          <label>Filing date<input type="date" required value={draft.filed} onChange={(e) => change({ filed: e.target.value })} /></label>
        </div>
        <label className={styles.check}><input type="checkbox" checked={draft.restatement} onChange={(e) => change({ restatement: e.target.checked })} /> Restated or amended filing</label>
        <span className="dim">Enter full units. Leave out unavailable metrics so the comparison can report the gap.</span>
        {draft.metrics.map((metric, i) => <MetricEditor key={i} row={metric} i={i} assumptions={assumptions}
          change={(v) => change({ metrics: draft.metrics.map((m, j) => i === j ? { ...m, ...v } : m) })}
          remove={() => change({ metrics: draft.metrics.filter((_, j) => i !== j) })} />)}
        {draft.metrics.length < 6 &&
          <div className={styles.actions}><button type="button" className="mini-btn" onClick={() => change({ metrics: [...draft.metrics, blank()] })}>Add metric</button></div>}
      </>}
      {error && <p role="alert" className="down">{error}</p>}
      <div className={styles.actions}>
        <button type="button" className="mini-btn" onClick={close}>Discard draft</button>
        {preview && <button type="button" className="mini-btn" onClick={() => { setPreview(undefined); setError(''); setCopy(''); }}>Edit evidence</button>}
        <button className="mini-btn solid">{preview ? 'Save as baseline' : 'Preview review'}</button>
        {busy && <span role="status">Working…</span>}
      </div>
    </fieldset>
  </form>;
}

export default function ThesisReview({ symbol, assumptions, close }: { symbol: string; assumptions: string[]; close: () => void }) {
  const q = useQuery({ queryKey: ['thesis-reviews', symbol], queryFn: ({ signal }) => api<ThesisReviewHistory>(reviewUrl(symbol), { signal }) });
  const [editing, setEditing] = useState(false);
  const reviews = q.data?.reviews ?? [];
  const latest = reviews.at(-1);
  return <section className={styles.editor} aria-label={`Filing reviews for ${symbol}`}>
    <div className={styles.actions}><strong>Filing reviews · {symbol}</strong><button className="mini-btn" onClick={close}>Close filing reviews</button></div>
    {q.isError ? <p role="alert" className="down">{q.error.message}</p> : !q.data ? <p role="status">Loading…</p> :
      editing ? <ReviewForm symbol={symbol} baseline={latest} assumptions={assumptions} close={() => setEditing(false)} /> :
      <div className={styles.actions}><button className="mini-btn" onClick={() => setEditing(true)}>{latest ? 'Review a filing' : 'Create baseline'}</button></div>}
    {!!reviews.length && <div><h3 className="fxr-sub">Saved review history</h3>
      {reviews.slice().reverse().map((r) => <details key={r.id} open={r.id === latest?.id ? true : undefined}>
        <summary>{r.title} · {r.filed}{r.id === latest?.id ? ' · Current baseline' : ''}</summary>
        <p>{filingLink(r)} · Saved {new Date(r.savedAt).toLocaleString()}{r.retrievedAt && ` · Retrieved ${new Date(r.retrievedAt).toLocaleString()}`}</p>
        {r.note && <p>{r.note}</p>}
        {r.id > 1 ? <>
          <p>Compared against {filingLink(reviews[r.id - 2]!)}</p>
          {r.comparison.length ? <Comparison rows={r.comparison} /> : <p>Insufficient evidence. No comparable metrics were recorded.</p>}
        </> : <ul>{r.metrics.map((m) => <li key={m.name}>{m.name} · {metricValue(m)} · {m.period} · {m.start ? `${m.start} to ` : ''}{m.end}{m.assumption && ` · ${m.assumption}`}</li>)}</ul>}
      </details>)}
    </div>}
  </section>;
}
