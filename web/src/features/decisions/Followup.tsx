import { useState } from 'react';
import styles from '../../ui/review.module.css';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client.ts';
import { OUTCOMES } from '../../../../shared/decision-followups.ts';
import type { DecisionFollowup, Outcome } from '../../../../shared/decision-followups.ts';

export function followupStatus(followup: DecisionFollowup, today: string) {
  return followup.review ? 'Completed' : followup.reviewDate <= today ? 'Due' : 'Scheduled';
}

interface Props {
  id: string;
  followup?: DecisionFollowup;
  today: string;
  decisionDate: string;
  canPlan: boolean;
}

export default function Followup({ id, followup, today, decisionDate, canPlan }: Props) {
  const [form, setForm] = useState<'plan' | 'review' | null>(null);
  return <section className={styles.editor} aria-label={`Follow-up for ${id}`}>
    {followup && <>
      <div className="fxr-sub">{followupStatus(followup, today)} · Review date {followup.reviewDate}</div>
      <ol>{followup.checks.map((check, i) => { const result = followup.review?.checks[i]; return <li key={check}>{check}
        {result && <div><strong>{result.outcome}</strong> · {result.evidenceDate} · {result.evidence}</div>}
      </li>; })}</ol>
      {followup.review && <p className="dim">Completed {new Date(followup.review.savedAt).toLocaleString()}</p>}
    </>}
    {form ? <FollowupEditor key={`${form}-${followup?.revision ?? 0}`} {...{ id, followup, today, decisionDate }} mode={form} close={() => setForm(null)} /> :
      !followup?.review && <div className={styles.actions}>
        {canPlan && <button className="mini-btn" onClick={() => setForm('plan')}>{followup ? 'Edit follow-up plan' : 'Plan follow-up'}</button>}
        {followup && <button className="mini-btn" onClick={() => setForm('review')}>Review follow-up</button>}
      </div>}
  </section>;
}
interface EditorProps extends Omit<Props, 'canPlan'> {
  mode: 'plan' | 'review';
  close: () => void;
}
function FollowupEditor({ id, followup, today, decisionDate, mode, close }: EditorProps) {
  const client = useQueryClient();
  const [date, setDate] = useState(followup?.reviewDate ?? '');
  const [plan, setPlan] = useState([followup?.checks[0] ?? '', followup?.checks[1] ?? '']);
  const [review, setReview] = useState(() => (followup?.checks ?? []).map(() => ({ outcome: '', evidenceDate: today, evidence: '' })));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save() {
    if (busy) return;
    setBusy(true); setError('');
    const payload = mode === 'plan' ? { reviewDate: date, checks: plan.filter((value) => value.trim()) } : { checks: review };
    try {
      await api<DecisionFollowup>('/api/decision-followups', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, action: mode, revision: followup?.revision ?? 0, ...payload }) });
      close();
      await client.invalidateQueries({ queryKey: ['decision-followups'] });
    } catch (e) { setError((e as Error).message); await client.invalidateQueries({ queryKey: ['decision-followups'] }); }
    finally { setBusy(false); }
  }
  return <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
    <fieldset className={styles.editor} disabled={busy}>
      <legend>{mode === 'plan' ? 'Follow-up plan' : 'Review planned checks'}</legend>
      {mode === 'plan' ? <>
        <label>Review date<input type="date" required min={decisionDate} value={date} onChange={(e) => setDate(e.target.value)} /></label>
        {plan.map((value, i) => <label key={i}>Planned check {i === 0 ? '1' : '2 (optional)'}
          <input required={i === 0} maxLength={300} value={value} onChange={(e) => setPlan((old) => old.map((v, j) => j === i ? e.target.value : v))} />
        </label>)}
      </> : review.map((value, i) => {
        const change = (update: Partial<typeof value>) => setReview((old) => old.map((v, j) => j === i ? { ...v, ...update } : v));
        return <fieldset className={styles.editor} key={i}><legend>{followup!.checks[i]}</legend>
          <div className={styles.fields}>
            <label>Outcome {i + 1}<select required value={value.outcome} onChange={(e) => change({ outcome: e.target.value as Outcome })}>
              <option value="">Choose an outcome</option>{OUTCOMES.map((outcome) => <option key={outcome}>{outcome}</option>)}
            </select></label>
            <label>Evidence date {i + 1}<input type="date" required max={today} value={value.evidenceDate} onChange={(e) => change({ evidenceDate: e.target.value })} /></label>
          </div>
          <label>Evidence or gap {i + 1}<textarea rows={2} required maxLength={2000} value={value.evidence} onChange={(e) => change({ evidence: e.target.value })} /></label>
        </fieldset>;
      })}
      {error && <p role="alert" className="down">{error}</p>}
      <div className={styles.actions}>
        <button className="mini-btn" type="button" onClick={close}>Cancel</button>
        <button className="mini-btn solid">{mode === 'plan' ? 'Save plan' : 'Complete follow-up'}</button>
      </div>
    </fieldset>
  </form>;
}
