import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.ts';
import { report as decisionsReport } from './decisions.ts';
import { object, records, requiredText, reviewToday } from './review-records.ts';
import { isCalendarDate } from '../shared/lookthrough.ts';
import { OUTCOMES } from '../shared/decision-followups.ts';
import type { DecisionFollowup, DecisionFollowups, Outcome, ReviewedCheck } from '../shared/decision-followups.ts';

const FOLDER = 'decision-followups';
const ID = /^D-\d{8}-\d{3}$/;
const record = (id: string) => records(FOLDER, id + '.json');

function checks(input: unknown): string[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > 2) throw new Error('Enter one or two planned checks.');
  const values = input.map((v) => requiredText(v, 'Each planned check', 300));
  if (new Set(values).size !== values.length) throw new Error('Planned checks must be distinct.');
  return values;
}

function outcomes(input: unknown, expected: number, today: string): ReviewedCheck[] {
  if (!Array.isArray(input) || input.length !== expected) throw new Error('Review every planned check.');
  return input.map((v) => {
    const row = object(v);
    if (!OUTCOMES.includes(row.outcome as Outcome)) throw new Error('Choose an outcome for each check.');
    if (!isCalendarDate(row.evidenceDate) || row.evidenceDate > today) throw new Error('Enter a valid evidence date up to today.');
    return { outcome: row.outcome as Outcome, evidenceDate: row.evidenceDate, evidence: requiredText(row.evidence, 'Evidence or gap', 2000) };
  });
}

function load(id: string): DecisionFollowup | undefined {
  const raw = record(id).read();
  if (raw === undefined) return;
  const v = object(raw), decision = object(v.decision);
  const planned = checks(v.checks);
  const { title, rationale, date, execution } = decision;
  if (v.id !== id || !Number.isSafeInteger(v.revision) || (v.revision as number) < 1 || !isCalendarDate(v.reviewDate)
      || !isCalendarDate(date) || v.reviewDate < date || typeof title !== 'string' || typeof rationale !== 'string'
      || (typeof execution !== 'string' && execution !== null)) throw new Error('Saved decision follow-up is invalid.');
  let review: DecisionFollowup['review'] = null;
  if (v.review !== null) {
    const data = object(v.review);
    if (typeof data.savedAt !== 'string' || !Number.isFinite(Date.parse(data.savedAt))) throw new Error('Saved review date is invalid.');
    review = { savedAt: data.savedAt, checks: outcomes(data.checks, planned.length, reviewToday()) };
  }
  return { id, decision: { title, rationale, date, execution }, reviewDate: v.reviewDate, checks: planned, review, revision: v.revision as number };
}

export function listFollowups(): DecisionFollowups {
  const entries: DecisionFollowup[] = [], issues: string[] = [];
  let files: string[];
  try { files = fs.readdirSync(path.join(DATA_DIR, FOLDER)); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') issues.push('Saved decision follow-ups could not be listed.');
    return { today: reviewToday(), entries, issues };
  }
  for (const file of files.sort()) {
    if (!file.endsWith('.json') || !ID.test(file.slice(0, -5))) continue;
    const id = file.slice(0, -5);
    try { const value = load(id); if (value) entries.push(value); }
    catch { issues.push(`Saved follow-up for ${id} is unreadable.`); }
  }
  return { today: reviewToday(), entries, issues };
}

export function saveFollowup(input: unknown, now = new Date()): DecisionFollowup {
  const v = object(input);
  if (typeof v.id !== 'string' || !ID.test(v.id)) throw new Error('A valid decision ID is required.');
  const id = v.id;
  const prev = load(id);
  if (v.revision !== (prev?.revision ?? 0)) throw new Error('This follow-up changed. Reload it before saving.');
  if (prev?.review) throw new Error('This follow-up is already completed.');
  let followup: DecisionFollowup;
  if (v.action === 'plan') {
    const source = decisionsReport().entries.filter((row) => row.id === id);
    const entry = source[0];
    if (source.length !== 1 || !entry || entry.decisionTag !== 'decided' || !isCalendarDate(entry.date)) {
      throw new Error('Choose one recorded decision with a unique ID.');
    }
    if (!isCalendarDate(v.reviewDate) || v.reviewDate < entry.date) throw new Error('Review date must be on or after the decision date.');
    followup = {
      id, decision: prev?.decision ?? { title: entry.title, date: entry.date, rationale: entry.body, execution: entry.execution },
      reviewDate: v.reviewDate, checks: checks(v.checks), review: null, revision: (prev?.revision ?? 0) + 1,
    };
  } else if (v.action === 'review' && prev) {
    followup = { ...prev, review: { savedAt: now.toISOString(), checks: outcomes(v.checks, prev.checks.length, reviewToday(now)) }, revision: prev.revision + 1 };
  } else throw new Error('Save a follow-up plan before reviewing it.');
  record(id).write(followup);
  return followup;
}
