// FEAT-017 §3 Decision log: a read-only view of DECISION_LOG.md that keeps
// proposals, user decisions and executions apart. FinSight never edits the log.
import { useEffect, useState } from 'react';
import Followup, { followupStatus } from './Followup.tsx';
import { useDecisions, useDecisionFollowups } from '../../api/queries.ts';
import styles from '../../ui/review.module.css';
import { PanelHeadSlot } from '../../ui/PanelHeadSlot.tsx';
import type { DecisionEntry } from '../../../../shared/decisions.ts';

type Filter = 'all' | 'pending' | 'dne';
const DEC_CLASS = { pending: 'warn', decided: '', unknown: 'dim' } as const;
const EXE_CLASS = { none: 'dim', recorded: 'up', unknown: 'dim' } as const;

export default function DecisionsIsland() {
  useEffect(() => { const el = document.getElementById('decisions'); if (el) { el.tabIndex = 0; el.setAttribute('aria-label', 'Decision log'); } }, []);
  const q = useDecisions(), d = q.data;
  const followups = useDecisionFollowups();
  const [filter, setFilter] = useState<Filter>('all'), [open, setOpen] = useState<string | null>(null);
  const c = d?.counts;
  const head = <PanelHeadSlot island="decisions">{c && <span>{c.total} ENTRIES · {c.pending} PENDING{c.decidedNotExecuted ? ` · ${c.decidedNotExecuted} NOT EXECUTED` : ''}</span>}</PanelHeadSlot>;
  if (q.isError) return <>{head}<span className="down">{q.error.message}</span></>;
  if (!d) return <>{head}<span className="muted">Loading…</span></>;
  const saved = new Map(followups.data?.entries.map((f) => [f.id, f]));
  const counts = new Map<string, number>();
  for (const entry of d.entries) counts.set(entry.id, 1 + (counts.get(entry.id) ?? 0));
  const orphans = [...saved.values()].filter((f) => counts.get(f.id) !== 1);
  const today = followups.data?.today;
  const missingSource = <span className="muted">No DECISION_LOG.md in your records folder. Set <b>recordsDir</b> in the agent's config.json (or RECORDS_DIR) to the folder that holds it.</span>;
  if (!d.source.found && !orphans.length && !followups.isError && !followups.data?.issues.length) return <>{head}{missingSource}</>;
  const pick = (e: DecisionEntry) => filter === 'all' || (filter === 'pending' ? e.decisionTag === 'pending' : e.decidedNotExecuted);
  const rows = d.entries.map((e, i) => [e, i] as const).filter(([e]) => pick(e));
  const btn = (f: Filter, label: string) => <button className={'mini-btn' + (filter === f ? ' active' : '')} aria-pressed={filter === f} onClick={() => setFilter(f)}>{label}</button>;
  return <>{head}
    {!d.source.found && missingSource}
    {followups.isError && <p role="alert" className="down">{followups.error.message}</p>}
    {!!followups.data?.issues.length && <p className="warn">{followups.data.issues.join(' ')}</p>}
    {d.source.found && <><div className="gr-actions dc-filter">{btn('all', 'ALL')}{btn('pending', 'PENDING')}{btn('dne', 'DECIDED, NOT EXECUTED')}</div>
    {!rows.length ? <div className="muted">Nothing matches.</div> :
    <table className="tbl dc-tbl"><thead><tr><th>DATE</th><th>ENTRY</th><th>USER DECISION</th><th>EXECUTION</th></tr></thead><tbody>
      {rows.map(([e, i]) => {
        const unique = counts.get(e.id) === 1;
        const followup = unique ? saved.get(e.id) : undefined;
        const key = unique ? e.id : `${e.id}:${i}`;
        return [
        <tr key={key} className={e.decidedNotExecuted ? 'gr-near' : ''}>
          <td className="dim">{e.date}</td>
          <td><button className="linkish" aria-expanded={open === key} onClick={() => setOpen(open === key ? null : key)}>{e.id}</button><div>{e.title}</div>
            {followup && today && <div className={followupStatus(followup, today) === 'Due' ? 'warn' : 'dim'}>{followupStatus(followup, today)} · {followup.reviewDate}</div>}</td>
          <td className={DEC_CLASS[e.decisionTag]}>{e.decision ?? 'not stated'}</td>
          <td className={EXE_CLASS[e.executionTag]}>{e.execution ?? 'not stated'}</td>
        </tr>,
        open === key ? <tr key={key + ':body'}><td colSpan={4}>
          <pre className={styles.source}>{e.body}</pre>
          {followup && followup.decision.rationale !== e.body && <details>
            <summary>Decision text when the follow-up was planned · {followup.decision.date}</summary>
            <pre className={styles.source}>{followup.decision.rationale}</pre>
          </details>}
          {today && unique && (e.decisionTag === 'decided' || followup) && e.date &&
            <Followup id={e.id} decisionDate={e.date} today={today} followup={followup} canPlan={e.decisionTag === 'decided'} />}
        </td></tr> : null,
      ]; })}
    </tbody></table>}</>}
    {today && orphans.length > 0 && <section aria-label="Follow-ups with unavailable decisions">
      <h3 className="fxr-sub">Follow-ups with unavailable decisions</h3>
      {orphans.map((f) => <details key={f.id}><summary>{f.id} · {f.decision.title} · {followupStatus(f, today)}</summary>
        <p className="muted">Source decision unavailable or ambiguous. Original decision dated {f.decision.date}.</p>
        <pre className={styles.source}>{f.decision.rationale}</pre>
        <Followup id={f.id} decisionDate={f.decision.date} today={today} followup={f} canPlan={false} />
      </details>)}
    </section>}
    {!!d.issues.length && <div className="fxr-note warn">Log issues: {d.issues.join(' ')}</div>}
    <div className="fxr-note">Read-only view of DECISION_LOG.md{d.source.modifiedAt ? `, saved ${new Date(d.source.modifiedAt).toLocaleString()}` : ''}. Decision and execution text is shown as written; "decided, not executed" only means a decision line that is not "pending" next to an execution line of "none". Price movement is not a decision.</div>
  </>;
}
